import { mkdirSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import type { Page } from "playwright";
import { loadChromium } from "./lib/playwright-runtime.ts";
import { API_BASE, APP_ORIGIN, PLATFORM_DB } from "./lib/acceptance-env.ts";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}test-results/evidence/mcp-apps-instansi-sdk-2/matrix`;
const chromium = await loadChromium();

type CheckEntry = { name: string; ok: boolean; detail: unknown; at: string };
type SkillRow = { id: string; revision: number; digest: string; name: string };
type ConversationPayload = { conversationId: string };
type MatrixAppMetadata = {
  view: string;
  skillUri: string;
  serviceName?: string;
  operations?: { submit?: string };
};
type ReviewMetadata = {
  serviceName: string;
  action: string;
  consequence: string;
  documents?: unknown[];
  [key: string]: unknown;
};
type RawMatrixRow = {
  connection_id: string;
  connection_name: string;
  tool: string;
  metadata: unknown;
};
type MatrixRow = RawMatrixRow & { app: MatrixAppMetadata };
type SubmitRow = { name: string; capability_metadata: unknown };
type CountRow = { count: number };

const checks: CheckEntry[] = [];
function record(name: string, ok: boolean, detail: unknown = null): void {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  if (!ok) throw new Error(`MATRIX_CHECK_FAILED: ${name} ${JSON.stringify(detail)}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isConversationPayload(value: unknown): value is ConversationPayload {
  return isRecord(value) && typeof value["conversationId"] === "string";
}

function isMatrixApp(value: unknown): value is MatrixAppMetadata {
  if (!isRecord(value)) return false;
  const view = value["view"];
  const skillUri = value["skillUri"];
  const serviceName = value["serviceName"];
  const operations = value["operations"];
  if (typeof view !== "string" || typeof skillUri !== "string") return false;
  if (serviceName !== undefined && typeof serviceName !== "string") return false;
  if (operations === undefined) return true;
  if (!isRecord(operations)) return false;
  const submit = operations["submit"];
  return submit === undefined || typeof submit === "string";
}

function parseMatrixApp(metadata: unknown): MatrixAppMetadata {
  if (!isRecord(metadata)) throw new Error("metadata tool tidak valid");
  const app = metadata["gov.gemastik/mcpApp"];
  if (!isMatrixApp(app)) throw new Error("metadata mcpApp tidak valid");
  return app;
}

function isReviewMetadata(value: unknown): value is ReviewMetadata {
  if (!isRecord(value)) return false;
  if (
    typeof value["serviceName"] !== "string" ||
    typeof value["action"] !== "string" ||
    typeof value["consequence"] !== "string"
  ) {
    return false;
  }
  const documents = value["documents"];
  return documents === undefined || Array.isArray(documents);
}

function firstRow<T>(rows: T[], message: string): T {
  const row = rows[0];
  if (row === undefined) throw new Error(message);
  return row;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${String(PLATFORM_DB.port)}/${PLATFORM_DB.database}`,
});
await db.connect();

async function createConversation(): Promise<{
  conversation: ConversationPayload;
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
  return {
    conversation,
    cookie: {
      name: setCookie.slice(0, setCookie.indexOf("=")),
      value: setCookie.slice(setCookie.indexOf("=") + 1),
    },
  };
}

async function activateSkill(
  conversationId: string,
  connectionId: string,
  connectionName: string,
  skillUri: string,
): Promise<SkillRow> {
  const skill = firstRow(
    (
      await db.query<SkillRow>(
        `select id, revision, digest, name from public.mcp_skills
        where connection_id = $1 and uri = $2 and is_active
        order by revision desc limit 1`,
        [connectionId, skillUri],
      )
    ).rows,
    `skill ${skillUri} missing for ${connectionName}`,
  );
  await db.query(
    `insert into public.agent_service_sessions (
       conversation_id, active_skill_id, active_revision_id, active_connection_id,
       active_skill_name, active_institution_name, active_skill_revision,
       active_digest, activation_version
     ) values ($1, $2, $2, $3, $4, $5, $6, $7, 1)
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
      conversationId,
      skill.id,
      connectionId,
      skill.name,
      connectionName,
      skill.revision,
      skill.digest,
    ],
  );
  return skill;
}

async function openPanelTab(page: Page, label: string): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await page.waitForFunction(
        (text) => {
          const needle = text.toLowerCase();
          const element = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
            (candidate) => candidate.textContent.toLowerCase().includes(needle),
          );
          return element !== undefined && (!("disabled" in element) || !element.disabled);
        },
        label,
        { timeout: 30_000 },
      );
      await page.getByRole("tab", { name: label }).click({ timeout: 15_000 });
      return;
    } catch {
      await page.waitForTimeout(500);
    }
  }
  throw new Error(`Tab ${label} tidak dapat dibuka`);
}

