import { sanitizeEvidence } from "./lib/evidence.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { randomInt, randomUUID } from "node:crypto";
import pg from "pg";
import type { BrowserContext, Frame, FrameLocator, Page } from "playwright";
import { loadChromium } from "./lib/playwright-runtime.ts";
import { API_BASE, APP_ORIGIN, PLATFORM_DB } from "./lib/acceptance-env.ts";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const chromium = await loadChromium();

const API = API_BASE;
const ORIGIN = APP_ORIGIN;
const EVIDENCE = `${ROOT}test-results/evidence/perbaikan-pengiriman-formulir-ppid-2026-12-12`;

type CheckEntry = { name: string; ok: boolean; detail: unknown; at: string };
type Artifacts = {
  conversationId?: string;
  initialDraftId?: string | null;
  values?: { nik: string; suffix: string };
  ticket?: string;
  desktopErrors?: string[];
  checks?: CheckEntry[];
  summary?: string;
};
type ConversationPayload = { conversationId: string };
type ConnectionRow = { id: string };
type SkillRow = { id: string; revision: number; digest: string; name: string };

const checks: CheckEntry[] = [];
const artifacts: Artifacts = {};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isConversationPayload(
  value: unknown,
): value is ConversationPayload & Record<string, unknown> {
  return isRecord(value) && typeof value["conversationId"] === "string";
}

function firstRow<T>(rows: T[], message: string): T {
  const row = rows[0];
  if (row === undefined) throw new Error(message);
  return row;
}

function record(name: string, ok: boolean, detail: unknown = null): void {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  if (!ok) throw new Error(`BROWSER_CHECK_FAILED: ${name} ${detail ? JSON.stringify(detail) : ""}`);
}

function expect(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${String(PLATFORM_DB.port)}/${PLATFORM_DB.database}`,
});
await db.connect();

async function createConversation(): Promise<{
  conversation: ConversationPayload & Record<string, unknown>;
  cookie: { name: string; value: string };
}> {
  const created = await fetch(`${API}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: ORIGIN },
  });
  if (!created.ok) throw new Error(`conversation ${String(created.status)}`);
  const createdBody: unknown = await created.json();
  if (!isConversationPayload(createdBody)) {
    throw new Error("conversation payload missing conversationId");
  }
  const conversation = createdBody;
  const setCookie = created.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0] ?? "")
    .find((entry) => entry.startsWith("gov-agent=") || entry.startsWith("__Host-gov-agent="));
  if (!setCookie) throw new Error("citizen cookie missing");
  const connection = firstRow(
    (
      await db.query<ConnectionRow>(
        `select id from public.mcp_connections where endpoint ilike '%ppid-mcp-server%' limit 1`,
      )
    ).rows,
    "ppid connection missing",
  );
  const skill = firstRow(
    (
      await db.query<SkillRow>(
        `select id, revision, digest, name from public.mcp_skills
        where connection_id = $1 and uri like '%permohonan-informasi/SKILL.md' and is_active
        order by revision desc limit 1`,
        [connection.id],
      )
    ).rows,
    "ppid skill missing",
  );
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
    [
      conversation.conversationId,
      skill.id,
      connection.id,
      skill.name,
      skill.revision,
      skill.digest,
    ],
  );
  return {
    conversation,
    cookie: {
      name: setCookie.slice(0, setCookie.indexOf("=")),
      value: setCookie.slice(setCookie.indexOf("=") + 1),
    },
  };
}

async function openGovAgent(context: BrowserContext): Promise<{
  page: Page;
  frame: FrameLocator;
  errors: string[];
}> {
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForTimeout(2_000);
  await page
    .getByRole("button", { name: /buka percakapan gov-agent/i })
    .first()
    .click();
  await page.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });
  const frame = page.frameLocator('iframe[title="Aplikasi formulir layanan"]');
  await frame.getByLabel(/Nama lengkap/).waitFor({ timeout: 30_000 });
  return { page, frame, errors };
}

function appFrame(page: Page): Frame {
  const frame = page
    .frames()
    .find(
      (entry) =>
        entry !== page.mainFrame() &&
        (entry.url() === "about:srcdoc" || /\/drafts\/[^/]+\/app$/.test(entry.url())),
    );
  if (!frame) throw new Error("form app frame not found");
  return frame;
}

async function waitForDraftId(page: Page): Promise<string | null> {
  return page.locator('iframe[title="Aplikasi formulir layanan"]').getAttribute("data-draft-id");
}

