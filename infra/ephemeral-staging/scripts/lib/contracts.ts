import { appendFileSync, readFileSync } from "node:fs";
export const SHA_PATTERN = /^[0-9a-f]{40}$/;
export const HEX_DIGEST_PATTERN = /^[0-9a-f]{64}$/;
export const CORRELATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const HEAVY_TRIVY_SKIPPED_TARGETS: ReadonlySet<string> = new Set([
  "systems/ai-plane/mineru/Dockerfile|final|linux/amd64",
]);

export interface CorrelationIdentityInput {
  repository: unknown;
  repositoryId?: unknown;
  runId: unknown;
  runAttempt: unknown;
}

export interface FoundArg {
  key: string;
  value: string | true | undefined;
}

export function fail(message: string): never {
  throw new Error(message);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) fail(`${label} wajib berupa string`);
  return value;
}

export function requireSha(value: unknown, label: string): string {
  if (typeof value !== "string" || !SHA_PATTERN.test(value)) {
    fail(`${label} wajib berupa SHA commit penuh 40 karakter heksadesimal huruf kecil`);
  }
  return value;
}

export function requireHexDigest(value: unknown, label: string): string {
  if (typeof value !== "string" || !HEX_DIGEST_PATTERN.test(value)) {
    fail(`${label} wajib berupa digest heksadesimal 64 karakter`);
  }
  return value;
}

export function requireCorrelationId(value: unknown): string {
  if (typeof value !== "string" || !CORRELATION_ID_PATTERN.test(value)) {
    fail("correlation_id wajib berupa pengenal aman 1-128 karakter");
  }
  return value;
}

export function requireRepository(value: unknown, label: string): string {
  if (typeof value !== "string" || !REPOSITORY_PATTERN.test(value)) {
    fail(`${label} wajib berupa owner/repo`);
  }
  return value;
}

export function requirePositiveInteger(value: unknown, label: string): number {
  const parsed = typeof value === "string" && /^[1-9][0-9]*$/.test(value) ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isSafeInteger(parsed) || parsed <= 0) {
    fail(`${label} wajib berupa bilangan bulat positif`);
  }
  return parsed;
}

export function requireStrictPositiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    fail(`${label} wajib berupa bilangan bulat positif numerik`);
  }
  return value;
}

export function requireNonNegativeInteger(value: unknown, label: string): number {
  const parsed =
    typeof value === "string" && /^(?:0|[1-9][0-9]*)$/.test(value) ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isSafeInteger(parsed) || parsed < 0) {
    fail(`${label} wajib berupa bilangan bulat tidak negatif`);
  }
  return parsed;
}

export function requirePositiveNumber(value: unknown, label: string): number {
  const parsed =
    typeof value === "string" && /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value)
      ? Number(value)
      : value;
  if (typeof parsed !== "number" || !Number.isFinite(parsed) || parsed <= 0) {
    fail(`${label} wajib berupa angka positif`);
  }
  return parsed;
}

export function requireBoolean(value: unknown, label: string): boolean {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  fail(`${label} wajib berupa boolean`);
}

export function requireChoice<const T extends string>(
  value: unknown,
  choices: readonly T[],
  label: string,
): T {
  if (typeof value !== "string") {
    fail(`${label} wajib salah satu dari: ${choices.join(", ")}`);
  }
  const matched = choices.find((choice) => choice === value);
  if (matched === undefined) {
    fail(`${label} wajib salah satu dari: ${choices.join(", ")}`);
  }
  return matched;
}

export function requireArray(value: unknown, label: string): unknown[] {
  if (!isUnknownArray(value)) fail(`${label} wajib berupa larik`);
  return value;
}

export function parseJson(text: string, label = "JSON"): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    fail(`${label} tidak dapat diurai`);
  }
}

export function readJsonFile(file: string, label = file): unknown {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    fail(`${label} tidak dapat dibaca`);
  }
  return parseJson(text, label);
}

export function parseArgs(argv: readonly string[]): Map<string, string | true> {
  const result = new Map<string, string | true>();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (typeof token !== "string" || !token.startsWith("--")) {
      fail(`Argumen tidak dikenal: ${String(token)}`);
    }
    const key = token.slice(2);
    if (key.length === 0) fail("Argumen kosong tidak valid");
    const next = argv[index + 1];
    if (result.has(key)) fail(`Argumen ganda: --${key}`);
    if (next === undefined || next.startsWith("--")) {
      result.set(key, true);
    } else {
      result.set(key, next);
      index += 1;
    }
  }
  return result;
}

function aliasKeys(key: string): string[] {
  const candidates = [key];
  if (key.includes("-")) candidates.push(key.replace(/-/g, "_"));
  if (key.includes("_")) candidates.push(key.replace(/_/g, "-"));
  return [...new Set(candidates)];
}

export function lookupArg(
  args: ReadonlyMap<string, string | true>,
  key: string,
): FoundArg | undefined {
  for (const candidate of aliasKeys(key)) {
    if (args.has(candidate)) return { key: candidate, value: args.get(candidate) };
  }
  return undefined;
}

export function requireArg(args: ReadonlyMap<string, string | true>, key: string): string {
  const found = lookupArg(args, key);
  const value = found?.value;
  if (typeof value !== "string" || value.length === 0) {
    fail(`Argumen --${key} wajib diisi`);
  }
  return value;
}

export function optionalArg(
  args: ReadonlyMap<string, string | true>,
  key: string,
): string | undefined {
  const found = lookupArg(args, key);
  if (found === undefined) return undefined;
  const value = found.value;
  if (value === true) return "true";
  if (typeof value !== "string" || value.length === 0) {
    fail(`Argumen --${key} wajib memiliki nilai`);
  }
  return value;
}

export function appendGithubOutputs(
  outputFile: string | undefined,
  outputs: Record<string, unknown>,
): void {
  if (!outputFile) return;
  let lines = "";
  for (const [key, value] of Object.entries(outputs)) {
    if (!/^[a-z0-9_]+$/.test(key)) fail(`Nama output tidak valid: ${key}`);
    const text = String(value);
    if (/[\r\n]/.test(text)) fail(`Nilai output mengandung baris baru: ${key}`);
    lines += `${key}=${text}\n`;
  }
  appendFileSync(outputFile, lines);
}

export function jsonOutput(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function deriveCorrelationId({
  repository,
  repositoryId,
  runId,
  runAttempt,
}: CorrelationIdentityInput): string {
  const repo = requireRepository(repository, "repository");
  const run = requirePositiveInteger(runId, "run_id");
  const attempt = requirePositiveInteger(runAttempt, "run_attempt");
  const repoId =
    repositoryId === undefined || repositoryId === null || repositoryId === ""
      ? null
      : requirePositiveInteger(repositoryId, "repository_id");
  const repoSlug = repo.replace("/", "-").replace(/[^A-Za-z0-9._-]/g, "-");
  const base = repoId === null ? repoSlug : `${repoSlug}-${String(repoId)}`;
  const correlation = `${base}-${String(run)}-${String(attempt)}`;
  if (!CORRELATION_ID_PATTERN.test(correlation)) {
    fail("ID korelasi turunan tidak valid");
  }
  return correlation;
}
