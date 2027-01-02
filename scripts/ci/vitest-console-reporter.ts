import type { Reporter, SerializedError, TestModule, TestRunEndReason } from "vitest/node";

export const VITEST_REPORT_MARKER = "@@GEMASTIK_VITEST_REPORT_V1@@";

export interface VitestConsoleAssertionResult {
  title: string;
  ancestorTitles: string[];
  status: string;
}

export interface VitestConsoleTestFileResult {
  name: string;
  status: string;
  assertionResults: VitestConsoleAssertionResult[];
  messages: string[];
}

export interface VitestConsolePayload {
  success: boolean;
  reason: string;
  testResults: VitestConsoleTestFileResult[];
  unhandledErrors: string[];
}

export type VitestConsoleLine =
  | { matched: false }
  | { matched: true; ok: true; payload: unknown }
  | { matched: true; ok: false; error: string };

function errorMessage(error: unknown): string {
  if (typeof error === "string") return error.slice(0, 2000);
  if (error !== null && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message.slice(0, 2000);
  }
  return String(error).slice(0, 2000);
}

export function parseVitestConsoleMarkerLine(line: string): VitestConsoleLine {
  if (!line.startsWith(VITEST_REPORT_MARKER)) return { matched: false };
  const raw = line.slice(VITEST_REPORT_MARKER.length);
  if (raw.length === 0) {
    return { matched: true, ok: false, error: "baris penanda Vitest tidak memiliki payload" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    return {
      matched: true,
      ok: false,
      error: `payload penanda Vitest bukan JSON valid: ${errorMessage(error)}`,
    };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { matched: true, ok: false, error: "payload penanda Vitest bukan objek" };
  }
  return { matched: true, ok: true, payload: parsed };
}

export function collectVitestConsoleReports(lines: Iterable<string>): {
  payloads: unknown[];
  errors: string[];
} {
  const payloads: unknown[] = [];
  const errors: string[] = [];
  for (const line of lines) {
    const parsed = parseVitestConsoleMarkerLine(line);
    if (!parsed.matched) continue;
    if (parsed.ok) payloads.push(parsed.payload);
    else errors.push(parsed.error);
  }
  return { payloads, errors };
}

export function vitestConsolePayloadViolations(
  payloads: unknown[],
  parseErrors: string[],
): string[] {
  const violations = parseErrors.map((error) => `Pesan laporan Vitest rusak: ${error}`);
  if (payloads.length === 0) {
    violations.push("Pesan laporan Vitest tidak ditemukan pada keluaran proses");
  } else if (payloads.length > 1) {
    violations.push(`Pesan laporan Vitest ganda: ${String(payloads.length)} payload`);
  }
  return violations;
}

function assertionStatus(testCase: {
  result: () => { state: string };
  options?: { mode?: string };
}): string {
  const result = testCase.result();
  if (result.state === "skipped" && testCase.options?.mode === "todo") return "todo";
  if (
    result.state === "passed" ||
    result.state === "failed" ||
    result.state === "skipped" ||
    result.state === "pending"
  ) {
    return result.state;
  }
  return "unknown";
}

function moduleFileResult(module: TestModule): VitestConsoleTestFileResult {
  const assertionResults: VitestConsoleAssertionResult[] = [];
  for (const testCase of module.children.allTests()) {
    const ancestorTitles: string[] = [];
    let parent = testCase.parent;
    while (parent.type === "suite") {
      ancestorTitles.push(parent.name);
      parent = parent.parent;
    }
    ancestorTitles.reverse();
    assertionResults.push({
      title: testCase.name,
      ancestorTitles,
      status: assertionStatus(testCase),
    });
  }
  const messages = module.errors().map((error) => errorMessage(error));
  const failed =
    module.state() === "failed" ||
    messages.length > 0 ||
    assertionResults.some((assertion) => assertion.status === "failed");
  return {
    name: module.moduleId,
    status: failed ? "failed" : "passed",
    assertionResults,
    messages,
  };
}

export default class VitestConsoleReporter implements Reporter {
  onTestRunEnd(
    testModules: ReadonlyArray<TestModule>,
    unhandledErrors: ReadonlyArray<SerializedError>,
    reason: TestRunEndReason,
  ): void {
    const testResults = testModules.map(moduleFileResult);
    const unhandled = unhandledErrors.map((error) => errorMessage(error));
    const hasFailedFile = testResults.some((file) => file.status === "failed");
    const success = reason === "passed" && !hasFailedFile && unhandled.length === 0;
    const payload: VitestConsolePayload = {
      success,
      reason,
      testResults,
      unhandledErrors: unhandled,
    };
    process.stdout.write(`\n${VITEST_REPORT_MARKER}${JSON.stringify(payload)}\n`);
  }
}
