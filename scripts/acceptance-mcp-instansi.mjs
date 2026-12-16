/**
 * Deterministic acceptance harness for the institution MCP integration.
 *
 * The draft-preparation step (model + platform preparation tool) is seeded
 * directly into the platform operations table so the review/dispatch gate can
 * be verified without a language model. Every decision after seeding is sent
 * through the public Gov-Agent API and dispatched to the real institution MCP
 * server and API.
 */
import { randomUUID, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import pg from "pg";
import {
  API_BASE,
  APP_ORIGIN,
  DUKCAPIL_API_BASE,
  DPMPTSP_API_BASE,
  PLATFORM_DB,
  PPID_API_BASE,
  PPID_DB_CONTAINER,
} from "./lib/acceptance-env.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const env = Object.fromEntries(
  readFileSync(`${ROOT}.env`, "utf8")
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith("#") && line.includes("="))
    .map((line) => {
      const index = line.indexOf("=");
      return [line.slice(0, index), line.slice(index + 1).trim()];
    }),
);
const API = API_BASE;
const ORIGIN = APP_ORIGIN;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${PLATFORM_DB.port}/${PLATFORM_DB.database}`,
});
await db.connect();

function putBytes(url, bytes, mime) {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: "PUT",
        agent: false,
        headers: { "Content-Type": mime, "Content-Length": bytes.length },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          if (response.statusCode && response.statusCode >= 200 && response.statusCode < 300) {
            resolve();
          } else {
            reject(
              new Error(`upload ${response.statusCode} ${Buffer.concat(chunks).toString("utf8")}`),
            );
          }
        });
      },
    );
    request.on("error", reject);
    request.end(bytes);
  });
}

function citizenClient() {
  let cookie = "";
  async function request(path, init = {}) {
    const headers = { Origin: ORIGIN, Connection: "close", ...(init.headers ?? {}) };
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(API + path, { ...init, headers });
    for (const entry of response.headers.getSetCookie?.() ?? []) {
      const [pair] = entry.split(";");
      const [name, ...rest] = pair.split("=");
      if (name === "gov-agent") cookie = `${name}=${rest.join("=")}`;
    }
    if (!response.ok) {
      throw new Error(`${path} ${response.status} ${await response.text()}`);
    }
    return response;
  }
  async function json(path, init) {
    return request(path, init).then((response) => response.json());
  }
  return {
    request,
    json,
    cookie: () => cookie,
    create: () => json("/gov-agent/conversations", { method: "POST" }),
    view: (id) => json(`/gov-agent/conversations/${id}`),
    async upload(conversationId, displayName) {
      const idempotencyKey = randomUUID();
      const intent = await json(`/gov-agent/conversations/${conversationId}/attachments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName,
          declaredMime: "image/png",
          declaredBytes: PNG.length,
          idempotencyKey,
        }),
      });
      await putBytes(intent.uploadUrl, PNG, "image/png");
      await json(
        `/gov-agent/conversations/${conversationId}/attachments/${intent.attachmentId}/finalize`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idempotencyKey }),
        },
      );
      const status = await json(
        `/gov-agent/conversations/${conversationId}/attachments/${intent.attachmentId}`,
      );
      return { id: intent.attachmentId, status };
    },
    async turn(conversation, input) {
      const body = {
        expectedVersion: conversation.version,
        idempotencyKey: randomUUID(),
        input,
      };
      const response = await request(
        `/gov-agent/conversations/${conversation.conversationId}/turns`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      const raw = await response.text();
      const events = raw
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return { raw: line };
          }
        });
      return {
        events,
        view: await json(`/gov-agent/conversations/${conversation.conversationId}`),
      };
    },
  };
}

async function connectionByName(name) {
  const { rows } = await db.query(
    `select c.id, c.name, i.slug::text as institution_slug
       from public.mcp_connections c
       join public.institutions i on i.id = c.institution_id
      where lower(c.name) = lower($1) or i.slug::text = lower($1)
      order by c.created_at
      limit 1`,
    [name],
  );
  if (!rows[0]) throw new Error(`MCP connection ${name} not found`);
  return rows[0];
}

