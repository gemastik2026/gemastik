/**
 * Capture desktop/mobile evidence for the interactive PPID form by driving the
 * live web app with a seeded citizen conversation.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";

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
const PLAYWRIGHT =
  process.env.PLAYWRIGHT_MODULE ??
  "file:///C:/Users/faishal/AppData/Local/Microsoft/WinGet/Packages/OpenJS.NodeJS.LTS_Microsoft.Winget.Source_8wekyb3d8bbwe/node-v24.20.0-win-x64/node_modules/@playwright/cli/node_modules/playwright/index.mjs";
const { chromium } = await import(PLAYWRIGHT);
import { API_BASE, APP_ORIGIN } from "./lib/acceptance-env.mjs";

const API = API_BASE;
const ORIGIN = APP_ORIGIN;
const EVIDENCE = `${ROOT}docs/evidence/formulir-interaktif-2026-12-12`;

const db = new pg.Client({
  connectionString: `postgres://${env.POSTGRES_USER}:${env.POSTGRES_PASSWORD}@127.0.0.1:5432/${env.POSTGRES_DB}`,
});
await db.connect();

function record(name, ok, detail = null) {
  checks.push({ name, ok, detail });
  if (!ok) throw new Error(`BROWSER_CHECK_FAILED: ${name} ${JSON.stringify(detail)}`);
}
const checks = [];

const created = await fetch(`${API}/gov-agent/conversations`, {
  method: "POST",
  headers: { Origin: ORIGIN },
});
if (!created.ok) throw new Error(`conversation ${created.status}`);
const conversation = await created.json();
const setCookie = (created.headers.getSetCookie?.() ?? [])
  .map((entry) => entry.split(";")[0])
  .find((entry) => entry.startsWith("gov-agent=") || entry.startsWith("__Host-gov-agent="));
if (!setCookie) throw new Error("citizen cookie missing");
const cookieName = setCookie.slice(0, setCookie.indexOf("="));
const cookieValue = setCookie.slice(setCookie.indexOf("=") + 1);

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
  [conversation.conversationId, skill.id, connection.id, skill.name, skill.revision, skill.digest],
);

const browser = await chromium.launch({ headless: true });
const errors = [];
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: "id-ID",
  });
  await context.addCookies([
    { name: cookieName, value: cookieValue, domain: "localhost", path: "/" },
  ]);
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error("PAGEERROR", error.message);
  });
  await page.goto(APP_ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForTimeout(4_000);
  await page.getByRole("button", { name: /buka percakapan gov-agent/i }).click();
  await page.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });
  const openForm = page.getByRole("button", { name: /buka formulir/i });
  await openForm.waitFor({ timeout: 30_000 });
  await openForm.click();
  await page.getByRole("heading", { name: "Permohonan informasi" }).waitFor();
  record("Formulir standar tampil di desktop", true);
  await page.screenshot({ path: `${EVIDENCE}/form-desktop.png`, fullPage: false });

  const purpose = page.getByRole("textbox", { name: /tujuan penggunaan/i });
  const purposeValue = `Untuk keperluan administrasi ${randomUUID().slice(0, 6)}.`;
  await purpose.fill(purposeValue);
  await purpose.blur();
  await page.getByText("Tersimpan", { exact: true }).waitFor({ timeout: 20_000 });
  record("Autosave setelah jeda dan blur", true, { purposeValue });

  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(4_000);
  await page.getByRole("button", { name: /buka percakapan gov-agent/i }).click();
  await page.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: /buka formulir/i }).click();
  await page.getByRole("textbox", { name: /tujuan penggunaan/i }).waitFor({ timeout: 20_000 });
  const restored = await page.getByRole("textbox", { name: /tujuan penggunaan/i }).inputValue();
  record("Nilai kolom pulih setelah muat ulang", restored === purposeValue, {
    expected: purposeValue,
    restored,
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(4_000);
  await page.getByRole("button", { name: /buka percakapan gov-agent/i }).click();
  await page.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });
  await page.getByRole("tab", { name: /formulir/i }).click();
  await page.getByRole("heading", { name: "Permohonan informasi" }).waitFor();
  await page.screenshot({ path: `${EVIDENCE}/form-mobile.png`, fullPage: false });
  record("Tab Formulir tampil di layar ponsel", true);
  record("Tidak ada error halaman", errors.length === 0, errors);
} finally {
  await browser.close();
  await db.end();
}

writeFileSync(
  `${EVIDENCE}/browser-evidence.txt`,
  [
    "Browser evidence",
    `Conversation: ${conversation.conversationId}`,
    "",
    ...checks.map((check) => `[${check.ok ? "PASS" : "FAIL"}] ${check.name}`),
    "",
    `Screenshots: form-desktop.png, form-mobile.png`,
  ].join("\n"),
);
console.log(`BROWSER SUMMARY ${checks.filter((check) => check.ok).length}/${checks.length}`);
