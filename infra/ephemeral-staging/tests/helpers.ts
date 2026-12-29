import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveCorrelationId } from "../scripts/lib/contracts.ts";
import {
  createFinalizerEvidence,
  makeCleanupEvidence,
  signEvidence,
} from "../scripts/lib/evidence.ts";
import { loadRunContract } from "../scripts/lib/identity.ts";

export const SHA_A = "a".repeat(40);
export const SHA_B = "b".repeat(40);
export const REPOSITORY = "gemastik2026/gemastik";
export const REPOSITORY_ID = 123456;
export const RUN_ID = 100;
export const RUN_ATTEMPT = 1;
export const JOB_ID = 777;
export const RUNNER_ID = 888;
export const CORRELATION = deriveCorrelationId({
  repository: REPOSITORY,
  repositoryId: REPOSITORY_ID,
  runId: RUN_ID,
  runAttempt: RUN_ATTEMPT,
});
export const CLEANUP_SECRET = "supervisor-signing-key";

export interface BuildActualEntry {
  target: string;
  digest: string;
  imageId: string;
  platform: string;
  inspected: boolean;
  trivyPassed: boolean;
  runningImageDigest: string;
}

export interface BuildEvidence {
  expectedTargets: string[];
  actual: BuildActualEntry[];
}

export interface ModelEvidence {
  name: string;
  digest: string;
}

export interface CheckEvidence {
  name: string;
  status: string;
  durationMs?: number;
}

export interface OllamaHostEvidence {
  mode: "host";
  baseUrl: string;
  tagsUrl: string;
  serverVersion: string;
  containerProbe: {
    reachable: boolean;
    version: string;
    modelCount: number;
    embeddingDimensions: number;
    chatResponded: boolean;
  };
  inferenceVerified: boolean;
  embeddingVerified: boolean;
  models: Array<{
    name: string;
    expectedDigest: string;
    actualDigest: string;
    expectedSize: number;
    actualSize: number;
    matched: boolean;
  }>;
}

export interface StagingEvidence {
  kind: "staging-evidence";
  version: 1;
  repository: string;
  repositoryId: number;
  candidateSha: string;
  expectedMainSha: string;
  correlationId: string;
  runId: number;
  runAttempt: number;
  mode: "warm" | "cold";
  build: BuildEvidence;
  models: ModelEvidence[];
  ollama: OllamaHostEvidence;
  checks: CheckEvidence[];
  imageIdentityVerified: boolean;
  sanitized: boolean;
  publicWorkflowRunId?: number;
  publicRunAttempt?: number;
  public_workflow_run_id?: number;
}

export interface RunJobEvidence {
  id: number;
  name: string;
  conclusion?: string | null;
}

export interface RunEvidence {
  kind: "run-evidence";
  version: 2;
  repository: string;
  repositoryId: number;
  workflowPath: string;
  runId: number;
  runAttempt: number;
  workflowSha: string;
  expectedMainSha: string;
  candidateSha: string;
  correlationId: string;
  event: string;
  actor: { id: number; login: string };
  conclusion: string;
  jobCount: number;
  expectedJobCount: number;
  jobs: RunJobEvidence[];
}

export interface RequiredChecksConfig {
  requiredChecks: string[];
  requireImageIdentity: boolean;
  requireSanitized: boolean;
}

export interface GitOptions {
  env?: NodeJS.ProcessEnv;
}

export interface CleanupOverrides {
  created?: unknown;
  completedAt?: unknown;
  cleanupAttempt?: unknown;
  inventoryOverrides?: Record<string, unknown>;
}

export interface ValidFinalizerOptions {
  secret?: string;
  cleanupEnvelope?: unknown;
  stagingEvidence?: unknown;
  repository?: unknown;
  repositoryId?: unknown;
  runId?: unknown;
  runAttempt?: unknown;
  expectedMainSha?: unknown;
  candidateSha?: unknown;
  correlationId?: unknown;
  mode?: unknown;
  promotionEnabled?: unknown;
  jobId?: unknown;
  runnerId?: unknown;
  runnerRegistrationRemoved?: unknown;
  inventory?: unknown;
  finalizedAt?: unknown;
}

