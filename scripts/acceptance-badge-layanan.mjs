import { sanitizeEvidence } from "./lib/evidence.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import pg from "pg";
import { API_BASE, APP_ORIGIN, PLATFORM_DB, ROOT_URL } from "./lib/acceptance-env.mjs";

const ROOT = ROOT_URL;
const EVIDENCE = `${ROOT}test-results/evidence/badge-layanan-terpilih`;
const PLAYWRIGHT =
  process.env.PLAYWRIGHT_MODULE ??
  "file:///C:/Users/faishal/AppData/Local/Microsoft/WinGet/Packages/OpenJS.NodeJS.LTS_Microsoft.Winget.Source_8wekyb3d8bbwe/node-v24.20.0-win-x64/node_modules/@playwright/cli/node_modules/playwright/index.mjs";
const { chromium } = await import(PLAYWRIGHT);

const startedAt = new Date().toISOString();
const checks = [];
const artifacts = { startedAt, checks };

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function record(name, ok, detail = null) {
  checks.push({ name, ok: Boolean(ok), detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` ${JSON.stringify(detail)}` : ""}`);
  if (!ok) throw new Error(`BADGE_CHECK_FAILED: ${name}`);
}

function normalize(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${PLATFORM_DB.port}/${PLATFORM_DB.database}`,
});
await db.connect();

