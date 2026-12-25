import { sanitizeEvidence } from "./lib/evidence.ts";
import { stringifyJson } from "./lib/json.ts";
import { createHash, randomInt, randomUUID } from "node:crypto";
import http from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import pg from "pg";

type JsonRecord = Record<string, unknown>;
type RequestInitJson = Omit<RequestInit, "headers"> & { headers?: Record<string, string> };
type Check = { name: string; ok: boolean; detail: unknown; at: string };
type JarResponse = { status: number; ok: boolean; body: unknown; headers: Headers };
type Jar = {
  request(path: string, init?: RequestInitJson): Promise<Response>;
  json(path: string, init?: RequestInitJson): Promise<JarResponse>;
  ndjson(
    path: string,
    init?: RequestInitJson,
  ): Promise<{ status: number; ok: boolean; events: unknown[]; text: string }>;
};

function sanitizeText(value: string): string {
  const sanitized = sanitizeEvidence(value);
  if (typeof sanitized !== "string") throw new Error("sanitized evidence must be text");
  return sanitized;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function prop(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function asRecord(value: unknown, label: string): JsonRecord {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  return value;
}

function asString(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  return value;
}

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const env: Record<string, string> = Object.fromEntries(
  readFileSync(`${ROOT}.env`, "utf8")
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith("#") && line.includes("="))
    .map((line): [string, string] => {
      const index = line.indexOf("=");
      return [line.slice(0, index), line.slice(index + 1).trim()];
    }),
);
const API = process.env["API_BASE"] ?? "http://localhost:4000/api";
const ORIGIN = "http://localhost:3000";
const STAMP = new Date().toISOString().replaceAll(/[:.]/g, "-");
const EVIDENCE_DIR = `${ROOT}test-results/evidence/perbaikan-formulir-${STAMP.slice(0, 10)}`;
const checks: Check[] = [];
const artifacts: Record<string, unknown> = {};

const db = new pg.Client({
  connectionString: `postgres://${String(env["POSTGRES_USER"])}:${String(env["POSTGRES_PASSWORD"])}@127.0.0.1:5432/${String(env["POSTGRES_DB"])}`,
});
await db.connect();

function record(name: string, ok: boolean, detail: unknown = null): void {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  if (!ok) throw new Error(`CHECK_FAILED: ${name} ${detail ? stringifyJson(detail) : ""}`);
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function jar(): Jar {
  const cookies = new Map<string, string>();
  return {
    async request(path: string, init: RequestInitJson = {}): Promise<Response> {
      const headers: Record<string, string> = { Origin: ORIGIN, ...(init.headers ?? {}) };
      if (cookies.size > 0) {
        headers["Cookie"] = [...cookies.entries()]
          .map(([name, value]) => `${name}=${value}`)
          .join("; ");
      }
      const response = await fetch(`${API}${path}`, { ...init, headers });
      for (const entry of response.headers.getSetCookie()) {
        const [pair = ""] = entry.split(";");
        const index = pair.indexOf("=");
        cookies.set(pair.slice(0, index), pair.slice(index + 1));
      }
      return response;
    },
    async json(path: string, init: RequestInitJson = {}): Promise<JarResponse> {
      const response = await this.request(path, init);
      const text = await response.text();
      let body: unknown;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      return { status: response.status, ok: response.ok, body, headers: response.headers };
    },
    async ndjson(
      path: string,
      init: RequestInitJson = {},
    ): Promise<{ status: number; ok: boolean; events: unknown[]; text: string }> {
      const response = await this.request(path, init);
      const text = await response.text();
      const events = text
        .split("\n")
        .filter(Boolean)
        .flatMap((line): unknown[] => {
          try {
            const parsed: unknown = JSON.parse(line);
            return [parsed];
          } catch {
            return [];
          }
        });
      return { status: response.status, ok: response.ok, events, text };
    },
  };
}

function putBytes(url: string, bytes: Buffer, mime: string): Promise<void> {
  const target = new URL(url);
  return new Promise<void>((resolve, reject) => {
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
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          if (response.statusCode && response.statusCode >= 200 && response.statusCode < 300) {
            resolve();
          } else {
            reject(
              new Error(
                `upload ${String(response.statusCode)} ${Buffer.concat(chunks).toString("utf8")}`,
              ),
            );
          }
        });
      },
    );
    request.on("error", (error: Error) => {
      reject(new Error(`upload request to ${target.origin} failed: ${error.message}`));
    });
    request.end(bytes);
  });
}

