/**
 * R01-R14 API conversation runner for the Gov-Agent routing release.
 *
 * Each case uses a fresh citizen cookie unless the case explicitly performs
 * follow-up turns. The runner records stream events, final conversation state,
 * persisted messages and database side effects without printing message bodies
 * or identity data to the console.
 *
 * Usage:
 *   node scripts/acceptance-routing-gov-agent.mjs --out docs/evidence/.../api.json
 *   node scripts/acceptance-routing-gov-agent.mjs --cases R01,R02,R10 --repeat 2
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { API_BASE, APP_ORIGIN, PLATFORM_DB, ROOT_URL, env } from "./lib/acceptance-env.mjs";

function parseArgs(argv) {
  const options = {
    baseUrl: API_BASE,
    out: `${ROOT_URL}docs/evidence/routing-gov-agent/run-${new Date().toISOString().replace(/[:.]/g, "-")}/api.json`,
    cases: null,
    repeat: 1,
    timeoutMs: 300_000,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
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
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${PLATFORM_DB.port}/${PLATFORM_DB.database}`,
});
await db.connect();

function gitRevision() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT_URL, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function readEnvValue(name, fallback = null) {
  return env[name] ?? fallback;
}

async function catalogIdentity() {
  const rows = await db.query(`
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

async function createConversation() {
  const response = await fetch(`${options.baseUrl}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: APP_ORIGIN },
  });
  if (!response.ok) throw new Error(`conversation ${response.status}`);
  const conversation = await response.json();
  const cookieHeader = response.headers.get("set-cookie") ?? "";
  const cookie = cookieHeader.split(";")[0];
  if (!cookie) throw new Error("citizen cookie missing");
  return { conversation, cookie };
}

async function sendTurn(conversationId, cookie, input, expectedVersion) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  let firstEventMs = null;
  const events = [];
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
        let event;
        try {
          event = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (firstEventMs === null) firstEventMs = Date.now() - started;
        events.push(event);
        if (event.type === "token") text += event.delta;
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

async function reload(conversationId, cookie) {
  const response = await fetch(`${options.baseUrl}/gov-agent/conversations/${conversationId}`, {
    headers: { Cookie: cookie, Origin: APP_ORIGIN },
  });
  if (!response.ok) throw new Error(`reload ${response.status}`);
  return response.json();
}

async function dbCounts(conversationId) {
  const [operations, offers, messages] = await Promise.all([
    db.query(
      `select count(*)::int as count from public.agent_operations where conversation_id = $1`,
      [conversationId],
    ),
    db.query(
      `select count(*)::int as count from public.agent_service_offers where conversation_id = $1`,
      [conversationId],
    ),
    db.query(
      `select count(*)::int as count from public.agent_messages where conversation_id = $1`,
      [conversationId],
    ),
  ]);
  return {
    operations: operations.rows[0].count,
    offers: offers.rows[0].count,
    messages: messages.rows[0].count,
  };
}

function promptOf(view) {
  return view.prompt ?? null;
}

function toolEvents(events) {
  return events
    .filter((event) => event.type === "tool_status")
    .map((event) => ({ tool: event.tool, status: event.status }));
}

function citations(events) {
  return events.filter((event) => event.type === "citation").map((event) => event.citation);
}

function hasCard(view) {
  return Boolean(promptOf(view));
}

function textMentions(text, ...terms) {
  const lower = text.toLowerCase();
  return terms.every((term) => lower.includes(term.toLowerCase()));
}

const expectedDukcapilKtp =
  (
    await db.query(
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

const CASES = [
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
        /ktp/i.test(String(prompt.serviceName ?? "")) &&
        /dukcapil/i.test(String(prompt.institution ?? "")) &&
        !/rumah/i.test(String(prompt.connectionName ?? "")) &&
        !/antrean/i.test(String(prompt.connectionName ?? ""));
      const mentionsKtp = textMentions(answer, "ktp") || Boolean(offeredDukcapilKtp);
      return {
        pass: mentionsKtp && !(prompt && /rumah/i.test(String(prompt.connectionName ?? ""))),
        detail: {
          mentionsKtp,
          offeredDukcapilKtp: Boolean(offeredDukcapilKtp),
          card: prompt?.kind ?? null,
          connectionName: prompt?.connectionName ?? null,
        },
      };
    },
  },
  {
    id: "R05",
    turns: ["Saya ingin mengurus KTP Elektronik"],
    check({ views, texts }) {
      const prompt = promptOf(views.at(-1));
      const answer = texts.join(" ");
      const expected = expectedDukcapilKtp;
      const viewText = JSON.stringify(views.at(-1) ?? {});
      const hasAntreanOption = /antrean/i.test(viewText);
      const offeredDukcapil =
        prompt?.kind === "service_offer" &&
        Boolean(expected) &&
        prompt.serviceId === expected.skill_id &&
        String(prompt.connectionName ?? "") === "Dukcapil" &&
        /dukcapil/i.test(String(prompt.institution ?? "")) &&
        /ktp/i.test(String(prompt.serviceName ?? ""));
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
        /status|pengajuan/i.test(String(prompt.serviceName ?? "")) &&
        /dukcapil/i.test(String(prompt.institution ?? ""));
      return {
        pass:
          (answer.length > 10 || Boolean(offeredStatus)) &&
          (!prompt || prompt.kind === "service_offer"),
        detail: {
          card: prompt?.kind ?? null,
          offeredStatus: Boolean(offeredStatus),
          mentionsStatus: /status|lacak|tiket/i.test(
            `${answer} ${String(prompt?.serviceName ?? "")}`,
          ),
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
          /dukcapil/i.test(String(prompt.institution ?? "")) &&
          !/antrean/i.test(String(prompt.connectionName ?? "")));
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
          !String(texts[1] ?? "")
            .toLowerCase()
            .includes("telah dikirim") &&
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
          !/antrean/i.test(String(prompt?.connectionName ?? "")),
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
    check({ views, counts }) {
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
          Boolean(reloaded) &&
          reloaded.messages.length === finalView.messages.length &&
          texts.every((text) => reloaded.messages.some((message) => message.content === text)),
        detail: {
          reloadedMessages: reloaded?.messages.length ?? 0,
          liveMessages: finalView.messages.length,
        },
      };
    },
  },
];

const selected = options.cases ? CASES.filter((testCase) => options.cases.has(testCase.id)) : CASES;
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
const results = [];

for (const testCase of selected) {
  for (let repeat = 0; repeat < options.repeat; repeat += 1) {
    const started = Date.now();
    let observation = null;
    try {
      const created = await createConversation();
      const conversationId = created.conversation.conversationId ?? created.conversation.id;
      let version = created.conversation.version;
      const views = [];
      const texts = [];
      const turnResults = [];
      const allEvents = [];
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
        turnResults.at(-1).db = { before, after };
      }
      const finalView = views.at(-1);
      finalView.reload = await reload(conversationId, created.cookie);
      const counts = await dbCounts(conversationId);
      observation = {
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
        pass: Boolean(verdict.pass),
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
console.log(`ROUTING MATRIX ${summary.passed}/${summary.total} passed -> ${options.out}`);
await db.end();
if (summary.failed > 0) process.exitCode = 1;
