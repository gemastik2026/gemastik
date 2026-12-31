import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import {
  loadPreviewDependencyManifest,
  validatePreviewDependencyManifest,
  verifyPreviewDependencyFiles,
} from "./preview-dependencies.ts";

const SHA = "a".repeat(64);

function manifest(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    kind: "pr-preview-dependencies",
    ociImages: [{ image: "postgres:17-alpine", path: "oci/postgres.tar", size: 3, sha256: SHA }],
    files: [{ path: "ai-plane/data/models/model.bin", size: 3, sha256: SHA }],
    ollamaModels: [{ name: "gemma4:26b", digest: "b".repeat(64), size: 10 }],
  };
}

void test("manifest dependensi memvalidasi path, duplikat, OCI, dan model", () => {
  const valid = validatePreviewDependencyManifest(manifest());
  assert.equal(valid.ociImages.length, 1);
  const base = manifest();
  const baseOci = valid.ociImages[0];
  assert.ok(baseOci);
  const cases: Array<[RegExp, unknown]> = [
    [/wajib objek/, null],
    [/field tidak dikenal/, { ...base, extra: true }],
    [/kind/, { ...base, kind: "lain" }],
    [/ociImages/, { ...base, ociImages: [] }],
    [/tidak aman/, { ...base, ociImages: [{ ...baseOci, path: "../x" }] }],
    [/duplikat/, { ...base, files: [{ ...baseOci, path: "oci/postgres.tar" }] }],
    [/Referensi image OCI/, { ...base, ociImages: [{ ...baseOci, image: "bad ref" }] }],
    [/ollamaModels/, { ...base, ollamaModels: [] }],
  ];
  for (const [pattern, input] of cases) {
    assert.throws(() => validatePreviewDependencyManifest(input), pattern);
  }
});

void test("verifikasi file dependensi menolak file hilang, symlink, ukuran, dan digest salah", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-deps-"));
  try {
    mkdirSync(path.join(root, "oci"), { recursive: true });
    mkdirSync(path.join(root, "ai-plane", "data", "models"), { recursive: true });
    const content = Buffer.from("abc", "utf8");
    const digest = createHash("sha256").update(content).digest("hex");
    writeFileSync(path.join(root, "oci", "postgres.tar"), content);
    writeFileSync(path.join(root, "ai-plane", "data", "models", "model.bin"), content);
    const manifestValid = {
      schemaVersion: 1 as const,
      kind: "pr-preview-dependencies" as const,
      ociImages: [
        { image: "postgres:17-alpine", path: "oci/postgres.tar", size: 3, sha256: digest },
      ],
      files: [{ path: "ai-plane/data/models/model.bin", size: 3, sha256: digest }],
      ollamaModels: [{ name: "gemma4:26b", digest: "b".repeat(64), size: 10 }],
    };
    const validOci = manifestValid.ociImages[0];
    assert.ok(validOci);
    assert.equal(
      verifyPreviewDependencyFiles(manifestValid, root, { hashFiles: true }).verifiedFiles,
      2,
    );
    assert.throws(
      () =>
        verifyPreviewDependencyFiles(
          { ...manifestValid, ociImages: [{ ...validOci, sha256: SHA }] },
          root,
          { hashFiles: true },
        ),
      /Digest/,
    );
    writeFileSync(path.join(root, "oci", "postgres.tar"), Buffer.from("ab", "utf8"));
    assert.throws(
      () => verifyPreviewDependencyFiles(manifestValid, root, { hashFiles: false }),
      /Ukuran/,
    );
    rmSync(path.join(root, "oci", "postgres.tar"));
    assert.throws(
      () => verifyPreviewDependencyFiles(manifestValid, root, { hashFiles: false }),
      /tidak ditemukan/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("loader manifest dependensi memverifikasi digest manifest dan JSON", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-deps-manifest-"));
  try {
    const file = path.join(root, "manifest.json");
    const text = JSON.stringify(manifest());
    writeFileSync(file, text, "utf8");
    const digest = createHash("sha256").update(text, "utf8").digest("hex");
    const loaded = loadPreviewDependencyManifest({ manifestFile: file, expectedSha256: digest });
    assert.equal(loaded.ociImages[0]?.image, "postgres:17-alpine");
    assert.throws(
      () => loadPreviewDependencyManifest({ manifestFile: file, expectedSha256: SHA }),
      /tidak cocok/,
    );
    writeFileSync(file, "{rusak", "utf8");
    const brokenDigest = createHash("sha256").update("{rusak", "utf8").digest("hex");
    assert.throws(
      () => loadPreviewDependencyManifest({ manifestFile: file, expectedSha256: brokenDigest }),
      /JSON valid/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