async function fillValidForm(
  page: Page,
  frame: FrameLocator,
): Promise<{ nik: string; suffix: string }> {
  const suffix = randomUUID().slice(0, 8);
  const nik = `3520${String(randomInt(10_000_000, 99_999_999))}${String(randomInt(0, 9_999)).padStart(4, "0")}`;
  await frame.getByLabel(/Nama lengkap/).fill(`Budi Santoso ${suffix}`);
  await frame.getByLabel(/^NIK/).fill(nik);
  await frame.getByLabel(/Alamat/).fill("Jl. Contoh No. 1, Bojonegoro");
  await frame.getByLabel(/Pekerjaan/).fill("Peneliti");
  await frame.getByLabel(/Nomor telepon/).fill(`08${String(randomInt(10_000_000, 99_999_999))}`);
  await frame.getByLabel(/Email/).fill(`warga-${suffix}@example.test`);
  await frame
    .getByLabel(/Rincian informasi/)
    .fill("Data anggaran pembangunan jalan tahun 2025 untuk skripsi.");
  await frame.getByLabel(/Tujuan penggunaan/).fill("Untuk keperluan administrasi internal.");
  await frame.getByLabel(/Cara memperoleh/).selectOption("salinan");
  await frame.getByLabel(/Cara mendapatkan salinan/).selectOption("email");
  await page.locator("#form-doc-ktp").setInputFiles({
    name: "ktp-sintetis.png",
    mimeType: "image/png",
    buffer: png,
  });
  await page.locator("#form-doc-button-ktp").waitFor({ timeout: 20_000 });
  return { nik, suffix };
}