async function uploadFormDocument(
  citizen: Jar,
  conversationId: string,
  fieldKey: string,
  bytes: Buffer,
  displayName: string,
  mime: string,
): Promise<{ attachmentId: string; status: JsonRecord }> {
  const idempotencyKey = randomUUID();
  const intent = await citizen.json(`/gov-agent/conversations/${conversationId}/attachments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: stringifyJson({
      displayName,
      declaredMime: mime,
      declaredBytes: bytes.length,
      idempotencyKey,
      purpose: "form_requirement",
      formFieldKey: fieldKey,
    }),
  });
  expect(intent.ok, `upload intent failed: ${stringifyJson(intent.body)}`);
  const intentBody = asRecord(intent.body, "upload intent");
  const uploadUrl = asString(intentBody["uploadUrl"], "uploadUrl");
  const attachmentId = asString(intentBody["attachmentId"], "attachmentId");
  await putBytes(uploadUrl, bytes, mime);
  const finalized = await citizen.json(
    `/gov-agent/conversations/${conversationId}/attachments/${attachmentId}/finalize`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ idempotencyKey }),
    },
  );
  expect(finalized.ok, `finalize failed: ${stringifyJson(finalized.body)}`);
  const status = await citizen.json(
    `/gov-agent/conversations/${conversationId}/attachments/${attachmentId}`,
  );
  expect(status.ok, `attachment status failed: ${stringifyJson(status.body)}`);
  const statusBody = asRecord(status.body, "attachment status");
  expect(
    statusBody["transportState"] === "ready",
    `attachment not ready: ${stringifyJson(status.body)}`,
  );
  return { attachmentId, status: statusBody };
}

try {
  mkdirSync(EVIDENCE_DIR, { recursive: true });

  const admin = jar();
  const login = await admin.json("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: stringifyJson({
      email: env["BOOTSTRAP_ADMIN_EMAIL"],
      password: env["BOOTSTRAP_ADMIN_PASSWORD"],
    }),
  });
  expect(login.ok, `admin login failed: ${stringifyJson(login.body)}`);
  const connections = await db.query(
    `select id, name, endpoint from public.mcp_connections
      where endpoint ilike '%ppid-mcp-server%' or name ilike '%ppid%'
      order by created_at limit 1`,
  );
  const connectionRow: unknown = connections.rows[0];
  expect(connectionRow, "PPID MCP connection not found");
  const connection = asRecord(connectionRow, "PPID MCP connection");
  const connectionId = asString(connection["id"], "connection id");
  const connectionName = asString(connection["name"], "connection name");
  artifacts["connection"] = connectionRow;
  let discoveryNote: unknown = null;
  try {
    const discovered = await admin.json(`/platform/mcp/connections/${connectionId}/discover`, {
      method: "POST",
    });
    if (discovered.ok) {
      const discoveredBody = asRecord(discovered.body, "discovery");
      const discoveredTools = discoveredBody["tools"];
      discoveryNote = {
        revision: discoveredBody["revision"],
        toolCount: Array.isArray(discoveredTools) ? discoveredTools.length : undefined,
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
    [connectionId],
  );
  const toolRow: unknown = tool.rows[0];
  expect(toolRow, "PPID create tool not found after discovery");
  const toolRecord = asRecord(toolRow, "PPID create tool");
  const metadata = asRecord(toolRecord["capability_metadata"], "tool capability metadata");
  const formMeta = metadata["gov.gemastik/form"];
  expect(formMeta, "gov.gemastik/form metadata missing");
  const formRecord = asRecord(formMeta, "gov.gemastik/form metadata");
  const discoveryOk = Boolean(formMeta);
  record("Kontrak form PPID tersedia pada revisi aktif", discoveryOk, {
    discoveryNote,
    revision: toolRecord["discovery_revision"],
  });
  const formGroups = formRecord["groups"];
  expect(isUnknownArray(formGroups) && formGroups.length >= 4, "form groups missing");
  const formFields = formRecord["fields"];
  expect(
    isUnknownArray(formFields) &&
      formFields.some((field) => isRecord(field) && field["path"] === "tujuan_penggunaan"),
    "tujuan_penggunaan hint missing",
  );
  const reviewMeta = metadata["gov.gemastik/review"];
  const reviewDocuments = isRecord(reviewMeta) ? reviewMeta["documents"] : undefined;
  expect(
    isUnknownArray(reviewDocuments) && reviewDocuments.length === 2,
    "KTP/TOR review docs missing",
  );
  expect(
    metadata["gov.gemastik/formUiResource"] === "ui://ppid/permohonan-informasi.html",
    "form UI resource metadata missing",
  );
  artifacts["formMeta"] = formMeta;

  const skill = await db.query(
    `select s.id, s.revision, s.digest, s.uri, s.name
       from public.mcp_skills s
      where s.connection_id = $1 and s.uri like '%permohonan-informasi/SKILL.md'
        and s.is_active
      order by s.revision desc limit 1`,
    [connectionId],
  );
  const skillRow: unknown = skill.rows[0];
  expect(skillRow, "PPID information skill not found");
  const skillRecord = asRecord(skillRow, "PPID information skill");
  artifacts["skill"] = skillRow;

  const citizen = jar();
  const otherCitizen = jar();
  const conversationResult = await citizen.json("/gov-agent/conversations", { method: "POST" });
  const otherConversationResult = await otherCitizen.json("/gov-agent/conversations", {
    method: "POST",
  });
  const conversation = conversationResult.body;
  const otherConversation = otherConversationResult.body;
  expect(
    isRecord(conversation) && typeof conversation["conversationId"] === "string",
    "citizen conversation not created",
  );
  expect(
    isRecord(otherConversation) && typeof otherConversation["conversationId"] === "string",
    "second citizen conversation not created",
  );
  const conversationId = conversation["conversationId"];
  const otherConversationId = otherConversation["conversationId"];

  for (const id of [conversationId, otherConversationId]) {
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
        skillRecord["id"],
        connectionId,
        skillRecord["name"],
        skillRecord["revision"],
        skillRecord["digest"],
      ],
    );
  }

  console.error("STEP open-draft");

  const opened = await citizen.json(`/gov-agent/conversations/${conversationId}/drafts`, {
    method: "POST",
  });
  expect(opened.ok, `open draft failed: ${stringifyJson(opened.body)}`);
  const draft = asRecord(opened.body, "open draft");
  artifacts["open"] = draft;
  expect(!("proposals" in draft), "form state must not expose change proposals");
  const draftId = asString(draft["draftId"], "draft id");
  const legacyProposalRoute = await citizen.json(
    `/gov-agent/conversations/${conversationId}/drafts/${draftId}/proposals`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({}),
    },
  );
  expect(legacyProposalRoute.status === 404, "legacy proposal route must be removed");
  record("Usulan perubahan dihapus dari state dan API", true);
  expect(draft["revision"] === 1, "initial draft revision must be 1");
  const definition = asRecord(draft["definition"], "draft definition");
  const groupsRaw = definition["groups"];
  if (!isUnknownArray(groupsRaw)) throw new Error("draft groups missing");
  const groups = groupsRaw;
  expect(
    groups.some((group) => isRecord(group) && group["label"] === "Identitas pemohon"),
    "identity group missing",
  );
  expect(
    groups.some((group) => isRecord(group) && group["label"] === "Detail informasi"),
    "details group missing",
  );
  expect(
    groups.some((group) => isRecord(group) && group["label"] === "Cara memperoleh informasi"),
    "access group missing",
  );
  expect(
    groups.some((group) => isRecord(group) && group["label"] === "Dokumen"),
    "documents group missing",
  );
  const fieldsRaw = definition["fields"];
  if (!isUnknownArray(fieldsRaw)) throw new Error("draft fields missing");
  const fields = fieldsRaw;
  const field = (path: string): JsonRecord | undefined => {
    const entry = fields.find((candidate) => isRecord(candidate) && candidate["path"] === path);
    return isRecord(entry) ? entry : undefined;
  };
  expect(field("tujuan_penggunaan")?.["control"] === "textarea", "tujuan control must be textarea");
  expect(field("cara_memperoleh")?.["control"] === "select", "cara_memperoleh must be select");
  const accessOptions = field("cara_memperoleh")?.["options"];
  const optionValues = isUnknownArray(accessOptions)
    ? accessOptions.map((option) => (isRecord(option) ? option["value"] : undefined))
    : [];
  expect(
    optionValues.join(",") === "melihat_membaca,mendengarkan,salinan",
    "cara_memperoleh options mismatch",
  );
  expect(field("nik")?.["required"] === true, "NIK must be required");
  expect(field("nik")?.["secret"] === true, "NIK must be marked private");
  const documentsRaw = definition["documents"];
  if (!isUnknownArray(documentsRaw)) throw new Error("draft documents missing");
  const documents = documentsRaw;
  const findDocument = (key: string): unknown =>
    documents.find((document) => isRecord(document) && document["fieldKey"] === key);
  expect(prop(findDocument("ktp"), "required") === true, "KTP must be required");
  expect(prop(findDocument("tor"), "required") === false, "TOR must be optional");
  record("Kontrak formulir PPID cocok dengan schema MCP", true, {
    fields: fields.length,
    documents: documents.length,
  });

  const patch = (input: unknown): Promise<JarResponse> =>
    citizen.json(`/gov-agent/conversations/${conversationId}/drafts/${draftId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson(input),
    });

  const firstSave = await patch({
    baseRevision: 1,
    changeId: "acceptance-save-1",
    changes: [{ fieldKey: "nama_lengkap", value: "Budi Santoso" }],
    documents: [],
  });
  expect(
    firstSave.ok && prop(firstSave.body, "revision") === 2,
    `first save failed: ${stringifyJson(firstSave.body)}`,
  );
  const replay = await patch({
    baseRevision: 1,
    changeId: "acceptance-save-1",
    changes: [{ fieldKey: "nama_lengkap", value: "Budi Santoso" }],
    documents: [],
  });
  expect(
    replay.ok && prop(replay.body, "revision") === 2,
    "identical save must replay one revision",
  );
  const stale = await patch({
    baseRevision: 1,
    changeId: "acceptance-stale-tab",
    changes: [{ fieldKey: "tujuan_penggunaan", value: "Skripsi" }],
    documents: [],
  });
  expect(
    stale.status === 409 && prop(stale.body, "error") === "FORM_DRAFT_REVISION_CONFLICT",
    "stale tab must be rejected with 409",
  );
  const otherRead = await otherCitizen.json(
    `/gov-agent/conversations/${conversationId}/drafts/${draftId}`,
  );
  expect(otherRead.status === 404, "another citizen must not read the draft");
  const otherPatch = await otherCitizen.json(
    `/gov-agent/conversations/${conversationId}/drafts/${draftId}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({
        baseRevision: 2,
        changeId: "other-citizen",
        changes: [{ fieldKey: "nama_lengkap", value: "Mallory" }],
        documents: [],
      }),
    },
  );
  expect(otherPatch.status === 404, "another citizen must not patch the draft");
  const reload = await citizen.json(`/gov-agent/conversations/${conversationId}/drafts/${draftId}`);
  expect(reload.ok && prop(reload.body, "revision") === 2, "draft must survive reload");
  expect(
    prop(prop(reload.body, "values"), "nama_lengkap") === "Budi Santoso",
    "saved value must be restored",
  );
  record("Simpan parsial, replay, konflik dua tab, dan kepemilikan", true, {
    revision: prop(reload.body, "revision"),
  });

  console.error("STEP documents");

  const textDocument = Buffer.from(
    `KARTU TANDA PENDUDUK (sintetis)\nNama: Budi Santoso\nNIK: 3520010101010001\n`,
    "utf8",
  );
  const uploadedText = await uploadFormDocument(
    citizen,
    conversationId,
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
  expect(attachText.ok && prop(attachText.body, "revision") === 3, "KTP reference not saved");
  const checksum = prop(prop(prop(attachText.body, "documents"), "ktp"), "checksum");
  expect(typeof checksum === "string" && checksum.length === 64, "document digest missing");
  const consent = await citizen.json(
    `/gov-agent/conversations/${conversationId}/drafts/${draftId}/documents/ktp/consent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({
        purpose: "Membaca KTP sintetis untuk membantu mengisi identitas formulir.",
      }),
    },
  );
  expect(consent.ok, `document consent failed: ${stringifyJson(consent.body)}`);
  const read = await citizen.json(
    `/gov-agent/conversations/${conversationId}/drafts/${draftId}/documents/ktp/read`,
    { method: "POST" },
  );
  expect(
    read.ok && prop(read.body, "status") === "ready",
    `document read failed: ${stringifyJson(read.body)}`,
  );
  const readText = prop(read.body, "text");
  expect(
    typeof readText === "string" && readText.includes("3520010101010001"),
    "extracted NIK missing",
  );
  const identitySaved = await patch({
    baseRevision: prop(attachText.body, "revision"),
    changeId: "acceptance-identity-from-document",
    changes: [{ fieldKey: "nik", value: "3520010101010001" }],
    documents: [],
  });
  expect(
    identitySaved.ok && prop(prop(identitySaved.body, "values"), "nik") === "3520010101010001",
    "document-assisted identity must save through the normal draft PATCH",
  );
  record("Bantuan dokumen menyimpan langsung ke draf", true);

  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const uploadedPng = await uploadFormDocument(
    citizen,
    conversationId,
    "ktp",
    png,
    "ktp-sintetis.png",
    "image/png",
  );
  const replace = await patch({
    baseRevision: prop(identitySaved.body, "revision"),
    changeId: "acceptance-doc-replace",
    changes: [],
    documents: [{ fieldKey: "ktp", attachmentId: uploadedPng.attachmentId }],
  });
  expect(replace.ok, "replacement KTP failed");
  const staleConsent = await citizen.json(
    `/gov-agent/conversations/${conversationId}/drafts/${draftId}/documents/ktp/read`,
    { method: "POST" },
  );
  expect(
    staleConsent.status === 403 &&
      prop(staleConsent.body, "error") === "FORM_DOCUMENT_CONSENT_REQUIRED",
    "a replaced document must not reuse the old read consent",
  );
  record("Dokumen persyaratan, izin baca terpisah, ganti KTP membatalkan izin lama", true, {
    textChecksum: prop(prop(prop(attachText.body, "documents"), "ktp"), "checksum"),
    replacement: uploadedPng.attachmentId,
  });

  console.error("STEP fill-and-submit");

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
    `/gov-agent/conversations/${conversationId}/drafts/${draftId}`,
  );
  const researchDraft = await patch({
    baseRevision: prop(current.body, "revision"),
    changeId: "acceptance-fill-research",
    changes: Object.entries({ ...values, tujuan_penggunaan: "Untuk menyusun skripsi." }).map(
      ([fieldKey, value]) => ({ fieldKey, value }),
    ),
    documents: [],
  });
  expect(researchDraft.ok, "research draft must save");
  const missingTor = await citizen.json(
    `/gov-agent/conversations/${conversationId}/drafts/${draftId}/submit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ baseRevision: prop(researchDraft.body, "revision") }),
    },
  );
  const missingTorErrors = prop(missingTor.body, "errors");
  expect(
    missingTor.ok &&
      prop(missingTor.body, "status") === "invalid" &&
      isUnknownArray(missingTorErrors) &&
      missingTorErrors.some((issue) => isRecord(issue) && issue["fieldKey"] === "tor"),
    `research purpose without TOR must fail validation at the document field: ${stringifyJson(missingTor.body)}`,
  );
  record("Tujuan penelitian tanpa TOR ditolak sebelum transaksi", true);
  const filled = await patch({
    baseRevision: prop(researchDraft.body, "revision"),
    changeId: "acceptance-fill",
    changes: Object.entries(values).map(([fieldKey, value]) => ({ fieldKey, value })),
    documents: [],
  });
  expect(filled.ok, `fill failed: ${stringifyJson(filled.body)}`);
  const beforeSubmit = await citizen.json(`/gov-agent/conversations/${conversationId}`);
  expect(
    prop(beforeSubmit.body, "prompt") === null,
    "form submission must not create a separate review card",
  );
  record("Validasi dan persetujuan berada di satu tombol Kirim", true);

  console.error("STEP transaction");
  const submit = (): Promise<JarResponse> =>
    citizen.json(`/gov-agent/conversations/${conversationId}/drafts/${draftId}/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ baseRevision: prop(filled.body, "revision") }),
    });
  const concurrent = await Promise.all([submit(), submit()]);
  const completed = concurrent.find(
    (response) => response.ok && prop(response.body, "status") === "submitted",
  );
  const ticketValue = prop(completed?.body, "ticketNumber");
  expect(
    typeof ticketValue === "string" && ticketValue.length > 0,
    `submit did not produce a ticket: ${stringifyJson(concurrent)}`,
  );
  const ticket = ticketValue;
  const submitReplay = await submit();
  expect(
    submitReplay.ok && prop(submitReplay.body, "ticketNumber") === ticket,
    "replay must return the original ticket",
  );
  const transactionView = (await citizen.json(`/gov-agent/conversations/${conversationId}`)).body;
  expect(prop(transactionView, "prompt") === null, "direct submit must not display a review card");
  const transactionMessages = prop(transactionView, "messages");
  expect(
    isUnknownArray(transactionMessages) &&
      transactionMessages.filter((message) => {
        const content = prop(message, "content");
        return typeof content === "string" && content.includes(ticket);
      }).length === 1,
    "one official receipt must appear in chat",
  );
  const submitted = await db.query(
    `select count(*)::int as count from public.agent_operations
      where conversation_id = $1 and state = 'submitted'`,
    [conversationId],
  );
  expect(prop(submitted.rows[0], "count") === 1, "exactly one submitted operation expected");
  record("Klik Kirim bersamaan dan pengulangan menghasilkan satu transaksi PPID", true, {
    ticket,
    statuses: concurrent.map((response) => prop(response.body, "status")),
  });

  console.error("STEP app");

  const reopened = await citizen.json(`/gov-agent/conversations/${conversationId}/drafts`, {
    method: "POST",
  });
  expect(reopened.ok, `reopen draft failed: ${stringifyJson(reopened.body)}`);
  const reopenedDraftId = String(prop(reopened.body, "draftId"));
  const appResponse = await citizen.request(
    `/gov-agent/conversations/${conversationId}/drafts/${reopenedDraftId}/app`,
  );
  const appHtml = await appResponse.text();
  expect(appResponse.status === 200, `form app status ${String(appResponse.status)}`);
  expect(
    (appResponse.headers.get("content-security-policy") ?? "").includes("sandbox allow-scripts"),
    "form app must be sandboxed",
  );
  expect(appHtml.includes("Formulir PPID"), "form app HTML missing expected content");
  record("Host MCP Apps menyajikan resource ui:// dalam sandbox", true, {
    bytes: Buffer.byteLength(appHtml),
    sha256: createHash("sha256").update(appHtml).digest("hex"),
    draftId: prop(reopened.body, "draftId"),
  });

  await db.query(
    `insert into public.agent_service_form_settings (skill_id, forms_enabled, ai_enabled, mcp_apps_enabled)
     values ($1, false, true, true)
     on conflict (skill_id) do update set forms_enabled = false, ai_enabled = true, mcp_apps_enabled = true`,
    [skillRecord["id"]],
  );
  const formsOff = await citizen.json(`/gov-agent/conversations/${conversationId}/drafts`, {
    method: "POST",
  });
  expect(formsOff.status === 404, "forms switch must hide the form");
  await db.query(
    `update public.agent_service_form_settings
        set forms_enabled = true, ai_enabled = false, mcp_apps_enabled = true
      where skill_id = $1`,
    [skillRecord["id"]],
  );
  const aiOff = await citizen.json(`/gov-agent/conversations/${conversationId}/drafts`, {
    method: "POST",
  });
  expect(
    aiOff.ok && prop(prop(aiOff.body, "switches"), "aiHelp") === false,
    "AI switch must be independent",
  );
  await db.query(
    `update public.agent_service_form_settings
        set ai_enabled = true, mcp_apps_enabled = false
      where skill_id = $1`,
    [skillRecord["id"]],
  );
  const appsOff = await citizen.request(
    `/gov-agent/conversations/${conversationId}/drafts/${String(prop(aiOff.body, "draftId"))}/app`,
  );
  expect(appsOff.status === 404, "MCP Apps switch must be independent");
  await db.query(
    `update public.agent_service_form_settings
        set ai_enabled = true, mcp_apps_enabled = true
      where skill_id = $1`,
    [skillRecord["id"]],
  );
  record("Sakelar formulir dan bantuan AI terpisah per layanan", true, {
    aiHelp: prop(prop(aiOff.body, "switches"), "aiHelp"),
    mcpAppsOffStatus: appsOff.status,
  });

  await db.query(`delete from public.agent_service_form_settings where skill_id = $1`, [
    skillRecord["id"],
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
    sanitizeText(stringifyJson({ summary, artifacts }, null, 2)),
  );
  writeFileSync(
    `${EVIDENCE_DIR}/acceptance-formulir.txt`,
    sanitizeText(
      [
        "Interactive form acceptance",
        `API: ${API}`,
        `Connection: ${connectionName} (${connectionId})`,
        `Conversation: ${conversationId}`,
        `Draft: ${draftId}`,
        `Ticket: ${ticket}`,
        "",
        ...checks.map((check) => `[${check.ok ? "PASS" : "FAIL"}] ${check.name}`),
        "",
        `SUMMARY ${String(summary.passed)}/${String(checks.length)} checks passed`,
      ].join("\n"),
    ),
  );
  console.log(`EVIDENCE ${EVIDENCE_DIR}`);
  console.log(`SUMMARY ${String(summary.passed)}/${String(checks.length)} checks passed`);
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
    sanitizeText(stringifyJson({ summary, artifacts }, null, 2)),
  );
  writeFileSync(
    `${EVIDENCE_DIR}/acceptance-formulir.txt`,
    sanitizeText(
      [
        "Interactive form acceptance (FAILED)",
        ...checks.map((check) => `[${check.ok ? "PASS" : "FAIL"}] ${check.name}`),
        "",
        error instanceof Error ? error.stack : String(error),
      ].join("\n"),
    ),
  );
  console.error(
    sanitizeText(error instanceof Error ? (error.stack ?? error.message) : String(error)).replace(
      /\r?\n/g,
      " ",
    ),
  );
  console.error(`EVIDENCE ${EVIDENCE_DIR}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
