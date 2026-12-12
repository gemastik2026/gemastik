/**
 * Stage 5 browser acceptance for read apps: search, reload, result navigation,
 * and ticket -> status hand-off. Seeds synthetic PPID archive data, drives the
 * shared read renderer, and proves read apps create no drafts or transactions.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import pg from "pg";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { API_BASE, APP_ORIGIN, PLATFORM_DB, PPID_MCP_BASE, env } from "./lib/acceptance-env.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}docs/evidence/mcp-apps-instansi-sdk-2`;
const PLAYWRIGHT =
  process.env.PLAYWRIGHT_MODULE ??
  "file:///C:/Users/faishal/AppData/Local/Microsoft/WinGet/Packages/OpenJS.NodeJS.LTS_Microsoft.Winget.Source_8wekyb3d8bbwe/node-v24.20.0-win-x64/node_modules/@playwright/cli/node_modules/playwright/index.mjs";
const { chromium } = await import(PLAYWRIGHT);

const checks = [];
function record(name, ok, detail = null) {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) throw new Error(`READ_NAVIGATION_CHECK_FAILED: ${name}`);
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const NIK = `35150000${String(Date.now()).slice(-8)}`;
const KEYWORD = `arsip navigasi ${String(Date.now()).slice(-5)}`;

async function seedTickets() {
  const client = new Client({ name: "read-navigation-seed", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${PPID_MCP_BASE}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${env.PPID_MCP_ACCESS_TOKEN}` } },
  });
  await client.connect(transport);
  const tickets = [];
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
          tujuan_penggunaan: "Memeriksa arsip publik",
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
      const ticket = result.structuredContent?.data?.ticket_number;
      if (!ticket) throw new Error(`ticket ${index} missing`);
      tickets.push(ticket);
    }
  } finally {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
  return tickets;
}

async function publish(tickets) {
  const db = new pg.Client({
    connectionString: `postgres://${env.PPID_POSTGRES_USER}:${env.PPID_POSTGRES_PASSWORD}@127.0.0.1:${env.PPID_DB_PORT}/${env.PPID_POSTGRES_DB}`,
  });
  await db.connect();
  try {
    await db.query(
      `update ppid.permohonan_informasi
          set status = 'approved', processed_at = now(), admin_response = 'Arsip disetujui untuk uji.'
        where ticket_number = any($1::text[])`,
      [tickets],
    );
  } finally {
    await db.end();
  }
}

async function createConversation(skillUri) {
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

async function activate(conversationId, db, skillUri, institutionName) {
  const connection = (
    await db.query(
      `select id from public.mcp_connections where endpoint ilike '%ppid-mcp-server%' limit 1`,
    )
  ).rows[0];
  const skill = (
    await db.query(
      `select id, revision, digest, name from public.mcp_skills
        where connection_id = $1 and uri = $2 and is_active
        order by revision desc limit 1`,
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
      institutionName,
      skill.revision,
      skill.digest,
    ],
  );
}

async function openChat(browser, data, viewport) {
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

async function openReadTab(page, label, narrow) {
  if (narrow) {
    const tab = page.getByRole("tab", { name: label });
    await tab.waitFor({ timeout: 20_000 });
    await tab.click();
  }
  const frame = page.frameLocator("iframe.mcp-app__frame");
  return frame;
}

const platformDb = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${PLATFORM_DB.port}/${PLATFORM_DB.database}`,
});
await platformDb.connect();

const startedAt = new Date().toISOString();
let searchConversationId = null;
let statusConversationId = null;
try {
  mkdirSync(EVIDENCE, { recursive: true });
  const tickets = await seedTickets();
  await publish(tickets);
  const ticket = tickets[0];

  const search = await createConversation("skill://ppid/informasi-publik/SKILL.md");
  searchConversationId = search.conversation.conversationId;
  await activate(
    searchConversationId,
    platformDb,
    "skill://ppid/informasi-publik/SKILL.md",
    "PPID",
  );

  const status = await createConversation("skill://ppid/status-ppid/SKILL.md");
  statusConversationId = status.conversation.conversationId;
  await activate(statusConversationId, platformDb, "skill://ppid/status-ppid/SKILL.md", "PPID");

  const countReadWrites = async () =>
    (
      await platformDb.query(
        `select
           (select count(*)::int from public.agent_operations
             where conversation_id = any($1::uuid[])) as operations,
           (select count(*)::int from public.agent_workflow_snapshots
             where conversation_id = any($1::uuid[])) as drafts`,
        [[searchConversationId, statusConversationId]],
      )
    ).rows[0];
  const before = await countReadWrites();

  const browser = await chromium.launch({ headless: true });
  try {
    for (const viewport of [
      { name: "desktop", width: 1280, height: 950, narrow: false },
      { name: "narrow", width: 430, height: 900, narrow: true },
    ]) {
      const searchChat = await openChat(browser, search, {
        width: viewport.width,
        height: viewport.height,
      });
      try {
        let frame = await openReadTab(searchChat.page, "Informasi", viewport.narrow);
        await frame.locator("#search-query").waitFor({ timeout: 30_000 });
        await frame.locator("#search-query").fill(KEYWORD);
        await frame.getByRole("button", { name: "Cari arsip" }).click();
        await frame
          .locator(".card")
          .filter({ hasText: ticket })
          .first()
          .waitFor({ timeout: 20_000 });
        record(`${viewport.name}: pencarian Informasi Publik menampilkan arsip`, true, {
          keyword: KEYWORD,
          ticket,
        });
        await searchChat.page.screenshot({
          path: `${EVIDENCE}/09-search-${viewport.name}.png`,
          fullPage: true,
        });

        await searchChat.page.reload({ waitUntil: "networkidle", timeout: 60_000 });
        await searchChat.page.waitForTimeout(1_000);
        await searchChat.page
          .getByRole("button", { name: /buka percakapan gov-agent/i })
          .first()
          .click();
        await searchChat.page
          .getByRole("dialog", { name: /gov-agent/i })
          .waitFor({ timeout: 30_000 });
        frame = await openReadTab(searchChat.page, "Informasi", viewport.narrow);
        await frame.locator("#search-query").waitFor({ timeout: 30_000 });
        await frame.locator("#search-query").fill(KEYWORD);
        await frame.getByRole("button", { name: "Cari arsip" }).click();
        await frame
          .locator(".card")
          .filter({ hasText: ticket })
          .first()
          .waitFor({ timeout: 20_000 });
        record(`${viewport.name}: pencarian tetap benar setelah muat ulang`, true, { ticket });
      } finally {
        await searchChat.context.close();
      }

      const statusChat = await openChat(browser, status, {
        width: viewport.width,
        height: viewport.height,
      });
      try {
        let frame = await openReadTab(statusChat.page, "Status", viewport.narrow);
        await frame.locator("#status-query").waitFor({ timeout: 30_000 });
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
    "Pencarian dan status tidak membuat draf atau transaksi baru",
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
    conversations: { search: searchConversationId, status: statusConversationId },
    checks,
    summary: {
      passed: checks.filter((check) => check.ok).length,
      failed: checks.filter((check) => !check.ok).length,
    },
  };
  writeFileSync(`${EVIDENCE}/09-read-navigation.json`, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`SUMMARY ${evidence.summary.passed} passed, ${evidence.summary.failed} failed`);
} finally {
  await platformDb.end();
}
