# AI Skill Creator Session Shell Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking.

**Goal:** Replace the browser-supplied Creator working package and separate AI-plane sandbox with a process-local, page-bound workspace session whose only agent filesystem capability is exec_shell inside a Bubblewrap/seccomp runtime in platform-web.

**Architecture:** A process-local CreatorWorkspaceManager owns opaque sessions, authorization metadata, mutexes, stable checkpoints, versioning, manifest scans, cleanup, and atomic promotion. A separate CreatorShellExecutor receives only an operation-directory path and a command, then launches the fixed Bash entrypoint inside a minimal no-network Bubblewrap root; it never knows the admin, Skill, workflow, or NDJSON protocol. HTTP routes authorize every request and delegate filesystem work to the manager, while the browser keeps transcript/activity state and the last accepted snapshot in memory and sends only session/version/context data to the AI route.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript 6, Zod 4, Node.js child_process, local filesystem and fs/promises, Bubblewrap, seccomp/libseccomp, Docker Compose, Supabase Postgres/Storage for existing Skill lifecycle data, Vitest, Testing Library, Playwright, and Python 3 only inside the shell runtime.

Run web test/build commands from systems/platform/web. Run git commands from the repository root using repository-relative paths; when a task shows a short path in a git command, prefix it with systems/platform/web/ if the command is run from the root.

## Global Constraints

- Lokasi workspace: filesystem lokal container platform-web.
- Kepemilikan: satu workspace untuk satu sesi, admin, resource scope, dan target Skill.
- Durasi: page-bound, process-local, idle TTL 30 menit.
- Akses agent: satu tool exec_shell; semua operasi file agent dilakukan melalui Bash.
- Runtime: Bash, Node.js, Python 3, dan utilitas filesystem minimum.
- Isolasi: Bubblewrap + seccomp + namespace tanpa network + environment bersih + resource limits.
- Konsistensi: mutex per sesi, optimistic workspaceVersion, dan checkpoint atomik per operasi.
- Deployment: satu replica; sesi hilang saat restart.
- Cutover: tool lama dan service sandbox dihapus langsung; workflow aktif diganti paksa.
- command wajib UTF-8, tidak kosong, tanpa NUL, dan maksimal 32 KiB.
- Server selalu menjalankan /usr/bin/bash --noprofile --norc -c dengan current working directory /workspace.
- Agent tidak dapat memilih executable launcher, environment, directory, network, timeout, mount, user, atau resource limit.
- Satu pemanggilan memiliki wall timeout tetap 300 detik.
- stdout dan stderr masing-masing dibatasi 1 MiB.
- CPU 2 logical CPU, memory/address space 1 GiB, process 128, operation workspace 512 MiB, wall time 300 detik, stdout 1 MiB, dan stderr 1 MiB.
- Hasil hanya dipromosikan jika exit code 0, tidak terkena limit, policy filesystem lulus, SKILL.md tetap regular text file di root, dan manifest/checksum berhasil dihitung.
- Maksimal 5.000 file dan total paket maksimal 20 MiB.
- Tidak ada session table, local/session storage, shared volume, container executor terpisah, terminal interaktif, PTY, background job, daemon, atau proses yang bertahan setelah satu pemanggilan tool selesai.
- AI tidak memperoleh tool save, publish, unpublish, archive, restore, duplicate, delete, atau operasi lifecycle Skill lain.
- Tidak ada compatibility alias atau masa deprecation untuk tool Creator lama.
- Bila Bubblewrap, namespace, atau seccomp tidak tersedia, executor fail closed dan editor manual, validasi, serta save tetap berfungsi.
- Deployment restart mengakhiri seluruh sesi lama; workspace ephemeral tidak dipulihkan oleh server.

---

## File Map

### New web runtime and route files

- Create systems/platform/web/lib/skill-creator/workspace-contracts.ts — limits, opaque session schemas, snapshot/patch schemas, shell outcome types, and stable error codes.
- Create systems/platform/web/lib/skill-creator/workspace-policy.ts — checkpoint cloning, filesystem scanning, NFC/path policy, manifest/diff/checksum generation, and seed/recovery materialization.
- Create systems/platform/web/lib/skill-creator/shell-executor.ts — fixed Bubblewrap/seccomp launcher, process-group control, output limits, timeout/resource classification, and abort handling.
- Create systems/platform/web/lib/skill-creator/workspace-manager.ts — process-local registry, session mutexes, checkpoint promotion, cleanup, and stable package reads.
- Create systems/platform/web/lib/skill-creator/session-service.ts — route-facing authorization/materialization workflow.
- Create systems/platform/web/app/api/skill-creator/sessions/route.ts — create-session endpoint.
- Create systems/platform/web/app/api/skill-creator/sessions/[sessionId]/route.ts — authenticated session read endpoint.
- Create systems/platform/web/app/api/skill-creator/sessions/[sessionId]/files/route.ts — optimistic manual patch endpoint.
- Create systems/platform/web/app/api/skill-creator/sessions/[sessionId]/stop/route.ts — explicit/page-unload cleanup endpoint.
- Create systems/platform/web/creator-runtime/seccomp.json — inner shell syscall allowlist with default deny/kill behavior.
- Create systems/platform/web/scripts/compile-creator-shell-seccomp.py — deterministic libseccomp-to-BPF build helper.
- Create systems/platform/web/components/skill-creator/workspace-client.ts — browser create/read/patch/stop helpers and response validation.
- Create systems/platform/web/supabase/migrations/20260803090000_skill_creator_exec_shell_workflow.sql — forced immutable default workflow revision migration.

### Modified web runtime, lifecycle, and UI files

- Modify systems/platform/web/lib/skill-creator/contracts.ts, auth.ts, model.ts, prompt.ts, tools.ts, orchestrator.ts, production.ts, ndjson.ts, and workflow.ts.
- Modify systems/platform/web/lib/skills/types.ts, schema.ts, validator.ts, repository.ts, service.ts, and editor-state.ts.
- Modify systems/platform/web/app/api/skill-creator/run/route.ts.
- Modify both Skill action modules under systems/platform/web/app/(management)/platform/skills/actions.ts and systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts.
- Modify all four Skill Creator page files under the platform and workspace Skill routes.
- Modify components/skill-creator/reducer.ts, stream-client.ts, skill-creator-workspace.tsx, activity-card.tsx, creator-header.tsx, and artifact-drawer.tsx.
- Modify systems/platform/web/Dockerfile, systems/platform/compose.yml, systems/platform/web/lib/env.ts, both environment examples, Playwright configuration, and verify-skill-creator.mjs.
- Modify the current Creator unit, integration, component, acceptance, E2E, Compose, release, and project-contract tests.

### Deleted legacy Creator sandbox files

- Delete systems/platform/web/lib/skill-creator/sandbox-client.ts and tests/unit/skill-creator-sandbox-client.test.ts.
- Delete systems/platform/web/lib/skill-creator/file-operations.ts and tests/unit/skill-creator-file-operations.test.ts; structured manual patches move to workspace-contracts.ts and workspace-policy.ts.
- Delete systems/platform/web/tests/e2e/helpers/creator-sandbox-server.ts.
- Delete systems/ai-plane/app/creator_sandbox/, creator-sandbox.Dockerfile, creator-sandbox-seccomp.json, creator-sandbox-docker-seccomp.json, scripts/compile-creator-sandbox-seccomp.py, and all Creator sandbox Python contract/security/unit fixtures.
- Preserve the unrelated general management sandbox under systems/platform/web/lib/sandbox/.

## Shared Interfaces

Keep these names exact across tasks so route, manager, tool, save, and browser work can be implemented independently.

~~~ts
export const CREATOR_TOOL_NAMES = [
  "ask_admin",
  "exec_shell",
  "search_knowledge",
  "call_read_only_mcp",
  "define_test_cases",
  "run_validation",
  "run_behavioral_evaluation",
  "report_ready",
] as const;

export type CreatorSessionAuth = {
  actorId: string;
  scope: ResourceScope;
  sessionId: string;
};

export type CreatorWorkspaceSeedFile = {
  path: string;
  mimeType: string;
  bytes: Uint8Array;
};

export type CreatorWorkspaceFile = {
  id: string;
  path: string;
  mimeType: string;
  byteSize: number;
  checksum: string;
  isText: boolean;
  text: string | null;
  contentBase64: string | null;
};

export type CreatorWorkspaceSnapshot = {
  workspaceVersion: number;
  rootChecksum: string;
  files: CreatorWorkspaceFile[];
};

export type CreatorWorkspacePatchOperation = z.infer<typeof creatorWorkspacePatchOperationSchema>;

export type CreatorShellExecutionResult = {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
  resourceLimit: "cpu" | "memory" | "process" | "file" | "none";
};

export type CreatorWorkspaceCommandOutcome = {
  execution: CreatorShellExecutionResult;
  promoted: boolean;
  workspaceVersion: number;
  snapshot: CreatorWorkspaceSnapshot;
  rootChecksum: string;
  changedPaths: string[];
  diff: CreatorWorkspaceDiff;
  errorCode: CreatorWorkspaceErrorCode | null;
};

export type CreatorWorkspaceDiff = {
  created: string[];
  updated: string[];
  deleted: string[];
  renamed: Array<{ from: string; to: string }>;
};

