import { sanitizeEvidence } from "./lib/evidence.ts";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import pg from "pg";
import type { QueryResultRow } from "pg";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { API_BASE, APP_ORIGIN } from "./lib/acceptance-env.ts";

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

const API = API_BASE;
const ORIGIN = APP_ORIGIN;
const EVIDENCE = `${ROOT}test-results/evidence/perbaikan-pengiriman-formulir-ppid-2026-12-12`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function firstRow(result: unknown): unknown {
  if (!isRecord(result) || !Array.isArray(result["rows"])) return undefined;
  return result["rows"][0];
}

interface Check {
  name: string;
  ok: boolean;
  detail: unknown;
  at: string;
}

interface Artifacts {
  conversationId?: string;
  draftId?: string;
  checks?: Check[];
  summary?: string;
}

const checks: Check[] = [];
const artifacts: Artifacts = {};

function record(name: string, ok: boolean, detail: unknown = null): void {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  if (!ok) throw new Error(`ADAPTER_CHECK_FAILED: ${name} ${detail ? JSON.stringify(detail) : ""}`);
}

interface ConversationResponse {
  conversationId: string;
}

function isConversationResponse(value: unknown): value is ConversationResponse {
  return isRecord(value) && typeof value["conversationId"] === "string";
}

interface DraftResponse {
  draftId: string;
}

function isDraftResponse(value: unknown): value is DraftResponse {
  return isRecord(value) && typeof value["draftId"] === "string";
}

interface IdRow extends QueryResultRow {
  id: string;
}

function parseIdRow(value: unknown): IdRow | null {
  if (!isRecord(value) || typeof value["id"] !== "string") return null;
  return { id: value["id"] };
}

interface SkillRow extends QueryResultRow {
  id: string;
  revision: number;
  digest: string;
  name: string;
}

function parseSkillRow(value: unknown): SkillRow | null {
  if (
    !isRecord(value) ||
    typeof value["id"] !== "string" ||
    typeof value["revision"] !== "number" ||
    typeof value["digest"] !== "string" ||
    typeof value["name"] !== "string"
  ) {
    return null;
  }
  return {
    id: value["id"],
    revision: value["revision"],
    digest: value["digest"],
    name: value["name"],
  };
}

interface FormDraft {
  draftId: string;
  revision: number;
  values?: Record<string, unknown>;
}

function parseFormDraft(value: unknown): FormDraft | undefined {
  if (
    !isRecord(value) ||
    typeof value["draftId"] !== "string" ||
    typeof value["revision"] !== "number"
  ) {
    return undefined;
  }
  const draft: FormDraft = { draftId: value["draftId"], revision: value["revision"] };
  if (isRecord(value["values"])) draft.values = value["values"];
  return draft;
}

function formFromResult(result: unknown): FormDraft | undefined {
  if (!isRecord(result) || !isRecord(result["structuredContent"])) return undefined;
  return parseFormDraft(result["structuredContent"]["form"]);
}

function resourceText(content: unknown): string {
  if (!isRecord(content) || typeof content["text"] !== "string") return "";
  return content["text"];
}

function resourceMimeType(content: unknown): string | undefined {
  if (!isRecord(content) || typeof content["mimeType"] !== "string") return undefined;
  return content["mimeType"];
}

function toolVisibility(tool: unknown): unknown {
  if (!isRecord(tool) || !isRecord(tool["_meta"])) return undefined;
  const ui = tool["_meta"]["ui"];
  if (!isRecord(ui)) return undefined;
  return ui["visibility"];
}

function sanitizeText(value: string): string {
  const sanitized = sanitizeEvidence(value);
  return typeof sanitized === "string" ? sanitized : String(sanitized);
}