async function seedDraft(
  conversationId: string,
  connectionId: string,
  connectionName: string,
  tool: string,
  skill: SkillRow,
  review: ReviewMetadata,
): Promise<void> {
  const operationId = randomUUID();
  const consentId = randomUUID();
  const idempotencyKey = randomUUID();
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
  const payload: Record<string, unknown> = {};
  const fingerprint = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  await db.query(
    `insert into public.agent_operations (
       id, conversation_id, operation, review_version, payload, attachments,
       state, validation, validation_fingerprint, review_checksum, idempotency_key,
       consent_id, connection_id, operation_class, review_metadata, expires_at,
       institution_name, service_name, skill_id, skill_revision_id, activation_version
     ) values (
       $1::uuid, $2::uuid, $3, 1, $4::jsonb, '[]'::jsonb,
       'awaiting_consent', $5::jsonb, $6, $6, $7::uuid,
       $8::uuid, $9::uuid, 'transaction', $10::jsonb, $11,
       $12, $13, $14::uuid, $14::uuid, 1
     )`,
    [
      operationId,
      conversationId,
      tool,
      JSON.stringify(payload),
      JSON.stringify({ valid: true, seeded: true }),
      fingerprint,
      idempotencyKey,
      consentId,
      connectionId,
      JSON.stringify(review),
      expiresAt,
      connectionName,
      review.serviceName,
      skill.id,
    ],
  );
  const prompt = {
    kind: "review_consent",
    consentId,
    operation: tool,
    reviewVersion: 1,
    fields: [{ fieldKey: "ringkasan", label: "Ringkasan", value: review.serviceName }],
    institution: connectionName,
    service: review.serviceName,
    action: review.action,
    consequence: review.consequence,
    operationId,
    expiresAt: expiresAt.toISOString(),
    documents: review.documents ?? [],
    attachments: [],
  };
  const gate = {
    schemaVersion: 1,
    checklist: {
      fieldsComplete: true,
      consentRecorded: false,
      reviewAcknowledged: false,
      confirmationAccepted: false,
    },
    pendingPrompt: prompt,
    consentId,
    confirmationId: null,
    reviewVersion: 1,
    operation: tool,
    operationId,
    pendingArguments: payload,
    validationFingerprint: fingerprint,
  };
  await db.query(
    `insert into public.agent_workflow_snapshots
       (conversation_id, schema_version, conversation_version, gate_state, run_state)
     values ($1::uuid, 1, 0, $2::jsonb, 'awaiting_consent')
     on conflict (conversation_id) do update set
       schema_version = 1,
       conversation_version = 0,
       gate_state = excluded.gate_state,
       run_state = excluded.run_state,
       updated_at = now()`,
    [conversationId, JSON.stringify(gate)],
  );
}

