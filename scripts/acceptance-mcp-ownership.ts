import { sanitizeEvidence } from "./lib/evidence.ts";
import { stringifyJson } from "./lib/json.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { createServer as createTcpServer, type Server as TcpServer } from "node:net";
import pg from "pg";
import { API_BASE, APP_ORIGIN, PLATFORM_DB, env } from "./lib/acceptance-env.ts";
import { loadChromium } from "./lib/playwright-runtime.ts";

type JsonRecord = Record<string, unknown>;
type Guard<T> = (value: unknown) => value is T;
type Credentials = { email: string; password: string | undefined };
type RequestInitLike = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};
type ApiClient = {
  request(path: string, init?: RequestInitLike): Promise<Response>;
  readonly cookie: string;
};
type CheckEntry = { id: string; name: string; ok: boolean; detail: unknown; at: string };
type InstitutionRow = { id: string; slug: string; name: string; status: string };
type Owner = JsonRecord & { institutionSlug: string; institutionId: string };
type Publication = JsonRecord & {
  isPublished: boolean;
  publishedRevision?: number | null;
};
type ConnectionSummary = JsonRecord & {
  id: string;
  name: string;
  endpoint: string;
  discoveryRevision: number;
  owner: Owner;
};
type ConnectionDetail = ConnectionSummary & { publication: Publication };
type ToolEntry = { id: string; name: string };
type SkillEntry = { id: string; name: string; uri: string; digest: string };
type DetailResult = {
  connection: ConnectionDetail;
  tools: ToolEntry[];
  skills: SkillEntry[];
};
type DiscoveryResult = JsonRecord & { revision: number };
type PublishResult = {
  connection: { publication: { publishedRevision: number } };
};
type CollectionResponse = { items: ConnectionSummary[] };
type Identified = { id: string };
type ConversationResponse = { conversationId: string };
type CitizenConversation = { id: string; api: ApiClient; cookie: string };
type ServiceEntry = { id: string; institution?: string };
type Counters = { a: number; b: number };
type ToolTestResult = { status: string };
type FixtureChild = ReturnType<typeof spawn>;
type FixtureRuntime = {
  child: FixtureChild;
  portA: number;
  portB: number;
  editPort: number;
  concurrentPort: number;
};
type BrowserEvidence = {
  label?: string;
  path?: string;
  file?: string;
  title?: string;
  error?: string;
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isOwner(value: unknown): value is Owner {
  return (
    isRecord(value) &&
    typeof value["institutionSlug"] === "string" &&
    typeof value["institutionId"] === "string"
  );
}

function isPublication(value: unknown): value is Publication {
  if (!isRecord(value) || typeof value["isPublished"] !== "boolean") return false;
  const revision = value["publishedRevision"];
  return revision === undefined || revision === null || typeof revision === "number";
}

function isConnectionSummary(value: unknown): value is ConnectionSummary {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["name"] === "string" &&
    typeof value["endpoint"] === "string" &&
    typeof value["discoveryRevision"] === "number" &&
    isOwner(value["owner"])
  );
}

function isConnectionDetail(value: unknown): value is ConnectionDetail {
  if (!isRecord(value) || !isConnectionSummary(value)) return false;
  return isPublication(value["publication"]);
}

function isCollectionResponse(value: unknown): value is CollectionResponse {
  if (!isRecord(value)) return false;
  const items = value["items"];
  return isUnknownArray(items) && items.every(isConnectionSummary);
}

function isDiscoveryResult(value: unknown): value is DiscoveryResult {
  return isRecord(value) && typeof value["revision"] === "number";
}

function isPublishResult(value: unknown): value is PublishResult {
  if (!isRecord(value)) return false;
  const connection = value["connection"];
  if (!isRecord(connection)) return false;
  const publication = connection["publication"];
  return isRecord(publication) && typeof publication["publishedRevision"] === "number";
}

function isToolEntry(value: unknown): value is ToolEntry {
  return isRecord(value) && typeof value["id"] === "string" && typeof value["name"] === "string";
}

function isSkillEntry(value: unknown): value is SkillEntry {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["name"] === "string" &&
    typeof value["uri"] === "string" &&
    typeof value["digest"] === "string"
  );
}

function isDetailResult(value: unknown): value is DetailResult {
  if (!isRecord(value) || !isConnectionDetail(value["connection"])) return false;
  const tools = value["tools"];
  const skills = value["skills"];
  return (
    isUnknownArray(tools) &&
    tools.every(isToolEntry) &&
    isUnknownArray(skills) &&
    skills.every(isSkillEntry)
  );
}

function isIdentified(value: unknown): value is Identified {
  return isRecord(value) && typeof value["id"] === "string";
}

function isConversationResponse(value: unknown): value is ConversationResponse {
  return isRecord(value) && typeof value["conversationId"] === "string";
}

function isServiceEntry(value: unknown): value is ServiceEntry {
  if (!isRecord(value) || typeof value["id"] !== "string") return false;
  const institution = value["institution"];
  return institution === undefined || institution === null || typeof institution === "string";
}

function isServiceEntries(value: unknown): value is ServiceEntry[] {
  return isUnknownArray(value) && value.every(isServiceEntry);
}

function isCounters(value: unknown): value is Counters {
  return isRecord(value) && typeof value["a"] === "number" && typeof value["b"] === "number";
}

function isToolTestResult(value: unknown): value is ToolTestResult {
  return isRecord(value) && typeof value["status"] === "string";
}

function requireValue<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw new Error(message);
  return value;
}

