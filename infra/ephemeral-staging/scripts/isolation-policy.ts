import { isAbsolute, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validateCacheRootPolicy } from "../../../scripts/ephemeral-staging/util.ts";
import {
  fail,
  isRecord,
  jsonOutput,
  optionalArg,
  parseArgs,
  readJsonFile,
  requireArray,
  requireBoolean,
  requireString,
} from "./lib/contracts.ts";

const defaultPolicyFile = fileURLToPath(new URL("../config/host-policy.json", import.meta.url));
const forbiddenFixedNames = new Set([
  "gemastik_default",
  "gemastik_postgres_data",
  "gemastik_seaweedfs",
  "gemastik_ai_plane_home",
]);

interface BindMountInput {
  source: unknown;
  target: unknown;
  readOnly?: unknown;
}

interface BindMountResult {
  source: string;
  target: string;
  readOnly: boolean;
  scope: "run" | "cache";
}

interface ComposeMount extends BindMountResult {
  service: string;
}

interface ParsedShortVolume {
  source: string;
  target: string;
  readOnly: boolean;
}

function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function validateBindMount(input: BindMountInput, policyInput: unknown): BindMountResult {
  const policy = isRecord(policyInput) ? policyInput : fail("Kebijakan host tidak valid");
  const hostSource = requireString(input.source, "bind.source");
  const containerTarget = requireString(input.target, "bind.target");
  const runRoot = resolve(requireString(policy["runRoot"], "runRoot"));
  const cacheRoot = validateCacheRootPolicy(requireString(policy["cacheRoot"], "cacheRoot"), {
    forbiddenPaths: ["/srv/production", "/mnt/model-storage/production"],
  });
  const allowedCacheRoots = requireArray(
    policy["allowedReadOnlyCacheRoots"] ?? [cacheRoot],
    "allowedReadOnlyCacheRoots",
  ).map((entry) => {
    const resolved = resolve(requireString(entry, "allowedReadOnlyCacheRoot"));
    if (!isWithin(cacheRoot, resolved)) {
      fail(`allowedReadOnlyCacheRoots keluar dari cacheRoot: ${resolved}`);
    }
    return resolved;
  });
  const forbiddenRoots = requireArray(policy["forbiddenBindRoots"] ?? [], "forbiddenBindRoots").map(
    (entry) => resolve(requireString(entry, "forbiddenBindRoot")),
  );
  if (/\bdocker\.sock\b/i.test(hostSource) || /\bdocker\.sock\b/i.test(containerTarget)) {
    fail("Socket Docker host dilarang di-mount");
  }
  if (
    /(^|[\\/])\.ssh([\\/]|$)/i.test(hostSource) ||
    /(^|[\\/])\.ssh([\\/]|$)/i.test(containerTarget)
  ) {
    fail("Direktori SSH host dilarang di-mount");
  }
  if (!hostSource.startsWith("/")) fail("Sumber bind mount wajib berupa path absolut host");
  const resolvedSource = resolve(hostSource);
  if (isWithin(runRoot, resolvedSource)) {
    return {
      source: resolvedSource,
      target: containerTarget,
      readOnly: input.readOnly === true,
      scope: "run",
    };
  }
  const cacheAllowed = allowedCacheRoots.some((root) => isWithin(root, resolvedSource));
  if (cacheAllowed) {
    if (input.readOnly !== true) fail("Cache bersama wajib di-mount baca-saja");
    return {
      source: resolvedSource,
      target: containerTarget,
      readOnly: true,
      scope: "cache",
    };
  }
  for (const forbidden of forbiddenRoots) {
    if (isWithin(forbidden, resolvedSource)) fail(`Bind mount dari path terlarang: ${hostSource}`);
  }
  fail(`Bind mount di luar ruang run dan cache yang disetujui: ${hostSource}`);
}

export function validateResourceName(nameInput: unknown, runKeyInput: unknown): string {
  const name = requireString(nameInput, "resourceName");
  const runKey = requireString(runKeyInput, "runKey");
  if (!/^[a-z0-9][a-z0-9_.-]*$/.test(runKey)) fail("runKey tidak valid");
  if (forbiddenFixedNames.has(name)) fail(`Nama resource tetap produksi dilarang: ${name}`);
  if (!name.includes(runKey)) fail(`Nama resource tidak memuat ID run unik: ${name}`);
  if (!/^[a-z0-9][a-z0-9_.-]{0,127}$/.test(name)) fail(`Nama resource tidak valid: ${name}`);
  return name;
}

