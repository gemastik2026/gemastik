import { sanitizeEvidence } from "./lib/evidence.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";
import type { Browser, BrowserContext, Locator, Page } from "playwright";
import { API_BASE, APP_ORIGIN, PLATFORM_DB, ROOT_URL } from "./lib/acceptance-env.ts";
import { loadChromium } from "./lib/playwright-runtime.ts";

type JsonObject = Record<string, unknown>;

interface CheckEntry {
  name: string;
  ok: boolean;
  detail: unknown;
  at: string;
}

interface ScenarioArtifact {
  conversationId: string;
}

interface Artifacts {
  startedAt: string;
  checks: CheckEntry[];
  scenarios: Record<string, ScenarioArtifact>;
  finishedAt?: string;
  passed?: boolean;
  error?: string;
  pageErrors?: string[];
}

interface Cookie {
  name: string;
  value: string;
}

type ConversationView = {
  conversationId: string;
  version?: number;
  [key: string]: unknown;
};

interface ConversationSession {
  conversation: ConversationView;
  cookie: Cookie;
}

interface ViewPrompt {
  kind?: string | undefined;
  offerId?: string | undefined;
  [key: string]: unknown;
}

interface ViewMessage {
  id: string;
  kind?: string | undefined;
  state?: string | undefined;
  activationFailed?: boolean | undefined;
  content?: string | undefined;
  role?: string | undefined;
  [key: string]: unknown;
}

interface ViewBody {
  messages: ViewMessage[];
  prompt: ViewPrompt | null;
  state?: string;
  [key: string]: unknown;
}

interface ViewResult {
  status: number;
  body: ViewBody;
}

interface CardTimeAudit {
  timeElements: number;
  expiryElements: number;
  timeLabels: string[];
  wibMentions: number;
  clockMentions: number;
  timeAttributes: number;
  headerChildren: number;
  statusChildren: number;
  statusText: string;
  detailOpen: boolean;
}

type ConnectionRow = {
  id: string;
  name: string;
};

type SkillRow = {
  id: string;
  uri: string;
  name: string;
  revision: number;
  digest: string;
  connection_id: string;
};

type OfferRow = {
  id: string;
  expires_at?: Date | string;
  [key: string]: unknown;
};

type OfferDbRow = {
  id: string;
  state: string;
  activation_failed: boolean;
  decided_at: Date | null;
  expires_at: Date;
  created_at: Date;
  after_ordinal: number;
  connection_name: string | null;
  previous_service_name: string | null;
  turn_id: string | null;
};

type SessionRow = {
  active_skill_id: string;
  active_skill_name?: string;
  activation_version: number;
};

type CountRow = {
  count: number;
};

interface SeedOfferInput {
  conversationId: string;
  skill: SkillRow;
  serviceName?: string;
  institution?: string;
  summary?: string;
  activationVersion?: number;
  expiresAt?: string;
}

interface HistoricalOfferInput {
  conversationId: string;
  skill: SkillRow;
  serviceName?: string;
  institution?: string;
  summary?: string;
  state: string;
  activationVersion?: number;
  expiresAt?: string;
  decidedAt?: string | null;
  createdAt?: string;
  connectionName?: string;
  switchingFrom?: string | null;
  activationFailed?: boolean;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function parseConversationView(value: unknown): ConversationView {
  if (!isObject(value) || typeof value["conversationId"] !== "string") {
    throw new Error("conversation payload missing conversationId");
  }
  const conversationId = value["conversationId"];
  return { ...value, conversationId };
}

function parseViewMessage(value: JsonObject): ViewMessage {
  const id = typeof value["id"] === "string" ? value["id"] : "";
  const kind = typeof value["kind"] === "string" ? value["kind"] : undefined;
  const state = typeof value["state"] === "string" ? value["state"] : undefined;
  const activationFailed =
    typeof value["activationFailed"] === "boolean" ? value["activationFailed"] : undefined;
  const content = typeof value["content"] === "string" ? value["content"] : undefined;
  const role = typeof value["role"] === "string" ? value["role"] : undefined;
  return { ...value, id, kind, state, activationFailed, content, role };
}

function parseViewPrompt(value: JsonObject): ViewPrompt {
  const kind = typeof value["kind"] === "string" ? value["kind"] : undefined;
  const offerId = typeof value["offerId"] === "string" ? value["offerId"] : undefined;
  return { ...value, kind, offerId };
}

function parseViewBody(value: unknown): ViewBody {
  const record = isObject(value) ? value : {};
  const rawMessages: unknown[] = isUnknownArray(record["messages"]) ? record["messages"] : [];
  const messages = rawMessages.filter(isObject).map(parseViewMessage);
  const prompt = isObject(record["prompt"]) ? parseViewPrompt(record["prompt"]) : null;
  return { ...record, messages, prompt };
}

const chromium = await loadChromium();
const EVIDENCE = `${ROOT_URL}test-results/evidence/riwayat-tawaran-layanan`;

const startedAt = new Date().toISOString();
const checks: CheckEntry[] = [];
const artifacts: Artifacts = { startedAt, checks, scenarios: {} };

function check(name: string, condition: unknown, detail: unknown = null): void {
  const ok = Boolean(condition);
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` ${JSON.stringify(detail)}` : ""}`);
  if (!ok) throw new Error(`HISTORY_CHECK_FAILED: ${name}`);
}

function sanitize(value: string | undefined): string {
  return (value ?? "")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/gov-agent=[^;\s]+/g, "gov-agent=<redacted>")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/g, "$1<redacted>");
}

function sanitizeText(value: string): string {
  const sanitized = sanitizeEvidence(value);
  return typeof sanitized === "string" ? sanitized : String(sanitized);
}

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${String(PLATFORM_DB.port)}/${PLATFORM_DB.database}`,
});
await db.connect();