function firstRow<T>(rows: T[], message: string): T {
  const row = rows[0];
  if (row === undefined) throw new Error(message);
  return row;
}

function errorField(value: unknown): unknown {
  return isRecord(value) ? value["error"] : undefined;
}

async function jsonBodyOrEmpty(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function connectionIdFromBody(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const connection = value["connection"];
  if (isRecord(connection) && typeof connection["id"] === "string") return connection["id"];
  return typeof value["id"] === "string" ? value["id"] : null;
}

function extractConnection(value: JsonRecord): Identified {
  const nested = value["connection"];
  if (nested !== undefined && nested !== null) {
    if (isIdentified(nested)) return nested;
    throw new Error("create: invalid connection");
  }
  if (isIdentified(value)) return value;
  throw new Error("create: invalid connection");
}

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}test-results/evidence/mcp-ownership-2026-12-14`;
mkdirSync(EVIDENCE, { recursive: true });

const FIXTURE_START_TIMEOUT_MS = 15_000;
const FIXTURE_START_ATTEMPTS = 4;
const FIXTURE_BIND_ERROR_PREFIX = "FIXTURE_BIND_ERROR ";

class FixtureStartupError extends Error {
  readonly bindConflict: boolean;

  constructor(message: string, bindConflict: boolean) {
    super(message);
    this.name = "FixtureStartupError";
    this.bindConflict = bindConflict;
  }
}

function stopFixtureProcess(child: FixtureChild): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
}

function fixtureUrl(port: number, pathname: string): string {
  return `http://127.0.0.1:${String(port)}${pathname}`;
}

function dockerEndpoint(port: number): string {
  return `http://host.docker.internal:${String(port)}/mcp`;
}

function stderrHasBindConflict(stderr: string): boolean {
  const markerIndex = stderr.lastIndexOf(FIXTURE_BIND_ERROR_PREFIX);
  if (markerIndex < 0) return false;
  const markerLine = stderr
    .slice(markerIndex + FIXTURE_BIND_ERROR_PREFIX.length)
    .split(/\r?\n/, 1)[0];
  if (markerLine === undefined) return false;
  try {
    const parsed: unknown = JSON.parse(markerLine.trim());
    return isRecord(parsed) && parsed["code"] === "EADDRINUSE";
  } catch {
    return false;
  }
}

async function reserveFixturePorts(count: number): Promise<number[]> {
  const servers: TcpServer[] = [];
  try {
    for (let index = 0; index < count; index += 1) {
      const server = createTcpServer();
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          server.off("listening", onListening);
          reject(error);
        };
        const onListening = (): void => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(0, "0.0.0.0");
      });
      servers.push(server);
    }
    const ports = servers.map((server) => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        throw new Error("Fixture port reservation returned no TCP address");
      }
      return address.port;
    });
    if (new Set(ports).size !== count) {
      throw new Error("Fixture port reservation returned duplicate ports");
    }
    return ports;
  } finally {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => {
              resolve();
            });
          }),
      ),
    );
  }
}

async function fetchFixtureCounts(port: number, signal?: AbortSignal): Promise<Counters> {
  const url = fixtureUrl(port, "/__counts");
  const response = await fetch(url, signal ? { signal } : {});
  if (!response.ok) {
    throw new Error(`${url}: status ${String(response.status)}`);
  }
  const body: unknown = await response.json();
  if (!isCounters(body)) throw new Error(`${url}: invalid counters`);
  return body;
}

async function waitForFixtureReady(
  child: FixtureChild,
  portA: number,
  portB: number,
): Promise<void> {
  let stderr = "";
  const onStderr = (chunk: Buffer | string): void => {
    stderr = `${stderr}${String(chunk)}`.slice(-8192);
  };
  child.stderr?.on("data", onStderr);

  let closed: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  let spawnError: Error | null = null;
  let activeAbort: AbortController | null = null;
  let wake: (() => void) | null = null;
  const notify = (): void => {
    activeAbort?.abort();
    const current = wake;
    wake = null;
    current?.();
  };
  const onError = (error: Error): void => {
    spawnError = error;
    notify();
  };
  const onExit = (): void => {
    notify();
  };
  const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
    closed = { code, signal };
    notify();
  };
  const failure = (): FixtureStartupError | null => {
    if (spawnError) {
      return new FixtureStartupError(`fixture spawn error: ${spawnError.message}`, false);
    }
    if (closed) {
      const detail = stderr.trim();
      const bindConflict = stderrHasBindConflict(stderr);
      return new FixtureStartupError(
        `fixture exited before ready (code=${String(closed.code)}, signal=${String(closed.signal)})${detail ? `: ${detail}` : ""}`,
        bindConflict,
      );
    }
    return null;
  };
  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        wake = null;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  child.once("error", onError);
  child.once("exit", onExit);
  child.once("close", onClose);
  try {
    const deadline = performance.now() + FIXTURE_START_TIMEOUT_MS;
    let delayMs = 50;
    for (;;) {
      const failed = failure();
      if (failed) throw failed;
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        const detail = stderr.trim();
        throw new FixtureStartupError(
          `fixture did not become ready within ${String(FIXTURE_START_TIMEOUT_MS)}ms on ports ${String(portA)}/${String(portB)}${detail ? `: ${detail}` : ""}`,
          false,
        );
      }
      const controller = new AbortController();
      activeAbort = controller;
      const requestTimer = setTimeout(
        () => {
          controller.abort();
        },
        Math.min(1000, remaining),
      );
      try {
        await Promise.all([
          fetchFixtureCounts(portA, controller.signal),
          fetchFixtureCounts(portB, controller.signal),
        ]);
        return;
      } catch {
        const failedAfterPoll = failure();
        if (failedAfterPoll) throw failedAfterPoll;
      } finally {
        clearTimeout(requestTimer);
        controller.abort();
        if (activeAbort === controller) activeAbort = null;
      }
      const remainingAfterPoll = deadline - performance.now();
      if (remainingAfterPoll <= 0) continue;
      await pause(Math.min(delayMs, remainingAfterPoll));
      delayMs = Math.min(Math.ceil(delayMs * 1.5), 250);
    }
  } finally {
    child.off("error", onError);
    child.off("exit", onExit);
    child.off("close", onClose);
    child.stderr?.off("data", onStderr);
    activeAbort?.abort();
  }
}

