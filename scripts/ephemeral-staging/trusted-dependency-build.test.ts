import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_BUILD_CACHE_BUILDER_VERSION,
  resolveBuildCacheInputs,
} from "../ci/build-cache-inputs.ts";
import { buildPreviewDependenciesInTrustedController } from "./trusted-dependency-build.ts";
import type {
  DependencyBuildCommandOptions,
  DependencyBuildCommandResult,
} from "./trusted-dependency-build.ts";
import { OciBuildCachePolicyError, openOciBuildCache } from "./oci-build-cache.ts";
import { isRecord, sha256Text } from "./util.ts";
import { writeGuestPreviewCacheExport } from "../../infra/ephemeral-staging/guest/preview-cache-format.ts";

const VLLM =
  "vllm/vllm-openai:v0.35.0@sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56";
const SHA = "a".repeat(40);
const REPO_ID = 1279226035;
const PR_NUMBER = 142;
const IMAGE_DIGEST = `sha256:${"b".repeat(64)}`;
const DOCKERFILE = "systems/ai-plane/mineru/Dockerfile";
const CONTEXT = "systems/ai-plane/mineru";

function write(root: string, relative: string, content: string): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, "utf8");
}

function sourceFixture(root: string): void {
  write(
    root,
    "compose.yml",
    [
      "include:",
      "  - path: systems/ai-plane/compose.yml",
      "services:",
      "  platform-web:",
      "    image: gemastik/platform-web:test",
      "",
    ].join("\n"),
  );
  write(
    root,
    "systems/ai-plane/compose.yml",
    [
      "services:",
      "  mineru-api:",
      `    image: gemastik/mineru:${SHA}`,
      "    build:",
      "      context: mineru",
      "      args:",
      "        AI_PLANE_RELEASE_SHA: ${AI_PLANE_RELEASE_SHA}",
      "  ai-inference:",
      `    image: gemastik/mineru:${SHA}`,
      "    build:",
      "      context: mineru",
      "      args:",
      "        AI_PLANE_RELEASE_SHA: ${AI_PLANE_RELEASE_SHA}",
      "",
    ].join("\n"),
  );
  const trustedDockerfile = readFileSync(
    new URL("../../systems/ai-plane/mineru/Dockerfile", import.meta.url),
    "utf8",
  );
  write(root, DOCKERFILE, trustedDockerfile);
  write(
    root,
    "systems/ai-plane/mineru/requirements.lock",
    `a==1 \\\n    --hash=sha256:${"1".repeat(64)}\n`,
  );
  write(root, "systems/ai-plane/mineru/mineru-api.json", "{}\n");
  write(root, "systems/ai-plane/mineru/inference_supervisor.py", "print('satu')\n");
  write(root, "systems/ai-plane/mineru/inference_health.py", "print('health')\n");
  write(root, "systems/ai-plane/mineru/mineru_gpu_check.py", "print('gpu')\n");
  write(root, "package-lock.json", "{}\n");
  write(
    root,
    "systems/ai-plane/models.lock.json",
    JSON.stringify({
      dockerImages: {
        "vllm/vllm-openai:v0.35.0": VLLM.slice(VLLM.indexOf("@") + 1),
      },
    }),
  );
}

function dependencyKey(source: string): { key: string; recipeSha256: string } {
  const inputs = resolveBuildCacheInputs({
    root: source,
    context: CONTEXT,
    dockerfile: DOCKERFILE,
    target: "final",
    platform: "linux/amd64",
    args: { AI_PLANE_RELEASE_SHA: SHA },
    builderVersion: DEFAULT_BUILD_CACHE_BUILDER_VERSION,
  });
  assert.equal(inputs.cacheStage, "runtime");
  assert.ok(inputs.dependencyKey);
  assert.ok(inputs.dependencyRecipeSha256);
  return { key: inputs.dependencyKey, recipeSha256: inputs.dependencyRecipeSha256 };
}

