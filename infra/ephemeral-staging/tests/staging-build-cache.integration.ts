import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_BUILD_CACHE_BUILDER_VERSION,
  resolveBuildCacheInputs,
} from "../../../scripts/ci/build-cache-inputs.ts";
import { isRecord } from "../scripts/lib/contracts.ts";
import { assertRootlessDockerInfo, withStagingCacheBuilder } from "../scripts/staging-suite.ts";
import { cleanupDir, SHA_A, tempDir } from "./helpers.ts";

const strict = fileURLToPath(new URL("../../../scripts/ci/strict.ts", import.meta.url));
const buildImage = fileURLToPath(new URL("../../../scripts/ci/build-image.ts", import.meta.url));
const dockerfile = `FROM busybox:1.36.1@sha256:73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662 AS base
FROM base AS left-parent
RUN echo left > /parent
FROM base AS right-parent
RUN echo right > /parent
FROM left-parent AS left
RUN echo shared > /payload && touch -t 200001010000 /payload
FROM right-parent AS right
RUN echo shared > /payload && touch -t 200001010000 /payload
FROM left AS left-output
COPY revision /revision
RUN cat /payload /revision > /output
FROM base AS production
COPY --from=left-output /output /left
COPY --from=right /payload /right
`;

void test("staging mengekspor dan mengimpor ulang cache OCI mode max pada builder rootless baru", () => {
  const docker = (args: string[]): string => execFileSync("docker", args, { encoding: "utf8" });
  assertRootlessDockerInfo(
    docker(["info", "--format", "{{range .SecurityOptions}}{{println .}}{{end}}"]),
  );
  const root = tempDir("gemastik-cache-integration-");
  const runId = String(Date.now());
  const tag = `gemastik-ci-cache-integration:${runId}`;
  const platform = "linux/amd64";
  const matrix = { dockerfile: "Dockerfile", target: "production", platform, slug: "cache-test" };
  const runBuild = (attempt: string, source?: string): { log: string; exportDir: string } => {
    const cacheDir = join(root, `cache-${attempt}`);
    const metadataPath = join(root, `build-${attempt}.json`);
    let log = "";
    const runKey = `${runId}-${attempt}`;
    withStagingCacheBuilder(root, runKey, process.env, (builder) => {
      const result = spawnSync(
        process.execPath,
        [
          strict,
          process.execPath,
          buildImage,
          "--matrix-json",
          JSON.stringify(matrix),
          "--sha",
          SHA_A,
          "--tag",
          tag,
          "--builder",
          builder,
          "--builder-version",
          DEFAULT_BUILD_CACHE_BUILDER_VERSION,
          "--cache-backend",
          "buildkit",
          "--cache-dir",
          cacheDir,
          "--metadata-output",
          metadataPath,
          ...(source ? ["--cache-from-dir", source] : []),
        ],
        { cwd: root, env: { ...process.env, BUILDKIT_PROGRESS: "plain" }, encoding: "utf8" },
      );
      log = `${result.stdout}\n${result.stderr}`;
      assert.ifError(result.error);
      assert.equal(result.status, 0, log);
      assert.doesNotMatch(log, /locked for|CI menolak/);
    });
    const container = `buildx_buildkit_gemastik-builder-${runKey}0`;
    assert.equal(spawnSync("docker", ["container", "inspect", container]).status, 1);
    assert.equal(spawnSync("docker", ["volume", "inspect", `${container}_state`]).status, 1);
    const metadata: unknown = JSON.parse(readFileSync(metadataPath, "utf8"));
    assert.ok(isRecord(metadata));
    assert.equal(metadata["status"], "success");
    const provenance = metadata["provenance"];
    assert.ok(isRecord(provenance));
    assert.equal(
      provenance["imageDigest"],
      docker(["image", "inspect", "--format", "{{.Id}}", tag]).trim(),
    );
    const cacheInput = provenance["cacheInput"];
    assert.ok(isRecord(cacheInput));
    assert.equal(cacheInput["key"], resolveBuildCacheInputs({ root, ...matrix }).key);
    const cacheExport = metadata["cacheExport"];
    assert.ok(isRecord(cacheExport) && typeof cacheExport["directory"] === "string");
    assert.ok(readFileSync(join(cacheExport["directory"], "index.json"), "utf8"));
    return { log, exportDir: cacheExport["directory"] };
  };
  try {
    mkdirSync(join(root, "tmp"));
    writeFileSync(join(root, "Dockerfile"), dockerfile);
    writeFileSync(join(root, "revision"), "pertama\n");
    const cold = runBuild("1");
    writeFileSync(join(root, "revision"), "kedua\n");
    const warm = runBuild("2", cold.exportDir);
    const dependencyStep = warm.log.match(/^(#\d+) \[left 1\/1\] RUN /m)?.[1];
    assert.ok(dependencyStep, warm.log);
    assert.ok(warm.log.split(/\r?\n/).includes(`${dependencyStep} CACHED`), warm.log);
  } finally {
    spawnSync("docker", ["image", "rm", tag]);
    cleanupDir(root);
  }
});
