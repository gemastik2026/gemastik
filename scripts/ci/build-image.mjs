import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { resolveBaseImageReference, validateBaseImageReference } from "./trivy-policy.mjs";

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--matrix-json") options.matrixJson = argv[++index];
    else if (arg === "--tag") options.tag = argv[++index];
    else if (arg === "--sha") options.sha = argv[++index];
    else if (arg === "--cache-to") options.cacheTo = argv[++index];
    else throw new Error(`Argumen tidak dikenal: ${arg}`);
  }
  if (!options.matrixJson || !options.tag) {
    throw new Error("--matrix-json dan --tag wajib diisi");
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const matrix = JSON.parse(options.matrixJson);
  const target = matrix.target === "final" ? "" : matrix.target;
  const baseImage = resolveBaseImageReference(readFileSync(matrix.dockerfile, "utf8"), target);
  const baseErrors = validateBaseImageReference(baseImage);
  if (baseErrors.length > 0) throw new Error(`Base image tidak valid: ${baseErrors.join("; ")}`);
  console.log(`Base image terverifikasi (tag versi spesifik + digest): ${baseImage}`);
  const args = JSON.parse(matrix.args || "{}");
  const platform = matrix.platform || "linux/amd64";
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
  dockerArgs.push("--tag", options.tag, matrix.context || ".");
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
    `[ci] build ${matrix.dockerfile}#${target || "final"}: ${ok ? "passed" : "failed"}, ${durationMs} ms`,
  );
  if (process.env.GITHUB_STEP_SUMMARY) {
    const line = `| ${matrix.dockerfile}#${target || "final"} | ${matrix.services} | ${ok ? "berhasil" : "gagal"} | ${durationMs} ms |\n`;
    if (!process.env.CI_BUILD_HEADER_WRITTEN) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        "| Target | Layanan | Hasil | Waktu |\n| --- | --- | --- | ---: |\n",
      );
    }
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, line);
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
