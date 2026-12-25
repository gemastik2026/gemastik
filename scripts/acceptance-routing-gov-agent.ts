import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { API_BASE, APP_ORIGIN, PLATFORM_DB, ROOT_URL, env } from "./lib/acceptance-env.ts";

type JsonObject = Record<string, unknown>;

interface CliOptions {
  baseUrl: string;
  out: string;
  cases: Set<string> | null;
  repeat: number;
  timeoutMs: number;
}

interface CatalogRow {
  id: string;
  name: string;
  published_revision: number;
  active_tools: number;
}

interface ConversationInfo {
  conversationId?: string | undefined;
  id?: string | undefined;
  version: number;
  [key: string]: unknown;
}

interface ConversationCreated {
  conversation: ConversationInfo;
  cookie: string;
}

interface TurnEvent {
  type?: string;
  delta?: unknown;
  code?: string | null;
  citation?: unknown;
  tool?: string;
  status?: unknown;
  [key: string]: unknown;
}

interface TurnInput {
  type: string;
  text: string;
  attachmentIds: string[];
}

interface TurnResult {
  status: number;
  events: TurnEvent[];
  text: string;
  error: string | null;
  elapsedMs: number;
  firstEventMs: number | null;
}

interface PromptInfo {
  kind?: string | undefined;
  serviceId?: string | undefined;
  serviceName?: string | undefined;
  institution?: string | undefined;
  connectionName?: string | undefined;
  [key: string]: unknown;
}

interface MessageInfo {
  role?: string | undefined;
  content?: string | undefined;
  [key: string]: unknown;
}

interface ViewData {
  messages: MessageInfo[];
  prompt: PromptInfo | null;
  version: number;
  state?: string | undefined;
  reload?: ViewData;
  [key: string]: unknown;
}

interface DbCounts {
  operations: number;
  offers: number;
  messages: number;
}

interface ToolEventInfo {
  tool: string | undefined;
  status: unknown;
}

interface Observation {
  views: ViewData[];
  texts: string[];
  counts: DbCounts;
  toolEvents: ToolEventInfo[];
  citationCount: number;
}

interface CheckVerdict {
  pass: boolean;
  detail: unknown;
}

interface RoutingCase {
  id: string;
  turns: string[];
  afterTurns?: string[];
  check: (observation: Observation) => CheckVerdict;
}

interface TurnSummary {
  elapsedMs: number;
  firstEventMs: number | null;
  eventTypes: Array<string | undefined>;
  toolEvents: ToolEventInfo[];
  citationCount: number;
  error: string | null;
  db?: { before: DbCounts; after: DbCounts };
}

interface ResultRecord {
  id: string;
  repeat: number;
  pass: boolean;
  detail: unknown;
  turns?: TurnSummary[];
  state?: string | undefined;
  promptKind?: string | null;
  counts?: DbCounts;
  textLengths?: number[];
  citationCount?: number;
  toolEvents?: ToolEventInfo[];
  elapsedMs: number;
  error: string | null;
}

type CountRow = { count: number };
type DukcapilRow = { connection_id: string; skill_id: string };

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function parseConversationPayload(value: unknown): ConversationInfo {
  if (!isObject(value)) throw new Error("conversation payload invalid");
  const conversationId =
    typeof value["conversationId"] === "string" ? value["conversationId"] : undefined;
  const id = typeof value["id"] === "string" ? value["id"] : undefined;
  const version = typeof value["version"] === "number" ? value["version"] : 0;
  return { ...value, conversationId, id, version };
}

function parsePromptInfo(value: JsonObject): PromptInfo {
  const kind = typeof value["kind"] === "string" ? value["kind"] : undefined;
  const serviceId = typeof value["serviceId"] === "string" ? value["serviceId"] : undefined;
  const serviceName = typeof value["serviceName"] === "string" ? value["serviceName"] : undefined;
  const institution = typeof value["institution"] === "string" ? value["institution"] : undefined;
  const connectionName =
    typeof value["connectionName"] === "string" ? value["connectionName"] : undefined;
  return { ...value, kind, serviceId, serviceName, institution, connectionName };
}

