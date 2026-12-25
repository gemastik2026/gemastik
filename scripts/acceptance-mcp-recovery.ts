import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { API_BASE, APP_ORIGIN, env } from "./lib/acceptance-env.ts";
import { stringifyJson } from "./lib/json.ts";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}test-results/evidence/mcp-ownership-2026-12-14`;
mkdirSync(EVIDENCE, { recursive: true });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

interface ConnectionItem {
  id: string;
  name?: string;
  owner?: { institutionSlug?: string };
}

function parseConnectionItem(value: unknown): ConnectionItem | null {
  if (!isRecord(value) || typeof value["id"] !== "string") return null;
  const item: ConnectionItem = { id: value["id"] };
  if (typeof value["name"] === "string") item.name = value["name"];
  if (isRecord(value["owner"])) {
    const owner: { institutionSlug?: string } = {};
    if (typeof value["owner"]["institutionSlug"] === "string") {
      owner.institutionSlug = value["owner"]["institutionSlug"];
    }
    item.owner = owner;
  }
  return item;
}

interface HealthResult {
  status: number;
  health: Record<string, unknown>;
  elapsedMs: number;
}

interface RecoveryCheck {
  name: string;
  ok: boolean;
  detail: unknown;
}

interface RecoveryResult {
  startedAt: string;
  finishedAt?: string;
  checks: RecoveryCheck[];
}

const DUKCAPIL_CONTAINER = env["DUKCAPIL_MCP_CONTAINER"] || "gemastik-dukcapil-mcp-server-1";
let cookie = "";
async function request(path: string, init: RequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { Origin: APP_ORIGIN, ...(init.headers ?? {}) };
  if (cookie) headers["Cookie"] = cookie;
  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
  for (const entry of response.headers.getSetCookie()) {
    const [pair = ""] = entry.split(";");
    const [name = "", ...rest] = pair.split("=");
    if (name.includes("session")) cookie = `${name}=${rest.join("=")}`;
  }
  return response;
}

async function login(): Promise<void> {
  const response = await request("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: stringifyJson({
      email: env["BOOTSTRAP_ADMIN_EMAIL"] || "admin@govagent.local",
      password: env["BOOTSTRAP_ADMIN_PASSWORD"],
    }),
  });
  if (!response.ok) throw new Error(`login ${String(response.status)}`);
}

async function connections(): Promise<ConnectionItem[]> {
  const response = await request("/platform/mcp/collection?mode=numbered&page=1&pageSize=100");
  if (!response.ok) throw new Error(`collection ${String(response.status)}`);
  const body: unknown = await response.json();
  if (!isRecord(body) || !isUnknownArray(body["items"])) {
    throw new Error("collection response missing items");
  }
  const items: ConnectionItem[] = [];
  for (const entry of body["items"]) {
    const item = parseConnectionItem(entry);
    if (item) items.push(item);
  }
  return items;
}

async function health(connectionId: string): Promise<HealthResult> {
  const startedAt = Date.now();
  const response = await request(`/platform/mcp/connections/${connectionId}/test`, {
    method: "POST",
  });
  const rawBody: unknown = await response.json().catch(() => ({}));
  const healthBody: Record<string, unknown> = isRecord(rawBody) ? rawBody : {};
  return { status: response.status, health: healthBody, elapsedMs: Date.now() - startedAt };
}

function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

const result: RecoveryResult = { startedAt: new Date().toISOString(), checks: [] };
function record(name: string, ok: boolean, detail: unknown): void {
  result.checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name} — ${stringifyJson(detail)}`);
  if (!ok) throw new Error(`${name} failed`);
}

await login();
const items = await connections();
const dukcapil = items.find(
  (item) => item.owner?.institutionSlug === "dukcapil" && item.name === "Dukcapil",
);
const ppid = items.find((item) => item.owner?.institutionSlug === "ppid");
if (!dukcapil || !ppid) throw new Error("seeded Dukcapil/PPID connections missing");

const before = await health(dukcapil.id);
record("Dukcapil sehat sebelum gangguan", before.health["status"] === "healthy", before);
const ppidBefore = await health(ppid.id);
record("PPID sehat sebelum gangguan", ppidBefore.health["status"] === "healthy", ppidBefore);

docker(["stop", DUKCAPIL_CONTAINER]);
try {
  const during = await health(dukcapil.id);
  record(
    "Dukcapil dilaporkan tidak sehat saat server berhenti",
    during.health["status"] === "unhealthy",
    during,
  );
  const ppidDuring = await health(ppid.id);
  record(
    "PPID tetap sehat saat server lain berhenti",
    ppidDuring.health["status"] === "healthy",
    ppidDuring,
  );
} finally {
  docker(["start", DUKCAPIL_CONTAINER]);
}

let recovered: HealthResult | null = null;
let attempts = 0;
for (let attempt = 0; attempt < 30; attempt += 1) {
  attempts += 1;
  recovered = await health(dukcapil.id);
  if (recovered.health["status"] === "healthy") break;
  await new Promise<void>((resolve) => setTimeout(resolve, 2000));
}
record(
  "Dukcapil pulih setelah server dinyalakan kembali",
  recovered?.health["status"] === "healthy",
  {
    attempts,
    recovered,
  },
);
result.finishedAt = new Date().toISOString();
writeFileSync(`${EVIDENCE}/recovery-exercise.json`, `${stringifyJson(result, null, 2)}\n`);
console.log(
  `RECOVERY ${String(result.checks.filter((check) => check.ok).length)}/${String(result.checks.length)}`,
);
