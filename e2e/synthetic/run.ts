import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { verifyPlaywrightTestPatch } from "../../scripts/ci/patch-playwright-test.ts";
import { repoRoot } from "./config.ts";
import { newRunId } from "./fixtures.ts";
import { startControlledPageServer, startMockAiPlane } from "./mock-ai-plane.ts";
import type { MockServer } from "./mock-ai-plane.ts";
import {
  RUN_RESULT_MARKER,
  PLAYWRIGHT_REPORT_MARKER,
  assertRequiredE2eCases,
  parsePlaywrightReporterPayload,
  redactSecrets,
  sanitizeReportText,
  summarizeTests,
  type E2eSyntheticResult,
  type E2eTestResult,
} from "./report.ts";
import { startLocalStack } from "./stack.ts";
import type { LocalStack } from "./stack.ts";

interface PlaywrightRunResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  error?: Error | undefined;
  payloads: string[];
}

function gitSha(): string {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot(),
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim().replace(/\s+/g, "") : "unknown";
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function resolveWorkDir(root: string): { workDir: string; owned: boolean } {
  const provided = process.env["E2E_WORK_DIR"]?.trim();
  if (provided) {
    if (!path.isAbsolute(provided)) {
      throw new Error("E2E_WORK_DIR wajib berupa path absolut");
    }
    const workDir = path.resolve(provided);
    if (isWithin(root, workDir)) {
      throw new Error("E2E_WORK_DIR wajib berada di luar repo");
    }
    mkdirSync(workDir, { recursive: true, mode: 0o700 });
    return { workDir, owned: false };
  }
  const workDir = mkdtempSync(path.join(os.tmpdir(), "gemastik-e2e-synthetic-"));
  if (isWithin(root, workDir)) {
    rmSync(workDir, { recursive: true, force: true });
    throw new Error("Direktori kerja sementara E2E tidak boleh berada di dalam repo");
  }
  return { workDir, owned: true };
}

function runPlaywright(
  root: string,
  env: NodeJS.ProcessEnv,
  onChild: (child: ChildProcess) => void,
): Promise<PlaywrightRunResult> {
  return new Promise((resolve) => {
    const payloads: string[] = [];
    let stdoutBuffer = "";
    let stderrBuffer = "";
    let settled = false;
    const child = spawn(
      process.execPath,
      [
        path.join(root, "node_modules", "playwright", "cli.js"),
        "test",
        "--config",
        path.join(root, "e2e", "synthetic", "playwright.config.ts"),
      ],
      { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    onChild(child);
    const forwardLine = (rawLine: string): void => {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line.length === 0) return;
      if (line.startsWith(PLAYWRIGHT_REPORT_MARKER)) {
        payloads.push(line.slice(PLAYWRIGHT_REPORT_MARKER.length));
        return;
      }
      process.stdout.write(`${redactSecrets(line, env)}\n`);
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutBuffer += chunk;
      for (;;) {
        const newline = stdoutBuffer.indexOf("\n");
        if (newline < 0) break;
        const line = stdoutBuffer.slice(0, newline);
        stdoutBuffer = stdoutBuffer.slice(newline + 1);
        forwardLine(line);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderrBuffer.length < 64 * 1024) {
        stderrBuffer += chunk.slice(0, 64 * 1024 - stderrBuffer.length);
      }
    });
    const finish = (status: number | null, signal: NodeJS.Signals | null, error?: Error): void => {
      if (settled) return;
      settled = true;
      if (stdoutBuffer.length > 0) {
        forwardLine(stdoutBuffer);
        stdoutBuffer = "";
      }
      if (stderrBuffer.trim().length > 0) {
        process.stderr.write(`${redactSecrets(stderrBuffer, env)}\n`);
      }
      const result: PlaywrightRunResult = { status, signal, payloads };
      if (error !== undefined) result.error = error;
      resolve(result);
    };
    child.once("error", (error) => {
      finish(null, null, error);
    });
    child.once("close", (status, signal) => {
      finish(status, signal);
    });
  });
}

function eventSummary(events: ReadonlyArray<{ type: string }>): Record<string, number> {
  return events.reduce<Record<string, number>>((accumulator, event) => {
    accumulator[event.type] = (accumulator[event.type] ?? 0) + 1;
    return accumulator;
  }, {});
}

async function main(): Promise<void> {
  const external = process.env["E2E_SYNTHETIC_EXTERNAL"] === "1";
  const runId = process.env["E2E_SYNTHETIC_RUN_ID"]?.trim() || newRunId();
  const root = repoRoot();
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();

  let pageServer: MockServer | null = null;
  let mockAi: MockServer | null = null;
  let stack: LocalStack | null = null;
  let activeChild: ChildProcess | null = null;
  let workDir: string | null = null;
  let workDirOwned = false;
  let interrupted = false;
  const isInterrupted = (): boolean => interrupted;
  const signalHandlers: Array<{ signal: NodeJS.Signals; handler: () => void }> = [];

  let exitCode = 1;
  let tests: E2eTestResult[] = [];
  let reporterErrors: string[] = [];
  let runError: string | null = null;
  const cleanupState: { verified: boolean; error: string | null } = {
    verified: true,
    error: null,
  };

  const recordCleanupError = (error: unknown): void => {
    const message = sanitizeReportText(error, { maxLength: 500, env: process.env });
    cleanupState.verified = false;
    cleanupState.error =
      cleanupState.error === null ? message : `${cleanupState.error}; ${message}`;
    if (exitCode === 0) exitCode = 1;
  };

  const handleSignal = (): void => {
    interrupted = true;
    if (activeChild && !activeChild.killed) {
      activeChild.kill("SIGTERM");
    }
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, handleSignal);
    signalHandlers.push({ signal, handler: handleSignal });
  }

  try {
    verifyPlaywrightTestPatch({ root });
    const resolvedWorkDir = resolveWorkDir(root);
    workDir = resolvedWorkDir.workDir;
    workDirOwned = resolvedWorkDir.owned;
    if (isInterrupted()) throw new Error("Proses dihentikan oleh sinyal");

    if (external && process.env["E2E_MOCK_AI_URL"]) {
      throw new Error("Runtime staging eksternal tidak boleh memakai AI mock");
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      E2E_SYNTHETIC_RUN_ID: runId,
      E2E_WORK_DIR: workDir,
    };
    if (!external) {
      pageServer = await startControlledPageServer(runId);
      mockAi = await startMockAiPlane({ runId, controlledPageBaseUrl: pageServer.url });
      stack = await startLocalStack({ runId, mockAiUrl: mockAi.url });
      Object.assign(env, stack.env);
      env["E2E_SYNTHETIC_RUN_ID"] = runId;
      env["E2E_WORK_DIR"] = workDir;
    }
    if (isInterrupted()) throw new Error("Proses dihentikan oleh sinyal");

    const result = await runPlaywright(root, env, (child) => {
      activeChild = child;
      if (isInterrupted() && !child.killed) child.kill("SIGTERM");
    });
    activeChild = null;
    if (result.error) throw result.error;
    const reporterPayload = parsePlaywrightReporterPayload(result.payloads);
    tests = reporterPayload.tests;
    reporterErrors = reporterPayload.errors;
    assertRequiredE2eCases(tests);

    const failedTests = tests.some((test) => test.status !== "passed");
    if (result.status !== 0) {
      const detail = result.signal
        ? `sinyal ${result.signal}`
        : `kode ${String(result.status ?? 1)}`;
      runError = `Playwright gagal dengan ${detail}`;
      exitCode = 1;
    } else if (reporterPayload.status !== "passed" || failedTests) {
      runError = "Hasil runner Playwright tidak lulus";
      exitCode = 1;
    } else if (reporterErrors.length > 0) {
      runError = "Reporter Playwright melaporkan error";
      exitCode = 1;
    } else {
      exitCode = 0;
    }
    if (isInterrupted()) exitCode = 130;
  } catch (error) {
    runError = sanitizeReportText(error, { maxLength: 1000, env: process.env });
    if (runError.length > 0) process.stderr.write(`${runError}\n`);
    exitCode = 1;
  } finally {
    for (const entry of signalHandlers) process.off(entry.signal, entry.handler);
    if (stack) {
      try {
        stack.cleanup();
      } catch (error) {
        recordCleanupError(error);
      }
    }
    if (mockAi) await mockAi.close().catch(() => undefined);
    if (pageServer) await pageServer.close().catch(() => undefined);
    if (workDir && workDirOwned) {
      try {
        rmSync(workDir, { recursive: true, force: true });
      } catch (error) {
        recordCleanupError(error);
      }
    }
    if (isInterrupted()) exitCode = 130;
  }

  const finishedAt = new Date().toISOString();
  const durationMs = Date.now() - startedMs;
  const finalResult: E2eSyntheticResult = {
    harness: "e2e-synthetic",
    mode: external ? "external" : "local",
    runId,
    commitSha: gitSha(),
    startedAt,
    finishedAt,
    durationMs,
    status: exitCode === 0 ? "passed" : "failed",
    tests,
    summary: summarizeTests(tests),
    errors: runError === null ? reporterErrors : [...reporterErrors, runError],
    images: stack?.imageDigests ?? {},
    mockEvents: mockAi ? eventSummary(mockAi.events) : {},
    controlledPageRequests: pageServer ? eventSummary(pageServer.events) : {},
    cleanup: cleanupState,
  };
  if (runError !== null) finalResult.error = runError;

  process.stdout.write(
    `E2E sintetis ${finalResult.mode} ${runId}: ${finalResult.status} (${String(durationMs)} ms)\n`,
  );
  for (const test of tests) {
    const errorText = test.error ? ` - ${test.error}` : "";
    process.stdout.write(
      `  [${test.status}] ${test.title} (${String(test.durationMs)} ms)${errorText}\n`,
    );
  }
  if (runError !== null) process.stdout.write(`Error: ${runError}\n`);
  if (!cleanupState.verified && cleanupState.error !== null) {
    process.stdout.write(`Cleanup gagal: ${cleanupState.error}\n`);
  }
  process.stdout.write(`${RUN_RESULT_MARKER}${JSON.stringify(finalResult)}\n`);
  process.exitCode = exitCode;
}

void main();
