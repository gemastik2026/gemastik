import process from "node:process";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult,
} from "playwright/types/testReporter";
import {
  PLAYWRIGHT_REPORT_MARKER,
  sanitizeReportText,
  type E2eTestResult,
  type PlaywrightReporterPayload,
} from "./report.ts";

function errorText(error: TestError): string {
  if (typeof error.message === "string" && error.message.length > 0) return error.message;
  if (typeof error.value === "string" && error.value.length > 0) return error.value;
  return "";
}

function testError(result: TestResult): string | undefined {
  const messages = result.errors
    .map((entry) => errorText(entry))
    .filter((entry) => entry.length > 0);
  if (messages.length === 0) {
    if (result.status === "passed") return undefined;
    return `Status test ${result.status}`;
  }
  return sanitizeReportText(messages.join(" | "), { maxLength: 1000 });
}

function writeLine(line: string): Promise<void> {
  return new Promise((resolve) => {
    process.stdout.write(`${line}\n`, () => {
      resolve();
    });
  });
}

export default class E2eSyntheticReporter implements Reporter {
  private suite: Suite | null = null;
  private readonly records = new Map<string, E2eTestResult>();
  private readonly errors: string[] = [];

  onBegin(_config: FullConfig, suite: Suite): void {
    this.suite = suite;
    this.records.clear();
    this.errors.length = 0;
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const title = sanitizeReportText(test.title, { maxLength: 300 });
    if (this.records.has(test.id)) {
      this.errors.push(`Hasil test ganda: ${title}`);
      return;
    }
    const entry: E2eTestResult = {
      title,
      status: result.status,
      durationMs: Math.max(0, Math.round(result.duration)),
    };
    const error = testError(result);
    if (error !== undefined) entry.error = error;
    this.records.set(test.id, entry);
    process.stdout.write(`[${result.status}] ${title} (${String(entry.durationMs)} ms)\n`);
  }

  onError(error: TestError): void {
    this.errors.push(
      sanitizeReportText(errorText(error) || "Error reporter Playwright", {
        maxLength: 1000,
      }),
    );
  }

  async onEnd(result: FullResult): Promise<void> {
    const tests: E2eTestResult[] = [];
    const suiteTests = this.suite?.allTests() ?? [];
    if (suiteTests.length === 0) {
      tests.push(...this.records.values());
    } else {
      for (const test of suiteTests) {
        const recorded = this.records.get(test.id);
        if (recorded) {
          tests.push(recorded);
          continue;
        }
        tests.push({
          title: sanitizeReportText(test.title, { maxLength: 300 }),
          status: "missing",
          durationMs: 0,
          error: "Hasil test tidak ditemukan",
        });
      }
    }
    const payload: PlaywrightReporterPayload = {
      harness: "playwright-reporter",
      status: result.status,
      tests,
      errors: [...this.errors],
    };
    await writeLine(`${PLAYWRIGHT_REPORT_MARKER}${JSON.stringify(payload)}`);
  }

  printsToStdio(): boolean {
    return true;
  }
}
