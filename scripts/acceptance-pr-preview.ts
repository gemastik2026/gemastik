import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPreviewContract } from "./ephemeral-staging/preview-contract.ts";
import { PreviewQueueStore } from "./ephemeral-staging/preview-queue.ts";
import { PreviewScheduler } from "./ephemeral-staging/preview-scheduler.ts";
import type {
  PreviewHostInspection,
  PreviewRuntimeAdapter,
  PreviewStartInput,
  PreviewStartResult,
  PreviewStopInput,
  PreviewStopResult,
} from "./ephemeral-staging/preview-runtime.ts";
import { releasePreviewSessionLock } from "./ephemeral-staging/preview-runtime.ts";

const CONTRACT_FILE = fileURLToPath(
  new URL("../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
);
const CONTRACT = loadPreviewContract(CONTRACT_FILE);
const REPO = "gemastik2026/gemastik";
const REPO_ID = 1279226035;
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);
const BASE = "d".repeat(40);

interface ScenarioEvidence {
  name: string;
  passed: boolean;
  activeStackOwners: string[];
  generations: number[];
  maxConcurrentStacks: number;
}

class IsolatedAcceptanceRuntime implements PreviewRuntimeAdapter {
  readonly starts: PreviewStartInput[] = [];
  readonly stops: PreviewStopInput[] = [];
  activeStack: { owner: string; generation: number } | null = null;
  concurrent = 0;
  maxConcurrent = 0;
  stopMode: "ok" | "fail" = "ok";

  start(input: PreviewStartInput): Promise<PreviewStartResult> {
    if (this.activeStack) throw new Error("stack kedua terdeteksi");
    this.starts.push(input);
    this.activeStack = { owner: input.session.owner, generation: input.session.generation };
    this.concurrent += 1;
    this.maxConcurrent = Math.max(this.maxConcurrent, this.concurrent);
    return Promise.resolve({
      ok: true,
      platformHealthy: true,
      ppidHealthy: true,
      ingressIdentityVerified: true,
      platformTarget: `http://10.0.0.${String(input.session.prNumber ?? 1)}:3000`,
      ppidTarget: `http://10.0.0.${String(input.session.prNumber ?? 1)}:4000`,
    });
  }

  stop(input: PreviewStopInput): Promise<PreviewStopResult> {
    this.stops.push(input);
    if (this.stopMode === "fail") {
      return Promise.resolve({
        ok: false,
        verifiedEmpty: false,
        residue: ["container:sisa"],
        protectedIntact: true,
      });
    }
    this.activeStack = null;
    this.concurrent -= 1;
    return Promise.resolve({ ok: true, verifiedEmpty: true, residue: [] });
  }

  inspect(): Promise<PreviewHostInspection> {
    return Promise.resolve({
      empty: this.activeStack === null,
      residualResources: this.activeStack === null ? [] : [`stack:${this.activeStack.owner}`],
      liveProcesses: [],
      errors: [],
    });
  }
}

interface Harness {
  root: string;
  clock: { value: Date };
  queue: PreviewQueueStore;
  runtime: IsolatedAcceptanceRuntime;
  scheduler: PreviewScheduler;
  close: () => void;
}

