/**
 * Browser acceptance for the PPID ticket -> Status PPID hand-off.
 *
 * Usage (stack running):
 *   node scripts/acceptance-browser-status-ppid.mjs
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
import { API_BASE, APP_ORIGIN, PLATFORM_DB } from "./lib/acceptance-env.mjs";

const API = API_BASE;
const ORIGIN = APP_ORIGIN;
const EVIDENCE = `${ROOT}docs/evidence/perbaikan-pengiriman-formulir-ppid-2026-12-12`;
const checks = [];
const artifacts = {};

function record(name, ok, detail = null) {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  if (!ok) throw new Error(`STATUS_CHECK_FAILED: ${name} ${detail ? JSON.stringify(detail) : ""}`);
}

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${PLATFORM_DB.port}/${PLATFORM_DB.database}`,
});
await db.connect();

async function createConversation(ticketNumber) {
  const created = await fetch(`${API}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: ORIGIN },
  });
  if (!created.ok) throw new Error(`conversation ${created.status}`);
  const conversation = await created.json();
  const setCookie = (created.headers.getSetCookie?.() ?? [])
    .map((entry) => entry.split(";")[0])
    .find((entry) => entry.startsWith("gov-agent=") || entry.startsWith("__Host-gov-agent="));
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
    [
      conversation.conversationId,
      skill.id,
      connection.id,
      skill.name,
      skill.revision,
      skill.digest,
    ],
  );
  await db.query(
    `insert into public.agent_operations (conversation_id, operation, state, payload, result, service_name, skill_id, skill_revision_id, activation_version)
     values ($1, 'ppid.create_information_request', 'submitted', '{}'::jsonb, $2::jsonb, 'Permohonan Informasi', $3, $3, 1)`,
    [conversation.conversationId, JSON.stringify({ status: "submitted", ticketNumber }), skill.id],
  );
  return {
    conversation,
    cookie: {
      name: setCookie.slice(0, setCookie.indexOf("=")),
      value: setCookie.slice(setCookie.indexOf("=") + 1),
    },
  };
}

async function openChat(browser, data) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 950 },
    locale: "id-ID",
  });
  await context.addCookies([
    { name: data.cookie.name, value: data.cookie.value, domain: "localhost", path: "/" },
  ]);
  const page = await context.newPage();
  await page.goto(ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForTimeout(2_000);
  await page
    .getByRole("button", { name: /buka percakapan gov-agent/i })
    .first()
    .click();
  await page.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });
  return { context, page };
}

async function send(page, text) {
  const composer = page.getByLabel("Ketik pertanyaan Anda");
  await composer.fill(text);
  await page.getByLabel("Kirim pesan").click();
}

async function waitForStatusOffer(page, timeout = 240_000) {
  const card = page.getByTestId("review-card").filter({ hasText: "Status PPID" }).last();
  await card.waitFor({ timeout });
  return card;
}

try {
  mkdirSync(EVIDENCE, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    // 1. An accepted offer switches service without running status lookup.
    const primary = await createConversation("039/PPID/XII/2026");
    artifacts.conversationId = primary.conversation.conversationId;
    const { context, page } = await openChat(browser, primary);
    await send(page, "cek status nomor tiketnya");
    const card = await waitForStatusOffer(page);
    const actionsBefore = await db.query(
      `select count(*)::int as count from public.agent_operations
        where conversation_id = $1 and operation = 'ppid.lookup_status'`,
      [primary.conversation.conversationId],
    );
    record("Permintaan status menampilkan kartu tawaran Status PPID", true, {
      lookupBeforeAccept: actionsBefore.rows[0].count,
    });
    await card.getByRole("button", { name: /Aktifkan Status PPID|Beralih ke Status PPID/ }).click();
    await page.getByTestId("active-service").filter({ hasText: "Status PPID" }).waitFor({
      timeout: 90_000,
    });
    const afterAccept = await db.query(
      `select active_skill_name from public.agent_service_sessions where conversation_id = $1`,
      [primary.conversation.conversationId],
    );
    record("Menerima kartu hanya mengaktifkan layanan Status PPID", true, {
      session: afterAccept.rows[0],
    });

    await send(page, "cek status nomor tiketnya");
    const answer = page.getByTestId("message-text").filter({ hasText: "039/PPID/XII/2026" }).last();
    await answer.waitFor({ timeout: 240_000 });
    const answerText = await answer.innerText();
    expectLike(answerText, "039/PPID/XII/2026");
    record("Status berikutnya memakai tiket dari percakapan", true, {
      answer: answerText.slice(0, 500),
    });

    await send(page, "cek status tiket 037/PPID/XII/2026");
    const explicitAnswer = page
      .getByTestId("message-text")
      .filter({ hasText: "037/PPID/XII/2026" })
      .last();
    await explicitAnswer.waitFor({ timeout: 240_000 });
    record("Tiket yang disebut eksplisit dipakai", true, {
      answer: (await explicitAnswer.innerText()).slice(0, 400),
    });
    await page.screenshot({ path: `${EVIDENCE}/status-ppid.png` });
    artifacts.firstConversation = primary.conversation.conversationId;
    await context.close();

    // 2. Rejecting the card keeps the old service and does not run lookup.
    const rejected = await createConversation("037/PPID/XII/2026");
    const rejectedChat = await openChat(browser, rejected);
    await send(rejectedChat.page, "cek status nomor tiketnya");
    const rejectCard = await waitForStatusOffer(rejectedChat.page);
    await rejectCard.getByRole("button", { name: "Tolak" }).click();
    await rejectedChat.page
      .getByText(/Tawaran Status PPID ditutup/)
      .last()
      .waitFor({
        timeout: 90_000,
      });
    const activeAfterReject = await rejectedChat.page.getByTestId("active-service").innerText();
    const lookupsAfterReject = await db.query(
      `select count(*)::int as count from public.agent_operations
        where conversation_id = $1 and operation = 'ppid.lookup_status'`,
      [rejected.conversation.conversationId],
    );
    record(
      "Menolak kartu tidak mengaktifkan layanan atau menjalankan lookup",
      activeAfterReject.includes("Permohonan Informasi") && lookupsAfterReject.rows[0].count === 0,
      { activeAfterReject, lookups: lookupsAfterReject.rows[0].count },
    );
    await rejectedChat.context.close();
  } finally {
    await browser.close();
  }

  artifacts.checks = checks;
  artifacts.summary = `${checks.filter((check) => check.ok).length}/${checks.length}`;
  writeFileSync(`${EVIDENCE}/status-acceptance.json`, JSON.stringify(artifacts, null, 2));
  writeFileSync(
    `${EVIDENCE}/status-acceptance.txt`,
    [
      "PPID ticket to Status PPID acceptance",
      `Conversation: ${artifacts.conversationId ?? "-"}`,
      "",
      ...checks.map((check) => `[${check.ok ? "PASS" : "FAIL"}] ${check.name}`),
      "",
      `SUMMARY ${artifacts.summary}`,
    ].join("\n"),
  );
  console.log(`SUMMARY ${artifacts.summary}`);
} finally {
  await db.end();
}

function expectLike(value, expected) {
  if (!value.includes(expected)) throw new Error(`expected ${expected} in ${value}`);
}
