import { sanitizeEvidence } from "./lib/evidence.ts";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import pg from "pg";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { Browser, BrowserContext, FrameLocator, Page } from "playwright";
import { loadChromium } from "./lib/playwright-runtime.ts";
import { API_BASE, APP_ORIGIN, PLATFORM_DB, PPID_MCP_BASE, env } from "./lib/acceptance-env.ts";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}test-results/evidence/mcp-apps-instansi-sdk-2`;
const chromium = await loadChromium();

type CheckEntry = { name: string; ok: boolean; detail: unknown; at: string };
type ConversationPayload = { conversationId: string };
type ConnectionRow = { id: string; name: string };
type SkillRow = { id: string; revision: number; digest: string; name: string };
type CountReadWritesRow = { operations: number; drafts: number };

const checks: CheckEntry[] = [];
function record(name: string, ok: boolean, detail: unknown = null): void {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) throw new Error(`READ_NAVIGATION_CHECK_FAILED: ${name}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isConversationPayload(value: unknown): value is ConversationPayload {
  return isRecord(value) && typeof value["conversationId"] === "string";
}

function ticketFromStructuredContent(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const data = value["data"];
  if (!isRecord(data)) return undefined;
  const ticket = data["ticket_number"];
  return typeof ticket === "string" && ticket ? ticket : undefined;
}