export type CreatorWorkspaceTarget = {
  agentId: string;
  skillId: string | null;
  packageId: string | null;
  baselineRevisionId: string | null;
  expectedLockVersion: number;
};

export type CreatorSessionInfo = {
  sessionId: string;
  workflowRevisionId: string;
  target: CreatorWorkspaceTarget;
  snapshot: CreatorWorkspaceSnapshot;
};

export type CreatorWorkspaceManager = {
  createSession(input: {
    actorId: string;
    scope: ResourceScope;
    workflowRevisionId: string;
    target: CreatorWorkspaceTarget;
    seedFiles: CreatorWorkspaceSeedFile[];
  }): Promise<CreatorSessionInfo>;
  getSession(input: CreatorSessionAuth): Promise<CreatorSessionInfo>;
  readStablePackage(input: CreatorSessionAuth & { expectedWorkspaceVersion: number }): Promise<{
    info: CreatorSessionInfo;
    files: CreatorWorkspaceSeedFile[];
  }>;
  executeShell(input: CreatorSessionAuth & {
    expectedWorkspaceVersion: number;
    command: string;
    signal: AbortSignal;
  }): Promise<CreatorWorkspaceCommandOutcome>;
  applyManualPatch(input: CreatorSessionAuth & {
    expectedWorkspaceVersion: number;
    operations: CreatorWorkspacePatchOperation[];
  }): Promise<CreatorSessionInfo>;
  stop(input: CreatorSessionAuth): Promise<void>;
  sweepExpired(now?: Date): Promise<void>;
  cleanupOrphans(now?: Date): Promise<void>;
};

export type CreatorShellExecutor = {
  run(input: {
    operationPath: string;
    command: string;
    signal: AbortSignal;
  }): Promise<CreatorShellExecutionResult>;
};
~~~

---

### Task 1: Replace the Creator protocol with session/version and exec_shell contracts

**Files:**
- Create: systems/platform/web/lib/skill-creator/workspace-contracts.ts
- Modify: systems/platform/web/lib/skill-creator/contracts.ts
- Modify: systems/platform/web/lib/skills/types.ts
- Modify: systems/platform/web/lib/skills/schema.ts
- Modify: systems/platform/web/lib/skills/validator.ts
- Test: systems/platform/web/tests/unit/skill-creator-contracts.test.ts
- Test: systems/platform/web/tests/unit/skill-creator-workspace-policy.test.ts

**Interfaces:**
- Consumes: existing CreatorMode, transcript/context/evaluation schemas, ResourceScope, and SkillWorkingFile.
- Produces: CREATOR_TOOL_NAMES, CreatorWorkspaceFile, CreatorWorkspaceSnapshot, CreatorWorkspacePatchOperation, CreatorSessionCreateRequest, CreatorRunRequest, CreatorSessionInfo, CreatorWorkspaceErrorCode, and event payloads carrying sessionId/workspaceVersion.

- [ ] Step 1: Write failing contract tests for the new tool and request shapes.

~~~ts
it("exposes only the eight current Creator capabilities", () => {
  expect(CREATOR_TOOL_NAMES).toEqual([
    "ask_admin", "exec_shell", "search_knowledge", "call_read_only_mcp",
    "define_test_cases", "run_validation", "run_behavioral_evaluation", "report_ready",
  ]);
  expect(CREATOR_TOOL_NAMES).not.toContain("read_working_files");
  expect(CREATOR_TOOL_NAMES).not.toContain("apply_working_file_operations");
  expect(CREATOR_TOOL_NAMES).not.toContain("run_closed_sandbox_check");
});

it("accepts a run request without a client working package", () => {
  const result = creatorRunRequestSchema.safeParse({
    version: CREATOR_PROTOCOL_VERSION,
    sessionId: "creator-session-test",
    operationId: crypto.randomUUID(),
    expectedWorkspaceVersion: 1,
    scope: { kind: "platform" },
    mode: "collaborative",
    transcript: [],
    context: [],
    testCases: [],
    evaluationResults: [],
    boundaryInstruction: null,
  });
  expect(result.success).toBe(true);
  expect(result.success && "workingFiles" in result.data).toBe(false);
});

it("rejects a shell command with NUL or more than 32 KiB", () => {
  expect(execShellInputSchema.safeParse({ command: "printf '\0'" }).success).toBe(false);
  expect(execShellInputSchema.safeParse({ command: "x".repeat(32 * 1024 + 1) }).success).toBe(false);
});
~~~

Run: npx vitest run tests/unit/skill-creator-contracts.test.ts -v

Expected: FAIL because the old ten-tool schema still requires workingFiles and has no session/exec-shell schemas.

- [ ] Step 2: Add strict workspace/session schemas and stable error codes.

Define the limits exactly once in workspace-contracts.ts:

~~~ts
export const CREATOR_WORKSPACE_LIMITS = {
  commandBytes: 32 * 1024,
  maxFiles: 5_000,
  maxPackageBytes: 20 * 1024 * 1024,
  maxOperationBytes: 512 * 1024 * 1024,
  wallTimeMs: 300_000,
  stdoutBytes: 1 * 1024 * 1024,
  stderrBytes: 1 * 1024 * 1024,
  idleMs: 30 * 60 * 1000,
  sweepMs: 5 * 60 * 1000,
} as const;

export const creatorWorkspacePatchOperationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("create"), path: normalizedSkillPathSchema, mimeType: z.string().min(1).max(255), text: z.string().nullable(), contentBase64: z.string().nullable() }).strict(),
  z.object({ kind: z.literal("update"), path: normalizedSkillPathSchema, beforeChecksum: z.string().regex(/^[a-f0-9]{64}$/), mimeType: z.string().min(1).max(255), text: z.string().nullable(), contentBase64: z.string().nullable() }).strict(),
  z.object({ kind: z.literal("rename"), from: normalizedSkillPathSchema, to: normalizedSkillPathSchema, beforeChecksum: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  z.object({ kind: z.literal("delete"), path: normalizedSkillPathSchema, beforeChecksum: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
]);

export const creatorWorkspaceSnapshotSchema = z.object({
  workspaceVersion: z.number().int().positive(),
  rootChecksum: z.string().regex(/^[a-f0-9]{64}$/),
  files: z.array(creatorWorkspaceFileSchema).min(1).max(CREATOR_WORKSPACE_LIMITS.maxFiles),
}).strict();

export type CreatorWorkspaceErrorCode =
  | "CREATOR_SESSION_GONE"
  | "CREATOR_WORKSPACE_CONFLICT"
  | "CREATOR_WORKSPACE_POLICY_DENIED"
  | "CREATOR_SHELL_UNAVAILABLE"
  | "CREATOR_SHELL_TIMEOUT"
  | "CREATOR_SHELL_RESOURCE_LIMIT"
  | "CREATOR_SHELL_OUTPUT_LIMIT";
~~~

A binary snapshot carries contentBase64 for recovery, while text carries text and contentBase64 null. Add a workspace origin variant to SkillFileOrigin containing only sessionId and checksum, and keep ordinary save/import origins unchanged.

- [ ] Step 3: Rewrite the Creator request/event schemas.

Replace the old tool list and file/sandbox result types in contracts.ts. CreatorRunRequest contains version, opaque sessionId, operationId, expectedWorkspaceVersion, scope, mode, transcript, context, test/evaluation state, and boundaryInstruction; it does not contain workingFiles, validation, target, or a client-selected workflow revision. Add exec_shell({ command: string }), change error subsystem sandbox to shell, and add workspaceVersion to working_files_changed and operation_completed.

Use the existing strict event-envelope builder but add session identity and protocol version:

~~~ts
const creatorEventEnvelopeSharedFields = {
  version: z.literal(CREATOR_PROTOCOL_VERSION),
  eventId: z.uuid(),
  sessionId: z.string().min(16).max(128),
  operationId: z.uuid(),
  sequence: z.number().int().nonnegative(),
  createdAt: z.iso.datetime({ offset: true }),
};
~~~

- [ ] Step 4: Run focused contract tests and commit.

Run: npx vitest run tests/unit/skill-creator-contracts.test.ts -v

Expected: PASS for schema/contract cases.

~~~bash
git add lib/skill-creator/workspace-contracts.ts lib/skill-creator/contracts.ts lib/skills/types.ts lib/skills/schema.ts lib/skills/validator.ts tests/unit/skill-creator-contracts.test.ts
git commit -m "feat: define Creator session shell contracts"
~~~

### Task 2: Build the checkpoint filesystem policy and manifest engine

**Files:**
- Create: systems/platform/web/lib/skill-creator/workspace-policy.ts
- Test: systems/platform/web/tests/unit/skill-creator-workspace-policy.test.ts
- Test: systems/platform/web/tests/unit/skill-creator-workspace-manager.test.ts for shared scan fixtures

**Interfaces:**
- Consumes: CreatorWorkspaceSeedFile, CreatorWorkspacePatchOperation, CREATOR_WORKSPACE_LIMITS, rootChecksum, and sha256.
- Produces: materializeWorkspaceSeed(root, files), cloneCheckpoint(source, destination), scanWorkspace(root), applyWorkspacePatch(root, operations), and buildWorkspaceDiff(previousManifest, nextManifest).

- [ ] Step 1: Write failing scan and policy tests.

~~~ts
it.each([
  ["../escape.txt", "CREATOR_WORKSPACE_POLICY_DENIED"],
  ["/absolute.txt", "CREATOR_WORKSPACE_POLICY_DENIED"],
  ["folder/../escape.txt", "CREATOR_WORKSPACE_POLICY_DENIED"],
])("rejects path %s", async (path, code) => {
  const root = await makeTempWorkspace();
  await expect(writeTestFile(root, path, "x")).rejects.toMatchObject({ code });
});

it("rejects NFC collisions, symlinks, hardlinks, and special files", async () => {
  const root = await makeTempWorkspace();
  await writeRawFile(root, "e\u0301.txt", Buffer.from("a"));
  await writeRawFile(root, "é.txt", Buffer.from("b"));
  await expect(scanWorkspace(root)).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
});

it("requires one root SKILL.md and enforces count/package/operation ceilings", async () => {
  const root = await makeTempWorkspace();
  await writeRawFile(root, "notes.txt", Buffer.from("ok"));
  await expect(scanWorkspace(root)).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
});
~~~

Run: npx vitest run tests/unit/skill-creator-workspace-policy.test.ts -v

Expected: FAIL because scanning, NFC collision detection, and promotion policy do not exist.

- [ ] Step 2: Implement safe seed materialization and checkpoint cloning.

Use mkdir with mode 0700, validate every relative path before opening a file, create files with mode 0600, and write through a temporary file followed by rename. Do not use fs.cp with symlink dereferencing for untrusted content; walk regular files and copy bytes explicitly. The seed/recovery path must reject a binary file without contentBase64, decode strict base64, verify byteSize and checksum, and never accept an id or path supplied as an absolute filesystem locator.

~~~ts
export async function materializeWorkspaceSeed(
  root: string,
  files: CreatorWorkspaceSeedFile[],
): Promise<void> {
  for (const file of files) {
    const relative = assertCanonicalWorkspacePath(file.path);
    const target = await openRegularTarget(root, relative, { create: true, mode: 0o600 });
    await writeAndRename(target, file.bytes);
  }
  await scanWorkspace(root);
}
~~~

- [ ] Step 3: Implement the scanner, manifest, diff, and public snapshot conversion.

Walk with lstat, reject every symlink, socket, device, FIFO, and file with nlink greater than one, reject non-NFC names and duplicate NFC-relative paths, require all paths under the supplied root, enforce 5,000 files/20 MiB/512 MiB, and require exactly one UTF-8 regular SKILL.md at root. For each file compute sha256(bytes), classify strict UTF-8 text, and include base64 only for binary public snapshots. Compute the root checksum through the existing sorted path + NUL + checksum + NUL + byteSize + LF format. buildWorkspaceDiff returns created, updated, deleted, and renamed candidates as relative paths only.

- [ ] Step 4: Implement manual patch application against a cloned checkpoint.

For create/update, require exactly one of text/contentBase64 according to the bytes; for rename/delete, compare beforeChecksum against the current regular file before mutating. Reject deletion or rename of SKILL.md, duplicate destinations, stale checksums, and any patch that fails the final scan. Return the normalized operation list and changed paths; the manager decides whether to promote it.

- [ ] Step 5: Run policy tests and commit.

Run: npx vitest run tests/unit/skill-creator-workspace-policy.test.ts -v

Expected: PASS, including no-op checksum equality, path normalization, special-file rejection, file-count/size rejection, SKILL.md protection, and manifest diff cases.

~~~bash
git add lib/skill-creator/workspace-policy.ts tests/unit/skill-creator-workspace-policy.test.ts
git commit -m "feat: add Creator workspace checkpoint policy"
~~~

### Task 3: Implement the fixed Bubblewrap shell executor

**Files:**
- Create: systems/platform/web/lib/skill-creator/shell-executor.ts
- Test: systems/platform/web/tests/unit/skill-creator-shell-executor.test.ts
- Modify: systems/platform/web/lib/skill-creator/workspace-contracts.ts if execution result types need to be exported there

**Interfaces:**
- Consumes: CreatorShellExecutor, CREATOR_WORKSPACE_LIMITS, an injected spawn/clock dependency for unit tests, and fixed runtime-root/seccomp paths.
- Produces: createCreatorShellExecutor(options), validateShellCommand(command), CreatorShellExecutionResult, and CreatorShellExecutor.run({ operationPath, command, signal }).

- [ ] Step 1: Write failing executor tests for command contract and launcher invariants.

~~~ts
it("always launches the fixed Bash command in /workspace", async () => {
  const spawn = vi.fn(fakeSuccessfulSpawn);
  const executor = createCreatorShellExecutor({
    spawn,
    bwrapPath: "/usr/bin/bwrap",
    runtimeRoot: "/opt/creator-runtime",
    seccompPath: "/opt/creator-shell-seccomp.bpf",
  });
  await executor.run({ operationPath: "/tmp/operation", command: "printf ok", signal: new AbortController().signal });
  const argv = spawn.mock.calls[0]![0] as string[];
  expect(argv).toContain("--chdir");
  expect(argv).toContain("/workspace");
  expect(argv.slice(-6, -1)).toEqual(["--", "/usr/bin/bash", "--noprofile", "--norc", "-c"]);
  expect(argv).not.toContain("--network");
});

it("kills the complete process group on abort and classifies timeout/output limits", async () => {
  const executor = createCreatorShellExecutor({ spawn: fakeLongRunningSpawn, ...testPaths });
  const controller = new AbortController();
  const pending = executor.run({ operationPath: "/tmp/operation", command: "sleep 999", signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: "CREATOR_SHELL_TIMEOUT" });
  expect(processKillGroup).toHaveBeenCalledWith(expect.any(Number), "SIGKILL");
});
~~~

Run: npx vitest run tests/unit/skill-creator-shell-executor.test.ts -v

Expected: FAIL because the fixed launcher and process-group behavior do not exist.

- [ ] Step 2: Validate UTF-8/size input before spawning.

validateShellCommand rejects an empty/whitespace-only command, NUL, invalid UTF-8 round trips, and a UTF-8 byte length above 32 KiB. The caller cannot supply argv, cwd, environment, mounts, timeout, resource limits, or a runtime name.

- [ ] Step 3: Build fixed Bubblewrap argv and process controls.

Build the launcher from implementation-owned values only:

~~~ts
const bwrapArgs = [
  bwrapPath,
  "--die-with-parent",
  "--new-session",
  "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-net",
  "--cap-drop", "ALL",
  "--ro-bind", runtimeRoot, "/",
  "--bind", operationPath, "/workspace",
  "--tmpfs", "/tmp",
  "--proc", "/proc",
  "--dev", "/dev",
  "--clearenv",
  "--setenv", "PATH", "/usr/local/bin:/usr/bin:/bin",
  "--setenv", "HOME", "/tmp",
  "--setenv", "LC_ALL", "C.UTF-8",
  "--setenv", "CI", "1",
  "--chdir", "/workspace",
  "--seccomp", String(seccompFd),
  "--", "/usr/bin/bash", "--noprofile", "--norc", "-c", command,
];
~~~

Launch detached so the child process group can be killed, apply the fixed CPU/address-space/process/file ceilings through the implementation-owned launcher before Bubblewrap, set a 300-second wall timer, cap each output pipe at 1 MiB, and classify CREATOR_SHELL_TIMEOUT, CREATOR_SHELL_RESOURCE_LIMIT, and CREATOR_SHELL_OUTPUT_LIMIT. Convert output through UTF-8 replacement and existing Creator sanitization before returning it as untrusted data.

- [ ] Step 4: Handle missing prerequisites and abort safely.

Map missing Bubblewrap, seccomp profile, or unsupported namespace setup to CREATOR_SHELL_UNAVAILABLE; do not fall back to direct host execution. On abort or timeout, kill the entire process group, wait for descendants to exit, close pipes, and return without a promotion decision. Never log the command or output.

- [ ] Step 5: Run executor tests and commit.

Run: npx vitest run tests/unit/skill-creator-shell-executor.test.ts -v

Expected: PASS for fixed argv, clean environment, no-network namespace flags, timeout/resource/output limits, process-group kill, and fail-closed prerequisite errors.

~~~bash
git add lib/skill-creator/shell-executor.ts lib/skill-creator/workspace-contracts.ts tests/unit/skill-creator-shell-executor.test.ts
git commit -m "feat: add fixed Creator shell executor"
~~~

### Task 4: Put the minimum shell runtime in the platform-web image

**Files:**
- Create: systems/platform/web/creator-runtime/seccomp.json
- Create: systems/platform/web/scripts/compile-creator-shell-seccomp.py
- Modify: systems/platform/web/Dockerfile
- Modify: systems/platform/compose.yml
- Test: systems/platform/web/tests/unit/docker-runtime.test.ts
- Test: systems/platform/web/tests/integration/skill-creator-shell-isolation.test.ts

**Interfaces:**
- Consumes: shell-executor.ts paths /opt/creator-runtime and /opt/creator-shell-seccomp.bpf.
- Produces: development and production platform-web images containing Bubblewrap, Bash, Node.js, Python 3, minimum filesystem utilities, shared libraries, and a compiled inner seccomp filter, with no application source/credentials mounted into the inner root.

- [ ] Step 1: Write failing image and smoke-test contracts.

~~~ts
it("builds the shell runtime in development and production stages", () => {
  const dockerfile = fs.readFileSync("Dockerfile", "utf8");
  expect(dockerfile).toContain("/opt/creator-runtime");
  expect(dockerfile).toContain("bubblewrap");
  expect(dockerfile).toContain("python3");
  expect(dockerfile).not.toContain("creator-sandbox");
});
~~~

The integration smoke test must execute real commands when prerequisites are available and assert: Bash can read/write the operation workspace, node and python3 execute, env contains only the fixed allowlist, /usr/src/app and parent /proc data are unavailable, DNS/TCP/UDP/Unix-socket access fails, and SKILL.md is accessible only through /workspace.

Run: npx vitest run tests/unit/docker-runtime.test.ts tests/integration/skill-creator-shell-isolation.test.ts -v

Expected: FAIL because the runtime is not present in the current platform-web image and the old implementation lives in AI plane.

- [ ] Step 2: Add a pinned runtime-builder stage and deterministic root assembly.

Use a pinned Debian Bookworm-compatible builder with bubblewrap, libseccomp2, libseccomp-dev, Bash, Node.js, Python 3, coreutils, findutils, sed, and diffutils. Copy only executable files, required dynamic libraries, Python standard library, Node runtime/module files, locale data needed for C.UTF-8, and empty mountpoint directories into /opt/creator-runtime. Compile the BPF profile during image build and copy it to /opt/creator-shell-seccomp.bpf; do not copy web source, source maps, env files, Supabase keys, Docker sockets, or the parent root into that directory.

- [ ] Step 3: Port the inner syscall policy under a non-sandbox name.

Rename the allowlist concept to creator-shell-seccomp, preserve the default kill action, and include only syscalls required by the fixed Bash/Node/Python/filesystem runtime. The compiler must fail the image build when libseccomp is missing or a required syscall cannot be resolved; unknown syscalls are not silently accepted into production. Keep JSON source and generated BPF together in the image for deterministic inspection, but never expose their absolute paths to the browser/model.

- [ ] Step 4: Harden the platform-web Compose service.

Keep the existing application network for model/Knowledge dependencies, but add no-new-privileges:true and cap_drop: ["ALL"] to platform-web, do not add a Docker socket or shared Creator volume, and ensure the deployment prerequisite explicitly enables unprivileged user namespaces and seccomp. The inner executor still uses --unshare-net, so it cannot reach the application network even though the parent web container can.

- [ ] Step 5: Run image/runtime verification and commit.

Run:

~~~bash
npx vitest run tests/unit/docker-runtime.test.ts tests/integration/skill-creator-shell-isolation.test.ts -v
npm run typecheck
~~~

Expected: PASS in a runtime-enabled environment; when Bubblewrap/namespace/seccomp is intentionally absent, the smoke test observes CREATOR_SHELL_UNAVAILABLE rather than direct execution. The Docker build fails if the runtime root is incomplete.

~~~bash
git add systems/platform/web/Dockerfile systems/platform/web/creator-runtime/seccomp.json systems/platform/web/scripts/compile-creator-shell-seccomp.py systems/platform/web/tests/unit/docker-runtime.test.ts systems/platform/web/tests/integration/skill-creator-shell-isolation.test.ts systems/platform/compose.yml
git commit -m "build: embed isolated Creator shell runtime in platform web"
~~~

### Task 5: Implement the process-local workspace manager

**Files:**
- Create: systems/platform/web/lib/skill-creator/workspace-manager.ts
- Modify: systems/platform/web/lib/skill-creator/workspace-contracts.ts
- Test: systems/platform/web/tests/unit/skill-creator-workspace-manager.test.ts

**Interfaces:**
- Consumes: CreatorWorkspaceManager, CreatorSessionAuth, workspace-policy.ts, CreatorShellExecutor, an injectable clock, and a process-local temporary directory.
- Produces: all methods in CreatorWorkspaceManager, CreatorWorkspaceError, and public CreatorSessionInfo with no absolute path.

- [ ] Step 1: Write failing lifecycle, authorization, and version tests.

~~~ts
it("creates a 128-bit opaque session with version 1 and no leaked path", async () => {
  const manager = makeManager();
  const info = await manager.createSession(seedInput);
  expect(info.sessionId).toMatch(/^[A-Za-z0-9_-]{22,}$/);
  expect(info.snapshot.workspaceVersion).toBe(1);
  expect(JSON.stringify(info)).not.toContain(os.tmpdir());
  expect(info.snapshot.files.some((file) => file.path === "SKILL.md")).toBe(true);
});

it("rejects the wrong actor or scope even when the session ID is known", async () => {
  const info = await manager.createSession(seedInput);
  await expect(manager.getSession({ ...auth, actorId: otherActor, sessionId: info.sessionId }))
    .rejects.toMatchObject({ code: "CREATOR_SESSION_GONE" });
  await expect(manager.getSession({ ...auth, scope: otherScope, sessionId: info.sessionId }))
    .rejects.toMatchObject({ code: "CREATOR_SESSION_GONE" });
});

it("rejects stale versions before cloning or executing", async () => {
  const info = await manager.createSession(seedInput);
  await expect(manager.applyManualPatch({ ...auth, expectedWorkspaceVersion: 2, operations: [] }))
    .rejects.toMatchObject({ code: "CREATOR_WORKSPACE_CONFLICT" });
  expect(fakeExecutor.run).not.toHaveBeenCalled();
});
~~~

Run: npx vitest run tests/unit/skill-creator-workspace-manager.test.ts -v

Expected: FAIL because the registry, ownership checks, and checkpoint lifecycle do not exist.

- [ ] Step 2: Add the process-local registry and startup cleanup.

Use a Map<string, SessionEntry> keyed by randomBytes(16).toString("base64url"). Store only hashed actor identity, normalized ResourceScope, target metadata, pinned workflow revision, root/checkpoint paths, active version/manifest/checksum, one mutex, active abort controller, status, timestamps, and cleanup-retry state. Create the root with mkdtemp(path.join(tmpdir(), "creator-session-")), chmod it to 0700, and keep checkpoint/operation files at 0600/0700. Export getCreatorWorkspaceManager() through a globalThis symbol so Next development reloads do not create multiple sweepers.

Await one startup cleanupOrphans() before accepting createSession; the sweeper runs every five minutes and removes entries idle for CREATOR_WORKSPACE_LIMITS.idleMs. Failed deletion marks the entry for the next sweep and never returns a path to callers.

- [ ] Step 3: Implement atomic shell promotion and no-op handling.

executeShell checks owner/scope/status/version, acquires the per-session mutex, clones the active checkpoint into a private operation directory, registers an abort controller, and calls CreatorShellExecutor.run with only that operation path and command. On nonzero exit, timeout, resource/output limit, abort, or scan/policy failure, delete the operation directory and return the stable snapshot/version unchanged. On success, scan and validate the operation directory, atomically rename it into a new checkpoint, update the in-memory pointer/version/manifest/checksum, update activity time, and delete the prior checkpoint only after the pointer update. If the new root checksum equals the old root checksum, delete the operation directory and do not increment the version.

- [ ] Step 4: Implement manual patch, stable package reads, stop, and retry cleanup.

applyManualPatch uses the identical clone/scan/promotion path as shell execution and requires expectedWorkspaceVersion; it never performs last-write-wins. readStablePackage verifies the requested version and returns target metadata plus bytes read from the stable checkpoint, not browser content. stop marks the entry stopping, aborts the active process group without waiting behind its mutex, waits for the operation to settle, removes the root, and marks/removes the registry entry. sweepExpired and cleanupOrphans retry failed removals without logging absolute paths.

- [ ] Step 5: Cover failure atomicity, cleanup, and isolation boundaries.

Add tests for shell writes persisting across two commands; command failure/abort/invalid special files preserving the old checksum/version; manual patch conflict; no-op promotion; stop killing an active fake process; 30-minute idle expiration; five-minute retry; startup orphan removal; same-session serialization; and two sessions being unable to access one another’s checkpoint.

- [ ] Step 6: Run manager tests and commit.

Run: npx vitest run tests/unit/skill-creator-workspace-manager.test.ts tests/unit/skill-creator-workspace-policy.test.ts -v

Expected: PASS with no database/session-table dependency and no absolute path in any public result or logged metadata.

~~~bash
git add lib/skill-creator/workspace-manager.ts lib/skill-creator/workspace-contracts.ts tests/unit/skill-creator-workspace-manager.test.ts
git commit -m "feat: add process-local Creator workspace manager"
~~~

### Task 6: Add session lifecycle routes and the route-facing materializer

**Files:**
- Create: systems/platform/web/lib/skill-creator/session-service.ts
- Create: systems/platform/web/app/api/skill-creator/sessions/route.ts
- Create: systems/platform/web/app/api/skill-creator/sessions/[sessionId]/route.ts
- Create: systems/platform/web/app/api/skill-creator/sessions/[sessionId]/files/route.ts
- Create: systems/platform/web/app/api/skill-creator/sessions/[sessionId]/stop/route.ts
- Modify: systems/platform/web/lib/skill-creator/auth.ts
- Modify: systems/platform/web/lib/skill-creator/workflow.ts
- Modify: systems/platform/web/lib/skills/repository.ts
- Create: systems/platform/web/tests/unit/skill-creator-session-route.test.ts
- Modify: systems/platform/web/tests/integration/skill-creator-resource-scope.test.ts

**Interfaces:**
- Consumes: resolveCreatorActor, loadCurrentCreatorWorkflow, SkillRepository.loadStudio/loadRevision/downloadObject, CreatorWorkspaceManager, and session schemas from Task 1.
- Produces: POST /api/skill-creator/sessions, GET /api/skill-creator/sessions/{sessionId}, PATCH /api/skill-creator/sessions/{sessionId}/files, and POST /api/skill-creator/sessions/{sessionId}/stop; every handler repeats feature-flag, Origin, actor, scope, session-owner, target, and status checks.

- [ ] Step 1: Write failing route tests for create/read/patch/stop.

~~~ts
it("creates from the active target revision and returns only opaque metadata", async () => {
  const response = await POST(makeSessionRequest({
    version: CREATOR_PROTOCOL_VERSION,
    scope: { kind: "platform" },
    target: { agentId: GLOBAL_AGENT_ID, skillId: targetSkillId, baselineRevisionId: revisionId },
    initialSnapshot: null,
  }));
  expect(response.status).toBe(201);
  const body = await response.json();
  expect(body.sessionId).toMatch(/^[A-Za-z0-9_-]{22,}$/);
  expect(JSON.stringify(body)).not.toContain("/tmp/");
  expect(body.workspaceVersion).toBe(1);
  expect(loadRevision).toHaveBeenCalledWith(expect.objectContaining({ revisionId }));
});

it("returns a conflict for a stale PATCH and never applies last-write-wins", async () => {
  const response = await PATCH(makeFilesRequest(sessionId, {
    expectedWorkspaceVersion: 2,
    operations: [{
      kind: "update",
      path: "SKILL.md",
      beforeChecksum: oldChecksum,
      mimeType: "text/markdown",
      text: "new",
      contentBase64: null,
    }],
  }));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "CREATOR_WORKSPACE_CONFLICT" });
});
~~~

