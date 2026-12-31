import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, statfsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import { loadPreviewDependencyManifest } from "./preview-dependencies.ts";
import { loadPreviewHostLauncherConfig } from "./preview-runtime-adapter.ts";
import { isRecord, sha256File } from "./util.ts";

export interface PreviewPreflightFacts {
  commands: Record<string, boolean>;
  kvmReadable: boolean;
  ollamaHealthy: boolean;
  rerankHealthy: boolean;
  mineruHealthy: boolean;
  socketParentWritable: boolean;
  tlsCertReadable: boolean;
  tlsKeyReadable: boolean;
  guestImageDigestBacked: boolean;
  dependencyDiskReadable: boolean;
  dependencyManifestValid: boolean;
  freeBytes: number;
}

export interface PreviewPreflightResult {
  ok: boolean;
  blocked: boolean;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
}

export function evaluatePreviewPreflight(input: {
  requiredCommands: readonly string[];
  facts: PreviewPreflightFacts;
  minimumFreeBytes: number;
}): PreviewPreflightResult {
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
  for (const command of input.requiredCommands) {
    checks.push({
      name: `command:${command}`,
      ok: input.facts.commands[command] === true,
      detail: input.facts.commands[command] === true ? "tersedia" : "tidak ditemukan",
    });
  }
  checks.push({
    name: "device:kvm",
    ok: input.facts.kvmReadable,
    detail: input.facts.kvmReadable ? "dapat diakses" : "/dev/kvm tidak dapat diakses user",
  });
  checks.push({
    name: "ai:ollama",
    ok: input.facts.ollamaHealthy,
    detail: input.facts.ollamaHealthy ? "Ollama host dan model tersedia" : "Ollama host tidak siap",
  });
  checks.push({
    name: "ai:reranker",
    ok: input.facts.rerankHealthy,
    detail: input.facts.rerankHealthy ? "reranker host sehat" : "reranker host tidak sehat",
  });
  checks.push({
    name: "ai:mineru",
    ok: input.facts.mineruHealthy,
    detail: input.facts.mineruHealthy ? "MinerU host sehat" : "MinerU host tidak sehat",
  });
  checks.push({
    name: "path:socket",
    ok: input.facts.socketParentWritable,
    detail: input.facts.socketParentWritable
      ? "parent socket dapat ditulis"
      : "parent socket tidak dapat ditulis user",
  });
  checks.push({
    name: "tls:cert",
    ok: input.facts.tlsCertReadable,
    detail: input.facts.tlsCertReadable ? "sertifikat terbaca" : "sertifikat tidak terbaca",
  });
  checks.push({
    name: "tls:key",
    ok: input.facts.tlsKeyReadable,
    detail: input.facts.tlsKeyReadable ? "kunci terbaca" : "kunci tidak terbaca",
  });
  checks.push({
    name: "image:guest",
    ok: input.facts.guestImageDigestBacked,
    detail: input.facts.guestImageDigestBacked
      ? "digest terverifikasi"
      : "image digest tidak cocok",
  });
  checks.push({
    name: "dependency:disk",
    ok: input.facts.dependencyDiskReadable,
    detail: input.facts.dependencyDiskReadable
      ? "disk dependensi terbaca"
      : "disk dependensi tidak tersedia",
  });
  checks.push({
    name: "dependency:manifest",
    ok: input.facts.dependencyManifestValid,
    detail: input.facts.dependencyManifestValid
      ? "manifest dependensi valid"
      : "manifest dependensi tidak valid",
  });
  checks.push({
    name: "disk:free",
    ok: input.facts.freeBytes >= input.minimumFreeBytes,
    detail: `freeBytes=${String(input.facts.freeBytes)} minimum=${String(input.minimumFreeBytes)}`,
  });
  const ok = checks.every((check) => check.ok);
  return { ok, blocked: !ok, checks };
}

function commandExists(command: string): boolean {
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const directory of (process.env["PATH"] ?? "").split(path.delimiter)) {
    if (directory.length === 0) continue;
    for (const extension of extensions) {
      try {
        accessSync(path.join(directory, `${command}${extension}`), constants.X_OK);
        return true;
      } catch {
        void 0;
      }
    }
  }
  return false;
}

