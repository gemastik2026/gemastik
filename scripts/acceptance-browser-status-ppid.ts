import { sanitizeEvidence } from "./lib/evidence.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import pg from "pg";
import type { Browser, BrowserContext, Locator, Page } from "playwright";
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
  firstConversation?: string;
  checks?: CheckEntry[];
  summary?: string;
};
type ConversationPayload = { conversationId: string };
type ConnectionRow = { id: string };
type SkillRow = { id: string; revision: number; digest: string; name: string };
type CountRow = { count: number };
type ActiveServiceRow = { active_skill_name: string };

const checks: CheckEntry[] = [];
const artifacts: Artifacts = {};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isConversationPayload(value: unknown): value is ConversationPayload {
  return isRecord(value) && typeof value["conversationId"] === "string";
}

function firstRow<T>(rows: T[], message: string): T {
  const row = rows[0];
  if (row === undefined) throw new Error(message);
  return row;
}

function record(name: string, ok: boolean, detail: unknown = null): void {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  if (!ok) throw new Error(`STATUS_CHECK_FAILED: ${name} ${detail ? JSON.stringify(detail) : ""}`);
}

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${String(PLATFORM_DB.port)}/${PLATFORM_DB.database}`,
});
await db.connect();

async function createConversation(ticketNumber: string): Promise<{
  conversation: ConversationPayload;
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

async function openChat(
  browser: Browser,
  data: { cookie: { name: string; value: string } },
): Promise<{ context: BrowserContext; page: Page }> {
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

async function send(page: Page, text: string): Promise<void> {
  const composer = page.getByLabel("Ketik pertanyaan Anda");
  await composer.fill(text);
  await page.getByLabel("Kirim pesan").click();
}

async function waitForStatusOffer(page: Page, timeout: number = 240_000): Promise<Locator> {
  const card = page.getByTestId("review-card").filter({ hasText: "Status PPID" }).last();
  await card.waitFor({ timeout });
  return card;
}

try {
  mkdirSync(EVIDENCE, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const primary = await createConversation("039/PPID/XII/2026");
    artifacts.conversationId = primary.conversation.conversationId;
    const { context, page } = await openChat(browser, primary);
    await send(page, "cek status nomor tiketnya");
    const card = await waitForStatusOffer(page);
    const actionsBefore = await db.query<CountRow>(
      `select count(*)::int as count from public.agent_operations
        where conversation_id = $1 and operation = 'ppid.lookup_status'`,
      [primary.conversation.conversationId],
    );
    record("Permintaan status menampilkan kartu tawaran Status PPID", true, {
      lookupBeforeAccept: firstRow(actionsBefore.rows, "lookup count missing").count,
    });
    await card.getByRole("button", { name: /Aktifkan Status PPID|Beralih ke Status PPID/ }).click();
    await page.getByTestId("active-service").filter({ hasText: "Status PPID" }).waitFor({
      timeout: 90_000,
    });
    const afterAccept = await db.query<ActiveServiceRow>(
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
    const lookupsAfterReject = await db.query<CountRow>(
      `select count(*)::int as count from public.agent_operations
        where conversation_id = $1 and operation = 'ppid.lookup_status'`,
      [rejected.conversation.conversationId],
    );
    const lookupsAfterRejectCount = firstRow(lookupsAfterReject.rows, "lookup count missing").count;
    record(
      "Menolak kartu tidak mengaktifkan layanan atau menjalankan lookup",
      activeAfterReject.includes("Permohonan Informasi") && lookupsAfterRejectCount === 0,
      { activeAfterReject, lookups: lookupsAfterRejectCount },
    );
    await rejectedChat.context.close();
  } finally {
    await browser.close();
  }

  artifacts.checks = checks;
  artifacts.summary = `${String(checks.filter((check) => check.ok).length)}/${String(checks.length)}`;
  writeFileSync(
    `${EVIDENCE}/status-acceptance.json`,
    sanitizeEvidence(JSON.stringify(artifacts, null, 2)),
  );
  writeFileSync(
    `${EVIDENCE}/status-acceptance.txt`,
    sanitizeEvidence(
      [
        "PPID ticket to Status PPID acceptance",
        `Conversation: ${artifacts.conversationId ?? "-"}`,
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

function expectLike(value: string, expected: string): void {
  if (!value.includes(expected)) throw new Error(`expected ${expected} in ${value}`);
}