Run: npx vitest run tests/unit/skill-creator-session-route.test.ts -v

Expected: FAIL because the session endpoints and server materializer do not exist.

- [ ] Step 2: Materialize existing, new, and recovery seeds server-side.

session-service.ts resolves the actor from the claimed scope, loads and pins the active system workflow revision, then loads the target Skill/revision and downloads/verifies every stored file before passing bytes to createSession. For a new Skill, accept only a valid initializer/recovery snapshot whose text/base64 checksums and root checksum pass the workspace policy. A recovery snapshot is a new package seed, never an instruction to bypass authorization or lock checks. If the target is out of scope, return CREATOR_TARGET_SKILL_INVALID; if the baseline does not belong to the target, return CREATOR_TARGET_BASELINE_INVALID.

~~~ts
export async function createCreatorSession(input: {
  actor: CreatorActorContext;
  target: { agentId: string; skillId: string | null; baselineRevisionId: string | null };
  initialSnapshot: CreatorWorkspaceSnapshot | null;
}): Promise<CreatorSessionInfo> {
  const workflow = await loadCurrentCreatorWorkflow(input.repository);
  const seed = await materializeTargetOrRecovery(input);
  return input.manager.createSession({
    actorId: input.actor.actorId,
    scope: input.actor.scope,
    workflowRevisionId: workflow.revisionId,
    target: seed.target,
    seedFiles: seed.files,
  });
}
~~~