async function ensureFixtures(): Promise<FixtureRuntime> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= FIXTURE_START_ATTEMPTS; attempt += 1) {
    const ports = await reserveFixturePorts(4);
    const [portA, portB, editPort, concurrentPort] = ports;
    if (
      portA === undefined ||
      portB === undefined ||
      editPort === undefined ||
      concurrentPort === undefined
    ) {
      throw new Error("Fixture port reservation returned fewer than four ports");
    }
    const child = spawn(
      process.execPath,
      [
        `${ROOT}scripts/mcp-ownership-fixtures.ts`,
        "--port-a",
        String(portA),
        "--port-b",
        String(portB),
      ],
      {
        stdio: ["ignore", "ignore", "pipe"],
        env: {
          ...process.env,
          MCP_FIXTURE_PORT_A: String(portA),
          MCP_FIXTURE_PORT_B: String(portB),
        },
      },
    );
    let started = false;
    try {
      await waitForFixtureReady(child, portA, portB);
      started = true;
      return { child, portA, portB, editPort, concurrentPort };
    } catch (error) {
      lastError = error;
      const retryable =
        error instanceof FixtureStartupError &&
        error.bindConflict &&
        attempt < FIXTURE_START_ATTEMPTS;
      if (!retryable) throw error;
      console.warn(
        `Fixture bind conflict on attempt ${String(attempt)}/${String(FIXTURE_START_ATTEMPTS)}; retrying with fresh ports`,
      );
    } finally {
      if (!started) stopFixtureProcess(child);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("MCP fixture servers did not start");
}

const fixture = await ensureFixtures();

const ADMIN: Credentials = {
  email: env["BOOTSTRAP_ADMIN_EMAIL"] || "admin@govagent.local",
  password: env["BOOTSTRAP_ADMIN_PASSWORD"],
};
const DUKCAPIL: Credentials = {
  email: env["DUKCAPIL_ADMIN_EMAIL"] || "admin.dukcapil@govagent.local",
  password: env["DUKCAPIL_ADMIN_PASSWORD"],
};
const DPMPTSP: Credentials = {
  email: env["DPMPTSP_ADMIN_EMAIL"] || "admin.dpmptsp@govagent.local",
  password: env["DPMPTSP_ADMIN_PASSWORD"],
};

const checks: CheckEntry[] = [];
function record(id: string, name: string, ok: boolean, detail: unknown = null): void {
  checks.push({ id, name, ok, detail, at: new Date().toISOString() });
  console.log(
    `${ok ? "PASS" : "FAIL"} ${id} ${name}${detail ? ` — ${stringifyJson(detail)}` : ""}`,
  );
  if (!ok) throw new Error(`${id}_FAILED: ${name}`);
}

function client(): ApiClient {
  let cookie = "";
  return {
    async request(path: string, init: RequestInitLike = {}): Promise<Response> {
      const headers: Record<string, string> = {
        Origin: APP_ORIGIN,
        ...(init.headers ?? {}),
      };
      if (cookie) headers["Cookie"] = cookie;
      const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
      for (const entry of response.headers.getSetCookie()) {
        const [pair = ""] = entry.split(";");
        const [name = "", ...rest] = pair.split("=");
        if (name.includes("session") || name === "gov-agent" || name === "__Host-gov-agent") {
          cookie = `${name}=${rest.join("=")}`;
        }
      }
      return response;
    },
    get cookie(): string {
      return cookie;
    },
  };
}

async function login(credentials: Credentials): Promise<ApiClient> {
  const api = client();
  const response = await api.request("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: stringifyJson(credentials),
  });
  if (!response.ok) throw new Error(`login ${credentials.email} ${String(response.status)}`);
  return api;
}

async function json<T>(response: Response, label: string, guard: Guard<T>): Promise<T> {
  if (!response.ok) {
    throw new Error(`${label} ${String(response.status)} ${await response.text()}`);
  }
  const body: unknown = await response.json();
  if (!guard(body)) throw new Error(`${label}: invalid response`);
  return body;
}

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${String(PLATFORM_DB.port)}/${PLATFORM_DB.database}`,
});
try {
  await db.connect();
} catch (error) {
  stopFixtureProcess(fixture.child);
  throw error;
}

async function institutionsById(): Promise<Map<string, InstitutionRow>> {
  const rows = await db.query<InstitutionRow>(
    `select id, slug::text as slug, name, status::text as status from public.institutions order by slug`,
  );
  const entries: Array<[string, InstitutionRow]> = rows.rows.map((row) => [row.slug, row]);
  return new Map(entries);
}

async function collection(
  api: ApiClient,
  base: string,
  institutionId: string | null,
): Promise<ConnectionSummary[]> {
  const params = new URLSearchParams();
  if (institutionId) params.set("owner", institutionId);
  params.set("mode", "numbered");
  params.set("page", "1");
  params.set("pageSize", "100");
  const response = await api.request(`${base}/collection?${params}`);
  return (await json(response, "collection", isCollectionResponse)).items;
}

async function createOwned(
  api: ApiClient,
  base: string,
  input: Record<string, unknown>,
): Promise<Identified> {
  const response = await api.request(`${base}/connections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: stringifyJson(input),
  });
  const body = await json(response, "create", isRecord);
  return extractConnection(body);
}

