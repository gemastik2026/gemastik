# Bojonegoro PPID Skill MCP Connection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Bojonegoro global agent publish three real PPID skills backed by a healthy, exactly-seven-tool MCP discovery while preserving read-only behavior and explicit confirmation for every write.

**Architecture:** Keep systems/platform/web/scripts/bootstrap-ppid-mvp.ts as the only provisioning boundary. The MCP service synchronizes the institution-scoped PPID Adapter, verifies the real discovery catalog, and returns its database tool IDs; the bootstrap then builds package-backed skills from that catalog, publishes them through the existing Skill lifecycle, and verifies the live runtime with loadLiveGovAgent. No new global-agent architecture or fake MCP schema is introduced.

**Tech Stack:** TypeScript, Next.js platform web runtime, Vitest, Supabase service-role RPCs, Skill package lifecycle/storage, Streamable HTTP MCP, PPID MCP v2 contract.

## Global Constraints

- The provisioning boundary is systems/platform/web/scripts/bootstrap-ppid-mvp.ts.
- The connection name is PPID Adapter and the current Compose endpoint is http://ppid-mcp-server:8001/mcp.
- The MCP bearer token comes from environment configuration and must never be written to source, logs, transcripts, or citizen responses.
- Health must be healthy and discovery must produce exactly seven tools before any PPID skill package is published.
- Every runtime tool ID and schema comes from the healthy connection discovery; the bootstrap must not create tool IDs or synthetic schemas.
- Publish exactly Permohonan Informasi Publik, Pelacakan Status Permohonan, and Pengajuan Keberatan for GLOBAL_AGENT_ID.
- Each package contains exactly SKILL.md, references/alur-layanan.md, and references/data-dan-tool.md; do not add a package README or unused package documentation.
- ppid.create_information_request and ppid.create_objection remain behind the existing consent, review, and explicit confirmation gate.
- Prefer ticket numbers for status lookup, report only PPID-returned status, and never conclude that a request is absent solely because MCP is unavailable.
- Never invent ticket numbers, statuses, search results, or mutation success.
- Never repeat NIK in a response; only pass it when an actually discovered tool schema requires it.
- If health, authentication, rate limiting, or MCP contract validation fails, stop provisioning or the citizen flow and use the existing temporary-service/handoff behavior.
- If a mutation result is unknown, do not retry automatically; reconcile with the idempotency key or hand off to PPID staff.
- Provisioning may update only the Bojonegoro-scoped PPID Adapter record and the three canonical PPID skill packages; it must not create a real citizen application or objection.
- Existing user worktree changes must remain untouched.

---

## File Structure

The implementation stays within the existing MCP, bootstrap, and test boundaries:

- Modify systems/platform/web/lib/mcp/service.ts — owns the institution-scoped PPID connection synchronization ports, health/discovery ordering, and exact seven-name catalog validation.
- Modify systems/platform/web/scripts/bootstrap-ppid-mvp.ts — owns canonical PPID fields, package text, environment preconditions, Skill lifecycle publication, live-agent postcondition checks, and redacted reporting.
- Modify systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts — covers the pure package builder, discovered-ID mapping, sync failure gates, configuration validation, and postcondition/report helpers.
- Create systems/platform/web/tests/integration/ppid-bootstrap-forward.test.ts — optional confirmed-development forward tests that call only discovered read tools and exercise objection preparation without dispatching a write.

No migration, UI, PPID server, or new runtime architecture change is required. The existing loadLiveGovAgent, MCP gateway, document-policy derivation, mutation gate, and Skill lifecycle remain the runtime source of truth.

## Interfaces

The following names and shapes are the contracts between the tasks:

~~~ts
// lib/mcp/service.ts
export const PPID_ADAPTER_TOOL_NAMES = [
  "ppid.validate_information_request",
  "ppid.create_information_request",
  "ppid.create_objection",
  "ppid.lookup_status",
  "ppid.search_public_information",
  "ppid.get_service_statistics",
  "ppid.reconcile_information_request",
] as const;

export type PpidAdapterToolName = (typeof PPID_ADAPTER_TOOL_NAMES)[number];
export type PpidAdapterToolCatalog = Record<PpidAdapterToolName, string>;

export type PpidAdapterSyncPorts = {
  findExisting(institutionId: string): Promise<{ id: string } | null>;
  saveConnection(input: Parameters<typeof saveConnection>[0]): Promise<{ id: string }>;
  checkConnection(input: Parameters<typeof checkConnection>[0]): Promise<McpHealth>;
  discoverConnectionTools(input: Parameters<typeof discoverConnectionTools>[0]): Promise<{ revision: number; toolCount: number }>;
  loadActiveTools(institutionId: string, connectionId: string): Promise<Array<{ id: string; name: string }>>;
};

export async function syncPpidAdapterConnection(input: {
  actorId: string;
  institutionId: string;
  institutionSlug: string;
  endpoint: string;
  bearerToken: string;
}, ports: PpidAdapterSyncPorts): Promise<{
  connectionId: string;
  revision: number;
  toolsByName: PpidAdapterToolCatalog;
}>;
~~~

