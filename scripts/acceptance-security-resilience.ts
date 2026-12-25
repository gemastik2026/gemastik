import { sanitizeEvidence } from "./lib/evidence.ts";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import pg from "pg";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { Browser, BrowserContext, Page } from "playwright";
import { API_BASE, APP_ORIGIN, PLATFORM_DB, PPID_MCP_BASE, env } from "./lib/acceptance-env.ts";
import { loadChromium } from "./lib/playwright-runtime.ts";

type JsonObject = Record<string, unknown>;

interface CheckEntry {
  name: string;
  ok: boolean;
  detail: unknown;
  at: string;
}

interface ConversationPayload {
  conversationId: string;
  [key: string]: unknown;
}

interface ConversationSession {
  conversation: ConversationPayload;
  cookie: string;
  cookieName: string;
  cookieValue: string;
}

type ConnectionRow = {
  id: string;
  name: string;
};

type SkillRow = {
  id: string;
  revision: number;
  digest: string;
  name: string;
};

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function parseConversationPayload(value: unknown): ConversationPayload {
  if (!isObject(value) || typeof value["conversationId"] !== "string") {
    throw new Error("conversation payload missing conversationId");
  }
  const conversationId = value["conversationId"];
  return { ...value, conversationId };
}

function extractTicket(result: unknown): string | undefined {
  if (!isObject(result)) return undefined;
  const structured = result["structuredContent"];
  if (!isObject(structured)) return undefined;
  const data = structured["data"];
  if (!isObject(data)) return undefined;
  const ticket = data["ticket_number"];
  if (typeof ticket === "string") return ticket;
  if (typeof ticket === "number") return String(ticket);
  return undefined;
}

function structuredMatchesTicket(result: unknown, ticket: string): boolean {
  if (!isObject(result)) return false;
  const structured = result["structuredContent"];
  if (!isObject(structured)) return false;
  const state = structured["state"];
  if (!isObject(state)) return false;
  const items: unknown[] = isUnknownArray(state["items"]) ? state["items"] : [];
  return items.some((item) => isObject(item) && item["ticket_number"] === ticket);
}

function sanitizeText(value: string): string {
  const sanitized = sanitizeEvidence(value);
  return typeof sanitized === "string" ? sanitized : String(sanitized);
}

const chromium = await loadChromium();
const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}test-results/evidence/mcp-apps-instansi-sdk-2`;

const checks: CheckEntry[] = [];
function record(name: string, ok: boolean, detail: unknown = null): void {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) throw new Error(`RESILIENCE_CHECK_FAILED: ${name}`);
}

const NIK = `35150000${String(Date.now()).slice(-8)}`;
const TOKEN = `SENSITIVE-${randomUUID()}`;
const PDF = Buffer.from(`%PDF-1.4\n1 0 obj<<>>endobj\n% ${TOKEN}\ntrailer<<>>\n%%EOF\n`);

async function createTicket(): Promise<string> {
  const client = new Client({ name: "resilience-seed", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${PPID_MCP_BASE}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${String(env["PPID_MCP_ACCESS_TOKEN"])}` } },
  });
  await client.connect(transport);
  try {
    const result = await client.callTool({
      name: "ppid.create_information_request",
      arguments: {
        nama_lengkap: "Siti Rahma",
        nik: NIK,
        alamat: "Jalan Diponegoro 12, Bojonegoro",
        pekerjaan: "Karyawan swasta",
        no_telpon: "081234567890",
        email: "siti.rahma@example.com",
        rincian_informasi: "Arsip untuk uji isolasi sesi",
        tujuan_penggunaan: "Memeriksa isolasi sesi",
        cara_memperoleh: "salinan",
        cara_mendapatkan_salinan: "email",
        idempotency_key: randomUUID(),
        ktp: {
          data: PDF.toString("base64"),
          sha256: createHash("sha256").update(PDF).digest("hex"),
          filename: "ktp.pdf",
          mime_type: "application/pdf",
        },
      },
    });
    const ticket = extractTicket(result);
    if (!ticket) throw new Error("ticket missing");
    return ticket;
  } finally {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
}

