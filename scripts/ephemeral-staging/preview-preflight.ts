import { accessSync, constants, existsSync, readlinkSync, statfsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import { loadPreviewDependencyManifest } from "./preview-dependencies.ts";
import { loadPreviewHostLauncherConfig } from "./preview-runtime-adapter.ts";
import { sha256File } from "./util.ts";

export interface PreviewPreflightFacts {
  commands: Record<string, boolean>;
  kvmReadable: boolean;
  vfioReadable: boolean;
  gpuDrivers: Record<string, string | null>;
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
  gpuDevices: readonly string[];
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
    name: "device:vfio",
    ok: input.facts.vfioReadable,
    detail: input.facts.vfioReadable ? "dapat diakses" : "/dev/vfio/vfio tidak dapat diakses user",
  });
  for (const device of input.gpuDevices) {
    const driver = input.facts.gpuDrivers[device] ?? null;
    checks.push({
      name: `gpu:${device}`,
      ok: driver === "vfio-pci",
      detail: `driver=${driver ?? "tidak ditemukan"}`,
    });
  }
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

function driverForDevice(device: string): string | null {
  try {
    const target = readlinkSync(`/sys/bus/pci/devices/${device}/driver`);
    return path.basename(target);
  } catch {
    return null;
  }
}

function gatherFacts(input: {
  contract: ReturnType<typeof loadPreviewContract>;
  launcher: ReturnType<typeof loadPreviewHostLauncherConfig>;
  requiredCommands: readonly string[];
}): PreviewPreflightFacts {
  const drivers: Record<string, string | null> = {};
  for (const device of input.launcher.gpuPassthroughDevices) {
    drivers[device] = driverForDevice(device);
  }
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
    vfioReadable: readableWritable("/dev/vfio/vfio"),
    gpuDrivers: drivers,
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
    gpuDevices: launcher.gpuPassthroughDevices,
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
