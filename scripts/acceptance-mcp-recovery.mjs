/**
 * Controlled recovery exercise for the multi-MCP ownership change: stop one
 * institution MCP server, prove the others stay available, then restart it and
 * prove the connection becomes healthy again. Writes evidence JSON.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { API_BASE, APP_ORIGIN, env } from "./lib/acceptance-env.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}docs/evidence/mcp-ownership-2026-12-14`;
mkdirSync(EVIDENCE, { recursive: true });

const DUKCAPIL_CONTAINER = env.DUKCAPIL_MCP_CONTAINER || "gemastik-dukcapil-mcp-server-1";
let cookie = "";
async function request(path, init = {}) {
  const headers = { Origin: APP_ORIGIN, ...(init.headers ?? {}) };
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
  for (const entry of response.headers.getSetCookie?.() ?? []) {
    const [pair] = entry.split(";");
    const [name, ...rest] = pair.split("=");
    if (name.includes("session")) cookie = `${name}=${rest.join("=")}`;
  }
  return response;
}

async function login() {
  const response = await request("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: env.BOOTSTRAP_ADMIN_EMAIL || "admin@govagent.local",
      password: env.BOOTSTRAP_ADMIN_PASSWORD,
    }),
  });
  if (!response.ok) throw new Error(`login ${response.status}`);
}

async function connections() {
  const response = await request("/platform/mcp/collection?mode=numbered&page=1&pageSize=100");
  if (!response.ok) throw new Error(`collection ${response.status}`);
  return (await response.json()).items;
}

async function health(connectionId) {
  const startedAt = Date.now();
  const response = await request(`/platform/mcp/connections/${connectionId}/test`, {
    method: "POST",
  });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, health: body, elapsedMs: Date.now() - startedAt };
}

function docker(args) {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

const result = { startedAt: new Date().toISOString(), checks: [] };
function record(name, ok, detail) {
  result.checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name} — ${JSON.stringify(detail)}`);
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
record("Dukcapil sehat sebelum gangguan", before.health.status === "healthy", before);
const ppidBefore = await health(ppid.id);
record("PPID sehat sebelum gangguan", ppidBefore.health.status === "healthy", ppidBefore);

docker(["stop", DUKCAPIL_CONTAINER]);
try {
  const during = await health(dukcapil.id);
  record(
    "Dukcapil dilaporkan tidak sehat saat server berhenti",
    during.health.status === "unhealthy",
    during,
  );
  const ppidDuring = await health(ppid.id);
  record(
    "PPID tetap sehat saat server lain berhenti",
    ppidDuring.health.status === "healthy",
    ppidDuring,
  );
} finally {
  docker(["start", DUKCAPIL_CONTAINER]);
}

let recovered = null;
let attempts = 0;
for (let attempt = 0; attempt < 30; attempt += 1) {
  attempts += 1;
  recovered = await health(dukcapil.id);
  if (recovered.health.status === "healthy") break;
  await new Promise((resolve) => setTimeout(resolve, 2000));
}
record("Dukcapil pulih setelah server dinyalakan kembali", recovered?.health.status === "healthy", {
  attempts,
  recovered,
});
result.finishedAt = new Date().toISOString();
writeFileSync(`${EVIDENCE}/recovery-exercise.json`, `${JSON.stringify(result, null, 2)}\n`);
console.log(`RECOVERY ${result.checks.filter((check) => check.ok).length}/${result.checks.length}`);