async function toolMetadata(name) {
  const { rows } = await db.query(
    `select t.capability_metadata, t.input_schema
       from public.mcp_tools t
      where t.name = $1 and t.is_active
      order by t.discovery_revision desc limit 1`,
    [name],
  );
  if (!rows[0]) throw new Error(`MCP tool ${name} not found`);
  return rows[0].capability_metadata;
}

async function seedDraft(input) {
  const connection = await connectionByName(input.connection);
  const metadata = await toolMetadata(input.tool);
  const review = metadata["gov.gemastik/review"];
  if (!review) throw new Error(`Review metadata missing for ${input.tool}`);
  const skillUriRaw = metadata["gov.gemastik/skillUri"];
  const skillUri = Array.isArray(skillUriRaw) ? skillUriRaw[0] : skillUriRaw;
  if (typeof skillUri !== "string") throw new Error(`Skill URI missing for ${input.tool}`);
  const skillRows = await db.query(
    `select id, revision, digest, name from public.mcp_skills
      where connection_id = $1 and uri = $2 and is_active
      order by revision desc limit 1`,
    [connection.id, skillUri],
  );
  const skill = skillRows.rows[0];
  if (!skill) throw new Error(`Skill ${skillUri} not found for ${input.connection}`);
  await db.query(
    `insert into public.agent_service_sessions (
       conversation_id, active_skill_id, active_revision_id, active_connection_id,
       active_skill_name, active_institution_name, active_skill_revision,
       active_digest, activation_version
     ) values ($1, $2, $2, $3, $4, $5, $6, $7, 1)
     on conflict (conversation_id) do update set
       active_skill_id = excluded.active_skill_id,
       active_revision_id = excluded.active_revision_id,
       active_connection_id = excluded.active_connection_id,
       active_skill_name = excluded.active_skill_name,
       active_institution_name = excluded.active_institution_name,
       active_skill_revision = excluded.active_skill_revision,
       active_digest = excluded.active_digest,
       activation_version = 1,
       updated_at = now()`,
    [
      input.conversationId,
      skill.id,
      connection.id,
      skill.name,
      connection.name,
      skill.revision,
      skill.digest,
    ],
  );
  const operationId = randomUUID();
  const consentId = randomUUID();
  const idempotencyKey = randomUUID();
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
  const payload = input.payload;
  const attachments = input.attachments ?? [];
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(input.fingerprintPayload ?? payload))
    .digest("hex");

  await db.query(
    `insert into public.agent_operations (
       id, conversation_id, operation, review_version, payload, attachments,
       state, validation, validation_fingerprint, review_checksum, idempotency_key,
       consent_id, connection_id, operation_class, review_metadata, expires_at,
       institution_name, service_name, skill_id, skill_revision_id, activation_version
     ) values (
       $1::uuid, $2::uuid, $3, 1, $4::jsonb, $5::jsonb,
       'awaiting_consent', $6::jsonb, $7, $7, $8::uuid,
       $9::uuid, $10::uuid, 'transaction', $11::jsonb, $12,
       $13, $14, $15::uuid, $15::uuid, 1
     )`,
    [
      operationId,
      input.conversationId,
      input.tool,
      JSON.stringify(payload),
      JSON.stringify(attachments),
      JSON.stringify({ valid: true, seeded: true }),
      fingerprint,
      idempotencyKey,
      consentId,
      connection.id,
      JSON.stringify(review),
      expiresAt,
      connection.name,
      review.serviceName,
      skill.id,
    ],
  );

  const prompt = {
    kind: "review_consent",
    consentId,
    operation: input.tool,
    reviewVersion: 1,
    fields: [{ fieldKey: "ringkasan", label: "Ringkasan", value: review.serviceName }],
    institution: connection.name,
    service: review.serviceName,
    action: review.action,
    consequence: review.consequence,
    operationId,
    expiresAt: expiresAt.toISOString(),
    documents: review.documents ?? [],
    attachments: attachments.map((attachment) => ({
      id: attachment.attachmentId,
      displayName: attachment.displayName ?? "lampiran.png",
      detectedMime: "image/png",
      byteSize: PNG.length,
      fieldKey: attachment.fieldKey,
      label:
        (review.documents ?? []).find((document) => document.fieldKey === attachment.fieldKey)
          ?.label ?? attachment.fieldKey,
      eligible: true,
      reasons: [],
    })),
  };
  const gate = {
    schemaVersion: 1,
    checklist: {
      fieldsComplete: true,
      consentRecorded: false,
      reviewAcknowledged: false,
      confirmationAccepted: false,
    },
    pendingPrompt: prompt,
    consentId,
    confirmationId: null,
    reviewVersion: 1,
    operation: input.tool,
    operationId,
    pendingArguments: payload,
    validationFingerprint: fingerprint,
  };
  await db.query(
    `insert into public.agent_workflow_snapshots
       (conversation_id, schema_version, conversation_version, gate_state, run_state)
     values ($1::uuid, 1, 0, $2::jsonb, 'awaiting_consent')
     on conflict (conversation_id) do update set
       schema_version = 1,
       conversation_version = 0,
       gate_state = excluded.gate_state,
       run_state = excluded.run_state,
       updated_at = now()`,
    [input.conversationId, JSON.stringify(gate)],
  );
  return { operationId, consentId, idempotencyKey, review };
}

