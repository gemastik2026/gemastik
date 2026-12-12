/**
 * HTTP acceptance for the Gov-Agent MCP Apps adapter.
 *
 * The draft/resource connection must expose only the app-only draft tools and
 * the institution resource over the same session-bound Streamable HTTP MCP
 * endpoint used by the browser host.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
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
import { API_BASE, APP_ORIGIN } from "./lib/acceptance-env.mjs";

const API = API_BASE;
const ORIGIN = APP_ORIGIN;
const EVIDENCE = `${ROOT}docs/evidence/perbaikan-pengiriman-formulir-ppid-2026-12-12`;
const checks = [];
const artifacts = {};

function record(name, ok, detail = null) {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  if (!ok) throw new Error(`ADAPTER_CHECK_FAILED: ${name} ${detail ? JSON.stringify(detail) : ""}`);
}

const db = new pg.Client({
  connectionString: `postgres://${env.POSTGRES_USER}:${env.POSTGRES_PASSWORD}@127.0.0.1:5432/${env.POSTGRES_DB}`,
});
await db.connect();
try {
  mkdirSync(EVIDENCE, { recursive: true });
  const created = await fetch(`${API}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: ORIGIN },
  });
  const conversation = await created.json();
  const cookie = (created.headers.getSetCookie?.() ?? [])
    .map((entry) => entry.split(";")[0])
    .find((entry) => entry.startsWith("gov-agent=") || entry.startsWith("__Host-gov-agent="));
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
  await db.query(
    `insert into public.agent_service_sessions (
       conversation_id, active_skill_id, active_revision_id, active_connection_id,
       active_skill_name, active_institution_name, active_skill_revision,
       active_digest, activation_version
     ) values ($1, $2, $2, $3, $4, 'PPID', $5, $6, 1)`,
    [
      conversation.conversationId,
      skill.id,
      connection.id,
      skill.name,
      skill.revision,
      skill.digest,
    ],
  );
  const opened = await fetch(
    `${API}/gov-agent/conversations/${conversation.conversationId}/drafts`,
    { method: "POST", headers: { Origin: ORIGIN, Cookie: cookie } },
  );
  const draft = await opened.json();
  artifacts.conversationId = conversation.conversationId;
  artifacts.draftId = draft.draftId;

  const transport = new StreamableHTTPClientTransport(
    new URL(`/api/gov-agent/mcp/${conversation.conversationId}/${draft.draftId}`, ORIGIN),
    { requestInit: { headers: { Cookie: cookie, Origin: ORIGIN } } },
  );
  const client = new Client({ name: "adapter-http-acceptance", version: "1.0.0" });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    record(
      "Adaptor HTTP hanya mengekspos tool draf app-only",
      names.join(",") === "read_form_draft,save_form_draft" &&
        tools.tools.every((tool) => {
          const visibility = tool._meta?.ui?.visibility;
          return Array.isArray(visibility) && visibility.length === 1 && visibility[0] === "app";
        }),
      { names, tools: tools.tools.map((tool) => ({ name: tool.name, meta: tool._meta })) },
    );
    const resources = await client.listResources();
    const resource = resources.resources.find(
      (entry) => entry.uri === "ui://ppid/permohonan-informasi.html",
    );
    record("Adaptor HTTP menemukan resource ui:// instansi", Boolean(resource), {
      resources: resources.resources,
    });
    const readResource = await client.readResource({
      uri: "ui://ppid/permohonan-informasi.html",
    });
    const content = readResource.contents[0];
    record(
      "Resources/read mengembalikan MIME MCP Apps",
      content?.mimeType === "text/html;profile=mcp-app" && content.text.includes("Formulir PPID"),
      { mimeType: content?.mimeType, bytes: content?.text?.length ?? 0 },
    );

    const read = await client.callTool({ name: "read_form_draft", arguments: {} });
    const form = read.structuredContent?.form;
    record(
      "read_form_draft mengembalikan structuredContent draf",
      form?.draftId === draft.draftId,
      {
        revision: form?.revision,
      },
    );
    const saved = await client.callTool({
      name: "save_form_draft",
      arguments: {
        baseRevision: form.revision,
        changeId: `adapter-http-${Date.now()}`,
        changes: [{ fieldKey: "tujuan_penggunaan", value: "Uji adaptor HTTP." }],
        documents: [],
      },
    });
    const savedForm = saved.structuredContent?.form;
    record(
      "save_form_draft menyimpan melalui Platform API dan menaikkan revisi",
      savedForm?.revision === form.revision + 1 &&
        savedForm?.values?.tujuan_penggunaan === "Uji adaptor HTTP.",
      { revision: savedForm?.revision },
    );
    const reloaded = await client.callTool({ name: "read_form_draft", arguments: {} });
    record(
      "Baca ulang draf app-only memuat revisi tersimpan",
      reloaded.structuredContent?.form?.revision === savedForm.revision,
      { revision: reloaded.structuredContent?.form?.revision },
    );
    let foreignToolRejected = false;
    try {
      const foreign = await client.callTool({
        name: "ppid.lookup_status",
        arguments: { ticket_number: "x" },
      });
      foreignToolRejected = foreign.isError === true;
    } catch {
      foreignToolRejected = true;
    }
    record("Tool lintas koneksi ditolak oleh adaptor", foreignToolRejected);
  } finally {
    await client.close();
  }

  artifacts.checks = checks;
  artifacts.summary = `${checks.filter((check) => check.ok).length}/${checks.length}`;
  writeFileSync(`${EVIDENCE}/adapter-http-acceptance.json`, JSON.stringify(artifacts, null, 2));
  writeFileSync(
    `${EVIDENCE}/adapter-http-acceptance.txt`,
    [
      "Gov-Agent MCP adapter HTTP acceptance",
      `Conversation: ${artifacts.conversationId}`,
      `Draft: ${artifacts.draftId}`,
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
