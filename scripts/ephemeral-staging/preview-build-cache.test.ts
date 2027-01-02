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
import { resolveBuildCacheInputs } from "../ci/build-cache-inputs.ts";
import { createTrustedSharedPublicationMarker, openOciBuildCache } from "./oci-build-cache.ts";
import {
  dropPreviewPrivateBuildCacheIndex,
  preparePreviewBuildCache,
  preparePreviewBuildCacheWithTrustedDependencies,
  previewCacheReadScopes,
  releasePreviewBuildCacheLeases,
} from "./preview-build-cache.ts";
import { writeGuestPreviewCacheExport } from "../../infra/ephemeral-staging/guest/preview-cache-format.ts";
import { writePreviewSeedContent } from "./preview-seed.ts";
import { loadPreviewContract } from "./preview-contract.ts";
import { fileURLToPath } from "node:url";
import { isRecord } from "./util.ts";

const VLLM =
  "vllm/vllm-openai:v0.35.0@sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56";
const SHA = "a".repeat(40);
const REPO_ID = 1279226035;
const PR_NUMBER = 142;
const CONTRACT = loadPreviewContract(
  fileURLToPath(
    new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
  ),
);

function writeFile(root: string, relative: string, content: string): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, "utf8");
}

function sourceFixture(root: string): void {
  writeFile(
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
  writeFile(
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
  writeFile(
    root,
    "systems/ai-plane/mineru/Dockerfile",
    readFileSync(new URL("../../systems/ai-plane/mineru/Dockerfile", import.meta.url), "utf8"),
  );
  writeFile(
    root,
    "systems/ai-plane/mineru/requirements.lock",
    `a==1 \\\n    --hash=sha256:${"1".repeat(64)}\n`,
  );
  writeFile(root, "systems/ai-plane/mineru/mineru-api.json", "{}\n");
  writeFile(root, "systems/ai-plane/mineru/inference_supervisor.py", "print('satu')\n");
  writeFile(root, "systems/ai-plane/mineru/inference_health.py", "print('health')\n");
  writeFile(root, "systems/ai-plane/mineru/mineru_gpu_check.py", "print('gpu')\n");
  writeFile(root, "package-lock.json", "{}\n");
  writeFile(
    root,
    "systems/ai-plane/models.lock.json",
    JSON.stringify({
      dockerImages: {
        "vllm/vllm-openai:v0.35.0": VLLM.slice(VLLM.indexOf("@") + 1),
      },
    }),
  );
}

function tarHeader(name: string, size: number): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, "utf8");
  header.write("0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.write("        ", 148, 8, "ascii");
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

function buildTar(root: string, archivePath: string): void {
  const chunks: Buffer[] = [];
  const walk = (directory: string, prefix: string): void => {
    const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const relative = prefix + entry.name;
      if (entry.isDirectory()) {
        walk(absolute, `${relative}/`);
      } else if (entry.isFile()) {
        const content = readFileSync(absolute);
        chunks.push(tarHeader(relative, content.length), content);
        const padding = (512 - (content.length % 512)) % 512;
        if (padding > 0) chunks.push(Buffer.alloc(padding, 0));
      }
    }
  };
  walk(root, "");
  chunks.push(Buffer.alloc(1024, 0));
  writeFileSync(archivePath, Buffer.concat(chunks));
}

function ociExport(root: string, name: string, blobContent: string): string {
  const directory = path.join(root, name);
  const blob = Buffer.from(blobContent, "utf8");
  const digest = createHash("sha256").update(blob).digest("hex");
  mkdirSync(path.join(directory, "blobs", "sha256"), { recursive: true });
  writeFileSync(path.join(directory, "oci-layout"), '{"imageLayoutVersion":"1.0.0"}');
  writeFileSync(path.join(directory, "index.json"), '{"manifests":[]}');
  writeFileSync(path.join(directory, "blobs", "sha256", digest), blob);
  return directory;
}

function expected(runId: string) {
  return {
    runId,
    runAttempt: "3",
    sha: SHA,
    targetId: "systems/ai-plane/mineru/Dockerfile#final",
    platform: "linux/amd64",
    imageDigest: `sha256:${"b".repeat(64)}`,
  };
}

void test("preview memilih cache bersama lalu privat dan tidak pernah menulis ekspor guest ke shared", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-build-cache-"));
  try {
    assert.deepEqual(previewCacheReadScopes(REPO_ID, PR_NUMBER), [
      { kind: "shared" },
      { kind: "private", repositoryId: REPO_ID, pullNumber: PR_NUMBER },
    ]);
    const source = path.join(root, "source");
    sourceFixture(source);
    const archivePath = path.join(root, "source.tar");
    buildTar(source, archivePath);
    const inputs = resolveBuildCacheInputs({
      root: source,
      dockerfile: "systems/ai-plane/mineru/Dockerfile",
      target: "final",
      platform: "linux/amd64",
      args: { AI_PLANE_RELEASE_SHA: SHA },
      builderVersion: "buildkit-docker-container-v0.35.2",
    });
    assert.equal(inputs.cacheStage, "runtime");
    assert.ok(inputs.dependencyKey);
    assert.ok(inputs.runtimeFamilyKey);

    const cacheRoot = path.join(root, "cache");
    const cache = openOciBuildCache({ cacheRoot });
    const sharedExport = ociExport(root, "shared-export", "layer-dependensi");
    cache.publish({
      scope: { kind: "shared" },
      compatibilityKey: inputs.dependencyKey,
      stage: "dependencies",
      exportDir: sharedExport,
      expected: expected("shared-run"),
      provenance: {
        trustedPublication: createTrustedSharedPublicationMarker({
          source: "staging-controller",
          compatibilityKey: inputs.dependencyKey,
          controller: "test",
          isolation: "test",
        }),
      },
    });
    const privateExport = ociExport(root, "private-export", "layer-skrip-pr");
    cache.publish({
      scope: { kind: "private", repositoryId: REPO_ID, pullNumber: PR_NUMBER },
      compatibilityKey: inputs.runtimeFamilyKey,
      stage: "runtime",
      exportDir: privateExport,
      expected: expected("private-run"),
    });
    const workspaceDir = path.join(root, "workspace");
    const exportRawPath = path.join(root, "export.raw");
    const handle = preparePreviewBuildCache({
      cacheRoot,
      workspaceDir,
      repositoryId: REPO_ID,
      pullNumber: PR_NUMBER,
      sessionId: 7,
      generation: 3,
      candidateSha: SHA,
      sourceArchivePath: archivePath,
      exportRawPath,
    });
    const target = handle.manifest.targets.find((entry) => entry.slug.includes("mineru"));
    assert.ok(target);
    assert.equal(target.hasShared, true);
    assert.equal(target.hasPrivate, true);
    assert.equal(target.sharedStage, "dependencies");
    assert.equal(target.privateStage, "runtime");
    assert.equal(target.sharedKey, inputs.dependencyKey);
    assert.equal(target.privateKey, inputs.runtimeFamilyKey);
    assert.ok(existsSync(handle.archivePath));
    assert.equal(cache.catalog().leases.length, 2);

    const guestOutput = ociExport(root, "guest-output", "layer-baru-pr");
    writeFileSync(exportRawPath, Buffer.alloc(1024 * 1024, 0));
    writeGuestPreviewCacheExport(exportRawPath, [
      {
        slug: target.slug,
        exportDirectory: guestOutput,
        metadata: { imageDigest: `sha256:${"c".repeat(64)}` },
      },
    ]);
    const before = cache.catalog();
    const imported = handle.importExport();
    assert.equal(imported.ok, true, imported.errors.join("; "));
    assert.equal(imported.published.length, 1);
    const after = cache.catalog();
    const sharedAfter = after.entries.filter((entry) => entry.scope.kind === "shared");
    const sharedBefore = before.entries.filter((entry) => entry.scope.kind === "shared");
    assert.equal(sharedAfter.length, sharedBefore.length);
    assert.equal(sharedAfter.length, 1);
    const privateEntries = after.entries.filter(
      (entry) => entry.scope.kind === "private" && entry.scope.pullNumber === PR_NUMBER,
    );
    assert.ok(privateEntries.some((entry) => entry.stage === "runtime"));
    const publishedToPrivate = privateEntries.filter(
      (entry) => entry.id === imported.published[0]?.entryId,
    );
    assert.equal(publishedToPrivate.length, 1);
    assert.equal(publishedToPrivate[0]?.provenance["source"], "preview-guest-export");
    handle.cleanup();
    assert.equal(cache.catalog().leases.length, 0);

    dropPreviewPrivateBuildCacheIndex(cacheRoot, REPO_ID, PR_NUMBER);
    const remaining = cache.catalog().entries;
    assert.equal(
      remaining.some(
        (entry) => entry.scope.kind === "private" && entry.scope.pullNumber === PR_NUMBER,
      ),
      false,
    );
    assert.equal(
      remaining.some((entry) => entry.scope.kind === "shared"),
      true,
    );
    const sharedHit = cache.materialize({
      scope: { kind: "shared" },
      compatibilityKey: inputs.dependencyKey,
      stage: "dependencies",
      runId: "other-run",
      destinationDir: path.join(root, "shared-rematerialized"),
    });
    assert.ok(sharedHit);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("prepare preview mempublikasikan dependensi lewat builder terisolasi sebelum seed guest", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-build-cache-trusted-"));
  try {
    const source = path.join(root, "source");
    sourceFixture(source);
    const archivePath = path.join(root, "source.tar");
    buildTar(source, archivePath);
    const cacheRoot = path.join(root, "cache");
    const inputs = resolveBuildCacheInputs({
      root: source,
      context: "systems/ai-plane/mineru",
      dockerfile: "systems/ai-plane/mineru/Dockerfile",
      target: "final",
      platform: "linux/amd64",
      args: { AI_PLANE_RELEASE_SHA: SHA },
      builderVersion: "buildkit-docker-container-v0.35.2",
    });
    assert.ok(inputs.dependencyKey);
    assert.ok(inputs.dependencyRecipeSha256);
    const tools = path.join(root, "tools");
    mkdirSync(tools, { recursive: true });
    const qemuBinary = path.join(tools, "qemu");
    const builderImage = path.join(tools, "builder.qcow2");
    const qemuImgBinary = path.join(tools, "qemu-img");
    const mke2fsBinary = path.join(tools, "mke2fs");
    const egressAllowlistFile = path.join(tools, "egress.json");
    writeFileSync(qemuBinary, "qemu", "utf8");
    writeFileSync(builderImage, "image", "utf8");
    writeFileSync(qemuImgBinary, "qemu-img", "utf8");
    writeFileSync(mke2fsBinary, "mke2fs", "utf8");
    writeFileSync(
      egressAllowlistFile,
      JSON.stringify({ schemaVersion: 1, allow: [{ host: "pypi.org", port: 443 }] }),
      "utf8",
    );
    const exportDir = ociExport(root, "isolated-export", "layer-dependensi");
    const sha = (value: string): string => createHash("sha256").update(value).digest("hex");
    const handle = await preparePreviewBuildCacheWithTrustedDependencies({
      cacheRoot,
      workspaceDir: path.join(root, "workspace"),
      repositoryId: REPO_ID,
      pullNumber: PR_NUMBER,
      sessionId: 7,
      generation: 3,
      candidateSha: SHA,
      sourceArchivePath: archivePath,
      exportRawPath: path.join(root, "export.raw"),
      trustedDependencyBuilder: {
        qemuBinary,
        qemuBinarySha256: sha("qemu"),
        builderImage,
        builderImageSha256: sha("image"),
        qemuImgBinary,
        mke2fsBinary,
        egressAllowlistFile,
        outputBytes: 2 * 1024 * 1024,
        runner: (command, args) => {
          if (command === mke2fsBinary) return { status: 0, stdout: "", stderr: "" };
          if (command === qemuImgBinary) {
            const overlay = args[args.length - 1];
            if (overlay) writeFileSync(overlay, "overlay", "utf8");
            return { status: 0, stdout: "", stderr: "" };
          }
          if (command === qemuBinary) {
            const outputArg = args.find(
              (arg) => arg.startsWith("file=") && arg.includes("export.raw"),
            );
            assert.ok(outputArg);
            const outputPath = outputArg.slice("file=".length).split(",")[0] ?? "";
            writeGuestPreviewCacheExport(outputPath, [
              {
                slug: "systems-ai-plane-mineru-dockerfile-final-linux-amd64",
                exportDirectory: exportDir,
                metadata: {
                  imageDigest: `sha256:${"b".repeat(64)}`,
                  dependencyKey: inputs.dependencyKey,
                  dependencyRecipeSha256: inputs.dependencyRecipeSha256,
                  stage: "dependencies",
                  candidateSha: SHA,
                  targetId: "systems/ai-plane/mineru/Dockerfile#dependencies",
                  platform: "linux/amd64",
                },
              },
            ]);
            return { status: 0, stdout: "", stderr: "" };
          }
          throw new Error(`perintah tidak terduga: ${command}`);
        },
      },
    });
    const target = handle.manifest.targets[0];
    assert.ok(target);
    assert.equal(target.hasShared, true);
    assert.equal(target.sharedKey, inputs.dependencyKey);
    const cache = openOciBuildCache({ cacheRoot });
    const sharedEntry = cache
      .catalog()
      .entries.find(
        (entry) =>
          entry.scope.kind === "shared" &&
          entry.compatibilityKey === inputs.dependencyKey &&
          entry.stage === "dependencies",
      );
    assert.ok(sharedEntry);
    const marker = sharedEntry.provenance["trustedPublication"];
    assert.ok(isRecord(marker));
    assert.equal(marker["source"], "preview-isolated-builder");
    handle.cleanup();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("preview membuang ekspor guest terputus atau tidak aman dan menjaga lease saat drop", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-build-cache-invalid-"));
  try {
    const source = path.join(root, "source");
    sourceFixture(source);
    const archivePath = path.join(root, "source.tar");
    buildTar(source, archivePath);
    const cacheRoot = path.join(root, "cache");
    const cache = openOciBuildCache({ cacheRoot });
    const workspaceDir = path.join(root, "workspace");
    const exportRawPath = path.join(root, "export.raw");
    const handle = preparePreviewBuildCache({
      cacheRoot,
      workspaceDir,
      repositoryId: REPO_ID,
      pullNumber: PR_NUMBER,
      sessionId: 8,
      generation: 1,
      candidateSha: SHA,
      sourceArchivePath: archivePath,
      exportRawPath,
    });
    const target = handle.manifest.targets[0];
    assert.ok(target);
    writeFileSync(exportRawPath, Buffer.alloc(1024, 0));
    writeFileSync(
      exportRawPath,
      Buffer.concat([
        Buffer.from("GMCACHE1", "ascii"),
        Buffer.from([1]),
        Buffer.from([0, 1]),
        Buffer.from("x"),
      ]),
    );
    const broken = handle.importExport();
    assert.equal(broken.ok, false);
    assert.equal(cache.usage().privateEntryCount, 0);
    assert.equal(cache.catalog().leases.length, 0);
    assert.equal(dropPreviewPrivateBuildCacheIndex(cacheRoot, REPO_ID, PR_NUMBER), 0);
    handle.cleanup();
    assert.equal(cache.catalog().leases.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("seed preview memuat arsip cache build opsional tanpa mengubah manifest dasar", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-seed-cache-"));
  try {
    const archivePath = path.join(root, "archive.tar");
    const cacheTar = path.join(root, "build-cache.tar");
    writeFileSync(archivePath, "source", "utf8");
    writeFileSync(cacheTar, "cache-tar", "utf8");
    const content = writePreviewSeedContent({
      contract: CONTRACT,
      repository: "gemastik2026/gemastik",
      prNumber: PR_NUMBER,
      sessionId: 7,
      generation: 3,
      candidateSha: SHA,
      baseSha: SHA,
      archivePath,
      workspaceDir: root,
      buildCacheTarPath: cacheTar,
    });
    assert.equal(content.manifest.files.length, 4);
    const entry = content.manifest.files.find((file) => file.path === "build-cache.tar");
    assert.ok(entry);
    assert.equal(entry.sha256, createHash("sha256").update("cache-tar").digest("hex"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("lease cache preview yang hilang setelah restart dapat dilepas berdasarkan runId", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-build-cache-lease-"));
  try {
    const cacheRoot = path.join(root, "cache");
    const cache = openOciBuildCache({ cacheRoot });
    const exportDir = ociExport(root, "export", "blob");
    cache.publish({
      scope: { kind: "shared" },
      compatibilityKey: "k",
      stage: "dependencies",
      exportDir,
      expected: expected("1"),
      provenance: {
        trustedPublication: createTrustedSharedPublicationMarker({
          source: "staging-controller",
          compatibilityKey: "k",
          controller: "test",
          isolation: "test",
        }),
      },
    });
    const materialized = cache.materialize({
      scope: { kind: "shared" },
      compatibilityKey: "k",
      stage: "dependencies",
      runId: "preview-1-142-7-3",
      destinationDir: path.join(root, "materialized"),
    });
    assert.ok(materialized);
    assert.equal(releasePreviewBuildCacheLeases(cacheRoot, "preview-1-142-7-3"), 1);
    assert.equal(cache.catalog().leases.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("file ekspor cache guest ditulis ke perangkat mentah tanpa symlink", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-cache-format-"));
  try {
    const exportDir = ociExport(root, "export", "blob-uji");
    const raw = path.join(root, "raw-device");
    writeFileSync(raw, Buffer.alloc(1024 * 1024, 0));
    writeGuestPreviewCacheExport(raw, [
      {
        slug: "target-a",
        exportDirectory: exportDir,
        metadata: { imageDigest: `sha256:${"d".repeat(64)}` },
      },
    ]);
    const content = readFileSync(raw);
    assert.equal(content.subarray(0, 8).toString("ascii"), "GMCACHE1");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