~~~ts
// scripts/bootstrap-ppid-mvp.ts
export type PpidBootstrapInput = {
  institutionId: string;
  adminId: string;
  connectionId: string;
  sourceId: string;
  discoveryRevision: number;
  toolsByName: PpidAdapterToolCatalog;
  lockVersion: number;
};

export function buildPpidMvpBootstrap(input: PpidBootstrapInput): PpidBootstrapResult;

export function readPpidBootstrapConfig(env: NodeJS.ProcessEnv): {
  endpoint: string;
  bearerToken: string;
};

export function assertPpidLivePostcondition(input: {
  live: Pick<LiveGovAgent, "skills" | "tools">;
  connectionId: string;
  toolsByName: PpidAdapterToolCatalog;
}): void;

export function formatPpidBootstrapReport(input: {
  connectionId: string;
  discoveryRevision: number;
  skills: string[];
  verification: "passed";
}): string;
~~~

### Task 1: Enforce the real PPID discovery catalog in the MCP sync service

**Files:**
- Modify systems/platform/web/lib/mcp/service.ts:499-589
- Modify systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts:1-140

**Interfaces:**
- Consumes: the existing saveConnection, checkConnection, discoverConnectionTools, and createProductionPpidAdapterSyncPorts functions.
- Produces: PPID_ADAPTER_TOOL_NAMES, PpidAdapterToolName, PpidAdapterToolCatalog, and the syncPpidAdapterConnection signature defined above.

- [ ] Step 1: Write the failing exact-catalog and scope tests

Replace the current seven arbitrary fixture names with the real seven names and pass the actual institution slug into the sync request:

~~~ts
const discoveredIds = Object.fromEntries(
  PPID_ADAPTER_TOOL_NAMES.map((name) => [name, crypto.randomUUID()]),
);

const ports: PpidAdapterSyncPorts = {
  findExisting: vi.fn().mockResolvedValue({ id: existingConnectionId }),
  saveConnection: vi.fn().mockResolvedValue({ id: existingConnectionId }),
  checkConnection: vi.fn().mockResolvedValue({
    status: "healthy",
    checkedAt: new Date().toISOString(),
    metadata: {},
  }),
  discoverConnectionTools: vi.fn().mockResolvedValue({ revision: 4, toolCount: 7 }),
  loadActiveTools: vi.fn().mockResolvedValue(
    PPID_ADAPTER_TOOL_NAMES.map((name) => ({ id: discoveredIds[name], name })),
  ),
};

const result = await syncPpidAdapterConnection({
  actorId,
  institutionId,
  institutionSlug: "pemkab-bojonegoro",
  endpoint: "http://ppid-mcp-server:8001/mcp",
  bearerToken: "n".repeat(32),
}, ports);

expect(ports.saveConnection).toHaveBeenCalledWith(expect.objectContaining({
  id: existingConnectionId,
  scope: { kind: "institution", institutionId, institutionSlug: "pemkab-bojonegoro" },
  name: "PPID Adapter",
  endpoint: "http://ppid-mcp-server:8001/mcp",
  authType: "bearer_token",
  bearerToken: "n".repeat(32),
  referenceAdapter: false,
}));
expect(ports.checkConnection).toHaveBeenCalledBefore(ports.discoverConnectionTools as ReturnType<typeof vi.fn>);
expect(result).toEqual({
  connectionId: existingConnectionId,
  revision: 4,
  toolsByName: discoveredIds,
});
~~~

Add rejection cases using the same ports: toolCount 6, toolCount 8, an active list missing ppid.search_public_information, an active list containing ppid.unknown, and a duplicate ppid.lookup_status entry. Add a 31-character bearer-token case that rejects before saveConnection is called. These cases prove the sync result cannot be used to build a package from an incomplete or synthetic catalog.

- [ ] Step 2: Run the focused tests to verify the new contract fails

Run:

~~~bash
npm test --workspace @gemastik/platform-web -- tests/unit/bootstrap-ppid-mvp.test.ts
~~~

Expected: FAIL because the current sync input has no institutionSlug, accepts arbitrary active names, and returns a non-typed catalog.

- [ ] Step 3: Implement strict sync ordering and catalog validation

Move the canonical seven-name tuple into lib/mcp/service.ts and add a validator that requires the sorted active names to equal the sorted tuple and returns a new name-to-ID object:

~~~ts
export function assertPpidAdapterToolCatalog(
  tools: ReadonlyArray<{ id: string; name: string }>,
): PpidAdapterToolCatalog {
  const names = tools.map((tool) => tool.name).sort();
  const expected = [...PPID_ADAPTER_TOOL_NAMES].sort();
  if (names.length !== expected.length || names.some((name, index) => name !== expected[index])) {
    throw new Error("PPID Adapter discovery catalog is not the expected seven-tool catalog.");
  }

  const toolsByName = Object.fromEntries(tools.map((tool) => [tool.name, tool.id]));
  return toolsByName as PpidAdapterToolCatalog;
}
~~~

