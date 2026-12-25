import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { resolveBaseImageReference, validateBaseImageReference } from "./trivy-policy.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface BuildOptions {
  matrixJson: string;
  tag: string;
  sha?: string | undefined;
  cacheTo?: string | undefined;
}

interface Matrix {
  target: string;
  dockerfile: string;
  args: Record<string, unknown>;
  platform: string;
  slug: string;
  context: string;
  services: string;
}

function parseArgs(argv: string[]): BuildOptions {
  const options: {
    matrixJson?: string | undefined;
    tag?: string | undefined;
    sha?: string | undefined;
    cacheTo?: string | undefined;
  } = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--matrix-json") options.matrixJson = argv[++index];
    else if (arg === "--tag") options.tag = argv[++index];
    else if (arg === "--sha") options.sha = argv[++index];
    else if (arg === "--cache-to") options.cacheTo = argv[++index];
    else throw new Error(`Argumen tidak dikenal: ${String(arg)}`);
  }
  if (!options.matrixJson || !options.tag) {
    throw new Error("--matrix-json dan --tag wajib diisi");
  }
  return { ...options, matrixJson: options.matrixJson, tag: options.tag };
}

function parseMatrix(json: string): Matrix {
  const raw: unknown = JSON.parse(json);
  if (!isRecord(raw)) throw new Error("Matrix build tidak valid");
  const target = typeof raw["target"] === "string" ? raw["target"] : "";
  const dockerfile = raw["dockerfile"];
  if (typeof dockerfile !== "string" || !dockerfile) {
    throw new Error("Matrix build tidak memiliki dockerfile");
  }
  const rawArgs = raw["args"];
  let args: Record<string, unknown> = {};
  if (typeof rawArgs === "string" && rawArgs) {
    const parsed: unknown = JSON.parse(rawArgs);
    if (!isRecord(parsed)) throw new Error("Argumen build matrix tidak valid");
    args = parsed;
  }
  const platform =
    typeof raw["platform"] === "string" && raw["platform"] ? raw["platform"] : "linux/amd64";
  const slug = typeof raw["slug"] === "string" ? raw["slug"] : "";
  const context = typeof raw["context"] === "string" && raw["context"] ? raw["context"] : ".";
  const services = typeof raw["services"] === "string" ? raw["services"] : "";
  return {
    target: target === "final" ? "" : target,
    dockerfile,
    args,
    platform,
    slug,
    context,
    services,
  };
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const matrix = parseMatrix(options.matrixJson);
  const target = matrix.target;
  const baseImage = resolveBaseImageReference(readFileSync(matrix.dockerfile, "utf8"), target);
  const baseErrors = validateBaseImageReference(baseImage);
  if (baseErrors.length > 0) throw new Error(`Base image tidak valid: ${baseErrors.join("; ")}`);
  console.log(`Base image terverifikasi (tag versi spesifik + digest): ${baseImage}`);
  const args = matrix.args;
  const platform = matrix.platform;
  const scope = `gemastik-${matrix.slug}-${platform.replace(/\//g, "-")}`;
  const dockerArgs = [
    "buildx",
    "build",
    "--pull",
    "--load",
    "--platform",
    platform,
    "--file",
    matrix.dockerfile,
  ];
  if (target) dockerArgs.push("--target", target);
  for (const [key, value] of Object.entries(args)) {
    if (typeof value !== "string" || value.startsWith("${") || value === "") continue;
    dockerArgs.push("--build-arg", `${key}=${value}`);
  }
  dockerArgs.push("--cache-from", `type=gha,scope=${scope}`);
  if (options.cacheTo !== "false") {
    dockerArgs.push("--cache-to", `type=gha,scope=${scope},mode=max`);
  }
  dockerArgs.push("--tag", options.tag, matrix.context);
  const started = Date.now();
  console.log(
    `Build SHA=${options.sha ?? "local"} target=${matrix.dockerfile}#${target || "final"} layanan=${matrix.services} platform=${platform}`,
  );
  const result = spawnSync("docker", dockerArgs, {
    cwd: process.cwd(),
    encoding: "utf8",
    stdio: "inherit",
  });
  const durationMs = Date.now() - started;
  const ok = result.status === 0;
  console.log(
    `[ci] build ${matrix.dockerfile}#${target || "final"}: ${ok ? "passed" : "failed"}, ${String(durationMs)} ms`,
  );
  const summaryFile = process.env["GITHUB_STEP_SUMMARY"];
  if (summaryFile) {
    const line = `| ${matrix.dockerfile}#${target || "final"} | ${matrix.services} | ${ok ? "berhasil" : "gagal"} | ${String(durationMs)} ms |\n`;
    if (!process.env["CI_BUILD_HEADER_WRITTEN"]) {
      appendFileSync(
        summaryFile,
        "| Target | Layanan | Hasil | Waktu |\n| --- | --- | --- | ---: |\n",
      );
    }
    appendFileSync(summaryFile, line);
  }
  if (!ok) {
    const targetLabel = `${matrix.dockerfile}#${target || "final"}`;
    console.error(
      `::error title=Build image gagal::SHA=${options.sha ?? "unknown"} target=${targetLabel} layanan=${matrix.services} platform=${platform} kode=${String(result.status ?? "unknown")}`,
    );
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
