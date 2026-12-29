import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { repoRoot } from "./config.ts";
import { newRunId } from "./fixtures.ts";
import { startControlledPageServer, startMockAiPlane, type MockServer } from "./mock-ai-plane.ts";
import { startLocalStack, type LocalStack } from "./stack.ts";

interface PlaywrightJsonReport {
  suites?: Array<{
    specs?: Array<{
      title: string;
      ok?: boolean;
      tests?: Array<{
        status?: string;
        results?: Array<{ status?: string; duration?: number }>;
      }>;
    }>;
    suites?: PlaywrightJsonReport["suites"];
  }>;
  errors?: unknown[];
}

interface NormalizedTest {
  title: string;
  status: string;
  durationMs: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectSpecs(
  suites: PlaywrightJsonReport["suites"],
  prefix: string[],
  output: NormalizedTest[],
): void {
  for (const suite of suites ?? []) {
    collectSpecs(suite.suites, prefix, output);
    for (const spec of suite.specs ?? []) {
      const tests = spec.tests ?? [];
      const statuses = tests.map((test) => {
        const results = test.results ?? [];
        const last = results.at(-1);
        return last?.status ?? test.status ?? "unknown";
      });
      const status =
        statuses.find((entry) => entry !== "passed") ??
        (statuses.length > 0 ? "passed" : "unknown");
      const durationMs = tests.reduce((sum, test) => {
        const results = test.results ?? [];
        return sum + (results.at(-1)?.duration ?? 0);
      }, 0);
      output.push({ title: [...prefix, spec.title].join(" > "), status, durationMs });
    }
  }
}

function parsePlaywrightReport(file: string): {
  tests: NormalizedTest[];
  summary: Record<string, number>;
  report: unknown;
} {
  if (!existsSync(file)) {
    return { tests: [], summary: {}, report: null };
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isRecord(parsed)) return { tests: [], summary: {}, report: null };
    const report = parsed as PlaywrightJsonReport;
    const tests: NormalizedTest[] = [];
    collectSpecs(report.suites, [], tests);
    const summary = tests.reduce<Record<string, number>>((accumulator, test) => {
      accumulator[test.status] = (accumulator[test.status] ?? 0) + 1;
      return accumulator;
    }, {});
    return { tests, summary, report: parsed };
  } catch {
    return { tests: [], summary: {}, report: null };
  }
}

function gitSha(): string {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot(),
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim().replace(/\s+/g, "") : "unknown";
}

function runPlaywright(
  root: string,
  env: NodeJS.ProcessEnv,
): Promise<{ status: number | null; error?: Error }> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        path.join(root, "node_modules", "playwright", "cli.js"),
        "test",
        "--config",
        path.join(root, "e2e", "synthetic", "playwright.config.ts"),
      ],
      { cwd: root, env, stdio: "inherit" },
    );
    child.once("error", (error) => {
      resolve({ status: null, error });
    });
    child.once("exit", (status) => {
      resolve({ status });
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
  const reportDir =
    process.env["E2E_REPORT_DIR"]?.trim() ||
    path.join(root, "test-results", "e2e-synthetic", runId);
  mkdirSync(reportDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();

  let pageServer: MockServer | null = null;
  let mockAi: MockServer | null = null;
  let stack: LocalStack | null = null;
  let cleanupError: string | null = null;
  let exitCode = 1;

  const signalHandlers: Array<{ signal: NodeJS.Signals; handler: () => void }> = [];
  const signalState = { interrupted: false };
  try {
    if (external && process.env["E2E_MOCK_AI_URL"]) {
      throw new Error("Runtime staging eksternal tidak boleh memakai AI mock");
    }
    const env: NodeJS.ProcessEnv = { ...process.env, E2E_SYNTHETIC_RUN_ID: runId };
    if (!external) {
      pageServer = await startControlledPageServer(runId);
      mockAi = await startMockAiPlane({ runId, controlledPageBaseUrl: pageServer.url });
      stack = await startLocalStack({ runId, mockAiUrl: mockAi.url });
      Object.assign(env, stack.env);
      env["E2E_SYNTHETIC_RUN_ID"] = runId;
      env["E2E_REPORT_DIR"] = reportDir;
      const handleSignal = () => {
        signalState.interrupted = true;
      };
      for (const signal of ["SIGINT", "SIGTERM"] as const) {
        process.once(signal, handleSignal);
        signalHandlers.push({ signal, handler: handleSignal });
      }
    } else {
      env["E2E_REPORT_DIR"] = reportDir;
      env["E2E_SYNTHETIC_RUN_ID"] = runId;
    }

    const result = await runPlaywright(root, env);
    if (result.error) throw result.error;
    exitCode = signalState.interrupted ? 130 : (result.status ?? 1);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    exitCode = 1;
  } finally {
    for (const entry of signalHandlers) process.off(entry.signal, entry.handler);
    const parsed = parsePlaywrightReport(path.join(reportDir, "playwright.json"));
    const cleanupState: { verified: boolean; error: string | null } = {
      verified: true,
      error: null,
    };
    const report = {
      harness: "e2e-synthetic",
      mode: external ? "external" : "local",
      runId,
      commitSha: gitSha(),
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedMs,
      status: exitCode === 0 ? "passed" : "failed",
      tests: parsed.tests,
      summary: parsed.summary,
      images: stack?.imageDigests ?? {},
      mockEvents: mockAi ? eventSummary(mockAi.events) : {},
      controlledPageRequests: pageServer ? eventSummary(pageServer.events) : {},
      cleanup: cleanupState,
    };
    if (stack) {
      try {
        stack.cleanup();
      } catch (error) {
        cleanupError = error instanceof Error ? error.message : String(error);
        cleanupState.verified = false;
        cleanupState.error = cleanupError;
        if (exitCode === 0) exitCode = 1;
      }
    }
    if (mockAi) await mockAi.close().catch(() => undefined);
    if (pageServer) await pageServer.close().catch(() => undefined);
    writeFileSync(
      path.join(reportDir, "report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
      "utf8",
    );
    process.stdout.write(`Laporan E2E sintetis: ${path.relative(root, reportDir)}\n`);
  }
  process.exitCode = exitCode;
}

void main();