function parseShortVolume(entry: string): ParsedShortVolume | null {
  const parts = entry.split(":");
  if (parts.length < 2) return null;
  const source = parts[0];
  const target = parts[1];
  const mode = parts[2] ?? "";
  if (!source || !target || !source.startsWith("/")) return null;
  return { source, target, readOnly: mode.split(",").includes("ro") };
}

export function validateComposeIsolation({
  config,
  runKey,
  policy: policyInput,
}: {
  config: unknown;
  runKey: unknown;
  policy: unknown;
}): { runKey: string; serviceCount: number; mounts: ComposeMount[] } {
  const policy = isRecord(policyInput) ? policyInput : fail("Kebijakan host tidak valid");
  const key = requireString(runKey, "runKey");
  const compose = isRecord(config) ? config : fail("Konfigurasi Compose tidak valid");
  if (typeof compose["name"] === "string" && compose["name"].length > 0) {
    validateResourceName(compose["name"], key);
  }
  const services = isRecord(compose["services"]) ? compose["services"] : {};
  if (Object.keys(services).length === 0) fail("Konfigurasi Compose tidak memiliki service");
  const mounts: ComposeMount[] = [];
  for (const [serviceName, serviceRaw] of Object.entries(services)) {
    if (!isRecord(serviceRaw)) fail(`Service Compose tidak valid: ${serviceName}`);
    if (serviceRaw["privileged"] === true) fail(`Service ${serviceName} tidak boleh privileged`);
    if (serviceRaw["network_mode"] === "host")
      fail(`Service ${serviceName} tidak boleh host network`);
    if (serviceRaw["pid"] === "host" || serviceRaw["ipc"] === "host") {
      fail(`Service ${serviceName} tidak boleh host pid/ipc`);
    }
    if (serviceRaw["volumes_from"] !== undefined) {
      fail(`Service ${serviceName} tidak boleh volumes_from`);
    }
    if (typeof serviceRaw["container_name"] === "string") {
      validateResourceName(serviceRaw["container_name"], key);
    }
    const volumes = requireArray(serviceRaw["volumes"] ?? [], `services.${serviceName}.volumes`);
    for (const volume of volumes) {
      if (typeof volume === "string") {
        const parsed = parseShortVolume(volume);
        if (parsed) {
          mounts.push({
            service: serviceName,
            ...validateBindMount(parsed, policy),
          });
        }
        continue;
      }
      if (!isRecord(volume)) fail(`Volume Compose tidak valid pada ${serviceName}`);
      if (volume["type"] === "bind") {
        mounts.push({
          service: serviceName,
          ...validateBindMount(
            {
              source: volume["source"],
              target: volume["target"],
              readOnly: requireBoolean(volume["read_only"] ?? false, "volume.read_only"),
            },
            policy,
          ),
        });
      }
    }
  }
  const topVolumes = isRecord(compose["volumes"]) ? compose["volumes"] : {};
  for (const [volumeName, volumeConfig] of Object.entries(topVolumes)) {
    if (forbiddenFixedNames.has(volumeName)) {
      fail(`Nama volume tetap produksi dilarang: ${volumeName}`);
    }
    if (!isRecord(volumeConfig)) continue;
    if (typeof volumeConfig["name"] === "string") {
      validateResourceName(volumeConfig["name"], key);
    }
    const opts = isRecord(volumeConfig["driver_opts"]) ? volumeConfig["driver_opts"] : {};
    const device = opts["device"];
    if (typeof device === "string" && device.startsWith("/")) {
      validateBindMount(
        { source: device, target: "/volume", readOnly: opts["o"] === "ro" },
        policy,
      );
    }
  }
  return { runKey: key, serviceCount: Object.keys(services).length, mounts };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const policyFile = optionalArg(args, "policy") ?? defaultPolicyFile;
  const composeFile = optionalArg(args, "compose");
  const runKey = optionalArg(args, "run-key");
  if (!composeFile || !runKey) fail("Argumen --compose dan --run-key wajib diisi");
  const result = validateComposeIsolation({
    config: readJsonFile(composeFile, "konfigurasi Compose"),
    runKey,
    policy: readJsonFile(policyFile, "kebijakan host"),
  });
  jsonOutput(result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error: unknown) {
    console.error(`[isolation-policy] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