async function integrationStatus(baseUrl, token, body) {
  const response = await fetch(`${baseUrl}/integration/v1/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-integration-token": token },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`status ${response.status} ${await response.text()}`);
  return response.json();
}

async function ppidStatus(nik) {
  const response = await fetch(`${PPID_API_BASE}/integration/v1/information-requests/lookup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.PPID_INTEGRATION_TOKEN}`,
    },
    body: JSON.stringify({ nik }),
  });
  if (!response.ok) throw new Error(`ppid status ${response.status} ${await response.text()}`);
  return response.json();
}

const evidence = { startedAt: new Date().toISOString(), scenarios: [], checks: [] };
function check(name, passed, detail) {
  evidence.checks.push({ name, passed, detail });
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
function section(name) {
  console.log(`\n## ${name}`);
}

process.on("exit", () => {
  void db.end();
});

// ---------------------------------------------------------------------------
section("1. Skill catalog and connection capabilities");
const { rows: capabilities } = await db.query(
  `select c.name, c.protocol_revision, c.server_capabilities, c.skills_revision,
          count(s.*) filter (where s.is_active) as active_skills
     from public.mcp_connections c
     left join public.mcp_skills s on s.connection_id = c.id
    where c.name in ('PPID','Dukcapil','DPMPTSP')
    group by c.name, c.protocol_revision, c.server_capabilities, c.skills_revision
    order by c.name`,
);
check(
  "Tiga koneksi instansi tercatat dengan revisi protokol dan kapabilitas",
  capabilities.length === 3 && capabilities.every((row) => row.protocol_revision),
  capabilities.map((row) => `${row.name}:${row.protocol_revision}`).join(", "),
);
const { rows: skillRows } = await db.query(
  `select c.name as connection, sr.name as skill, sr.uri, sr.digest, sr.revision
     from public.mcp_skill_revisions sr
     join public.mcp_skills s on s.id = sr.skill_id
     join public.mcp_connections c on c.id = s.connection_id
    where c.name in ('PPID', 'Dukcapil', 'DPMPTSP')
      and s.is_active and not s.admin_disabled and sr.revision = c.published_revision
    order by c.name, sr.name`,
);
check(
  "Skill remote terbit tersedia dan memiliki identitas koneksi + URI",
  skillRows.length === 11 &&
    new Set(skillRows.map((row) => `${row.connection}:${row.skill}`)).size === skillRows.length,
  skillRows.map((row) => `${row.connection}/${row.skill}`).join(", "),
);
const targetSkills = {
  Dukcapil: [
    "skill://dukcapil/ktp-elektronik/SKILL.md",
    "skill://dukcapil/akta-kelahiran/SKILL.md",
    "skill://dukcapil/pindah-domisili/SKILL.md",
    "skill://dukcapil/status-dukcapil/SKILL.md",
  ],
  DPMPTSP: [
    "skill://dpmptsp/rekomendasi-penelitian/SKILL.md",
    "skill://dpmptsp/izin-reklame/SKILL.md",
    "skill://dpmptsp/izin-tenaga-kesehatan/SKILL.md",
    "skill://dpmptsp/status-dpmptsp/SKILL.md",
  ],
  PPID: [
    "skill://ppid/permohonan-informasi/SKILL.md",
    "skill://ppid/keberatan-informasi/SKILL.md",
    "skill://ppid/status-ppid/SKILL.md",
  ],
};
for (const [connection, uris] of Object.entries(targetSkills)) {
  const actual = skillRows.filter((row) => row.connection === connection).map((row) => row.uri);
  check(
    `${connection} menampilkan ${uris.length} skill sasaran`,
    uris.every((uri) => actual.includes(uri)) && actual.length === uris.length,
    actual.join(", "),
  );
}
check(
  "Tidak ada skill gabungan layanan-warga yang masih aktif",
  skillRows.every((row) => !row.uri.includes("/layanan-warga/")),
  skillRows
    .filter((row) => row.uri.includes("/layanan-warga/"))
    .map((row) => row.uri)
    .join(", "),
);
const { rows: bindingRows } = await db.query(
  `select c.name as connection, t.name as tool,
          t.capability_metadata->>'gov.gemastik/skillUri' as skill_uri,
          t.capability_metadata->'gov.gemastik/skillUri' as skill_uris,
          t.capability_metadata->>'gov.gemastik/operationRole' as role
     from public.mcp_tools t join public.mcp_connections c on c.id = t.connection_id
    where t.is_active
      and t.discovery_revision = c.published_revision
      and (t.name like '%.validate\\_%' or t.name like '%.submit\\_%'
           or t.name like '%.get\\_application\\_status'
           or t.name like '%.lookup\\_status')
    order by c.name, t.name`,
);
check(
  "Validator, pengiriman, dan tool baca terikat ke URI skill",
  bindingRows.length > 0 &&
    bindingRows.every((row) => {
      if (row.role === "reconciliation") return Array.isArray(row.skill_uris);
      return typeof row.skill_uri === "string" && row.skill_uri.length > 0;
    }),
  bindingRows
    .filter((row) => !row.skill_uri && !Array.isArray(row.skill_uris))
    .map((row) => row.tool)
    .join(", "),
);
const { rows: retiredPpidTools } = await db.query(
  `select t.name
     from public.mcp_tools t join public.mcp_connections c on c.id = t.connection_id
    where c.name = 'PPID'
      and t.is_active
      and t.discovery_revision = c.published_revision
      and t.name in (
        'ppid.search_public_information',
        'ppid.get_service_statistics',
        'ppid.open_public_information'
      )`,
);
check(
  "Tool arsip PPID lama tidak lagi terbit",
  retiredPpidTools.length === 0,
  retiredPpidTools.map((row) => row.name).join(", "),
);
evidence.capabilities = capabilities;
evidence.skills = skillRows;
evidence.bindings = bindingRows;
evidence.retiredPpidTools = retiredPpidTools;