- [ ] Step 3: Implement the four route handlers with bounded JSON parsing.

Reuse the existing checkOrigin/bounded-body pattern, but set the session-create/recovery body ceiling to the 20 MiB package plus JSON/base64 framing. GET returns CreatorSessionInfo; PATCH passes only normalized operations and expectedWorkspaceVersion to applyManualPatch; POST stop accepts an empty body and is safe for fetch keepalive/sendBeacon. Map unknown/unauthorized/expired sessions to safe codes without revealing whether another session exists.

- [ ] Step 4: Add resource-scope integration cases.

Verify a platform admin cannot use a workspace session, an institution admin cannot use another institution’s session, changing the target Skill does not alter the stored session target, and every route repeats authorization even when the opaque ID is copied. Verify stop is idempotent for cleanup retry and never blocks page navigation.

- [ ] Step 5: Run route tests and commit.

Run:

~~~bash
npx vitest run tests/unit/skill-creator-session-route.test.ts tests/integration/skill-creator-resource-scope.test.ts -v
~~~

Expected: PASS with no absolute path, credential, or full filesystem error exposed in a response.

~~~bash
git add lib/skill-creator/session-service.ts lib/skill-creator/auth.ts lib/skill-creator/workflow.ts lib/skills/repository.ts app/api/skill-creator/sessions tests/unit/skill-creator-session-route.test.ts tests/integration/skill-creator-resource-scope.test.ts
git commit -m "feat: add authenticated Creator session routes"
~~~

### Task 7: Rewire the model/tool loop to use the session checkpoint and exec_shell

**Files:**
- Modify: systems/platform/web/lib/skill-creator/tools.ts
- Modify: systems/platform/web/lib/skill-creator/orchestrator.ts
- Modify: systems/platform/web/lib/skill-creator/model.ts
- Modify: systems/platform/web/lib/skill-creator/prompt.ts
- Modify: systems/platform/web/lib/skill-creator/production.ts
- Modify: systems/platform/web/lib/skill-creator/ndjson.ts
- Modify: systems/platform/web/app/api/skill-creator/run/route.ts
- Delete: systems/platform/web/lib/skill-creator/file-operations.ts
- Delete: systems/platform/web/lib/skill-creator/sandbox-client.ts
- Test: systems/platform/web/tests/unit/skill-creator-tools.test.ts
- Test: systems/platform/web/tests/unit/skill-creator-orchestrator.test.ts
- Test: systems/platform/web/tests/unit/skill-creator-model.test.ts
- Test: systems/platform/web/tests/unit/skill-creator-prompt.test.ts
- Test: systems/platform/web/tests/unit/skill-creator-route.test.ts
- Test: systems/platform/web/tests/unit/skill-creator-ndjson.test.ts
- Delete: systems/platform/web/tests/unit/skill-creator-file-operations.test.ts
- Delete: systems/platform/web/tests/unit/skill-creator-sandbox-client.test.ts

**Interfaces:**
- Consumes: CreatorRunRequest, CreatorWorkspaceManager, CreatorShellExecutor, PinnedCreatorWorkflow, CreatorModelPort, retained read-only Knowledge/MCP/evaluation ports, and the eight-name tool list.
- Produces: createCreatorToolRegistry({ manager, ...ports }), runCreatorOperation({ session, request, workflow, model, tools, signal }), and a streaming /run route that never accepts workingFiles or a client-selected workflow revision.

- [ ] Step 1: Replace tool-registry tests with exec_shell behavior tests.

~~~ts
it("registers exec_shell and removes file/sandbox tools", () => {
  const registry = createCreatorToolRegistry(testPorts);
  expect(registry.definitions.map((tool) => tool.name)).toEqual([
    "ask_admin", "exec_shell", "search_knowledge", "call_read_only_mcp",
    "define_test_cases", "run_validation", "run_behavioral_evaluation", "report_ready",
  ]);
});

it("returns shell output and promoted version without exposing a complete command in UI activity", async () => {
  const result = await registry.execute(
    { name: "exec_shell", arguments: { command: "printf 'ok'" } },
    { ...context, sessionId, workspaceVersion: 1 },
  );
  expect(manager.executeShell).toHaveBeenCalledWith(expect.objectContaining({
    command: "printf 'ok'",
    expectedWorkspaceVersion: 1,
  }));
  expect(result.contextItems[0]?.content).toEqual(expect.objectContaining({
    exitCode: 0,
    workspaceVersion: 2,
  }));
  expect(result.events.some((event) => event.type === "working_files_changed")).toBe(true);
  expect(JSON.stringify(result.events)).not.toContain("printf 'ok'");
});
~~~

Run: npx vitest run tests/unit/skill-creator-tools.test.ts tests/unit/skill-creator-orchestrator.test.ts -v

Expected: FAIL because the registry still exposes ten old tools and executes against request-owned files.

- [ ] Step 2: Rewrite tool inputs and ports around the manager.

The only agent-side file input is execShellInputSchema = z.object({ command: z.string() }).strict(). Remove readFilesInput, applyFilesInput, sandboxInput, CreatorSandboxInput/Result, and all old denial/error names. CreatorToolExecutionContext contains sessionId, workspaceVersion, the server-loaded snapshot, validation, test cases, evaluation results, actor, scope, and target metadata. run_validation and run_behavioral_evaluation consume the stable snapshot supplied by the manager; they do not trust a browser package.

- [ ] Step 3: Implement safe shell activity/result mapping.

Call manager.executeShell with opaque session ID, expected version, command, and abort signal. Emit an activity_started title such as Menjalankan command shell and a detail generated by summarizeShellCommand(command) that contains only executable category/length, never the complete command. Emit working_files_changed only when promoted is true, including workspaceVersion, root checksum, changed relative paths, and manifest diff. Send sanitized stdout/stderr, exit code, truncation flags, and promotion/version status to model context. Map timeout/resource/output/unavailable/policy failures to required CREATOR_SHELL_* codes while preserving the stable checkpoint.

- [ ] Step 4: Make the orchestrator load/commit server state at the operation boundary.