function makeBuilderFiles(root: string): {
  qemuBinary: string;
  qemuBinarySha256: string;
  builderImage: string;
  builderImageSha256: string;
  qemuImgBinary: string;
  mke2fsBinary: string;
  egressAllowlistFile: string;
} {
  const tools = path.join(root, "tools");
  mkdirSync(tools, { recursive: true });
  const qemuBinary = path.join(tools, "qemu-system-x86_64");
  const builderImage = path.join(tools, "builder.qcow2");
  const qemuImgBinary = path.join(tools, "qemu-img");
  const mke2fsBinary = path.join(tools, "mke2fs");
  const egressAllowlistFile = path.join(tools, "egress-allowlist.json");
  writeFileSync(qemuBinary, "qemu-binary", "utf8");
  writeFileSync(builderImage, "builder-image", "utf8");
  writeFileSync(qemuImgBinary, "qemu-img", "utf8");
  writeFileSync(mke2fsBinary, "mke2fs", "utf8");
  writeFileSync(
    egressAllowlistFile,
    JSON.stringify({ schemaVersion: 1, allow: [{ host: "pypi.org", port: 443 }] }),
    "utf8",
  );
  return {
    qemuBinary,
    qemuBinarySha256: createHash("sha256").update("qemu-binary").digest("hex"),
    builderImage,
    builderImageSha256: createHash("sha256").update("builder-image").digest("hex"),
    qemuImgBinary,
    mke2fsBinary,
    egressAllowlistFile,
  };
}

function writeFakeExport(root: string): {
  exportDirectory: string;
  imageDigest: string;
} {
  const exportDirectory = path.join(root, "fake-export");
  const blob = Buffer.from("layer-dependensi-builder", "utf8");
  const digest = createHash("sha256").update(blob).digest("hex");
  mkdirSync(path.join(exportDirectory, "blobs", "sha256"), { recursive: true });
  writeFileSync(path.join(exportDirectory, "oci-layout"), '{"imageLayoutVersion":"1.0.0"}');
  writeFileSync(path.join(exportDirectory, "index.json"), '{"manifests":[]}');
  writeFileSync(path.join(exportDirectory, "blobs", "sha256", digest), blob);
  return { exportDirectory, imageDigest: IMAGE_DIGEST };
}