async function createConversation(): Promise<ConversationSession> {
  const response = await fetch(`${API_BASE}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: APP_ORIGIN },
  });
  if (!response.ok) throw new Error(`conversation ${String(response.status)}`);
  const conversation = parseConversationPayload(await response.json());
  const setCookie = response.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0] ?? "")
    .find((entry) => entry.startsWith("gov-agent=") || entry.startsWith("__Host-gov-agent="));
  if (!setCookie) throw new Error("citizen cookie missing");
  return {
    conversation,
    cookie: setCookie,
    cookieName: setCookie.slice(0, setCookie.indexOf("=")),
    cookieValue: setCookie.slice(setCookie.indexOf("=") + 1),
  };
}

async function activate(
  conversationId: string,
  db: pg.Client,
  skillUri: string,
  endpointPattern = "%ppid-mcp-server%",
): Promise<void> {
  const connection = (
    await db.query<ConnectionRow>(
      `select id, name from public.mcp_connections where endpoint ilike $1 limit 1`,
      [endpointPattern],
    )
  ).rows[0];
  if (!connection) throw new Error(`connection ${endpointPattern} missing`);
  const skill = (
    await db.query<SkillRow>(
      `select s.id, sr.revision, sr.digest, sr.name
         from public.mcp_skills s
         join public.mcp_connections c on c.id = s.connection_id
         join public.mcp_skill_revisions sr
           on sr.skill_id = s.id and sr.revision = c.published_revision
        where s.connection_id = $1 and sr.uri = $2
          and s.is_active and not s.admin_disabled
        order by sr.revision desc limit 1`,
      [connection.id, skillUri],
    )
  ).rows[0];
  if (!skill) throw new Error(`skill ${skillUri} missing`);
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
      connection.id,
      skill.name,
      connection.name,
      skill.revision,
      skill.digest,
    ],
  );
}

function adapterUrl(conversationId: string, openerTool: string): URL {
  return new URL(
    `${API_BASE}/gov-agent/mcp-app/${encodeURIComponent(conversationId)}/${encodeURIComponent(openerTool)}`,
  );
}

async function connectAdapter(
  url: URL,
  cookie: string,
): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const client = new Client({ name: "resilience-adapter", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Cookie: cookie, Origin: APP_ORIGIN } },
  });
  await client.connect(transport, { timeout: 20_000 });
  return { client, transport };
}

async function openChat(
  browser: Browser,
  data: ConversationSession,
  viewport: { width: number; height: number } = { width: 1280, height: 950 },
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport, locale: "id-ID" });
  await context.addCookies([
    { name: data.cookieName, value: data.cookieValue, domain: "localhost", path: "/" },
  ]);
  const page = await context.newPage();
  await page.goto(APP_ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForTimeout(1_000);
  await page
    .getByRole("button", { name: /buka percakapan gov-agent/i })
    .first()
    .click();
  await page.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });
  return { context, page };
}

function dockerLogs(container: string): string {
  const result = spawnSync("docker", ["logs", "--tail", "800", container], { encoding: "utf8" });
  return `${result.stdout}${result.stderr}`;
}

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${String(PLATFORM_DB.port)}/${PLATFORM_DB.database}`,
});
await db.connect();

