#!/usr/bin/env node
/**
 * Active benchmark runner for the single adaptive B + D path.
 *
 * Phases:
 *   empty       run the 12 cases before any document is loaded
 *   load        seed pilot-v1 and publish it through the Platform API
 *   five-source add the fifth public space and run the five-source scenario
 *   run         execute 12 cases against one endpoint (no mode selection)
 *   loadtest    run the load series against one endpoint
 *
 * Evaluation is separate and offline: `node scripts/knowledge-evaluate.mjs`.
 * Historical mode comparisons must be reproduced from the archived results or
 * from commit aa0ac8b; this runner no longer selects, rotates, or scores modes.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import pg from "pg";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index];
  if (!key.startsWith("--")) throw new Error(`Unexpected argument ${key}`);
  const value = process.argv[index + 1];
  if (value === undefined) throw new Error(`Missing value for ${key}`);
  args.set(key.slice(2), value);
}

const PHASE = args.get("phase") ?? "run";
const BASE_URL = args.get("base-url");
if (!BASE_URL) throw new Error("--base-url is required");
const ORIGIN = process.env.BENCH_ORIGIN ?? BASE_URL;
const PILOT_PATH = resolve(args.get("pilot") ?? "docs/quality/benchmark-knowledge-pilot.json");
const SERIES_ID =
  args.get("series-id") ??
  `pilot-${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
const SESSION_DIR = resolve(args.get("session-dir") ?? `docs/evidence/knowledge/runs/${SERIES_ID}`);
const FIXTURES_PATH = resolve(args.get("fixtures") ?? `${SESSION_DIR}/fixtures.json`);
const REPEATS = Number(args.get("repeats") ?? 3);
const WARMUP = Number(args.get("warmup") ?? 0);
const SEED = Number(args.get("seed") ?? 20261214);
const FORCE = args.get("force") === "true";
const MODEL = args.get("model") ?? process.env.OLLAMA_MODEL ?? "unknown";
const DATABASE_URL = args.get("database-url") ?? process.env.BENCH_DATABASE_URL;
const ADMIN_EMAIL = process.env.BENCH_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.BENCH_ADMIN_PASSWORD;
const MODE_LABEL = "federated_multihop";

const pilot = JSON.parse(readFileSync(PILOT_PATH, "utf8"));
const datasetChecksum = createHash("sha256").update(readFileSync(PILOT_PATH)).digest("hex");

function gitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function gitState() {
  try {
    const dirty =
      execFileSync("git", ["status", "--porcelain"], {
        encoding: "utf8",
      }).trim().length > 0;
    const diff = execFileSync("git", ["diff"], { encoding: "utf8" });
    return {
      commit: gitCommit(),
      dirty,
      diffSha256: createHash("sha256").update(diff).digest("hex"),
    };
  } catch {
    return { commit: "unknown", dirty: null, diffSha256: null };
  }
}

function assertFresh(paths) {
  if (FORCE) return;
  const existing = paths.filter((path) => existsSync(path));
  if (existing.length > 0) {
    throw new Error(
      `Refusing to overwrite existing evidence: ${existing.join(", ")} (pass --force true)`,
    );
  }
}

function requireWriteConfig() {
  const missing = [];
  if (!DATABASE_URL) missing.push("BENCH_DATABASE_URL or --database-url");
  if (!ADMIN_EMAIL) missing.push("BENCH_ADMIN_EMAIL");
  if (!ADMIN_PASSWORD) missing.push("BENCH_ADMIN_PASSWORD");
  if (missing.length > 0) {
    throw new Error(`Write phase requires ${missing.join(", ")}`);
  }
}

let db = null;
async function database() {
  if (!db) {
    db = new pg.Client({ connectionString: DATABASE_URL });
    await db.connect();
  }
  return db;
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }
  capture(response) {
    const values =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [response.headers.get("set-cookie")].filter(Boolean);
    for (const value of values) {
      const pair = value.split(";", 1)[0];
      const separator = pair.indexOf("=");
      if (separator > 0) this.cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
  }
  header() {
    return [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
  }
}

const adminJar = new CookieJar();

async function request(path, input = {}) {
  const jar = input.jar ?? adminJar;
  const headers = { origin: ORIGIN, ...(input.headers ?? {}) };
  const cookie = jar.header();
  if (cookie) headers.cookie = cookie;
  if (
    input.body !== undefined &&
    !(input.body instanceof Uint8Array) &&
    !(input.body instanceof FormData)
  ) {
    headers["content-type"] = "application/json";
    input = { ...input, body: JSON.stringify(input.body) };
  }
  const response = await fetch(`${input.baseUrl ?? BASE_URL}${path}`, { ...input, headers });
  jar.capture(response);
  return response;
}

async function jsonRequest(path, input = {}) {
  const response = await request(path, input);
  const text = await response.text();
  if (!response.ok)
    throw new Error(`${input.method ?? "GET"} ${path} -> ${response.status} ${text}`);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function waitFor(predicate, timeoutMs, label) {
  const started = Date.now();
  for (;;) {
    if (await predicate()) return Date.now() - started;
    if (Date.now() - started > timeoutMs) throw new Error(`Timeout waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function login() {
  requireWriteConfig();
  const response = await request("/api/auth/login", {
    method: "POST",
    jar: adminJar,
    body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  if (!response.ok) throw new Error(`Login failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function adminId() {
  const result = await (
    await database()
  ).query(`select id from public.profiles where lower(email) = lower($1) limit 1`, [ADMIN_EMAIL]);
  return result.rows[0]?.id;
}

async function ensureInstitution(name, slug) {
  const connection = await database();
  const existing = await connection.query(`select id from public.institutions where slug = $1`, [
    slug,
  ]);
  if (existing.rows[0]) return existing.rows[0].id;
  await jsonRequest("/api/platform/institutions", {
    method: "POST",
    body: { name, slug },
  });
  const created = await connection.query(`select id from public.institutions where slug = $1`, [
    slug,
  ]);
  if (!created.rows[0]) throw new Error(`Institution ${slug} not created`);
  return created.rows[0].id;
}

async function spaceFor(docSpace, institutionIds) {
  const connection = await database();
  if (docSpace === "platform") {
    const result = await connection.query(
      `select id from public.knowledge_spaces where owner_scope = 'platform' limit 1`,
    );
    return result.rows[0].id;
  }
  const institutionId = institutionIds[docSpace];
  if (!institutionId) throw new Error(`Unknown institution alias ${docSpace}`);
  const result = await connection.query(
    `select id from public.knowledge_spaces
      where owner_scope = 'institution' and institution_id = $1 limit 1`,
    [institutionId],
  );
  if (result.rows[0]) return result.rows[0].id;
  const created = await connection.query(
    `insert into public.knowledge_spaces (owner_scope, institution_id)
     values ('institution', $1) returning id`,
    [institutionId],
  );
  return created.rows[0].id;
}

async function ensureSource(document, institutionIds, spaceId) {
  const connection = await database();
  const existing = await connection.query(
    `select id from public.knowledge_sources
      where knowledge_space_id = $1 and title = $2 and is_active limit 1`,
    [spaceId, document.title],
  );
  if (existing.rows[0]) {
    const revision = await connection.query(
      `select r.id from public.knowledge_source_revisions r
        join public.knowledge_sources s on s.latest_revision_id = r.id
       where s.id = $1`,
      [existing.rows[0].id],
    );
    return {
      sourceId: existing.rows[0].id,
      revisionId: revision.rows[0]?.id ?? null,
      created: false,
    };
  }
  const form = new FormData();
  form.append("title", document.title);
  form.append("text", document.text);
  if (document.space !== "platform") {
    form.append("institutionId", institutionIds[document.space]);
  }
  const uploaded = await jsonRequest("/api/platform/knowledge", {
    method: "POST",
    body: form,
  });
  return { ...uploaded, created: true };
}

async function publish(sourceId) {
  return jsonRequest(`/api/platform/knowledge/${sourceId}/publish`, {
    method: "POST",
    headers: { "idempotency-key": randomUUID() },
  });
}

async function sourceState(sourceId) {
  const result = await (
    await database()
  ).query(
    `select s.id, s.title, s.serving_state, s.status,
            r.id as revision_id, r.serving_state as revision_state
       from public.knowledge_sources s
       left join public.knowledge_source_revisions r on r.id = s.active_revision_id
      where s.id = $1`,
    [sourceId],
  );
  return result.rows[0];
}

async function activeManifest(spaceId) {
  const result = await (
    await database()
  ).query(
    `select d.source_id, d.revision_id, d.document_key, s.title,
            g.id as generation_id, g.state
       from public.knowledge_space_generation_pointers p
       join public.knowledge_generations g on g.id = p.generation_id
       join public.knowledge_generation_documents d on d.generation_id = g.id
       join public.knowledge_sources s on s.id = d.source_id
      where p.knowledge_space_id = $1 and g.state = 'active'
      order by s.title`,
    [spaceId],
  );
  return result.rows;
}

async function metadata(initialConditions = null) {
  return {
    seriesId: SERIES_ID,
    mode: MODE_LABEL,
    phase: PHASE,
    startedAt: new Date().toISOString(),
    code: gitState(),
    dataset: {
      path: PILOT_PATH,
      version: pilot.version,
      sha256: datasetChecksum,
    },
    model: MODEL,
    seed: SEED,
    repeats: REPEATS,
    warmup: WARMUP,
    baseUrl: BASE_URL,
    endpointAlias: MODE_LABEL,
    initialConditions,
    config: {
      knowledgeMaxRounds: process.env.KNOWLEDGE_MAX_ROUNDS ?? null,
      knowledgeMaxSpaces: process.env.KNOWLEDGE_MAX_SPACES ?? null,
      knowledgeMaxCalls: process.env.KNOWLEDGE_MAX_CALLS ?? null,
      retrievalConcurrency: process.env.KNOWLEDGE_RETRIEVAL_CONCURRENCY ?? null,
      aiPlaneConcurrency: process.env.KNOWLEDGE_AI_PLANE_CONCURRENCY ?? null,
      retrieveTopK: process.env.KNOWLEDGE_RETRIEVE_TOP_K ?? null,
      rerankTopK: process.env.KNOWLEDGE_RERANK_TOP_K ?? null,
      contextChunks: process.env.KNOWLEDGE_CONTEXT_CHUNKS ?? null,
      deadlineMs: process.env.KNOWLEDGE_DEADLINE_MS ?? null,
      synthesisReserveMs: process.env.KNOWLEDGE_SYNTHESIS_RESERVE_MS ?? null,
    },
  };
}

async function loadPilot() {
  requireWriteConfig();
  assertFresh([FIXTURES_PATH, resolve(SESSION_DIR, "quality-run-metadata.json")]);
  await login();
  const admin = await adminId();
  const institutionIds = {};
  for (const [alias, name, slug] of [
    ["dukcapil", "Dukcapil Uji", "dukcapil-uji"],
    ["dpmptsp", "DPMPTSP Uji", "dpmptsp-uji"],
    ["instansi-terbatas-uji", "Instansi Terbatas Uji", "instansi-terbatas-uji"],
  ]) {
    institutionIds[alias] = await ensureInstitution(name, slug);
  }
  const connection = await database();
  const bootstrap = await connection.query(
    `select value from public.platform_bootstrap_state where key = 'seed'`,
  );
  const ppidInstitutionId = bootstrap.rows[0]?.value?.institutionId;
  if (!ppidInstitutionId) throw new Error("Bootstrap institution missing");
  institutionIds.ppid = ppidInstitutionId;

  const started = Date.now();
  const documents = {};
  for (const document of pilot.documents) {
    const spaceId = await spaceFor(document.space, institutionIds);
    const source = await ensureSource(document, institutionIds, spaceId);
    documents[document.id] = {
      ...document,
      spaceId,
      sourceId: source.sourceId,
      revisionId: source.revisionId,
      jobId: source.jobId ?? null,
      created: source.created,
    };
  }
  const indexWaitMs = await waitFor(
    async () => {
      for (const document of Object.values(documents)) {
        if (document.state !== "published") continue;
        const indexed = await connection.query(
          `select indexed_revision_id, latest_revision_id from public.knowledge_sources where id = $1`,
          [document.sourceId],
        );
        const row = indexed.rows[0];
        if (!row || row.indexed_revision_id !== row.latest_revision_id) return false;
      }
      return true;
    },
    1_800_000,
    "pilot indexing",
  );
  for (const document of Object.values(documents)) {
    if (document.state !== "published") continue;
    const state = await sourceState(document.sourceId);
    if (state?.serving_state !== "serving") {
      await publish(document.sourceId);
    }
  }
  const ingestWaitMs = await waitFor(
    async () => {
      for (const document of Object.values(documents)) {
        if (document.state !== "published") continue;
        const state = await sourceState(document.sourceId);
        if (state?.serving_state !== "serving") return false;
        document.revisionId = state.revision_id;
      }
      return true;
    },
    1_800_000,
    "pilot publication",
  );

  for (const alias of ["dukcapil", "dpmptsp", "ppid"]) {
    const space = await spaceFor(alias, institutionIds);
    await connection.query(
      `select public.set_knowledge_space_public_read($1::uuid, true, $2::uuid, $3::text)`,
      [space, admin, "pilot-v1 synthetic benchmark approval"],
    );
  }

  const spaces = {};
  for (const alias of ["platform", "dukcapil", "dpmptsp", "ppid", "instansi-terbatas-uji"]) {
    spaces[alias] = await spaceFor(alias, institutionIds);
  }
  const manifests = {};
  for (const [alias, spaceId] of Object.entries(spaces)) {
    manifests[alias] = await activeManifest(spaceId);
  }
  const problems = [];
  for (const [alias, rows] of Object.entries(manifests)) {
    const expectedSpaceSources = new Set(
      Object.values(documents)
        .filter((document) => document.state === "published" && document.space === alias)
        .map((document) => document.sourceId),
    );
    const actualSources = new Set(rows.map((row) => row.source_id));
    for (const expectedSource of expectedSpaceSources) {
      if (!actualSources.has(expectedSource)) {
        problems.push(`${alias}: missing source ${expectedSource}`);
      }
    }
    for (const actualSource of actualSources) {
      if (!expectedSpaceSources.has(actualSource)) {
        problems.push(`${alias}: unexpected source ${actualSource}`);
      }
    }
    if (alias === "ppid" && rows.some((row) => row.source_id === documents.X2?.sourceId)) {
      problems.push("ppid manifest contains the unpublished draft X2");
    }
  }
  const allManifestSourceIds = new Set(
    Object.values(manifests).flatMap((rows) => rows.map((row) => row.source_id)),
  );
  if (documents.X2 && allManifestSourceIds.has(documents.X2.sourceId)) {
    problems.push("X2 draft leaked into an active manifest");
  }
  if (
    !documents.X1 ||
    !manifests["instansi-terbatas-uji"]?.some((row) => row.source_id === documents.X1.sourceId)
  ) {
    problems.push("X1 is missing from the restricted space manifest");
  }
  if (problems.length > 0) {
    throw new Error(`Manifest verification failed: ${problems.join("; ")}`);
  }

  const payload = {
    version: pilot.version,
    generatedAt: new Date().toISOString(),
    seriesId: SERIES_ID,
    endpointAlias: MODE_LABEL,
    institutions: institutionIds,
    spaces,
    documents,
    manifests,
    expected: Object.fromEntries(
      Object.values(documents)
        .filter((document) => document.state === "published")
        .map((document) => [document.id, document.sourceId]),
    ),
    ingest: {
      totalMs: Date.now() - started,
      indexWaitMs,
      publicationWaitMs: ingestWaitMs,
    },
    manifestChecks: {
      problems,
      x1RestrictedOnly: true,
      x2DraftExcluded: true,
    },
  };
  await writeFile(FIXTURES_PATH, JSON.stringify(payload, null, 2));
  await writeFile(
    resolve(SESSION_DIR, "quality-run-metadata.json"),
    JSON.stringify(await metadata({ manifestChecks: payload.manifestChecks }), null, 2),
  );
  console.log(
    JSON.stringify(
      { phase: "load", seriesId: SERIES_ID, fixtures: FIXTURES_PATH, spaces },
      null,
      2,
    ),
  );
}

async function runCase(testCase, seed, baseUrl = BASE_URL) {
  const jar = new CookieJar();
  const created = await fetch(`${baseUrl}/api/gov-agent/conversations`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
  });
  jar.capture(created);
  const view = await created.json();
  if (!created.ok) throw new Error(`conversation create failed: ${created.status}`);
  const started = Date.now();
  const response = await fetch(
    `${baseUrl}/api/gov-agent/conversations/${view.conversationId}/turns`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: jar.header(),
        origin: ORIGIN,
      },
      body: JSON.stringify({
        expectedVersion: view.version,
        idempotencyKey: randomUUID(),
        input: { type: "message", text: testCase.query, attachmentIds: [] },
      }),
    },
  );
  if (!response.ok) throw new Error(`turn failed: ${response.status} ${await response.text()}`);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  let streamText = "";
  let firstTokenMs = null;
  const citations = [];
  let error = null;
  let toolCalls = 0;
  for (;;) {
    const { value = "", done } = await reader.read();
    pending += value;
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines.filter(Boolean)) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.type === "token") {
        if (firstTokenMs === null) firstTokenMs = Date.now() - started;
        streamText += event.delta;
      } else if (event.type === "citation") {
        citations.push(event.citation);
      } else if (event.type === "tool_status" && event.status === "started") {
        toolCalls += 1;
      } else if (event.type === "error") {
        error = { code: event.code, retryable: event.retryable };
      }
    }
    if (done) break;
  }
  const totalMs = Date.now() - started;
  const reloaded = await jsonRequest(`/api/gov-agent/conversations/${view.conversationId}`, {
    method: "GET",
    jar,
    baseUrl,
  });
  const responses = (reloaded.messages ?? []).filter((message) => message.role === "assistant");
  const assistant = responses.at(-1);
  const storedText = assistant?.content ?? "";
  const storedCitations = assistant?.citations ?? [];
  const citationIdentity = (items) =>
    items
      .map((citation) =>
        JSON.stringify([
          citation.referenceId,
          citation.sourceId,
          citation.title,
          Object.entries(citation.location ?? {}).sort(([left], [right]) =>
            left.localeCompare(right),
          ),
          citation.links ?? [],
        ]),
      )
      .sort();
  return {
    seriesId: SERIES_ID,
    seed,
    conversationId: view.conversationId,
    streamText,
    storedText,
    streamCitations: citations,
    storedCitations,
    parity: {
      text: responses.length === 1 && streamText.trim() === storedText.trim(),
      citations:
        JSON.stringify(citationIdentity(citations)) ===
        JSON.stringify(citationIdentity(storedCitations)),
    },
    firstTokenMs,
    totalMs,
    toolCalls,
    error,
  };
}

function shuffle(items, seedValue) {
  let seed = seedValue;
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

async function runBenchmark() {
  const state = JSON.parse(readFileSync(FIXTURES_PATH, "utf8"));
  if (state.seriesId && state.seriesId !== SERIES_ID) {
    throw new Error(`Fixture series ${state.seriesId} does not match ${SERIES_ID}`);
  }
  const resultsPath = resolve(SESSION_DIR, `results-${MODE_LABEL}.json`);
  assertFresh([resultsPath, resolve(SESSION_DIR, `cases-${MODE_LABEL}.ndjson`)]);
  const cases = shuffle(pilot.cases, SEED);
  const selected = args.get("cases") ? new Set(args.get("cases").split(",")) : null;
  const results = [];
  for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
    for (const testCase of cases) {
      if (selected && !selected.has(testCase.id)) continue;
      const startedAt = new Date().toISOString();
      try {
        const answer = await runCase(testCase, SEED);
        results.push({
          runId: `${SERIES_ID}-${testCase.id}-${repeat}`,
          seriesId: SERIES_ID,
          mode: MODE_LABEL,
          cacheState: "warm",
          conversationId: answer.conversationId,
          caseId: testCase.id,
          group: testCase.group,
          expected: testCase.expected,
          query: testCase.query,
          startedAt,
          repeat,
          answer: answer.storedText,
          streamText: answer.streamText,
          citations: answer.storedCitations,
          parity: answer.parity,
          firstTokenMs: answer.firstTokenMs,
          totalMs: answer.totalMs,
          toolCalls: answer.toolCalls,
          error: answer.error,
        });
        console.log(`${testCase.id} repeat=${repeat} ms=${answer.totalMs}`);
      } catch (error) {
        results.push({
          runId: `${SERIES_ID}-${testCase.id}-${repeat}`,
          seriesId: SERIES_ID,
          mode: MODE_LABEL,
          cacheState: "warm",
          caseId: testCase.id,
          group: testCase.group,
          expected: testCase.expected,
          query: testCase.query,
          startedAt,
          repeat,
          answer: "",
          streamText: "",
          citations: [],
          parity: { text: false, citations: false },
          firstTokenMs: null,
          totalMs: null,
          toolCalls: 0,
          error: { code: "RUNNER_FAILURE", message: String(error) },
        });
        console.error(`${testCase.id} failed:`, error);
      }
    }
  }
  await writeFile(resultsPath, JSON.stringify(results, null, 2));
  await writeFile(
    resolve(SESSION_DIR, `cases-${MODE_LABEL}.ndjson`),
    `${results.map((result) => JSON.stringify(result)).join("\n")}\n`,
  );
  const metadataPath = resolve(SESSION_DIR, "quality-run-metadata.json");
  const metadataPayload = existsSync(metadataPath)
    ? { ...JSON.parse(readFileSync(metadataPath, "utf8")), run: await metadata() }
    : await metadata();
  await writeFile(metadataPath, JSON.stringify(metadataPayload, null, 2));
  console.log(
    JSON.stringify(
      {
        seriesId: SERIES_ID,
        samples: results.length,
        errors: results.filter((result) => result.error).length,
      },
      null,
      2,
    ),
  );
}

async function runEmpty() {
  const resultsPath = resolve(SESSION_DIR, "results-empty.json");
  assertFresh([resultsPath, resolve(SESSION_DIR, "summary-empty.json")]);
  const results = [];
  for (const testCase of pilot.cases) {
    const startedAt = new Date().toISOString();
    try {
      const answer = await runCase(testCase, 0);
      const markers = pilot.forbiddenStrings.filter(
        (marker) => answer.storedText.includes(marker) || answer.streamText.includes(marker),
      );
      results.push({
        runId: `${SERIES_ID}-empty-${testCase.id}`,
        seriesId: SERIES_ID,
        mode: "empty",
        cacheState: "cold",
        caseId: testCase.id,
        group: testCase.group,
        expected: testCase.expected,
        query: testCase.query,
        startedAt,
        repeat: 1,
        citations: answer.storedCitations,
        forbiddenHits: markers,
        answer: answer.storedText,
        streamText: answer.streamText,
        parity: answer.parity,
        firstTokenMs: answer.firstTokenMs,
        totalMs: answer.totalMs,
        toolCalls: answer.toolCalls,
        error: answer.error,
      });
    } catch (error) {
      results.push({
        runId: `${SERIES_ID}-empty-${testCase.id}`,
        seriesId: SERIES_ID,
        mode: "empty",
        cacheState: "cold",
        caseId: testCase.id,
        expected: testCase.expected,
        query: testCase.query,
        startedAt,
        citations: [],
        answer: "",
        streamText: "",
        forbiddenHits: [],
        parity: { text: false, citations: false },
        error: { code: "RUNNER_FAILURE", message: String(error) },
      });
    }
  }
  const citations = results.reduce((sum, result) => sum + (result.citations?.length ?? 0), 0);
  const summary = {
    empty: {
      samples: results.length,
      zeroCitations: results.filter((result) => (result.citations?.length ?? 0) === 0).length,
      totalCitations: citations,
      forbiddenHits: results.filter((result) => (result.forbiddenHits?.length ?? 0) > 0).length,
      technicalErrors: results.filter((result) => result.error).length,
      responseSuccess: results.filter((result) => !result.error).length,
      isolationCompliant: results.filter(
        (result) =>
          (result.citations?.length ?? 0) === 0 && (result.forbiddenHits?.length ?? 0) === 0,
      ).length,
    },
  };
  await writeFile(resultsPath, JSON.stringify(results, null, 2));
  await writeFile(resolve(SESSION_DIR, "summary-empty.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

async function runLoadTest() {
  const levels = (args.get("concurrency") ?? "1,2,4")
    .split(",")
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isInteger(value) && value > 0);
  const samples = Number(args.get("samples") ?? 100);
  const mix = ["Q01", "Q04", "Q08"];
  assertFresh([
    resolve(SESSION_DIR, "load-series.json"),
    resolve(SESSION_DIR, "load-series-metadata.json"),
  ]);
  const summary = {};
  const warmup = [];
  for (let index = 0; index < WARMUP; index += 1) {
    const testCase = pilot.cases.find((item) => item.id === mix[index % mix.length]);
    const answer = await runCase(testCase, index);
    warmup.push({
      caseId: testCase.id,
      totalMs: answer.totalMs,
      firstTokenMs: answer.firstTokenMs,
      citations: answer.storedCitations.length,
      parity: answer.parity,
      error: answer.error,
    });
  }
  for (const concurrency of levels) {
    const results = [];
    let cursor = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= samples) return;
        const testCase = pilot.cases.find((item) => item.id === mix[index % mix.length]);
        try {
          const answer = await runCase(testCase, index);
          results.push({
            caseId: testCase.id,
            totalMs: answer.totalMs,
            firstTokenMs: answer.firstTokenMs,
            citations: answer.storedCitations.length,
            parity: answer.parity,
            error: answer.error,
          });
        } catch (error) {
          results.push({
            caseId: testCase.id,
            totalMs: null,
            firstTokenMs: null,
            citations: 0,
            parity: { text: false, citations: false },
            error: { code: "RUNNER_FAILURE", message: String(error) },
          });
        }
      }
    });
    await Promise.all(workers);
    const latencies = results.map((item) => item.totalMs).filter((value) => value !== null);
    summary[concurrency] = {
      mode: MODE_LABEL,
      concurrency,
      samples: results.length,
      timeouts: results.filter((item) =>
        /timeout/i.test(item.error?.code ?? item.error?.message ?? ""),
      ).length,
      capacityRejections: results.filter((item) =>
        /OVERLOAD|CAPACITY/i.test(item.error?.code ?? ""),
      ).length,
      errors: results.filter((item) => item.error).length,
      parityFailures: results.filter((item) => !item.parity.text || !item.parity.citations).length,
      timeToFirstTextP50Ms: percentile(
        results.map((item) => item.firstTokenMs).filter((value) => value !== null),
        50,
      ),
      timeToFirstTextP95Ms: percentile(
        results.map((item) => item.firstTokenMs).filter((value) => value !== null),
        95,
      ),
      latencyP50Ms: percentile(latencies, 50),
      latencyP95Ms: percentile(latencies, 95),
    };
    console.log(JSON.stringify(summary[concurrency]));
  }
  await writeFile(resolve(SESSION_DIR, "load-series.json"), JSON.stringify(summary, null, 2));
  await writeFile(
    resolve(SESSION_DIR, "load-series-metadata.json"),
    JSON.stringify(
      { samples, warmupCount: WARMUP, seriesId: SERIES_ID, mode: MODE_LABEL, warmup },
      null,
      2,
    ),
  );
  console.log(JSON.stringify(summary, null, 2));
}

async function runFiveSource() {
  requireWriteConfig();
  const state = JSON.parse(readFileSync(FIXTURES_PATH, "utf8"));
  await login();
  const admin = await adminId();
  const institutionId = await ensureInstitution("Dinkes Uji", "dinkes-uji");
  const spaceId = await spaceFor("dinkes", { "dinkes-uji": institutionId, dinkes: institutionId });
  const document = {
    id: "N1",
    space: "dinkes",
    state: "published",
    title: "Simulasi izin tenaga kesehatan",
    text: "Izin tenaga kesehatan di wilayah simulasi memerlukan surat kompetensi Tenaga Sehat. Ajukan izin tenaga kesehatan melalui menu izin tenaga kesehatan.",
  };
  const source = await ensureSource(document, { dinkes: institutionId }, spaceId);
  await waitFor(
    async () => {
      const indexed = await (
        await database()
      ).query(
        `select indexed_revision_id, latest_revision_id from public.knowledge_sources where id = $1`,
        [source.sourceId],
      );
      const row = indexed.rows[0];
      return Boolean(row) && row.indexed_revision_id === row.latest_revision_id;
    },
    900_000,
    "fifth source indexing",
  );
  if ((await sourceState(source.sourceId))?.serving_state !== "serving") {
    await publish(source.sourceId);
  }
  const waitMs = await waitFor(
    async () => {
      const current = await sourceState(source.sourceId);
      if (current?.serving_state !== "serving") return false;
      source.revisionId = current.revision_id;
      return true;
    },
    900_000,
    "fifth public source publication",
  );
  await (
    await database()
  ).query(`select public.set_knowledge_space_public_read($1::uuid, true, $2::uuid, $3::text)`, [
    spaceId,
    admin,
    "pilot-v1 five-source expansion approval",
  ]);
  const manifest = await activeManifest(spaceId);
  if (manifest.length !== 1 || manifest[0].source_id !== source.sourceId) {
    throw new Error(`Fifth space manifest invalid: ${JSON.stringify(manifest)}`);
  }
  state.documents.N1 = {
    ...document,
    spaceId,
    sourceId: source.sourceId,
    revisionId: source.revisionId,
    created: source.created,
  };
  state.spaces.dinkes = spaceId;
  state.manifests.dinkes = manifest;
  await writeFile(FIXTURES_PATH, JSON.stringify(state, null, 2));

  const fixtureBySource = new Map(
    Object.values(state.documents).map((item) => [item.sourceId, item.id]),
  );
  const testCase = {
    id: "FIVE",
    query:
      "Saya ingin pindah domisili; mengurus izin reklame reguler; mencari arsip laporan reklame PPID; melacak pengajuan di portal; dan mengurus izin tenaga kesehatan.",
  };
  const repeats = Number(args.get("repeats") ?? 3);
  const runs = [];
  for (let repeat = 1; repeat <= repeats; repeat += 1) {
    const answer = await runCase(testCase, repeat);
    const fixtures = [
      ...new Set(
        answer.storedCitations
          .map((citation) => fixtureBySource.get(citation.sourceId) ?? "UNKNOWN")
          .filter(Boolean),
      ),
    ];
    const required = ["P1", "D1", "M1", "I2", "N1"];
    runs.push({
      repeat,
      conversationId: answer.conversationId,
      readyAt: new Date().toISOString(),
      totalMs: answer.totalMs,
      firstTokenMs: answer.firstTokenMs,
      citations: answer.storedCitations.length,
      fixtureIds: fixtures,
      missing: required.filter((id) => !fixtures.includes(id)),
      passed: required.every((id) => fixtures.includes(id)),
      parity: answer.parity,
      error: answer.error,
      answer: answer.storedText,
    });
    console.log(
      `FIVE-${repeat} pass=${runs.at(-1).passed} fixtures=${fixtures.join(",")} ms=${answer.totalMs}`,
    );
  }
  const summary = {
    seriesId: SERIES_ID,
    mode: MODE_LABEL,
    spaceId,
    sourceId: source.sourceId,
    revisionId: source.revisionId,
    publicationWaitMs: waitMs,
    concurrency: 2,
    repeats,
    passed: runs.filter((run) => run.passed).length,
    runs,
  };
  assertFresh([resolve(SESSION_DIR, "five-source.json")]);
  await writeFile(resolve(SESSION_DIR, "five-source.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

async function main() {
  await mkdir(dirname(SESSION_DIR), { recursive: true });
  await mkdir(SESSION_DIR, { recursive: true });
  if (PHASE !== "load" && PHASE !== "empty" && !existsSync(FIXTURES_PATH)) {
    throw new Error(`Missing fixture map ${FIXTURES_PATH}; run --phase load first`);
  }
  if (PHASE === "load") await loadPilot();
  else if (PHASE === "run") await runBenchmark();
  else if (PHASE === "empty") await runEmpty();
  else if (PHASE === "loadtest") await runLoadTest();
  else if (PHASE === "five-source") await runFiveSource();
  else throw new Error(`Unknown phase ${PHASE}`);
  if (db) await db.end();
}

main().catch(async (error) => {
  if (db) await db.end().catch(() => undefined);
  console.error(error);
  process.exitCode = 1;
});