try {
  mkdirSync(EVIDENCE, { recursive: true });
  const toolRows = (
    await db.query<RawMatrixRow>(`
    select c.id as connection_id, c.name as connection_name, t.name as tool,
           t.capability_metadata as metadata
      from public.mcp_tools t
      join public.mcp_connections c on c.id = t.connection_id
     where t.is_active
       and c.name in ('PPID', 'Dukcapil', 'DPMPTSP')
       and c.published_revision is not null
       and t.discovery_revision = c.published_revision
       and t.capability_metadata->'gov.gemastik/mcpApp' is not null
       and t.capability_metadata->'gov.gemastik/mcpApp'->>'openerTool' = t.name
     order by c.name, t.name
  `)
  ).rows;
  const rows: MatrixRow[] = toolRows.map((row) => ({
    ...row,
    app: parseMatrixApp(row.metadata),
  }));
  record("Sebelas tool pembuka tersedia", rows.length === 11, { count: rows.length });
  const expectedOpeners = { PPID: 3, Dukcapil: 4, DPMPTSP: 4 };
  for (const [connectionName, expectedCount] of Object.entries(expectedOpeners)) {
    const actualCount = rows.filter(
      (row) => row.connection_name.trim().toLowerCase() === connectionName.toLowerCase(),
    ).length;
    record(
      `${connectionName} memiliki ${String(expectedCount)} tool pembuka`,
      actualCount === expectedCount,
      { connectionName, expectedCount, actualCount },
    );
  }
  const retiredOpeners = rows.filter((row) => ["ppid.open_public_information"].includes(row.tool));
  record("Tool pembuka arsip PPID lama tidak tersedia", retiredOpeners.length === 0, {
    retired: retiredOpeners.map((row) => row.tool),
  });

  const submitNames = rows
    .filter((row) => row.app.view === "form")
    .map((row) => row.app.operations?.submit)
    .filter((name): name is string => typeof name === "string");
  const submitRows = await db.query<SubmitRow>(
    `select t.name, t.capability_metadata
       from public.mcp_tools t
       join public.mcp_connections c on c.id = t.connection_id
      where t.name = any($1::text[]) and t.is_active
        and c.published_revision is not null
        and t.discovery_revision = c.published_revision
      order by t.discovery_revision desc`,
    [submitNames],
  );
  const submitByName = new Map<string, unknown>();
  for (const row of submitRows.rows) {
    if (!submitByName.has(row.name)) submitByName.set(row.name, row.capability_metadata);
  }

  const browser = await chromium.launch({ headless: true });
  try {
    for (const row of rows) {
      const app = row.app;
      const skillUri = app.skillUri;
      const view = app.view;
      const created = await createConversation();
      const operationsBefore = firstRow(
        (
          await db.query<CountRow>(
            `select count(*)::int as count from public.agent_operations where conversation_id = $1`,
            [created.conversation.conversationId],
          )
        ).rows,
        "operations count missing",
      ).count;
      const draftsBefore = firstRow(
        (
          await db.query<CountRow>(
            `select count(*)::int as count from public.agent_workflow_snapshots where conversation_id = $1`,
            [created.conversation.conversationId],
          )
        ).rows,
        "drafts count missing",
      ).count;
      const skill = await activateSkill(
        created.conversation.conversationId,
        row.connection_id,
        row.connection_name,
        skillUri,
      );
      let serviceName = app.serviceName ?? view;
      if (view === "form") {
        const submitTool = app.operations?.submit;
        const submitMetadata = submitTool === undefined ? undefined : submitByName.get(submitTool);
        const rawReview = isRecord(submitMetadata)
          ? submitMetadata["gov.gemastik/review"]
          : undefined;
        if (!submitTool || !isReviewMetadata(rawReview)) {
          throw new Error(`review metadata missing for ${row.tool}`);
        }
        const review = rawReview;
        serviceName = review.serviceName;
        await seedDraft(
          created.conversation.conversationId,
          row.connection_id,
          row.connection_name,
          submitTool,
          skill,
          review,
        );
      }

      for (const viewport of [
        { name: "desktop", width: 1280, height: 950 },
        { name: "narrow", width: 430, height: 900 },
      ]) {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          locale: "id-ID",
        });
        await context.addCookies([{ ...created.cookie, domain: "localhost", path: "/" }]);
        const page = await context.newPage();
        try {
          await page.goto(APP_ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
          await page.waitForTimeout(1_000);
          await page
            .getByRole("button", { name: /buka percakapan gov-agent/i })
            .first()
            .click();
          await page.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });
          await page.getByTestId("conversation-id").waitFor({ state: "attached", timeout: 30_000 });

          if (view === "form") {
            if (viewport.width <= 900) {
              await openPanelTab(page, "Formulir");
            }
            await page.getByTestId("form-panel").waitFor({ timeout: 30_000 });
            const title = await page.locator("#form-panel-title").innerText();
            record(
              `${row.connection_name}/${serviceName} ${viewport.name}: formulir tampil`,
              title.trim().length > 0,
              { title, tool: row.tool },
            );
          } else {
            record(
              `${row.connection_name}/status ${viewport.name}: tampilan status valid`,
              view === "status",
              { tool: row.tool, view },
            );
            if (viewport.width <= 900) {
              await openPanelTab(page, "Status");
            }
            const frame = page.frameLocator("iframe.mcp-app__frame");
            await frame.locator("#status-query").waitFor({ timeout: 30_000 });
            record(`${row.connection_name}/Status ${viewport.name}: aplikasi status tampil`, true, {
              tool: row.tool,
            });
          }
          await page.screenshot({
            path: `${EVIDENCE}/${slug(row.connection_name)}-${slug(row.tool)}-${viewport.name}.png`,
            fullPage: true,
          });
        } finally {
          await context.close();
        }
      }

      if (view !== "form") {
        const operationsAfter = firstRow(
          (
            await db.query<CountRow>(
              `select count(*)::int as count from public.agent_operations where conversation_id = $1`,
              [created.conversation.conversationId],
            )
          ).rows,
          "operations count missing",
        ).count;
        const draftsAfter = firstRow(
          (
            await db.query<CountRow>(
              `select count(*)::int as count from public.agent_workflow_snapshots where conversation_id = $1`,
              [created.conversation.conversationId],
            )
          ).rows,
          "drafts count missing",
        ).count;
        record(
          `${row.connection_name}/${app.view}: tidak membuat draf atau transaksi`,
          operationsAfter === operationsBefore && draftsAfter === draftsBefore,
          { operationsBefore, operationsAfter, draftsBefore, draftsAfter },
        );
      }
    }
  } finally {
    await browser.close();
  }

  writeFileSync(
    `${EVIDENCE}/matrix.json`,
    JSON.stringify({ startedAt: new Date().toISOString(), rows: rows.length, checks }, null, 2) +
      "\n",
  );
  console.log(
    `MATRIX ${String(checks.filter((check) => check.ok).length)}/${String(checks.length)} rows captured`,
  );
} finally {
  await db.end();
}
