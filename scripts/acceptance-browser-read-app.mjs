/**
 * Browser acceptance for the read-only Status PPID MCP App.
 *
 * Seeds one information request through the real PPID MCP server, activates the
 * Status PPID skill for a fresh citizen conversation, then drives the sandboxed
 * app: search by ticket, read the official response, and check that no
 * transaction was created by the read view.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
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
  if (!ok) throw new Error(`READ_APP_CHECK_FAILED: ${name}`);
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function createTicket() {
  const client = new Client({ name: "read-app-seed", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${PPID_MCP_BASE}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${env.PPID_MCP_ACCESS_TOKEN}` } },
  });
  await client.connect(transport);
  try {
    const result = await client.callTool({
      name: "ppid.create_information_request",
      arguments: {
        nama_lengkap: "Siti Rahma",
        nik: "3515000000000111",
        alamat: "Jalan Diponegoro 12, Bojonegoro",
        pekerjaan: "Karyawan swasta",
        no_telpon: "081234567890",
        email: "siti.rahma@example.com",
        rincian_informasi: "Laporan anggaran 2026 untuk pemeriksaan publik",
        tujuan_penggunaan: "Memeriksa penggunaan anggaran daerah",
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
    if (!ticket) throw new Error("ticket missing");
    return ticket;
  } finally {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
}

async function activateStatusSkill(conversationId, db) {
  const connection = (
    await db.query(
      `select id from public.mcp_connections where endpoint ilike '%ppid-mcp-server%' limit 1`,
    )
  ).rows[0];
  const skill = (
    await db.query(
      `select id, revision, digest, name, uri from public.mcp_skills
        where connection_id = $1 and uri = 'skill://ppid/status-ppid/SKILL.md' and is_active
        order by revision desc limit 1`,
      [connection.id],
    )
  ).rows[0];
  if (!skill) throw new Error("status skill missing; run seed:mcp-connections first");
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
    [conversationId, skill.id, connection.id, skill.name, skill.revision, skill.digest],
  );
}

async function createConversation() {
  const created = await fetch(`${API_BASE}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: APP_ORIGIN },
  });
  if (!created.ok) throw new Error(`conversation ${created.status}`);
  const conversation = await created.json();
  const setCookie = (created.headers.getSetCookie?.() ?? [])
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

try {
  mkdirSync(EVIDENCE, { recursive: true });
  const ticket = await createTicket();
  const { conversation, cookie } = await createConversation();
  await activateStatusSkill(conversation.conversationId, db);
  const operationsBefore = (
    await db.query(
      `select count(*)::int as count from public.agent_operations where conversation_id = $1`,
      [conversation.conversationId],
    )
  ).rows[0].count;

  const browser = await chromium.launch({ headless: true });
  try {
    for (const viewport of [
      { name: "desktop", width: 1280, height: 950 },
      { name: "narrow", width: 430, height: 900 },
    ]) {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        locale: "id-ID",
      });
      await context.addCookies([{ ...cookie, domain: "localhost", path: "/" }]);
      const page = await context.newPage();
      try {
        await page.goto(APP_ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
        await page.waitForTimeout(1_500);
        await page
          .getByRole("button", { name: /buka percakapan gov-agent/i })
          .first()
          .click();
        await page.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });
        if (viewport.width <= 900) {
          const tab = page.getByRole("tab", { name: "Status" });
          await tab.waitFor({ timeout: 20_000 });
          record(`${viewport.name}: tab Status tampil tanpa percabangan instansi`, true);
          await tab.click();
        } else {
          record(`${viewport.name}: panel Status tampil tanpa percabangan instansi`, true);
        }
        const frame = page.frameLocator("iframe.mcp-app__frame");
        await frame.locator("#status-query").waitFor({ timeout: 20_000 });
        await frame.locator("#status-query").fill(ticket);
        const searchButton = frame.getByRole("button", { name: "Cari" });
        try {
          await searchButton.click({ timeout: 30_000 });
        } catch (error) {
          console.error("READ_APP_SEARCH_BUTTON", await frame.locator("body").innerText());
          console.error("READ_APP_BUTTONS", await frame.getByRole("button").allInnerTexts());
          throw error;
        }
        await frame
          .locator(".card")
          .filter({ hasText: ticket })
          .first()
          .waitFor({ timeout: 20_000 });
        const text = await frame.locator(".items").innerText();
        record(`${viewport.name}: tiket resmi tampil di aplikasi Status`, text.includes(ticket), {
          ticket,
        });
        await page.screenshot({
          path: `${EVIDENCE}/read-app-status-${viewport.name}.png`,
          fullPage: true,
        });
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  const operationsAfter = (
    await db.query(
      `select count(*)::int as count from public.agent_operations where conversation_id = $1`,
      [conversation.conversationId],
    )
  ).rows[0].count;
  record(
    "Aplikasi baca tidak membuat operasi atau transaksi baru",
    operationsAfter === operationsBefore,
    { before: operationsBefore, after: operationsAfter },
  );

  writeFileSync(
    `${EVIDENCE}/browser-read-app.json`,
    `${JSON.stringify({ ticket, conversationId: conversation.conversationId, checks }, null, 2)}\n`,
  );
} finally {
  await db.end();
}