Before the model call, fetch the manager snapshot at expectedWorkspaceVersion and compute server-side validation. Build the prompt from that snapshot plus browser transcript/context/test/evaluation state. Allow at most one tool call. After a shell promotion or any retained tool event, fetch the latest manager snapshot and emit operation_completed with { continue, workspaceVersion, snapshot, rootChecksum }. On CREATOR_WORKSPACE_CONFLICT, session loss, abort, or terminal failure, emit a safe event with the last stable snapshot and never accept client file data.

- [ ] Step 5: Pin workflow from the session and rewrite the run route.

The route resolves actor/scope, retrieves the session through CreatorWorkspaceManager.getSession, compares scope, loads session.workflowRevisionId exactly, compares expectedWorkspaceVersion, and creates production ports. It rejects a body containing workingFiles, target, or workflowRevisionId, and never reloads a new active workflow into an existing session. Keep POST /api/skill-creator/run as NDJSON with existing no-store/no-buffer headers and request abort signal.

- [ ] Step 6: Run the rewritten Creator loop tests and commit.

Run:

~~~bash
npx vitest run tests/unit/skill-creator-tools.test.ts tests/unit/skill-creator-orchestrator.test.ts tests/unit/skill-creator-model.test.ts tests/unit/skill-creator-prompt.test.ts tests/unit/skill-creator-route.test.ts tests/unit/skill-creator-ndjson.test.ts -v
~~~

Expected: PASS for the eight tools, server-owned snapshots, one-tool boundary, pinned workflow, shell failure atomicity, sanitized output, and versioned events. Deleted legacy modules and tests must no longer be importable.

~~~bash
git add lib/skill-creator app/api/skill-creator/run/route.ts tests/unit/skill-creator-tools.test.ts tests/unit/skill-creator-orchestrator.test.ts tests/unit/skill-creator-model.test.ts tests/unit/skill-creator-prompt.test.ts tests/unit/skill-creator-route.test.ts tests/unit/skill-creator-ndjson.test.ts
git rm lib/skill-creator/file-operations.ts lib/skill-creator/sandbox-client.ts tests/unit/skill-creator-file-operations.test.ts tests/unit/skill-creator-sandbox-client.test.ts
git commit -m "feat: run Creator tools against session shell workspaces"
~~~

### Task 8: Force the new exec_shell workflow revision while retaining history

**Files:**
- Create: systems/platform/web/supabase/migrations/20260803090000_skill_creator_exec_shell_workflow.sql
- Modify: systems/platform/web/lib/skill-creator/workflow.ts
- Modify: systems/platform/web/lib/skills/repository.ts
- Test: systems/platform/web/tests/unit/skill-creator-migration.test.ts
- Test: systems/platform/web/tests/unit/skill-creator-workflow.test.ts
- Test: systems/platform/web/tests/integration/skill-package-revisions.test.ts

**Interfaces:**
- Consumes: existing system_role = skill_creator_workflow row/package, immutable revision tables, inline object locator decoder, and loadPinnedCreatorWorkflow.
- Produces: one new published immutable revision whose active pointer is forced to the new default body, while prior active/custom revisions remain queryable as history and can still be pinned by an already-created session.

- [ ] Step 1: Write failing migration/workflow assertions.

~~~ts
it("forces a new active revision and leaves prior revisions as history", () => {
  const migration = readMigration("20260803090000_skill_creator_exec_shell_workflow.sql");
  expect(migration).toContain("skill_creator_workflow");
  expect(migration).toContain("exec_shell");
  expect(migration).toContain("package_revision_id");
  expect(migration).toContain("active_revision_id");
  expect(migration).toContain("set constraints all deferred");
  expect(migration).not.toContain("read_working_files");
  expect(migration).not.toContain("apply_working_file_operations");
  expect(migration).not.toContain("run_closed_sandbox_check");
});

it("loads a pinned historical revision after the system pointer moves", async () => {
  const workflow = await loadPinnedCreatorWorkflow(repositoryWithActiveRevision("revision-new"), "revision-old");
  expect(workflow.revisionId).toBe("revision-old");
  expect(workflow.instructions).toContain("historical body");
});
~~~

Run: npx vitest run tests/unit/skill-creator-migration.test.ts tests/unit/skill-creator-workflow.test.ts -v

Expected: FAIL because the current migration body/active pointer still represent the old ten-tool workflow.

- [ ] Step 2: Add an idempotent forced-revision migration.

Under a transaction and pg_advisory_xact_lock, locate the single system workflow row and an enabled platform-admin actor. Insert a deterministic package revision/file row for the new default SKILL.md if it does not exist, calculate file/root checksums from the UTF-8 body, publish it, and update both skill_packages.active_revision_id and skills.package_revision_id to the new revision. Do not update or delete prior revision rows, do not inspect or preserve their instructions/customization, and keep the existing partial unique system_role invariant.

The active body must explicitly say that the agent uses only exec_shell, that Bash/Node/Python work in /workspace, that command output is untrusted, and that the agent can never perform Skill lifecycle actions. It must not contain any retired tool name or sandbox dependency. If no admin exists, install/update the profile trigger so the forced seed runs when the first enabled platform admin is inserted or re-enabled; the migration must remain idempotent when run again.

- [ ] Step 3: Ensure repository revision reads remain checksum-verified.

Keep inline migration locators as a bootstrap-only storage representation, decode them through decodeInlineSkillObject, verify every file checksum and the revision root checksum, and return the same PinnedCreatorWorkflow shape for inline and private-Storage revisions. Add a loadRevisionBytes/materialization helper that returns bytes to the session service without exposing Storage keys to browser/model contracts. Ordinary commit paths continue to generate skillStorageKey values, never inline+base64 locators.

- [ ] Step 4: Test migration and lifecycle semantics, then commit.

Run:

~~~bash
npx vitest run tests/unit/skill-creator-migration.test.ts tests/unit/skill-creator-workflow.test.ts tests/integration/skill-package-revisions.test.ts -v
~~~

Expected: PASS for forced active revision, immutable history, exact pinned loading, checksum validation, and deferred first-admin bootstrap.

~~~bash
git add supabase/migrations/20260803090000_skill_creator_exec_shell_workflow.sql lib/skill-creator/workflow.ts lib/skills/repository.ts tests/unit/skill-creator-migration.test.ts tests/unit/skill-creator-workflow.test.ts tests/integration/skill-package-revisions.test.ts
git commit -m "feat: force the exec shell Creator workflow revision"
~~~

### Task 9: Save and validate only from the verified server checkpoint

**Files:**
- Modify: systems/platform/web/app/(management)/platform/skills/actions.ts
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts
- Modify: systems/platform/web/lib/skills/service.ts
- Modify: systems/platform/web/lib/skills/editor-state.ts
- Create or modify: systems/platform/web/tests/integration/skill-creator-workspace-session.test.ts
- Modify: systems/platform/web/tests/integration/skill-creator-lifecycle.test.ts
- Modify: systems/platform/web/tests/unit/skill-creator-route.test.ts

**Interfaces:**
- Consumes: CreatorWorkspaceManager.readStablePackage({ sessionId, expectedWorkspaceVersion }), existing createSkillRevisionService.commit, and existing lifecycle publish/lock semantics.
- Produces: saveCreatorSessionAction(sessionId, expectedWorkspaceVersion, expectedLockVersion) and validateCreatorSessionAction(sessionId, expectedWorkspaceVersion) in both platform and institution action modules; the browser never submits a full package to save.

- [ ] Step 1: Write failing save/validation tests.

~~~ts
it("saves bytes from the checkpoint, not files supplied by the browser", async () => {
  manager.readStablePackage.mockResolvedValue(checkpointWithBytes("server SKILL.md"));
  const result = await saveCreatorSessionAction(sessionId, 4, 2);
  expect(manager.readStablePackage).toHaveBeenCalledWith(expect.objectContaining({
    sessionId,
    expectedWorkspaceVersion: 4,
  }));
  expect(service.commit).toHaveBeenCalledWith(expect.objectContaining({
    files: [{ path: "SKILL.md", bytes: expect.any(Uint8Array) }],
    expectedLockVersion: 2,
  }));
  expect(JSON.stringify(result)).not.toContain("/tmp/");
});

it("returns a workspace conflict when the version changed before Save", async () => {
  manager.readStablePackage.mockRejectedValue(new CreatorWorkspaceError("CREATOR_WORKSPACE_CONFLICT"));
  await expect(saveCreatorSessionAction(sessionId, 3, 2)).resolves.toMatchObject({ status: "conflict" });
  expect(service.commit).not.toHaveBeenCalled();
});
~~~

Run: npx vitest run tests/integration/skill-creator-workspace-session.test.ts tests/integration/skill-creator-lifecycle.test.ts -v

Expected: FAIL because save currently serializes SkillStudioState.files and has no session/version input.

- [ ] Step 2: Add server checkpoint save actions with existing lifecycle authorization.

Each action authenticates the platform/institution admin, calls readStablePackage with the action’s bound scope and actor, validates returned target/lock/version, then calls createSkillRevisionService.commit with checkpoint bytes, target skillId/packageId/agentId, source ai, modelName GENERATION_MODEL, and supplied expectedLockVersion. Map CREATOR_SESSION_GONE to an unavailable/recovery result, CREATOR_WORKSPACE_CONFLICT to conflict, Skill optimistic-lock failures to existing conflict, and validation failures to existing validation. Do not add save/publish methods to tools.ts.