Change syncPpidAdapterConnection to construct institutionScope({ institutionId, institutionSlug }), always call findExisting followed by saveConnection, then call health, require status === "healthy", call discovery, require toolCount === 7, load active tools, and pass them through assertPpidAdapterToolCatalog. Keep the existing minimum 32-character bearerCredential parse and never include the token or endpoint in thrown error text. Return the discovery revision and the validated ID map. Do not insert tools, schemas, or connection rows directly from the bootstrap.

Wrap upstream health, discovery, and active-tool loading failures in fixed stage-specific errors (or otherwise redact their messages) so a provider exception cannot leak endpoint, bearer-token, raw request, or credential details. Safe catalog names and the numeric discovery count may be included for diagnostics.

- [ ] Step 4: Run the focused tests to verify the sync service passes

Run:

~~~bash
npm test --workspace @gemastik/platform-web -- tests/unit/bootstrap-ppid-mvp.test.ts
~~~

Expected: PASS for the exact seven-name map, institution scope, ordering, duplicate rejection, wrong-count rejection, health failure, and token-length validation.

- [ ] Step 5: Commit the sync boundary

~~~bash
git add systems/platform/web/lib/mcp/service.ts systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts
git commit -m "fix: require real PPID MCP discovery catalog"
~~~

### Task 2: Make the canonical PPID packages consume discovered IDs and reflect the citizen flows

**Files:**
- Modify systems/platform/web/scripts/bootstrap-ppid-mvp.ts:1-305
- Modify systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts:1-90

**Interfaces:**
- Consumes: PpidAdapterToolCatalog and PpidAdapterToolName from lib/mcp/service.ts.
- Produces: buildPpidMvpBootstrap(input: PpidBootstrapInput): PpidBootstrapResult, with mcpConnection.revision equal to the supplied discovery revision and every SkillDraft.tools[].toolId copied from input.toolsByName.

- [ ] Step 1: Write the failing builder assertions

Build with deterministic discovered IDs and assert the complete skill/tool mapping rather than only matching operation strings:

~~~ts
const toolsByName = Object.fromEntries(
  PPID_ADAPTER_TOOL_NAMES.map((name) => [name, crypto.randomUUID()]),
);
const result = buildPpidMvpBootstrap({
  institutionId,
  adminId,
  connectionId,
  sourceId,
  discoveryRevision: 17,
  toolsByName,
  lockVersion: 9,
});

const nameById = new Map(Object.entries(toolsByName).map(([name, id]) => [id, name]));
expect(result.mcpConnection).toEqual({
  connectionId,
  revision: 17,
  toolsByName,
});
expect(result.skills.map((skill) => ({
  name: skill.name,
  tools: skill.tools.map((tool) => ({
    name: nameById.get(tool.toolId),
    mutation: tool.mutation,
    requiresConfirmation: tool.requiresConfirmation,
  })),
}))).toEqual([
  {
    name: "Permohonan Informasi Publik",
    tools: [
      { name: "ppid.search_public_information", mutation: false, requiresConfirmation: false },
      { name: "ppid.validate_information_request", mutation: false, requiresConfirmation: false },
      { name: "ppid.create_information_request", mutation: true, requiresConfirmation: true },
    ],
  },
  {
    name: "Pelacakan Status Permohonan",
    tools: [
      { name: "ppid.lookup_status", mutation: false, requiresConfirmation: false },
      { name: "ppid.reconcile_information_request", mutation: false, requiresConfirmation: false },
    ],
  },
  {
    name: "Pengajuan Keberatan",
    tools: [
      { name: "ppid.lookup_status", mutation: false, requiresConfirmation: false },
      { name: "ppid.create_objection", mutation: true, requiresConfirmation: true },
    ],
  },
]);
~~~

Also assert that a package cannot be built with a missing name-to-ID entry, that no SkillDraft.tools[].toolId is generated by the builder, and that the package file paths are exactly the three allowed paths.

- [ ] Step 2: Run the focused builder tests to verify they fail

Run:

~~~bash
npm test --workspace @gemastik/platform-web -- tests/unit/bootstrap-ppid-mvp.test.ts
~~~

Expected: FAIL because the current builder creates random tool IDs, returns discovery revision 0, and omits ppid.search_public_information from the information-request skill.

- [ ] Step 3: Refactor the builder to require the discovered catalog

Replace the two-stage buildPpidMvpBootstrap/buildResolvedPpidBootstrap fallback with one builder that accepts PpidBootstrapInput. Keep random UUIDs only for local skill/field/package IDs; every toolId must be assigned through a required lookup:

~~~ts
function toolDraft(
  toolsByName: PpidAdapterToolCatalog,
  name: PpidAdapterToolName,
  mutation: boolean,
  required: boolean,
) {
  const toolId = toolsByName[name];
  if (!toolId) throw new Error(`Discovered PPID tool is missing: ${name}`);
  return {
    toolId,
    required,
    mutation,
    requiresConfirmation: mutation,
  };
}
~~~

