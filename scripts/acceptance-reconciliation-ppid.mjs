/**
 * Deterministic reconciliation acceptance for a frozen/unknown PPID draft.
 *
 * It never creates a second PPID transaction: the frozen operation reuses the
 * idempotency key of an already-submitted synthetic request and only calls the
 * institution reconciliation tool.
 */
import { createHash, randomInt, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import pg from "pg";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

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
import { API_BASE, APP_ORIGIN, PPID_MCP_BASE } from "./lib/acceptance-env.mjs";

const API = API_BASE;
const ORIGIN = APP_ORIGIN;
const EVIDENCE = `${ROOT}docs/evidence/perbaikan-pengiriman-formulir-ppid-2026-12-12`;
const checks = [];
const artifacts = {};

function record(name, ok, detail = null) {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  if (!ok)
    throw new Error(`RECONCILE_CHECK_FAILED: ${name} ${detail ? JSON.stringify(detail) : ""}`);
}

const db = new pg.Client({
  connectionString: `postgres://${env.POSTGRES_USER}:${env.POSTGRES_PASSWORD}@127.0.0.1:5432/${env.POSTGRES_DB}`,
});
await db.connect();
const jar = new Map();
async function request(path, init = {}) {
  const headers = { Origin: ORIGIN, ...(init.headers ?? {}) };
  if (jar.size > 0) {
    headers.Cookie = [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
  }
  const response = await fetch(`${API}${path}`, { ...init, headers });
  for (const entry of response.headers.getSetCookie?.() ?? []) {
    const [pair] = entry.split(";");
    const index = pair.indexOf("=");
    jar.set(pair.slice(0, index), pair.slice(index + 1));
  }
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, ok: response.ok, body };
}

try {
  mkdirSync(EVIDENCE, { recursive: true });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const suffix = randomUUID().slice(0, 8);
  const idempotencyKey = randomUUID();
  const nik = `3520${randomInt(10_000_000, 99_999_999)}${String(randomInt(0, 9_999)).padStart(4, "0")}`;
  const mcpTransport = new StreamableHTTPClientTransport(new URL(`${PPID_MCP_BASE}/mcp`), {
    requestInit: {
      headers: { Authorization: `Bearer ${env.PPID_MCP_ACCESS_TOKEN}` },
    },
  });
  const mcpClient = new Client({ name: "reconcile-acceptance", version: "1.0.0" });
  await mcpClient.connect(mcpTransport);
  let ticketNumber;
  try {
    const createdRequest = await mcpClient.callTool({
      name: "ppid.create_information_request",
      arguments: {
        nama_lengkap: `Budi Sintetis ${suffix}`,
        nik,
        alamat: "Jl. Contoh No. 1, Bojonegoro",
        pekerjaan: "Peneliti",
        no_telpon: `08${randomInt(10_000_000, 99_999_999)}`,
        email: `reconcile-${suffix}@example.test`,
        rincian_informasi: `Data anggaran pembangunan jalan tahun 2025 ${suffix}.`,
        tujuan_penggunaan: "Untuk keperluan administrasi internal.",
        cara_memperoleh: "salinan",
        cara_mendapatkan_salinan: "email",
        idempotency_key: idempotencyKey,
        ktp: {
          data: png.toString("base64"),
          sha256: createHash("sha256").update(png).digest("hex"),
          filename: "ktp-sintetis.png",
          mime_type: "image/png",
        },
      },
    });
    const structured = createdRequest.structuredContent;
    ticketNumber = structured?.data?.ticket_number ?? structured?.ticket_number;
  } finally {
    await mcpClient.close();
  }
  if (!ticketNumber) throw new Error("synthetic PPID request did not return a ticket");
  artifacts.ticket = ticketNumber;

  const connection = (
    await db.query(
      `select id from public.mcp_connections where endpoint ilike '%ppid-mcp-server%' limit 1`,
    )
  ).rows[0];
  const skill = (
    await db.query(
      `select id, revision, digest, name from public.mcp_skills
        where connection_id = $1 and uri like '%permohonan-informasi/SKILL.md' and is_active
        order by revision desc limit 1`,
      [connection.id],
    )
  ).rows[0];
  const created = await request("/gov-agent/conversations", { method: "POST" });
  const conversationId = created.body.conversationId;
  artifacts.conversationId = conversationId;
  await db.query(
    `insert into public.agent_service_sessions (
       conversation_id, active_skill_id, active_revision_id, active_connection_id,
       active_skill_name, active_institution_name, active_skill_revision,
       active_digest, activation_version
     ) values ($1, $2, $2, $3, $4, 'PPID', $5, $6, 1)`,
    [conversationId, skill.id, connection.id, skill.name, skill.revision, skill.digest],
  );
  const opened = await request(`/gov-agent/conversations/${conversationId}/drafts`, {
    method: "POST",
  });
  if (!opened.ok) throw new Error(`open draft ${opened.status} ${JSON.stringify(opened.body)}`);
  const draft = opened.body;
  artifacts.draftId = draft.draftId;

  const operationId = randomUUID();
  await db.query(
    `insert into public.agent_operations (
       id, conversation_id, operation, review_version, payload, attachments, state,
       idempotency_key, result, connection_id, operation_class,
       institution_name, service_name, skill_id, skill_revision_id, activation_version
     ) values (
       $1, $2, 'ppid.create_information_request', 1, '{}'::jsonb, '[]'::jsonb, 'unknown',
       $3, null, $4, 'transaction', 'PPID', 'Permohonan Informasi', $5, $5, 1
     )`,
    [operationId, conversationId, idempotencyKey, connection.id, skill.id],
  );
  await db.query(
    `update public.agent_form_drafts
        set operation_id = $2, frozen_at = now(), updated_at = now()
      where id = $1`,
    [draft.draftId, operationId],
  );

  const first = await request(
    `/gov-agent/conversations/${conversationId}/drafts/${draft.draftId}/submit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseRevision: draft.revision }),
    },
  );
  record(
    "Draf unknown direkonsiliasi menjadi submitted dengan tiket resmi",
    first.ok && first.body.status === "submitted" && first.body.ticketNumber === ticketNumber,
    { status: first.status, body: first.body },
  );

  const messages = await db.query(
    `select id, role, content from public.agent_messages
      where conversation_id = $1 order by ordinal`,
    [conversationId],
  );
  record(
    "Rekonsiliasi menyimpan satu pesan asisten memakai ID operasi",
    messages.rows.length === 1 &&
      messages.rows[0].id === operationId &&
      messages.rows[0].role === "assistant" &&
      messages.rows[0].content.includes(ticketNumber),
    { messages: messages.rows },
  );

  const second = await request(
    `/gov-agent/conversations/${conversationId}/drafts/${draft.draftId}/submit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseRevision: draft.revision }),
    },
  );
  const after = await db.query(
    `select count(*)::int as count from public.agent_messages where conversation_id = $1`,
    [conversationId],
  );
  record(
    "Pengulangan respons memakai tiket yang sama tanpa menambah pesan",
    second.ok && second.body.ticketNumber === ticketNumber && after.rows[0].count === 1,
    { second: second.body, messages: after.rows[0].count },
  );

  const operations = await db.query(
    `select id, state, result from public.agent_operations where conversation_id = $1 order by created_at`,
    [conversationId],
  );
  record(
    "Tidak ada operasi transaksi kedua setelah rekonsiliasi",
    operations.rows.length === 1 &&
      operations.rows[0].id === operationId &&
      operations.rows[0].state === "submitted",
    { operations: operations.rows },
  );

  artifacts.checks = checks;
  artifacts.summary = `${checks.filter((check) => check.ok).length}/${checks.length}`;
  writeFileSync(`${EVIDENCE}/reconciliation-acceptance.json`, JSON.stringify(artifacts, null, 2));
  writeFileSync(
    `${EVIDENCE}/reconciliation-acceptance.txt`,
    [
      "PPID reconciliation acceptance",
      `Conversation: ${conversationId}`,
      `Draft: ${draft.draftId}`,
      `Ticket: ${ticketNumber}`,
      "",
      ...checks.map((check) => `[${check.ok ? "PASS" : "FAIL"}] ${check.name}`),
      "",
      `SUMMARY ${artifacts.summary}`,
    ].join("\n"),
  );
  console.log(`SUMMARY ${artifacts.summary}`);
} finally {
  await db.end();
}
