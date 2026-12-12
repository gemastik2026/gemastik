/**
 * Deterministic acceptance harness for the interactive Gov-Agent form.
 *
 * It drives the public citizen API, seeds only the service activation (the
 * model is not needed for form autosave, submission consent, and dispatch), and
 * dispatches a real PPID transaction through the institution MCP server.
 *
 * Usage (stack already running):
 *   node scripts/acceptance-formulir-interaktif.mjs
 */
import { createHash, randomInt, randomUUID } from "node:crypto";
import http from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import pg from "pg";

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
const API = process.env.API_BASE ?? "http://localhost:4000/api";
const ORIGIN = "http://localhost:3000";
const STAMP = new Date().toISOString().replaceAll(/[:.]/g, "-");
const EVIDENCE_DIR = `${ROOT}docs/evidence/perbaikan-formulir-${STAMP.slice(0, 10)}`;
const checks = [];
const artifacts = {};

const db = new pg.Client({
  connectionString: `postgres://${env.POSTGRES_USER}:${env.POSTGRES_PASSWORD}@127.0.0.1:5432/${env.POSTGRES_DB}`,
});
await db.connect();

function record(name, ok, detail = null) {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  if (!ok) throw new Error(`CHECK_FAILED: ${name} ${detail ? JSON.stringify(detail) : ""}`);
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function jar() {
  const cookies = new Map();
  return {
    async request(path, init = {}) {
      const headers = { Origin: ORIGIN, ...(init.headers ?? {}) };
      if (cookies.size > 0) {
        headers.Cookie = [...cookies.entries()]
          .map(([name, value]) => `${name}=${value}`)
          .join("; ");
      }
      const response = await fetch(`${API}${path}`, { ...init, headers });
      for (const entry of response.headers.getSetCookie?.() ?? []) {
        const [pair] = entry.split(";");
        const index = pair.indexOf("=");
        cookies.set(pair.slice(0, index), pair.slice(index + 1));
      }
      return response;
    },
    async json(path, init = {}) {
      const response = await this.request(path, init);
      const text = await response.text();
      let body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      return { status: response.status, ok: response.ok, body, headers: response.headers };
    },
    async ndjson(path, init = {}) {
      const response = await this.request(path, init);
      const text = await response.text();
      const events = text
        .split("\n")
        .filter(Boolean)
        .flatMap((line) => {
          try {
            return [JSON.parse(line)];
          } catch {
            return [];
          }
        });
      return { status: response.status, ok: response.ok, events, text };
    },
  };
}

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
    request.on("error", (error) =>
      reject(new Error(`upload request to ${target.origin} failed: ${error.message}`)),
    );
    request.end(bytes);
  });
}