try {
  mkdirSync(EVIDENCE, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const desktop = await createConversation();
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: "id-ID",
      permissions: ["clipboard-read", "clipboard-write"],
    });
    await context.addCookies([
      { name: desktop.cookie.name, value: desktop.cookie.value, domain: "localhost", path: "/" },
    ]);
    const { page, frame, errors } = await openGovAgent(context);
    artifacts.conversationId = desktop.conversation.conversationId;
    const initialDraftId = await waitForDraftId(page);
    artifacts.initialDraftId = initialDraftId;
    const sandbox = await appFrame(page).evaluate(() => {
      let crossOrigin = false;
      try {
        void parent.document.body;
      } catch {
        crossOrigin = true;
      }
      return { origin: location.origin, crossOrigin };
    });
    record(
      "Iframe formulir berjalan di origin sandbox terpisah",
      sandbox.origin === "null" && sandbox.crossOrigin,
      sandbox,
    );

    await page.getByRole("button", { name: "Kirim", exact: true }).click();
    await frame.locator("#error-nama_lengkap").filter({ hasText: "wajib diisi" }).waitFor({
      timeout: 20_000,
    });
    const activeField = await appFrame(page).evaluate(() => document.activeElement?.id ?? null);
    record("Pengiriman kosong memfokuskan kolom pertama", activeField === "f-nama_lengkap", {
      activeField,
      draftId: await waitForDraftId(page),
    });
    await page.screenshot({ path: `${EVIDENCE}/desktop-validation.png` });

    await frame.getByLabel(/Nama lengkap/).fill("Budi Santoso");
    await frame.getByLabel(/Nama lengkap/).blur();
    await frame.locator("#error-nama_lengkap").filter({ hasText: "wajib diisi" }).waitFor({
      state: "hidden",
      timeout: 10_000,
    });
    record("Pesan kolom hilang setelah nilainya diperbaiki", true);

    const values = await fillValidForm(page, frame);
    artifacts.values = values;
    await page.waitForTimeout(1_500);
    await page.getByRole("button", { name: "Kirim", exact: true }).click();
    const receipt = page.getByRole("dialog", { name: "Pengiriman berhasil" });
    try {
      await receipt.waitFor({ timeout: 90_000 });
    } catch (error) {
      await page.screenshot({ path: `${EVIDENCE}/desktop-submit-failed.png` });
      const alerts = await page.locator(".form-panel__alert").allInnerTexts();
      const frameText = await appFrame(page)
        .locator("body")
        .innerText()
        .catch(() => "");
      console.error("SUBMIT_FAILED alerts=", alerts);
      console.error("SUBMIT_FAILED frame=", frameText.slice(0, 3000));
      throw error;
    }
    const ticket = (await receipt.locator(".form-receipt__number").innerText()).trim();
    artifacts.ticket = ticket;
    expect(/^[0-9]{3}\/PPID\/[A-Z]+\/[0-9]{4}$/.test(ticket), `unexpected ticket ${ticket}`);
    record("Modal Pengiriman berhasil menampilkan tiket resmi", true, { ticket });
    await page.screenshot({ path: `${EVIDENCE}/desktop-receipt.png` });

    await receipt.getByRole("button", { name: "Salin nomor tiket" }).click();
    await receipt.getByText("Nomor tiket disalin").waitFor({ timeout: 10_000 });
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip === ticket, `clipboard mismatch: ${clip}`);
    expect(await receipt.isVisible(), "receipt closed after copying");
    record("Salin nomor tiket menyalin persis dan modal tetap terbuka", true, { clip });

    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error("clipboard denied")) },
      });
    });
    await receipt.getByRole("button", { name: "Salin nomor tiket" }).click();
    await receipt.getByText(/Pilih dan salin/).waitFor({ timeout: 10_000 });
    expect(await receipt.isVisible(), "receipt closed after clipboard failure");
    record("Clipboard gagal menampilkan pesan dan nomor tetap terlihat", true);

    await page.getByText(ticket, { exact: false }).first().waitFor({ timeout: 20_000 });
    const ticketMessages = await page.getByText(ticket, { exact: false }).count();
    record("Pesan konfirmasi asisten memuat tiket", ticketMessages >= 1, { ticketMessages });

    await receipt.getByRole("button", { name: "OK" }).click();
    await page.waitForTimeout(3_000);
    const nextDraftId = await waitForDraftId(page);
    expect(nextDraftId && nextDraftId !== initialDraftId, "next draft was not opened");
    const nextName = await frame.getByLabel(/Nama lengkap/).inputValue();
    expect(nextName === "", "next draft is not empty");
    record("OK membuka draf aktif baru yang kosong", true, { nextDraftId });

    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(2_000);
    await page
      .getByRole("button", { name: /buka percakapan gov-agent/i })
      .first()
      .click();
    await page.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2_000);
    const afterReload = await page.getByText(ticket, { exact: false }).count();
    expect(afterReload >= 1, "ticket receipt disappeared after reload");
    record("Reload tetap memperlihatkan pesan konfirmasi", true, { afterReload });
    await page.screenshot({ path: `${EVIDENCE}/desktop-after-reload.png` });

    record("Tidak ada page error pada alur desktop", errors.length === 0, { errors });
    artifacts.desktopErrors = errors;
    await context.close();

    const mobileData = await createConversation();
    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: "id-ID",
    });
    await mobileContext.addCookies([
      {
        name: mobileData.cookie.name,
        value: mobileData.cookie.value,
        domain: "localhost",
        path: "/",
      },
    ]);
    const mobilePage = await mobileContext.newPage();
    await mobilePage.goto(ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
    await mobilePage.waitForTimeout(2_000);
    await mobilePage
      .getByRole("button", { name: /buka percakapan gov-agent/i })
      .first()
      .click();
    await mobilePage.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });
    await mobilePage.getByRole("tab", { name: /Formulir/ }).click();
    const mobileFrame = mobilePage.frameLocator('iframe[title="Aplikasi formulir layanan"]');
    await mobileFrame.getByLabel(/Nama lengkap/).waitFor({ timeout: 30_000 });
    const overflow = await mobilePage.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    record("Tampilan ponsel menampilkan tab Formulir tanpa luapan horizontal", !overflow, {
      overflow,
    });
    await mobilePage.screenshot({ path: `${EVIDENCE}/mobile-form.png` });
    await mobileContext.close();
  } finally {
    await browser.close();
  }

  artifacts.checks = checks;
  artifacts.summary = `${String(checks.filter((check) => check.ok).length)}/${String(checks.length)}`;
  writeFileSync(
    `${EVIDENCE}/browser-acceptance.json`,
    sanitizeEvidence(JSON.stringify(artifacts, null, 2)),
  );
  writeFileSync(
    `${EVIDENCE}/browser-acceptance.txt`,
    sanitizeEvidence(
      [
        "PPID form browser acceptance",
        `Conversation: ${artifacts.conversationId ?? "-"}`,
        `Draft: ${artifacts.initialDraftId ?? "-"}`,
        `Ticket: ${artifacts.ticket ?? "-"}`,
        "",
        ...checks.map((check) => `[${check.ok ? "PASS" : "FAIL"}] ${check.name}`),
        "",
        `SUMMARY ${artifacts.summary}`,
      ].join("\n"),
    ),
  );
  console.log(`SUMMARY ${artifacts.summary}`);
} finally {
  await db.end();
}