Use the exact mapping below:

~~~ts
const skillToolNames: Record<string, readonly PpidAdapterToolName[]> = {
  "Permohonan Informasi Publik": [
    "ppid.search_public_information",
    "ppid.validate_information_request",
    "ppid.create_information_request",
  ],
  "Pelacakan Status Permohonan": [
    "ppid.lookup_status",
    "ppid.reconcile_information_request",
  ],
  "Pengajuan Keberatan": [
    "ppid.lookup_status",
    "ppid.create_objection",
  ],
};
~~~

Keep ppid.get_service_statistics out of a transactional skill mapping: the live agent already exposes every healthy read-only tool on the discovered connection. Mention it only for aggregate questions in the package instructions and reference, so it cannot be mistaken for a submission operation.

Update mcpConnection from the input values and set agent.id to GLOBAL_AGENT_ID. Do not create a fake JSON schema; the builder stores only skill fields and discovered tool IDs, while loadLiveGovAgent continues to load the discovered input_schema.

Remove the generated PPID test scenario and the scenario-specific tool-ID remapping. Keep agent.scenarios as an empty array only because AgentLiveConfig requires the field; do not persist it, delete existing rows, or update agent_test_scenarios in this provisioning workflow.

- [ ] Step 4: Replace package text with concise progressive-disclosure guidance

Generate each package with exactly one SKILL.md and the two required references. The SKILL.md body must link directly to both references and contain only the turn-critical routing rules:

~~~md
## Cara menggunakan referensi

- Baca alur layanan (references/alur-layanan.md) saat menentukan tahap percakapan.
- Baca data dan tool (references/data-dan-tool.md) sebelum memakai operasi PPID.

## Batas keselamatan

- Jawab pertanyaan informasi hanya dari hasil resmi ppid.search_public_information atau sumber resmi yang tersedia.
- Jangan mengarang nomor tiket, status, hasil pencarian, atau keberhasilan pengajuan.
- Operasi ppid.create_information_request dan ppid.create_objection hanya boleh dijalankan setelah data lengkap, ringkasan ditinjau, persetujuan diberikan, dan konfirmasi eksplisit diterima melalui gate Gov Agent.
- Jangan mengulang NIK dalam jawaban.
- Jika MCP tidak sehat, gagal autentikasi, terkena rate limit, atau kontraknya gagal, hentikan alur dan tawarkan pesan layanan sementara serta handoff ke PPID.
~~~

Use these operation-specific reference facts:

~~~ts
const flowReferences: Record<string, string> = {
  "Permohonan Informasi Publik": [
    "# Alur layanan",
    "",
    "1. Jika informasi sudah terbuka, cari dengan ppid.search_public_information dan jawab hanya dari hasil PPID.",
    "2. Jika warga memerlukan pengajuan baru, kumpulkan field satu per satu dan validasi draft dengan ppid.validate_information_request.",
    "3. Untuk pengajuan, KTP pada field ktp wajib mengikuti policy MCP; lampiran tor hanya dipakai jika policy MCP mengizinkannya.",
    "4. Tampilkan ringkasan, minta persetujuan, lalu minta konfirmasi eksplisit sebelum submit.",
    "5. Jika hasil submit tidak pasti, jangan mengulang submit; rekonsiliasi dengan idempotency key atau handoff.",
  ].join("\\n"),
  "Pelacakan Status Permohonan": [
    "# Alur layanan",
    "",
    "1. Utamakan nomor tiket dan panggil ppid.lookup_status.",
    "2. Jelaskan hanya status yang dikembalikan PPID.",
    "3. Gunakan ppid.reconcile_information_request hanya sebagai operasi baca untuk mengonfirmasi pengajuan idempoten sebelumnya.",
    "4. Jika MCP tidak tersedia, jangan menyimpulkan bahwa permohonan tidak ada.",
  ].join("\\n"),
  "Pengajuan Keberatan": [
    "# Alur layanan",
    "",
    "1. Verifikasi nomor permohonan dengan ppid.lookup_status.",
    "2. Kumpulkan identitas dan dasar keberatan yang wajib.",
    "3. Tampilkan ringkasan, minta persetujuan, lalu minta konfirmasi eksplisit sebelum ppid.create_objection.",
    "4. Jika hasil pengiriman tidak pasti, jangan retry otomatis; handoff atau rekonsiliasi sesuai instruksi petugas.",
  ].join("\\n"),
};
~~~

The data/tool reference must name all seven discovered operations, identify ppid.create_information_request and ppid.create_objection as writes, identify ppid.get_service_statistics as read-only aggregate-only, and document that idempotency_key is generated by the platform after confirmation rather than collected from the citizen. Keep detailed attachment routing in the reference, not duplicated in the SKILL.md body.

- [ ] Step 5: Validate the package builder and write the focused commit