- [ ] Step 3: Add server-checkpoint validation.

validateCreatorSessionAction reads the stable package for the expected version and calls validatePackageFilesWithBytes; it returns the existing SkillValidationResult shape. The AI run_validation tool uses the same manager read path. Manual editor validation remains available through the existing Skill Studio action when no Creator session exists.

- [ ] Step 4: Preserve admin-only publish behavior.

Keep publishSkillAction as the only publication entrypoint. After successful Creator Save, update client target/lock version and let the admin click Publish. Add tests proving model/tool ports do not import or call lifecycle services, and that a system workflow session cannot save its draft through an AI tool call.

- [ ] Step 5: Run lifecycle/session tests and commit.

Run:

~~~bash
npx vitest run tests/integration/skill-creator-workspace-session.test.ts tests/integration/skill-creator-lifecycle.test.ts tests/unit/skill-creator-route.test.ts -v
~~~

Expected: PASS for checkpoint-only save/validation, optimistic workspace/Skill locks, binary preservation, session-gone recovery, and admin-only lifecycle actions.

~~~bash
git add systems/platform/web/app/'(management)'/platform/skills/actions.ts systems/platform/web/app/'(management)'/workspace/'[institutionSlug]'/agent/'[agentId]'/skills/actions.ts systems/platform/web/lib/skills/service.ts systems/platform/web/lib/skills/editor-state.ts systems/platform/web/tests/integration/skill-creator-workspace-session.test.ts systems/platform/web/tests/integration/skill-creator-lifecycle.test.ts systems/platform/web/tests/unit/skill-creator-route.test.ts
git commit -m "feat: save Creator sessions from verified checkpoints"
~~~

### Task 10: Synchronize the browser with session creation, manual patches, and recovery

**Files:**
- Create: systems/platform/web/components/skill-creator/workspace-client.ts
- Modify: systems/platform/web/components/skill-creator/reducer.ts
- Modify: systems/platform/web/components/skill-creator/stream-client.ts
- Modify: systems/platform/web/components/skill-creator/skill-creator-workspace.tsx
- Modify: systems/platform/web/components/skill-creator/activity-card.tsx
- Modify: systems/platform/web/components/skill-creator/creator-header.tsx
- Modify: systems/platform/web/components/skill-creator/artifact-drawer.tsx
- Modify: all four platform/workspace Skill Creator page files
- Modify: component Creator reducer/stream/workspace/pages/accessibility tests

**Interfaces:**
- Consumes: CreatorSessionInfo, session routes, CreatorRunRequest, CreatorWorkspaceSnapshot, CreatorWorkspacePatchOperation, saveCreatorSessionAction, and validateCreatorSessionAction.
- Produces: page-bound UI state with sessionId, pinned workflowRevisionId, workspaceVersion, stable snapshot, pending manual edits, and explicit recovery/stop actions; no local/session storage or persistence backchannel.

- [ ] Step 1: Write failing browser contract tests for version gating and session recovery.

~~~ts
it("accepts a shell snapshot only when its version is exactly the next version", () => {
  const state = stateAtVersion(3);
  const next = skillCreatorReducer(state, { type: "EVENT", event: completedEvent({ workspaceVersion: 5 }) });
  expect(next.lastStableFiles).toEqual(state.lastStableFiles);
  expect(next.error?.code).toBe("CREATOR_WORKSPACE_VERSION_GAP");
});

it("marks a gone session recoverable without replacing the stable draft", () => {
  const next = skillCreatorReducer(stateAtVersion(3), { type: "SESSION_GONE" });
  expect(next.status).toBe("error");
  expect(next.canRecoverSession).toBe(true);
  expect(next.workspaceVersion).toBe(3);
});
~~~

Run: npx vitest run tests/components/skill-creator-reducer.test.ts tests/components/skill-creator-stream-client.test.ts -v

Expected: FAIL because the reducer/client currently treats the browser package as authoritative and does not track server workspace versions.

- [ ] Step 2: Add browser request helpers with strict response validation.

workspace-client.ts exports createCreatorSession, getCreatorSession, patchCreatorSession, and stopCreatorSession, all using fetch/keepalive as appropriate and parsing Zod responses. createCreatorSession sends the page target and initializer or last in-memory snapshot; patchCreatorSession sends only structured operations and expectedWorkspaceVersion; stopCreatorSession never retries synchronously during unload. Keep all content in React memory; do not add localStorage/sessionStorage/indexedDB, workers, or a second transport channel.

- [ ] Step 3: Track stable version separately from optimistic editor text.

Add workspaceVersion, sessionId: string | null, sessionState: starting | active | gone | stopping, pendingManualPatch, and canRecoverSession to SkillCreatorState. A local text edit updates the visible editor but leaves lastStableFiles/workspaceVersion unchanged until PATCH succeeds. On successful PATCH or operation_completed, validate file checksums/root checksum and require incomingVersion === currentVersion + 1; on a gap, fetch a full session snapshot and show a conflict/reload action instead of applying last-write-wins.

- [ ] Step 4: Start/stop sessions from page lifecycle.

On mount, create exactly one session from the page target and initial files. Store returned opaque session ID and pinned workflow revision in the reducer. On Hentikan AI, abort the active run, call /stop, wait for process-group cleanup, and retain the last accepted editor snapshot. On pagehide/unload, send best-effort keepalive cleanup without delaying navigation. If server returns CREATOR_SESSION_GONE, render Mulai sesi baru dari draft terakhir; that action creates a new session from current in-memory snapshot and resets only session metadata, not the draft.

- [ ] Step 5: Rewrite stream client to send no package and apply only completed snapshots.

Each /run request sends sessionId, expectedWorkspaceVersion, mode, transcript/context/test/evaluation state, and one boundary instruction. Remove browser-side binary-origin verification and root recomputation as authority checks; retain checksum validation as defense in depth on server snapshots. Apply file/tree changes only from operation_completed, update workspaceVersion atomically, and queue the next turn only after the response closes. A command-level failure leaves stable snapshot/version intact and keeps manual editor/save enabled.

- [ ] Step 6: Update UI copy and actions.

Replace sandbox/file-operation cards with shell wording, show only a safe command summary, display current workspace version and session-gone/conflict state, keep activity output sanitized as text, and leave manual editor, validation, Save, and Publish controls enabled when CREATOR_SHELL_UNAVAILABLE occurs. Pass agentId/target to session creation and pass session/version to save/validate actions; never pass workflow text or an absolute path to a browser component.

- [ ] Step 7: Run component/accessibility tests and commit.

Run:

~~~bash
npx vitest run tests/components/skill-creator-reducer.test.ts tests/components/skill-creator-stream-client.test.ts tests/components/skill-creator-workspace.test.tsx tests/components/skill-creator-pages.test.tsx tests/components/skill-creator-accessibility.test.tsx -v
~~~

Expected: PASS for create/edit pages, Collaborative/Otopilot, shell activity, version conflicts, manual patch synchronization, stop, session recovery, no persistence APIs, and keyboard/accessibility behavior.

~~~bash
git add systems/platform/web/components/skill-creator systems/platform/web/app/'(management)' systems/platform/web/tests/components/skill-creator-reducer.test.ts systems/platform/web/tests/components/skill-creator-stream-client.test.ts systems/platform/web/tests/components/skill-creator-workspace.test.tsx systems/platform/web/tests/components/skill-creator-pages.test.tsx systems/platform/web/tests/components/skill-creator-accessibility.test.tsx
git commit -m "feat: synchronize Creator UI with server workspace sessions"
~~~

### Task 11: Remove the AI-plane Creator sandbox and all old deployment wiring

**Files:**
- Modify: systems/ai-plane/compose.yml, compose.test.yml, release/preflight.py, .env.example, and related release/integration tests
- Modify: systems/platform/compose.yml, systems/platform/.env.example, .env.example
- Modify: systems/platform/web/lib/env.ts, playwright.config.ts, tests/project-contract.test.ts, tests/unit/env.test.ts, scripts/verify-skill-creator.mjs, tests/acceptance/skill-creator-architecture.test.ts
- Delete: systems/ai-plane/app/creator_sandbox/, creator-sandbox.Dockerfile, creator-sandbox-seccomp.json, creator-sandbox-docker-seccomp.json, scripts/compile-creator-sandbox-seccomp.py
- Delete: all systems/ai-plane/tests/contract/security/unit/test_creator_sandbox_*.py fixtures
- Delete: systems/platform/web/tests/e2e/helpers/creator-sandbox-server.ts

**Interfaces:**
- Consumes: the Task 4 in-container runtime and Task 7 exec_shell contract.
- Produces: a Compose/repository graph with no creator-sandbox service, network, image, port 9631, tunnel forward, token, HTTP client, fixture, or fallback path; the unrelated general lib/sandbox feature remains intact.

- [ ] Step 1: Write failing clean-cut scans and Compose assertions.

~~~ts
it("has no Creator sandbox deployment reference outside historical migration files", () => {
  const files = trackedFilesExcludingHistoricalMigrations();
  const source = files.map((file) => fs.readFileSync(file, "utf8")).join("\n");
  expect(source).not.toMatch(/creator-sandbox|CREATOR_SANDBOX|9631/);
  expect(source).not.toMatch(/read_working_files|apply_working_file_operations|run_closed_sandbox_check/);
});
~~~