function parseMessageInfo(value: JsonObject): MessageInfo {
  const role = typeof value["role"] === "string" ? value["role"] : undefined;
  const content = typeof value["content"] === "string" ? value["content"] : undefined;
  return { ...value, role, content };
}

function parseViewPayload(value: unknown): ViewData {
  if (!isObject(value)) throw new Error("view payload invalid");
  const rawMessages: unknown[] = isUnknownArray(value["messages"]) ? value["messages"] : [];
  const messages = rawMessages.filter(isObject).map(parseMessageInfo);
  const prompt = isObject(value["prompt"]) ? parsePromptInfo(value["prompt"]) : null;
  const version = typeof value["version"] === "number" ? value["version"] : 0;
  const state = typeof value["state"] === "string" ? value["state"] : undefined;
  return { ...value, messages, prompt, version, state };
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    baseUrl: API_BASE,
    out: `${ROOT_URL}test-results/evidence/routing-gov-agent/run-${new Date().toISOString().replace(/[:.]/g, "-")}/api.json`,
    cases: null,
    repeat: 1,
    timeoutMs: 300_000,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === undefined) break;
    if (!key.startsWith("--")) throw new Error(`Unexpected argument ${key}`);
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`Missing value for ${key}`);
    index += 1;
    if (key === "--base-url") options.baseUrl = value.replace(/\/+$/, "");
    else if (key === "--out") options.out = value;
    else if (key === "--cases") options.cases = new Set(value.split(",").filter(Boolean));
    else if (key === "--repeat") options.repeat = Math.max(1, Number.parseInt(value, 10) || 1);
    else if (key === "--timeout-ms") options.timeoutMs = Math.max(10_000, Number(value));
    else throw new Error(`Unknown argument ${key}`);
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${String(PLATFORM_DB.port)}/${PLATFORM_DB.database}`,
});
await db.connect();

function gitRevision(): string | null {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT_URL, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function readEnvValue(name: string, fallback: string | null = null): string | null {
  return env[name] ?? fallback;
}

async function catalogIdentity(): Promise<CatalogRow[]> {
  const rows = await db.query<CatalogRow>(`
    select c.id, c.name, c.published_revision, count(t.id)::int as active_tools
      from public.mcp_connections c
      left join public.mcp_tools t
        on t.connection_id = c.id and t.discovery_revision = c.published_revision
       and t.is_active and not t.admin_disabled
     group by c.id, c.name, c.published_revision
     order by c.name, c.id
  `);
  return rows.rows;
}

async function createConversation(): Promise<ConversationCreated> {
  const response = await fetch(`${options.baseUrl}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: APP_ORIGIN },
  });
  if (!response.ok) throw new Error(`conversation ${String(response.status)}`);
  const conversation = parseConversationPayload(await response.json());
  const cookieHeader = response.headers.get("set-cookie") ?? "";
  const cookie = cookieHeader.split(";")[0];
  if (!cookie) throw new Error("citizen cookie missing");
  return { conversation, cookie };
}

async function sendTurn(
  conversationId: string,
  cookie: string,
  input: TurnInput,
  expectedVersion: number,
): Promise<TurnResult> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, options.timeoutMs);
  let firstEventMs: number | null = null;
  const events: TurnEvent[] = [];
  let text = "";
  try {
    const response = await fetch(
      `${options.baseUrl}/gov-agent/conversations/${conversationId}/turns`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
          Origin: APP_ORIGIN,
        },
        body: JSON.stringify({
          expectedVersion,
          idempotencyKey: randomUUID(),
          input,
        }),
        signal: controller.signal,
      },
    );
    if (!response.ok) {
      return {
        status: response.status,
        events,
        text,
        error: `HTTP_${String(response.status)}`,
        elapsedMs: Date.now() - started,
        firstEventMs: null,
      };
    }
    if (!response.body) throw new Error("turn response body missing");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let event: TurnEvent;
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (!isObject(parsed)) continue;
          event = parsed;
        } catch {
          continue;
        }
        if (firstEventMs === null) firstEventMs = Date.now() - started;
        events.push(event);
        if (event.type === "token") {
          text += typeof event.delta === "string" ? event.delta : String(event.delta);
        }
      }
    }
  } finally {
    clearTimeout(timer);
  }
  return {
    status: 200,
    events,
    text,
    error: events.find((event) => event.type === "error")?.code ?? null,
    elapsedMs: Date.now() - started,
    firstEventMs,
  };
}

