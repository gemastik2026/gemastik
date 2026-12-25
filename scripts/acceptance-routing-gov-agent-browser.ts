import { mkdirSync, writeFileSync } from "node:fs";
import type { Page } from "playwright";
import { API_BASE, APP_ORIGIN, ROOT_URL, env } from "./lib/acceptance-env.ts";
import { stringifyJson } from "./lib/json.ts";
import { loadChromium } from "./lib/playwright-runtime.ts";

const chromium = await loadChromium();

const output =
  process.argv[2] ??
  `${ROOT_URL}test-results/evidence/routing-gov-agent/browser-${new Date()
    .toISOString()
    .replace(/[:.]/g, "-")}/browser.json`;
mkdirSync(output.replace(/[\\/][^\\/]+$/, ""), { recursive: true });

interface Check {
  name: string;
  ok: boolean;
  detail: unknown;
  at: string;
}

const checks: Check[] = [];
function record(name: string, ok: boolean, detail: unknown = null): void {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` ${stringifyJson(detail)}` : ""}`);
}

function clean(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function activeServiceState(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const active = document.querySelector('[data-testid="active-service"]');
    return active ? active.textContent : null;
  });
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
  const stateBefore = await activeServiceState(page);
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
  const stateAfter = await activeServiceState(page);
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
  stringifyJson(
    {
      appOrigin: APP_ORIGIN,
      apiBase: API_BASE,
      model: env["OLLAMA_MODEL"],
      checks,
      passed: checks.length - failed,
      failed,
    },
    null,
    2,
  ) + "\n",
);
console.log(
  `BROWSER ROUTING ${String(checks.length - failed)}/${String(checks.length)} passed -> ${output}`,
);
if (failed > 0) process.exitCode = 1;