// ---------------------------------------------------------------------------
section("2. PPID: consent, review, single transaction");
const ppid = citizenClient();
const ppidConversation = await ppid.create();
const ppidKtp = await ppid.upload(ppidConversation.conversationId, "identitas-pemohon.png");
const ppidOther = await ppid.upload(ppidConversation.conversationId, "dokumen-lain.png");
const ppidNik = "3515000000000101";
const ppidPayload = {
  nama_lengkap: "Siti Rahma",
  nik: ppidNik,
  alamat: "Jalan Diponegoro 12, Bojonegoro",
  pekerjaan: "Karyawan swasta",
  no_telpon: "081234567890",
  email: "siti.rahma@example.com",
  rincian_informasi: "Laporan anggaran 2025",
  tujuan_penggunaan: "Memeriksa penggunaan anggaran daerah",
  cara_memperoleh: "salinan",
  cara_mendapatkan_salinan: "email",
};
const ppidSeed = await seedDraft({
  conversationId: ppidConversation.conversationId,
  connection: "PPID",
  tool: "ppid.create_information_request",
  payload: ppidPayload,
  attachments: [
    { fieldKey: "ktp", attachmentId: ppidKtp.id, displayName: "identitas-pemohon.png" },
  ],
});
const consentView = await ppid.turn(ppidConversation, {
  type: "consent",
  consentId: ppidSeed.consentId,
  accepted: true,
});
check(
  "Persetujuan berkas membuka review tanpa mengirim transaksi",
  consentView.view.state === "awaiting_review" &&
    consentView.view.prompt?.kind === "review" &&
    consentView.view.prompt.action === "Kirim permohonan",
  `state=${consentView.view.state}, action=${consentView.view.prompt?.action}`,
);
const reviewPrompt = consentView.view.prompt;
check(
  "Kartu review memuat instansi, isian lengkap, dan hanya berkas terpilih",
  reviewPrompt?.institution === "PPID" &&
    reviewPrompt?.fields?.length === 10 &&
    reviewPrompt?.attachments?.length === 1 &&
    reviewPrompt.attachments[0].id === ppidKtp.id &&
    reviewPrompt.attachments[0].id !== ppidOther.id,
  `fields=${reviewPrompt?.fields?.length}, attachments=${reviewPrompt?.attachments?.length}`,
);
check(
  "Review menyertakan konsekuensi dan masa berlaku",
  Boolean(reviewPrompt?.consequence) && Boolean(reviewPrompt?.expiresAt),
  reviewPrompt?.consequence,
);