In the unit test, pass every generated SKILL.md plus both references to validatePackageFilesWithBytes and assert validation.status is "valid", SKILL.md frontmatter names are permohonan-informasi-publik, pelacakan-status-permohonan, and pengajuan-keberatan, and no file path contains README.

Run:

~~~bash
npm test --workspace @gemastik/platform-web -- tests/unit/bootstrap-ppid-mvp.test.ts
~~~

Expected: PASS for package names, field sets, exact discovered IDs, exact package paths, write confirmation flags, attachment policy copy, and progressive-disclosure references.

~~~bash
git add systems/platform/web/scripts/bootstrap-ppid-mvp.ts systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts
git commit -m "feat: build PPID skills from discovered MCP tools"
~~~

### Task 3: Make bootstrap configuration, lifecycle ordering, postconditions, and output safe

**Files:**
- Modify systems/platform/web/scripts/bootstrap-ppid-mvp.ts:306-646
- Modify systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts:88-180

**Interfaces:**
- Consumes: syncPpidAdapterConnection, PpidBootstrapInput, the existing createSkillLifecycleService, and loadLiveGovAgent.
- Produces: readPpidBootstrapConfig, assertPpidLivePostcondition, and a redacted JSON report containing only connection ID, discovery revision, canonical skill names, and verification result.

- [ ] Step 1: Add failing configuration, postcondition, and redaction tests

Add pure tests for the new helpers:

~~~ts
it("requires the bootstrap bearer token and defaults to the Compose PPID endpoint", () => {
  const token = "b".repeat(32);
  expect(readPpidBootstrapConfig({ PPID_ADAPTER_BEARER_TOKEN: token })).toEqual({
    endpoint: "http://ppid-mcp-server:8001/mcp",
    bearerToken: token,
  });
  expect(() => readPpidBootstrapConfig({ PPID_ADAPTER_BEARER_TOKEN: "b".repeat(31) })).toThrow();
  expect(() => readPpidBootstrapConfig({ PPID_MCP_ACCESS_TOKEN: token })).toThrow();
});

it("reports only safe bootstrap postcondition fields", () => {
  const token = "secret-token-".repeat(4);
  const report = formatPpidBootstrapReport({
    connectionId: "00000000-0000-4000-8000-000000000701",
    discoveryRevision: 12,
    skills: [
      "Permohonan Informasi Publik",
      "Pelacakan Status Permohonan",
      "Pengajuan Keberatan",
    ],
    verification: "passed",
  });
  expect(report).toContain("discoveryRevision");
  expect(report).not.toContain(token);
  expect(report).not.toContain("PPID_ADAPTER_ENDPOINT");
  expect(report).not.toContain("sourceId");
  expect(report).not.toContain("lockVersion");
});
~~~

Use a fake live result to assert that assertPpidLivePostcondition rejects a missing canonical skill, an unhealthy/unavailable PPID tool, a non-PPID extra active tool on the adapter connection, or a tool ID that differs from the discovery map.

- [ ] Step 2: Run the focused tests to verify they fail

Run:

~~~bash
npm test --workspace @gemastik/platform-web -- tests/unit/bootstrap-ppid-mvp.test.ts
~~~

Expected: FAIL because the current script accepts a pre-existing healthy connection without an environment token, uses the fallback PPID_MCP_ACCESS_TOKEN, does not expose a live postcondition helper, prints source and skill IDs, and emits the raw caught error.

- [ ] Step 3: Enforce token-only configuration and the Compose endpoint

Add:

~~~ts
export const PPID_ADAPTER_COMPOSE_ENDPOINT = "http://ppid-mcp-server:8001/mcp";

export function readPpidBootstrapConfig(env: NodeJS.ProcessEnv) {
  const endpoint = env.PPID_ADAPTER_ENDPOINT?.trim() || PPID_ADAPTER_COMPOSE_ENDPOINT;
  const bearerToken = env.PPID_ADAPTER_BEARER_TOKEN?.trim();
  if (!bearerToken || bearerToken.length < 32) {
    throw new Error("PPID_ADAPTER_BEARER_TOKEN with at least 32 characters is required.");
  }
  return { endpoint, bearerToken };
}
~~~

Use only PPID_ADAPTER_BEARER_TOKEN; do not read PPID_MCP_ACCESS_TOKEN and do not fall back to a healthy record already stored in Supabase. The optional endpoint override exists only for a deliberately configured non-Compose PPID deployment; the default and current Compose path remain exactly http://ppid-mcp-server:8001/mcp.

- [ ] Step 4: Put all publication behind successful sync and lifecycle calls

In main(), execute the following order after resolving the institution and active institution admin:

~~~ts
const { endpoint, bearerToken } = readPpidBootstrapConfig(process.env);
const synced = await syncPpidAdapterConnection({
  actorId: adminId,
  institutionId,
  institutionSlug: slug,
  endpoint,
  bearerToken,
}, createProductionPpidAdapterSyncPorts(supabase));