async function createConversation(): Promise<ConversationSession> {
  const response = await fetch(`${API_BASE}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: APP_ORIGIN },
  });
  if (!response.ok) throw new Error(`conversation create ${String(response.status)}`);
  const conversation = parseConversationView(await response.json());
  const setCookie = response.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0] ?? "")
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

async function getView(conversationId: string, cookie: Cookie | null): Promise<ViewResult> {
  const response = await fetch(`${API_BASE}/gov-agent/conversations/${conversationId}`, {
    headers: {
      Origin: APP_ORIGIN,
      ...(cookie ? { Cookie: `${cookie.name}=${cookie.value}` } : {}),
    },
  });
  return {
    status: response.status,
    body: parseViewBody(await response.json().catch(() => null)),
  };
}

async function loadPpidCatalog(): Promise<{
  connection: ConnectionRow;
  skills: Record<string, SkillRow>;
}> {
  const connection = (
    await db.query<ConnectionRow>(
      `select id, name from public.mcp_connections
        where endpoint ilike '%ppid-mcp-server%' limit 1`,
    )
  ).rows[0];
  if (!connection) throw new Error("PPID connection missing");
  const skills = (
    await db.query<SkillRow>(
      `select id, uri, name, revision, digest, connection_id
         from public.mcp_skills
        where connection_id = $1 and is_active
          and uri in ('skill://ppid/permohonan-informasi/SKILL.md',
                      'skill://ppid/keberatan-informasi/SKILL.md')
        order by uri`,
      [connection.id],
    )
  ).rows;
  const byUri = Object.fromEntries(skills.map((skill): [string, SkillRow] => [skill.uri, skill]));
  for (const uri of [
    "skill://ppid/permohonan-informasi/SKILL.md",
    "skill://ppid/keberatan-informasi/SKILL.md",
  ]) {
    if (!byUri[uri]) throw new Error(`PPID skill missing: ${uri}`);
  }
  return { connection, skills: byUri };
}

const catalog = await loadPpidCatalog();
const permohonan = catalog.skills["skill://ppid/permohonan-informasi/SKILL.md"];
const keberatan = catalog.skills["skill://ppid/keberatan-informasi/SKILL.md"];
if (!permohonan || !keberatan) throw new Error("PPID skills missing");

async function seedUserMessage(
  conversationId: string,
  content: string,
  ordinal = 0,
): Promise<void> {
  await db.query(
    `insert into public.agent_messages
       (id, conversation_id, ordinal, role, content, status, citations, attachment_ids, metadata)
     values ($1, $2, $3, 'user', $4, 'committed', '[]'::jsonb, '{}'::uuid[], '{"source":"citizen"}'::jsonb)`,
    [randomUUID(), conversationId, ordinal, content],
  );
}

async function ensureCandidate(conversationId: string, skill: SkillRow): Promise<void> {
  await db.query(
    `insert into public.agent_service_candidates (conversation_id, skill_id, connection_id)
     values ($1::uuid, $2::uuid, $3::uuid)
     on conflict do nothing`,
    [conversationId, skill.id, skill.connection_id],
  );
}

async function seedActiveSession(
  conversationId: string,
  skill: SkillRow,
  serviceName: string,
  activationVersion = 1,
): Promise<void> {
  await db.query(
    `insert into public.agent_service_sessions (
       conversation_id, active_skill_id, active_revision_id, active_connection_id,
       active_skill_name, active_institution_name, active_skill_revision,
       active_digest, activation_version
     ) values ($1, $2, $2, $3, $4, 'PPID', $5, $6, $7)
     on conflict (conversation_id) do update set
       active_skill_id = excluded.active_skill_id,
       active_revision_id = excluded.active_revision_id,
       active_connection_id = excluded.active_connection_id,
       active_skill_name = excluded.active_skill_name,
       active_institution_name = excluded.active_institution_name,
       active_skill_revision = excluded.active_skill_revision,
       active_digest = excluded.active_digest,
       activation_version = excluded.activation_version,
       end_reason = null,
       updated_at = now()`,
    [
      conversationId,
      skill.id,
      skill.connection_id,
      serviceName,
      skill.revision,
      skill.digest,
      activationVersion,
    ],
  );
}

async function seedOffer(input: SeedOfferInput): Promise<OfferRow> {
  await ensureCandidate(input.conversationId, input.skill);
  const rows = (
    await db.query<OfferRow>(
      `select * from public.create_agent_service_offer(
         $1::uuid, $2::uuid, $2::uuid, $3::uuid, $4::integer, $5::text,
         $6::text, $7::text, $8::text, $9::integer, 900
       )`,
      [
        input.conversationId,
        input.skill.id,
        input.skill.connection_id,
        input.skill.revision,
        input.skill.digest,
        input.serviceName ?? input.skill.name,
        input.institution ?? "PPID",
        input.summary ?? `Ringkasan ${input.skill.name}.`,
        input.activationVersion ?? 0,
      ],
    )
  ).rows;
  const offer = rows[0];
  if (!offer) throw new Error("offer seed failed");
  if (input.expiresAt) {
    await db.query(`update public.agent_service_offers set expires_at = $2 where id = $1`, [
      offer.id,
      input.expiresAt,
    ]);
    offer.expires_at = new Date(input.expiresAt);
  }
  return offer;
}

async function insertHistoricalOffer(input: HistoricalOfferInput): Promise<OfferRow> {
  const id = randomUUID();
  const createdAt = input.createdAt ?? new Date().toISOString();
  const expiresAt = input.expiresAt ?? new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const decidedAt = input.decidedAt ?? null;
  const rows = (
    await db.query<OfferRow>(
      `insert into public.agent_service_offers (
         id, conversation_id, skill_id, revision_id, connection_id, skill_revision,
         digest, service_name, institution_name, summary, state, activation_version,
         expires_at, decided_at, created_at, after_ordinal, connection_name,
         previous_service_name, activation_failed, position_estimated
       ) values (
         $1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10, $11,
         $12, $13, $14, 0, $15, $16, $17, false
       )
       returning *`,
      [
        id,
        input.conversationId,
        input.skill.id,
        input.skill.connection_id,
        input.skill.revision,
        input.skill.digest,
        input.serviceName ?? input.skill.name,
        input.institution ?? "PPID",
        input.summary ?? `Ringkasan ${input.serviceName ?? input.skill.name}.`,
        input.state,
        input.activationVersion ?? 0,
        expiresAt,
        decidedAt,
        createdAt,
        input.connectionName ?? catalog.connection.name,
        input.switchingFrom ?? null,
        input.activationFailed ?? false,
      ],
    )
  ).rows;
  const offer = rows[0];
  if (!offer) throw new Error("historical offer seed failed");
  return offer;
}

async function offerRow(offerId: string): Promise<OfferDbRow | null> {
  const rows = (
    await db.query<OfferDbRow>(
      `select id, state, activation_failed, decided_at, expires_at, created_at,
              after_ordinal, connection_name, previous_service_name, turn_id
         from public.agent_service_offers where id = $1`,
      [offerId],
    )
  ).rows;
  return rows[0] ?? null;
}

async function openAgentOnPage(page: Page): Promise<Locator> {
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  if (!(await dialog.isVisible().catch(() => false))) {
    const hero = page.getByRole("button", { name: "Buka percakapan Gov-Agent" }).first();
    if (await hero.isVisible().catch(() => false)) {
      await hero.click();
    } else {
      await page
        .getByRole("button", { name: /buka bantuan gov-agent/i })
        .first()
        .click();
    }
  }
  await dialog.waitFor({ timeout: 30_000 });
  return dialog;
}

async function openBrowserPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    artifacts.pageErrors = [...(artifacts.pageErrors ?? []), error.message];
  });
  await page.goto(APP_ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForTimeout(800);
  await openAgentOnPage(page);
  return page;
}

async function newContext(
  browser: Browser,
  cookie: Cookie,
  viewport: { width: number; height: number },
): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport,
    locale: "id-ID",
    isMobile: viewport.width <= 430,
    hasTouch: viewport.width <= 430,
  });
  await context.addCookies([{ ...cookie, domain: "localhost", path: "/" }]);
  return context;
}

async function waitForTurn(page: Page, action: () => unknown, timeout = 240_000): Promise<number> {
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
  if (response.status() === 200) {
    const reload = await reloadPromise;
    await reload.finished().catch(() => undefined);
  }
  await page.waitForTimeout(700);
  return response.status();
}

async function sendText(page: Page, text: string): Promise<number> {
  const textbox = page.getByRole("textbox", { name: "Ketik pertanyaan Anda" });
  await textbox.fill(text);
  return waitForTurn(page, () => page.getByRole("button", { name: "Kirim pesan" }).click());
}

function cardById(page: Page, offerId: string): Locator {
  return page.locator(`[data-testid="review-card"][data-offer-id="${offerId}"]`);
}

async function cardTimeAudit(card: Locator): Promise<CardTimeAudit> {
  const detail = card.getByRole("button", { name: /Lihat detail/i });
  const hasDetail = (await detail.count()) > 0;
  const wasOpen = hasDetail && (await detail.getAttribute("aria-expanded")) === "true";
  if (hasDetail && !wasOpen) await detail.click();
  const audit = await card.evaluate((element) => {
    const text = element.textContent;
    const labels = [...element.querySelectorAll("dt")].map((node) => node.textContent.trim());
    const status = element.querySelector('[role="status"]');
    return {
      timeElements: element.querySelectorAll("time").length,
      expiryElements: element.querySelectorAll(".review-card__expiry").length,
      timeLabels: labels.filter((label) => label === "Batas waktu" || label === "Waktu keputusan"),
      wibMentions: (text.match(/\bWIB\b/g) ?? []).length,
      clockMentions: (text.match(/\b\d{1,2}[.:]\d{2}\b/g) ?? []).length,
      timeAttributes: element.querySelectorAll(
        "[datetime], [title*='Batas masa berlaku'], [aria-label*='WIB']",
      ).length,
      headerChildren: element.querySelector(".review-card__header")?.childElementCount ?? 0,
      statusChildren: status?.childElementCount ?? 0,
      statusText: (status?.textContent ?? "").replace(/\s+/g, " ").trim(),
      detailOpen: (() => {
        const toggle = element.querySelector(".service-offer-card__detail-toggle");
        return toggle?.getAttribute("aria-expanded") === "true";
      })(),
    };
  });
  if (hasDetail && !wasOpen) await detail.click();
  return audit;
}

function timeFree(audit: CardTimeAudit): boolean {
  return (
    audit.timeElements === 0 &&
    audit.expiryElements === 0 &&
    audit.timeLabels.length === 0 &&
    audit.wibMentions === 0 &&
    audit.clockMentions === 0 &&
    audit.timeAttributes === 0 &&
    audit.headerChildren === 2 &&
    audit.statusChildren === 1 &&
    !audit.statusText.includes("·")
  );
}

async function cardOrderIndex(page: Page, offerId: string): Promise<number> {
  return page.evaluate((id) => {
    const nodes = [...document.querySelectorAll(".conversation__messages > div")];
    return nodes.findIndex((node) =>
      Boolean(node.querySelector(`[data-testid="review-card"][data-offer-id="${id}"]`)),
    );
  }, offerId);
}

async function userMessageIndex(page: Page, text: string): Promise<number> {
  return page.evaluate((needle) => {
    const nodes = [...document.querySelectorAll(".conversation__messages > div")];
    return nodes.findIndex((node) => {
      const message = node.querySelector('[data-testid="user-message"]');
      return Boolean(message?.textContent.includes(needle));
    });
  }, text);
}

const browser = await chromium.launch({ headless: true });

try {
  mkdirSync(EVIDENCE, { recursive: true });

  {
    const data = await createConversation();
    const conversationId = data.conversation.conversationId;
    artifacts.scenarios["approval"] = { conversationId };
    await seedUserMessage(conversationId, "Saya ingin mengajukan Permohonan Informasi.");
    const offer = await seedOffer({
      conversationId,
      skill: permohonan,
      activationVersion: 0,
    });

    const beforeView = await getView(conversationId, data.cookie);
    check(
      "API view places pending card after the original user message",
      beforeView.status === 200 &&
        beforeView.body.messages.map((message) => message.kind ?? "text").join(",") ===
          "text,service_offer" &&
        beforeView.body.messages[1]?.id === offer.id &&
        beforeView.body.prompt?.offerId === offer.id,
      {
        status: beforeView.status,
        messageKinds: beforeView.body.messages.map((message) => message.kind ?? "text"),
        promptOfferId: beforeView.body.prompt?.offerId === offer.id ? "<same>" : null,
      },
    );

    const context = await newContext(browser, data.cookie, { width: 1280, height: 950 });
    const page = await openBrowserPage(context);
    const card = cardById(page, offer.id);
    await card.waitFor({ timeout: 30_000 });
    check(
      "Desktop pending card shows activation and rejection actions",
      (await card.getAttribute("data-state")) === "pending" &&
        (await card.getByRole("button", { name: "Aktifkan Permohonan Informasi" }).count()) === 1 &&
        (await card.getByRole("button", { name: "Tolak" }).count()) === 1 &&
        (await card.getByRole("button", { name: /Tutup/i }).count()) === 0,
    );
    const pendingTimeAudit = await cardTimeAudit(card);
    check(
      "Pending card hides all time information in header, status, and opened detail",
      pendingTimeAudit.detailOpen && timeFree(pendingTimeAudit),
      pendingTimeAudit,
    );
    await page.screenshot({ path: `${EVIDENCE}/desktop-1280-before-decision.png`, fullPage: true });

    const cardIndexBefore = await cardOrderIndex(page, offer.id);
    const userIndexBefore = await userMessageIndex(page, "Saya ingin mengajukan");
    check(
      "Pending card follows the original user message",
      userIndexBefore >= 0 && cardIndexBefore === userIndexBefore + 1,
      { userIndexBefore, cardIndexBefore },
    );

    const decisionStatus = await waitForTurn(page, () =>
      card.getByRole("button", { name: "Aktifkan Permohonan Informasi" }).click(),
    );
    await page
      .locator(`[data-testid="review-card"][data-offer-id="${offer.id}"][data-state="accepted"]`)
      .waitFor({ timeout: 30_000 });
    await page
      .getByTestId("active-service")
      .filter({ hasText: "Permohonan Informasi" })
      .waitFor({ timeout: 30_000 });
    const acceptedRow = await offerRow(offer.id);
    check(
      "Approve stores exactly one accepted decision and activates the service",
      decisionStatus === 200 &&
        acceptedRow?.state === "accepted" &&
        acceptedRow.decided_at !== null &&
        (await card.getByRole("button", { name: /Aktifkan|Beralih ke|Tolak/ }).count()) === 0,
      { decisionStatus, state: acceptedRow?.state },
    );
    await page.screenshot({
      path: `${EVIDENCE}/desktop-1280-after-approval.png`,
      fullPage: true,
    });

    const followUp = "Terima kasih, saya sedang menyiapkan berkas.";
    await sendText(page, followUp);
    await card.waitFor({ timeout: 10_000 });
    const cardIndexAfterReply = await cardOrderIndex(page, offer.id);
    const followUpIndex = await userMessageIndex(page, followUp);
    check(
      "Next message and AI reply appear below the historical card",
      cardIndexAfterReply >= 0 &&
        followUpIndex > cardIndexAfterReply &&
        (await page.locator(`[data-testid="review-card"][data-offer-id="${offer.id}"]`).count()) ===
          1,
      { cardIndexAfterReply, followUpIndex },
    );
    const assistantCountAfterFollowUp = await page.getByTestId("gov-agent-message").count();
    check("AI reply is retained after the follow-up turn", assistantCountAfterFollowUp > 0, {
      assistantCountAfterFollowUp,
    });

    await page.reload({ waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(900);
    await openAgentOnPage(page);
    const reloadedCard = cardById(page, offer.id);
    await reloadedCard.waitFor({ timeout: 30_000 });
    const status = reloadedCard.getByRole("status");
    const acceptedTimeAudit = await cardTimeAudit(reloadedCard);
    const afterReloadView = await getView(conversationId, data.cookie);
    const cardsInApi = afterReloadView.body.messages.filter(
      (message) => message.kind === "service_offer" && message.id === offer.id,
    );
    check(
      "Refresh restores position, status without time info, and one card",
      (await reloadedCard.getAttribute("data-state")) === "accepted" &&
        (await status.innerText()).trim() === "Anda menyetujui layanan ini" &&
        acceptedTimeAudit.detailOpen &&
        timeFree(acceptedTimeAudit) &&
        (await reloadedCard.getByRole("button", { name: /Tolak|Aktifkan/ }).count()) === 0 &&
        cardsInApi.length === 1 &&
        afterReloadView.body.messages.findIndex((message) => message.id === offer.id) ===
          beforeView.body.messages.findIndex((message) => message.id === offer.id),
      {
        state: await reloadedCard.getAttribute("data-state"),
        timeAudit: acceptedTimeAudit,
        cardsInApi: cardsInApi.length,
      },
    );
    await page.screenshot({
      path: `${EVIDENCE}/desktop-1280-after-refresh.png`,
      fullPage: true,
    });
    await context.close();
  }

  {
    const data = await createConversation();
    const conversationId = data.conversation.conversationId;
    artifacts.scenarios["mobile"] = { conversationId };
    await seedUserMessage(conversationId, "Saya ingin mengajukan layanan dengan nama panjang.");
    const longName = "Permohonan Informasi Publik dan Salinan Dokumen Anggaran Pembangunan Daerah";
    const longInstitution = "Pejabat Pengelola Informasi dan Dokumentasi Kabupaten Bojonegoro";
    const offer = await seedOffer({
      conversationId,
      skill: permohonan,
      serviceName: longName,
      institution: longInstitution,
      summary:
        "Ringkasan layanan yang cukup panjang untuk memastikan teks dibungkus tanpa terpotong pada layar sempit.",
      activationVersion: 0,
    });
    const context = await newContext(browser, data.cookie, { width: 320, height: 720 });
    const page = await openBrowserPage(context);
    let turnPosts = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/turns")) turnPosts += 1;
    });
    const card = cardById(page, offer.id);
    await card.waitFor({ timeout: 30_000 });
    const metrics = await page.evaluate(() => {
      const dialog = document.querySelector(".gov-agent-dialog");
      const review = document.querySelector('[data-testid="review-card"]');
      const dialogRect = dialog?.getBoundingClientRect();
      const reviewRect = review?.getBoundingClientRect();
      const status = review?.querySelector('[role="status"]');
      const header = review?.querySelector(".review-card__header");
      return {
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        dialogOverflow: dialog ? dialog.scrollWidth > dialog.clientWidth + 1 : true,
        reviewInside:
          dialogRect !== undefined &&
          reviewRect !== undefined &&
          reviewRect.left >= dialogRect.left &&
          reviewRect.right <= dialogRect.right + 1,
        statusRole: Boolean(status),
        headerChildren: header?.childElementCount ?? 0,
        statusChildren: status?.childElementCount ?? 0,
        timeElements: review?.querySelectorAll("time").length ?? -1,
        expiryElements: review?.querySelectorAll(".review-card__expiry").length ?? -1,
      };
    });
    check(
      "320px layout keeps long-name card inside the viewport with no overflow or time slots",
      !metrics.horizontalOverflow &&
        !metrics.dialogOverflow &&
        metrics.reviewInside &&
        metrics.statusRole &&
        metrics.headerChildren === 2 &&
        metrics.statusChildren === 1 &&
        metrics.timeElements === 0 &&
        metrics.expiryElements === 0,
      metrics,
    );
    const mobilePendingTimeAudit = await cardTimeAudit(card);
    check(
      "320px pending card hides all time information with detail opened",
      mobilePendingTimeAudit.detailOpen && timeFree(mobilePendingTimeAudit),
      mobilePendingTimeAudit,
    );
    const detailButton = card.getByRole("button", { name: /Lihat detail/i });
    await detailButton.focus();
    await page.keyboard.press("Enter");
    check(
      "Keyboard opens and closes detail without calling a decision endpoint",
      (await detailButton.getAttribute("aria-expanded")) === "true" && turnPosts === 0,
      { expanded: await detailButton.getAttribute("aria-expanded"), turnPosts },
    );
    await page.keyboard.press("Enter");
    check(
      "Detail closes locally without a decision API call",
      (await detailButton.getAttribute("aria-expanded")) === "false" && turnPosts === 0,
    );
    await card.evaluate((element) => {
      element.scrollIntoView({ block: "start" });
    });
    await page.waitForTimeout(150);
    await page.screenshot({
      path: `${EVIDENCE}/mobile-320-before-decision.png`,
      fullPage: true,
    });
    await waitForTurn(page, () => card.getByRole("button", { name: "Tolak" }).click());
    await page
      .locator(`[data-testid="review-card"][data-offer-id="${offer.id}"][data-state="rejected"]`)
      .waitFor({ timeout: 30_000 });
    const rejectedRow = await offerRow(offer.id);
    const rejectedStatus = await card.getByRole("status").innerText();
    const rejectedTimeAudit = await cardTimeAudit(card);
    check(
      "Rejection shows neutral status without time, removes actions, and does not activate",
      rejectedRow?.state === "rejected" &&
        rejectedStatus.trim() === "Anda menolak layanan ini" &&
        rejectedTimeAudit.detailOpen &&
        timeFree(rejectedTimeAudit) &&
        (await card.getByRole("button", { name: /Tolak|Aktifkan/ }).count()) === 0 &&
        (await page.getByTestId("active-service").count()) === 0,
      {
        state: rejectedRow?.state,
        status: rejectedStatus.replace(/\s+/g, " ").trim(),
        timeAudit: rejectedTimeAudit,
      },
    );
    await page.screenshot({
      path: `${EVIDENCE}/mobile-320-after-reject.png`,
      fullPage: true,
    });
    await context.close();
  }

  {
    const data = await createConversation();
    const conversationId = data.conversation.conversationId;
    artifacts.scenarios["switch"] = { conversationId };
    await seedActiveSession(conversationId, permohonan, "Permohonan Informasi", 1);
    await seedUserMessage(conversationId, "Saya ingin beralih ke layanan keberatan.");
    const offer = await seedOffer({
      conversationId,
      skill: keberatan,
      activationVersion: 1,
    });
    const context = await newContext(browser, data.cookie, { width: 1280, height: 950 });
    const page = await openBrowserPage(context);
    const card = cardById(page, offer.id);
    await card.waitFor({ timeout: 30_000 });
    check(
      "Switching offer labels the replacement action and previous service",
      (await card.getByRole("button", { name: "Beralih ke Keberatan Informasi" }).count()) === 1 &&
        (await card.innerText()).includes("Permohonan Informasi"),
    );
    await waitForTurn(page, () => card.getByRole("button", { name: "Tolak" }).click());
    await page
      .locator(`[data-testid="review-card"][data-offer-id="${offer.id}"][data-state="rejected"]`)
      .waitFor({ timeout: 30_000 });
    const switchRejectedAudit = await cardTimeAudit(card);
    check(
      "Rejected switching card hides all time information with detail opened",
      switchRejectedAudit.detailOpen && timeFree(switchRejectedAudit),
      switchRejectedAudit,
    );
    const session = (
      await db.query<SessionRow>(
        `select active_skill_id, active_skill_name, activation_version
           from public.agent_service_sessions where conversation_id = $1`,
        [conversationId],
      )
    ).rows[0];
    await page.getByTestId("active-service").waitFor({ timeout: 30_000 });
    check(
      "Rejecting a switch offer keeps the previous service active and unchanged",
      session !== undefined &&
        session.active_skill_id === permohonan.id &&
        session.active_skill_name === "Permohonan Informasi" &&
        session.activation_version === 1 &&
        (await page.getByTestId("active-service").innerText()).includes("Permohonan Informasi"),
      { active: session?.active_skill_name, version: session?.activation_version },
    );
    await page.screenshot({
      path: `${EVIDENCE}/desktop-1280-reject-switch.png`,
      fullPage: true,
    });
    await context.close();
  }

  {
    const data = await createConversation();
    const conversationId = data.conversation.conversationId;
    artifacts.scenarios["pendingFollowUp"] = { conversationId };
    await seedUserMessage(conversationId, "Saya ingin mengajukan Permohonan Informasi.");
    const offer = await seedOffer({
      conversationId,
      skill: permohonan,
      activationVersion: 0,
    });
    const context = await newContext(browser, data.cookie, { width: 1280, height: 950 });
    const page = await openBrowserPage(context);
    const card = cardById(page, offer.id);
    await card.waitFor({ timeout: 30_000 });
    const followUp = "Terima kasih, saya sedang menyiapkan berkas.";
    await sendText(page, followUp);
    const cardBeforeReload = await cardOrderIndex(page, offer.id);
    const followBeforeReload = await userMessageIndex(page, followUp);
    check(
      "Follow-up sent while pending stays below the pending card",
      cardBeforeReload >= 0 && followBeforeReload > cardBeforeReload,
      { cardBeforeReload, followBeforeReload },
    );
    await page.reload({ waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(900);
    await openAgentOnPage(page);
    await card.waitFor({ timeout: 30_000 });
    const cardAfterReload = await cardOrderIndex(page, offer.id);
    const followAfterReload = await userMessageIndex(page, followUp);
    const cardCount = await page
      .locator(`[data-testid="review-card"][data-offer-id="${offer.id}"]`)
      .count();
    const pendingReloadAudit = await cardTimeAudit(card);
    check(
      "Reload keeps one pending card before the follow-up, restores actions, and hides time",
      cardCount === 1 &&
        cardAfterReload >= 0 &&
        followAfterReload > cardAfterReload &&
        (await card.getAttribute("data-state")) === "pending" &&
        (await card.getByRole("button", { name: "Aktifkan Permohonan Informasi" }).count()) === 1 &&
        pendingReloadAudit.detailOpen &&
        timeFree(pendingReloadAudit),
      { cardCount, cardAfterReload, followAfterReload, timeAudit: pendingReloadAudit },
    );
    await page.screenshot({
      path: `${EVIDENCE}/desktop-1280-pending-follow-up-refresh.png`,
      fullPage: true,
    });
    await context.close();
  }

  {
    const data = await createConversation();
    const conversationId = data.conversation.conversationId;
    artifacts.scenarios["finalStates"] = { conversationId };
    await seedUserMessage(conversationId, "Riwayat tawaran layanan.");
    const expiredPending = await seedOffer({
      conversationId,
      skill: permohonan,
      serviceName: "Layanan Kedaluwarsa",
      activationVersion: 0,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const baseTime = Date.now() - 5 * 60_000;
    const superseded = await insertHistoricalOffer({
      conversationId,
      skill: permohonan,
      serviceName: "Layanan Digantikan",
      state: "superseded",
      decidedAt: new Date(baseTime + 10_000).toISOString(),
      createdAt: new Date(baseTime + 1_000).toISOString(),
    });
    const unavailable = await insertHistoricalOffer({
      conversationId,
      skill: permohonan,
      serviceName: "Layanan Tidak Tersedia",
      state: "unavailable",
      decidedAt: new Date(baseTime + 20_000).toISOString(),
      createdAt: new Date(baseTime + 2_000).toISOString(),
    });
    const activationFailed = await insertHistoricalOffer({
      conversationId,
      skill: permohonan,
      serviceName: "Layanan Aktivasi Gagal",
      state: "unavailable",
      activationFailed: true,
      decidedAt: new Date(baseTime + 30_000).toISOString(),
      createdAt: new Date(baseTime + 3_000).toISOString(),
    });
    const acceptedHistory = await insertHistoricalOffer({
      conversationId,
      skill: permohonan,
      serviceName: "Layanan Historis Diterima",
      state: "accepted",
      decidedAt: new Date(baseTime + 40_000).toISOString(),
      createdAt: new Date(baseTime + 4_000).toISOString(),
    });
    const view = await getView(conversationId, data.cookie);
    check(
      "Loading the view reconciles an expired pending offer without a click",
      (await offerRow(expiredPending.id))?.state === "expired" &&
        view.body.messages.some(
          (message) =>
            message.kind === "service_offer" &&
            message.id === expiredPending.id &&
            message.state === "expired",
        ),
      { dbState: (await offerRow(expiredPending.id))?.state },
    );
    check(
      "API returns every offer exactly once with server states and safe failure flag",
      view.body.messages.filter((message) => message.kind === "service_offer").length === 5 &&
        new Set(
          view.body.messages
            .filter((message) => message.kind === "service_offer")
            .map((message) => message.id),
        ).size === 5 &&
        view.body.messages.find((message) => message.id === activationFailed.id)
          ?.activationFailed === true,
    );

    const context = await newContext(browser, data.cookie, { width: 1280, height: 950 });
    const page = await openBrowserPage(context);
    const checks: Array<[string, string, string]> = [
      [expiredPending.id, "expired", "Tawaran kedaluwarsa"],
      [superseded.id, "superseded", "Tawaran ini sudah tidak berlaku"],
      [unavailable.id, "unavailable", "Layanan tidak tersedia"],
      [activationFailed.id, "unavailable", "Aktivasi gagal"],
      [acceptedHistory.id, "accepted", "Anda menyetujui layanan ini"],
    ];
    for (const [id, state, text] of checks) {
      const card = cardById(page, id);
      await card.waitFor({ timeout: 30_000 });
      const statusText = (await card.getByRole("status").innerText()).trim();
      const audit = await cardTimeAudit(card);
      check(
        `Final card ${state} shows "${text}" read-only without time info, including opened detail`,
        (await card.getAttribute("data-state")) === state &&
          statusText === text &&
          audit.detailOpen &&
          timeFree(audit) &&
          (await card.getByRole("button", { name: /Tolak|Aktifkan|Beralih ke/ }).count()) === 0,
        { state: await card.getAttribute("data-state"), statusText, timeAudit: audit },
      );
    }
    check(
      "Activation failure has the danger tone and unavailable has the warning tone",
      (await cardById(page, activationFailed.id).getAttribute("data-tone")) === "danger" &&
        (await cardById(page, unavailable.id).getAttribute("data-tone")) === "warning",
    );
    check(
      "Historical accepted card does not create an active-service badge",
      (await page.getByTestId("active-service").count()) === 0 &&
        (await cardById(page, acceptedHistory.id)
          .getByRole("button", { name: /Lihat detail/ })
          .count()) === 1,
    );
    await page.screenshot({
      path: `${EVIDENCE}/desktop-1280-final-states.png`,
      fullPage: true,
    });
    await context.close();
  }

  {
    const data = await createConversation();
    const conversationId = data.conversation.conversationId;
    artifacts.scenarios["concurrency"] = { conversationId };
    await seedUserMessage(conversationId, "Saya ingin mengajukan Permohonan Informasi.");
    const offer = await seedOffer({
      conversationId,
      skill: permohonan,
      activationVersion: 0,
    });
    const contextA = await newContext(browser, data.cookie, { width: 1280, height: 950 });
    const contextB = await newContext(browser, data.cookie, { width: 1280, height: 950 });
    const pageA = await openBrowserPage(contextA);
    const pageB = await openBrowserPage(contextB);
    const cardA = cardById(pageA, offer.id);
    const cardB = cardById(pageB, offer.id);
    await cardA.waitFor({ timeout: 30_000 });
    await cardB.waitFor({ timeout: 30_000 });

    let postsA = 0;
    pageA.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/turns")) postsA += 1;
    });
    const buttonA = cardA.getByRole("button", { name: "Aktifkan Permohonan Informasi" });
    const buttonB = cardB.getByRole("button", { name: "Aktifkan Permohonan Informasi" });
    await Promise.all([
      buttonA.evaluate((element) => {
        if (!(element instanceof HTMLElement)) throw new Error("button is not an HTMLElement");
        element.click();
        element.click();
      }),
      buttonB.click(),
    ]);
    await pageA
      .locator(`[data-testid="review-card"][data-offer-id="${offer.id}"][data-state="accepted"]`)
      .waitFor({ timeout: 240_000 });
    await pageB.waitForTimeout(2_000);
    await pageB.reload({ waitUntil: "networkidle", timeout: 60_000 });
    await pageB.waitForTimeout(900);
    await openAgentOnPage(pageB);
    await pageB
      .locator(`[data-testid="review-card"][data-offer-id="${offer.id}"][data-state="accepted"]`)
      .waitFor({ timeout: 20_000 });
    const finalA = await cardById(pageA, offer.id).getAttribute("data-state");
    const finalB = await cardById(pageB, offer.id).getAttribute("data-state");
    const acceptedCount = (
      await db.query<CountRow>(
        `select count(*)::int as count from public.agent_service_offers
          where conversation_id = $1 and state = 'accepted'`,
        [conversationId],
      )
    ).rows[0]?.count;
    const session = (
      await db.query<SessionRow>(
        `select activation_version, active_skill_id from public.agent_service_sessions
          where conversation_id = $1`,
        [conversationId],
      )
    ).rows[0];
    check(
      "Double click and two-tab conflict produce one accepted decision and one activation",
      postsA === 1 &&
        finalA === "accepted" &&
        finalB === "accepted" &&
        acceptedCount === 1 &&
        session !== undefined &&
        session.activation_version === 1 &&
        session.active_skill_id === permohonan.id,
      { postsA, finalA, finalB, acceptedCount, activationVersion: session?.activation_version },
    );
    await pageA.screenshot({
      path: `${EVIDENCE}/desktop-1280-two-tabs-synced.png`,
      fullPage: true,
    });
    await contextA.close();
    await contextB.close();
  }

  {
    const data = await createConversation();
    const conversationId = data.conversation.conversationId;
    artifacts.scenarios["network"] = { conversationId };
    await seedUserMessage(conversationId, "Saya ingin mengajukan Permohonan Informasi.");
    const offer = await seedOffer({
      conversationId,
      skill: permohonan,
      activationVersion: 0,
    });
    const context = await newContext(browser, data.cookie, { width: 1280, height: 950 });
    const page = await openBrowserPage(context);
    const card = cardById(page, offer.id);
    await card.waitFor({ timeout: 30_000 });
    let aborted = false;
    await page.route("**/api/gov-agent/conversations/*/turns", async (route) => {
      if (!aborted && route.request().method() === "POST") {
        aborted = true;
        await route.abort("failed");
      } else {
        await route.continue();
      }
    });
    await card.getByRole("button", { name: "Aktifkan Permohonan Informasi" }).click();
    await page.waitForFunction(
      (id) => {
        const card = document.querySelector(
          `[data-testid="review-card"][data-offer-id="${id}"][data-state="pending"]`,
        );
        const button = card?.querySelector("button");
        return button instanceof HTMLButtonElement && !button.disabled;
      },
      offer.id,
      { timeout: 30_000 },
    );
    const pendingAfterLoss = await offerRow(offer.id);
    check(
      "Network loss before commit reloads the still-valid pending offer and allows retry",
      pendingAfterLoss?.state === "pending" &&
        (await card
          .getByRole("button", { name: "Aktifkan Permohonan Informasi" })
          .isEnabled()
          .catch(() => false)),
      { state: pendingAfterLoss?.state },
    );
    await page.unroute("**/api/gov-agent/conversations/*/turns");
    await waitForTurn(page, () =>
      card.getByRole("button", { name: "Aktifkan Permohonan Informasi" }).click(),
    );
    await page
      .locator(`[data-testid="review-card"][data-offer-id="${offer.id}"][data-state="accepted"]`)
      .waitFor({ timeout: 30_000 });
    check(
      "Retrying the offer decision after confirmed pending activates once",
      (await offerRow(offer.id))?.state === "accepted",
    );
    await context.close();
  }

  {
    const data = await createConversation();
    const conversationId = data.conversation.conversationId;
    artifacts.scenarios["autoExpiry"] = { conversationId };
    await seedUserMessage(conversationId, "Saya ingin mengajukan Permohonan Informasi.");
    const offer = await seedOffer({
      conversationId,
      skill: permohonan,
      activationVersion: 0,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const context = await newContext(browser, data.cookie, { width: 1280, height: 950 });
    const page = await context.newPage();
    page.on("pageerror", (error) => {
      artifacts.pageErrors = [...(artifacts.pageErrors ?? []), error.message];
    });
    await page.clock.install({ time: new Date() });
    await page.goto(APP_ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(800);
    await openAgentOnPage(page);
    const card = cardById(page, offer.id);
    await card.waitFor({ timeout: 30_000 });
    let decisionPosts = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        /\/api\/gov-agent\/conversations\/[^/]+\/turns$/.test(new URL(request.url()).pathname)
      ) {
        decisionPosts += 1;
      }
    });
    const beforeExpiryAudit = await cardTimeAudit(card);
    check(
      "Pending card is interactive and time-free before simulated expiry",
      (await card.getAttribute("data-state")) === "pending" &&
        (await card.getByRole("button", { name: "Aktifkan Permohonan Informasi" }).isEnabled()) &&
        (await card.getByRole("button", { name: "Tolak" }).isEnabled()) &&
        beforeExpiryAudit.detailOpen &&
        timeFree(beforeExpiryAudit),
      beforeExpiryAudit,
    );

    await db.query(`update public.agent_service_offers set expires_at = $2 where id = $1`, [
      offer.id,
      new Date(Date.now() - 1_000).toISOString(),
    ]);
    await page.clock.fastForward(70_000);
    await page
      .locator(`[data-testid="review-card"][data-offer-id="${offer.id}"][data-state="expired"]`)
      .waitFor({ timeout: 30_000 });
    const expiredStatus = (await card.getByRole("status").innerText()).trim();
    const expiredAudit = await cardTimeAudit(card);
    const expiredRow = await offerRow(offer.id);
    check(
      "Card becomes expired automatically with simulated time, locks decisions, and hides time",
      expiredStatus === "Tawaran kedaluwarsa" &&
        (await card.getByRole("button", { name: /Tolak|Aktifkan|Beralih ke/ }).count()) === 0 &&
        expiredAudit.detailOpen &&
        timeFree(expiredAudit) &&
        expiredRow?.state === "expired" &&
        decisionPosts === 0,
      {
        status: expiredStatus,
        state: expiredRow?.state,
        decisionPosts,
        timeAudit: expiredAudit,
      },
    );
    await page.screenshot({
      path: `${EVIDENCE}/desktop-1280-simulated-expiry.png`,
      fullPage: true,
    });
    await context.close();
  }

  {
    const owner = await createConversation();
    const other = await createConversation();
    await seedUserMessage(owner.conversation.conversationId, "Riwayat pemilik.");
    const offer = await seedOffer({
      conversationId: owner.conversation.conversationId,
      skill: permohonan,
      activationVersion: 0,
    });
    const denied = await getView(owner.conversation.conversationId, other.cookie);
    const anonymous = await getView(owner.conversation.conversationId, null);
    check(
      "Another session cannot read offer history from a conversation it does not own",
      denied.status === 404 && (anonymous.status === 401 || anonymous.status === 404),
      {
        deniedStatus: denied.status,
        anonymousStatus: anonymous.status,
        offerId: offer.id ? "<set>" : null,
      },
    );
  }

  artifacts.finishedAt = new Date().toISOString();
  artifacts.passed = true;
  artifacts.pageErrors = artifacts.pageErrors ?? [];
  writeFileSync(
    `${EVIDENCE}/browser-acceptance.json`,
    sanitizeText(`${JSON.stringify(JSON.parse(sanitize(JSON.stringify(artifacts))), null, 2)}\n`),
  );
  writeFileSync(
    `${EVIDENCE}/browser-acceptance.txt`,
    sanitizeText(
      [
        "Riwayat kartu tawaran layanan Gov-Agent",
        `Started: ${startedAt}`,
        `Finished: ${artifacts.finishedAt}`,
        "",
        ...checks.map(
          (entry) =>
            `[${entry.ok ? "PASS" : "FAIL"}] ${entry.name}${
              entry.detail ? ` :: ${sanitize(JSON.stringify(entry.detail))}` : ""
            }`,
        ),
        "",
        `SUMMARY ${String(checks.filter((entry) => entry.ok).length)}/${String(checks.length)}`,
      ].join("\n"),
    ),
  );
  console.log(
    `SUMMARY ${String(checks.filter((entry) => entry.ok).length)}/${String(checks.length)}`,
  );
} catch (error) {
  artifacts.finishedAt = new Date().toISOString();
  artifacts.passed = false;
  artifacts.error = sanitize(
    error instanceof Error ? (error.stack ?? error.message) : String(error),
  );
  writeFileSync(
    `${EVIDENCE}/browser-acceptance-failure.json`,
    sanitizeText(`${JSON.stringify(JSON.parse(sanitize(JSON.stringify(artifacts))), null, 2)}\n`),
  );
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => undefined);
  await db.end();
}
