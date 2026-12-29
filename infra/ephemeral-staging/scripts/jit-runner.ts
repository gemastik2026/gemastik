import { closeSync, constants, fsyncSync, openSync, unlinkSync, writeSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  appendGithubOutputs,
  fail,
  isRecord,
  jsonOutput,
  optionalArg,
  parseArgs,
  parseJson,
  requireArg,
  requireNonNegativeInteger,
  requirePositiveInteger,
  requireRepository,
  requireString,
} from "./lib/contracts.ts";

const MAX_JIT_CONFIG_BYTES = 1024 * 1024;

interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<FetchResponse>;

interface GenerateJitRunnerOptions {
  fetchImpl?: FetchLike | null | undefined;
  token: unknown;
  apiUrl?: unknown;
  repository: unknown;
  expectedRepository?: unknown;
  name: unknown;
  labels: unknown;
  workFolder?: unknown;
  runnerGroupId?: unknown;
}

interface GeneratedJitRunner {
  repository: string;
  runnerId: number;
  runnerName: string;
  labels: string[];
  workFolder: string;
  encodedJitConfig: string;
}

interface ListRepositoryRunnersOptions {
  fetchImpl?: FetchLike | null | undefined;
  token: unknown;
  apiUrl?: unknown;
  repository: unknown;
}

function apiHeaders(token: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isErrorCode(error: unknown, code: string): boolean {
  return isRecord(error) && error["code"] === code;
}

function validateLabels(labelsInput: unknown): string[] {
  if (!isUnknownArray(labelsInput) || labelsInput.length === 0) {
    fail("labels runner wajib diisi");
  }
  const labels = labelsInput.map((entry) => requireString(entry, "label"));
  if (new Set(labels).size !== labels.length) fail("Label runner duplikat");
  for (const label of labels) {
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(label)) fail(`Label runner tidak valid: ${label}`);
  }
  return labels;
}

function validateJitConfig(value: unknown): string {
  const encoded = requireString(value, "encoded_jit_config");
  if (Buffer.byteLength(encoded, "utf8") > MAX_JIT_CONFIG_BYTES) {
    fail("Konfigurasi JIT melebihi batas ukuran");
  }
  if (!/^[\x21-\x7e]+$/.test(encoded)) fail("Konfigurasi JIT tidak valid");
  return encoded;
}

function writeExclusiveSecretFile(file: string, content: string): void {
  let fd: number;
  try {
    fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  } catch (error) {
    if (isErrorCode(error, "EEXIST")) fail(`Berkas konfigurasi JIT sudah ada: ${file}`);
    fail(`Berkas konfigurasi JIT tidak dapat dibuat: ${file}`);
  }
  let written = false;
  try {
    const bytes = new TextEncoder().encode(content);
    let offset = 0;
    while (offset < bytes.length) {
      const count = writeSync(fd, bytes, offset, bytes.length - offset);
      if (count <= 0) fail(`Berkas konfigurasi JIT tidak dapat ditulis: ${file}`);
      offset += count;
    }
    fsyncSync(fd);
    written = true;
  } catch {
    fail(`Berkas konfigurasi JIT tidak dapat ditulis: ${file}`);
  } finally {
    try {
      closeSync(fd);
    } catch {
      void 0;
    }
    if (!written) {
      try {
        unlinkSync(file);
      } catch {
        void 0;
      }
    }
  }
}

export async function generateJitRunner({
  fetchImpl,
  token,
  apiUrl = "https://api.github.com",
  repository,
  expectedRepository,
  name,
  labels,
  workFolder = "_work",
  runnerGroupId = 1,
}: GenerateJitRunnerOptions): Promise<GeneratedJitRunner> {
  const fetcher = fetchImpl ?? globalThis.fetch;
  if (typeof fetcher !== "function") fail("fetch tidak tersedia");
  const authToken = requireString(token, "token");
  const repo = requireRepository(repository, "repository");
  if (expectedRepository !== undefined) {
    if (repo !== requireRepository(expectedRepository, "expectedRepository")) {
      fail("Repo pendaftaran runner JIT tidak cocok");
    }
  }
  const runnerName = requireString(name, "name");
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(runnerName)) fail("Nama runner tidak valid");
  const runnerLabels = validateLabels(labels);
  const folder = requireString(workFolder, "work_folder");
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(folder)) fail("work_folder runner tidak valid");
  const groupId = requirePositiveInteger(runnerGroupId, "runner_group_id");
  const apiBase = requireString(apiUrl, "api_url").replace(/\/+$/, "");
  const response = await fetcher(`${apiBase}/repos/${repo}/actions/runners/generate-jitconfig`, {
    method: "POST",
    headers: {
      ...apiHeaders(authToken),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name: runnerName,
      runner_group_id: groupId,
      labels: runnerLabels,
      work_folder: folder,
    }),
  });
  const text = await response.text();
  if (!response.ok) {
    fail(`Pembuatan runner JIT gagal dengan status HTTP ${String(response.status)}`);
  }
  const parsed = parseJson(text, "respons runner JIT");
  if (!isRecord(parsed)) fail("Respons runner JIT tidak valid");
  const { encoded_jit_config: rawEncoded, runner: runnerRaw } = parsed;
  const encoded = validateJitConfig(rawEncoded);
  if (!isRecord(runnerRaw)) fail("Identitas runner JIT tidak tersedia");
  const { id: rawRunnerId, name: returnedRunnerName, labels: rawLabels } = runnerRaw;
  const runnerId = requirePositiveInteger(rawRunnerId, "runner.id");
  if (returnedRunnerName !== runnerName) fail("Nama runner JIT tidak cocok");
  const returnedLabels = isUnknownArray(rawLabels) ? rawLabels : [];
  const returnedNames = returnedLabels
    .map((entry) => {
      if (!isRecord(entry)) return undefined;
      const { name } = entry;
      return name;
    })
    .filter((entry): entry is string => typeof entry === "string");
  for (const label of runnerLabels) {
    if (!returnedNames.includes(label)) fail(`Label runner JIT tidak terdaftar: ${label}`);
  }
  return {
    repository: repo,
    runnerId,
    runnerName,
    labels: runnerLabels,
    workFolder: folder,
    encodedJitConfig: encoded,
  };
}

