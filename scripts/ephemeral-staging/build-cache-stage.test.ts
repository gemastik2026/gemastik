import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { resolveBuildCacheInputs } from "../ci/build-cache-inputs.ts";

const VLLM =
  "vllm/vllm-openai:v0.35.0@sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56";

function write(root: string, relative: string, content: string): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, "utf8");
}

void test("kunci cache MinerU memisahkan tahap dependensi dan runtime", () => {
  const root = mkdtempSync(path.join(tmpdir(), "build-cache-stage-"));
  try {
    const dockerfile = "systems/ai-plane/mineru/Dockerfile";
    const dependencyStage = [
      `FROM ${VLLM} AS dependencies`,
      "RUN pip install -r requirements.lock",
      "ENV PATH=/opt/mineru-packages/bin:$PATH",
    ];
    const runtimeStage = [
      "FROM dependencies AS runtime",
      "COPY mineru-api.json /etc/mineru/mineru-api.json",
      "COPY inference_supervisor.py /opt/gemastik/inference_supervisor.py",
      "ARG AI_PLANE_RELEASE_SHA=unknown",
      'LABEL org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}"',
    ];
    write(root, dockerfile, [...dependencyStage, "", ...runtimeStage, ""].join("\n"));
    write(root, "systems/ai-plane/mineru/requirements.lock", "a==1\n");
    write(root, "systems/ai-plane/mineru/mineru-api.json", "{}");
    write(root, "systems/ai-plane/mineru/inference_supervisor.py", "print('satu')\n");
    write(root, "package-lock.json", "{}");
    write(
      root,
      "systems/ai-plane/models.lock.json",
      JSON.stringify({
        dockerImages: {
          "vllm/vllm-openai:v0.35.0":
            "sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56",
        },
      }),
    );
    const options = {
      root,
      dockerfile,
      platform: "linux/amd64",
      args: { AI_PLANE_RELEASE_SHA: "a".repeat(40) },
      builderVersion: "buildkit-uji",
    };
    const dependency = resolveBuildCacheInputs({ ...options, target: "dependencies" });
    const runtime = resolveBuildCacheInputs({ ...options, target: "runtime" });
    assert.equal(dependency.cacheStage, "dependencies");
    assert.equal(runtime.cacheStage, "runtime");
    assert.equal(dependency.key, runtime.dependencyKey);
    assert.notEqual(dependency.key, runtime.key);
    const releaseChanged = resolveBuildCacheInputs({
      ...options,
      target: "runtime",
      args: { AI_PLANE_RELEASE_SHA: "b".repeat(40) },
    });
    assert.equal(releaseChanged.key, runtime.key);
    write(root, "systems/ai-plane/mineru/inference_supervisor.py", "print('dua')\n");
    const scriptChanged = resolveBuildCacheInputs({ ...options, target: "runtime" });
    assert.equal(scriptChanged.dependencyKey, dependency.key);
    assert.notEqual(scriptChanged.runtimeExactKey, runtime.runtimeExactKey);
    write(root, "systems/ai-plane/mineru/requirements.lock", "a==2\n");
    const lockChanged = resolveBuildCacheInputs({ ...options, target: "dependencies" });
    assert.notEqual(lockChanged.key, dependency.key);
    const source = readFileSync(path.join(root, dockerfile), "utf8");
    assert.match(source, /AS dependencies/);
    assert.match(source, /FROM dependencies AS runtime/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