async function discover(
  api: ApiClient,
  base: string,
  connectionId: string,
): Promise<DiscoveryResult> {
  return json(
    await api.request(`${base}/connections/${connectionId}/discover`, { method: "POST" }),
    "discover",
    isDiscoveryResult,
  );
}

async function publish(
  api: ApiClient,
  base: string,
  connectionId: string,
  revision: number,
): Promise<PublishResult> {
  return json(
    await api.request(`${base}/connections/${connectionId}/publication`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ published: true, expectedDiscoveryRevision: revision }),
    }),
    "publish",
    isPublishResult,
  );
}

async function withdraw(
  api: ApiClient,
  base: string,
  connectionId: string,
  revision: number,
): Promise<JsonRecord> {
  return json(
    await api.request(`${base}/connections/${connectionId}/publication`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ published: false, expectedDiscoveryRevision: revision }),
    }),
    "withdraw",
    isRecord,
  );
}

async function detail(api: ApiClient, base: string, connectionId: string): Promise<DetailResult> {
  return json(await api.request(`${base}/connections/${connectionId}`), "detail", isDetailResult);
}

async function remove(
  api: ApiClient,
  base: string,
  connectionId: string,
): Promise<{ status: number }> {
  const response = await api.request(`${base}/connections/${connectionId}`, { method: "DELETE" });
  return { status: response.status };
}

const createdConversations: string[] = [];
async function citizenConversation(): Promise<CitizenConversation> {
  const api = client();
  const created = await json(
    await api.request("/gov-agent/conversations", { method: "POST" }),
    "conversation",
    isConversationResponse,
  );
  createdConversations.push(created.conversationId);
  const cookie = api.cookie;
  return { id: created.conversationId, api, cookie };
}

async function serviceSearch(
  conversation: CitizenConversation,
  query: string,
): Promise<ServiceEntry[]> {
  return json(
    await conversation.api.request(
      `/gov-agent/conversations/${conversation.id}/services?query=${encodeURIComponent(query)}`,
    ),
    "search",
    isServiceEntries,
  );
}

async function counters(): Promise<Counters> {
  const [a, b] = await Promise.all([
    fetchFixtureCounts(fixture.portA),
    fetchFixtureCounts(fixture.portB),
  ]);
  return { a: a.a, b: b.b };
}
async function resetCounters(): Promise<void> {
  const responses = await Promise.all([
    fetch(fixtureUrl(fixture.portA, "/__reset"), { method: "POST" }),
    fetch(fixtureUrl(fixture.portB, "/__reset"), { method: "POST" }),
  ]);
  for (const response of responses) {
    if (!response.ok) {
      throw new Error(`fixture reset failed: ${String(response.status)}`);
    }
  }
}

async function deleteCreatedConversations(): Promise<void> {
  if (createdConversations.length === 0) return;
  const ids = [...new Set(createdConversations)];
  await db.query(
    `delete from public.agent_service_offers where conversation_id = any($1::uuid[])`,
    [ids],
  );
  await db.query(
    `delete from public.agent_service_sessions where conversation_id = any($1::uuid[])`,
    [ids],
  );
  await db.query(`delete from public.agent_conversations where id = any($1::uuid[])`, [ids]);
  createdConversations.length = 0;
}

const created: Array<[string, string]> = [];
let cleanupClient: ApiClient | null = null;
const startedAt = new Date().toISOString();
const browserEvidence: BrowserEvidence[] = [];

