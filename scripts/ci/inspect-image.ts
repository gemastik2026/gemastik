import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export interface InspectImageOptions {
  requireNonRoot?: boolean | undefined;
  expectedUser?: string | undefined;
  expectedRuntimeEnv?: string | undefined;
  skipFiles?: boolean | undefined;
  sha?: string | undefined;
  target?: string | undefined;
}

interface DockerOptions {
  encoding?: "utf8" | "buffer" | undefined;
  stdio?: "ignore" | ["ignore", "pipe", "pipe"] | undefined;
}

function docker(args: string[], options: DockerOptions = {}): string | Buffer {
  return execFileSync("docker", args, {
    encoding: options.encoding ?? "utf8",
    maxBuffer: 512 * 1024 * 1024,
    stdio: options.stdio ?? ["ignore", "pipe", "pipe"],
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function configString(value: unknown, fallback = ""): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return fallback;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function commandText(value: unknown): string {
  if (!value) return "";
  return isUnknownArray(value)
    ? value.map((item) => configString(item)).join(" ")
    : configString(value);
}

export interface InspectConfigResult {
  errors: string[];
  config: Record<string, unknown>;
  command: string;
  env: string[];
}

export function inspectImageConfig(
  inspect: unknown,
  options: InspectImageOptions = {},
): InspectConfigResult {
  const errors: string[] = [];
  const inspectRecord = isRecord(inspect) ? inspect : {};
  const configRaw = inspectRecord["Config"];
  const config: Record<string, unknown> = isRecord(configRaw) ? configRaw : {};
  const envRaw = config["Env"];
  const env = isUnknownArray(envRaw)
    ? envRaw.filter((item): item is string => typeof item === "string")
    : [];
  const command = `${commandText(config["Entrypoint"])} ${commandText(config["Cmd"])}`.trim();
  const forbiddenCommand =
    /\b(?:vitest|jest|pytest|playwright|npm(?:\s+run)?\s+test|yarn\s+test|pnpm\s+test|nodemon|nest\s+start\s+--watch|vite\s+--host|next\s+dev|uvicorn[^\n]*--reload|--reload)\b/i;
  if (forbiddenCommand.test(command)) {
    errors.push(`Entrypoint produksi menjalankan mode pengujian atau pengembangan: ${command}`);
  }
  for (const entry of env) {
    const index = entry.indexOf("=");
    const key = index >= 0 ? entry.slice(0, index) : entry;
    const value = index >= 0 ? entry.slice(index + 1) : "";
    if (key === "NODE_ENV" && value !== "production") {
      errors.push(`NODE_ENV produksi harus production, ditemukan ${value || "kosong"}`);
    }
    if (
      /(?:^|_)(?:TEST|TESTING|E2E|PLAYWRIGHT|VITEST|PYTEST|MOCK|FIXTURE)(?:_|$)/i.test(key) &&
      value !== "" &&
      value !== "false" &&
      value !== "0"
    ) {
      errors.push(`Variabel mode pengujian tidak boleh aktif di image: ${key}`);
    }
    if (/(?:vitest|pytest|playwright|jest|fixture|mock)/i.test(value) && key !== "PATH") {
      errors.push(`Nilai environment pengujian ditemukan di image: ${key}`);
    }
  }
  if (options.requireNonRoot) {
    const user = configString(config["User"]).trim();
    if (!user || /^(?:0|root)(?::|$)/i.test(user)) {
      errors.push(
        `Image produksi harus memakai pengguna non-root, ditemukan USER=${user || "kosong"}`,
      );
    }
  }
  if (options.expectedUser && configString(config["User"]).trim() !== options.expectedUser) {
    const userValue = config["User"];
    const userDisplay =
      userValue === undefined || userValue === null ? "kosong" : configString(userValue);
    errors.push(`USER image harus ${options.expectedUser}, ditemukan ${userDisplay}`);
  }
  return { errors, config, command, env };
}

export function inspectImageFilesystem(
  entries: unknown,
  configInput: unknown,
  options: InspectImageOptions = {},
): { errors: string[]; fileCount: number } {
  const errors: string[] = [];
  const entryList = isUnknownArray(entries) ? entries : [];
  const names: string[] = [];
  for (const entry of entryList) {
    if (isRecord(entry) && typeof entry["name"] === "string") names.push(entry["name"]);
  }
  const config: Record<string, unknown> = isRecord(configInput) ? configInput : {};
  const forbiddenDirs = [
    /(?:^|\/)node_modules\/(?:vitest|@vitest|jest|playwright|@playwright|eslint|@eslint|prettier|knip|typescript|tsx|@typescript-eslint|@darraghor|@ysknsid25|@next\/eslint-plugin-next)(?:\/|$)/,
    /(?:^|\/)site-packages\/(?:pytest|_pytest|playwright|jest|vitest)(?:\/|$)/,
    /(?:^|\/)dist-packages\/(?:pytest|_pytest|playwright)(?:\/|$)/,
  ];
  for (const name of names) {
    if (!name.endsWith("/") && forbiddenDirs.some((pattern) => pattern.test(name))) {
      errors.push(`Dependensi pengembangan/pengujian ditemukan di image: ${name}`);
      if (errors.length > 20) break;
    }
  }
  const workRoots = [
    "usr/src/app/",
    "app/",
    "opt/gemastik/",
    "var/lib/lightrag/",
    "var/lib/mineru/",
  ];
  for (const name of names) {
    if (!workRoots.some((root) => name.startsWith(root))) continue;
    if (/(?:^|\/)(?:node_modules|site-packages|dist-packages)\//.test(name)) continue;
    const base = path.posix.basename(name);
    if (/(?:^|\/)(?:tests?|fixtures?|mocks?)\//i.test(name) || /\.(?:test|spec)\./i.test(name)) {
      errors.push(`Artefak pengujian ditemukan di runtime image: ${name}`);
      if (errors.length > 40) break;
    }
    if (/^\.env(?:\..+)?$/.test(base) && !base.endsWith(".example") && !base.endsWith(".sample")) {
      errors.push(`Berkas environment ditemukan di runtime image: ${name}`);
    }
    if (
      /^(?:pytest\.ini|vitest\.config|jest\.config|playwright\.config|eslint\.config|knip\.json|tsconfig[^/]*\.json)$/i.test(
        base,
      )
    ) {
      errors.push(`Konfigurasi pengujian ditemukan di runtime image: ${name}`);
    }
  }
  const workingDir = configString(config["WorkingDir"], "/").replace(/^\/+|\/+$/g, "");
  const commandRaw = config["Cmd"];
  const command: unknown[] = Array.isArray(commandRaw)
    ? commandRaw
    : commandRaw
      ? [commandRaw]
      : [];
  const entrypointRaw = config["Entrypoint"];
  const entrypoint: unknown[] = Array.isArray(entrypointRaw) ? entrypointRaw : [];
  const combined = [...entrypoint, ...command];
  const executable = combined.find((item): item is string => typeof item === "string");
  if (executable && /^(?:node|python3?)$/.test(path.posix.basename(executable))) {
    const args = combined.filter((item): item is string => typeof item === "string");
    const script = args.find(
      (item, index) =>
        index > 0 &&
        !item.startsWith("-") &&
        /\.(?:js|mjs|cjs|py)$/.test(item) &&
        !args.includes("-c"),
    );
    if (script) {
      const normalizedScript = script.startsWith("/")
        ? script.replace(/^\/+/, "")
        : path.posix.join(workingDir, script);
      if (
        !names.includes(normalizedScript) &&
        !names.some((name) => name.startsWith(`${normalizedScript}/`))
      ) {
        errors.push(`Entrypoint produksi tidak ditemukan di image: ${normalizedScript}`);
      }
    }
  }
  const envRaw = config["Env"];
  if (options.expectedRuntimeEnv && Array.isArray(envRaw)) {
    const hasNodeEnv = envRaw.includes("NODE_ENV=production");
    if (options.expectedRuntimeEnv === "node" && !hasNodeEnv) {
      errors.push("Image Node produksi wajib memiliki NODE_ENV=production");
    }
  }
  return { errors, fileCount: names.length };
}

export function inspectImage(
  image: string,
  options: InspectImageOptions = {},
): { ok: boolean; errors: string[]; fileCount: number } {
  const errors: string[] = [];
  let configResult: InspectConfigResult;
  try {
    const rawResult = docker(["image", "inspect", image]);
    const raw = typeof rawResult === "string" ? rawResult : rawResult.toString("utf8");
    const parsed: unknown = JSON.parse(raw) as unknown;
    const inspect: unknown = isUnknownArray(parsed) ? parsed[0] : undefined;
    configResult = inspectImageConfig(inspect, options);
    errors.push(...configResult.errors);
  } catch (error) {
    errors.push(
      `docker image inspect gagal: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { ok: false, errors, fileCount: 0 };
  }
  if (options.skipFiles) return { ok: errors.length === 0, errors, fileCount: 0 };
  const temp = mkdtempSync(path.join(tmpdir(), "inspect-image-"));
  const container = `ci-inspect-${String(process.pid)}-${Math.random().toString(16).slice(2)}`;
  try {
    docker(["create", "--name", container, image]);
    const archive = path.join(temp, "image.tar");
    docker(["export", "--output", archive, container], {
      encoding: "buffer",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const listing = execFileSync("tar", ["-tf", archive], {
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
    });
    const entries = listing
      .split(/\r?\n/)
      .filter(Boolean)
      .map((name) => ({ name: name.replace(/^\.\//, "") }));
    const fsResult = inspectImageFilesystem(entries, configResult.config, options);
    errors.push(...fsResult.errors);
    return { ok: errors.length === 0, errors, fileCount: fsResult.fileCount };
  } catch (error) {
    errors.push(
      `inspeksi filesystem image gagal: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { ok: false, errors, fileCount: 0 };
  } finally {
    try {
      docker(["rm", "-f", "-v", container], { stdio: "ignore" });
    } catch {
      void 0;
    }
    rmSync(temp, { recursive: true, force: true });
  }
}

function main(): void {
  const args = process.argv.slice(2);
  const image = args[0];
  if (!image) {
    console.error(
      "Pemakaian: node scripts/ci/inspect-image.ts <image> [--require-nonroot] [--expected-user user] [--expected-runtime-env node|python] [--skip-files] [--sha sha] [--target target]",
    );
    process.exit(1);
  }
  const options: InspectImageOptions = { requireNonRoot: false, skipFiles: false };
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--require-nonroot") options.requireNonRoot = true;
    else if (arg === "--expected-user") options.expectedUser = args[++index];
    else if (arg === "--expected-runtime-env") options.expectedRuntimeEnv = args[++index];
    else if (arg === "--skip-files") options.skipFiles = true;
    else if (arg === "--sha") options.sha = args[++index];
    else if (arg === "--target") options.target = args[++index];
    else throw new Error(`Argumen tidak dikenal: ${String(arg)}`);
  }
  const result = inspectImage(image, options);
  if (result.ok) {
    console.log(`Image ${image} lolos inspeksi (${String(result.fileCount)} entri filesystem).`);
  } else {
    for (const error of result.errors) {
      console.error(`[${options.sha ?? "unknown"}][${options.target ?? image}] ${error}`);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