const db = new pg.Client({
  connectionString: `postgres://${String(env["POSTGRES_USER"])}:${String(env["POSTGRES_PASSWORD"])}@127.0.0.1:5432/${String(env["POSTGRES_DB"])}`,
});
await db.connect();
try {
  mkdirSync(EVIDENCE, { recursive: true });
  const created = await fetch(`${API}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: ORIGIN },
  });
  const conversationJson: unknown = await created.json();
  if (!isConversationResponse(conversationJson)) {
    throw new Error("conversation response missing conversationId");
  }
  const conversation = conversationJson;
  const cookie = created.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0] ?? "")
    .find((entry) => entry.startsWith("gov-agent=") || entry.startsWith("__Host-gov-agent="));
  if (!cookie) throw new Error("citizen cookie missing");
  const connection = parseIdRow(
    firstRow(
      await db.query(
        `select id from public.mcp_connections where endpoint ilike '%ppid-mcp-server%' limit 1`,
      ),
    ),
  );
  if (!connection) throw new Error("PPID Permohonan Informasi not seeded");
  const skill = parseSkillRow(
    firstRow(
      await db.query(
        `select id, revision, digest, name from public.mcp_skills
          where connection_id = $1 and uri like '%permohonan-informasi/SKILL.md' and is_active
          order by revision desc limit 1`,
        [connection.id],
      ),
    ),
  );
  if (!skill) throw new Error("PPID Permohonan Informasi not seeded");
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
  const draftJson: unknown = await opened.json();
  if (!isDraftResponse(draftJson)) throw new Error("draft response missing draftId");
  const draft = draftJson;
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
          const visibility = toolVisibility(tool);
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
    const content: unknown = readResource.contents[0];
    const contentText = resourceText(content);
    record(
      "Resources/read mengembalikan MIME MCP Apps",
      resourceMimeType(content) === "text/html;profile=mcp-app" &&
        contentText.includes("Formulir PPID"),
      { mimeType: resourceMimeType(content), bytes: contentText.length },
    );

    const read = await client.callTool({ name: "read_form_draft", arguments: {} });
    const form = formFromResult(read);
    record(
      "read_form_draft mengembalikan structuredContent draf",
      form?.draftId === draft.draftId,
      {
        revision: form?.revision,
      },
    );
    if (!form) throw new Error("read_form_draft structuredContent form missing");
    const saved = await client.callTool({
      name: "save_form_draft",
      arguments: {
        baseRevision: form.revision,
        changeId: `adapter-http-${String(Date.now())}`,
        changes: [{ fieldKey: "tujuan_penggunaan", value: "Uji adaptor HTTP." }],
        documents: [],
      },
    });
    const savedForm = formFromResult(saved);
    record(
      "save_form_draft menyimpan melalui Platform API dan menaikkan revisi",
      savedForm !== undefined &&
        savedForm.revision === form.revision + 1 &&
        savedForm.values?.["tujuan_penggunaan"] === "Uji adaptor HTTP.",
      { revision: savedForm?.revision },
    );
    if (!savedForm) throw new Error("save_form_draft structuredContent form missing");
    const reloaded = await client.callTool({ name: "read_form_draft", arguments: {} });
    const reloadedForm = formFromResult(reloaded);
    record(
      "Baca ulang draf app-only memuat revisi tersimpan",
      reloadedForm?.revision === savedForm.revision,
      { revision: reloadedForm?.revision },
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
  artifacts.summary = `${String(checks.filter((check) => check.ok).length)}/${String(checks.length)}`;
  writeFileSync(
    `${EVIDENCE}/adapter-http-acceptance.json`,
    sanitizeText(JSON.stringify(artifacts, null, 2)),
  );
  writeFileSync(
    `${EVIDENCE}/adapter-http-acceptance.txt`,
    sanitizeText(
      [
        "Gov-Agent MCP adapter HTTP acceptance",
        `Conversation: ${artifacts.conversationId}`,
        `Draft: ${artifacts.draftId}`,
        "",
        ...checks.map((check) => `[${check.ok ? "PASS" : "FAIL"}] ${check.name}`),
        "",
        `SUMMARY ${artifacts.summary}`,
      ].join("\n"),
    ),
  );
  console.log(`SUMMARY ${artifacts.summary}`);
} finally {
  await db.end();
}