try {
  const admin = await login(ADMIN);
  const dukcapil = await login(DUKCAPIL);
  cleanupClient = dukcapil;
  const dpmptsp = await login(DPMPTSP);
  const institutions = await institutionsById();
  const ppidInstitution = institutions.get("ppid");
  const dukcapilInstitution = institutions.get("dukcapil");
  const dpmptspInstitution = institutions.get("dpmptsp");
  record(
    "A01",
    "Tiga pemilik instansi aktif ditemukan",
    Boolean(ppidInstitution && dukcapilInstitution && dpmptspInstitution),
    {
      ppid: ppidInstitution?.id,
      dukcapil: dukcapilInstitution?.id,
      dpmptsp: dpmptspInstitution?.id,
    },
  );
  if (!ppidInstitution || !dukcapilInstitution || !dpmptspInstitution) {
    throw new Error("Institusi wajib tidak ditemukan");
  }

  const all = await collection(admin, "/platform/mcp", null);
  const ppidRows = all.filter((row) => row.owner.institutionSlug === "ppid");
  const ppidIdentities = new Set(
    ppidRows.map((row) => row.endpoint.replace(/^https?:\/\//, "").replace(/\/$/, "")),
  );
  record(
    "A01",
    "Seed dua kali tidak menduplikasi PPID",
    ppidRows.length === 1 && ppidIdentities.size === 1,
    { count: ppidRows.length, identities: [...ppidIdentities] },
  );
  record(
    "A01",
    "Seed standar menghasilkan tepat satu koneksi Dukcapil",
    all.filter((row) => row.owner.institutionSlug === "dukcapil").length === 1,
    {
      connections: all
        .filter((row) => row.owner.institutionSlug === "dukcapil")
        .map((row) => ({ id: row.id, name: row.name, revision: row.discoveryRevision })),
    },
  );
  const seededDukcapil = all.find((row) => row.owner.institutionSlug === "dukcapil");

  const dukcapilWorkspaceBase = "/workspaces/dukcapil/mcp";
  const dukcapilRows = await collection(dukcapil, dukcapilWorkspaceBase, dukcapilInstitution.id);
  record(
    "A03",
    "Admin Dukcapil melihat tepat satu koneksi Dukcapil dengan ID yang sama",
    dukcapilRows.length === 1 &&
      seededDukcapil?.name === "Dukcapil" &&
      dukcapilRows[0]?.id === seededDukcapil.id &&
      dukcapilRows[0].owner.institutionId === dukcapilInstitution.id,
    {
      platformId: seededDukcapil?.id ?? null,
      workspaceId: dukcapilRows[0]?.id ?? null,
      names: dukcapilRows.map((row) => row.name),
    },
  );
  record(
    "A03",
    "Admin Dukcapil tidak melihat koneksi PPID",
    dukcapilRows.every((row) => row.owner.institutionSlug !== "ppid"),
  );

  const ppidConnection = requireValue(
    all.find((row) => row.owner.institutionSlug === "ppid"),
    "ppid connection missing",
  );
  const crossDetail = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${ppidConnection.id}`,
  );
  record("A06", "B tidak bisa membaca detail koneksi A", crossDetail.status === 404, {
    status: crossDetail.status,
  });
  const crossDiscover = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${ppidConnection.id}/discover`,
    { method: "POST" },
  );
  record("A06", "B tidak bisa menjalankan discovery koneksi A", crossDiscover.status === 404);
  const crossWithdraw = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${ppidConnection.id}/publication`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ published: false, expectedDiscoveryRevision: 1 }),
    },
  );
  record("A06", "B tidak bisa mengubah publikasi koneksi A", crossWithdraw.status === 404);
  const crossDelete = await remove(dukcapil, dukcapilWorkspaceBase, ppidConnection.id);
  record("A06", "B tidak bisa menghapus koneksi A", crossDelete.status === 404);

  const endpointConflictResponse = await dpmptsp.request("/workspaces/dpmptsp/mcp/connections", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: stringifyJson({
      name: "Alias endpoint Dukcapil",
      endpoint: "http://dukcapil-mcp-server:8101/mcp",
      authType: "bearer_token",
      bearerToken: env["DUKCAPIL_ADAPTER_BEARER_TOKEN"] || env["DUKCAPIL_MCP_ACCESS_TOKEN"],
    }),
  });
  const endpointConflictBody = await jsonBodyOrEmpty(endpointConflictResponse);
  const endpointConflict = {
    status: endpointConflictResponse.status,
    error: errorField(endpointConflictBody),
  };
  record(
    "A04",
    "Endpoint instansi lain ditolak sebagai endpoint terdaftar",
    endpointConflict.status === 409 && endpointConflict.error === "MCP_ENDPOINT_ALREADY_REGISTERED",
    endpointConflict,
  );

  const sameOwnerConflictResponse = await dukcapil.request(`${dukcapilWorkspaceBase}/connections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: stringifyJson({
      name: `Duplikat Dukcapil ${String(Date.now())}`,
      endpoint: "http://DUKCAPIL-MCP-SERVER:8101/mcp?source=acceptance",
      authType: "bearer_token",
      bearerToken: env["DUKCAPIL_ADAPTER_BEARER_TOKEN"] || env["DUKCAPIL_MCP_ACCESS_TOKEN"],
    }),
  });
  const sameOwnerConflictBody = await jsonBodyOrEmpty(sameOwnerConflictResponse);
  record(
    "A04",
    "Endpoint setara milik instansi yang sama ditolak",
    sameOwnerConflictResponse.status === 409 &&
      errorField(sameOwnerConflictBody) === "MCP_ENDPOINT_ALREADY_REGISTERED",
    { status: sameOwnerConflictResponse.status, error: errorField(sameOwnerConflictBody) },
  );

  const nameConflictResponse = await dukcapil.request(`${dukcapilWorkspaceBase}/connections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: stringifyJson({
      name: "dukcapil",
      endpoint: dockerEndpoint(fixture.portB),
      authType: "none",
    }),
  });
  const nameConflictBody = await jsonBodyOrEmpty(nameConflictResponse);
  const nameConflict = { status: nameConflictResponse.status, error: errorField(nameConflictBody) };
  record(
    "A04",
    "Nama beda kapital pada instansi sama ditolak",
    nameConflict.status === 409 && nameConflict.error === "MCP_CONNECTION_NAME_CONFLICT",
    nameConflict,
  );

  const editableName = `Fixture Edit ${String(Date.now())}`;
  const editableConnection = await createOwned(dukcapil, dukcapilWorkspaceBase, {
    name: editableName,
    endpoint: dockerEndpoint(fixture.editPort),
    authType: "none",
  });
  created.push(["dukcapil", editableConnection.id]);
  const editResponse = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${editableConnection.id}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({
        name: `${editableName} Diperbarui`,
        endpoint: `http://HOST.DOCKER.INTERNAL:${String(fixture.editPort)}/mcp?source=edit`,
        authType: "none",
        referenceAdapter: false,
      }),
    },
  );
  record("A04", "Mengedit koneksi sendiri dengan endpoint setara tetap berhasil", editResponse.ok, {
    status: editResponse.status,
  });
  await remove(dukcapil, dukcapilWorkspaceBase, editableConnection.id).catch(() => undefined);
  const editableIndex = created.findIndex(([, id]) => id === editableConnection.id);
  if (editableIndex >= 0) created.splice(editableIndex, 1);

  const concurrentEndpoint = dockerEndpoint(fixture.concurrentPort);
  const concurrentPrefix = `Serentak ${String(Date.now())}`;
  const concurrentResponses = await Promise.all(
    ["A", "B"].map((suffix) =>
      dukcapil.request(`${dukcapilWorkspaceBase}/connections`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: stringifyJson({
          name: `${concurrentPrefix} ${suffix}`,
          endpoint: concurrentEndpoint,
          authType: "none",
        }),
      }),
    ),
  );
  const concurrentSuccess = concurrentResponses.filter((response) => response.ok);
  const concurrentConflict = concurrentResponses.filter((response) => response.status === 409);
  let concurrentConflictCode: unknown = null;
  if (concurrentConflict[0]) {
    const body = await jsonBodyOrEmpty(concurrentConflict[0]);
    concurrentConflictCode = errorField(body) ?? null;
  }
  let concurrentId: string | null = null;
  if (concurrentSuccess[0]) {
    const body = await jsonBodyOrEmpty(concurrentSuccess[0]);
    concurrentId = connectionIdFromBody(body);
    if (concurrentId) created.push(["dukcapil", concurrentId]);
  }
  record(
    "A04",
    "Dua registrasi serentak hanya menghasilkan satu koneksi",
    concurrentSuccess.length === 1 &&
      concurrentConflict.length === 1 &&
      concurrentConflictCode === "MCP_ENDPOINT_ALREADY_REGISTERED" &&
      Boolean(concurrentId),
    {
      statuses: concurrentResponses.map((response) => response.status),
      error: concurrentConflictCode,
    },
  );
  if (concurrentId) {
    await remove(dukcapil, dukcapilWorkspaceBase, concurrentId).catch(() => undefined);
    const concurrentIndex = created.findIndex(([, id]) => id === concurrentId);
    if (concurrentIndex >= 0) created.splice(concurrentIndex, 1);
  }

  await resetCounters();
  const counterFixtureA = await createOwned(dukcapil, dukcapilWorkspaceBase, {
    name: `Fixture A ${String(Date.now())}`,
    endpoint: dockerEndpoint(fixture.portA),
    authType: "none",
  });
  created.push(["dukcapil", counterFixtureA.id]);
  const discoveryA = await discover(dukcapil, dukcapilWorkspaceBase, counterFixtureA.id);
  const draftDetail = await detail(dukcapil, dukcapilWorkspaceBase, counterFixtureA.id);
  record(
    "A05",
    "Koneksi tersimpan sebagai draf dan belum tampil ke warga",
    !draftDetail.connection.publication.isPublished,
    { revision: discoveryA.revision, publication: draftDetail.connection.publication },
  );
  const citizen = await citizenConversation();
  const beforePublish = await serviceSearch(citizen, "Fixture A");
  record(
    "A05",
    "Layanan draf tidak muncul pada pencarian warga",
    beforePublish.every((entry) => entry.id !== draftDetail.skills[0]?.id),
  );
  const publishedA = await publish(
    dukcapil,
    dukcapilWorkspaceBase,
    counterFixtureA.id,
    discoveryA.revision,
  );
  record(
    "A05",
    "Publikasi langsung tersedia tanpa persetujuan platform",
    publishedA.connection.publication.publishedRevision === discoveryA.revision,
  );
  const afterPublish = await serviceSearch(citizen, "Fixture A");
  const publishedSkillId = (await detail(dukcapil, dukcapilWorkspaceBase, counterFixtureA.id))
    .skills[0]?.id;
  record(
    "A05",
    "Layanan publik muncul pada pencarian warga setelah publikasi",
    afterPublish.some((entry) => entry.id === publishedSkillId),
    { skillId: publishedSkillId, found: afterPublish.length },
  );
  await withdraw(dukcapil, dukcapilWorkspaceBase, counterFixtureA.id, discoveryA.revision);
  const afterWithdraw = await serviceSearch(citizen, "Fixture A");
  record(
    "A05",
    "Tarik publikasi menyembunyikan layanan dari warga",
    afterWithdraw.every((entry) => entry.id !== publishedSkillId),
  );
  await publish(dukcapil, dukcapilWorkspaceBase, counterFixtureA.id, discoveryA.revision);
  const afterRepublish = await serviceSearch(citizen, "Fixture A");
  record(
    "A05",
    "Publikasi ulang memakai revisi yang sama",
    afterRepublish.some((entry) => entry.id === publishedSkillId),
  );

  const counterFixtureB = await createOwned(dukcapil, dukcapilWorkspaceBase, {
    name: `Fixture B ${String(Date.now())}`,
    endpoint: dockerEndpoint(fixture.portB),
    authType: "none",
  });
  created.push(["dukcapil", counterFixtureB.id]);
  const discoveryB = await discover(dukcapil, dukcapilWorkspaceBase, counterFixtureB.id);
  await publish(dukcapil, dukcapilWorkspaceBase, counterFixtureB.id, discoveryB.revision);
  const detailA = await detail(dukcapil, dukcapilWorkspaceBase, counterFixtureA.id);
  const detailB = await detail(dukcapil, dukcapilWorkspaceBase, counterFixtureB.id);
  const toolA = detailA.tools.find((tool) => tool.name === "fixture.status");
  const toolB = detailB.tools.find((tool) => tool.name === "fixture.status");
  record(
    "A07",
    "Dua koneksi memakai nama tool dan URI yang sama tanpa saling menimpa",
    Boolean(toolA && toolB && toolA.id !== toolB.id) &&
      detailA.skills[0]?.uri === detailB.skills[0]?.uri &&
      detailA.skills[0]?.id !== detailB.skills[0]?.id,
    { toolA: toolA?.id, toolB: toolB?.id },
  );
  if (!toolA || !toolB) throw new Error("Fixture tools missing");
  await resetCounters();
  const callA = await json(
    await dukcapil.request(
      `${dukcapilWorkspaceBase}/connections/${counterFixtureA.id}/tools/${toolA.id}/test`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: stringifyJson({ arguments: {} }),
      },
    ),
    "callA",
    isToolTestResult,
  );
  let counts = await counters();
  record(
    "A07",
    "Uji tool A hanya memanggil server A",
    callA.status === "success" && counts.a === 1 && counts.b === 0,
    { callA: callA.status, counts },
  );
  const callB = await json(
    await dukcapil.request(
      `${dukcapilWorkspaceBase}/connections/${counterFixtureB.id}/tools/${toolB.id}/test`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: stringifyJson({ arguments: {} }),
      },
    ),
    "callB",
    isToolTestResult,
  );
  counts = await counters();
  record(
    "A07",
    "Uji tool B hanya memanggil server B",
    callB.status === "success" && counts.a === 1 && counts.b === 1,
    { callB: callB.status, counts },
  );
  await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${counterFixtureA.id}/tools/${toolA.id}/active`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ isActive: false }),
    },
  );
  const disabledA = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${counterFixtureA.id}/tools/${toolA.id}/test`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ arguments: {} }),
    },
  );
  const stillB = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${counterFixtureB.id}/tools/${toolB.id}/test`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ arguments: {} }),
    },
  );
  record(
    "A07",
    "Menonaktifkan tool A tidak memengaruhi tool B",
    disabledA.status === 409 && stillB.ok,
    { disabledA: disabledA.status, stillB: stillB.status },
  );
  await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${counterFixtureA.id}/tools/${toolA.id}/active`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ isActive: true }),
    },
  );

  const brokenFixture = await createOwned(dukcapil, dukcapilWorkspaceBase, {
    name: `Fixture Gagal ${String(Date.now())}`,
    endpoint: dockerEndpoint(9),
    authType: "none",
  });
  created.push(["dukcapil", brokenFixture.id]);
  const failedDiscover = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${brokenFixture.id}/discover`,
    { method: "POST" },
  );
  record(
    "A08",
    "Discovery gagal dilaporkan sebagai gangguan kesehatan",
    failedDiscover.status === 502,
    {
      status: failedDiscover.status,
    },
  );
  const publishBroken = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${brokenFixture.id}/publication`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ published: true, expectedDiscoveryRevision: 0 }),
    },
  );
  record("A08", "Publikasi tanpa discovery valid ditolak", publishBroken.status === 409, {
    status: publishBroken.status,
  });
  const stalePublish = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${counterFixtureA.id}/publication`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ published: true, expectedDiscoveryRevision: discoveryA.revision + 5 }),
    },
  );
  record("A08", "Publikasi dari tab dengan revisi lama ditolak", stalePublish.status === 409, {
    status: stalePublish.status,
  });

  const sessionConversation = await citizenConversation();
  const skillA = detailA.skills[0];
  if (!skillA) throw new Error("detail A skill missing");
  await db.query(
    `insert into public.agent_service_sessions (
       conversation_id, active_skill_id, active_revision_id, active_connection_id,
       active_skill_name, active_institution_name, active_skill_revision,
       active_digest, activation_version
     ) values ($1, $2, $2, $3, $4, 'Dukcapil', $5, $6, 1)
     on conflict (conversation_id) do update set active_skill_id = excluded.active_skill_id`,
    [
      sessionConversation.id,
      skillA.id,
      counterFixtureA.id,
      skillA.name,
      discoveryA.revision,
      skillA.digest,
    ],
  );
  const offer = await db.query<{ id: string }>(
    `insert into public.agent_service_offers (
       conversation_id, skill_id, revision_id, connection_id, skill_revision, digest,
       service_name, institution_name, summary, activation_version, expires_at
     ) values ($1, $2, $2, $3, $4, $5, $6, 'Dukcapil', '', 1, now() + interval '10 minutes')
     returning id`,
    [
      sessionConversation.id,
      skillA.id,
      counterFixtureA.id,
      discoveryA.revision,
      skillA.digest,
      skillA.name,
    ],
  );
  const offerRow = firstRow(offer.rows, "offer id missing");
  await withdraw(dukcapil, dukcapilWorkspaceBase, counterFixtureA.id, discoveryA.revision);
  const afterWithdrawOffer = await db.query<{ state: string | null }>(
    `select state from public.agent_service_offers where id = $1`,
    [offerRow.id],
  );
  const afterWithdrawSession = await db.query<{ active_skill_id: string | null }>(
    `select active_skill_id from public.agent_service_sessions where conversation_id = $1`,
    [sessionConversation.id],
  );
  const offerState = firstRow(afterWithdrawOffer.rows, "offer state missing");
  const sessionState = firstRow(afterWithdrawSession.rows, "session state missing");
  record(
    "A09",
    "Tarik publikasi menutup tawaran dan sesi lama",
    offerState.state === "unavailable" && sessionState.active_skill_id === null,
    { offer: offerState.state, session: sessionState },
  );

  await resetCounters();
  const foreignCall = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${ppidConnection.id}/tools/${toolA.id}/test`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ arguments: {} }),
    },
  );
  const afterForeign = await counters();
  record(
    "A06",
    "Permintaan lintas instansi menghasilkan nol panggilan server",
    foreignCall.status === 404 && afterForeign.a === 0 && afterForeign.b === 0,
    { status: foreignCall.status, counts: afterForeign },
  );

  const globalServices = await serviceSearch(citizen, "status");
  record(
    "A10",
    "Warga global dapat menemukan layanan dari lebih dari satu instansi",
    new Set(globalServices.map((entry) => entry.institution)).size >= 2,
    { institutions: [...new Set(globalServices.map((entry) => entry.institution))] },
  );

  const anonymous = client();
  const anonymousWorkspace = await anonymous.request(
    "/workspaces/dukcapil/mcp/collection?mode=numbered&page=1&pageSize=10",
  );
  record(
    "A11",
    "Konteks admin kosong tidak menjadi akses global",
    anonymousWorkspace.status === 401 || anonymousWorkspace.status === 403,
    { status: anonymousWorkspace.status },
  );
  const emptyWorkspace = await dukcapil.request(
    "/workspaces/ppid/mcp/collection?mode=numbered&page=1&pageSize=10",
  );
  const emptyBody = await emptyWorkspace.text();
  record(
    "A11",
    "Admin instansi lain tidak bisa memakai workspace PPID",
    (emptyWorkspace.status === 403 || emptyWorkspace.status === 404) && !emptyBody.includes("PPID"),
    { status: emptyWorkspace.status },
  );

  try {
    const chromium = await loadChromium();
    const browser = await chromium.launch({ headless: true });
    try {
      const browserTargets: Array<[string, ApiClient, string]> = [
        ["dukcapil", dukcapil, "/workspace/dukcapil/mcp"],
        ["platform", admin, "/platform/mcp"],
      ];
      for (const [label, api, path] of browserTargets) {
        const [name = "", value = ""] = api.cookie.split("=");
        const context = await browser.newContext({
          viewport: { width: 1360, height: 900 },
          locale: "id-ID",
        });
        await context.addCookies([{ name, value, domain: "localhost", path: "/" }]);
        const page = await context.newPage();
        await page.goto(`${APP_ORIGIN}${path}`, { waitUntil: "networkidle", timeout: 60_000 });
        await page.waitForTimeout(800);
        const file = `${EVIDENCE}/workspace-${label}.png`;
        await page.screenshot({ path: file, fullPage: true });
        browserEvidence.push({ label, path, file, title: await page.title() });
        await context.close();
      }
    } finally {
      await browser.close();
    }
  } catch (error) {
    browserEvidence.push({ error: String(error) });
  }

  for (const [slug, id] of created.reverse()) {
    await remove(dukcapil, `/workspaces/${slug}/mcp`, id).catch(() => undefined);
  }
  created.length = 0;

  const summary = {
    startedAt,
    finishedAt: new Date().toISOString(),
    passed: checks.filter((check) => check.ok).length,
    total: checks.length,
    checks,
    browserEvidence,
    inventory: (
      await db.query<Record<string, unknown>>(
        `select c.id, c.name, c.owner_scope::text as owner_scope, i.slug::text as institution_slug,
              c.discovery_revision, c.published_revision, c.status::text as status,
              (select count(*)::int from public.mcp_tools t where t.connection_id = c.id) as tools,
              (select count(*)::int from public.mcp_skills s where s.connection_id = c.id) as skills
         from public.mcp_connections c
         left join public.institutions i on i.id = c.institution_id
        order by i.slug, c.name`,
      )
    ).rows,
    publicationAudit: (
      await db.query<Record<string, unknown>>(
        `select action, object_id, metadata, created_at
         from public.audit_events
        where action in ('mcp.connection_published','mcp.connection_unpublished','mcp.connection_owner_migrated')
        order by created_at desc limit 50`,
      )
    ).rows,
    counters: await counters(),
  };
  writeFileSync(
    `${EVIDENCE}/acceptance-mcp-ownership.json`,
    sanitizeEvidence(`${stringifyJson(summary, null, 2)}\n`),
  );
  writeFileSync(
    `${EVIDENCE}/acceptance-mcp-ownership.md`,
    sanitizeEvidence(
      [
        "# Matriks penerimaan kepemilikan MCP",
        "",
        `Dijalankan: ${summary.startedAt} — ${summary.finishedAt}`,
        "",
        "| ID | Skenario | Hasil |",
        "| --- | --- | --- |",
        ...checks.map(
          (check) => `| ${check.id} | ${check.name} | ${check.ok ? "Lulus" : "Gagal"} |`,
        ),
        "",
        `Ringkasan: ${String(summary.passed)}/${String(summary.total)} lulus.`,
        "",
        "Bukti tangkapan layar: " +
          (browserEvidence.length
            ? browserEvidence.map((entry) => `\`${String(entry.file ?? entry.label)}\``).join(", ")
            : "tidak tersedia"),
        "",
      ].join("\n"),
    ),
  );
  console.log(`SUMMARY ${String(summary.passed)}/${String(summary.total)}`);
} finally {
  try {
    if (cleanupClient) {
      const cleanup = cleanupClient;
      for (const [slug, id] of created.reverse()) {
        await remove(cleanup, `/workspaces/${slug}/mcp`, id).catch(() => undefined);
      }
    }
  } finally {
    try {
      await deleteCreatedConversations();
    } finally {
      try {
        await db.end();
      } finally {
        stopFixtureProcess(fixture.child);
      }
    }
  }
}