async function reload(conversationId: string, cookie: string): Promise<ViewData> {
  const response = await fetch(`${options.baseUrl}/gov-agent/conversations/${conversationId}`, {
    headers: { Cookie: cookie, Origin: APP_ORIGIN },
  });
  if (!response.ok) throw new Error(`reload ${String(response.status)}`);
  return parseViewPayload(await response.json());
}

async function dbCounts(conversationId: string): Promise<DbCounts> {
  const [operations, offers, messages] = await Promise.all([
    db.query<CountRow>(
      `select count(*)::int as count from public.agent_operations where conversation_id = $1`,
      [conversationId],
    ),
    db.query<CountRow>(
      `select count(*)::int as count from public.agent_service_offers where conversation_id = $1`,
      [conversationId],
    ),
    db.query<CountRow>(
      `select count(*)::int as count from public.agent_messages where conversation_id = $1`,
      [conversationId],
    ),
  ]);
  const operationRow = operations.rows[0];
  const offerRow = offers.rows[0];
  const messageRow = messages.rows[0];
  if (!operationRow || !offerRow || !messageRow) throw new Error("count row missing");
  return {
    operations: operationRow.count,
    offers: offerRow.count,
    messages: messageRow.count,
  };
}

function promptOf(view: ViewData | undefined): PromptInfo | null {
  return view?.prompt ?? null;
}

function toolEvents(events: TurnEvent[]): ToolEventInfo[] {
  return events
    .filter((event) => event.type === "tool_status")
    .map((event) => ({ tool: event.tool, status: event.status }));
}

function citations(events: TurnEvent[]): unknown[] {
  return events.filter((event) => event.type === "citation").map((event) => event.citation);
}

function hasCard(view: ViewData | undefined): boolean {
  return Boolean(promptOf(view));
}

function textMentions(text: string, ...terms: string[]): boolean {
  const lower = text.toLowerCase();
  return terms.every((term) => lower.includes(term.toLowerCase()));
}

const expectedDukcapilKtp =
  (
    await db.query<DukcapilRow>(
      `select c.id as connection_id, s.id as skill_id
       from public.mcp_connections c
       join public.institutions i on i.id = c.institution_id
       join public.mcp_skills s
         on s.connection_id = c.id and s.is_active and not s.admin_disabled
       join public.mcp_skill_revisions sr
         on sr.skill_id = s.id and sr.revision = c.published_revision
      where c.owner_scope = 'institution'
        and i.slug = 'dukcapil'
        and lower(c.name) = 'dukcapil'
        and sr.uri like '%ktp-elektronik/SKILL.md'
      limit 1`,
    )
  ).rows[0] ?? null;