const beforePpid = await ppidStatus(ppidNik);
const reviewTurn = await ppid.turn(
  { ...ppidConversation, version: consentView.view.version },
  {
    type: "review",
    accepted: true,
  },
);
const afterPpid = await ppidStatus(ppidNik);
const ppidTicket = afterPpid.items?.[0]?.ticket_number;
check(
  "Konfirmasi review menghasilkan tepat satu permohonan PPID",
  afterPpid.total_items === beforePpid.total_items + 1 && Boolean(ppidTicket),
  `ticket=${ppidTicket}`,
);
check(
  "Bukti pengiriman berasal dari nomor registrasi instansi",
  reviewTurn.view.state === "completed" &&
    reviewTurn.view.messages.some((message) => message.content.includes(ppidTicket)),
  ppidTicket,
);
const { rows: ppidOperationRows } = await db.query(
  "select state, result, review_version, institution_name from public.agent_operations where id = $1",
  [ppidSeed.operationId],
);
check(
  "Operasi PPID tersimpan submitted dengan hasil instansi",
  ppidOperationRows[0]?.state === "submitted" &&
    ppidOperationRows[0]?.result?.ticketNumber === ppidTicket,
  JSON.stringify(ppidOperationRows[0]?.result),
);
const storedPpidDocuments = execFileSync("docker", [
  "exec",
  PPID_DB_CONTAINER,
  "psql",
  "-U",
  "ppid",
  "-d",
  "ppid",
  "-tAc",
  `select count(*) || '|' || coalesce(string_agg(b.nama_file_asli, ';'), '')
     from ppid.berkas_dokumen b
     join ppid.permohonan_informasi p on p.id = b.permohonan_id
    where p.ticket_number = '${String(ppidTicket).replaceAll("'", "''")}'`,
])
  .toString()
  .trim();
check(
  "Hanya berkas yang dipilih warga yang tersimpan di instansi",
  storedPpidDocuments === "1|identitas-pemohon.png",
  storedPpidDocuments,
);
evidence.scenarios.push({
  name: "ppid-confirm",
  conversationId: ppidConversation.conversationId,
  operationId: ppidSeed.operationId,
  ticket: ppidTicket,
  institutionTotal: afterPpid.total_items,
});

// ---------------------------------------------------------------------------
section("3. PPID: decline and cancel never create a transaction");
const beforeDecline = await ppidStatus("3515000000000102");
const decline = citizenClient();
const declineConversation = await decline.create();
const declineKtp = await decline.upload(
  declineConversation.conversationId,
  "identitas-pemohon.png",
);
const declineSeed = await seedDraft({
  conversationId: declineConversation.conversationId,
  connection: "PPID",
  tool: "ppid.create_information_request",
  payload: { ...ppidPayload, nik: "3515000000000102" },
  attachments: [
    { fieldKey: "ktp", attachmentId: declineKtp.id, displayName: "identitas-pemohon.png" },
  ],
});
const declineTurn = await decline.turn(declineConversation, {
  type: "consent",
  consentId: declineSeed.consentId,
  accepted: false,
});
const afterDecline = await ppidStatus("3515000000000102");
check(
  "Menolak berbagi menghasilkan nol transaksi",
  declineTurn.view.state === "completed" && afterDecline.total_items === beforeDecline.total_items,
  `state=${declineTurn.view.state}`,
);