function firstRow<T>(rows: T[], message: string): T {
  const row = rows[0];
  if (row === undefined) throw new Error(message);
  return row;
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const NIK = `35150000${String(Date.now()).slice(-8)}`;
const KEYWORD = `permohonan navigasi ${String(Date.now()).slice(-5)}`;

async function seedTickets(): Promise<string[]> {
  const client = new Client({ name: "read-navigation-seed", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${PPID_MCP_BASE}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${String(env["PPID_MCP_ACCESS_TOKEN"])}` } },
  });
  await client.connect(transport);
  const tickets: string[] = [];
  try {
    for (let index = 0; index < 6; index += 1) {
      const result = await client.callTool({
        name: "ppid.create_information_request",
        arguments: {
          nama_lengkap: "Siti Rahma",
          nik: NIK,
          alamat: "Jalan Diponegoro 12, Bojonegoro",
          pekerjaan: "Karyawan swasta",
          no_telpon: "081234567890",
          email: "siti.rahma@example.com",
          rincian_informasi: index === 0 ? KEYWORD : `Permohonan navigasi ${String(index)}`,
          tujuan_penggunaan: "Memeriksa status pengajuan",
          cara_memperoleh: "salinan",
          cara_mendapatkan_salinan: "email",
          idempotency_key: randomUUID(),
          ktp: {
            data: PNG.toString("base64"),
            sha256: createHash("sha256").update(PNG).digest("hex"),
            filename: "ktp.png",
            mime_type: "image/png",
          },
        },
      });
      const ticket = ticketFromStructuredContent(result.structuredContent);
      if (!ticket) throw new Error(`ticket ${String(index)} missing`);
      tickets.push(ticket);
    }
  } finally {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
  return tickets;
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
  const responseBody: unknown = await response.json();
  if (!isConversationPayload(responseBody)) {
    throw new Error("conversation payload missing conversationId");
  }
  const conversation = responseBody;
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

async function activate(
  conversationId: string,
  db: pg.Client,
  skillUri: string,
  institutionName: string | null,
): Promise<void> {
  const connection = firstRow(
    (
      await db.query<ConnectionRow>(
        `select id, name from public.mcp_connections
        where endpoint ilike '%ppid-mcp-server%' limit 1`,
      )
    ).rows,
    "ppid connection missing",
  );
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
      institutionName ?? connection.name,
      skill.revision,
      skill.digest,
    ],
  );
}

async function openChat(
  browser: Browser,
  data: { cookie: { name: string; value: string } },
  viewport: { width: number; height: number },
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport, locale: "id-ID" });
  await context.addCookies([{ ...data.cookie, domain: "localhost", path: "/" }]);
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

async function openReadTab(page: Page, label: string, narrow: boolean): Promise<FrameLocator> {
  if (narrow) {
    const tab = page.getByRole("tab", { name: label });
    await tab.waitFor({ timeout: 20_000 });
    await tab.click();
  }
  const frame = page.frameLocator("iframe.mcp-app__frame");
  return frame;
}

const platformDb = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${String(PLATFORM_DB.port)}/${PLATFORM_DB.database}`,
});
await platformDb.connect();

const startedAt = new Date().toISOString();
let statusConversationId: string | null = null;
try {
  mkdirSync(EVIDENCE, { recursive: true });
  const tickets = await seedTickets();
  const ticket = tickets[0];
  if (!ticket) throw new Error("ticket missing");

  const status = await createConversation();
  statusConversationId = status.conversation.conversationId;
  await activate(statusConversationId, platformDb, "skill://ppid/status-ppid/SKILL.md", "PPID");

  const countReadWrites = async (): Promise<CountReadWritesRow> =>
    firstRow(
      (
        await platformDb.query<CountReadWritesRow>(
          `select
             (select count(*)::int from public.agent_operations
               where conversation_id = any($1::uuid[])) as operations,
             (select count(*)::int from public.agent_workflow_snapshots
               where conversation_id = any($1::uuid[])) as drafts`,
          [[statusConversationId]],
        )
      ).rows,
      "read write counts missing",
    );
  const before = await countReadWrites();

  const browser = await chromium.launch({ headless: true });
  try {
    for (const viewport of [
      { name: "desktop", width: 1280, height: 950, narrow: false },
      { name: "narrow", width: 430, height: 900, narrow: true },
    ]) {
      const statusChat = await openChat(browser, status, {
        width: viewport.width,
        height: viewport.height,
      });
      try {
        let frame = await openReadTab(statusChat.page, "Status", viewport.narrow);
        await frame.locator("#status-query").waitFor({ timeout: 30_000 });
        await frame
          .locator(".notice--empty")
          .waitFor({ timeout: 30_000 })
          .catch(() => undefined);
        await frame.locator("#status-query").fill(ticket);
        await frame.getByRole("button", { name: "Cari" }).click();
        await frame
          .locator(".card")
          .filter({ hasText: ticket })
          .first()
          .waitFor({ timeout: 20_000 });
        record(`${viewport.name}: status dapat mencari tiket dari percakapan`, true, { ticket });

        await frame.locator("#status-query").fill(NIK);
        await frame.getByRole("button", { name: "Cari" }).click();
        await frame.locator(".pager").waitFor({ timeout: 20_000 });
        const pagerBefore = await frame.locator(".pager").innerText();
        await frame.getByRole("button", { name: "Berikutnya" }).click();
        await frame.locator(".pager").filter({ hasText: "Halaman 2 dari" }).waitFor({
          timeout: 20_000,
        });
        record(`${viewport.name}: navigasi halaman hasil status berfungsi`, true, {
          pagerBefore,
          pagerAfter: await frame.locator(".pager").innerText(),
        });
        await statusChat.page.screenshot({
          path: `${EVIDENCE}/09-status-page2-${viewport.name}.png`,
          fullPage: true,
        });

        await statusChat.page.reload({ waitUntil: "networkidle", timeout: 60_000 });
        await statusChat.page.waitForTimeout(1_000);
        await statusChat.page
          .getByRole("button", { name: /buka percakapan gov-agent/i })
          .first()
          .click();
        await statusChat.page
          .getByRole("dialog", { name: /gov-agent/i })
          .waitFor({ timeout: 30_000 });
        frame = await openReadTab(statusChat.page, "Status", viewport.narrow);
        await frame.locator("#status-query").waitFor({ timeout: 30_000 });
        await frame
          .locator(".notice--empty")
          .waitFor({ timeout: 30_000 })
          .catch(() => undefined);
        await frame.locator("#status-query").fill(ticket);
        await frame.getByRole("button", { name: "Cari" }).click();
        await frame
          .locator(".card")
          .filter({ hasText: ticket })
          .first()
          .waitFor({ timeout: 20_000 });
        record(`${viewport.name}: status tetap benar setelah muat ulang`, true, { ticket });
      } finally {
        await statusChat.context.close();
      }
    }
  } finally {
    await browser.close();
  }

  const after = await countReadWrites();
  record(
    "Status tidak membuat draf atau transaksi baru",
    after.operations === before.operations && after.drafts === before.drafts,
    { before, after },
  );

  const evidence = {
    startedAt,
    finishedAt: new Date().toISOString(),
    nikSha256: createHash("sha256").update(NIK).digest("hex").slice(0, 16),
    keyword: KEYWORD,
    tickets,
    ticket,
    conversations: { status: statusConversationId },
    checks,
    summary: {
      passed: checks.filter((check) => check.ok).length,
      failed: checks.filter((check) => !check.ok).length,
    },
  };
  writeFileSync(
    `${EVIDENCE}/09-read-navigation.json`,
    sanitizeEvidence(`${JSON.stringify(evidence, null, 2)}\n`),
  );
  console.log(
    `SUMMARY ${String(evidence.summary.passed)} passed, ${String(evidence.summary.failed)} failed`,
  );
} finally {
  await platformDb.end();
}