const sourceId = await ensureKnowledgeSource(supabase, institutionId, adminId, sourcePath);
const bootstrap = buildPpidMvpBootstrap({
  institutionId,
  adminId,
  connectionId: synced.connectionId,
  sourceId,
  discoveryRevision: synced.revision,
  toolsByName: synced.toolsByName,
  lockVersion: await loadGlobalAgentLockVersion(supabase),
});

const skillIds = await ensurePublishedSkills({
  supabase,
  institutionId,
  institutionSlug: slug,
  adminId,
  skills: bootstrap.skills,
  packages: bootstrap.packages,
});

const live = await loadLiveGovAgent(GLOBAL_AGENT_ID, GLOBAL_AGENT_ID);
assertPpidLivePostcondition({
  live,
  connectionId: synced.connectionId,
  toolsByName: synced.toolsByName,
});
~~~

Remove loadHealthyPpidAdapter, remove replaceRequiredScenarios and the direct required-scenario delete/insert path, and do not update the agent or create an application. The existing ensurePublishedSkills implementation must continue to use createSkillLifecycleService for create/save, unpublish an existing published canonical/legacy package before replacement, replace only the canonical skill fields, and call publish only after the package commit succeeds. It must use institutionScope({ institutionId, institutionSlug }) and GLOBAL_AGENT_ID for every lifecycle context. A health, auth, discovery-count, exact-catalog, or source-read failure therefore occurs before skill publication.

Make ensureKnowledgeSource fail when the supplied source file cannot be read or is empty; remove the generic fallback sentence so the bootstrap cannot seed a fabricated PPID policy source. Existing PPID Regulasi rows may be reused by title, but a new row must contain the supplied official source text.

- [ ] Step 5: Add the live-agent postcondition and safe report

Implement the postcondition with exact canonical-name and exact connection-tool checks:

~~~ts
export function assertPpidLivePostcondition(input: {
  live: Pick<LiveGovAgent, "skills" | "tools">;
  connectionId: string;
  toolsByName: PpidAdapterToolCatalog;
}): void {
  const canonicalNames = [
    "Permohonan Informasi Publik",
    "Pelacakan Status Permohonan",
    "Pengajuan Keberatan",
  ];
  const canonicalSkills = canonicalNames.map((name) =>
    input.live.skills.find((skill) => skill.name === name),
  );
  if (canonicalSkills.some((skill) => !skill || !skill.packageRevisionId)) {
    throw new Error("PPID live Skill postcondition failed.");
  }

  const adapterTools = input.live.tools.filter(
    (tool) => tool.connectionId === input.connectionId,
  );
  const actualNames = adapterTools.map((tool) => tool.name).sort();
  const expectedNames = [...PPID_ADAPTER_TOOL_NAMES].sort();
  if (
    actualNames.length !== expectedNames.length
    || actualNames.some((name, index) => name !== expectedNames[index])
    || adapterTools.some((tool) => !tool.available)
    || adapterTools.some((tool) => toolsByName[tool.name as PpidAdapterToolName] !== tool.id)
  ) {
    throw new Error("PPID live MCP tool postcondition failed.");
  }
}
~~~

Require each canonical live skill to have a non-empty packageRevisionId, and compare the adapter tool-name set to the exact seven names before comparing IDs. Format stdout as JSON with only these keys:

~~~json
{
  "connectionId": "00000000-0000-4000-8000-000000000701",
  "discoveryRevision": 12,
  "skills": [
    "Permohonan Informasi Publik",
    "Pelacakan Status Permohonan",
    "Pengajuan Keberatan"
  ],
  "verification": "passed"
}
~~~

Do not print the agent ID, lock version, source ID, skill IDs, endpoint, bearer token, raw tool payload, or credential error. Replace the top-level catch output with a stable generic failure message rather than serializing the caught error.

- [ ] Step 6: Run focused tests and commit the orchestration boundary

Run:

~~~bash
npm test --workspace @gemastik/platform-web -- tests/unit/bootstrap-ppid-mvp.test.ts
~~~

Expected: PASS for token-only configuration, Compose endpoint default, no stale-connection fallback, package publication ordering, exact live postcondition, and redacted output.

~~~bash
git add systems/platform/web/scripts/bootstrap-ppid-mvp.ts systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts
git commit -m "fix: gate PPID skill publication on live verification"
~~~

### Task 4: Add a confirmed-development read-only forward test

**Files:**
- Create systems/platform/web/tests/integration/ppid-bootstrap-forward.test.ts

**Interfaces:**
- Consumes: the published live result from loadLiveGovAgent, callRuntimeMcpTool, the discovered runtimeName values, and handleMutationInterruption.
- Produces: environment-gated evidence that public-information search and fictitious-ticket lookup use read-only discovered tools, while objection preparation stops at the confirmation gate and never invokes ppid.create_objection.

- [ ] Step 1: Write the gated forward test

Use the existing integration guard and require an explicit PPID_FORWARD_TEST=true opt-in in addition to SUPABASE_TEST_TARGET_CONFIRMED=true:

~~~ts
import { beforeAll, describe, expect, it } from "vitest";
import { callRuntimeMcpTool } from "@/lib/mcp/service";
import { loadLiveGovAgent } from "@/lib/gov-agent/live-agent";
import { handleMutationInterruption, initialGateState } from "@/lib/gov-agent/gatekeeper";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { integrationEnabled, stubServerEnv } from "./helpers/supabase";

const suite = integrationEnabled && process.env.PPID_FORWARD_TEST === "true"
  ? describe
  : describe.skip;

suite("PPID discovered read-only forward flows", () => {
  let live: Awaited<ReturnType<typeof loadLiveGovAgent>>;

  beforeAll(async () => {
    stubServerEnv();
    live = await loadLiveGovAgent(GLOBAL_AGENT_ID, GLOBAL_AGENT_ID);
  });

  function discoveredTool(name: string) {
    const tool = live.tools.find((candidate) => candidate.name === name);
    expect(tool).toBeDefined();
    expect(tool!.available).toBe(true);
    return tool!;
  }

  async function read(name: string, input: Record<string, unknown>) {
    const tool = discoveredTool(name);
    expect(tool.mutation).toBe(false);
    return callRuntimeMcpTool({
      qualifiedName: tool.runtimeName,
      input,
      mutation: false,
      confirmed: false,
    });
  }

  it("searches official public information without a mutation", async () => {
    const result = await read("ppid.search_public_information", {
      search: "PPID",
      decision: "all",
      page: 1,
      page_size: 1,
    });
    expect(result.status).not.toBe("unknown");
  });

  it("looks up a fictitious ticket without claiming a status", async () => {
    const result = await read("ppid.lookup_status", {
      ticket_number: "PPID-FORWARD-DO-NOT-SUBMIT",
    });
    expect(result.status).not.toBe("unknown");
  });

  it("prepares an objection and stops at consent", () => {
    const skill = live.skills.find((candidate) => candidate.name === "Pengajuan Keberatan");
    expect(skill).toBeDefined();
    expect(skill!.fields.filter((field) => field.required).map((field) => field.fieldKey)).toEqual([
      "nomor_permohonan", "nama_lengkap", "email", "alamat", "no_telpon",
      "jenis_keberatan", "alasan_keberatan", "kasus_posisi",
    ]);

    const mutation = discoveredTool("ppid.create_objection");
    expect(mutation.mutation).toBe(true);
    const gate = handleMutationInterruption({
      gate: initialGateState(),
      live,
      operation: mutation.runtimeName,
      args: {
        nomor_permohonan: "PPID-FORWARD-DO-NOT-SUBMIT",
        nama_lengkap: "Warga Uji",
        email: "warga-forward@example.invalid",
        alamat: "Jalan Uji Nomor 1",
        no_telpon: "0812345678",
        jenis_keberatan: skill!.fields.find((field) => field.fieldKey === "jenis_keberatan")!.validation.options![0],
        alasan_keberatan: "Alasan keberatan untuk pengujian gerbang tanpa pengiriman.",
        kasus_posisi: "Kasus posisi untuk pengujian gerbang tanpa pengiriman.",
      },
      linkedDocumentFieldKeys: [],
    });
    expect(gate.decision.kind).toBe("prompt");
    expect(gate.decision.kind === "prompt" && gate.decision.prompt.kind).toBe("consent");
  });
});
~~~

The test deliberately contains no call to either write operation. It uses a fictitious ticket and non-real email only; it must not create Supabase citizen fixtures or submit a PPID request.

- [ ] Step 2: Run the test in its default skipped mode

Run:

~~~bash
npm run test:integration --workspace @gemastik/platform-web -- tests/integration/ppid-bootstrap-forward.test.ts
~~~

Expected: PASS with the suite skipped when the explicit development target and forward-test flags are absent.

- [ ] Step 3: Run the forward test only after real bootstrap verification

After Task 5's Compose bootstrap succeeds, run the same command with the confirmed development environment:

~~~bash
SUPABASE_TEST_TARGET_CONFIRMED=true \
PPID_FORWARD_TEST=true \
npm run test:integration --workspace @gemastik/platform-web -- tests/integration/ppid-bootstrap-forward.test.ts
~~~

Expected: PASS for the two read operations and consent prompt; no write tool call or real citizen record is created.

- [ ] Step 4: Commit the forward-test boundary

~~~bash
git add systems/platform/web/tests/integration/ppid-bootstrap-forward.test.ts
git commit -m "test: forward-test PPID reads without mutation"
~~~

### Task 5: Run validators, live provisioning, and final verification

**Files:**
- Verify systems/platform/web/lib/mcp/service.ts
- Verify systems/platform/web/scripts/bootstrap-ppid-mvp.ts
- Verify systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts
- Verify systems/platform/web/tests/integration/ppid-bootstrap-forward.test.ts

**Interfaces:**
- Consumes: the completed strict sync, discovered-ID builder, lifecycle bootstrap, live postcondition, and forward-test contracts.
- Produces: focused test evidence, package-validator evidence, and one redacted real-bootstrap report.

- [ ] Step 1: Run the focused platform test set