const startedAt = new Date().toISOString();
try {
  mkdirSync(EVIDENCE, { recursive: true });
  const ticket = await createTicket();
  const first = await createConversation();
  const second = await createConversation();
  const otherReadSkill = await createConversation();
  await activate(first.conversation.conversationId, db, "skill://ppid/status-ppid/SKILL.md");
  await activate(second.conversation.conversationId, db, "skill://ppid/status-ppid/SKILL.md");
  await activate(
    otherReadSkill.conversation.conversationId,
    db,
    "skill://dukcapil/status-dukcapil/SKILL.md",
    "%dukcapil-mcp-server%",
  );

  let crossSessionDenied = false;
  let crossSessionDetail: string | null = null;
  try {
    const session = await connectAdapter(
      adapterUrl(first.conversation.conversationId, "ppid.open_status"),
      second.cookie,
    );
    await session.client.close().catch(() => undefined);
    await session.transport.close().catch(() => undefined);
  } catch (error) {
    crossSessionDenied = true;
    crossSessionDetail = String(error).slice(0, 200);
  }
  record("Sesi warga lain tidak dapat membuka sesi aplikasi", crossSessionDenied, {
    detail: crossSessionDetail,
  });

  const own = await connectAdapter(
    adapterUrl(first.conversation.conversationId, "ppid.open_status"),
    first.cookie,
  );
  try {
    const tools = (await own.client.listTools()).tools.map((tool) => tool.name);
    record(
      "Adaptor hanya mengekspos read_app_state",
      tools.length === 1 && tools[0] === "read_app_state",
      {
        tools,
      },
    );
    let outsideRejected = false;
    try {
      const result = await own.client.callTool({
        name: "ppid.create_information_request",
        arguments: {},
      });
      outsideRejected = result.isError === true;
    } catch {
      outsideRejected = true;
    }
    record("Tool transaksi di luar izin adaptor ditolak", outsideRejected);
    const state = await own.client.callTool({
      name: "read_app_state",
      arguments: { ticket_number: ticket },
    });
    record(
      "Adaptor mengembalikan status untuk tiket yang sah",
      structuredMatchesTicket(state, ticket),
      { ticket },
    );
  } finally {
    await own.client.close().catch(() => undefined);
    await own.transport.close().catch(() => undefined);
  }

  let wrongSkillDenied = false;
  try {
    const session = await connectAdapter(
      adapterUrl(otherReadSkill.conversation.conversationId, "ppid.open_status"),
      otherReadSkill.cookie,
    );
    await session.client.close().catch(() => undefined);
    await session.transport.close().catch(() => undefined);
  } catch {
    wrongSkillDenied = true;
  }
  record("Tool pembuka di luar skill aktif ditolak", wrongSkillDenied);

  const browser = await chromium.launch({ headless: true });
  try {
    const keyboard = await openChat(browser, first);
    try {
      const frame = keyboard.page.frameLocator("iframe.mcp-app__frame");
      await frame.locator("#status-query").waitFor({ timeout: 30_000 });
      await frame.locator("#status-query").focus();
      await frame.locator("#status-query").fill(ticket);
      await keyboard.page.keyboard.press("Enter");
      await frame.locator(".card").filter({ hasText: ticket }).first().waitFor({ timeout: 20_000 });
      record("Navigasi keyboard: Enter menjalankan pencarian status", true, { ticket });
      await keyboard.page.screenshot({
        path: `${EVIDENCE}/10-keyboard-status.png`,
        fullPage: true,
      });
    } finally {
      await keyboard.context.close();
    }

    const failed = await openChat(browser, second);
    try {
      await failed.page.route("**/api/gov-agent/mcp-app/**", (route) => route.abort());
      await failed.page.reload({ waitUntil: "networkidle", timeout: 60_000 });
      await failed.page.waitForTimeout(1_000);
      await failed.page
        .getByRole("button", { name: /buka percakapan gov-agent/i })
        .first()
        .click();
      await failed.page.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });
      const fallback = failed.page.getByText(
        /Aplikasi layanan tidak dapat dimuat\. Lanjutkan melalui chat\./,
      );
      await fallback.waitFor({ timeout: 30_000 });
      const composer = failed.page.getByLabel("Ketik pertanyaan Anda");
      record(
        "Kegagalan resource/koneksi menampilkan fallback dan chat tetap tersedia",
        await composer.isVisible(),
        {
          fallback: await fallback.first().innerText(),
        },
      );
      await failed.page.screenshot({
        path: `${EVIDENCE}/10-resource-failure.png`,
        fullPage: true,
      });
    } finally {
      await failed.context.close();
    }
  } finally {
    await browser.close();
  }

  const logs = [
    dockerLogs("gemastik-mcp-apps-platform-api-1"),
    dockerLogs("gemastik-mcp-apps-ppid-mcp-server-1"),
    dockerLogs("gemastik-mcp-apps-ppid-api-1"),
  ].join("\n");
  const encoded = PDF.toString("base64");
  const digest = (value: string): string =>
    createHash("sha256").update(value).digest("hex").slice(0, 16);
  record(
    "NIK dan byte dokumen tidak muncul di log layanan",
    !logs.includes(NIK) && !logs.includes(encoded.slice(0, 48)) && !logs.includes(TOKEN),
    { nikSha256: digest(NIK), tokenSha256: digest(TOKEN) },
  );

  const evidence = {
    startedAt,
    finishedAt: new Date().toISOString(),
    ticket,
    nikSha256: digest(NIK),
    conversations: {
      first: first.conversation.conversationId,
      second: second.conversation.conversationId,
      otherReadSkill: otherReadSkill.conversation.conversationId,
    },
    checks,
    summary: {
      passed: checks.filter((check) => check.ok).length,
      failed: checks.filter((check) => !check.ok).length,
    },
  };
  writeFileSync(
    `${EVIDENCE}/10-resilience.json`,
    sanitizeText(`${JSON.stringify(evidence, null, 2)}\n`),
  );
  console.log(
    `SUMMARY ${String(evidence.summary.passed)} passed, ${String(evidence.summary.failed)} failed`,
  );
} finally {
  await db.end();
}