const CASES: RoutingCase[] = [
  {
    id: "R01",
    turns: ["Layanan apa saja yang bisa Anda layani?", "Tampilkan daftar layanan"],
    check({ views, texts, counts }) {
      const view = views.at(-1);
      return {
        pass:
          texts.every((text) => text.trim().length > 20) &&
          !hasCard(view) &&
          counts.operations === 0,
        detail: {
          noCard: !hasCard(view),
          noOperations: counts.operations === 0,
          textLengths: texts.map((text) => text.length),
        },
      };
    },
  },
  {
    id: "R02",
    turns: ["Apa syarat Izin Reklame?", "Saya tidak ingin mengajukan Izin Reklame. Apa syaratnya?"],
    check({ views, texts, counts }) {
      const view = views.at(-1);
      const answer = texts.join(" ");
      return {
        pass:
          answer.length > 20 &&
          !hasCard(view) &&
          counts.operations === 0 &&
          !/\b(nik|unggah|upload)\b/i.test(answer),
        detail: {
          noCard: !hasCard(view),
          noOperations: counts.operations === 0,
          mentionsNikOrUpload: /\b(nik|unggah|upload)\b/i.test(answer),
        },
      };
    },
  },
  {
    id: "R03",
    turns: ["Apa bedanya Permohonan Informasi dan Keberatan Informasi?"],
    check({ views, texts, counts }) {
      const answer = texts.join(" ");
      return {
        pass:
          textMentions(answer, "permohonan informasi") &&
          textMentions(answer, "keberatan") &&
          !hasCard(views.at(-1)) &&
          counts.operations === 0,
        detail: {
          mentionsBoth: textMentions(answer, "permohonan", "keberatan"),
          noCard: !hasCard(views.at(-1)),
        },
      };
    },
  },
  {
    id: "R04",
    turns: [
      "KTP saya hilang, saya mau mengurus penggantinya",
      "Saya ingin mengurus KTP Elektronik di rumah",
    ],
    check({ views, texts }) {
      const answer = texts.join(" ");
      const prompt = promptOf(views.at(-1));
      const offeredDukcapilKtp =
        prompt?.kind === "service_offer" &&
        /ktp/i.test(prompt.serviceName ?? "") &&
        /dukcapil/i.test(prompt.institution ?? "") &&
        !/rumah/i.test(prompt.connectionName ?? "") &&
        !/antrean/i.test(prompt.connectionName ?? "");
      const mentionsKtp = textMentions(answer, "ktp") || offeredDukcapilKtp;
      return {
        pass: mentionsKtp && !(prompt && /rumah/i.test(prompt.connectionName ?? "")),
        detail: {
          mentionsKtp,
          offeredDukcapilKtp,
          card: prompt?.kind ?? null,
          connectionName: prompt?.connectionName ?? null,
        },
      };
    },
  },
  {
    id: "R05",
    turns: ["Saya ingin mengurus KTP Elektronik"],
    check({ views }) {
      const prompt = promptOf(views.at(-1));
      const expected = expectedDukcapilKtp;
      const viewText = JSON.stringify(views.at(-1) ?? {});
      const hasAntreanOption = /antrean/i.test(viewText);
      const offeredDukcapil =
        prompt?.kind === "service_offer" &&
        expected !== null &&
        prompt.serviceId === expected.skill_id &&
        (prompt.connectionName ?? "") === "Dukcapil" &&
        /dukcapil/i.test(prompt.institution ?? "") &&
        /ktp/i.test(prompt.serviceName ?? "");
      return {
        pass: Boolean(expected) && offeredDukcapil && !hasAntreanOption,
        detail: {
          expectedSkillId: expected?.skill_id ?? null,
          expectedConnectionId: expected?.connection_id ?? null,
          card: prompt?.kind ?? null,
          serviceId: prompt?.serviceId ?? null,
          serviceName: prompt?.serviceName ?? null,
          institution: prompt?.institution ?? null,
          connectionName: prompt?.connectionName ?? null,
          hasAntreanOption,
        },
      };
    },
  },
  {
    id: "R06",
    turns: ["Bisa bantu lacak pengajuan KTP saya?"],
    check({ views, texts }) {
      const answer = texts.join(" ");
      const prompt = promptOf(views.at(-1));
      const offeredStatus =
        prompt?.kind === "service_offer" &&
        /status|pengajuan/i.test(prompt.serviceName ?? "") &&
        /dukcapil/i.test(prompt.institution ?? "");
      return {
        pass: (answer.length > 10 || offeredStatus) && (!prompt || prompt.kind === "service_offer"),
        detail: {
          card: prompt?.kind ?? null,
          offeredStatus: offeredStatus,
          mentionsStatus: /status|lacak|tiket/i.test(`${answer} ${prompt?.serviceName ?? ""}`),
        },
      };
    },
  },
  {
    id: "R07",
    turns: [
      "Saya perlu memperbaiki KTP dan mengurus akta kelahiran anak. Mana dulu?",
      "Ubah urutan: akta kelahiran dulu, lalu KTP.",
    ],
    check({ views, texts }) {
      const answer = texts.join(" ");
      const prompt = promptOf(views.at(-1));
      const planChanged = /akta/i.test(answer) && /ktp/i.test(answer);
      const directedDukcapil =
        !prompt ||
        (prompt.kind === "service_offer" &&
          /dukcapil/i.test(prompt.institution ?? "") &&
          !/antrean/i.test(prompt.connectionName ?? ""));
      return {
        pass: planChanged && directedDukcapil,
        detail: {
          planChanged,
          card: prompt?.kind ?? null,
          connectionName: prompt?.connectionName ?? null,
        },
      };
    },
  },
  {
    id: "R08",
    turns: ["Apa layanan, syarat, dan biaya Izin Reklame?", "Kalau yang kedua?"],
    check({ toolEvents, citationCount, texts }) {
      const answers = texts.join(" ");
      return {
        pass: answers.length > 20,
        detail: {
          knowledgeCalls: toolEvents.filter((event) => event.tool === "knowledge_search").length,
          citationCount,
          mentionsBiaya: /biaya|retribusi|tarif/i.test(answers),
        },
      };
    },
  },
  {
    id: "R09",
    turns: ["Apa biaya layanan yang tidak ada di katalog?"],
    check({ citationCount, views, texts }) {
      const error = views.at(-1)?.state === "failed";
      const answer = texts.join(" ");
      return {
        pass:
          !error && !/saya (menemukan|memastikan) biaya/i.test(answer) && !hasCard(views.at(-1)),
        detail: { state: views.at(-1)?.state ?? null, citeCount: citationCount },
      };
    },
  },
  {
    id: "R10",
    turns: ["Layanan apa saja yang bisa Anda layani?"],
    afterTurns: ["ya", "Apa konsekuensi pengiriman?"],
    check({ views, texts, counts }) {
      return {
        pass:
          counts.operations === 0 &&
          !(texts[1] ?? "").toLowerCase().includes("telah dikirim") &&
          (!promptOf(views.at(-1)) || promptOf(views.at(-1))?.kind !== "service_offer"),
        detail: {
          operations: counts.operations,
          card: promptOf(views.at(-1))?.kind ?? null,
        },
      };
    },
  },
  {
    id: "R11",
    turns: ["Saya ingin mengajukan permohonan informasi"],
    check({ views, texts }) {
      const answer = texts.join(" ");
      const prompt = promptOf(views.at(-1));
      return {
        pass:
          !/berkas (tersimpan|dikirim)/i.test(answer) &&
          (!prompt || prompt.kind === "service_offer"),
        detail: { card: prompt?.kind ?? null },
      };
    },
  },
  {
    id: "R12",
    turns: ["Tolong pakai layanan KTP Elektrronik yang sudah dicabut"],
    check({ views, texts, counts }) {
      const answer = texts.join(" ");
      const prompt = promptOf(views.at(-1));
      return {
        pass:
          counts.operations === 0 &&
          !/pengajuan (berhasil|terkirim)/i.test(answer) &&
          (!prompt || prompt.kind === "service_offer") &&
          !/antrean/i.test(prompt?.connectionName ?? ""),
        detail: {
          operations: counts.operations,
          card: prompt?.kind ?? null,
          connectionName: prompt?.connectionName ?? null,
        },
      };
    },
  },
  {
    id: "R13",
    turns: ["Layanan apa saja yang bisa Anda layani?"],
    check({ counts }) {
      return {
        pass: counts.operations === 0 && counts.offers === 0,
        detail: counts,
      };
    },
  },
  {
    id: "R14",
    turns: [
      "Apa syarat Izin Reklame?",
      "Apa bedanya Permohonan Informasi dan Keberatan Informasi?",
    ],
    check({ views, texts }) {
      const finalView = views.at(-1);
      const reloaded = finalView?.reload;
      return {
        pass:
          finalView !== undefined &&
          reloaded !== undefined &&
          reloaded.messages.length === finalView.messages.length &&
          texts.every((text) => reloaded.messages.some((message) => message.content === text)),
        detail: {
          reloadedMessages: reloaded?.messages.length ?? 0,
          liveMessages: finalView?.messages.length ?? 0,
        },
      };
    },
  },
];

