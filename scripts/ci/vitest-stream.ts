import { spawn } from "node:child_process";
import readline from "node:readline";
import { sanitizeEvidence } from "../lib/evidence.ts";
import { parseVitestConsoleMarkerLine } from "./vitest-console-reporter.ts";

const ANSI_PATTERN = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\))/g;
const URL_CREDENTIALS_PATTERN =
  /\b((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^/\s:@]+:)[^@\s/]+@/gi;
const AUTHORIZATION_HEADER_PATTERN = /\b(Authorization\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\r\n,;]+)/gi;
const BEARER_PATTERN = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi;
const BASIC_PATTERN = /\b(Basic\s+)[A-Za-z0-9+/=_-]{8,}/gi;
const KEY_VALUE_SECRET_PATTERN =
  /\b(password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi;
const SECRET_ENV_KEY_PATTERN =
  /(?:secret|token|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key)/i;
const FILE_REPORTERS = new Set(["html", "json", "junit", "blob"]);

function secretEnvValues(env: NodeJS.ProcessEnv): string[] {
  const values = new Set<string>();
  for (const [key, value] of Object.entries(env)) {
    if (!SECRET_ENV_KEY_PATTERN.test(key)) continue;
    if (typeof value !== "string" || value.length < 8) continue;
    values.add(value);
  }
  return [...values].sort((left, right) => right.length - left.length);
}

export function redactSecrets(value: string, env: NodeJS.ProcessEnv = process.env): string {
  let result = value
    .replace(URL_CREDENTIALS_PATTERN, "$1***@")
    .replace(AUTHORIZATION_HEADER_PATTERN, "$1***")
    .replace(BEARER_PATTERN, "$1***")
    .replace(BASIC_PATTERN, "$1***")
    .replace(KEY_VALUE_SECRET_PATTERN, "$1$2***");
  for (const secret of secretEnvValues(env)) {
    result = result.split(secret).join("***");
  }
  return result;
}

export function sanitizeDiagnosticLine(line: string, env: NodeJS.ProcessEnv = process.env): string {
  const withoutAnsi = line.replace(ANSI_PATTERN, "").replace(/\r/g, "");
  const redacted = redactSecrets(withoutAnsi, env);
  return sanitizeEvidence(redacted);
}

export function wrapperVitestArgumentViolations(args: string[]): string[] {
  const violations: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    const next = args[index + 1];
    if (arg === "--coverage" || arg.startsWith("--coverage=") || arg.startsWith("--coverage.")) {
      violations.push(`Argumen coverage tidak diizinkan pada wrapper Vitest: ${arg}`);
      if (arg === "--coverage" && next !== undefined && !next.startsWith("-")) index += 1;
      continue;
    }
    if (
      arg === "--outputFile" ||
      arg.startsWith("--outputFile=") ||
      arg.startsWith("--outputFile.")
    ) {
      violations.push(
        `Argumen laporan berbasis berkas tidak diizinkan pada wrapper Vitest: ${arg}`,
      );
      if (arg === "--outputFile" && next !== undefined && !next.startsWith("-")) index += 1;
      continue;
    }
    if (arg === "--reporter" || arg.startsWith("--reporter=")) {
      let value = "";
      if (arg === "--reporter") {
        value = next ?? "";
        index += 1;
      } else {
        value = arg.slice("--reporter=".length);
      }
      const name = value.split(/[=:,]/)[0]?.trim() ?? "";
      if (FILE_REPORTERS.has(name)) {
        violations.push(
          `Reporter berbasis berkas tidak diizinkan pada wrapper Vitest: ${value || arg}`,
        );
      } else {
        violations.push(
          `Argumen --reporter tidak diizinkan pada wrapper Vitest; wrapper mengatur reporter sendiri: ${arg}`,
        );
      }
      continue;
    }
    if (arg === "--config" || arg.startsWith("--config=")) {
      violations.push(`Argumen --config tidak diizinkan pada wrapper Vitest: ${arg}`);
      if (arg === "--config" && next !== undefined && !next.startsWith("-")) index += 1;
    }
  }
  return violations;
}

export interface VitestStreamOptions {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs?: number | undefined;
}

export interface VitestStreamResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  spawnError: string | null;
  timedOut: boolean;
  payloads: unknown[];
  parseErrors: string[];
}

function defaultTimeoutMs(): number {
  const raw = process.env["GEMASTIK_VITEST_TIMEOUT_MS"];
  if (raw !== undefined && raw.trim().length > 0) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return 30 * 60 * 1000;
}

export async function runVitestStreaming(
  options: VitestStreamOptions,
): Promise<VitestStreamResult> {
  const childEnv: NodeJS.ProcessEnv = { ...options.env };
  delete childEnv["NODE_V8_COVERAGE"];
  const child = spawn(options.command, options.args, {
    cwd: options.cwd,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
  const payloads: unknown[] = [];
  const parseErrors: string[] = [];
  let spawnError: string | null = null;
  let timedOut = false;
  let killTimer: NodeJS.Timeout | undefined;
  let timeoutTimer: NodeJS.Timeout | undefined;

  const processDone = new Promise<{ status: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      child.once("error", (error: unknown) => {
        spawnError = error instanceof Error ? error.message : String(error);
        if (child.pid === undefined) {
          child.stdout.destroy();
          child.stderr.destroy();
          resolve({ status: null, signal: null });
        }
      });
      child.once("close", (status, signal) => {
        resolve({ status, signal });
      });
    },
  );

  const forwardStream = (
    stream: NodeJS.ReadableStream | null,
    target: NodeJS.WriteStream | null,
    scanMarker: boolean,
  ): Promise<void> => {
    if (!stream) return Promise.resolve();
    const reader = readline.createInterface({ input: stream, crlfDelay: Infinity });
    return new Promise<void>((resolve) => {
      reader.on("line", (line: string) => {
        if (scanMarker) {
          const parsed = parseVitestConsoleMarkerLine(line);
          if (parsed.matched) {
            if (parsed.ok) payloads.push(parsed.payload);
            else parseErrors.push(parsed.error);
            return;
          }
        }
        const sanitized = sanitizeDiagnosticLine(line, childEnv);
        if (target && sanitized.length > 0) target.write(`${sanitized}\n`);
      });
      reader.once("close", () => {
        resolve();
      });
    });
  };

  const stdoutDone = forwardStream(child.stdout, process.stdout, true);
  const stderrDone = forwardStream(child.stderr, process.stderr, false);
  const effectiveTimeout = options.timeoutMs ?? defaultTimeoutMs();
  if (effectiveTimeout > 0) {
    timeoutTimer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 5000);
      killTimer.unref();
    }, effectiveTimeout);
    timeoutTimer.unref();
  }
  const finished = await processDone;
  if (timeoutTimer) clearTimeout(timeoutTimer);
  if (killTimer) clearTimeout(killTimer);
  await Promise.all([stdoutDone, stderrDone]);
  return {
    status: finished.status,
    signal: finished.signal,
    spawnError,
    timedOut,
    payloads,
    parseErrors,
  };
}