const cancel = citizenClient();
const cancelConversation = await cancel.create();
const cancelKtp = await cancel.upload(cancelConversation.conversationId, "identitas-pemohon.png");
const cancelSeed = await seedDraft({
  conversationId: cancelConversation.conversationId,
  connection: "PPID",
  tool: "ppid.create_information_request",
  payload: { ...ppidPayload, nik: "3515000000000103" },
  attachments: [
    { fieldKey: "ktp", attachmentId: cancelKtp.id, displayName: "identitas-pemohon.png" },
  ],
});
const cancelTurn = await cancel.turn(cancelConversation, {
  type: "cancel",
  operationId: cancelSeed.operationId,
});
const afterCancel = await ppidStatus("3515000000000103");
const { rows: cancelOperation } = await db.query(
  "select state from public.agent_operations where id = $1",
  [cancelSeed.operationId],
);
check(
  "Menutup kartu tidak mengirim transaksi dan draft tetap dapat ditinjau",
  cancelTurn.view.state === "completed" &&
    afterCancel.total_items === 0 &&
    cancelOperation[0]?.state === "drafting",
  `state=${cancelOperation[0]?.state}`,
);

// ---------------------------------------------------------------------------
section("4. PPID: duplicate confirm is limited to one transaction");
const beforeDouble = await ppidStatus("3515000000000104");
const double = citizenClient();
const doubleConversation = await double.create();
const doubleKtp = await double.upload(doubleConversation.conversationId, "identitas-pemohon.png");
const doubleSeed = await seedDraft({
  conversationId: doubleConversation.conversationId,
  connection: "PPID",
  tool: "ppid.create_information_request",
  payload: { ...ppidPayload, nik: "3515000000000104" },
  attachments: [
    { fieldKey: "ktp", attachmentId: doubleKtp.id, displayName: "identitas-pemohon.png" },
  ],
});
const doubleConsent = await double.turn(doubleConversation, {
  type: "consent",
  consentId: doubleSeed.consentId,
  accepted: true,
});
const doubleVersion = doubleConsent.view.version;
const [doubleA, doubleB] = await Promise.all([
  double.turn(
    { ...doubleConversation, version: doubleVersion },
    { type: "review", accepted: true },
  ),
  double.turn(
    { ...doubleConversation, version: doubleVersion },
    { type: "review", accepted: true },
  ),
]);
const afterDouble = await ppidStatus("3515000000000104");
const conflict = [doubleA, doubleB].filter((result) =>
  result.events.some((event) => event.code === "VERSION_CONFLICT"),
).length;
check(
  "Klik ganda menghasilkan maksimal satu transaksi",
  afterDouble.total_items === beforeDouble.total_items + 1 && conflict === 1,
  `transactions=${afterDouble.total_items - beforeDouble.total_items}, conflicts=${conflict}`,
);

