/**
 * Browser companion for the routing matrix. It sends R01 through the real UI,
 * verifies that no workflow card appears, then reloads and compares the
 * rendered conversation (R14 parity).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { API_BASE, APP_ORIGIN, ROOT_URL, env } from "./lib/acceptance-env.mjs";

const PLAYWRIGHT =
  process.env.PLAYWRIGHT_MODULE ??
  "file:///C:/Users/faishal/AppData/Local/Microsoft/WinGet/Packages/OpenJS.NodeJS.LTS_Microsoft.Winget.Source_8wekyb3d8bbwe/node-v24.20.0-win-x64/node_modules/@playwright/cli/node_modules/playwright/index.mjs";
const { chromium } = await import(PLAYWRIGHT);

const output =
  process.argv[2] ??
  `${ROOT_URL}docs/evidence/routing-gov-agent/browser-${new Date()
    .toISOString()
    .replace(/[:.]/g, "-")}/browser.json`;
mkdirSync(output.replace(/[\\/][^\\/]+$/, ""), { recursive: true });

const checks = [];
function record(name, ok, detail = null) {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` ${JSON.stringify(detail)}` : ""}`);
}

function clean(value) {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 950 },
    locale: "id-ID",
  });
  const page = await context.newPage();
  await page.goto(APP_ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForTimeout(1_000);
  await page
    .getByRole("button", { name: /buka percakapan gov-agent/i })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await dialog.waitFor({ timeout: 30_000 });
  const input = dialog.getByLabel("Ketik pertanyaan Anda");
  await input.fill("Layanan apa saja yang bisa Anda layani?");
  await input.press("Enter");
  const assistant = dialog.locator('[data-testid="gov-agent-message"]').last();
  await assistant.waitFor({ timeout: 300_000 });
  const text = clean(await assistant.innerText());
  const card = await dialog.getByTestId("review-card").count();
  record("R01 katalog dijawab tanpa kartu", text.length > 20 && card === 0, {
    textLength: text.length,
    cards: card,
  });
  const stateBefore = await page.evaluate(() => {
    const active = document.querySelector('[data-testid="active-service"]');
    return active ? active.textContent : null;
  });
  await page.reload({ waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForTimeout(1_000);
  await page
    .getByRole("button", { name: /buka percakapan gov-agent/i })
    .first()
    .click();
  const dialogReloaded = page.getByRole("dialog", { name: /gov-agent/i });
  await dialogReloaded.waitFor({ timeout: 30_000 });
  const reloadedText = clean(
    await dialogReloaded.locator('[data-testid="gov-agent-message"]').last().innerText(),
  );
  const stateAfter = await page.evaluate(() => {
    const active = document.querySelector('[data-testid="active-service"]');
    return active ? active.textContent : null;
  });
  record(
    "R14 teks dan layanan aktif identik setelah muat ulang",
    reloadedText === text && stateAfter === stateBefore,
    {
      textEqual: reloadedText === text,
      stateEqual: stateAfter === stateBefore,
    },
  );
  await page.screenshot({
    path: `${output.replace(/[\\/][^\\/]+$/, "")}/r01-reload.png`,
    fullPage: true,
  });
} finally {
  await browser.close();
}

const failed = checks.filter((check) => !check.ok).length;
writeFileSync(
  output,
  `${JSON.stringify(
    {
      appOrigin: APP_ORIGIN,
      apiBase: API_BASE,
      model: env.OLLAMA_MODEL,
      checks,
      passed: checks.length - failed,
      failed,
    },
    null,
    2,
  )}\n`,
);
console.log(`BROWSER ROUTING ${checks.length - failed}/${checks.length} passed -> ${output}`);
if (failed > 0) process.exitCode = 1;