Run:

~~~bash
npx vitest run tests/project-contract.test.ts tests/acceptance/skill-creator-architecture.test.ts tests/unit/env.test.ts -v
python3 -m pytest systems/ai-plane/tests/integration/test_compose_profile.py systems/ai-plane/tests/release/test_preflight.py -q
~~~

Expected: FAIL because current Compose, tunnel, environment, tests, and fixtures still name the old service.

- [ ] Step 2: Remove service/network/port/token/tunnel configuration.

Delete creator-sandbox and creator-sandbox-control from AI-plane Compose, reduce service/port/network assertions to remaining AI-plane services, remove port 9631 from the platform SSH tunnel, remove CREATOR_SANDBOX_URL/CREATOR_SANDBOX_TOKEN from every env schema/example and Playwright web server, and remove the old client/helper/server fixture. Keep SKILL_CREATOR_ENABLED as the only Creator feature flag.

- [ ] Step 3: Update acceptance and verification checks.

Rewrite skill-creator-architecture.test.ts to assert: exactly eight tool names; /run has session/version/no-package contracts; session routes exist; platform-web owns runtime prerequisites; Compose has no Creator sandbox; the active workflow migration body contains only exec_shell; logs/events contain no full command or absolute path; and old references are absent outside immutable historical migration text. Update verify-skill-creator.mjs to run the new manager/executor/session/isolation tests and repository scan; remove the Python sandbox pytest list.

- [ ] Step 4: Delete legacy files only after references are removed.

Run:
~~~bash
rg -n --glob '!node_modules/**' --glob '!.next/**' --glob '!test-results/**' --glob '!.worktrees/**' 'creator-sandbox|CREATOR_SANDBOX|9631|read_working_files|apply_working_file_operations|run_closed_sandbox_check' systems/platform systems/ai-plane compose.yml compose.dev.yml .env.example docs/operations scripts
~~~
The only allowed matches are the immutable pre-cutover migration file and a historical plan/spec; remove every production, test, Compose, environment, fixture, and runbook match before deleting the listed files.

- [ ] Step 5: Run clean-cut tests and commit.

Run:

~~~bash
npx vitest run tests/project-contract.test.ts tests/acceptance/skill-creator-architecture.test.ts tests/unit/env.test.ts -v
python3 -m pytest systems/ai-plane/tests/integration/test_compose_profile.py systems/ai-plane/tests/release/test_preflight.py -q
~~~

Expected: PASS with no deleted-file import, no old port/network/token, and no Creator sandbox service in rendered Compose.

~~~bash
git add systems/ai-plane systems/platform/compose.yml systems/platform/.env.example systems/platform/web/lib/env.ts systems/platform/web/playwright.config.ts systems/platform/web/tests/project-contract.test.ts systems/platform/web/tests/unit/env.test.ts systems/platform/web/scripts/verify-skill-creator.mjs systems/platform/web/tests/acceptance/skill-creator-architecture.test.ts .env.example
git rm -r systems/ai-plane/app/creator_sandbox systems/ai-plane/creator-sandbox.Dockerfile systems/ai-plane/creator-sandbox-seccomp.json systems/ai-plane/creator-sandbox-docker-seccomp.json systems/ai-plane/scripts/compile-creator-sandbox-seccomp.py systems/ai-plane/tests/contract/test_creator_sandbox_api.py systems/ai-plane/tests/security/test_creator_sandbox_security.py systems/ai-plane/tests/unit/test_creator_sandbox_contract.py systems/ai-plane/tests/unit/test_creator_sandbox_runner.py systems/platform/web/tests/e2e/helpers/creator-sandbox-server.ts
git commit -m "chore: remove the legacy Creator sandbox deployment"
~~~

### Task 12: Update E2E journeys, operational documentation, and final acceptance

**Files:**
- Modify: systems/platform/web/tests/e2e/skill-creator-workspace.spec.ts
- Modify: systems/platform/web/tests/e2e/skill-creator-recovery.spec.ts
- Modify: systems/platform/web/tests/e2e/helpers/creator-model-server.ts
- Modify: systems/platform/web/playwright.config.ts
- Modify: docs/operations/skill-creator.md
- Modify: docs/operations/monorepo-compose.md
- Modify: systems/platform/README.md
- Modify: tests/acceptance/skill-creator-architecture.test.ts
- Modify: scripts/verify-skill-creator.mjs

**Interfaces:**
- Consumes: all routes/manager/executor/UI/save contracts from Tasks 1–11.
- Produces: acceptance evidence for new/existing Skill shell authoring, multi-turn persistence, manual conflict/retry, stop, idle/session recovery, security isolation, forced workflow cutover, and rollback to manual editing.

- [ ] Step 1: Replace old E2E request fixtures with session-backed journeys.

Exercise both platform and workspace create/edit pages. Assert POST /api/skill-creator/sessions precedes /run, every run body contains sessionId and expectedWorkspaceVersion but no workingFiles, two shell turns see the same file, Bash/Node/Python can create/read/update/delete files, and a failed command leaves the previous file tree/version. Assert working_files_changed/operation_completed versions advance exactly once per promotion, activity cards show a summary rather than the command, and no old endpoint/port is requested.

- [ ] Step 2: Add stop, conflict, TTL, and recovery E2E cases.

Intercept or drive a long-running shell command, click Hentikan AI, assert the process is stopped and cleanup is sent. Make a manual PATCH with a stale version and assert no last-write-wins. Simulate CREATOR_SESSION_GONE after restart, assert Mulai sesi baru dari draft terakhir recreates the session from the in-memory snapshot, and assert a 30-minute idle session is gone while the browser can recover. Keep Collaborative/Otopilot, editor, validation, Save, Publish, and mobile artifact/accessibility journeys.

- [ ] Step 3: Document deployment, security, and rollback operations.

Rewrite docs/operations/skill-creator.md to describe the local platform-web runtime, one-replica/process-local registry, five-minute sweeper, 30-minute TTL, restart loss, no database/shared volume, fixed command limits, Bubblewrap/seccomp prerequisites, clean-cut removal of the AI-plane sandbox, and safe error codes. Include SQL/check commands for the forced active workflow revision and old revision history, and explicitly warn that active workflow customization is replaced by the default exec_shell revision. Document fast rollback as SKILL_CREATOR_ENABLED=false with manual editor continuity; full rollback requires redeploying old source/image/config and cannot restore lost ephemeral workspaces.

- [ ] Step 4: Run the complete verification matrix.

Run:

~~~bash
npm run typecheck
npm run lint
npx vitest run
npm run test:integration -- tests/integration/skill-creator-workspace-session.test.ts tests/integration/skill-creator-resource-scope.test.ts tests/integration/skill-creator-lifecycle.test.ts
python3 -m pytest systems/ai-plane/tests -q
npm run verify:skill-creator
~~~

When the confirmed E2E environment is available, also run:

~~~bash
RUN_PLATFORM_E2E=true npm run test:e2e -- tests/e2e/skill-creator-workspace.spec.ts tests/e2e/skill-creator-recovery.spec.ts
~~~

Expected: all unit, integration, security/isolation, Compose, acceptance, E2E, and repository cleanup checks pass; only checks explicitly gated by unavailable external Supabase/E2E prerequisites may be skipped.

- [ ] Step 5: Commit final E2E/docs/acceptance changes.

~~~bash
git add tests/e2e docs/operations/skill-creator.md docs/operations/monorepo-compose.md systems/platform/README.md tests/acceptance/skill-creator-architecture.test.ts scripts/verify-skill-creator.mjs playwright.config.ts
git commit -m "test: verify Creator session shell workspace cutover"
~~~

## Spec Coverage Self-Review

- Session creation, ownership, scope, opaque IDs, initial materialization, page-bound lifecycle, stop, idle sweeper, orphan cleanup, restart loss, and snapshot recovery are covered by Tasks 5, 6, 9, 10, and 12.
- The single exec_shell capability, command/UTF-8/NUL/32 KiB contract, fixed Bash invocation, output limits, process groups, no PTY/background process, and safe event output are covered by Tasks 1, 3, 7, and 12.
- Bubblewrap, seccomp, clean environment, no-network namespaces, minimal runtime, resource ceilings, fail-closed behavior, and isolation smoke tests are covered by Tasks 3, 4, 5, and 12.
- Atomic checkpoint promotion, no-op handling, manifest/diff/checksum policy, Unicode/symlink/hardlink/special-file/path/file-count/size checks, manual optimistic patching, and stable retry behavior are covered by Tasks 2, 5, 6, 7, and 10.
- Read-only Knowledge/MCP, validation/evaluation from stable checkpoints, admin-only save/publish, and existing Skill lifecycle locking are covered by Tasks 7 and 9.
- Forced workflow revision migration, immutable history, pinned session revision, and customization replacement warning are covered by Task 8 and Task 12.
- AI-plane service/network/image/port/tunnel/token/HTTP-client/fixture deletion and repository cleanup are covered by Task 11; the unrelated general management sandbox is explicitly preserved.
- The full unit, executor/security, integration, E2E, acceptance, Compose, image, and repository cleanup matrix is covered by Tasks 4, 5, 6, 9, 11, and 12.

The plan contains no unresolved design placeholders; interfaces, limits, filenames, test commands, and commit boundaries are explicit.