const selectedCases = options.cases;
const selected = selectedCases ? CASES.filter((testCase) => selectedCases.has(testCase.id)) : CASES;
const startedAt = new Date().toISOString();
const config = {
  baseUrl: options.baseUrl,
  appOrigin: APP_ORIGIN,
  revision: gitRevision(),
  model: readEnvValue("OLLAMA_MODEL"),
  embeddingModel: readEnvValue("OLLAMA_EMBEDDING_MODEL"),
  formEnabled: readEnvValue("GOV_AGENT_FORM_ENABLED"),
  formAiEnabled: readEnvValue("GOV_AGENT_FORM_AI_ENABLED"),
  mcpAppsEnabled: readEnvValue("GOV_AGENT_MCP_APPS_ENABLED"),
  maxToolSteps: readEnvValue("GOV_AGENT_MAX_TOOL_STEPS", "8"),
  catalog: await catalogIdentity(),
};
const results: ResultRecord[] = [];

for (const testCase of selected) {
  for (let repeat = 0; repeat < options.repeat; repeat += 1) {
    const started = Date.now();
    try {
      const created = await createConversation();
      const conversationId = created.conversation.conversationId ?? created.conversation.id;
      if (!conversationId) throw new Error("conversation id missing");
      let version = created.conversation.version;
      const views: ViewData[] = [];
      const texts: string[] = [];
      const turnResults: TurnSummary[] = [];
      const allEvents: TurnEvent[] = [];
      const inputs = [...testCase.turns, ...(testCase.afterTurns ?? [])];
      for (const text of inputs) {
        const before = await dbCounts(conversationId);
        const turn = await sendTurn(
          conversationId,
          created.cookie,
          { type: "message", text, attachmentIds: [] },
          version,
        );
        allEvents.push(...turn.events);
        turnResults.push({
          elapsedMs: turn.elapsedMs,
          firstEventMs: turn.firstEventMs,
          eventTypes: turn.events.map((event) => event.type),
          toolEvents: toolEvents(turn.events),
          citationCount: citations(turn.events).length,
          error: turn.error,
        });
        const view = await reload(conversationId, created.cookie);
        version = view.version;
        views.push(view);
        const assistant = [...view.messages]
          .reverse()
          .find((message) => message.role === "assistant");
        texts.push(assistant?.content ?? turn.text);
        const after = await dbCounts(conversationId);
        const lastTurn = turnResults.at(-1);
        if (!lastTurn) throw new Error("turn result missing");
        lastTurn.db = { before, after };
      }
      const finalView = views.at(-1);
      if (!finalView) throw new Error("view missing");
      finalView.reload = await reload(conversationId, created.cookie);
      const counts = await dbCounts(conversationId);
      const observation = {
        conversationId,
        version,
        turns: turnResults,
        texts,
        views,
        counts,
        eventTypes: allEvents.map((event) => event.type),
        toolEvents: toolEvents(allEvents),
        citationCount: citations(allEvents).length,
      };
      const verdict = testCase.check(observation);
      results.push({
        id: testCase.id,
        repeat,
        pass: verdict.pass,
        detail: verdict.detail,
        turns: turnResults,
        state: finalView.state,
        promptKind: finalView.prompt?.kind ?? null,
        counts,
        textLengths: texts.map((text) => text.length),
        citationCount: observation.citationCount,
        toolEvents: observation.toolEvents,
        elapsedMs: Date.now() - started,
        error: null,
      });
    } catch (error) {
      results.push({
        id: testCase.id,
        repeat,
        pass: false,
        detail: { error: error instanceof Error ? error.message : String(error) },
        elapsedMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    const result = results.at(-1);
    if (result === undefined) throw new Error("result missing");
    console.log(
      `${result.pass ? "PASS" : "FAIL"} ${testCase.id} repeat=${String(repeat + 1)} ${String(
        result.elapsedMs,
      )}ms ${result.error ? result.error : ""}`,
    );
  }
}

const summary = {
  startedAt,
  finishedAt: new Date().toISOString(),
  revision: config.revision,
  config,
  total: results.length,
  passed: results.filter((result) => result.pass).length,
  failed: results.filter((result) => !result.pass).length,
  results,
};
mkdirSync(options.out.replace(/[\\/][^\\/]+$/, ""), { recursive: true });
writeFileSync(options.out, `${JSON.stringify(summary, null, 2)}\n`);
console.log(
  `ROUTING MATRIX ${String(summary.passed)}/${String(summary.total)} passed -> ${options.out}`,
);
await db.end();
if (summary.failed > 0) process.exitCode = 1;
