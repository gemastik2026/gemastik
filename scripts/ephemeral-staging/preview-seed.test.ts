import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import {
  buildPreviewSeedBootstrap,
  buildPreviewSeedEnvironment,
  serializePreviewEnv,
  writePreviewSeedContent,
} from "./preview-seed.ts";

const CONTRACT = loadPreviewContract(
  fileURLToPath(
    new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
  ),
);
const SHA = "a".repeat(40);
const BASE = "d".repeat(40);

void test("seed preview membangun manifest, bootstrap, dan env produksi unik tanpa fixture", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-seed-"));
  try {
    const archivePath = path.join(root, "archive.tar");
    const archiveContent = Buffer.from("source-arsip-uji", "utf8");
    writeFileSync(archivePath, archiveContent);
    const input = {
      contract: CONTRACT,
      repository: "gemastik2026/gemastik",
      prNumber: 142,
      sessionId: 7,
      generation: 3,
      candidateSha: SHA,
      baseSha: BASE,
      archivePath,
      workspaceDir: root,
    };
    const content = writePreviewSeedContent(input);
    assert.equal(content.manifest.candidateSha, SHA);
    assert.equal(content.manifest.baseSha, BASE);
    assert.equal(content.manifest.files.length, 3);
    const manifestText = readFileSync(path.join(content.contentDir, "manifest.json"), "utf8");
    assert.equal(
      createHash("sha256").update(manifestText, "utf8").digest("hex"),
      content.manifestSha256,
    );
    for (const file of content.manifest.files) {
      assert.equal(
        createHash("sha256")
          .update(readFileSync(path.join(content.contentDir, file.path)))
          .digest("hex"),
        file.sha256,
      );
    }
    const env = buildPreviewSeedEnvironment(input);
    assert.equal(env["NODE_ENV"], "production");
    assert.equal(env["FIXTURES_ENABLED"], "false");
    assert.equal(env["MOCKS_ENABLED"], "false");
    assert.equal(env["TEST_RUNNER_ENABLED"], "false");
    assert.equal(env["RELEASE_SHA"], SHA);
    assert.equal(env["AI_PLANE_RELEASE_SHA"], SHA);
    assert.equal(env["AI_PLANE_OLLAMA_URL"], "http://host.docker.internal:11434");
    assert.equal(env["OLLAMA_BASE_URL"], "http://host.docker.internal:11434");
    assert.match(env["LIGHTRAG_POSTGRES_DB"] ?? "", /^preview_lightrag_142_7_3$/);
    assert.match(env["LIGHTRAG_POSTGRES_PASSWORD"] ?? "", /^[A-Za-z0-9_-]{24,}$/);
    assert.notEqual(env["LIGHTRAG_POSTGRES_PASSWORD"], env["POSTGRES_PASSWORD"]);
    assert.match(env["PLATFORM_POSTGRES_VOLUME"] ?? "", /-platform-postgres$/);
    assert.equal(env["LIGHTRAG_SERVICE_TOKEN"], env["AI_PLANE_SERVICE_TOKEN"]);
    assert.equal(env["LIGHTRAG_SIGNING_SECRET"], env["AI_PLANE_SIGNING_SECRET"]);
    assert.match(env["PREVIEW_REVIEW_EMAIL"] ?? "", /@preview\.localhost$/);
    assert.equal(env["PREVIEW_REVIEW_PASSWORD"], env["BOOTSTRAP_ADMIN_PASSWORD"]);
    assert.equal(env["FIRST_ADMIN_PASSWORD"], env["PREVIEW_REVIEW_PASSWORD"]);
    assert.equal(env["DUKCAPIL_COOKIE_DOMAIN"], "");
    assert.equal(env["DPMPTSP_COOKIE_DOMAIN"], "");
    assert.match(env["PREVIEW_REVIEW_PASSWORD"] ?? "", /^[A-Za-z0-9_-]{24,}$/);
    assert.notEqual(env["AI_PLANE_SERVICE_TOKEN"], env["LIGHTRAG_WORKSPACE_SECRET"]);
    const second = buildPreviewSeedEnvironment({ ...input, tokenFactory: () => "token-lain" });
    assert.notEqual(env["PREVIEW_REVIEW_PASSWORD"], second["PREVIEW_REVIEW_PASSWORD"]);
    assert.match(serializePreviewEnv(env), /^AI_PLANE_HOME=\/opt\/gemastik-preview\/ai-plane$/m);
    const bootstrap = buildPreviewSeedBootstrap({
      contract: CONTRACT,
      prNumber: 142,
      sessionId: 7,
      generation: 3,
      candidateSha: SHA,
    });
    assert.equal(bootstrap["sessionId"], 7);
    assert.deepEqual(bootstrap["composeFiles"], [
      "compose.preview.yml",
      "compose.preview.override.yml",
    ]);
    assert.equal(bootstrap["envFile"], "preview.env");
    const services = bootstrap["services"];
    assert.ok(Array.isArray(services));
    assert.equal(services.includes("lightrag-adapter"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
