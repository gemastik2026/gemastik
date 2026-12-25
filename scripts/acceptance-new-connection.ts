import { sanitizeEvidence } from "./lib/evidence.ts";
import { stringifyJson } from "./lib/json.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import pg from "pg";
import { API_BASE, APP_ORIGIN, PLATFORM_DB, env } from "./lib/acceptance-env.ts";
import { loadChromium } from "./lib/playwright-runtime.ts";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}test-results/evidence/mcp-apps-instansi-sdk-2`;
const chromium = await loadChromium();

type JsonRecord = Record<string, unknown>;
type CheckEntry = { name: string; ok: boolean; detail: unknown; at: string };
type RequestInitLike = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};
type ConnectionRecord = { id: string; name: string };
type InstitutionRecord = { id: string; slug: string };
type ConversationPayload = { conversationId: string };
type DiscoveryTool = { name: string };
type DiscoverySkill = { uri: string };
type DiscoveryPayload = {
  revision: number;
  tools?: DiscoveryTool[] | null;
  skills?: DiscoverySkill[] | null;
  result?: {
    tools?: DiscoveryTool[] | null;
    skills?: DiscoverySkill[] | null;
  } | null;
};
type SkillRow = { id: string; revision: number; digest: string; name: string };

const ADMIN_EMAIL = env["BOOTSTRAP_ADMIN_EMAIL"] || "admin@govagent.local";
const ADMIN_PASSWORD = env["BOOTSTRAP_ADMIN_PASSWORD"] || "govagent-admin-2026";
const CONNECTION_NAME = "Kantor Layanan Contoh SDK 2";
const checks: CheckEntry[] = [];

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isConnectionRecord(value: unknown): value is ConnectionRecord {
  return isRecord(value) && typeof value["id"] === "string" && typeof value["name"] === "string";
}

function isInstitutionRecord(value: unknown): value is InstitutionRecord {
  return isRecord(value) && typeof value["id"] === "string" && typeof value["slug"] === "string";
}

function isConversationPayload(value: unknown): value is ConversationPayload {
  return isRecord(value) && typeof value["conversationId"] === "string";
}

function isDiscoveryTool(value: unknown): value is DiscoveryTool {
  return isRecord(value) && typeof value["name"] === "string";
}

function isDiscoverySkill(value: unknown): value is DiscoverySkill {
  return isRecord(value) && typeof value["uri"] === "string";
}

function isOptionalDiscoveryTools(value: unknown): value is DiscoveryTool[] | null | undefined {
  return (
    value === undefined || value === null || (isUnknownArray(value) && value.every(isDiscoveryTool))
  );
}

function isOptionalDiscoverySkills(value: unknown): value is DiscoverySkill[] | null | undefined {
  return (
    value === undefined ||
    value === null ||
    (isUnknownArray(value) && value.every(isDiscoverySkill))
  );
}

function isDiscoveryPayload(value: unknown): value is DiscoveryPayload {
  if (!isRecord(value) || typeof value["revision"] !== "number") return false;
  if (!isOptionalDiscoveryTools(value["tools"])) return false;
  if (!isOptionalDiscoverySkills(value["skills"])) return false;
  const result = value["result"];
  if (result === undefined || result === null) return true;
  if (!isRecord(result)) return false;
  return isOptionalDiscoveryTools(result["tools"]) && isOptionalDiscoverySkills(result["skills"]);
}

function parseConnectionResponse(value: unknown): ConnectionRecord {
  if (isRecord(value)) {
    const connection = value["connection"];
    if (connection !== undefined && connection !== null) {
      if (isConnectionRecord(connection)) return connection;
      throw new Error("create connection payload invalid");
    }
    if (isConnectionRecord(value)) return value;
  }
  throw new Error("create connection payload missing id");
}

function record(name: string, ok: boolean, detail: unknown = null): void {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${stringifyJson(detail)}` : ""}`);
  if (!ok) throw new Error(`NEW_CONNECTION_CHECK_FAILED: ${name}`);
}

let adminCookie = "";
async function adminRequest(path: string, init: RequestInitLike = {}): Promise<Response> {
  const headers: Record<string, string> = { Origin: APP_ORIGIN, ...(init.headers ?? {}) };
  if (adminCookie) headers["Cookie"] = adminCookie;
  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
  for (const entry of response.headers.getSetCookie()) {
    const [pair = ""] = entry.split(";");
    const [name = "", ...rest] = pair.split("=");
    if (name.includes("session")) adminCookie = `${name}=${rest.join("=")}`;
  }
  return response;
}

async function login(): Promise<void> {
  const response = await adminRequest("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: stringifyJson({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  if (!response.ok) {
    throw new Error(`admin login ${String(response.status)} ${await response.text()}`);
  }
}

async function listConnections(): Promise<ConnectionRecord[]> {
  const response = await adminRequest("/platform/mcp/collection?limit=100");
  if (!response.ok) throw new Error(`connection list ${String(response.status)}`);
  const body: unknown = await response.json();
  if (isUnknownArray(body)) {
    if (!body.every(isConnectionRecord)) throw new Error("connection list payload invalid");
    return body;
  }
  if (!isRecord(body)) throw new Error("connection list payload invalid");
  const rawList = body["items"] ?? body["connections"] ?? [];
  if (!isUnknownArray(rawList) || !rawList.every(isConnectionRecord)) {
    throw new Error("connection list payload invalid");
  }
  return rawList;
}

async function removeExisting(): Promise<void> {
  for (const connection of await listConnections()) {
    if (connection.name !== CONNECTION_NAME) continue;
    const response = await adminRequest(`/platform/mcp/connections/${connection.id}`, {
      method: "DELETE",
    });
    if (!response.ok && response.status !== 404) {
      throw new Error(`delete existing ${String(response.status)} ${await response.text()}`);
    }
  }
}

async function createConnection(): Promise<ConnectionRecord> {
  const institutions = await adminRequest("/platform/institutions");
  if (!institutions.ok) {
    throw new Error(`institutions ${String(institutions.status)}`);
  }
  const bodyInstitutions: unknown = await institutions.json();
  let rawList: unknown;
  if (isUnknownArray(bodyInstitutions)) {
    rawList = bodyInstitutions;
  } else if (isRecord(bodyInstitutions)) {
    rawList = bodyInstitutions["institutions"] ?? [];
  } else {
    rawList = [];
  }
  if (!isUnknownArray(rawList) || !rawList.every(isInstitutionRecord)) {
    throw new Error("institutions payload invalid");
  }
  const list: InstitutionRecord[] = rawList;
  const institution = list.find((entry) => entry.slug === "ppid");
  if (!institution) throw new Error("PPID institution missing");
  const response = await adminRequest("/platform/mcp/connections", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: stringifyJson({
      name: CONNECTION_NAME,
      endpoint: env["PPID_ADAPTER_ENDPOINT"] || "http://ppid-mcp-server:8001/mcp",
      authType: "bearer_token",
      bearerToken: env["PPID_ADAPTER_BEARER_TOKEN"] || env["PPID_MCP_ACCESS_TOKEN"],
      ownerScope: "institution",
      institutionId: institution.id,
    }),
  });
  if (!response.ok) {
    throw new Error(`create ${String(response.status)} ${await response.text()}`);
  }
  const body: unknown = await response.json();
  return parseConnectionResponse(body);
}

async function publishConnection(connectionId: string, revision: number): Promise<unknown> {
  const response = await adminRequest(`/platform/mcp/connections/${connectionId}/publication`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: stringifyJson({ published: true, expectedDiscoveryRevision: revision }),
  });
  if (!response.ok) {
    throw new Error(`publish ${String(response.status)} ${await response.text()}`);
  }
  return response.json();
}

async function discover(connectionId: string): Promise<DiscoveryPayload> {
  const response = await adminRequest(`/platform/mcp/connections/${connectionId}/discover`, {
    method: "POST",
  });
  if (!response.ok) {
    throw new Error(`discover ${String(response.status)} ${await response.text()}`);
  }
  const body: unknown = await response.json();
  if (!isDiscoveryPayload(body)) throw new Error("discover payload invalid");
  return body;
}

async function createConversation(): Promise<{
  conversation: ConversationPayload;
  cookie: { name: string; value: string };
}> {
  const response = await fetch(`${API_BASE}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: APP_ORIGIN },
  });
  if (!response.ok) throw new Error(`conversation ${String(response.status)}`);
  const conversationBody: unknown = await response.json();
  if (!isConversationPayload(conversationBody)) {
    throw new Error("conversation payload invalid");
  }
  const conversation: ConversationPayload = conversationBody;
  const setCookie = response.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0] ?? "")
    .find((entry) => entry.startsWith("gov-agent=") || entry.startsWith("__Host-gov-agent="));
  if (!setCookie) throw new Error("citizen cookie missing");
  return {
    conversation,
    cookie: {
      name: setCookie.slice(0, setCookie.indexOf("=")),
      value: setCookie.slice(setCookie.indexOf("=") + 1),
    },
  };
}

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${String(PLATFORM_DB.port)}/${PLATFORM_DB.database}`,
});
await db.connect();

let connectionId: string | null = null;
let conversationId: string | null = null;
const startedAt = new Date().toISOString();
try {
  mkdirSync(EVIDENCE, { recursive: true });
  await login();
  await removeExisting();
  const connection = await createConnection();
  connectionId = connection.id;
  record("Koneksi baru dibuat dan disetujui admin", Boolean(connection.id), {
    name: connection.name,
    id: connection.id,
  });

  const discovery = await discover(connectionId);
  const tools = discovery.tools ?? discovery.result?.tools ?? [];
  const skills = discovery.skills ?? discovery.result?.skills ?? [];
  record(
    "Koneksi baru ditemukan dengan tool pembuka MCP App",
    tools.some((tool) => tool.name === "ppid.open_status") &&
      skills.some((skill) => skill.uri === "skill://ppid/status-ppid/SKILL.md"),
    { tools: tools.length, skills: skills.length },
  );
  await publishConnection(connectionId, discovery.revision);
  record("Koneksi baru dipublikasikan langsung oleh admin instansi", true, {
    revision: discovery.revision,
  });

  const catalog = await listConnections();
  record(
    "Koneksi baru muncul di katalog Gov-Agent",
    catalog.some((entry) => entry.id === connectionId && entry.name === CONNECTION_NAME),
    { name: CONNECTION_NAME },
  );

  const skill = (
    await db.query<SkillRow>(
      `select id, revision, digest, name from public.mcp_skills
        where connection_id = $1 and uri = 'skill://ppid/status-ppid/SKILL.md' and is_active
        order by revision desc limit 1`,
      [connectionId],
    )
  ).rows[0];
  record("Skill layanan koneksi baru aktif", Boolean(skill), { skill: skill?.name ?? null });
  if (!skill) throw new Error("Skill layanan koneksi baru tidak tersedia");

  const created = await createConversation();
  conversationId = created.conversation.conversationId;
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
      conversationId,
      skill.id,
      connectionId,
      skill.name,
      CONNECTION_NAME,
      skill.revision,
      skill.digest,
    ],
  );

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 950 },
      locale: "id-ID",
    });
    await context.addCookies([{ ...created.cookie, domain: "localhost", path: "/" }]);
    const page = await context.newPage();
    try {
      await page.goto(APP_ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
      await page.waitForTimeout(1_000);
      await page
        .getByRole("button", { name: /buka percakapan gov-agent/i })
        .first()
        .click();
      await page.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });
      const active = page.getByTestId("active-service");
      await active.waitFor({ timeout: 30_000 });
      const activeText = await active.innerText();
      record(
        "Gov-Agent membuka layanan dari koneksi baru tanpa cabang nama instansi",
        activeText.includes("Status PPID") && activeText.includes(CONNECTION_NAME),
        { active: activeText },
      );
      const frame = page.frameLocator("iframe.mcp-app__frame");
      await frame.locator("#status-query").waitFor({ timeout: 30_000 });
      record("Aplikasi baca koneksi baru tampil di panel MCP App", true);
      await page.screenshot({ path: `${EVIDENCE}/08-new-connection.png`, fullPage: true });
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
} catch (error) {
  mkdirSync(EVIDENCE, { recursive: true });
  writeFileSync(
    `${EVIDENCE}/08-new-connection.json`,
    sanitizeEvidence(stringifyJson({ startedAt, checks, error: String(error) }, null, 2) + "\n"),
  );
  throw error;
} finally {
  try {
    if (conversationId) {
      await db.query(`delete from public.agent_service_sessions where conversation_id = $1`, [
        conversationId,
      ]);
    }
  } catch {
    void 0;
  }
  await db.end();
  if (connectionId) {
    try {
      await login();
      await adminRequest(`/platform/mcp/connections/${connectionId}`, { method: "DELETE" });
    } catch {
      void 0;
    }
  }
}

const evidence = {
  startedAt,
  finishedAt: new Date().toISOString(),
  connection: { name: CONNECTION_NAME, id: connectionId },
  conversationId,
  checks,
  summary: {
    passed: checks.filter((check) => check.ok).length,
    failed: checks.filter((check) => !check.ok).length,
  },
};
writeFileSync(
  `${EVIDENCE}/08-new-connection.json`,
  sanitizeEvidence(stringifyJson(evidence, null, 2) + "\n"),
);
console.log(
  `SUMMARY ${String(evidence.summary.passed)} passed, ${String(evidence.summary.failed)} failed`,
);