function createHarness(): Harness {
  const root = mkdtempSync(path.join(tmpdir(), "preview-acceptance-"));
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const runtime = new IsolatedAcceptanceRuntime();
  const scheduler = new PreviewScheduler({
    queue,
    contract: CONTRACT,
    runtime,
    stateRoot: root,
    now: () => clock.value,
    hostLockTtlMs: 6 * 60 * 60 * 1000,
    authorizeActor: () => Promise.resolve(true),
  });
  return {
    root,
    clock,
    queue,
    runtime,
    scheduler,
    close: () => {
      queue.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function advance(clock: { value: Date }, ms: number): void {
  clock.value = new Date(clock.value.getTime() + ms);
}

function subscribe(queue: PreviewQueueStore, prNumber: number, sha: string, now: Date): void {
  queue.subscribePreview({
    repositoryId: REPO_ID,
    repository: REPO,
    prNumber,
    headSha: sha,
    baseSha: BASE,
    targetBranch: "staging",
    headRepositoryId: REPO_ID,
    headRepository: REPO,
    isFork: false,
    actorId: 10,
    actorLogin: "reviewer",
    source: "label",
    now,
  });
}

function validate(queue: PreviewQueueStore, prNumber: number, sha: string, now: Date): void {
  for (const check of CONTRACT.requiredChecks) {
    queue.recordValidationCheck({
      repositoryId: REPO_ID,
      prNumber,
      headSha: sha,
      checkName: check.name,
      passed: true,
      requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
      now,
    });
  }
}

async function runScenario(
  name: string,
  callback: (harness: Harness) => Promise<void>,
): Promise<ScenarioEvidence> {
  const harness = createHarness();
  try {
    await callback(harness);
    const owners = harness.queue
      .listSessions()
      .filter((session) => session.readyAt !== null)
      .map((session) => session.owner);
    const generations = harness.queue.listSessions().map((session) => session.generation);
    return {
      name,
      passed: true,
      activeStackOwners: owners,
      generations,
      maxConcurrentStacks: harness.runtime.maxConcurrent,
    };
  } finally {
    harness.close();
  }
}

async function main(): Promise<void> {
  if (process.env["NODE_ENV"] === "production") {
    throw new Error("Harness acceptance preview tidak boleh dijalankan di production");
  }
  const outputArgIndex = process.argv.indexOf("--output");
  const outputPath = outputArgIndex >= 0 ? process.argv[outputArgIndex + 1] : undefined;
  if (outputPath !== undefined && !path.isAbsolute(outputPath)) {
    throw new Error("Path laporan acceptance wajib absolut");
  }
  const scenarios: ScenarioEvidence[] = [];
  scenarios.push(
    await runScenario(
      "dua-pr-dan-nightly-satu-slot",
      async ({ queue, runtime, scheduler, clock }) => {
        subscribe(queue, 142, SHA_A, clock.value);
        validate(queue, 142, SHA_A, clock.value);
        advance(clock, 1000);
        subscribe(queue, 143, SHA_B, clock.value);
        validate(queue, 143, SHA_B, clock.value);
        advance(clock, 1000);
        queue.registerNightlyReservation({
          repositoryId: REPO_ID,
          repository: REPO,
          runId: 900,
          runAttempt: 1,
          candidateSha: SHA_C,
          expectedMainSha: SHA_A,
          now: clock.value,
        });
        const nightly = await scheduler.tick();
        assert.equal(nightly.active?.kind, "nightly");
        assert.equal(runtime.starts.length, 0);
        const nightlySession = nightly.active;
        assert.ok(nightlySession);
        queue.finalizeNightlyCleanup({
          repositoryId: REPO_ID,
          runId: 900,
          runAttempt: 1,
          ok: true,
          now: clock.value,
        });
        releasePreviewSessionLock(queue.stateRoot, nightlySession);
        await scheduler.tick();
        assert.equal(runtime.starts.at(-1)?.session.prNumber, 142);
        await scheduler.tick();
        assert.equal(runtime.maxConcurrent, 1);
        queue.stopPreview({
          repositoryId: REPO_ID,
          prNumber: 142,
          reason: "stop",
          now: clock.value,
        });
        await scheduler.tick();
        await scheduler.tick();
        assert.equal(runtime.starts.at(-1)?.session.prNumber, 143);
        assert.equal(runtime.maxConcurrent, 1);
      },
    ),
  );
  scenarios.push(
    await runScenario("takeover-maintainer", async ({ queue, runtime, scheduler, clock }) => {
      subscribe(queue, 142, SHA_A, clock.value);
      validate(queue, 142, SHA_A, clock.value);
      await scheduler.tick();
      advance(clock, 1000);
      subscribe(queue, 143, SHA_B, clock.value);
      validate(queue, 143, SHA_B, clock.value);
      queue.requestTakeover({
        repositoryId: REPO_ID,
        prNumber: 143,
        actorId: 5,
        actorLogin: "maintainer",
        isMaintainer: true,
        now: clock.value,
      });
      await scheduler.tick();
      assert.equal(runtime.stops.length, 1);
      await scheduler.tick();
      assert.equal(runtime.starts.at(-1)?.session.owner, "preview:143:takeover");
    }),
  );
  scenarios.push(
    await runScenario(
      "push-gagal-tidak-mengganggu-preview-aktif",
      async ({ queue, runtime, scheduler, clock }) => {
        subscribe(queue, 142, SHA_A, clock.value);
        validate(queue, 142, SHA_A, clock.value);
        await scheduler.tick();
        advance(clock, 1000);
        queue.recordPush({
          repositoryId: REPO_ID,
          prNumber: 142,
          headSha: SHA_B,
          baseSha: BASE,
          headRepositoryId: REPO_ID,
          headRepository: REPO,
          isFork: false,
          targetBranch: "staging",
          actorId: 10,
          actorLogin: "reviewer",
          now: clock.value,
        });
        for (const check of CONTRACT.requiredChecks) {
          queue.recordValidationCheck({
            repositoryId: REPO_ID,
            prNumber: 142,
            headSha: SHA_B,
            checkName: check.name,
            passed: false,
            failureReason: "CI gagal",
            requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
            now: clock.value,
          });
        }
        await scheduler.tick();
        assert.equal(runtime.stops.length, 0);
        assert.equal(runtime.activeStack?.generation, 1);
        assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "ci_failed");
      },
    ),
  );
  scenarios.push(
    await runScenario(
      "cleanup-gagal-blokir-slot-lalu-pulih",
      async ({ queue, runtime, scheduler, clock }) => {
        subscribe(queue, 142, SHA_A, clock.value);
        validate(queue, 142, SHA_A, clock.value);
        await scheduler.tick();
        advance(clock, 1000);
        subscribe(queue, 143, SHA_B, clock.value);
        validate(queue, 143, SHA_B, clock.value);
        queue.stopPreview({
          repositoryId: REPO_ID,
          prNumber: 142,
          reason: "stop",
          now: clock.value,
        });
        runtime.stopMode = "fail";
        await scheduler.tick();
        assert.equal(queue.isSlotBlocked(), true);
        runtime.stopMode = "ok";
        const recovered = await scheduler.retryBlockedCleanup();
        assert.equal(recovered.ok, true);
        await scheduler.tick();
        await scheduler.tick();
        assert.equal(runtime.starts.at(-1)?.session.prNumber, 143);
      },
    ),
  );
  const report = {
    schemaVersion: 1,
    kind: "pr-preview-acceptance",
    mode: "isolated-in-process",
    generatedAt: new Date().toISOString(),
    passed: scenarios.every((scenario) => scenario.passed),
    scenarios,
  };
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (outputPath !== undefined) {
    const fs = await import("node:fs");
    fs.writeFileSync(outputPath, text, "utf8");
  }
  process.stdout.write(text);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `[acceptance-pr-preview] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
