import process from "node:process";

export const PLAYWRIGHT_REPORT_MARKER = "__GEMASTIK_PLAYWRIGHT_REPORT__=";
export const RUN_RESULT_MARKER = "__GEMASTIK_E2E_RESULT__=";

export interface E2eRequiredCase {
  check: string;
  pattern: RegExp;
}

export const E2E_REQUIRED_CASES: readonly E2eRequiredCase[] = [
  { check: "platform-admin-mcp-discovery-publish", pattern: /^platform:/i },
  { check: "ppid-chat-request-officer-status", pattern: /^PPID:/i },
  {
    check: "dukcapil-form-submit-status-attachment",
    pattern: /^Dukcapil dan DPMPTSP/i,
  },
  {
    check: "dpmptsp-form-submit-status-attachment",
    pattern: /^Dukcapil dan DPMPTSP/i,
  },
  { check: "knowledge-pdf-mineru-lightrag-chat-gpu", pattern: /^Knowledge dan AI:/i },
  { check: "firecrawl-controlled-page-knowledge", pattern: /^Firecrawl:/i },
  { check: "access-denied-cross-tenant-no-production-mutation", pattern: /^akses:/i },
];

export interface E2eTestResult {
  title: string;
  status: string;
  durationMs: number;
  error?: string | undefined;
}

export interface PlaywrightReporterPayload {
  harness: "playwright-reporter";
  status: string;
  tests: E2eTestResult[];
  errors: string[];
}

export interface E2eSyntheticResult {
  harness: "e2e-synthetic";
  mode: "external" | "local";
  runId: string;
  commitSha: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  status: "passed" | "failed";
  tests: E2eTestResult[];
  summary: Record<string, number>;
  errors: string[];
  error?: string | undefined;
  images: Record<string, string>;
  mockEvents: Record<string, number>;
  controlledPageRequests: Record<string, number>;
  cleanup: { verified: boolean; error: string | null };
}

const TEST_STATUSES = new Set([
  "passed",
  "failed",
  "timedOut",
  "skipped",
  "interrupted",
  "missing",
]);
const RUN_STATUSES = new Set(["passed", "failed", "timedout", "interrupted"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function redactSecrets(text: string, env: NodeJS.ProcessEnv = process.env): string {
  let sanitized = text
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/\u0000/g, "")
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      "[REDACTED_PRIVATE_KEY]",
    )
    .replace(
      /(\b(?:authorization|proxy-authorization)\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|session[_-]?secret|authorization|credential)[A-Za-z0-9_-]*\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "$1[REDACTED]",
    );
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string" || value.length < 4) continue;
    if (
      !/(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|credential|private[_-]?key)/i.test(
        key,
      )
    ) {
      continue;
    }
    sanitized = sanitized.split(value).join("[REDACTED]");
  }
  return sanitized;
}

export const coerceToString: (value: unknown) => string = String;

export function sanitizeReportText(
  value: unknown,
  options: { maxLength?: number | undefined; env?: NodeJS.ProcessEnv | undefined } = {},
): string {
  const maxLength = options.maxLength ?? 1000;
  const raw =
    typeof value === "string"
      ? value
      : value instanceof Error
        ? value.message
        : value === undefined || value === null
          ? ""
          : coerceToString(value);
  const compact = redactSecrets(raw, options.env ?? process.env)
    .replace(/\s+/g, " ")
    .trim();
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, maxLength)}...[dipotong]`;
}

export function summarizeTests(tests: readonly E2eTestResult[]): Record<string, number> {
  return tests.reduce<Record<string, number>>((accumulator, test) => {
    accumulator[test.status] = (accumulator[test.status] ?? 0) + 1;
    return accumulator;
  }, {});
}

export function markerPayloads(text: string, marker: string): string[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.startsWith(marker))
    .map((line) => line.slice(marker.length));
}

export function parsePlaywrightReporterPayload(
  payloads: readonly string[],
): PlaywrightReporterPayload {
  if (payloads.length === 0) {
    throw new Error("Hasil reporter Playwright tidak ditemukan");
  }
  if (payloads.length > 1) {
    throw new Error("Hasil reporter Playwright ganda");
  }
  const raw = payloads[0] ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Hasil reporter Playwright bukan JSON valid");
  }
  if (!isRecord(parsed) || parsed["harness"] !== "playwright-reporter") {
    throw new Error("Struktur hasil reporter Playwright tidak valid");
  }
  const status = parsed["status"];
  if (typeof status !== "string" || !RUN_STATUSES.has(status)) {
    throw new Error("Status hasil reporter Playwright tidak valid");
  }
  const rawErrors = parsed["errors"];
  if (!isUnknownArray(rawErrors) || rawErrors.some((entry) => typeof entry !== "string")) {
    throw new Error("Daftar error reporter Playwright tidak valid");
  }
  const errors = rawErrors.map((entry) =>
    sanitizeReportText(entry, { maxLength: 1000, env: process.env }),
  );
  const rawTests = parsed["tests"];
  if (!isUnknownArray(rawTests)) {
    throw new Error("Daftar test reporter Playwright tidak valid");
  }
  if (rawTests.length === 0) {
    throw new Error("Hasil reporter Playwright kosong (nol tes)");
  }
  const tests: E2eTestResult[] = [];
  const seenTitles = new Set<string>();
  for (const entry of rawTests) {
    if (!isRecord(entry)) throw new Error("Entri test reporter Playwright tidak valid");
    const title = entry["title"];
    const testStatus = entry["status"];
    const durationMs = entry["durationMs"];
    const error = entry["error"];
    if (typeof title !== "string" || title.trim().length === 0) {
      throw new Error("Judul test reporter Playwright tidak valid");
    }
    if (typeof testStatus !== "string" || !TEST_STATUSES.has(testStatus)) {
      throw new Error(`Status test reporter Playwright tidak valid: ${title}`);
    }
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) {
      throw new Error(`Durasi test reporter Playwright tidak valid: ${title}`);
    }
    if (error !== undefined && typeof error !== "string") {
      throw new Error(`Error test reporter Playwright tidak valid: ${title}`);
    }
    if (seenTitles.has(title)) {
      throw new Error(`Hasil test Playwright ganda: ${title}`);
    }
    seenTitles.add(title);
    const normalized: E2eTestResult = {
      title,
      status: testStatus,
      durationMs: Math.round(durationMs),
    };
    if (typeof error === "string" && error.length > 0) {
      normalized.error = sanitizeReportText(error, { maxLength: 1000, env: process.env });
    }
    tests.push(normalized);
  }
  return { harness: "playwright-reporter", status, tests, errors };
}

export function assertRequiredE2eCases(tests: readonly E2eTestResult[]): void {
  for (const required of E2E_REQUIRED_CASES) {
    if (!tests.some((test) => required.pattern.test(test.title))) {
      throw new Error(`Test E2E wajib tidak ditemukan: ${required.check}`);
    }
  }
}