export async function listRepositoryRunners({
  fetchImpl,
  token,
  apiUrl = "https://api.github.com",
  repository,
}: ListRepositoryRunnersOptions): Promise<unknown[]> {
  const fetcher = fetchImpl ?? globalThis.fetch;
  if (typeof fetcher !== "function") fail("fetch tidak tersedia");
  const authToken = requireString(token, "token");
  const repo = requireRepository(repository, "repository");
  const apiBase = requireString(apiUrl, "api_url").replace(/\/+$/, "");
  const all: unknown[] = [];
  let total: number | null = null;
  for (let page = 1; page <= 100; page += 1) {
    const response = await fetcher(
      `${apiBase}/repos/${repo}/actions/runners?per_page=100&page=${String(page)}`,
      { headers: apiHeaders(authToken) },
    );
    const text = await response.text();
    if (!response.ok) {
      fail(`Pembacaan runner repositori gagal dengan status HTTP ${String(response.status)}`);
    }
    const parsed = parseJson(text, "respons daftar runner");
    if (!isRecord(parsed) || !isUnknownArray(parsed["runners"])) {
      fail("Respons daftar runner tidak valid");
    }
    const runners = parsed["runners"];
    const count = requireNonNegativeInteger(parsed["total_count"] ?? 0, "total_count");
    if (total === null) total = count;
    if (total !== count) fail("total_count runner berubah saat paginasi");
    all.push(...runners);
    if (all.length >= total) return all;
    if (runners.length === 0) fail("Paginasi runner berhenti sebelum lengkap");
  }
  fail("Paginasi runner melebihi batas");
}

export async function verifyRunnerRemoved({
  runnerId,
  ...options
}: ListRepositoryRunnersOptions & { runnerId: unknown }): Promise<{
  runnerId: number;
  removed: true;
}> {
  const id = requirePositiveInteger(runnerId, "runnerId");
  const runners = await listRepositoryRunners(options);
  const stillPresent = runners.some((runner) => isRecord(runner) && runner["id"] === id);
  if (stillPresent) fail(`Registrasi runner JIT masih ada: ${String(id)}`);
  return { runnerId: id, removed: true };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const command = optionalArg(args, "command") ?? "generate";
  const token = requireString(process.env["GH_TOKEN"], "GH_TOKEN");
  const apiUrl = optionalArg(args, "api-url") ?? "https://api.github.com";
  const repository = requireArg(args, "repository");
  if (command === "generate") {
    const result = await generateJitRunner({
      token,
      apiUrl,
      repository,
      expectedRepository: optionalArg(args, "expected-repository"),
      name: requireArg(args, "name"),
      labels: requireArg(args, "labels")
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean),
      workFolder: optionalArg(args, "work-folder") ?? "_work",
      runnerGroupId: optionalArg(args, "runner-group-id") ?? "1",
    });
    const outputFile = requireArg(args, "output");
    writeExclusiveSecretFile(outputFile, result.encodedJitConfig);
    appendGithubOutputs(optionalArg(args, "github-output"), {
      runner_id: result.runnerId,
      runner_name: result.runnerName,
      runner_labels: result.labels.join(","),
    });
    jsonOutput({
      repository: result.repository,
      runnerId: result.runnerId,
      runnerName: result.runnerName,
      labels: result.labels,
      workFolder: result.workFolder,
    });
    return;
  }
  if (command === "verify-removed") {
    const result = await verifyRunnerRemoved({
      token,
      apiUrl,
      repository,
      runnerId: requireArg(args, "runner-id"),
    });
    jsonOutput(result);
    return;
  }
  fail(`Perintah runner JIT tidak dikenal: ${command}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(`[jit-runner] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
