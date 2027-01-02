#!/usr/bin/env node

import { resolveEvidencePath, sanitizeEvidence } from "./lib/evidence.ts";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { z } from "zod";

const args = new Map<string, string>();
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index];
  if (key === undefined) throw new Error("Unexpected argument undefined");
  if (!key.startsWith("--")) throw new Error(`Unexpected argument ${key}`);
  const value = process.argv[index + 1];
  if (value === undefined) throw new Error(`Missing value for ${key}`);
  args.set(key.slice(2), value);
}

const PHASE = args.get("phase") ?? "run";
const baseUrlArg = args.get("base-url");
if (!baseUrlArg) throw new Error("--base-url is required");
const BASE_URL = baseUrlArg;
const ORIGIN = process.env["BENCH_ORIGIN"] ?? BASE_URL;
const PILOT_PATH = resolve(
  args.get("pilot") ?? "scripts/fixtures/knowledge/benchmark-knowledge-pilot.json",
);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SERIES_ID =
  args.get("series-id") ??
  `pilot-${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
const sessionDirArg = args.get("session-dir");
if (!sessionDirArg) throw new Error("--session-dir <path di dalam evidence/> is required");
const SESSION_DIR = resolveEvidencePath(ROOT, sessionDirArg, "--session-dir");
const fixturesArg = args.get("fixtures");
const FIXTURES_PATH =
  fixturesArg === undefined
    ? resolve(SESSION_DIR, "fixtures.json")
    : resolveEvidencePath(ROOT, fixturesArg, "--fixtures");
const REPEATS = Number(args.get("repeats") ?? 3);
const WARMUP = Number(args.get("warmup") ?? 0);
const SEED = Number(args.get("seed") ?? 20261214);
const FORCE = args.get("force") === "true";
const MODEL = args.get("model") ?? process.env["OLLAMA_MODEL"] ?? "unknown";
const DATABASE_URL = args.get("database-url") ?? process.env["BENCH_DATABASE_URL"];
const ADMIN_EMAIL = process.env["BENCH_ADMIN_EMAIL"];
const ADMIN_PASSWORD = process.env["BENCH_ADMIN_PASSWORD"];
const MODE_LABEL = "federated_multihop";

function parseJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const pilotDocumentSchema = z
  .object({
    id: z.string(),
    space: z.string(),
    state: z.string(),
    title: z.string(),
    text: z.string(),
  })
  .loose();
const pilotCaseSchema = z
  .object({
    id: z.string(),
    group: z.string(),
    query: z.string(),
    expected: z.string(),
  })
  .loose();
const pilotSchema = z
  .object({
    version: z.string(),
    documents: z.array(pilotDocumentSchema),
    forbiddenStrings: z.array(z.string()),
    cases: z.array(pilotCaseSchema),
  })
  .loose();
const manifestRowSchema = z
  .object({
    source_id: z.string(),
    revision_id: z.string(),
    document_key: z.string(),
    title: z.string(),
    generation_id: z.string(),
    state: z.string(),
  })
  .loose();
const fixtureDocumentSchema = z
  .object({
    id: z.string(),
    space: z.string().optional(),
    state: z.string().optional(),
    title: z.string().optional(),
    text: z.string().optional(),
    spaceId: z.string().optional(),
    sourceId: z.string(),
    revisionId: z.string().nullable().optional(),
    jobId: z.string().nullable().optional(),
    created: z.boolean().optional(),
  })
  .loose();
const fixtureStateSchema = z
  .object({
    seriesId: z.string().optional(),
    documents: z.record(z.string(), fixtureDocumentSchema),
    spaces: z.record(z.string(), z.string()),
    manifests: z.record(z.string(), z.array(manifestRowSchema)),
  })
  .loose();
const sourceUploadSchema = z
  .object({
    sourceId: z.string(),
    revisionId: z.string().nullable().optional(),
    jobId: z.string().nullable().optional(),
  })
  .loose();
const conversationSchema = z
  .object({
    conversationId: z.string(),
    version: z.unknown(),
  })
  .loose();
const citationSchema = z
  .object({
    referenceId: z.unknown(),
    sourceId: z.string(),
    title: z.unknown().optional(),
    location: z.record(z.string(), z.unknown()).nullable().optional(),
    links: z.array(z.unknown()).optional(),
  })
  .loose();
const reloadedSchema = z
  .object({
    messages: z
      .array(
        z
          .object({
            role: z.string(),
            content: z.string().nullable().optional(),
            citations: z.array(citationSchema).nullable().optional(),
          })
          .loose(),
      )
      .optional(),
  })
  .loose();

type Pilot = z.infer<typeof pilotSchema>;
type PilotDocument = z.infer<typeof pilotDocumentSchema>;
type FixtureState = z.infer<typeof fixtureStateSchema>;
type ManifestRow = z.infer<typeof manifestRowSchema>;
type Citation = z.infer<typeof citationSchema>;

interface EnsuredSource {
  sourceId: string;
  revisionId: string | null;
  jobId: string | null;
  created: boolean;
}

interface StoredDocument extends PilotDocument {
  spaceId: string;
  sourceId: string;
  revisionId: string | null;
  jobId: string | null;
  created: boolean;
}

interface SourceStateRow {
  id: string;
  title: string;
  serving_state: string;
  status: string;
  revision_id: string | null;
  revision_state: string | null;
}

const pilot: Pilot = pilotSchema.parse(parseJson(readFileSync(PILOT_PATH, "utf8")));
const datasetChecksum = createHash("sha256").update(readFileSync(PILOT_PATH)).digest("hex");

function gitCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function gitState(): {
  commit: string;
  dirty: boolean | null;
  diffSha256: string | null;
} {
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

function assertFresh(paths: readonly string[]): void {
  if (FORCE) return;
  const existing = paths.filter((path) => existsSync(path));
  if (existing.length > 0) {
    throw new Error(
      `Refusing to overwrite existing evidence: ${existing.join(", ")} (pass --force true)`,
    );
  }
}

function requireWriteConfig(): void {
  const missing: string[] = [];
  if (!DATABASE_URL) missing.push("BENCH_DATABASE_URL or --database-url");
  if (!ADMIN_EMAIL) missing.push("BENCH_ADMIN_EMAIL");
  if (!ADMIN_PASSWORD) missing.push("BENCH_ADMIN_PASSWORD");
  if (missing.length > 0) {
    throw new Error(`Write phase requires ${missing.join(", ")}`);
  }
}

let db: pg.Client | null = null;
async function database(): Promise<pg.Client> {
  if (!db) {
    db = new pg.Client({ connectionString: DATABASE_URL });
    await db.connect();
  }
  return db;
}

class CookieJar {
  readonly cookies = new Map<string, string>();
  capture(response: Response): void {
    const values = response.headers.getSetCookie();
    for (const value of values) {
      const pair = value.split(";", 1)[0];
      if (pair === undefined) continue;
      const separator = pair.indexOf("=");
      if (separator > 0) this.cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
  }
  header(): string {
    return [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
  }
}

const adminJar = new CookieJar();

interface RequestInput {
  method?: string | undefined;
  headers?: Record<string, string> | undefined;
  body?: unknown;
  jar?: CookieJar | undefined;
  baseUrl?: string | undefined;
}

async function request(path: string, input: RequestInput = {}): Promise<Response> {
  const jar = input.jar ?? adminJar;
  const headers: Record<string, string> = { origin: ORIGIN, ...(input.headers ?? {}) };
  const cookie = jar.header();
  if (cookie) headers["cookie"] = cookie;
  let body: BodyInit | undefined;
  if (input.body !== undefined) {
    if (input.body instanceof Uint8Array) {
      body = new Uint8Array(input.body);
    } else if (input.body instanceof FormData) {
      body = input.body;
    } else {
      headers["content-type"] = "application/json";
      body = JSON.stringify(input.body);
    }
  }
  const response = await fetch(`${input.baseUrl ?? BASE_URL}${path}`, {
    method: input.method ?? "GET",
    headers,
    ...(body !== undefined ? { body } : {}),
  });
  jar.capture(response);
  return response;
}

async function jsonRequest(path: string, input: RequestInput = {}): Promise<unknown> {
  const response = await request(path, input);
  const text = await response.text();
  if (!response.ok)
    throw new Error(`${input.method ?? "GET"} ${path} -> ${String(response.status)} ${text}`);
  if (!text) return null;
  try {
    return parseJson(text);
  } catch {
    return text;
  }
}

async function waitFor(
  predicate: () => Promise<boolean>,
  timeoutMs: number,
  label: string,
): Promise<number> {
  const started = Date.now();
  for (;;) {
    if (await predicate()) return Date.now() - started;
    if (Date.now() - started > timeoutMs) throw new Error(`Timeout waiting for ${label}`);
    await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 1000));
  }
}

async function login(): Promise<unknown> {
  requireWriteConfig();
  const response = await request("/api/auth/login", {
    method: "POST",
    jar: adminJar,
    body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  if (!response.ok)
    throw new Error(`Login failed: ${String(response.status)} ${await response.text()}`);
  const body: unknown = await response.json();
  return body;
}

type IdRow = { id: string };

async function adminId(): Promise<string | undefined> {
  const result = await (
    await database()
  ).query<IdRow>(`select id from public.profiles where lower(email) = lower($1) limit 1`, [
    ADMIN_EMAIL,
  ]);
  return result.rows[0]?.id;
}

async function ensureInstitution(name: string, slug: string): Promise<string> {
  const connection = await database();
  const existing = await connection.query<IdRow>(
    `select id from public.institutions where slug = $1`,
    [slug],
  );
  const existingRow = existing.rows[0];
  if (existingRow) return existingRow.id;
  await jsonRequest("/api/platform/institutions", {
    method: "POST",
    body: { name, slug },
  });
  const created = await connection.query<IdRow>(
    `select id from public.institutions where slug = $1`,
    [slug],
  );
  const createdRow = created.rows[0];
  if (!createdRow) throw new Error(`Institution ${slug} not created`);
  return createdRow.id;
}

async function spaceFor(
  docSpace: string,
  institutionIds: Readonly<Record<string, string>>,
): Promise<string> {
  const connection = await database();
  if (docSpace === "platform") {
    const result = await connection.query<IdRow>(
      `select id from public.knowledge_spaces where owner_scope = 'platform' limit 1`,
    );
    const row = result.rows[0];
    if (!row) throw new Error("Platform knowledge space missing");
    return row.id;
  }
  const institutionId = institutionIds[docSpace];
  if (!institutionId) throw new Error(`Unknown institution alias ${docSpace}`);
  const result = await connection.query<IdRow>(
    `select id from public.knowledge_spaces
      where owner_scope = 'institution' and institution_id = $1 limit 1`,
    [institutionId],
  );
  const existing = result.rows[0];
  if (existing) return existing.id;
  const created = await connection.query<IdRow>(
    `insert into public.knowledge_spaces (owner_scope, institution_id)
     values ('institution', $1) returning id`,
    [institutionId],
  );
  const row = created.rows[0];
  if (!row) throw new Error(`Knowledge space not created for ${docSpace}`);
  return row.id;
}

interface SourceInput {
  title: string;
  text: string;
  space: string;
}

async function ensureSource(
  document: SourceInput,
  institutionIds: Readonly<Record<string, string>>,
  spaceId: string,
): Promise<EnsuredSource> {
  const connection = await database();
  const existing = await connection.query<IdRow>(
    `select id from public.knowledge_sources
      where knowledge_space_id = $1 and title = $2 and is_active limit 1`,
    [spaceId, document.title],
  );
  const existingRow = existing.rows[0];
  if (existingRow) {
    const revision = await connection.query<IdRow>(
      `select r.id from public.knowledge_source_revisions r
        join public.knowledge_sources s on s.latest_revision_id = r.id
       where s.id = $1`,
      [existingRow.id],
    );
    return {
      sourceId: existingRow.id,
      revisionId: revision.rows[0]?.id ?? null,
      jobId: null,
      created: false,
    };
  }
  const form = new FormData();
  form.append("title", document.title);
  form.append("text", document.text);
  if (document.space !== "platform") {
    form.append("institutionId", String(institutionIds[document.space]));
  }
  const uploaded = sourceUploadSchema.parse(
    await jsonRequest("/api/platform/knowledge", {
      method: "POST",
      body: form,
    }),
  );
  return {
    sourceId: uploaded.sourceId,
    revisionId: uploaded.revisionId ?? null,
    jobId: uploaded.jobId ?? null,
    created: true,
  };
}

async function publish(sourceId: string): Promise<unknown> {
  return jsonRequest(`/api/platform/knowledge/${sourceId}/publish`, {
    method: "POST",
    headers: { "idempotency-key": randomUUID() },
  });
}

async function sourceState(sourceId: string): Promise<SourceStateRow | undefined> {
  const result = await (
    await database()
  ).query<SourceStateRow>(
    `select s.id, s.title, s.serving_state, s.status,
            r.id as revision_id, r.serving_state as revision_state
       from public.knowledge_sources s
       left join public.knowledge_source_revisions r on r.id = s.active_revision_id
      where s.id = $1`,
    [sourceId],
  );
  return result.rows[0];
}

async function activeManifest(spaceId: string): Promise<ManifestRow[]> {
  const result = await (
    await database()
  ).query<ManifestRow>(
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

function metadata(initialConditions: unknown = null): Record<string, unknown> {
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
      knowledgeMaxRounds: process.env["KNOWLEDGE_MAX_ROUNDS"] ?? null,
      knowledgeMaxSpaces: process.env["KNOWLEDGE_MAX_SPACES"] ?? null,
      knowledgeMaxCalls: process.env["KNOWLEDGE_MAX_CALLS"] ?? null,
      retrievalConcurrency: process.env["KNOWLEDGE_RETRIEVAL_CONCURRENCY"] ?? null,
      aiPlaneConcurrency: process.env["KNOWLEDGE_AI_PLANE_CONCURRENCY"] ?? null,
      retrieveTopK: process.env["KNOWLEDGE_RETRIEVE_TOP_K"] ?? null,
      rerankTopK: process.env["KNOWLEDGE_RERANK_TOP_K"] ?? null,
      contextChunks: process.env["KNOWLEDGE_CONTEXT_CHUNKS"] ?? null,
      deadlineMs: process.env["KNOWLEDGE_DEADLINE_MS"] ?? null,
      synthesisReserveMs: process.env["KNOWLEDGE_SYNTHESIS_RESERVE_MS"] ?? null,
    },
  };
}

async function loadPilot(): Promise<void> {
  requireWriteConfig();
  assertFresh([FIXTURES_PATH, resolve(SESSION_DIR, "quality-run-metadata.json")]);
  await login();
  const admin = await adminId();
  const institutionIds: Record<string, string> = {};
  const institutionFixtures: Array<[string, string, string]> = [
    ["dukcapil", "Dukcapil Uji", "dukcapil-uji"],
    ["dpmptsp", "DPMPTSP Uji", "dpmptsp-uji"],
    ["instansi-terbatas-uji", "Instansi Terbatas Uji", "instansi-terbatas-uji"],
  ];
  for (const [alias, name, slug] of institutionFixtures) {
    institutionIds[alias] = await ensureInstitution(name, slug);
  }
  const connection = await database();
  const bootstrap = await connection.query<{ value: unknown }>(
    `select value from public.platform_bootstrap_state where key = 'seed'`,
  );
  const bootstrapValue: unknown = bootstrap.rows[0]?.value;
  const ppidInstitutionId =
    isRecord(bootstrapValue) && typeof bootstrapValue["institutionId"] === "string"
      ? bootstrapValue["institutionId"]
      : undefined;
  if (!ppidInstitutionId) throw new Error("Bootstrap institution missing");
  institutionIds["ppid"] = ppidInstitutionId;

  const started = Date.now();
  const documents: Record<string, StoredDocument> = {};
  for (const document of pilot.documents) {
    const spaceId = await spaceFor(document.space, institutionIds);
    const source = await ensureSource(document, institutionIds, spaceId);
    documents[document.id] = {
      ...document,
      spaceId,
      sourceId: source.sourceId,
      revisionId: source.revisionId,
      jobId: source.jobId,
      created: source.created,
    };
  }
  const indexWaitMs = await waitFor(
    async () => {
      for (const document of Object.values(documents)) {
        if (document.state !== "published") continue;
        const indexed = await connection.query<{
          indexed_revision_id: string | null;
          latest_revision_id: string | null;
        }>(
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

  const spaces: Record<string, string> = {};
  for (const alias of ["platform", "dukcapil", "dpmptsp", "ppid", "instansi-terbatas-uji"]) {
    spaces[alias] = await spaceFor(alias, institutionIds);
  }
  const manifests: Record<string, ManifestRow[]> = {};
  for (const [alias, spaceId] of Object.entries(spaces)) {
    manifests[alias] = await activeManifest(spaceId);
  }
  const problems: string[] = [];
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
    if (alias === "ppid" && rows.some((row) => row.source_id === documents["X2"]?.sourceId)) {
      problems.push("ppid manifest contains the unpublished draft X2");
    }
  }
  const allManifestSourceIds = new Set(
    Object.values(manifests).flatMap((rows) => rows.map((row) => row.source_id)),
  );
  const x2Document = documents["X2"];
  if (x2Document && allManifestSourceIds.has(x2Document.sourceId)) {
    problems.push("X2 draft leaked into an active manifest");
  }
  const x1Document = documents["X1"];
  if (
    !x1Document ||
    !manifests["instansi-terbatas-uji"]?.some((row) => row.source_id === x1Document.sourceId)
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
        .map((document): [string, string] => [document.id, document.sourceId]),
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
  await writeFile(FIXTURES_PATH, sanitizeEvidence(JSON.stringify(payload, null, 2)));
  await writeFile(
    resolve(SESSION_DIR, "quality-run-metadata.json"),
    sanitizeEvidence(JSON.stringify(metadata({ manifestChecks: payload.manifestChecks }), null, 2)),
  );
  console.log(
    JSON.stringify(
      { phase: "load", seriesId: SERIES_ID, fixtures: FIXTURES_PATH, spaces },
      null,
      2,
    ),
  );
}

interface RunError {
  code?: unknown;
  retryable?: unknown;
  message?: string | undefined;
}

async function runCase(
  testCase: { query: string },
  seed: number,
  baseUrl = BASE_URL,
): Promise<{
  seriesId: string;
  seed: number;
  conversationId: string;
  streamText: string;
  storedText: string;
  streamCitations: Citation[];
  storedCitations: Citation[];
  parity: { text: boolean; citations: boolean };
  firstTokenMs: number | null;
  totalMs: number;
  toolCalls: number;
  error: RunError | null;
}> {
  const jar = new CookieJar();
  const created = await fetch(`${baseUrl}/api/gov-agent/conversations`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
  });
  jar.capture(created);
  const viewParsed: unknown = await created.json();
  if (!created.ok) throw new Error(`conversation create failed: ${String(created.status)}`);
  const view = conversationSchema.parse(viewParsed);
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
        input: { type: "message", text: structuredClone(testCase.query), attachmentIds: [] },
      }),
    },
  );
  if (!response.ok)
    throw new Error(`turn failed: ${String(response.status)} ${await response.text()}`);
  if (!response.body) throw new Error("turn response body missing");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  let streamText = "";
  let firstTokenMs: number | null = null;
  const citations: Citation[] = [];
  let error: RunError | null = null;
  let toolCalls = 0;
  for (;;) {
    const { value = "", done } = await reader.read();
    pending += value;
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines.filter(Boolean)) {
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isRecord(event)) continue;
      if (event["type"] === "token") {
        if (firstTokenMs === null) firstTokenMs = Date.now() - started;
        streamText += typeof event["delta"] === "string" ? event["delta"] : String(event["delta"]);
      } else if (event["type"] === "citation") {
        citations.push(citationSchema.parse(event["citation"]));
      } else if (event["type"] === "tool_status" && event["status"] === "started") {
        toolCalls += 1;
      } else if (event["type"] === "error") {
        error = { code: event["code"], retryable: event["retryable"] };
      }
    }
    if (done) break;
  }
  const totalMs = Date.now() - started;
  const reloaded = reloadedSchema.parse(
    await jsonRequest(`/api/gov-agent/conversations/${view.conversationId}`, {
      method: "GET",
      jar,
      baseUrl,
    }),
  );
  const responses = (reloaded.messages ?? []).filter((message) => message.role === "assistant");
  const assistant = responses.at(-1);
  const storedText = assistant?.content ?? "";
  const storedCitations = assistant?.citations ?? [];
  const citationIdentity = (items: readonly Citation[]): string[] =>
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

function shuffle<T>(items: readonly T[], seedValue: number): T[] {
  let seed = seedValue;
  const random = (): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    const current = copy[index];
    const other = copy[swap];
    if (current !== undefined && other !== undefined) {
      copy[index] = other;
      copy[swap] = current;
    }
  }
  return copy;
}

interface BenchmarkResult {
  runId: string;
  seriesId: string;
  mode: string;
  cacheState: string;
  conversationId?: string;
  caseId: string;
  group?: string;
  expected?: string;
  query?: string;
  startedAt: string;
  repeat?: number;
  answer: string;
  streamText: string;
  citations: Citation[];
  parity: { text: boolean; citations: boolean };
  firstTokenMs: number | null;
  totalMs: number | null;
  toolCalls: number;
  error: RunError | null;
}

async function runBenchmark(): Promise<void> {
  const state = fixtureStateSchema.parse(parseJson(readFileSync(FIXTURES_PATH, "utf8")));
  if (state.seriesId && state.seriesId !== SERIES_ID) {
    throw new Error(`Fixture series ${state.seriesId} does not match ${SERIES_ID}`);
  }
  const resultsPath = resolve(SESSION_DIR, `results-${MODE_LABEL}.json`);
  assertFresh([resultsPath, resolve(SESSION_DIR, `cases-${MODE_LABEL}.ndjson`)]);
  const cases = shuffle(pilot.cases, SEED);
  const casesArg = args.get("cases");
  const selected = casesArg ? new Set(casesArg.split(",")) : null;
  const results: BenchmarkResult[] = [];
  for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
    for (const testCase of cases) {
      if (selected && !selected.has(testCase.id)) continue;
      const startedAt = new Date().toISOString();
      try {
        const answer = await runCase(testCase, SEED);
        results.push({
          runId: `${SERIES_ID}-${testCase.id}-${String(repeat)}`,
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
        console.log(`${testCase.id} repeat=${String(repeat)} ms=${String(answer.totalMs)}`);
      } catch (error) {
        results.push({
          runId: `${SERIES_ID}-${testCase.id}-${String(repeat)}`,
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
        console.error(
          JSON.stringify({ event: "case_failed", id: testCase.id, error: String(error) }),
        );
      }
    }
  }
  await writeFile(resultsPath, sanitizeEvidence(JSON.stringify(results, null, 2)));
  await writeFile(
    resolve(SESSION_DIR, `cases-${MODE_LABEL}.ndjson`),
    sanitizeEvidence(`${results.map((result) => JSON.stringify(result)).join("\n")}\n`),
  );
  const metadataPath = resolve(SESSION_DIR, "quality-run-metadata.json");
  let previous: string | undefined;
  try {
    previous = readFileSync(metadataPath, "utf8");
  } catch (error) {
    if (!(
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    )) {
      throw error;
    }
  }
  let metadataPayload: Record<string, unknown>;
  if (previous === undefined) {
    metadataPayload = metadata();
  } else {
    const previousParsed: unknown = parseJson(previous);
    if (!isRecord(previousParsed)) throw new Error(`Invalid metadata ${metadataPath}`);
    metadataPayload = { ...previousParsed, run: metadata() };
  }
  await writeFile(metadataPath, sanitizeEvidence(JSON.stringify(metadataPayload, null, 2)));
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

interface EmptyResult {
  runId: string;
  seriesId: string;
  mode: string;
  cacheState: string;
  caseId: string;
  group?: string;
  expected: string;
  query: string;
  startedAt: string;
  repeat?: number;
  citations: Citation[];
  forbiddenHits: string[];
  answer: string;
  streamText: string;
  parity: { text: boolean; citations: boolean };
  firstTokenMs?: number | null;
  totalMs?: number | null;
  toolCalls?: number;
  error: RunError | null;
}

async function runEmpty(): Promise<void> {
  const resultsPath = resolve(SESSION_DIR, "results-empty.json");
  assertFresh([resultsPath, resolve(SESSION_DIR, "summary-empty.json")]);
  const results: EmptyResult[] = [];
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
  const citations = results.reduce((sum, result) => sum + result.citations.length, 0);
  const summary = {
    empty: {
      samples: results.length,
      zeroCitations: results.filter((result) => result.citations.length === 0).length,
      totalCitations: citations,
      forbiddenHits: results.filter((result) => result.forbiddenHits.length > 0).length,
      technicalErrors: results.filter((result) => result.error).length,
      responseSuccess: results.filter((result) => !result.error).length,
      isolationCompliant: results.filter(
        (result) => result.citations.length === 0 && result.forbiddenHits.length === 0,
      ).length,
    },
  };
  await writeFile(resultsPath, sanitizeEvidence(JSON.stringify(results, null, 2)));
  await writeFile(
    resolve(SESSION_DIR, "summary-empty.json"),
    sanitizeEvidence(JSON.stringify(summary, null, 2)),
  );
  console.log(JSON.stringify(summary, null, 2));
}

function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index] ?? null;
}

interface LoadWarmup {
  caseId: string;
  totalMs: number;
  firstTokenMs: number | null;
  citations: number;
  parity: { text: boolean; citations: boolean };
  error: RunError | null;
}

interface LoadResult {
  caseId: string;
  totalMs: number | null;
  firstTokenMs: number | null;
  citations: number;
  parity: { text: boolean; citations: boolean };
  error: RunError | null;
}

function errorText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return "";
}

interface LoadSummary {
  mode: string;
  concurrency: number;
  samples: number;
  timeouts: number;
  capacityRejections: number;
  errors: number;
  parityFailures: number;
  timeToFirstTextP50Ms: number | null;
  timeToFirstTextP95Ms: number | null;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
}

async function runLoadTest(): Promise<void> {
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
  const summary: Record<number, LoadSummary> = {};
  const warmup: LoadWarmup[] = [];
  for (let index = 0; index < WARMUP; index += 1) {
    const caseId = mix[index % mix.length] ?? "";
    const testCase = pilot.cases.find((item) => item.id === caseId);
    if (!testCase) throw new Error(`Unknown case ${caseId}`);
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
    const results: LoadResult[] = [];
    let cursor = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= samples) return;
        const caseId = mix[index % mix.length] ?? "";
        const testCase = pilot.cases.find((item) => item.id === caseId);
        try {
          if (!testCase) throw new Error(`Unknown case ${caseId}`);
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
            caseId: testCase?.id ?? caseId,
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
    const latencies = results
      .map((item) => item.totalMs)
      .filter((value): value is number => value !== null);
    summary[concurrency] = {
      mode: MODE_LABEL,
      concurrency,
      samples: results.length,
      timeouts: results.filter((item) =>
        /timeout/i.test(errorText(item.error?.code ?? item.error?.message)),
      ).length,
      capacityRejections: results.filter((item) =>
        /OVERLOAD|CAPACITY/i.test(errorText(item.error?.code)),
      ).length,
      errors: results.filter((item) => item.error).length,
      parityFailures: results.filter((item) => !item.parity.text || !item.parity.citations).length,
      timeToFirstTextP50Ms: percentile(
        results.map((item) => item.firstTokenMs).filter((value): value is number => value !== null),
        50,
      ),
      timeToFirstTextP95Ms: percentile(
        results.map((item) => item.firstTokenMs).filter((value): value is number => value !== null),
        95,
      ),
      latencyP50Ms: percentile(latencies, 50),
      latencyP95Ms: percentile(latencies, 95),
    };
    const concurrencySummary = summary[concurrency];
    console.log(JSON.stringify(concurrencySummary));
  }
  await writeFile(
    resolve(SESSION_DIR, "load-series.json"),
    sanitizeEvidence(JSON.stringify(summary, null, 2)),
  );
  await writeFile(
    resolve(SESSION_DIR, "load-series-metadata.json"),
    sanitizeEvidence(
      JSON.stringify(
        { samples, warmupCount: WARMUP, seriesId: SERIES_ID, mode: MODE_LABEL, warmup },
        null,
        2,
      ),
    ),
  );
  console.log(JSON.stringify(summary, null, 2));
}

interface FiveSourceRun {
  repeat: number;
  conversationId: string;
  readyAt: string;
  totalMs: number;
  firstTokenMs: number | null;
  citations: number;
  fixtureIds: string[];
  missing: string[];
  passed: boolean;
  parity: { text: boolean; citations: boolean };
  error: RunError | null;
  answer: string;
}

async function runFiveSource(): Promise<void> {
  requireWriteConfig();
  const state: FixtureState = fixtureStateSchema.parse(
    parseJson(readFileSync(FIXTURES_PATH, "utf8")),
  );
  await login();
  const admin = await adminId();
  const institutionId = await ensureInstitution("Dinkes Uji", "dinkes-uji");
  const spaceId = await spaceFor("dinkes", { "dinkes-uji": institutionId, dinkes: institutionId });
  const document: PilotDocument = {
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
      ).query<{
        indexed_revision_id: string | null;
        latest_revision_id: string | null;
      }>(
        `select indexed_revision_id, latest_revision_id from public.knowledge_sources where id = $1`,
        [source.sourceId],
      );
      const row = indexed.rows[0];
      if (!row) return false;
      return row.indexed_revision_id === row.latest_revision_id;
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
  if (manifest.length !== 1 || manifest[0]?.source_id !== source.sourceId) {
    throw new Error(`Fifth space manifest invalid: ${JSON.stringify(manifest)}`);
  }
  state.documents["N1"] = {
    ...document,
    spaceId,
    sourceId: source.sourceId,
    revisionId: source.revisionId,
    created: source.created,
  };
  state.spaces["dinkes"] = spaceId;
  state.manifests["dinkes"] = manifest;
  await writeFile(FIXTURES_PATH, sanitizeEvidence(JSON.stringify(state, null, 2)));

  const fixtureBySource = new Map(
    Object.values(state.documents).map((item) => [item.sourceId, item.id]),
  );
  const testCase = {
    id: "FIVE",
    query:
      "Saya ingin pindah domisili; mengurus izin reklame reguler; mencari arsip laporan reklame PPID; melacak pengajuan di portal; dan mengurus izin tenaga kesehatan.",
  };
  const repeats = Number(args.get("repeats") ?? 3);
  const runs: FiveSourceRun[] = [];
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
      `FIVE-${String(repeat)} pass=${String(runs.at(-1)?.passed)} fixtures=${fixtures.join(",")} ms=${String(answer.totalMs)}`,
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
  await writeFile(
    resolve(SESSION_DIR, "five-source.json"),
    sanitizeEvidence(JSON.stringify(summary, null, 2)),
  );
  console.log(JSON.stringify(summary, null, 2));
}

async function main(): Promise<void> {
  if (
    PHASE !== "load" &&
    PHASE !== "run" &&
    PHASE !== "empty" &&
    PHASE !== "loadtest" &&
    PHASE !== "five-source"
  ) {
    throw new Error(`Unknown phase ${PHASE}`);
  }
  if (PHASE !== "load" && PHASE !== "empty" && !existsSync(FIXTURES_PATH)) {
    throw new Error(`Missing fixture map ${FIXTURES_PATH}; run --phase load first`);
  }
  await mkdir(SESSION_DIR, { recursive: true });
  if (PHASE === "load") await loadPilot();
  else if (PHASE === "run") await runBenchmark();
  else if (PHASE === "empty") await runEmpty();
  else if (PHASE === "loadtest") await runLoadTest();
  else await runFiveSource();
  if (db) await db.end();
}

void main().catch(async (error: unknown) => {
  if (db) await db.end().catch(() => undefined);
  console.error(error);
  process.exitCode = 1;
});