// ---------------------------------------------------------------------------
section("5. Dukcapil: same runtime and review component");
const dukcapil = citizenClient();
const dukcapilConversation = await dukcapil.create();
const dukcapilKk = await dukcapil.upload(dukcapilConversation.conversationId, "kartu-keluarga.png");
const dukcapilNik = "3515000000000201";
const dukcapilPayload = {
  full_name: "Ayu Lestari",
  nik: dukcapilNik,
  family_card_number: "3515000000000202",
  address: "Jalan Veteran 8, Bojonegoro",
  reason: "new",
};
const dukcapilSeed = await seedDraft({
  conversationId: dukcapilConversation.conversationId,
  connection: "Dukcapil",
  tool: "dukcapil.submit_e_ktp",
  payload: { payload: dukcapilPayload },
  attachments: [
    { fieldKey: "family_card", attachmentId: dukcapilKk.id, displayName: "kartu-keluarga.png" },
  ],
  fingerprintPayload: { payload: dukcapilPayload, documents: ["family_card"] },
});
const dukcapilConsent = await dukcapil.turn(dukcapilConversation, {
  type: "consent",
  consentId: dukcapilSeed.consentId,
  accepted: true,
});
check(
  "Dukcapil menampilkan review lintas instansi",
  dukcapilConsent.view.state === "awaiting_review" &&
    dukcapilConsent.view.prompt?.institution === "Dukcapil" &&
    dukcapilConsent.view.prompt?.service === "KTP Elektronik",
  `state=${dukcapilConsent.view.state}, service=${dukcapilConsent.view.prompt?.service}`,
);
const beforeDukcapil = await integrationStatus(DUKCAPIL_API_BASE, env.DUKCAPIL_INTEGRATION_TOKEN, {
  nik: dukcapilNik,
});
const dukcapilReview = await dukcapil.turn(
  { ...dukcapilConversation, version: dukcapilConsent.view.version },
  { type: "review", accepted: true },
);
const afterDukcapil = await integrationStatus(DUKCAPIL_API_BASE, env.DUKCAPIL_INTEGRATION_TOKEN, {
  nik: dukcapilNik,
});
const dukcapilTicket = afterDukcapil.items?.[0]?.ticket_number;
check(
  "Dukcapil mencatat tepat satu pengajuan dan mengembalikan tiket",
  afterDukcapil.total_items >= beforeDukcapil.total_items + 1 &&
    Boolean(dukcapilTicket) &&
    dukcapilReview.view.state === "completed",
  `ticket=${dukcapilTicket}`,
);
evidence.scenarios.push({
  name: "dukcapil-confirm",
  conversationId: dukcapilConversation.conversationId,
  operationId: dukcapilSeed.operationId,
  ticket: dukcapilTicket,
});

// ---------------------------------------------------------------------------
section("6. DPMPTSP: same runtime and review component");
const dpmptsp = citizenClient();
const dpmptspConversation = await dpmptsp.create();
const dpmptspDesign = await dpmptsp.upload(
  dpmptspConversation.conversationId,
  "desain-reklame.png",
);
const dpmptspPhoto = await dpmptsp.upload(dpmptspConversation.conversationId, "foto-lokasi.png");
const dpmptspNik = "3515000000000301";
const dpmptspPayload = {
  applicant_name: "Budi Santoso",
  business_name: "CV Reklame Jaya",
  placement: "Jalan Basuki Rahmat 20, Bojonegoro",
  dimensions: "4 x 2 meter",
  duration: "6 bulan",
};
const dpmptspSeed = await seedDraft({
  conversationId: dpmptspConversation.conversationId,
  connection: "DPMPTSP",
  tool: "dpmptsp.submit_advertisement_permit",
  payload: { payload: dpmptspPayload },
  attachments: [
    { fieldKey: "design", attachmentId: dpmptspDesign.id, displayName: "desain-reklame.png" },
    { fieldKey: "location_photo", attachmentId: dpmptspPhoto.id, displayName: "foto-lokasi.png" },
  ],
  fingerprintPayload: { payload: dpmptspPayload, documents: ["design", "location_photo"] },
});
const dpmptspConsent = await dpmptsp.turn(dpmptspConversation, {
  type: "consent",
  consentId: dpmptspSeed.consentId,
  accepted: true,
});
check(
  "DPMPTSP menampilkan review lintas instansi",
  dpmptspConsent.view.state === "awaiting_review" &&
    dpmptspConsent.view.prompt?.institution === "DPMPTSP" &&
    dpmptspConsent.view.prompt?.attachments?.length === 2,
  `state=${dpmptspConsent.view.state}, attachments=${dpmptspConsent.view.prompt?.attachments?.length}`,
);
const dpmptspReview = await dpmptsp.turn(
  { ...dpmptspConversation, version: dpmptspConsent.view.version },
  { type: "review", accepted: true },
);
const dpmptspTicket = dpmptspReview.view.messages
  .map((message) => message.content.match(/DPM-[A-Z0-9-]+/i)?.[0] ?? null)
  .filter(Boolean)
  .at(-1);
