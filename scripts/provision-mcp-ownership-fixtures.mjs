/**
 * Provision institutions and institution admin accounts for the multi-MCP
 * ownership acceptance run. Uses the public platform provisioning flow and is
 * idempotent: existing institutions and accounts are reused.
 */
import { API_BASE, env } from "./lib/acceptance-env.mjs";

const ADMIN_EMAIL = env.BOOTSTRAP_ADMIN_EMAIL || "admin@govagent.local";
const ADMIN_PASSWORD = env.BOOTSTRAP_ADMIN_PASSWORD || "govagent-admin-2026";

const fixtures = [
  {
    slug: env.DUKCAPIL_INSTITUTION_SLUG || "dukcapil",
    name: env.DUKCAPIL_INSTITUTION_NAME || "Dukcapil",
    adminEmail: env.DUKCAPIL_ADMIN_EMAIL || "admin.dukcapil@govagent.local",
    adminName: "Admin Dukcapil",
    adminPassword: env.DUKCAPIL_ADMIN_PASSWORD || "Dukcapil-admin-2026",
  },
  {
    slug: env.DPMPTSP_INSTITUTION_SLUG || "dpmptsp",
    name: env.DPMPTSP_INSTITUTION_NAME || "DPMPTSP",
    adminEmail: env.DPMPTSP_ADMIN_EMAIL || "admin.dpmptsp@govagent.local",
    adminName: "Admin DPMPTSP",
    adminPassword: env.DPMPTSP_ADMIN_PASSWORD || "Dpmptsp-admin-2026",
  },
];

let cookie = "";
async function request(path, init = {}) {
  const headers = { Origin: env.APP_URL || "http://localhost:3000", ...(init.headers ?? {}) };
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
  for (const entry of response.headers.getSetCookie?.() ?? []) {
    const [pair] = entry.split(";");
    const [name, ...rest] = pair.split("=");
    if (name === "gov-agent-session" || name.includes("session")) {
      cookie = `${name}=${rest.join("=")}`;
    }
  }
  return response;
}

async function login(email, password) {
  const response = await request("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw new Error(`login ${email} ${response.status}`);
}

async function institutions() {
  const response = await request("/platform/institutions");
  if (!response.ok) throw new Error(`institutions ${response.status}`);
  const body = await response.json();
  return Array.isArray(body) ? body : (body.institutions ?? []);
}

await login(ADMIN_EMAIL, ADMIN_PASSWORD);
const before = await institutions();

for (const fixture of fixtures) {
  let institution = before.find((entry) => entry.slug === fixture.slug);
  if (!institution) {
    const response = await request("/platform/institutions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: fixture.name, slug: fixture.slug }),
    });
    if (!response.ok) throw new Error(`create institution ${fixture.slug} ${response.status}`);
    institution = await response.json();
    console.log(`created institution ${fixture.slug} ${institution.id ?? ""}`);
  } else {
    console.log(`institution ${fixture.slug} already exists ${institution.id}`);
  }

  const response = await request(`/platform/institutions/${institution.id}/members`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      displayName: fixture.adminName,
      email: fixture.adminEmail,
      password: fixture.adminPassword,
    }),
  });
  if (response.ok) {
    console.log(`created admin ${fixture.adminEmail}`);
  } else {
    const text = await response.text();
    console.log(
      `admin ${fixture.adminEmail} not created (${response.status}): ${text.slice(0, 160)}`,
    );
  }
}

console.log(JSON.stringify({ fixtures }, null, 2));
