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

void test("kunci dependensi mengikat berkas COPY, bind mount, dan .dockerignore", () => {
  const root = mkdtempSync(path.join(tmpdir(), "build-cache-inputs-"));
  try {
    const dockerfile = "systems/ai-plane/mineru/Dockerfile";
    write(
      root,
      dockerfile,
      [
        `FROM ${VLLM} AS dependencies`,
        "COPY dep-script.py /opt/dep-script.py",
        "RUN --mount=type=bind,source=dep-config.json,target=/tmp/config cat /tmp/config",
        "FROM dependencies AS runtime",
        "COPY inference_supervisor.py /opt/gemastik/inference_supervisor.py",
        "ARG AI_PLANE_RELEASE_SHA=unknown",
        "",
      ].join("\n"),
    );
    write(root, "systems/ai-plane/mineru/requirements.lock", "a==1\n");
    write(root, "systems/ai-plane/mineru/dep-script.py", "print('dep-satu')\n");
    write(root, "systems/ai-plane/mineru/dep-config.json", '{"a":1}\n');
    write(root, "systems/ai-plane/mineru/inference_supervisor.py", "print('runtime-satu')\n");
    write(root, "systems/ai-plane/mineru/.dockerignore", "ignored.txt\n");
    write(root, "systems/ai-plane/mineru/ignored.txt", "x\n");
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
    const options = {
      root,
      context: "systems/ai-plane/mineru",
      dockerfile,
      target: "final",
      platform: "linux/amd64",
      args: { AI_PLANE_RELEASE_SHA: "a".repeat(40) },
      builderVersion: "buildkit-uji",
    };
    const baseline = resolveBuildCacheInputs(options);
    assert.ok(baseline.dependencyKey);
    write(root, "systems/ai-plane/mineru/unrelated.txt", "tidak disalin\n");
    const unrelated = resolveBuildCacheInputs(options);
    assert.equal(unrelated.dependencyKey, baseline.dependencyKey);
    assert.equal(unrelated.runtimeExactKey, baseline.runtimeExactKey);
    write(root, "systems/ai-plane/mineru/dep-script.py", "print('dep-dua')\n");
    const copiedDependency = resolveBuildCacheInputs(options);
    assert.notEqual(copiedDependency.dependencyKey, baseline.dependencyKey);
    assert.notEqual(copiedDependency.runtimeExactKey, baseline.runtimeExactKey);
    write(root, "systems/ai-plane/mineru/dep-config.json", '{"a":2}\n');
    const bindChanged = resolveBuildCacheInputs(options);
    assert.notEqual(bindChanged.dependencyKey, copiedDependency.dependencyKey);
    write(root, "systems/ai-plane/mineru/inference_supervisor.py", "print('runtime-dua')\n");
    const runtimeChanged = resolveBuildCacheInputs(options);
    assert.equal(runtimeChanged.dependencyKey, bindChanged.dependencyKey);
    assert.notEqual(runtimeChanged.runtimeExactKey, bindChanged.runtimeExactKey);
    write(root, "systems/ai-plane/mineru/.dockerignore", "ignored.txt\nother.txt\n");
    assert.notEqual(resolveBuildCacheInputs(options).dependencyKey, runtimeChanged.dependencyKey);
    write(root, dockerfile, `FROM ${VLLM} AS dependencies\nCOPY --from=builder /x /x\n`);
    assert.throws(() => resolveBuildCacheInputs(options), /COPY --from tidak diizinkan/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("kunci target tanpa tahap dependensi mengikat berkas COPY direktori", () => {
  const root = mkdtempSync(path.join(tmpdir(), "build-cache-target-"));
  try {
    const dockerfile = "systems/ai-plane/web/Dockerfile";
    write(
      root,
      dockerfile,
      [
        `FROM ${VLLM}`,
        "COPY web-src /app/web-src",
        "COPY --chown=1000:1000 web-src/config.json /app/config.json",
        "",
      ].join("\n"),
    );
    write(root, "systems/ai-plane/web/web-src/index.ts", "console.log('satu')\n");
    write(root, "systems/ai-plane/web/web-src/config.json", "{}\n");
    write(
      root,
      "systems/ai-plane/models.lock.json",
      JSON.stringify({
        dockerImages: {
          "vllm/vllm-openai:v0.35.0": VLLM.slice(VLLM.indexOf("@") + 1),
        },
      }),
    );
    const options = {
      root,
      context: "systems/ai-plane/web",
      dockerfile,
      target: "final",
      platform: "linux/amd64",
      args: {},
      builderVersion: "buildkit-uji",
    };
    const baseline = resolveBuildCacheInputs(options);
    write(root, "systems/ai-plane/web/web-src/index.ts", "console.log('dua')\n");
    const changed = resolveBuildCacheInputs(options);
    assert.notEqual(changed.key, baseline.key);
    write(root, "systems/ai-plane/web/unrelated.txt", "tidak disalin\n");
    const unrelated = resolveBuildCacheInputs(options);
    assert.equal(unrelated.key, changed.key);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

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