async function uploadFormDocument(citizen, conversationId, fieldKey, bytes, displayName, mime) {
  const idempotencyKey = randomUUID();
  const intent = await citizen.json(`/gov-agent/conversations/${conversationId}/attachments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      displayName,
      declaredMime: mime,
      declaredBytes: bytes.length,
      idempotencyKey,
      purpose: "form_requirement",
      formFieldKey: fieldKey,
    }),
  });
  expect(intent.ok, `upload intent failed: ${JSON.stringify(intent.body)}`);
  await putBytes(intent.body.uploadUrl, bytes, mime);
  const finalized = await citizen.json(
    `/gov-agent/conversations/${conversationId}/attachments/${intent.body.attachmentId}/finalize`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idempotencyKey }),
    },
  );
  expect(finalized.ok, `finalize failed: ${JSON.stringify(finalized.body)}`);
  const status = await citizen.json(
    `/gov-agent/conversations/${conversationId}/attachments/${intent.body.attachmentId}`,
  );
  expect(status.ok, `attachment status failed: ${JSON.stringify(status.body)}`);
  expect(
    status.body.transportState === "ready",
    `attachment not ready: ${JSON.stringify(status.body)}`,
  );
  return { attachmentId: intent.body.attachmentId, status: status.body };
}

try {
  mkdirSync(EVIDENCE_DIR, { recursive: true });

  // 1. Refresh discovery so the new form metadata from the PPID MCP server is
  // part of the very revision the platform serves.
  const admin = jar();
  const login = await admin.json("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: env.BOOTSTRAP_ADMIN_EMAIL,
      password: env.BOOTSTRAP_ADMIN_PASSWORD,
    }),
  });
  expect(login.ok, `admin login failed: ${JSON.stringify(login.body)}`);
  const connections = await db.query(
    `select id, name, endpoint from public.mcp_connections
      where endpoint ilike '%ppid-mcp-server%' or name ilike '%ppid%'
      order by created_at limit 1`,
  );
  expect(connections.rows[0], "PPID MCP connection not found");
  const connection = connections.rows[0];
  artifacts.connection = connection;
  let discoveryNote = null;
  try {
    const discovered = await admin.json(`/platform/mcp/connections/${connection.id}/discover`, {
      method: "POST",
    });
    if (discovered.ok) {
      discoveryNote = {
        revision: discovered.body.revision,
        toolCount: discovered.body.tools?.length,
      };
    } else {
      discoveryNote = { warning: discovered.body };
    }
  } catch (error) {
    discoveryNote = { warning: error instanceof Error ? error.message : String(error) };
  }

  const tool = await db.query(
    `select t.name, t.capability_metadata, t.input_schema, t.discovery_revision
       from public.mcp_tools t
      where t.connection_id = $1 and t.name = 'ppid.create_information_request'
        and t.is_active
      order by t.discovery_revision desc limit 1`,
    [connection.id],
  );
  expect(tool.rows[0], "PPID create tool not found after discovery");
  const metadata = tool.rows[0].capability_metadata;
  const formMeta = metadata["gov.gemastik/form"];
  expect(formMeta, "gov.gemastik/form metadata missing");
  const discoveryOk = Boolean(formMeta);
  record("Kontrak form PPID tersedia pada revisi aktif", discoveryOk, {
    discoveryNote,
    revision: tool.rows[0].discovery_revision,
  });
  expect(formMeta.groups?.length >= 4, "form groups missing");
  expect(
    formMeta.fields?.some((field) => field.path === "tujuan_penggunaan"),
    "tujuan_penggunaan hint missing",
  );
  expect(metadata["gov.gemastik/review"]?.documents?.length === 2, "KTP/TOR review docs missing");
  expect(
    metadata["gov.gemastik/formUiResource"] === "ui://ppid/permohonan-informasi.html",
    "form UI resource metadata missing",
  );
  artifacts.formMeta = formMeta;

  const skill = await db.query(
    `select s.id, s.revision, s.digest, s.uri, s.name
       from public.mcp_skills s
      where s.connection_id = $1 and s.uri like '%permohonan-informasi/SKILL.md'
        and s.is_active
      order by s.revision desc limit 1`,
    [connection.id],
  );
  expect(skill.rows[0], "PPID information skill not found");
  artifacts.skill = skill.rows[0];

  // 2. Two citizen conversations. The second one proves server-side ownership.
  const citizen = jar();
  const otherCitizen = jar();
  const conversation = (await citizen.json("/gov-agent/conversations", { method: "POST" })).body;
  const otherConversation = (
    await otherCitizen.json("/gov-agent/conversations", { method: "POST" })
  ).body;
  expect(conversation?.conversationId, "citizen conversation not created");
  expect(otherConversation?.conversationId, "second citizen conversation not created");

  for (const id of [conversation.conversationId, otherConversation.conversationId]) {
    await db.query(
      `insert into public.agent_service_sessions (
         conversation_id, active_skill_id, active_revision_id, active_connection_id,
         active_skill_name, active_institution_name, active_skill_revision,
         active_digest, activation_version
       ) values ($1, $2, $2, $3, $4, 'PPID', $5, $6, 1)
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
        id,
        skill.rows[0].id,
        connection.id,
        skill.rows[0].name,
        skill.rows[0].revision,
        skill.rows[0].digest,
      ],
    );
  }

  console.error("STEP open-draft");
  // 3. Open the form and verify the standard contract.
  const opened = await citizen.json(
    `/gov-agent/conversations/${conversation.conversationId}/drafts`,
    { method: "POST" },
  );
  expect(opened.ok, `open draft failed: ${JSON.stringify(opened.body)}`);
  const draft = opened.body;
  artifacts.open = draft;
  expect(!("proposals" in draft), "form state must not expose change proposals");
  const legacyProposalRoute = await citizen.json(
    `/gov-agent/conversations/${conversation.conversationId}/drafts/${draft.draftId}/proposals`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    },
  );
  expect(legacyProposalRoute.status === 404, "legacy proposal route must be removed");
  record("Usulan perubahan dihapus dari state dan API", true);
  expect(draft.revision === 1, "initial draft revision must be 1");
  expect(
    draft.definition.groups.map((group) => group.label).includes("Identitas pemohon"),
    "identity group missing",
  );
  expect(
    draft.definition.groups.map((group) => group.label).includes("Detail informasi"),
    "details group missing",
  );
  expect(
    draft.definition.groups.map((group) => group.label).includes("Cara memperoleh informasi"),
    "access group missing",
  );
  expect(
    draft.definition.groups.map((group) => group.label).includes("Dokumen"),
    "documents group missing",
  );
  const field = (path) => draft.definition.fields.find((entry) => entry.path === path);
  expect(field("tujuan_penggunaan")?.control === "textarea", "tujuan control must be textarea");
  expect(field("cara_memperoleh")?.control === "select", "cara_memperoleh must be select");
  expect(
    field("cara_memperoleh")
      ?.options.map((option) => option.value)
      .join(",") === "melihat_membaca,mendengarkan,salinan",
    "cara_memperoleh options mismatch",
  );
  expect(field("nik")?.required === true, "NIK must be required");
  expect(field("nik")?.secret === true, "NIK must be marked private");
  expect(
    draft.definition.documents.find((document) => document.fieldKey === "ktp")?.required === true,
    "KTP must be required",
  );
  expect(
    draft.definition.documents.find((document) => document.fieldKey === "tor")?.required === false,
    "TOR must be optional",
  );
  record("Kontrak formulir PPID cocok dengan schema MCP", true, {
    fields: draft.definition.fields.length,
    documents: draft.definition.documents.length,
  });

  // 4. Save, replay, stale-tab conflict, and ownership.
  const patch = (input) =>
    citizen.json(
      `/gov-agent/conversations/${conversation.conversationId}/drafts/${draft.draftId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );

  const firstSave = await patch({
    baseRevision: 1,
    changeId: "acceptance-save-1",
    changes: [{ fieldKey: "nama_lengkap", value: "Budi Santoso" }],
    documents: [],
  });
  expect(
    firstSave.ok && firstSave.body.revision === 2,
    `first save failed: ${JSON.stringify(firstSave.body)}`,
  );
  const replay = await patch({
    baseRevision: 1,
    changeId: "acceptance-save-1",
    changes: [{ fieldKey: "nama_lengkap", value: "Budi Santoso" }],
    documents: [],
  });
  expect(replay.ok && replay.body.revision === 2, "identical save must replay one revision");
  const stale = await patch({
    baseRevision: 1,
    changeId: "acceptance-stale-tab",
    changes: [{ fieldKey: "tujuan_penggunaan", value: "Skripsi" }],
    documents: [],
  });
  expect(
    stale.status === 409 && stale.body.error === "FORM_DRAFT_REVISION_CONFLICT",
    "stale tab must be rejected with 409",
  );
  const otherRead = await otherCitizen.json(
    `/gov-agent/conversations/${conversation.conversationId}/drafts/${draft.draftId}`,
  );
  expect(otherRead.status === 404, "another citizen must not read the draft");
  const otherPatch = await otherCitizen.json(
    `/gov-agent/conversations/${conversation.conversationId}/drafts/${draft.draftId}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseRevision: 2,
        changeId: "other-citizen",
        changes: [{ fieldKey: "nama_lengkap", value: "Mallory" }],
        documents: [],
      }),
    },
  );
  expect(otherPatch.status === 404, "another citizen must not patch the draft");
  const reload = await citizen.json(
    `/gov-agent/conversations/${conversation.conversationId}/drafts/${draft.draftId}`,
  );
  expect(reload.ok && reload.body.revision === 2, "draft must survive reload");
  expect(reload.body.values.nama_lengkap === "Budi Santoso", "saved value must be restored");
  record("Simpan parsial, replay, konflik dua tab, dan kepemilikan", true, {
    revision: reload.body.revision,
  });

  console.error("STEP documents");
  // 5. Separate requirement document queue with a specific read consent.
  const textDocument = Buffer.from(
    `KARTU TANDA PENDUDUK (sintetis)\nNama: Budi Santoso\nNIK: 3520010101010001\n`,
    "utf8",
  );
  const uploadedText = await uploadFormDocument(
    citizen,
    conversation.conversationId,
    "ktp",
    textDocument,
    "ktp-sintetis.txt",
    "text/plain",
  );
  const attachText = await patch({
    baseRevision: 2,
    changeId: "acceptance-doc-text",
    changes: [],
    documents: [{ fieldKey: "ktp", attachmentId: uploadedText.attachmentId }],
  });
  expect(attachText.ok && attachText.body.revision === 3, "KTP reference not saved");
  expect(attachText.body.documents.ktp.checksum.length === 64, "document digest missing");
  const consent = await citizen.json(
    `/gov-agent/conversations/${conversation.conversationId}/drafts/${draft.draftId}/documents/ktp/consent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        purpose: "Membaca KTP sintetis untuk membantu mengisi identitas formulir.",
      }),
    },
  );
  expect(consent.ok, `document consent failed: ${JSON.stringify(consent.body)}`);
  const read = await citizen.json(
    `/gov-agent/conversations/${conversation.conversationId}/drafts/${draft.draftId}/documents/ktp/read`,
    { method: "POST" },
  );
  expect(
    read.ok && read.body.status === "ready",
    `document read failed: ${JSON.stringify(read.body)}`,
  );
  expect(read.body.text.includes("3520010101010001"), "extracted NIK missing");
  const identitySaved = await patch({
    baseRevision: attachText.body.revision,
    changeId: "acceptance-identity-from-document",
    changes: [{ fieldKey: "nik", value: "3520010101010001" }],
    documents: [],
  });
  expect(
    identitySaved.ok && identitySaved.body.values.nik === "3520010101010001",
    "document-assisted identity must save through the normal draft PATCH",
  );
  record("Bantuan dokumen menyimpan langsung ke draf", true);

  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const uploadedPng = await uploadFormDocument(
    citizen,
    conversation.conversationId,
    "ktp",
    png,
    "ktp-sintetis.png",
    "image/png",
  );
  const replace = await patch({
    baseRevision: identitySaved.body.revision,
    changeId: "acceptance-doc-replace",
    changes: [],
    documents: [{ fieldKey: "ktp", attachmentId: uploadedPng.attachmentId }],
  });
  expect(replace.ok, "replacement KTP failed");
  const staleConsent = await citizen.json(
    `/gov-agent/conversations/${conversation.conversationId}/drafts/${draft.draftId}/documents/ktp/read`,
    { method: "POST" },
  );
  expect(
    staleConsent.status === 403 && staleConsent.body.error === "FORM_DOCUMENT_CONSENT_REQUIRED",
    "a replaced document must not reuse the old read consent",
  );
  record("Dokumen persyaratan, izin baca terpisah, ganti KTP membatalkan izin lama", true, {
    textChecksum: attachText.body.documents.ktp.checksum,
    replacement: uploadedPng.attachmentId,
  });

  console.error("STEP fill-and-submit");
  // 6. Fill the draft, validate it, then submit directly from the form.
  const suffix = String(randomInt(100_000, 999_999));
  const nik = `3520${String(randomInt(10_000_000, 99_999_999))}${suffix.slice(0, 4)}`.slice(0, 16);
  const values = {
    nama_lengkap: `Budi Santoso ${suffix}`,
    nik,
    alamat: "Jl. Contoh No. 1, Bojonegoro",
    pekerjaan: "Mahasiswa",
    no_telpon: `08${String(randomInt(10_000_000, 99_999_999))}`,
    email: `warga-${suffix}@example.test`,
    rincian_informasi: "Data anggaran pembangunan jalan tahun 2025 untuk skripsi.",
    tujuan_penggunaan: "Untuk keperluan administrasi internal.",
    cara_memperoleh: "salinan",
    cara_mendapatkan_salinan: "email",
  };
  const current = await citizen.json(
    `/gov-agent/conversations/${conversation.conversationId}/drafts/${draft.draftId}`,
  );
  const researchDraft = await patch({
    baseRevision: current.body.revision,
    changeId: "acceptance-fill-research",
    changes: Object.entries({ ...values, tujuan_penggunaan: "Untuk menyusun skripsi." }).map(
      ([fieldKey, value]) => ({ fieldKey, value }),
    ),
    documents: [],
  });
  expect(researchDraft.ok, "research draft must save");
  const missingTor = await citizen.json(
    `/gov-agent/conversations/${conversation.conversationId}/drafts/${draft.draftId}/submit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseRevision: researchDraft.body.revision }),
    },
  );
  expect(
    missingTor.ok &&
      missingTor.body.status === "invalid" &&
      missingTor.body.errors.some((issue) => issue.fieldKey === "tor"),
    `research purpose without TOR must fail validation at the document field: ${JSON.stringify(missingTor.body)}`,
  );
  record("Tujuan penelitian tanpa TOR ditolak sebelum transaksi", true);
  const filled = await patch({
    baseRevision: researchDraft.body.revision,
    changeId: "acceptance-fill",
    changes: Object.entries(values).map(([fieldKey, value]) => ({ fieldKey, value })),
    documents: [],
  });
  expect(filled.ok, `fill failed: ${JSON.stringify(filled.body)}`);
  const beforeSubmit = await citizen.json(
    `/gov-agent/conversations/${conversation.conversationId}`,
  );
  expect(
    beforeSubmit.body.prompt === null,
    "form submission must not create a separate review card",
  );
  record("Validasi dan persetujuan berada di satu tombol Kirim", true);

  console.error("STEP transaction");
  const submit = () =>
    citizen.json(
      `/gov-agent/conversations/${conversation.conversationId}/drafts/${draft.draftId}/submit`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseRevision: filled.body.revision }),
      },
    );
  const concurrent = await Promise.all([submit(), submit()]);
  const completed = concurrent.find(
    (response) => response.ok && response.body.status === "submitted",
  );
  expect(
    completed?.body.ticketNumber,
    `submit did not produce a ticket: ${JSON.stringify(concurrent)}`,
  );
  const ticket = completed.body.ticketNumber;
  const submitReplay = await submit();
  expect(
    submitReplay.ok && submitReplay.body.ticketNumber === ticket,
    "replay must return the original ticket",
  );
  const transactionView = (
    await citizen.json(`/gov-agent/conversations/${conversation.conversationId}`)
  ).body;
  expect(transactionView.prompt === null, "direct submit must not display a review card");
  expect(
    transactionView.messages.filter((message) => message.content.includes(ticket)).length === 1,
    "one official receipt must appear in chat",
  );
  const submitted = await db.query(
    `select count(*)::int as count from public.agent_operations
      where conversation_id = $1 and state = 'submitted'`,
    [conversation.conversationId],
  );
  expect(submitted.rows[0]?.count === 1, "exactly one submitted operation expected");
  record("Klik Kirim bersamaan dan pengulangan menghasilkan satu transaksi PPID", true, {
    ticket,
    statuses: concurrent.map((response) => response.body.status),
  });

  console.error("STEP app");
  // 8. MCP Apps host: fetch the sandboxed UI resource for the next active draft.
  const reopened = await citizen.json(
    `/gov-agent/conversations/${conversation.conversationId}/drafts`,
    { method: "POST" },
  );
  expect(reopened.ok, `reopen draft failed: ${JSON.stringify(reopened.body)}`);
  const appResponse = await citizen.request(
    `/gov-agent/conversations/${conversation.conversationId}/drafts/${reopened.body.draftId}/app`,
  );
  const appHtml = await appResponse.text();
  expect(appResponse.status === 200, `form app status ${appResponse.status}`);
  expect(
    (appResponse.headers.get("content-security-policy") ?? "").includes("sandbox allow-scripts"),
    "form app must be sandboxed",
  );
  expect(appHtml.includes("Formulir PPID"), "form app HTML missing expected content");
  record("Host MCP Apps menyajikan resource ui:// dalam sandbox", true, {
    bytes: Buffer.byteLength(appHtml),
    sha256: createHash("sha256").update(appHtml).digest("hex"),
    draftId: reopened.body.draftId,
  });

  // 9. Per-service pilot switches are independent.
  await db.query(
    `insert into public.agent_service_form_settings (skill_id, forms_enabled, ai_enabled, mcp_apps_enabled)
     values ($1, false, true, true)
     on conflict (skill_id) do update set forms_enabled = false, ai_enabled = true, mcp_apps_enabled = true`,
    [skill.rows[0].id],
  );
  const formsOff = await citizen.json(
    `/gov-agent/conversations/${conversation.conversationId}/drafts`,
    { method: "POST" },
  );
  expect(formsOff.status === 404, "forms switch must hide the form");
  await db.query(
    `update public.agent_service_form_settings
        set forms_enabled = true, ai_enabled = false, mcp_apps_enabled = true
      where skill_id = $1`,
    [skill.rows[0].id],
  );
  const aiOff = await citizen.json(
    `/gov-agent/conversations/${conversation.conversationId}/drafts`,
    { method: "POST" },
  );
  expect(aiOff.ok && aiOff.body.switches.aiHelp === false, "AI switch must be independent");
  await db.query(
    `update public.agent_service_form_settings
        set ai_enabled = true, mcp_apps_enabled = false
      where skill_id = $1`,
    [skill.rows[0].id],
  );
  const appsOff = await citizen.request(
    `/gov-agent/conversations/${conversation.conversationId}/drafts/${aiOff.body.draftId}/app`,
  );
  expect(appsOff.status === 404, "MCP Apps switch must be independent");
  await db.query(
    `update public.agent_service_form_settings
        set ai_enabled = true, mcp_apps_enabled = true
      where skill_id = $1`,
    [skill.rows[0].id],
  );
  record("Sakelar formulir dan bantuan AI terpisah per layanan", true, {
    aiHelp: aiOff.body.switches.aiHelp,
    mcpAppsOffStatus: appsOff.status,
  });

  await db.query(`delete from public.agent_service_form_settings where skill_id = $1`, [
    skill.rows[0].id,
  ]);

  const summary = {
    startedAt: checks[0]?.at ?? null,
    finishedAt: new Date().toISOString(),
    passed: checks.filter((check) => check.ok).length,
    failed: checks.filter((check) => !check.ok).length,
    checks,
  };
  writeFileSync(
    `${EVIDENCE_DIR}/acceptance-formulir.json`,
    JSON.stringify({ summary, artifacts }, null, 2),
  );
  writeFileSync(
    `${EVIDENCE_DIR}/acceptance-formulir.txt`,
    [
      "Interactive form acceptance",
      `API: ${API}`,
      `Connection: ${connection.name} (${connection.id})`,
      `Conversation: ${conversation.conversationId}`,
      `Draft: ${draft.draftId}`,
      `Ticket: ${ticket}`,
      "",
      ...checks.map((check) => `[${check.ok ? "PASS" : "FAIL"}] ${check.name}`),
      "",
      `SUMMARY ${summary.passed}/${checks.length} checks passed`,
    ].join("\n"),
  );
  console.log(`EVIDENCE ${EVIDENCE_DIR}`);
  console.log(`SUMMARY ${summary.passed}/${checks.length} checks passed`);
} catch (error) {
  const summary = {
    startedAt: checks[0]?.at ?? null,
    finishedAt: new Date().toISOString(),
    passed: checks.filter((check) => check.ok).length,
    failed: checks.filter((check) => !check.ok).length,
    error: error instanceof Error ? error.stack : String(error),
    checks,
  };
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  writeFileSync(
    `${EVIDENCE_DIR}/acceptance-formulir.json`,
    JSON.stringify({ summary, artifacts }, null, 2),
  );
  writeFileSync(
    `${EVIDENCE_DIR}/acceptance-formulir.txt`,
    [
      "Interactive form acceptance (FAILED)",
      ...checks.map((check) => `[${check.ok ? "PASS" : "FAIL"}] ${check.name}`),
      "",
      error instanceof Error ? error.stack : String(error),
    ].join("\n"),
  );
  console.error(error);
  console.error(`EVIDENCE ${EVIDENCE_DIR}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