export function tempDir(prefix = "gemastik-ci-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function cleanupDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

export function git(args: readonly string[], cwd: string, options: GitOptions = {}): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
      ...options.env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function initRepo(): string {
  const dir = tempDir();
  git(["init", "-q", "-b", "main"], dir);
  git(["config", "user.name", "Test"], dir);
  git(["config", "user.email", "test@example.invalid"], dir);
  return dir;
}

export function commitFile(
  dir: string,
  name: string,
  content: string,
  message = "perubahan",
): string {
  writeFileSync(join(dir, name), content);
  git(["add", name], dir);
  git(["commit", "-q", "-m", message], dir);
  return git(["rev-parse", "HEAD"], dir);
}

export function validStagingEvidence(overrides: Partial<StagingEvidence> = {}): StagingEvidence {
  return {
    kind: "staging-evidence",
    version: 1,
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    candidateSha: SHA_B,
    expectedMainSha: SHA_A,
    correlationId: CORRELATION,
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    mode: "warm",
    build: {
      expectedTargets: ["target-a", "target-b"],
      actual: [
        {
          target: "target-a",
          digest: `sha256:${"1".repeat(64)}`,
          imageId: `sha256:${"1".repeat(64)}`,
          platform: "linux/amd64",
          inspected: true,
          trivyPassed: true,
          runningImageDigest: `sha256:${"1".repeat(64)}`,
        },
        {
          target: "target-b",
          digest: `sha256:${"2".repeat(64)}`,
          imageId: `sha256:${"2".repeat(64)}`,
          platform: "linux/amd64",
          inspected: true,
          trivyPassed: true,
          runningImageDigest: `sha256:${"2".repeat(64)}`,
        },
      ],
    },
    models: [{ name: "ollama:gemma4", digest: `sha256:${"3".repeat(64)}` }],
    ollama: {
      mode: "host",
      baseUrl: "http://host.docker.internal:11434",
      tagsUrl: "http://127.0.0.1:11434/api/tags",
      serverVersion: "0.32.13",
      containerProbe: {
        reachable: true,
        version: "0.32.13",
        modelCount: 2,
        embeddingDimensions: 1024,
        chatResponded: true,
      },
      inferenceVerified: true,
      embeddingVerified: true,
      models: [
        {
          name: "gemma4:26b",
          expectedDigest: "3".repeat(64),
          actualDigest: "3".repeat(64),
          expectedSize: 18731025629,
          actualSize: 18731025629,
          matched: true,
        },
      ],
    },
    checks: [
      { name: "platform-admin-mcp-discovery-publish", status: "success" },
      { name: "ppid-chat-request-officer-status", status: "success" },
      { name: "dukcapil-form-submit-status-attachment", status: "success" },
      { name: "dpmptsp-form-submit-status-attachment", status: "success" },
      { name: "knowledge-pdf-mineru-lightrag-chat-gpu", status: "success" },
      { name: "firecrawl-controlled-page-knowledge", status: "success" },
      { name: "access-denied-cross-tenant-no-production-mutation", status: "success" },
      { name: "test:ppid-cross-plane", status: "success" },
      { name: "test:instansi-cross-plane", status: "success" },
    ],
    imageIdentityVerified: true,
    sanitized: true,
    ...overrides,
  };
}

export function validRunEvidence(overrides: Partial<RunEvidence> = {}): RunEvidence {
  const requiredJobs = loadRunContract().requiredJobs;
  return {
    kind: "run-evidence",
    version: 2,
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    workflowPath: ".github/workflows/nightly.yml",
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    workflowSha: SHA_A,
    expectedMainSha: SHA_A,
    candidateSha: SHA_B,
    correlationId: CORRELATION,
    event: "schedule",
    actor: { id: 42, login: "ci[bot]" },
    conclusion: "success",
    jobCount: requiredJobs.length,
    expectedJobCount: requiredJobs.length,
    jobs: requiredJobs.map((name, index) => ({
      id: index + 1,
      name,
      conclusion: "success",
    })),
    ...overrides,
  };
}

export function makeSignedCleanup(
  secret = CLEANUP_SECRET,
  overrides: CleanupOverrides = {},
): ReturnType<typeof signEvidence> {
  const payload = makeCleanupEvidence({
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    candidateSha: SHA_B,
    expectedMainSha: SHA_A,
    correlationId: CORRELATION,
    created: ["dir:/srv/run", "container:abc"],
    completedAt: "2026-12-28T00:00:00.000Z",
    ...overrides,
  });
  return signEvidence(payload, secret);
}

export function validFinalizerEvidence({
  secret = CLEANUP_SECRET,
  cleanupEnvelope = makeSignedCleanup(secret),
  stagingEvidence = validStagingEvidence(),
  ...overrides
}: ValidFinalizerOptions = {}): ReturnType<typeof createFinalizerEvidence> {
  return createFinalizerEvidence({
    cleanupEnvelope,
    secret,
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    expectedMainSha: SHA_A,
    candidateSha: SHA_B,
    correlationId: CORRELATION,
    mode: "warm",
    promotionEnabled: true,
    jobId: JOB_ID,
    runnerId: RUNNER_ID,
    runnerRegistrationRemoved: true,
    stagingEvidence,
    inventory: ["dir:/srv/run", "container:abc"],
    finalizedAt: "2026-12-28T00:01:00.000Z",
    ...overrides,
  });
}

export function requiredChecksConfig(): RequiredChecksConfig {
  return {
    requiredChecks: [
      "platform-admin-mcp-discovery-publish",
      "ppid-chat-request-officer-status",
      "dukcapil-form-submit-status-attachment",
      "dpmptsp-form-submit-status-attachment",
      "knowledge-pdf-mineru-lightrag-chat-gpu",
      "firecrawl-controlled-page-knowledge",
      "access-denied-cross-tenant-no-production-mutation",
      "test:ppid-cross-plane",
      "test:instansi-cross-plane",
    ],
    requireImageIdentity: true,
    requireSanitized: true,
  };
}