function readableWritable(file: string): boolean {
  try {
    accessSync(file, constants.R_OK | constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function readable(file: string): boolean {
  try {
    accessSync(file, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function writableParent(target: string): boolean {
  let current = path.dirname(target);
  while (!existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
  try {
    accessSync(current, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function httpHealthy(url: string): boolean {
  try {
    execFileSync("curl", ["-fsS", "--max-time", "5", url], {
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 7000,
    });
    return true;
  } catch {
    return false;
  }
}

function ollamaHealthy(baseUrl: string, allowedModels: readonly string[]): boolean {
  try {
    const output = execFileSync("curl", ["-fsS", "--max-time", "5", `${baseUrl}/api/tags`], {
      encoding: "utf8",
      timeout: 7000,
    });
    const parsed: unknown = JSON.parse(output);
    if (!isRecord(parsed) || !Array.isArray(parsed["models"])) return false;
    const names = new Set(
      parsed["models"]
        .filter(isRecord)
        .map((entry) => entry["name"])
        .filter((name): name is string => typeof name === "string"),
    );
    const normalized = new Set([...names].map((name) => name.replace(/:latest$/, "")));
    const required = allowedModels
      .filter((name) => !name.startsWith("BAAI/"))
      .map((name) => name.replace(/:latest$/, ""));
    return required.length > 0 && required.every((name) => normalized.has(name));
  } catch {
    return false;
  }
}

function gatherFacts(input: {
  contract: ReturnType<typeof loadPreviewContract>;
  launcher: ReturnType<typeof loadPreviewHostLauncherConfig>;
  requiredCommands: readonly string[];
}): PreviewPreflightFacts {
  let guestImageDigestBacked = false;
  if (existsSync(input.launcher.guestImage)) {
    try {
      guestImageDigestBacked =
        sha256File(input.launcher.guestImage) === input.launcher.guestImageSha256;
    } catch {
      guestImageDigestBacked = false;
    }
  }
  let freeBytes = 0;
  let existingPath = path.dirname(input.launcher.workRoot);
  while (existingPath.length > 1 && !existsSync(existingPath)) {
    existingPath = path.dirname(existingPath);
  }
  try {
    const stats = statfsSync(existingPath, { bigint: false });
    freeBytes = stats.bavail * stats.bsize;
  } catch {
    freeBytes = 0;
  }
  let dependencyManifestValid = false;
  try {
    loadPreviewDependencyManifest({
      manifestFile: input.launcher.dependencyManifestFile,
      expectedSha256: input.launcher.dependencyManifestSha256,
    });
    dependencyManifestValid = true;
  } catch {
    dependencyManifestValid = false;
  }
  return {
    commands: Object.fromEntries(
      input.requiredCommands.map((command) => [command, commandExists(command)]),
    ),
    kvmReadable: readableWritable("/dev/kvm"),
    ollamaHealthy: ollamaHealthy(input.launcher.aiOllamaBaseUrl, input.launcher.aiAllowedModels),
    rerankHealthy: httpHealthy(`${input.launcher.aiRerankBaseUrl}/health`),
    mineruHealthy: httpHealthy(`${input.launcher.aiMineruBaseUrl}/v1/health`),
    socketParentWritable: writableParent(input.contract.proxy.socketPath),
    tlsCertReadable: readable(input.contract.proxy.tlsCertFile),
    tlsKeyReadable: readable(input.contract.proxy.tlsKeyFile),
    guestImageDigestBacked,
    dependencyDiskReadable: readable(input.launcher.dependencyDisk),
    dependencyManifestValid,
    freeBytes,
  };
}

export function runPreviewPreflight(input: {
  contractFile: string;
  launcherFile: string;
}): PreviewPreflightResult {
  const contract = loadPreviewContract(input.contractFile);
  const launcher = loadPreviewHostLauncherConfig(input.launcherFile);
  const requiredCommands = ["git", "mke2fs", "qemu-system-x86_64", "qemu-img", "node"];
  const facts = gatherFacts({ contract, launcher, requiredCommands });
  return evaluatePreviewPreflight({
    requiredCommands,
    facts,
    minimumFreeBytes: 20 * 1024 * 1024 * 1024,
  });
}

function main(): void {
  const args = process.argv.slice(2);
  let contractFile = "/etc/gemastik-ephemeral/preview-contract.json";
  let launcherFile = "/etc/gemastik-ephemeral/preview-launcher.json";
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--contract") contractFile = args[++index] ?? contractFile;
    else if (args[index] === "--launcher") launcherFile = args[++index] ?? launcherFile;
    else throw new Error(`Argumen tidak dikenal: ${String(args[index])}`);
  }
  if (!path.isAbsolute(contractFile) || !path.isAbsolute(launcherFile)) {
    throw new Error("Path preflight wajib absolut");
  }
  const result = runPreviewPreflight({ contractFile, launcherFile });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    main();
  } catch (error: unknown) {
    process.stderr.write(
      `[preview-preflight] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
