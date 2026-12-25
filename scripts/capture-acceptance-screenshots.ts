import { readFileSync, mkdirSync } from "node:fs";
import pg from "pg";
import { z } from "zod";
import { loadChromium } from "./lib/playwright-runtime.ts";
import { stringifyJson } from "./lib/json.ts";
import type { Page } from "playwright";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const chromium = await loadChromium();

const envEntries: Array<[string, string]> = readFileSync(`${ROOT}.env`, "utf8")
  .split(/\r?\n/)
  .filter((line) => line && !line.startsWith("#") && line.includes("="))
  .map((line) => {
    const index = line.indexOf("=");
    return [line.slice(0, index), line.slice(index + 1).trim()];
  });
const env: Record<string, string | undefined> = Object.fromEntries(envEntries);
const visualSchema = z
  .object({
    consent: z.object({ cookie: z.string() }).loose(),
    cookie: z.string(),
  })
  .loose();
const visualParsed: unknown = JSON.parse(
  readFileSync(`${ROOT}test-results/acceptance-mcp-instansi.visual.json`, "utf8"),
);
const visual = visualSchema.parse(visualParsed);
const output = `${ROOT}test-results/screenshots`;
mkdirSync(output, { recursive: true });

const db = new pg.Client({
  connectionString: `postgres://${String(env["POSTGRES_USER"])}:${String(env["POSTGRES_PASSWORD"])}@127.0.0.1:${env["PLATFORM_DB_PORT"] ?? "5432"}/${String(env["POSTGRES_DB"])}`,
});
await db.connect();
type ConnectionRow = {
  id: string;
  name: string;
};
const { rows: connections } = await db.query<ConnectionRow>(
  "select id, name from public.mcp_connections where name in ('PPID','Dukcapil','DPMPTSP') order by name",
);
await db.end();
const connectionId: Record<string, string> = Object.fromEntries(
  connections.map((row) => [row.name, row.id]),
);

const browser = await chromium.launch({ headless: true });
const captured: string[] = [];

async function citizenPage(cookieValue: string) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1500 },
    locale: "id-ID",
  });
  await context.addCookies([
    {
      name: "gov-agent",
      value: cookieValue.replace(/^gov-agent=/, ""),
      domain: "localhost",
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  await openConversation(page);
  return { context, page };
}

async function openConversation(page: Page): Promise<void> {
  await page.goto("http://localhost:3000", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForTimeout(2000);
  const tooltipClose = page.getByRole("button", { name: "Tutup pemberitahuan Gov-Agent" });
  if (await tooltipClose.count()) await tooltipClose.click().catch(() => undefined);
  const open = page.getByRole("button", { name: "Buka percakapan Gov-Agent" });
  await open.waitFor({ timeout: 60_000 });
  await open.click();
  await page.addStyleTag({
    content:
      ".gov-agent-dialog{height:calc(100dvh - 24px)!important;max-height:calc(100dvh - 24px)!important}",
  });
}

async function captureCitizen(
  name: string,
  cookieValue: string,
  kind: string,
  file: string,
): Promise<void> {
  const { context, page } = await citizenPage(cookieValue);
  const card = page.getByTestId("review-card");
  try {
    await card.waitFor({ timeout: 20_000 });
  } catch {
    await openConversation(page);
    await card.waitFor({ timeout: 30_000 });
  }
  const actualKind = await card.getAttribute("data-kind");
  if (actualKind !== kind) throw new Error(`${name}: expected ${kind}, got ${String(actualKind)}`);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${output}/${file}-dialog.png` });
  await card.screenshot({ path: `${output}/${file}-card.png` });
  captured.push(`${file}-dialog.png`, `${file}-card.png`);
  await context.close();
}

await captureCitizen("consent", visual.consent.cookie, "review_consent", "01-izin-berbagi-ppid");
await captureCitizen("review", visual.cookie, "review", "02-review-ppid");

const admin = await browser.newContext({
  viewport: { width: 1440, height: 1100 },
  locale: "id-ID",
});
const loginResponse = await fetch("http://localhost:4000/api/auth/login", {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" },
  body: stringifyJson({
    email: env["BOOTSTRAP_ADMIN_EMAIL"],
    password: env["BOOTSTRAP_ADMIN_PASSWORD"],
  }),
});
if (!loginResponse.ok) throw new Error(`login ${String(loginResponse.status)}`);
const sessionCookie = loginResponse.headers
  .getSetCookie()
  .map((entry) => entry.split(";")[0])
  .find((entry) => entry?.startsWith("gov_agent_session="));
if (!sessionCookie) throw new Error("session cookie missing");
await admin.addCookies([
  {
    name: "gov_agent_session",
    value: sessionCookie.slice("gov_agent_session=".length),
    domain: "localhost",
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
  },
]);
const page = await admin.newPage();
await page.goto("http://localhost:3000/platform/mcp", {
  waitUntil: "domcontentloaded",
  timeout: 60_000,
});
await page.locator('a[href^="/platform/mcp/"]').first().waitFor({ timeout: 60_000 });
await page.waitForTimeout(800);
await page.screenshot({ path: `${output}/03-koneksi-mcp.png`, fullPage: true });
captured.push("03-koneksi-mcp.png");

const catalogPages: Array<[string, string]> = [
  ["PPID", "04-katalog-skill-ppid"],
  ["Dukcapil", "05-katalog-skill-dukcapil"],
  ["DPMPTSP", "06-katalog-skill-dpmptsp"],
];
for (const [name, file] of catalogPages) {
  await page.goto(`http://localhost:3000/platform/mcp/${String(connectionId[name])}`, {
    waitUntil: "domcontentloaded",
    timeout: 60_000,
  });
  await page.getByText("Katalog Skill instansi").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${output}/${file}.png`, fullPage: true });
  const skillCard = page
    .getByText("Katalog Skill instansi")
    .locator('xpath=ancestor::div[@data-slot="card"]');
  await skillCard.screenshot({ path: `${output}/${file}-kartu.png` });
  const detailCard = page
    .getByText("Detail koneksi")
    .locator('xpath=ancestor::div[@data-slot="card"]');
  await detailCard.screenshot({ path: `${output}/${file}-detail.png` });
  captured.push(`${file}.png`, `${file}-kartu.png`, `${file}-detail.png`);
}

await browser.close();
console.log(stringifyJson({ output, captured }, null, 2));