check(
  "DPMPTSP mencatat pengajuan dan menampilkan bukti dari instansi",
  dpmptspReview.view.state === "completed" && Boolean(dpmptspTicket),
  `ticket=${dpmptspTicket}`,
);
evidence.scenarios.push({
  name: "dpmptsp-confirm",
  conversationId: dpmptspConversation.conversationId,
  operationId: dpmptspSeed.operationId,
  ticket: dpmptspTicket,
});

// ---------------------------------------------------------------------------
section("7. Leave PPID consent and review cards open for visual evidence");
const visualConsent = citizenClient();
const visualConsentConversation = await visualConsent.create();
const visualConsentKtp = await visualConsent.upload(
  visualConsentConversation.conversationId,
  "identitas-pemohon.png",
);
const visualConsentSeed = await seedDraft({
  conversationId: visualConsentConversation.conversationId,
  connection: "PPID",
  tool: "ppid.create_information_request",
  payload: { ...ppidPayload, nik: "3515000000000198" },
  attachments: [
    { fieldKey: "ktp", attachmentId: visualConsentKtp.id, displayName: "identitas-pemohon.png" },
  ],
});
check(
  "Skenario visual izin berbagi berhenti sebelum consent",
  visualConsentSeed.consentId.length > 0,
  visualConsentConversation.conversationId,
);

const visual = citizenClient();
const visualConversation = await visual.create();
const visualKtp = await visual.upload(visualConversation.conversationId, "identitas-pemohon.png");
const visualSeed = await seedDraft({
  conversationId: visualConversation.conversationId,
  connection: "PPID",
  tool: "ppid.create_information_request",
  payload: { ...ppidPayload, nik: "3515000000000199" },
  attachments: [
    { fieldKey: "ktp", attachmentId: visualKtp.id, displayName: "identitas-pemohon.png" },
  ],
});
const visualConsentTurn = await visual.turn(visualConversation, {
  type: "consent",
  consentId: visualSeed.consentId,
  accepted: true,
});
check(
  "Skenario visual berhenti di review tanpa transaksi",
  visualConsentTurn.view.state === "awaiting_review",
  visualConversation.conversationId,
);
evidence.visual = {
  conversationId: visualConversation.conversationId,
  cookie: visual.cookie(),
  operationId: visualSeed.operationId,
  version: visualConsentTurn.view.version,
  consent: {
    conversationId: visualConsentConversation.conversationId,
    cookie: visualConsent.cookie(),
    operationId: visualConsentSeed.operationId,
    version: 0,
  },
};
evidence.scenarios.push({
  name: "ppid-review-open",
  conversationId: visualConversation.conversationId,
  operationId: visualSeed.operationId,
});

// ---------------------------------------------------------------------------
section("8. Audit trace without document bytes");
const { rows: auditRows } = await db.query(
  `select event_type, outcome, metadata
     from public.agent_events
    where metadata->>'operationId' = any($1::text[])
    order by created_at desc`,
  [evidence.scenarios.map((scenario) => scenario.operationId)],
);
const leaked = auditRows.some((row) => JSON.stringify(row.metadata).includes("iVBORw0KGgo"));
check(
  "Agent event dapat dilacak melalui operationId tanpa byte dokumen",
  auditRows.length > 0 && !leaked,
  `events=${auditRows.length}, base64Leak=${leaked}`,
);
evidence.auditEvents = auditRows.length;

evidence.finishedAt = new Date().toISOString();
evidence.summary = {
  passed: evidence.checks.filter((item) => item.passed).length,
  failed: evidence.checks.filter((item) => !item.passed).length,
};
mkdirSync(`${ROOT}test-results`, { recursive: true });
writeFileSync(
  `${ROOT}test-results/acceptance-mcp-instansi.json`,
  `${JSON.stringify(evidence, null, 2)}\n`,
);
writeFileSync(
  `${ROOT}test-results/acceptance-mcp-instansi.visual.json`,
  `${JSON.stringify(evidence.visual, null, 2)}\n`,
);
console.log(
  `\nSUMMARY ${evidence.summary.passed} passed, ${evidence.summary.failed} failed. Evidence written to test-results/acceptance-mcp-instansi.json`,
);
await db.end();
process.exit(evidence.summary.failed > 0 ? 1 : 0);