Run:

~~~bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/bootstrap-ppid-mvp.test.ts \
  tests/unit/mcp-service.test.ts \
  tests/unit/mcp-gateway.test.ts \
  tests/unit/gov-agent-gatekeeper.test.ts \
  tests/unit/gov-agent-mutation-dispatch.test.ts
~~~

Expected: PASS, with no test invoking ppid.create_information_request or ppid.create_objection.

- [ ] Step 2: Run typecheck and lint

Run:

~~~bash
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
~~~

Expected: PASS with no new TypeScript errors, unused imports, or unsafe any introduced by the catalog types.

- [ ] Step 3: Run both Skill Creator validators against generated packages

Use a temporary directory outside the repository and generate package files from the pure builder; do not commit the generated package directories:

~~~bash
PACKAGE_TMP=$(mktemp -d)
trap 'rm -rf "$PACKAGE_TMP"' EXIT
export PACKAGE_TMP

cd systems/platform/web
npx tsx --conditions=react-server -e '
import { mkdirSync, writeFileSync } from "node:fs";
import { buildPpidMvpBootstrap } from "./scripts/bootstrap-ppid-mvp.ts";
import { PPID_ADAPTER_TOOL_NAMES } from "./lib/mcp/service.ts";

const toolsByName = Object.fromEntries(PPID_ADAPTER_TOOL_NAMES.map((name) => [name, crypto.randomUUID()]));
const result = buildPpidMvpBootstrap({
  institutionId: crypto.randomUUID(),
  adminId: crypto.randomUUID(),
  connectionId: crypto.randomUUID(),
  sourceId: crypto.randomUUID(),
  discoveryRevision: 1,
  toolsByName,
  lockVersion: 1,
});
for (const pkg of result.packages) {
  const directory = process.env.PACKAGE_TMP + "/" + pkg.name;
  mkdirSync(directory + "/references", { recursive: true });
  for (const file of pkg.files) writeFileSync(directory + "/" + file.path, file.text, "utf8");
}
'

for package_dir in "$PACKAGE_TMP"/*; do
  python3 ../../skills-reference/openai-skill-creator/scripts/quick_validate.py "$package_dir"
  python3 ../../skills-reference/anthropic-skill-creator/scripts/quick_validate.py "$package_dir"
done
~~~

Expected: both validators report valid for all three generated SKILL.md files, and the package directories contain no README or extra file.

- [ ] Step 4: Run the real Compose bootstrap with a supplied token

Confirm the development Compose/Supabase target before running this command. Pass the token through the shell environment; do not paste it into the command, transcript, or captured evidence:

~~~bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env exec \
  -e PPID_ADAPTER_BEARER_TOKEN \
  platform-web \
  npm run bootstrap:ppid-mvp --workspace @gemastik/platform-web -- \
  pemkab-bojonegoro /usr/src/app/docs/operations/ppid-integration.md
~~~

Expected: the command synchronizes PPID Adapter to http://ppid-mcp-server:8001/mcp, performs a healthy check, discovers exactly seven real tools, publishes the three canonical packages, loads the live agent, and prints only the JSON report keys from Task 3. It must not call a citizen mutation. A health, auth, rate-limit, discovery-count, catalog, or package failure must exit non-zero before package publication.

- [ ] Step 5: Run the confirmed-development forward test and inspect only safe evidence

Run the Task 4 command with the confirmed development flags. Record only the connection ID, discovery revision, three skill names, verification result, and pass/fail status. Do not record the bearer token, endpoint credential material, NIK, request body, attachment bytes, raw MCP payload, or transcript.

- [ ] Step 6: Commit the verified implementation

~~~bash
git add systems/platform/web/lib/mcp/service.ts \
  systems/platform/web/scripts/bootstrap-ppid-mvp.ts \
  systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts \
  systems/platform/web/tests/integration/ppid-bootstrap-forward.test.ts
git commit -m "feat: connect Bojonegoro global agent to PPID MCP skills"
~~~

## Self-Review Checklist

- Spec coverage: connection sync, exact seven-tool discovery, discovered IDs, three canonical packages, two package references, public-information search, status tracking, objection verification, statistics routing, document policy copy, explicit write confirmation, error stop/handoff guidance, no automatic unknown-mutation retry, live-agent postcondition, package validators, forward tests, and redacted reporting are each assigned above.
- Scope coverage: no new umbrella skill, global-agent architecture, PPID server change, database migration, UI route, real citizen request, or package README is introduced.
- Completeness scan: all commands use concrete repository paths, service names, skill names, tool names, and environment variable names; the plan contains no unresolved markers or deferred implementation step.
- Type consistency: the service returns PpidAdapterToolCatalog; the builder consumes the same catalog and discovery revision; the postcondition compares the same catalog against LiveGovAgent.tools; the main sequence passes the exact returned fields through each boundary.
- Failure ordering: health and discovery complete before knowledge creation and Skill lifecycle publication; the only final report is emitted after loadLiveGovAgent passes.
