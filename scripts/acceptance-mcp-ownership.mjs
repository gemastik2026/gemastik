/**
 * Acceptance for multi-MCP ownership, publication and runtime isolation.
 *
 * Run against a provisioned stack after `seed-mcp-connections.mjs --publish`.
 * The script uses API calls for behavior, PostgreSQL only for read-only
 * inventory plus a session/offer fixture, and two local MCP servers with call
 * counters for the zero-cross-call proof.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import pg from "pg";
import { API_BASE, APP_ORIGIN, PLATFORM_DB, env } from "./lib/acceptance-env.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}docs/evidence/mcp-ownership-2026-12-14`;
mkdirSync(EVIDENCE, { recursive: true });

let fixtureProcess = null;
async function ensureFixtures() {
  try {
    await fetch("http://127.0.0.1:9101/__counts", { signal: AbortSignal.timeout(1000) });
    return;
  } catch {
    // start below
  }
  fixtureProcess = spawn(process.execPath, [`${ROOT}scripts/mcp-ownership-fixtures.mjs`], {
    stdio: "ignore",
  });
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    try {
      await fetch("http://127.0.0.1:9101/__counts", { signal: AbortSignal.timeout(1000) });
      return;
    } catch {
      // retry
    }
  }
  throw new Error("MCP fixture servers did not start on ports 9101/9102");
}
await ensureFixtures();

const ADMIN = {
  email: env.BOOTSTRAP_ADMIN_EMAIL || "admin@govagent.local",
  password: env.BOOTSTRAP_ADMIN_PASSWORD,
};
const DUKCAPIL = {
  email: env.DUKCAPIL_ADMIN_EMAIL || "admin.dukcapil@govagent.local",
  password: env.DUKCAPIL_ADMIN_PASSWORD,
};
const DPMPTSP = {
  email: env.DPMPTSP_ADMIN_EMAIL || "admin.dpmptsp@govagent.local",
  password: env.DPMPTSP_ADMIN_PASSWORD,
};

const checks = [];
function record(id, name, ok, detail = null) {
  checks.push({ id, name, ok, detail, at: new Date().toISOString() });
  console.log(
    `${ok ? "PASS" : "FAIL"} ${id} ${name}${detail ? ` — ${JSON.stringify(detail)}` : ""}`,
  );
  if (!ok) throw new Error(`${id}_FAILED: ${name}`);
}

function client() {
  let cookie = "";
  return {
    async request(path, init = {}) {
      const headers = { Origin: APP_ORIGIN, ...(init.headers ?? {}) };
      if (cookie) headers.Cookie = cookie;
      const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
      for (const entry of response.headers.getSetCookie?.() ?? []) {
        const [pair] = entry.split(";");
        const [name, ...rest] = pair.split("=");
        if (name.includes("session") || name === "gov-agent" || name === "__Host-gov-agent") {
          cookie = `${name}=${rest.join("=")}`;
        }
      }
      return response;
    },
    get cookie() {
      return cookie;
    },
  };
}

async function login(credentials) {
  const api = client();
  const response = await api.request("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(credentials),
  });
  if (!response.ok) throw new Error(`login ${credentials.email} ${response.status}`);
  return api;
}

async function json(response, label) {
  if (!response.ok) throw new Error(`${label} ${response.status} ${await response.text()}`);
  return response.json();
}

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${PLATFORM_DB.port}/${PLATFORM_DB.database}`,
});
await db.connect();

async function institutionsById() {
  const rows = await db.query(
    `select id, slug::text as slug, name, status::text as status from public.institutions order by slug`,
  );
  return new Map(rows.rows.map((row) => [row.slug, row]));
}

async function collection(api, base, institutionId) {
  const params = new URLSearchParams();
  if (institutionId) params.set("owner", institutionId);
  params.set("mode", "numbered");
  params.set("page", "1");
  params.set("pageSize", "100");
  const response = await api.request(`${base}/collection?${params}`);
  return (await json(response, "collection")).items;
}

async function createOwned(api, base, input) {
  return json(
    await api.request(`${base}/connections`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    "create",
  );
}

async function discover(api, base, connectionId) {
  return json(
    await api.request(`${base}/connections/${connectionId}/discover`, { method: "POST" }),
    "discover",
  );
}

async function publish(api, base, connectionId, revision) {
  return json(
    await api.request(`${base}/connections/${connectionId}/publication`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ published: true, expectedDiscoveryRevision: revision }),
    }),
    "publish",
  );
}

async function withdraw(api, base, connectionId, revision) {
  return json(
    await api.request(`${base}/connections/${connectionId}/publication`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ published: false, expectedDiscoveryRevision: revision }),
    }),
    "withdraw",
  );
}

async function detail(api, base, connectionId) {
  return json(await api.request(`${base}/connections/${connectionId}`), "detail");
}

async function remove(api, base, connectionId) {
  const response = await api.request(`${base}/connections/${connectionId}`, { method: "DELETE" });
  return { status: response.status };
}

async function citizenConversation() {
  const api = client();
  const created = await json(
    await api.request("/gov-agent/conversations", { method: "POST" }),
    "conversation",
  );
  const cookie = api.cookie;
  return { id: created.conversationId, api, cookie };
}

async function serviceSearch(conversation, query) {
  return json(
    await conversation.api.request(
      `/gov-agent/conversations/${conversation.id}/services?query=${encodeURIComponent(query)}`,
    ),
    "search",
  );
}

async function counters() {
  const [a, b] = await Promise.all([
    fetch("http://127.0.0.1:9101/__counts").then((response) => response.json()),
    fetch("http://127.0.0.1:9102/__counts").then((response) => response.json()),
  ]);
  return { a: a.a, b: b.b };
}
async function resetCounters() {
  await fetch("http://127.0.0.1:9101/__reset", { method: "POST" });
  await fetch("http://127.0.0.1:9102/__reset", { method: "POST" });
}

const created = [];
let cleanupClient = null;
const startedAt = new Date().toISOString();
let thirdFixture = null;
let counterFixtureA = null;
let counterFixtureB = null;
let brokenFixture = null;
let browserEvidence = [];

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
      dukcapilRows[0]?.id === seededDukcapil?.id &&
      dukcapilRows[0]?.owner.institutionId === dukcapilInstitution.id,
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

  const ppidConnection = all.find((row) => row.owner.institutionSlug === "ppid");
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
      body: JSON.stringify({ published: false, expectedDiscoveryRevision: 1 }),
    },
  );
  record("A06", "B tidak bisa mengubah publikasi koneksi A", crossWithdraw.status === 404);
  const crossDelete = await remove(dukcapil, dukcapilWorkspaceBase, ppidConnection.id);
  record("A06", "B tidak bisa menghapus koneksi A", crossDelete.status === 404);

  // A04: same endpoint cannot be registered by another institution.
  const endpointConflictResponse = await dpmptsp.request("/workspaces/dpmptsp/mcp/connections", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Alias endpoint Dukcapil",
      endpoint: "http://dukcapil-mcp-server:8101/mcp",
      authType: "bearer_token",
      bearerToken: env.DUKCAPIL_ADAPTER_BEARER_TOKEN || env.DUKCAPIL_MCP_ACCESS_TOKEN,
    }),
  });
  const endpointConflictBody = await endpointConflictResponse.json().catch(() => ({}));
  const endpointConflict = {
    status: endpointConflictResponse.status,
    error: endpointConflictBody.error,
  };
  record(
    "A04",
    "Endpoint instansi lain ditolak sebagai endpoint terdaftar",
    endpointConflict.status === 409 && endpointConflict.error === "MCP_ENDPOINT_ALREADY_REGISTERED",
    endpointConflict,
  );

  // A04: the same owner cannot register an equivalent canonical endpoint either.
  const sameOwnerConflictResponse = await dukcapil.request(`${dukcapilWorkspaceBase}/connections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: `Duplikat Dukcapil ${Date.now()}`,
      endpoint: "http://DUKCAPIL-MCP-SERVER:8101/mcp?source=acceptance",
      authType: "bearer_token",
      bearerToken: env.DUKCAPIL_ADAPTER_BEARER_TOKEN || env.DUKCAPIL_MCP_ACCESS_TOKEN,
    }),
  });
  const sameOwnerConflictBody = await sameOwnerConflictResponse.json().catch(() => ({}));
  record(
    "A04",
    "Endpoint setara milik instansi yang sama ditolak",
    sameOwnerConflictResponse.status === 409 &&
      sameOwnerConflictBody.error === "MCP_ENDPOINT_ALREADY_REGISTERED",
    { status: sameOwnerConflictResponse.status, error: sameOwnerConflictBody.error },
  );

  // A04: same name with different casing inside one institution is rejected.
  const nameConflictResponse = await dukcapil.request(`${dukcapilWorkspaceBase}/connections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "dukcapil",
      endpoint: "http://host.docker.internal:9102/mcp",
      authType: "none",
    }),
  });
  const nameConflictBody = await nameConflictResponse.json().catch(() => ({}));
  const nameConflict = { status: nameConflictResponse.status, error: nameConflictBody.error };
  record(
    "A04",
    "Nama beda kapital pada instansi sama ditolak",
    nameConflict.status === 409 && nameConflict.error === "MCP_CONNECTION_NAME_CONFLICT",
    nameConflict,
  );

  // A04: editing an owned connection keeps the same endpoint valid.
  const editableName = `Fixture Edit ${Date.now()}`;
  const editable = await createOwned(dukcapil, dukcapilWorkspaceBase, {
    name: editableName,
    endpoint: "http://host.docker.internal:9103/mcp",
    authType: "none",
  });
  const editableConnection = editable.connection ?? editable;
  created.push(["dukcapil", editableConnection.id]);
  const editResponse = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${editableConnection.id}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `${editableName} Diperbarui`,
        endpoint: "http://HOST.DOCKER.INTERNAL:9103/mcp?source=edit",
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

  // A04: two concurrent registrations of the same new endpoint yield one connection.
  const concurrentEndpoint = "http://host.docker.internal:9104/mcp";
  const concurrentPrefix = `Serentak ${Date.now()}`;
  const concurrentResponses = await Promise.all(
    ["A", "B"].map((suffix) =>
      dukcapil.request(`${dukcapilWorkspaceBase}/connections`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: `${concurrentPrefix} ${suffix}`,
          endpoint: concurrentEndpoint,
          authType: "none",
        }),
      }),
    ),
  );
  const concurrentSuccess = concurrentResponses.filter((response) => response.ok);
  const concurrentConflict = concurrentResponses.filter((response) => response.status === 409);
  let concurrentConflictCode = null;
  if (concurrentConflict[0]) {
    const body = await concurrentConflict[0].json().catch(() => ({}));
    concurrentConflictCode = body.error ?? null;
  }
  let concurrentId = null;
  if (concurrentSuccess[0]) {
    const body = await concurrentSuccess[0].json().catch(() => ({}));
    concurrentId = body.connection?.id ?? body.id ?? null;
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

  // A05: draft, publish, withdraw, republish (fixture server A).
  resetCounters();
  const fixtureA = await createOwned(dukcapil, dukcapilWorkspaceBase, {
    name: `Fixture A ${Date.now()}`,
    endpoint: "http://host.docker.internal:9101/mcp",
    authType: "none",
  });
  counterFixtureA = fixtureA.connection ?? fixtureA;
  created.push(["dukcapil", counterFixtureA.id]);
  const discoveryA = await discover(dukcapil, dukcapilWorkspaceBase, counterFixtureA.id);
  const draftDetail = await detail(dukcapil, dukcapilWorkspaceBase, counterFixtureA.id);
  record(
    "A05",
    "Koneksi tersimpan sebagai draf dan belum tampil ke warga",
    draftDetail.connection.publication.isPublished === false,
    { revision: discoveryA.revision, publication: draftDetail.connection.publication },
  );
  const citizen = await citizenConversation();
  const beforePublish = await serviceSearch(citizen, "Fixture A");
  record(
    "A05",
    "Layanan draf tidak muncul pada pencarian warga",
    beforePublish.every((entry) => entry.id !== draftDetail.skills?.[0]?.id),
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
    .skills?.[0]?.id;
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

  // A07: same tool/skill names on two connections, exact server dispatch only.
  const fixtureB = await createOwned(dukcapil, dukcapilWorkspaceBase, {
    name: `Fixture B ${Date.now()}`,
    endpoint: "http://host.docker.internal:9102/mcp",
    authType: "none",
  });
  counterFixtureB = fixtureB.connection ?? fixtureB;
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
  resetCounters();
  const callA = await json(
    await dukcapil.request(
      `${dukcapilWorkspaceBase}/connections/${counterFixtureA.id}/tools/${toolA.id}/test`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ arguments: {} }),
      },
    ),
    "callA",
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
        body: JSON.stringify({ arguments: {} }),
      },
    ),
    "callB",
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
      body: JSON.stringify({ isActive: false }),
    },
  );
  const disabledA = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${counterFixtureA.id}/tools/${toolA.id}/test`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ arguments: {} }),
    },
  );
  const stillB = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${counterFixtureB.id}/tools/${toolB.id}/test`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ arguments: {} }),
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
      body: JSON.stringify({ isActive: true }),
    },
  );

  // A08: failed discovery never replaces the last published catalog; stale tab conflict.
  const broken = await createOwned(dukcapil, dukcapilWorkspaceBase, {
    name: `Fixture Gagal ${Date.now()}`,
    endpoint: "http://host.docker.internal:9/mcp",
    authType: "none",
  });
  brokenFixture = broken.connection ?? broken;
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
      body: JSON.stringify({ published: true, expectedDiscoveryRevision: 0 }),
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
      body: JSON.stringify({ published: true, expectedDiscoveryRevision: discoveryA.revision + 5 }),
    },
  );
  record("A08", "Publikasi dari tab dengan revisi lama ditolak", stalePublish.status === 409, {
    status: stalePublish.status,
  });

  // A09: withdraw while a session and a pending offer are open.
  const sessionConversation = await citizenConversation();
  const skillA = detailA.skills[0];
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
  const offer = await db.query(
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
  await withdraw(dukcapil, dukcapilWorkspaceBase, counterFixtureA.id, discoveryA.revision);
  const afterWithdrawOffer = await db.query(
    `select state from public.agent_service_offers where id = $1`,
    [offer.rows[0].id],
  );
  const afterWithdrawSession = await db.query(
    `select active_skill_id from public.agent_service_sessions where conversation_id = $1`,
    [sessionConversation.id],
  );
  record(
    "A09",
    "Tarik publikasi menutup tawaran dan sesi lama",
    afterWithdrawOffer.rows[0].state === "unavailable" &&
      afterWithdrawSession.rows[0].active_skill_id === null,
    { offer: afterWithdrawOffer.rows[0].state, session: afterWithdrawSession.rows[0] },
  );

  // A06 zero cross-call proof for a forbidden connection/tool.
  resetCounters();
  const foreignCall = await dukcapil.request(
    `${dukcapilWorkspaceBase}/connections/${ppidConnection.id}/tools/${toolA.id}/test`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ arguments: {} }),
    },
  );
  const afterForeign = await counters();
  record(
    "A06",
    "Permintaan lintas instansi menghasilkan nol panggilan server",
    foreignCall.status === 404 && afterForeign.a === 0 && afterForeign.b === 0,
    { status: foreignCall.status, counts: afterForeign },
  );

  // A10: global citizen can search published services from both institutions.
  const globalServices = await serviceSearch(citizen, "status");
  record(
    "A10",
    "Warga global dapat menemukan layanan dari lebih dari satu instansi",
    new Set(globalServices.map((entry) => entry.institution)).size >= 2,
    { institutions: [...new Set(globalServices.map((entry) => entry.institution))] },
  );

  // A11: missing/foreign context never escalates to global or foreign access.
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

  // Browser evidence for both workspaces.
  const playwrightModule =
    process.env.PLAYWRIGHT_MODULE ??
    "file:///C:/Users/faishal/AppData/Local/Microsoft/WinGet/Packages/OpenJS.NodeJS.LTS_Microsoft.Winget.Source_8wekyb3d8bbwe/node-v24.20.0-win-x64/node_modules/@playwright/cli/node_modules/playwright/index.mjs";
  try {
    const { chromium } = await import(playwrightModule);
    const browser = await chromium.launch({ headless: true });
    try {
      for (const [label, api, path] of [
        ["dukcapil", dukcapil, "/workspace/dukcapil/mcp"],
        ["platform", admin, "/platform/mcp"],
      ]) {
        const [name, value] = api.cookie.split("=");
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

  // Clean up fixture connections, but keep seeded real connections.
  for (const [slug, id] of created.reverse()) {
    await remove(dukcapil, `/workspaces/${slug}/mcp`, id).catch(() => undefined);
  }
  created.length = 0;
  await db.query(`delete from public.agent_service_sessions where conversation_id = $1`, [
    sessionConversation.id,
  ]);
  await db.query(`delete from public.agent_service_offers where conversation_id = $1`, [
    sessionConversation.id,
  ]);

  const summary = {
    startedAt,
    finishedAt: new Date().toISOString(),
    passed: checks.filter((check) => check.ok).length,
    total: checks.length,
    checks,
    browserEvidence,
    inventory: (
      await db.query(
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
      await db.query(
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
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  writeFileSync(
    `${EVIDENCE}/acceptance-mcp-ownership.md`,
    [
      "# Matriks penerimaan kepemilikan MCP",
      "",
      `Dijalankan: ${summary.startedAt} — ${summary.finishedAt}`,
      "",
      "| ID | Skenario | Hasil |",
      "| --- | --- | --- |",
      ...checks.map((check) => `| ${check.id} | ${check.name} | ${check.ok ? "Lulus" : "Gagal"} |`),
      "",
      `Ringkasan: ${summary.passed}/${summary.total} lulus.`,
      "",
      "Bukti tangkapan layar: " +
        (browserEvidence.length
          ? browserEvidence.map((entry) => `\`${entry.file ?? entry.label}\``).join(", ")
          : "tidak tersedia"),
      "",
    ].join("\n"),
  );
  console.log(`SUMMARY ${summary.passed}/${summary.total}`);
} finally {
  if (cleanupClient) {
    for (const [slug, id] of created.reverse()) {
      await remove(cleanupClient, `/workspaces/${slug}/mcp`, id).catch(() => undefined);
    }
  }
  await db.end();
  if (fixtureProcess) fixtureProcess.kill();
}
