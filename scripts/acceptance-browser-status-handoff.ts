import { sanitizeEvidence } from "./lib/evidence.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import pg from "pg";
import { loadChromium } from "./lib/playwright-runtime.ts";
import { API_BASE, APP_ORIGIN, PLATFORM_DB } from "./lib/acceptance-env.ts";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}test-results/evidence/mcp-apps-instansi-sdk-2`;
const chromium = await loadChromium();

type CheckEntry = { name: string; ok: boolean; detail: unknown; at: string };
type ConversationPayload = { conversationId: string };
type ConnectionRow = { id: string };
type SkillRow = { id: string; revision: number; digest: string; name: string };
type CountRow = { count: number };
type SessionRow = { active_skill_name: string };

const checks: CheckEntry[] = [];
function record(name: string, ok: boolean, detail: unknown = null): void {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) throw new Error(`STATUS_HANDOFF_CHECK_FAILED: ${name}`);
}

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

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${String(PLATFORM_DB.port)}/${PLATFORM_DB.database}`,
});
await db.connect();

async function createConversation(ticketNumber: string): Promise<{
  conversation: ConversationPayload;
  ticketNumber: string;
  cookie: { name: string; value: string };
}> {
  const response = await fetch(`${API_BASE}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: APP_ORIGIN },
  });
  if (!response.ok) throw new Error(`conversation ${String(response.status)}`);
  const responseBody: unknown = await response.json();
  if (!isConversationPayload(responseBody)) {
    throw new Error("conversation payload missing conversationId");
  }
  const conversation = responseBody;
  const setCookie = response.headers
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
    `insert into public.agent_operations (
       conversation_id, operation, state, payload, result, service_name,
       skill_id, skill_revision_id, activation_version
     ) values ($1, 'ppid.create_information_request', 'submitted', '{}'::jsonb, $2::jsonb,
       'Permohonan Informasi', $3, $3, 1)`,
    [conversation.conversationId, JSON.stringify({ status: "submitted", ticketNumber }), skill.id],
  );
  return {
    conversation,
    ticketNumber,
    cookie: {
      name: setCookie.slice(0, setCookie.indexOf("=")),
      value: setCookie.slice(setCookie.indexOf("=") + 1),
    },
  };
}

async function seedOffer(conversationId: string): Promise<SkillRow> {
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
        where connection_id = $1 and uri = 'skill://ppid/status-ppid/SKILL.md' and is_active
        order by revision desc limit 1`,
        [connection.id],
      )
    ).rows,
    "status skill missing",
  );
  await db.query(
    `insert into public.agent_service_candidates (conversation_id, skill_id, connection_id)
     values ($1::uuid, $2::uuid, $3::uuid)
     on conflict do nothing`,
    [conversationId, skill.id, connection.id],
  );
  await db.query(
    `select public.create_agent_service_offer(
       $1::uuid, $2::uuid, $2::uuid, $3::uuid, $4, $5,
       'Status PPID', 'PPID',
       'Lihat status permohonan dan keberatan yang sudah tercatat untuk tiket ini.',
       1, 900
     )`,
    [conversationId, skill.id, connection.id, skill.revision, skill.digest],
  );
  return skill;
}

const startedAt = new Date().toISOString();
try {
  mkdirSync(EVIDENCE, { recursive: true });
  const ticket = "039/PPID/XII/2026";
  const data = await createConversation(ticket);
  await seedOffer(data.conversation.conversationId);

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 950 },
      locale: "id-ID",
    });
    await context.addCookies([{ ...data.cookie, domain: "localhost", path: "/" }]);
    const page = await context.newPage();
    try {
      await page.goto(APP_ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
      await page.waitForTimeout(1_000);
      await page
        .getByRole("button", { name: /buka percakapan gov-agent/i })
        .first()
        .click();
      await page.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });

      const card = page
        .locator('[data-testid="review-card"][data-kind="service_offer"][data-state="pending"]')
        .filter({ hasText: "Status PPID" })
        .last();
      await card.waitFor({ timeout: 30_000 });
      record("Kartu tawaran Status PPID tampil dari pengajuan", true, { ticket });

      const lookupsBefore = firstRow(
        (
          await db.query<CountRow>(
            `select count(*)::int as count from public.agent_operations
              where conversation_id = $1 and operation = 'ppid.lookup_status'`,
            [data.conversation.conversationId],
          )
        ).rows,
        "lookup count missing",
      ).count;
      await card
        .getByRole("button", { name: /Aktifkan Status PPID|Beralih ke Status PPID/ })
        .click();
      await page.getByTestId("active-service").filter({ hasText: "Status PPID" }).waitFor({
        timeout: 30_000,
      });
      const session = firstRow(
        (
          await db.query<SessionRow>(
            `select active_skill_name from public.agent_service_sessions where conversation_id = $1`,
            [data.conversation.conversationId],
          )
        ).rows,
        "session missing",
      );
      const lookupsAfter = firstRow(
        (
          await db.query<CountRow>(
            `select count(*)::int as count from public.agent_operations
              where conversation_id = $1 and operation = 'ppid.lookup_status'`,
            [data.conversation.conversationId],
          )
        ).rows,
        "lookup count missing",
      ).count;
      record(
        "Menerima tawaran hanya mengaktifkan Status PPID tanpa lookup baru",
        session.active_skill_name === "Status PPID" && lookupsAfter === lookupsBefore,
        { session, lookupsBefore, lookupsAfter },
      );

      const frame = page.frameLocator("iframe.mcp-app__frame");
      await frame.locator("#status-query").waitFor({ timeout: 30_000 });
      await frame.locator("#status-query").fill(ticket);
      await page.keyboard.press("Enter");
      await frame.locator(".card").filter({ hasText: ticket }).first().waitFor({ timeout: 20_000 });
      record("Perpindahan ke status membaca tiket pengajuan yang sama", true, { ticket });
      await page.screenshot({
        path: `${EVIDENCE}/11-status-handoff.png`,
        fullPage: true,
      });
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }

  const evidence = {
    startedAt,
    finishedAt: new Date().toISOString(),
    ticket,
    conversationId: data.conversation.conversationId,
    checks,
    summary: {
      passed: checks.filter((check) => check.ok).length,
      failed: checks.filter((check) => !check.ok).length,
    },
  };
  writeFileSync(
    `${EVIDENCE}/11-status-handoff.json`,
    sanitizeEvidence(`${JSON.stringify(evidence, null, 2)}\n`),
  );
  console.log(
    `SUMMARY ${String(evidence.summary.passed)} passed, ${String(evidence.summary.failed)} failed`,
  );
} finally {
  await db.end();
}
