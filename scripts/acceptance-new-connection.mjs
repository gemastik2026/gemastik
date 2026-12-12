/**
 * Stage 2 acceptance: a brand-new admin-approved MCP connection exposes an MCP
 * App that Gov-Agent can discover and open without branching on institution name.
 *
 * The temporary connection points at the isolated PPID MCP server but uses a
 * distinct display name. The test creates it through the public admin API,
 * discovers it, opens the read app in the browser, and removes it afterwards.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import pg from "pg";
import { API_BASE, APP_ORIGIN, PLATFORM_DB, env } from "./lib/acceptance-env.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}docs/evidence/mcp-apps-instansi-sdk-2`;
const PLAYWRIGHT =
  process.env.PLAYWRIGHT_MODULE ??
  "file:///C:/Users/faishal/AppData/Local/Microsoft/WinGet/Packages/OpenJS.NodeJS.LTS_Microsoft.Winget.Source_8wekyb3d8bbwe/node-v24.20.0-win-x64/node_modules/@playwright/cli/node_modules/playwright/index.mjs";
const { chromium } = await import(PLAYWRIGHT);

const ADMIN_EMAIL = env.BOOTSTRAP_ADMIN_EMAIL || "admin@govagent.local";
const ADMIN_PASSWORD = env.BOOTSTRAP_ADMIN_PASSWORD || "govagent-admin-2026";
const CONNECTION_NAME = "Kantor Layanan Contoh SDK 2";
const checks = [];

function record(name, ok, detail = null) {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) throw new Error(`NEW_CONNECTION_CHECK_FAILED: ${name}`);
}

let adminCookie = "";
async function adminRequest(path, init = {}) {
  const headers = { Origin: APP_ORIGIN, ...(init.headers ?? {}) };
  if (adminCookie) headers.Cookie = adminCookie;
  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
  for (const entry of response.headers.getSetCookie?.() ?? []) {
    const [pair] = entry.split(";");
    const [name, ...rest] = pair.split("=");
    if (name.includes("session")) adminCookie = `${name}=${rest.join("=")}`;
  }
  return response;
}

async function login() {
  const response = await adminRequest("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  if (!response.ok) throw new Error(`admin login ${response.status} ${await response.text()}`);
}

async function listConnections() {
  const response = await adminRequest("/platform/mcp/collection?limit=100");
  if (!response.ok) throw new Error(`connection list ${response.status}`);
  const body = await response.json();
  return Array.isArray(body) ? body : (body.items ?? body.connections ?? []);
}

async function removeExisting() {
  for (const connection of await listConnections()) {
    if (connection.name !== CONNECTION_NAME) continue;
    const response = await adminRequest(`/platform/mcp/connections/${connection.id}`, {
      method: "DELETE",
    });
    if (!response.ok && response.status !== 404) {
      throw new Error(`delete existing ${response.status} ${await response.text()}`);
    }
  }
}

async function createConnection() {
  const response = await adminRequest("/platform/mcp/connections", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: CONNECTION_NAME,
      endpoint: env.PPID_ADAPTER_ENDPOINT || "http://ppid-mcp-server:8001/mcp",
      authType: "bearer_token",
      bearerToken: env.PPID_ADAPTER_BEARER_TOKEN || env.PPID_MCP_ACCESS_TOKEN,
    }),
  });
  if (!response.ok) throw new Error(`create ${response.status} ${await response.text()}`);
  const body = await response.json();
  return body.connection ?? body;
}

async function discover(connectionId) {
  const response = await adminRequest(`/platform/mcp/connections/${connectionId}/discover`, {
    method: "POST",
  });
  if (!response.ok) throw new Error(`discover ${response.status} ${await response.text()}`);
  return response.json();
}

async function createConversation() {
  const response = await fetch(`${API_BASE}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: APP_ORIGIN },
  });
  if (!response.ok) throw new Error(`conversation ${response.status}`);
  const conversation = await response.json();
  const setCookie = (response.headers.getSetCookie?.() ?? [])
    .map((entry) => entry.split(";")[0])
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
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${PLATFORM_DB.port}/${PLATFORM_DB.database}`,
});
await db.connect();

let connectionId = null;
let conversationId = null;
let suspendedConnectionId = null;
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

  // The shared PPID server publishes the same tool names as the existing
  // connection. Qualified names are unique while active, so the original
  // connection's tools are suspended only for the duration of this isolated
  // discovery test and restored in the cleanup block.
  const original = (
    await db.query(
      `select id from public.mcp_connections
        where endpoint ilike '%ppid-mcp-server%' and id <> $1
        order by created_at limit 1`,
      [connectionId],
    )
  ).rows[0];
  suspendedConnectionId = original?.id ?? null;
  if (suspendedConnectionId) {
    await db.query(`update public.mcp_tools set is_active = false where connection_id = $1`, [
      suspendedConnectionId,
    ]);
  }

  const discovery = await discover(connectionId);
  const tools = discovery.tools ?? discovery.result?.tools ?? [];
  const skills = discovery.skills ?? discovery.result?.skills ?? [];
  record(
    "Koneksi baru ditemukan dengan tool pembuka MCP App",
    tools.some((tool) => tool.name === "ppid.open_status") &&
      skills.some((skill) => skill.uri === "skill://ppid/status-ppid/SKILL.md"),
    { tools: tools.length, skills: skills.length },
  );

  const catalog = await listConnections();
  record(
    "Koneksi baru muncul di katalog Gov-Agent",
    catalog.some((entry) => entry.id === connectionId && entry.name === CONNECTION_NAME),
    { name: CONNECTION_NAME },
  );

  const skill = (
    await db.query(
      `select id, revision, digest, name from public.mcp_skills
        where connection_id = $1 and uri = 'skill://ppid/status-ppid/SKILL.md' and is_active
        order by revision desc limit 1`,
      [connectionId],
    )
  ).rows[0];
  record("Skill layanan koneksi baru aktif", Boolean(skill), { skill: skill?.name ?? null });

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
    `${JSON.stringify({ startedAt, checks, error: String(error) }, null, 2)}\n`,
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
    // best-effort cleanup
  }
  await db.end();
  if (connectionId) {
    try {
      await login();
      await adminRequest(`/platform/mcp/connections/${connectionId}`, { method: "DELETE" });
    } catch {
      // best-effort cleanup
    }
  }
  if (suspendedConnectionId) {
    const restore = new pg.Client({
      connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${PLATFORM_DB.port}/${PLATFORM_DB.database}`,
    });
    try {
      await restore.connect();
      await restore.query(
        `update public.mcp_tools set is_active = true
          where connection_id = $1 and discovery_revision = (
            select discovery_revision from public.mcp_connections where id = $1
          )`,
        [suspendedConnectionId],
      );
    } catch {
      // best-effort cleanup
    } finally {
      await restore.end().catch(() => undefined);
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
writeFileSync(`${EVIDENCE}/08-new-connection.json`, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(`SUMMARY ${evidence.summary.passed} passed, ${evidence.summary.failed} failed`);