async function createConversation() {
  const response = await fetch(`${API_BASE}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: APP_ORIGIN },
  });
  if (!response.ok) throw new Error(`conversation create ${response.status}`);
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

async function seedLongService(conversationId) {
  const connection = (
    await db.query(
      `select id from public.mcp_connections where endpoint ilike '%ppid-mcp-server%' limit 1`,
    )
  ).rows[0];
  const skill = (
    await db.query(
      `select id, revision, digest from public.mcp_skills
        where connection_id = $1 and uri like '%permohonan-informasi/SKILL.md' and is_active
        order by revision desc limit 1`,
      [connection.id],
    )
  ).rows[0];
  if (!connection || !skill) throw new Error("PPID Permohonan Informasi not seeded");
  const skillRevision = (
    await db.query(
      `select id from public.mcp_skill_revisions
        where skill_id = $1 and revision = $2 limit 1`,
      [skill.id, skill.revision],
    )
  ).rows[0];
  if (!skillRevision) throw new Error("PPID skill revision missing");
  const longName = "Permohonan Informasi Publik dan Salinan Dokumen Anggaran Pembangunan Daerah";
  const longInstitution = "Pejabat Pengelola Informasi dan Dokumentasi Kabupaten Bojonegoro";
  await db.query(
    `insert into public.agent_service_sessions (
       conversation_id, active_skill_id, active_revision_id, active_connection_id,
       active_skill_name, active_institution_name, active_skill_revision,
       active_digest, activation_version
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, 1)
     on conflict (conversation_id) do update set
       active_skill_id = excluded.active_skill_id,
       active_revision_id = excluded.active_revision_id,
       active_connection_id = excluded.active_connection_id,
       active_skill_name = excluded.active_skill_name,
       active_institution_name = excluded.active_institution_name,
       active_skill_revision = excluded.active_skill_revision,
       active_digest = excluded.active_digest,
       activation_version = 1,
       end_reason = null,
       updated_at = now()`,
    [
      conversationId,
      skill.id,
      skillRevision.id,
      connection.id,
      longName,
      longInstitution,
      skill.revision,
      skill.digest,
    ],
  );
  return { longName, longInstitution };
}

async function sessionState(conversationId) {
  const rows = await db.query(
    `select active_skill_id, active_skill_name, active_institution_name,
            activation_version, end_reason
       from public.agent_service_sessions
      where conversation_id = $1`,
    [conversationId],
  );
  return rows.rows[0] ?? null;
}

async function conversationCounts(conversationId) {
  const result = await db.query(
    `select
       (select count(*)::int from public.agent_form_drafts
         where conversation_id = $1 and status = 'active') as active_form_drafts,
       (select count(*)::int from public.agent_form_drafts
         where conversation_id = $1 and status = 'closed') as closed_form_drafts,
       (select count(*)::int from public.agent_operations
         where conversation_id = $1 and state = 'submitted') as submitted_operations`,
    [conversationId],
  );
  return result.rows[0];
}

function apiTraces(conversationId) {
  const result = spawnSync("docker", ["logs", "--since", startedAt, "gemastik-platform-api-1"], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const traces = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine
      .split(String.fromCharCode(27))
      .map((part, index) => (index === 0 ? part : part.replace(/^\[[0-9;]*m/, "")))
      .join("");
    const marker = '{"event":"agent_turn_trace"';
    const index = line.indexOf(marker);
    if (index < 0) continue;
    try {
      const parsed = JSON.parse(line.slice(index));
      if (parsed.conversationId === conversationId) traces.push(parsed);
    } catch {
      void 0;
    }
  }
  return traces;
}

function toolStartedCount(conversationId, toolName) {
  return apiTraces(conversationId).reduce(
    (count, trace) =>
      count +
      (Array.isArray(trace.tools)
        ? trace.tools.filter((tool) => tool.name === toolName && tool.status === "started").length
        : 0),
    0,
  );
}

async function openAgent(page) {
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  if (await dialog.isVisible().catch(() => false)) return;
  const heroButton = page.getByRole("button", { name: "Buka percakapan Gov-Agent" }).first();
  if (await heroButton.isVisible().catch(() => false)) {
    await heroButton.click();
  } else {
    await page
      .getByRole("button", { name: /buka bantuan gov-agent/i })
      .first()
      .click();
  }
  await dialog.waitFor({ timeout: 30_000 });
}

async function waitForTurn(page, action, timeout = 240_000) {
  const responsePromise = page.waitForResponse(
    (response) => {
      if (response.request().method() !== "POST") return false;
      try {
        return /\/api\/gov-agent\/conversations\/[^/]+\/turns$/.test(
          new URL(response.url()).pathname,
        );
      } catch {
        return false;
      }
    },
    { timeout },
  );
  const reloadPromise = page.waitForResponse(
    (response) => {
      if (response.request().method() !== "GET") return false;
      try {
        return /\/api\/gov-agent\/conversations\/[0-9a-f-]{36}$/.test(
          new URL(response.url()).pathname,
        );
      } catch {
        return false;
      }
    },
    { timeout },
  );
  await action();
  const response = await responsePromise;
  const status = response.status();
  if (status === 200) {
    const reload = await reloadPromise;
    await reload.finished().catch(() => undefined);
  }
  await page.waitForTimeout(700);
  return status;
}

async function sendText(page, text) {
  const textbox = page.getByRole("textbox", { name: "Ketik pertanyaan Anda" });
  await textbox.waitFor({ timeout: 30_000 });
  await textbox.fill(text);
  return waitForTurn(page, () => page.getByRole("button", { name: "Kirim pesan" }).click());
}

function pendingOfferCard(page, serviceName) {
  return page
    .locator('[data-testid="review-card"][data-kind="service_offer"][data-state="pending"]')
    .filter({ hasText: serviceName })
    .last();
}

async function waitForOfferCard(page, serviceName, timeout = 30_000) {
  const card = pendingOfferCard(page, serviceName);
  await card.waitFor({ timeout });
  return card;
}

async function requestOffer(page, prompt, serviceName, followUp) {
  await sendText(page, prompt);
  const card = pendingOfferCard(page, serviceName);
  if (await card.isVisible().catch(() => false)) return card;
  await sendText(page, followUp);
  return waitForOfferCard(page, serviceName);
}

async function acceptOffer(page, serviceName) {
  const card = await waitForOfferCard(page, serviceName);
  const expectedLabels = [`Aktifkan ${serviceName}`, `Beralih ke ${serviceName}`];
  const activateButton = card.locator("button").filter({ hasText: serviceName }).first();
  const buttons = await card.locator("button").all();
  let matched = null;
  for (const button of buttons) {
    const text = (await button.textContent())?.trim() ?? "";
    if (expectedLabels.includes(text)) {
      matched = button;
      break;
    }
  }
  if (!matched) throw new Error(`Tombol aktifkan untuk ${serviceName} tidak ditemukan`);
  void activateButton;
  await matched.waitFor({ timeout: 10_000 });
  return waitForTurn(page, () => matched.click());
}

async function badgeText(page) {
  const badge = page.getByTestId("active-service");
  await badge.waitFor({ timeout: 30_000 });
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="active-service"]').length === 1,
    null,
    { timeout: 10_000 },
  );
  return normalize(await badge.innerText());
}

async function expectBadge(page, serviceName, institution) {
  const text = await badgeText(page);
  assert(
    text.includes(serviceName) && text.includes(institution),
    `badge mismatch: expected ${serviceName} / ${institution}, got ${text}`,
  );
  assert(
    (await page.getByTestId("active-service").count()) === 1,
    "active-service badge duplicated",
  );
  await expectNoEndButton(page);
  return text;
}

async function expectBadgeAbsent(page) {
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="active-service"]'),
    null,
    {
      timeout: 30_000,
    },
  );
  assert((await page.getByTestId("active-service").count()) === 0, "badge still visible");
  await expectNoEndButton(page);
}

async function expectNoEndButton(page) {
  const buttonCount = await page.getByRole("button", { name: "Akhiri layanan" }).count();
  const headerText = await page
    .locator(".gov-agent-dialog__header")
    .getByText("Akhiri layanan", { exact: true })
    .count();
  const legacyCount = await page.locator(".gov-agent-service-end").count();
  assert(
    buttonCount === 0 && headerText === 0 && legacyCount === 0,
    `end-service button still present: button=${buttonCount} header=${headerText} legacy=${legacyCount}`,
  );
}

async function ensureFormPanel(page) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await page.getByTestId("form-panel").waitFor({ timeout: 20_000 });
      return;
    } catch {
      const retry = page.getByRole("button", { name: /Coba lagi/i }).last();
      if (await retry.isVisible().catch(() => false)) {
        await retry.click();
        continue;
      }
      await page.reload({ waitUntil: "networkidle", timeout: 60_000 });
      await page.waitForTimeout(1_000);
      await openAgent(page);
    }
  }
  await page.getByTestId("form-panel").waitFor({ timeout: 30_000 });
}

async function openFormTab(page) {
  await ensureFormPanel(page);
  const tab = page.getByRole("tab", { name: /Formulir/ });
  if (await tab.isVisible().catch(() => false)) {
    await page.waitForFunction(
      () => {
        const element = [...document.querySelectorAll('[role="tab"]')].find((candidate) =>
          /Formulir/.test(candidate.textContent ?? ""),
        );
        return Boolean(element) && !element.disabled;
      },
      null,
      { timeout: 60_000 },
    );
    await tab.click();
  }
  await page.locator('iframe[title="Aplikasi formulir layanan"]').waitFor({
    state: "visible",
    timeout: 60_000,
  });
  await page.waitForTimeout(1_500);
}

async function activateOfferedService(page, serviceName, institution) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let card = await waitForOfferCard(page, serviceName, 8_000).catch(() => null);
    if (!card) {
      await requestOffer(
        page,
        `Tolong tawarkan lagi layanan ${serviceName}.`,
        serviceName,
        `Ya, tolong tawarkan layanan ${serviceName}.`,
      );
    }
    await acceptOffer(page, serviceName);
    await page.waitForTimeout(800);
    const badge = page.getByTestId("active-service");
    const visible = await badge.isVisible().catch(() => false);
    const text = visible ? normalize(await badge.innerText()) : "";
    if (visible && text.includes(serviceName) && text.includes(institution)) {
      return expectBadge(page, serviceName, institution);
    }
  }
  return expectBadge(page, serviceName, institution);
}

async function openChatTab(page) {
  const tab = page.getByRole("tab", { name: /^Chat$/ });
  if (await tab.isVisible().catch(() => false)) await tab.click();
  await page.waitForTimeout(300);
}

async function main() {
  mkdirSync(EVIDENCE, { recursive: true });
  const real = await createConversation();
  artifacts.conversationId = real.conversation.conversationId;

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 950 },
      locale: "id-ID",
    });
    await context.addCookies([{ ...real.cookie, domain: "localhost", path: "/" }]);
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.goto(APP_ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(1_000);
    await openAgent(page);
    await expectBadgeAbsent(page);
    record("Chat baru menampilkan ruang kosong tanpa badge", true);

    await requestOffer(
      page,
      "Saya ingin memulai layanan Permohonan Informasi di PPID.",
      "Permohonan Informasi",
      "Ya, saya ingin memulai layanan Permohonan Informasi di PPID.",
    );
    await expectBadgeAbsent(page);
    record("Tawaran pertama belum mengubah header sebelum diterima", true);

    const activatedBadge = await activateOfferedService(page, "Permohonan Informasi", "PPID");
    const sessionAfterActivation = await sessionState(real.conversation.conversationId);
    assert(
      sessionAfterActivation?.active_skill_name === "Permohonan Informasi" &&
        sessionAfterActivation?.active_institution_name === "PPID",
      `unexpected session after activation: ${JSON.stringify(sessionAfterActivation)}`,
    );
    record("Server mengonfirmasi aktivasi dan badge menampilkan satu layanan aktif", true, {
      badge: activatedBadge,
      activationVersion: sessionAfterActivation.activation_version,
    });

    await openFormTab(page);
    await page.screenshot({ path: `${EVIDENCE}/desktop-1280-active-form.png`, fullPage: true });
    record("Formulir Permohonan Informasi dapat dibuka", true);

    await page.reload({ waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(1_200);
    await openAgent(page);
    await expectBadge(page, "Permohonan Informasi", "PPID");
    await openFormTab(page);
    record("Reload mempertahankan badge dan formulir dari data percakapan", true);

    await openChatTab(page);
    await requestOffer(
      page,
      "Saya ingin beralih ke layanan Keberatan Informasi.",
      "Keberatan Informasi",
      "Ya, tolong tawarkan layanan Keberatan Informasi untuk menggantikan layanan aktif.",
    );
    await expectBadge(page, "Permohonan Informasi", "PPID");
    record("Tawaran pindah layanan yang masih menunggu mempertahankan badge lama", true);

    const offerCard = await waitForOfferCard(page, "Keberatan Informasi");
    const rejectedOfferId = await offerCard.getAttribute("data-offer-id");
    assert(rejectedOfferId, "offer card did not expose a stable offer id");
    await waitForTurn(page, () => offerCard.getByRole("button", { name: "Tolak" }).click());
    const historicalRejected = page.locator(
      `[data-testid="review-card"][data-offer-id="${rejectedOfferId}"][data-state="rejected"]`,
    );
    await historicalRejected.waitFor({ timeout: 30_000 });
    assert(
      (await historicalRejected.getByRole("button", { name: "Tolak" }).count()) === 0 &&
        (await historicalRejected.getByRole("button", { name: /Aktifkan|Beralih ke/ }).count()) ===
          0,
      "rejected historical offer card still exposes decision buttons",
    );
    assert(
      await historicalRejected
        .getByText("Anda menolak layanan ini", { exact: false })
        .isVisible()
        .catch(() => false),
      "rejected historical offer card does not show decision status",
    );
    assert(
      (await page.locator('[data-testid="review-card"][data-state="pending"]').count()) === 0,
      "rejected offer left an interactive card behind",
    );
    await expectBadge(page, "Permohonan Informasi", "PPID");
    record("Menolak tawaran pindah layanan mempertahankan layanan sebelumnya", true, {
      rejectedOfferId,
    });

    await requestOffer(
      page,
      "Tolong tawarkan lagi layanan Keberatan Informasi.",
      "Keberatan Informasi",
      "Ya, tolong tawarkan layanan Keberatan Informasi untuk menggantikan layanan aktif.",
    );
    const switchedBadge = await activateOfferedService(page, "Keberatan Informasi", "PPID");
    const sessionAfterSwitch = await sessionState(real.conversation.conversationId);
    assert(
      sessionAfterSwitch?.active_skill_name === "Keberatan Informasi",
      `session did not switch: ${JSON.stringify(sessionAfterSwitch)}`,
    );
    record("Menerima tawaran pengganti mengganti isi badge tanpa menggandakan", true, {
      badge: switchedBadge,
    });

    await openFormTab(page);
    record("Formulir layanan hasil peralihan aktif", true);

    await openChatTab(page);
    const endCallsBefore = toolStartedCount(real.conversation.conversationId, "end_service");
    await sendText(page, "Bagaimana cara mengakhiri layanan?");
    await expectBadge(page, "Keberatan Informasi", "PPID");
    const sessionAfterQuestion = await sessionState(real.conversation.conversationId);
    assert(
      sessionAfterQuestion?.active_skill_name === "Keberatan Informasi" &&
        toolStartedCount(real.conversation.conversationId, "end_service") === endCallsBefore,
      "question about ending changed active service or called end_service",
    );
    record("Pertanyaan cara mengakhiri layanan mempertahankan layanan aktif", true);

    await sendText(page, "Jangan akhiri dulu.");
    await expectBadge(page, "Keberatan Informasi", "PPID");
    const sessionAfterProhibition = await sessionState(real.conversation.conversationId);
    assert(
      sessionAfterProhibition?.active_skill_name === "Keberatan Informasi" &&
        toolStartedCount(real.conversation.conversationId, "end_service") === endCallsBefore,
      "prohibition to end changed active service or called end_service",
    );
    record("Larangan mengakhiri layanan mempertahankan layanan aktif", true);

    const beforeEndCounts = await conversationCounts(real.conversation.conversationId);
    await sendText(page, "Tolong akhiri layanan ini.");
    await expectBadgeAbsent(page);
    await page.waitForTimeout(800);
    const sessionAfterEnd = await sessionState(real.conversation.conversationId);
    const afterEndCounts = await conversationCounts(real.conversation.conversationId);
    const endCallsAfter = toolStartedCount(real.conversation.conversationId, "end_service");
    assert(
      sessionAfterEnd?.active_skill_id === null && sessionAfterEnd?.end_reason === "voluntary",
      `session not closed voluntarily: ${JSON.stringify(sessionAfterEnd)}`,
    );
    assert(
      endCallsAfter === endCallsBefore + 1,
      `end_service called ${endCallsAfter - endCallsBefore} times`,
    );
    assert(
      afterEndCounts.active_form_drafts === 0,
      `active form drafts remained: ${JSON.stringify(afterEndCounts)}`,
    );
    assert(
      afterEndCounts.submitted_operations === beforeEndCounts.submitted_operations,
      `submitted operations changed: before=${beforeEndCounts.submitted_operations} after=${afterEndCounts.submitted_operations}`,
    );
    const messagesAfterEnd = await page.getByTestId("gov-agent-message").allInnerTexts();
    const assistantAfterEnd = messagesAfterEnd.at(-1) ?? "";
    const confirmedEnd = /(sudah|telah).*(akhiri|diakhiri)|layanan.*diakhiri/i.test(
      assistantAfterEnd,
    );
    assert(confirmedEnd, `assistant did not confirm ending: ${normalize(assistantAfterEnd)}`);
    record("Permintaan jelas memanggil end_service satu kali dan mengonfirmasi penutupan", true, {
      endServiceStarted: endCallsAfter,
      submittedOperations: afterEndCounts.submitted_operations,
      activeFormDrafts: afterEndCounts.active_form_drafts,
      assistantConfirmed: confirmedEnd,
    });
    await page.screenshot({ path: `${EVIDENCE}/desktop-1280-after-end.png`, fullPage: true });

    await page.reload({ waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(1_200);
    await openAgent(page);
    await expectBadgeAbsent(page);
    assert(
      (await page.getByRole("tab", { name: /Formulir/ }).count()) === 0 &&
        (await page.locator('iframe[title="Aplikasi formulir layanan"]').count()) === 0,
      "form remained visible after reload with no active service",
    );
    const historyText = normalize(await page.locator(".conversation__messages").innerText());
    assert(
      historyText.includes("Tolong akhiri layanan ini.") &&
        historyText.includes("Jangan akhiri dulu."),
      "chat history was lost after reload",
    );
    record(
      "Reload setelah penutupan menghapus badge dan formulir serta mempertahankan riwayat",
      true,
    );

    const versionAfterEnd = sessionAfterEnd.activation_version;
    await sendText(page, "Tolong akhiri layanan ini.");
    await expectBadgeAbsent(page);
    await page.waitForTimeout(800);
    const sessionAfterRepeat = await sessionState(real.conversation.conversationId);
    assert(
      sessionAfterRepeat?.active_skill_id === null &&
        sessionAfterRepeat?.activation_version === versionAfterEnd &&
        toolStartedCount(real.conversation.conversationId, "end_service") === endCallsAfter,
      `repeated end request changed state: ${JSON.stringify(sessionAfterRepeat)}`,
    );
    record("Permintaan berulang saat tidak ada layanan aktif tidak mengubah status", true);

    await requestOffer(
      page,
      "Saya ingin memulai layanan Permohonan Informasi di PPID.",
      "Permohonan Informasi",
      "Ya, saya ingin memulai layanan Permohonan Informasi di PPID.",
    );
    const newBadge = await activateOfferedService(page, "Permohonan Informasi", "PPID");
    const sessionAfterNewService = await sessionState(real.conversation.conversationId);
    assert(
      sessionAfterNewService?.active_skill_name === "Permohonan Informasi",
      `new service not active: ${JSON.stringify(sessionAfterNewService)}`,
    );
    record("Layanan baru dapat dipilih lagi pada percakapan yang sama", true, {
      badge: newBadge,
    });
    record("Tidak ada page error sepanjang alur utama", pageErrors.length === 0, { pageErrors });
    await context.close();
  } finally {
    await browser.close();
  }

  const layoutData = await createConversation();
  const { longName, longInstitution } = await seedLongService(
    layoutData.conversation.conversationId,
  );
  artifacts.layoutConversationId = layoutData.conversation.conversationId;
  artifacts.longService = { name: longName, institution: longInstitution };

  for (const viewport of [
    { width: 1280, height: 950, label: "1280" },
    { width: 390, height: 844, label: "390" },
    { width: 320, height: 720, label: "320" },
  ]) {
    const layoutBrowser = await chromium.launch({ headless: true });
    try {
      const context = await layoutBrowser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        locale: "id-ID",
        isMobile: viewport.width <= 390,
        hasTouch: viewport.width <= 390,
      });
      await context.addCookies([{ ...layoutData.cookie, domain: "localhost", path: "/" }]);
      const page = await context.newPage();
      await page.goto(APP_ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
      await page.waitForTimeout(1_000);
      await openAgent(page);
      await expectBadge(page, longName, longInstitution);

      const metrics = await page.evaluate(() => {
        const rect = (element) => {
          if (!element) return null;
          const box = element.getBoundingClientRect();
          return {
            left: Math.round(box.left * 10) / 10,
            right: Math.round(box.right * 10) / 10,
            top: Math.round(box.top * 10) / 10,
            bottom: Math.round(box.bottom * 10) / 10,
            width: Math.round(box.width * 10) / 10,
            height: Math.round(box.height * 10) / 10,
          };
        };
        const overlaps = (left, right) =>
          Boolean(
            left &&
            right &&
            !(
              left.right <= right.left ||
              right.right <= left.left ||
              left.bottom <= right.top ||
              right.bottom <= left.top
            ),
          );
        const badge = document.querySelector('[data-testid="active-service"]');
        const brand = document.querySelector(".gov-agent-brand");
        const actions = document.querySelector(".gov-agent-dialog__header-actions");
        const header = document.querySelector(".gov-agent-dialog__header");
        const dialog = document.querySelector(".gov-agent-dialog");
        const textarea = document.querySelector('textarea[aria-label="Ketik pertanyaan Anda"]');
        const newChat = document.querySelector('button[aria-label="Buat chat baru"]');
        const close = document.querySelector('button[aria-label="Tutup Gov-Agent"]');
        const badgeRect = rect(badge);
        const brandRect = rect(brand);
        const actionsRect = rect(actions);
        const headerRect = rect(header);
        const dialogRect = rect(dialog);
        const textareaRect = rect(textarea);
        const newChatRect = rect(newChat);
        const closeRect = rect(close);
        const dot = badge?.querySelector(".gov-agent-brand__service-dot");
        const separator = badge?.querySelector(".gov-agent-brand__service-separator");
        const nameElement = badge?.querySelector(".gov-agent-brand__service-name");
        const institutionElement = badge?.querySelector(".gov-agent-brand__service-institution");
        const badgeText = (badge?.textContent ?? "").replace(/\s+/g, " ").trim();
        const nameText = nameElement?.textContent ?? "";
        const institutionText = institutionElement?.textContent ?? "";
        const badgeFocusable = Boolean(
          badge &&
          (badge.matches("button, a, input, textarea, select, [tabindex]") ||
            badge.querySelector("button, a, input, textarea, select, [tabindex]")),
        );
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          dialogRect,
          headerRect,
          badgeRect,
          brandRect,
          actionsRect,
          textareaRect,
          newChatRect,
          closeRect,
          badgeOverlapsBrand: overlaps(badgeRect, brandRect),
          badgeOverlapsActions: overlaps(badgeRect, actionsRect),
          buttonsInsideViewport: Boolean(
            newChatRect &&
            closeRect &&
            newChatRect.left >= 0 &&
            closeRect.right <= window.innerWidth &&
            newChatRect.top >= 0 &&
            closeRect.bottom <= window.innerHeight,
          ),
          textareaInsideViewport: Boolean(
            textareaRect &&
            textareaRect.left >= 0 &&
            textareaRect.right <= window.innerWidth &&
            textareaRect.top >= 0 &&
            textareaRect.bottom <= window.innerHeight,
          ),
          badgeBesideBrand:
            Boolean(badgeRect && brandRect) &&
            badgeRect.left >= brandRect.right - 1 &&
            Math.abs(
              (badgeRect.top + badgeRect.bottom) / 2 - (brandRect.top + brandRect.bottom) / 2,
            ) < 20,
          badgeBelowHeaderRow:
            Boolean(badgeRect && brandRect && actionsRect) &&
            badgeRect.top >= Math.max(brandRect.bottom, actionsRect.bottom),
          dotHidden: dot?.getAttribute("aria-hidden") === "true",
          separatorHidden: separator?.getAttribute("aria-hidden") === "true",
          hiddenDecorativeCount: badge?.querySelectorAll('[aria-hidden="true"]').length ?? 0,
          badgeFocusable,
          badgeText,
          nameText,
          institutionText,
          nameBeforeInstitution:
            nameElement && institutionElement
              ? nameElement.compareDocumentPosition(institutionElement) &
                Node.DOCUMENT_POSITION_FOLLOWING
              : false,
          badgeWhiteSpace: badge ? getComputedStyle(badge).whiteSpace : null,
          badgeOverflow: badge ? getComputedStyle(badge).overflow : null,
          badgeMaxWidth: badge ? getComputedStyle(badge).maxWidth : null,
        };
      });
      artifacts[`layout_${viewport.label}`] = metrics;

      assert(!metrics.horizontalOverflow, `${viewport.width}px horizontal overflow detected`);
      assert(
        metrics.buttonsInsideViewport,
        `${viewport.width}px header buttons leave viewport: ${JSON.stringify(metrics)}`,
      );
      assert(
        !metrics.badgeOverlapsBrand && !metrics.badgeOverlapsActions,
        `${viewport.width}px badge overlaps header content`,
      );
      assert(
        metrics.textareaInsideViewport,
        `${viewport.width}px composer textarea outside viewport`,
      );
      assert(
        metrics.dotHidden && metrics.separatorHidden && metrics.hiddenDecorativeCount === 2,
        `${viewport.width}px decorative dot/separator not hidden`,
      );
      assert(!metrics.badgeFocusable, `${viewport.width}px badge is focusable`);
      assert(
        metrics.nameBeforeInstitution &&
          normalize(metrics.badgeText).includes(normalize(longName)) &&
          normalize(metrics.badgeText).includes(normalize(longInstitution)),
        `${viewport.width}px badge text/order invalid`,
      );
      assert(metrics.badgeWhiteSpace !== "nowrap", `${viewport.width}px badge still forces nowrap`);
      assert(metrics.badgeOverflow !== "hidden", `${viewport.width}px badge still clips overflow`);
      if (viewport.width === 1280) {
        assert(metrics.badgeBesideBrand, "1280px badge is not beside the title");
      } else {
        assert(metrics.badgeBelowHeaderRow, `${viewport.width}px badge is not on its own row`);
      }

      const textbox = page.getByRole("textbox", { name: "Ketik pertanyaan Anda" });
      await textbox.fill("uji kolom pesan");
      assert((await textbox.inputValue()) === "uji kolom pesan", "composer textarea not usable");
      await textbox.fill("");

      await textbox.focus();
      const reached = new Set();
      for (let index = 0; index < 24; index += 1) {
        await page.keyboard.press("Tab");
        const label = await page.evaluate(() => {
          const active = document.activeElement;
          if (!active || active === document.body || active === document.documentElement) {
            return "";
          }
          return (
            active.getAttribute("aria-label") ??
            active.textContent?.replace(/\s+/g, " ").trim().slice(0, 80) ??
            ""
          );
        });
        if (label) reached.add(label);
        if (reached.has("Buat chat baru") && reached.has("Tutup Gov-Agent")) break;
      }
      assert(
        reached.has("Buat chat baru") && reached.has("Tutup Gov-Agent"),
        `${viewport.width}px header buttons not reachable by Tab: ${[...reached].join(", ")}`,
      );
      assert(!reached.has(longName), `${viewport.width}px badge received focus by Tab`);

      let ariaSnapshot = "";
      try {
        ariaSnapshot = await page.getByTestId("active-service").ariaSnapshot();
      } catch {
        ariaSnapshot = "";
      }
      const accessibleOrder =
        ariaSnapshot.includes(longName) &&
        ariaSnapshot.includes(longInstitution) &&
        ariaSnapshot.indexOf(longName) < ariaSnapshot.indexOf(longInstitution);
      if (ariaSnapshot) {
        assert(accessibleOrder, `${viewport.width}px ARIA order is not name then institution`);
      }

      const screenshotName =
        viewport.width === 1280
          ? "desktop-1280-long-badge.png"
          : `mobile-${viewport.width}-long-badge.png`;
      await page.screenshot({ path: `${EVIDENCE}/${screenshotName}`, fullPage: true });
      record(`Tata letak badge nama panjang pada ${viewport.width}px`, true, {
        badge: metrics.badgeText,
        badgeRect: metrics.badgeRect,
        actionsRect: metrics.actionsRect,
        horizontalOverflow: metrics.horizontalOverflow,
        badgeBesideBrand: metrics.badgeBesideBrand,
        badgeBelowHeaderRow: metrics.badgeBelowHeaderRow,
        tabReached: [...reached],
        ariaSnapshot,
      });
      await context.close();
    } finally {
      await layoutBrowser.close();
    }
  }

  artifacts.finishedAt = new Date().toISOString();
  artifacts.summary = `${checks.filter((check) => check.ok).length}/${checks.length}`;
  artifacts.passed = true;
  writeFileSync(
    `${EVIDENCE}/browser-acceptance.json`,
    sanitizeEvidence(`${JSON.stringify(sanitizeEvidence(artifacts), null, 2)}\n`),
  );
  writeFileSync(
    `${EVIDENCE}/browser-acceptance.txt`,
    sanitizeEvidence(
      [
        "Badge layanan terpilih dan pengakhiran melalui chat",
        `Started: ${startedAt}`,
        `Conversation: ${artifacts.conversationId}`,
        `Layout conversation: ${artifacts.layoutConversationId}`,
        "",
        ...checks.map(
          (check) =>
            `[${check.ok ? "PASS" : "FAIL"}] ${check.name}${
              check.detail ? ` :: ${JSON.stringify(check.detail)}` : ""
            }`,
        ),
        "",
        `SUMMARY ${artifacts.summary}`,
      ].join("\n"),
    ),
  );
  console.log(`SUMMARY ${artifacts.summary}`);
}

try {
  await main();
} catch (error) {
  artifacts.finishedAt = new Date().toISOString();
  artifacts.passed = false;
  artifacts.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  artifacts.checks = checks;
  try {
    writeFileSync(
      `${EVIDENCE}/browser-acceptance-failure.json`,
      sanitizeEvidence(`${JSON.stringify(artifacts, null, 2)}\n`),
    );
  } catch {
    void 0;
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  await db.end();
}
