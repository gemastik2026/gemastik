import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

function docker(args, options = {}) {
  return execFileSync("docker", args, {
    encoding: options.encoding ?? "utf8",
    maxBuffer: 512 * 1024 * 1024,
    stdio: options.stdio ?? ["ignore", "pipe", "pipe"],
  });
}

function parseTar(buffer) {
  const entries = [];
  let offset = 0;
  let nextLongName = null;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const rawName = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const sizeText = header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
    const size = Number.parseInt(sizeText || "0", 8) || 0;
    const typeFlag = String.fromCharCode(header[156] ?? 0);
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const dataStart = offset + 512;
    const data = buffer.subarray(dataStart, dataStart + size);
    if (typeFlag === "L") {
      nextLongName = data.toString("utf8").replace(/\0.*$/, "");
    } else if (typeFlag !== "x" && typeFlag !== "g") {
      const name = nextLongName ?? (prefix ? `${prefix}/${rawName}` : rawName);
      entries.push({ name: name.replace(/^\.\//, ""), type: typeFlag, size });
      nextLongName = null;
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

function commandText(value) {
  if (!value) return "";
  return Array.isArray(value) ? value.join(" ") : String(value);
}

export function inspectImageConfig(inspect, options = {}) {
  const errors = [];
  const config = inspect?.Config ?? {};
  const env = config.Env ?? [];
  const command = `${commandText(config.Entrypoint)} ${commandText(config.Cmd)}`.trim();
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
    const user = String(config.User ?? "").trim();
    if (!user || /^(?:0|root)(?::|$)/i.test(user)) {
      errors.push(
        `Image produksi harus memakai pengguna non-root, ditemukan USER=${user || "kosong"}`,
      );
    }
  }
  if (options.expectedUser && String(config.User ?? "").trim() !== options.expectedUser) {
    errors.push(`USER image harus ${options.expectedUser}, ditemukan ${config.User ?? "kosong"}`);
  }
  return { errors, config, command, env };
}

export function inspectImageFilesystem(entries, config, options = {}) {
  const errors = [];
  const names = entries.map((entry) => entry.name);
  const forbiddenDirs = [
    /(?:^|\/)node_modules\/(?:vitest|@vitest|jest|playwright|@playwright|eslint|@eslint|prettier|knip|typescript|tsx|@typescript-eslint|@darraghor)(?:\/|$)/,
    /(?:^|\/)site-packages\/(?:pytest|_pytest|playwright|jest|vitest)(?:\/|$)/,
    /(?:^|\/)dist-packages\/(?:pytest|_pytest|playwright)(?:\/|$)/,
  ];
  for (const name of names) {
    if (forbiddenDirs.some((pattern) => pattern.test(name))) {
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
  const workingDir = String(config.WorkingDir ?? "/").replace(/^\/+|\/+$/g, "");
  const command = Array.isArray(config.Cmd) ? config.Cmd : [config.Cmd].filter(Boolean);
  const entrypoint = Array.isArray(config.Entrypoint) ? config.Entrypoint : [];
  const executable = [...entrypoint, ...command].find((item) => typeof item === "string");
  if (executable && /^(?:node|python3?)$/.test(path.posix.basename(executable))) {
    const args = [...entrypoint, ...command].filter((item) => typeof item === "string");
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
  if (options.expectedRuntimeEnv && config.Env) {
    const hasNodeEnv = config.Env.includes("NODE_ENV=production");
    if (options.expectedRuntimeEnv === "node" && !hasNodeEnv) {
      errors.push("Image Node produksi wajib memiliki NODE_ENV=production");
    }
  }
  return { errors, fileCount: names.length };
}

export function inspectImage(image, options = {}) {
  const errors = [];
  let configResult = { errors: [], config: {} };
  try {
    const raw = docker(["image", "inspect", image]);
    const inspect = JSON.parse(raw)[0];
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
  const container = `ci-inspect-${process.pid}-${Math.random().toString(16).slice(2)}`;
  try {
    docker(["create", "--name", container, image]);
    const archive = path.join(temp, "image.tar");
    docker(["export", "--output", archive, container], {
      encoding: "buffer",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const buffer = readFileSync(archive);
    const entries = parseTar(buffer);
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
      docker(["rm", "-f", container], { stdio: "ignore" });
    } catch {
      void 0;
    }
    rmSync(temp, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const image = args[0];
  if (!image) {
    console.error(
      "Pemakaian: node scripts/ci/inspect-image.mjs <image> [--require-nonroot] [--expected-user user] [--expected-runtime-env node|python] [--skip-files] [--sha sha] [--target target]",
    );
    process.exit(1);
  }
  const options = { requireNonRoot: false, skipFiles: false };
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--require-nonroot") options.requireNonRoot = true;
    else if (arg === "--expected-user") options.expectedUser = args[++index];
    else if (arg === "--expected-runtime-env") options.expectedRuntimeEnv = args[++index];
    else if (arg === "--skip-files") options.skipFiles = true;
    else if (arg === "--sha") options.sha = args[++index];
    else if (arg === "--target") options.target = args[++index];
    else throw new Error(`Argumen tidak dikenal: ${arg}`);
  }
  const result = inspectImage(image, options);
  if (result.ok) {
    console.log(`Image ${image} lolos inspeksi (${result.fileCount} entri filesystem).`);
  } else {
    for (const error of result.errors) {
      console.error(`[${options.sha ?? "unknown"}][${options.target ?? image}] ${error}`);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