void test("pengendali terisolasi menjalankan build dependensi dan menerbitkan cache bersama", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "trusted-dependency-build-"));
  try {
    const source = path.join(root, "source");
    sourceFixture(source);
    const sourceArchivePath = path.join(root, "source.tar");
    writeFileSync(sourceArchivePath, "arsip-sumber", "utf8");
    const cacheRoot = path.join(root, "cache");
    const builder = makeBuilderFiles(root);
    const dependency = dependencyKey(source);
    const key = dependency.key;
    const exportInfo = writeFakeExport(root);
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const events: string[] = [];
    const runner = (
      command: string,
      args: readonly string[],
      options: DependencyBuildCommandOptions,
    ): DependencyBuildCommandResult => {
      calls.push({ command, args });
      if (command === builder.mke2fsBinary) {
        assert.ok(args.some((arg) => arg.endsWith("seed-content")));
        return { status: 0, stdout: "", stderr: "" };
      }
      if (command === builder.qemuImgBinary) {
        const overlayPath = args[args.length - 1];
        assert.ok(overlayPath);
        writeFileSync(overlayPath, "overlay", "utf8");
        return { status: 0, stdout: "", stderr: "" };
      }
      if (command === builder.qemuBinary) {
        options.onSpawn?.(4321);
        const outputArg = args.find((arg) => arg.startsWith("file=") && arg.includes("export.raw"));
        assert.ok(outputArg);
        const outputPath = outputArg.slice("file=".length).split(",")[0] ?? "";
        writeGuestPreviewCacheExport(outputPath, [
          {
            slug: "systems-ai-plane-mineru-dockerfile-final-linux-amd64",
            exportDirectory: exportInfo.exportDirectory,
            metadata: {
              imageDigest: exportInfo.imageDigest,
              dependencyKey: key,
              dependencyRecipeSha256: dependency.recipeSha256,
              stage: "dependencies",
              candidateSha: SHA,
              targetId: `${DOCKERFILE}#dependencies`,
              platform: "linux/amd64",
            },
          },
        ]);
        return { status: 0, stdout: "", stderr: "" };
      }
      throw new Error(`perintah tak terduga: ${command}`);
    };
    const lifecycleFile = path.join(root, "lifecycle.json");
    const result = await buildPreviewDependenciesInTrustedController({
      cacheRoot,
      sourceDir: source,
      sourceArchivePath,
      workspaceDir: path.join(root, "workspace"),
      lifecycleFile,
      onLifecycle: (event) => {
        events.push(`${event.phase}${event.detail ? `:${event.detail}` : ""}`);
      },
      identity: {
        repositoryId: REPO_ID,
        pullNumber: PR_NUMBER,
        sessionId: 7,
        generation: 3,
        candidateSha: SHA,
      },
      config: {
        ...builder,
        outputBytes: 2 * 1024 * 1024,
        runner,
      },
    });
    assert.equal(result.targets.length, 1);
    assert.equal(result.targets[0]?.dependencyKey, key);
    assert.equal(result.targets[0].dependencyRecipeSha256, dependency.recipeSha256);
    assert.equal(result.targets[0].reused, false);
    assert.ok(events.includes("preparing"));
    assert.ok(events.includes("qemu-started"));
    assert.ok(events.includes("qemu-exited"));
    assert.ok(events.includes("publishing"));
    assert.ok(events.some((event) => event.startsWith("completed")));
    assert.ok(events.indexOf("cleanup:start") < events.indexOf("cleanup:complete"));
    assert.equal(existsSync(lifecycleFile), true);
    const qemuCalls = calls.filter((entry) => entry.command === builder.qemuBinary);
    assert.equal(qemuCalls.length, 1);
    const qemuArgs = qemuCalls[0]?.args.join(" ") ?? "";
    assert.match(qemuArgs, /restrict=on/);
    assert.match(qemuArgs, /-sandbox on/);
    assert.match(qemuArgs, /serial=gemastik-export/);
    const cache = openOciBuildCache({ cacheRoot });
    assert.equal(
      cache.has({
        scope: { kind: "shared" },
        compatibilityKey: key,
        stage: "dependencies",
      }),
      true,
    );
    const entry = cache
      .catalog()
      .entries.find(
        (candidate) =>
          candidate.scope.kind === "shared" &&
          candidate.compatibilityKey === key &&
          candidate.stage === "dependencies",
      );
    assert.ok(entry);
    assert.equal(entry.provenance["source"], "trusted-dependency-controller");
    const marker = entry.provenance["trustedPublication"];
    assert.ok(isRecord(marker));
    assert.equal(marker["source"], "preview-isolated-builder");
    assert.equal(marker["isolation"], "qemu-builder-vm");

    const second = await buildPreviewDependenciesInTrustedController({
      cacheRoot,
      sourceDir: source,
      sourceArchivePath,
      workspaceDir: path.join(root, "workspace"),
      identity: {
        repositoryId: REPO_ID,
        pullNumber: PR_NUMBER,
        sessionId: 8,
        generation: 1,
        candidateSha: SHA,
      },
      config: {
        ...builder,
        outputBytes: 2 * 1024 * 1024,
        runner,
      },
    });
    assert.equal(second.targets[0]?.reused, true);
    assert.equal(calls.filter((entry) => entry.command === builder.qemuBinary).length, 1);
    assert.deepEqual(
      existsSync(path.join(root, "workspace"))
        ? readdirSync(path.join(root, "workspace")).filter((name) =>
            name.startsWith("dependency-build-"),
          )
        : [],
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("pengendali terisolasi menolak provenance guest atau key dependensi yang salah", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "trusted-dependency-reject-"));
  try {
    const source = path.join(root, "source");
    sourceFixture(source);
    const sourceArchivePath = path.join(root, "source.tar");
    writeFileSync(sourceArchivePath, "arsip-sumber", "utf8");
    const cacheRoot = path.join(root, "cache");
    const cache = openOciBuildCache({ cacheRoot });
    const dependency = dependencyKey(source);
    const key = dependency.key;
    const exportInfo = writeFakeExport(root);
    assert.throws(
      () =>
        cache.publish({
          scope: { kind: "shared" },
          compatibilityKey: key,
          stage: "dependencies",
          exportDir: exportInfo.exportDirectory,
          expected: {
            runId: "run",
            runAttempt: "1",
            sha: SHA,
            targetId: `${DOCKERFILE}#dependencies`,
            platform: "linux/amd64",
            imageDigest: IMAGE_DIGEST,
          },
          provenance: {
            source: "preview-guest-export",
            guestMetadataUntrusted: true,
          },
        }),
      OciBuildCachePolicyError,
    );
    assert.throws(
      () =>
        cache.publish({
          scope: { kind: "shared" },
          compatibilityKey: key,
          stage: "dependencies",
          exportDir: exportInfo.exportDirectory,
          expected: {
            runId: "run",
            runAttempt: "1",
            sha: SHA,
            targetId: `${DOCKERFILE}#dependencies`,
            platform: "linux/amd64",
            imageDigest: IMAGE_DIGEST,
          },
        }),
      /pengendali build tepercaya/i,
    );

    const builder = makeBuilderFiles(root);
    const badRunner = (
      command: string,
      args: readonly string[],
      _options: DependencyBuildCommandOptions,
    ): DependencyBuildCommandResult => {
      if (command === builder.mke2fsBinary) return { status: 0, stdout: "", stderr: "" };
      if (command === builder.qemuImgBinary) {
        const overlayPath = args[args.length - 1];
        if (overlayPath) writeFileSync(overlayPath, "overlay", "utf8");
        return { status: 0, stdout: "", stderr: "" };
      }
      if (command === builder.qemuBinary) {
        const outputArg = args.find((arg) => arg.startsWith("file=") && arg.includes("export.raw"));
        assert.ok(outputArg);
        const outputPath = outputArg.slice("file=".length).split(",")[0] ?? "";
        writeGuestPreviewCacheExport(outputPath, [
          {
            slug: "systems-ai-plane-mineru-dockerfile-final-linux-amd64",
            exportDirectory: exportInfo.exportDirectory,
            metadata: {
              imageDigest: exportInfo.imageDigest,
              dependencyKey: sha256Text("key-lain"),
              dependencyRecipeSha256: dependency.recipeSha256,
              stage: "dependencies",
              candidateSha: SHA,
              targetId: `${DOCKERFILE}#dependencies`,
              platform: "linux/amd64",
            },
          },
        ]);
        return { status: 0, stdout: "", stderr: "" };
      }
      throw new Error(`perintah tak terduga: ${command}`);
    };
    await assert.rejects(
      () =>
        buildPreviewDependenciesInTrustedController({
          cacheRoot,
          sourceDir: source,
          sourceArchivePath,
          workspaceDir: path.join(root, "workspace"),
          identity: {
            repositoryId: REPO_ID,
            pullNumber: PR_NUMBER,
            sessionId: 9,
            generation: 1,
            candidateSha: SHA,
          },
          config: {
            ...builder,
            outputBytes: 2 * 1024 * 1024,
            runner: badRunner,
          },
        }),
      /dependencyKey/i,
    );
    assert.equal(
      cache.has({
        scope: { kind: "shared" },
        compatibilityKey: key,
        stage: "dependencies",
      }),
      false,
    );
    assert.equal(existsSync(path.join(root, "workspace", "dependency-build-anything")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("pengendali terisolasi menolak resep atau lock dependensi yang tidak ditinjau", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "trusted-dependency-recipe-"));
  try {
    const source = path.join(root, "source");
    sourceFixture(source);
    const sourceArchivePath = path.join(root, "source.tar");
    writeFileSync(sourceArchivePath, "arsip-sumber", "utf8");
    const cacheRoot = path.join(root, "cache");
    const builder = makeBuilderFiles(root);
    let commandCalls = 0;
    const runner = (): DependencyBuildCommandResult => {
      commandCalls += 1;
      throw new Error("tidak boleh menjalankan builder");
    };
    const dockerfile = path.join(source, DOCKERFILE);
    writeFileSync(
      dockerfile,
      readFileSync(dockerfile, "utf8").replace(
        "FROM dependencies AS runtime",
        "RUN echo resep-tidak-ditinjau\nFROM dependencies AS runtime",
      ),
      "utf8",
    );
    await assert.rejects(
      () =>
        buildPreviewDependenciesInTrustedController({
          cacheRoot,
          sourceDir: source,
          sourceArchivePath,
          workspaceDir: path.join(root, "workspace"),
          identity: {
            repositoryId: REPO_ID,
            pullNumber: PR_NUMBER,
            sessionId: 10,
            generation: 1,
            candidateSha: SHA,
          },
          config: { ...builder, outputBytes: 2 * 1024 * 1024, runner },
        }),
      /resep tahap dependensi/i,
    );
    assert.equal(commandCalls, 0);

    const sourceTwo = path.join(root, "source-two");
    sourceFixture(sourceTwo);
    writeFileSync(path.join(sourceTwo, CONTEXT, "requirements.lock"), "a==1\n", "utf8");
    await assert.rejects(
      () =>
        buildPreviewDependenciesInTrustedController({
          cacheRoot,
          sourceDir: sourceTwo,
          sourceArchivePath,
          workspaceDir: path.join(root, "workspace"),
          identity: {
            repositoryId: REPO_ID,
            pullNumber: PR_NUMBER,
            sessionId: 11,
            generation: 1,
            candidateSha: SHA,
          },
          config: { ...builder, outputBytes: 2 * 1024 * 1024, runner },
        }),
      /hash integritas/i,
    );
    assert.equal(commandCalls, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("impor ekspor gagal menyertakan serial builder terbatas dan tersanitasi", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "trusted-dependency-import-serial-"));
  try {
    const source = path.join(root, "source");
    sourceFixture(source);
    const sourceArchivePath = path.join(root, "source.tar");
    writeFileSync(sourceArchivePath, "arsip-sumber", "utf8");
    const cacheRoot = path.join(root, "cache");
    const builder = makeBuilderFiles(root);
    const secret = ["ghp", "_", "abcdefghijklmnopqrstuvwxyz0123456789"].join("");
    const serialContent = [
      "AWAL-SERIAL",
      "x".repeat(80 * 1024),
      `Authorization: Bearer ${secret}`,
      "AKHIR-SERIAL",
    ].join("\n");
    const runner = (
      command: string,
      args: readonly string[],
      options: DependencyBuildCommandOptions,
    ): DependencyBuildCommandResult => {
      if (command === builder.mke2fsBinary) return { status: 0, stdout: "", stderr: "" };
      if (command === builder.qemuImgBinary) {
        const overlayPath = args[args.length - 1];
        if (overlayPath) writeFileSync(overlayPath, "overlay", "utf8");
        return { status: 0, stdout: "", stderr: "" };
      }
      if (command === builder.qemuBinary) {
        options.onSpawn?.(4321);
        const serialArg = args[args.indexOf("-serial") + 1] ?? "";
        assert.ok(serialArg.startsWith("file:"));
        writeFileSync(serialArg.slice("file:".length), serialContent, "utf8");
        const outputArg = args.find((arg) => arg.startsWith("file=") && arg.includes("export.raw"));
        assert.ok(outputArg);
        const outputPath = outputArg.slice("file=".length).split(",")[0] ?? "";
        writeFileSync(outputPath, "bukan-magic-ekspor", "utf8");
        return { status: 0, stdout: "", stderr: "" };
      }
      throw new Error(`perintah tak terduga: ${command}`);
    };
    await assert.rejects(
      () =>
        buildPreviewDependenciesInTrustedController({
          cacheRoot,
          sourceDir: source,
          sourceArchivePath,
          workspaceDir: path.join(root, "workspace"),
          identity: {
            repositoryId: REPO_ID,
            pullNumber: PR_NUMBER,
            sessionId: 13,
            generation: 1,
            candidateSha: SHA,
          },
          config: { ...builder, outputBytes: 2 * 1024 * 1024, runner },
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /Magic ekspor cache tidak dikenal/);
        assert.match(error.message, /log serial builder/);
        assert.match(error.message, /AWAL-SERIAL/);
        assert.match(error.message, /AKHIR-SERIAL/);
        assert.equal(error.message.includes(secret), false);
        assert.equal(error.message.includes("Authorization: Bearer"), false);
        assert.ok(error.message.length < 6000);
        return true;
      },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("pembatalan menghentikan QEMU async, membersihkan area kerja, dan melaporkan siklus", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "trusted-dependency-cancel-"));
  try {
    const source = path.join(root, "source");
    sourceFixture(source);
    const sourceArchivePath = path.join(root, "source.tar");
    writeFileSync(sourceArchivePath, "arsip-sumber", "utf8");
    const cacheRoot = path.join(root, "cache");
    const builder = makeBuilderFiles(root);
    const controller = new AbortController();
    const phases: string[] = [];
    const runner = (
      command: string,
      args: readonly string[],
      options: DependencyBuildCommandOptions,
    ): Promise<DependencyBuildCommandResult> | DependencyBuildCommandResult => {
      if (command === builder.mke2fsBinary) return { status: 0, stdout: "", stderr: "" };
      if (command === builder.qemuImgBinary) {
        const overlayPath = args[args.length - 1];
        if (overlayPath) writeFileSync(overlayPath, "overlay", "utf8");
        return { status: 0, stdout: "", stderr: "" };
      }
      if (command === builder.qemuBinary) {
        return new Promise<DependencyBuildCommandResult>((resolve) => {
          const finish = (): void => {
            resolve({ status: null, stdout: "", stderr: "", error: "dibatalkan" });
          };
          if (options.signal?.aborted) {
            finish();
            return;
          }
          options.signal?.addEventListener("abort", finish, { once: true });
          controller.abort();
        });
      }
      throw new Error(`perintah tak terduga: ${command}`);
    };
    const workspace = path.join(root, "workspace");
    await assert.rejects(
      () =>
        buildPreviewDependenciesInTrustedController({
          cacheRoot,
          sourceDir: source,
          sourceArchivePath,
          workspaceDir: workspace,
          signal: controller.signal,
          onLifecycle: (event) => {
            phases.push(event.phase);
          },
          identity: {
            repositoryId: REPO_ID,
            pullNumber: PR_NUMBER,
            sessionId: 12,
            generation: 1,
            candidateSha: SHA,
          },
          config: { ...builder, outputBytes: 2 * 1024 * 1024, runner },
        }),
      /dibatalkan/i,
    );
    assert.ok(phases.includes("cancelled"));
    assert.ok(phases.includes("cleanup"));
    assert.deepEqual(
      existsSync(workspace)
        ? readdirSync(workspace).filter((name) => name.startsWith("dependency-build-"))
        : [],
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
