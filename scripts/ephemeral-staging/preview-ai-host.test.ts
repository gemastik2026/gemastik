import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AI_HOST_DOCKERFILE,
  AI_HOST_MINERU_CONFIG_FILE,
  AI_HOST_MODEL_LOCK_FILE,
  AI_HOST_REQUIREMENTS_FILE,
  AI_HOST_SCRIPT_FILES,
  AI_HOST_SERVICES,
  aiHostProfileKey,
  computeAiHostProfile,
  generateAiHostManifest,
  loadVerifiedAiHostManifest,
  resolvePreviewHostAiFromArchive,
  resolvePreviewHostAiReuse,
  validateAiHostManifest,
  writeAiHostManifest,
} from "./preview-ai-host.ts";
import type { AiHostDockerObservation, AiHostProfile } from "./preview-ai-host.ts";
import { isRecord, isUnknownArray } from "./util.ts";

function record(value: unknown, label = "object"): Record<string, unknown> {
  assert.ok(isRecord(value), label);
  return value;
}

function unknownArray(value: unknown, label = "array"): unknown[] {
  assert.ok(isUnknownArray(value), label);
  return value;
}

function readRecordFile(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  return record(parsed, file);
}

const VLLM =
  "vllm/vllm-openai:v0.35.0@sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56";
const IMAGE_ID = `sha256:${"c".repeat(64)}`;
const IMAGE_REFERENCE = "gemastik/mineru:uji";
const INSTALLATION_ID = "gemastik-test-1004";
const SHA256_LOWER = (char: string): string => char.repeat(64);

function write(root: string, relative: string, content: string): void {
  const file = path.join(root, ...relative.split("/"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, "utf8");
}

function createFixture(root: string): void {
  const dockerfile = [
    `FROM ${VLLM} AS dependencies`,
    "RUN --mount=type=bind,source=requirements.lock,target=/tmp/requirements.lock python3 -m pip install -r /tmp/requirements.lock",
    "FROM dependencies AS runtime",
    "COPY mineru-api.json /etc/mineru/mineru-api.json",
    "COPY inference_supervisor.py inference_health.py mineru_gpu_check.py /opt/gemastik/",
    "ARG AI_PLANE_RELEASE_SHA=unknown",
    'LABEL org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}"',
  ].join("\n");
  write(root, AI_HOST_DOCKERFILE, `${dockerfile}\n`);
  write(root, AI_HOST_REQUIREMENTS_FILE, "a==1\n");
  write(root, AI_HOST_MINERU_CONFIG_FILE, '{"model":{"small_backend":"torch"}}\n');
  write(root, AI_HOST_SCRIPT_FILES[0], "print('supervisor v1')\n");
  write(root, AI_HOST_SCRIPT_FILES[1], "print('health v1')\n");
  write(root, AI_HOST_SCRIPT_FILES[2], "print('gpu check v1')\n");
  write(
    root,
    AI_HOST_MODEL_LOCK_FILE,
    JSON.stringify(
      {
        dockerImages: { "vllm/vllm-openai:v0.35.0": VLLM.slice(VLLM.indexOf("@") + 1) },
        mineru: {
          version: "4.4.6",
          vllmVersion: "0.35.0",
          "opendatalab/MinerU-4_models_torch": "e".repeat(40),
          files: {
            "Layout/PP-DocLayoutV2/config.json": {
              bytes: 3787,
              sha256: SHA256_LOWER("a"),
            },
          },
        },
        reranker: {
          repository: "https://huggingface.co/BAAI/bge-reranker-v2-m3",
          revision: "f".repeat(40),
        },
        runtimeProfile: {
          mineru: { backend: "pipeline", tier: "basic" },
          reranker: { model: "BAAI/bge-reranker-v2-m3", gpuMemoryUtilization: 0.2 },
        },
      },
      null,
      2,
    ) + "\n",
  );
  write(
    root,
    "systems/ai-plane/compose.yml",
    [
      "services:",
      "  mineru-api:",
      "    entrypoint: [python3, /opt/gemastik/mineru_gpu_check.py]",
      "    command: [--host, 0.0.0.0, --port, '8000', --tier, basic]",
      "    environment:",
      "      HOME: /tmp",
      "      MINERU_CONFIG: /etc/mineru/mineru-api.json",
      "      MINERU_MODEL_SOURCE: local",
      "  ai-inference:",
      "    entrypoint: [python3, /opt/gemastik/inference_supervisor.py]",
      "    environment:",
      "      HOME: /tmp",
      "      PYTHONPATH: /opt/mineru-runtime",
      "      HF_HUB_OFFLINE: '1'",
      "",
    ].join("\n"),
  );
}

function writeSourceTar(root: string, archivePath: string): void {
  const entries = [
    AI_HOST_DOCKERFILE,
    AI_HOST_REQUIREMENTS_FILE,
    AI_HOST_MINERU_CONFIG_FILE,
    ...AI_HOST_SCRIPT_FILES,
    AI_HOST_MODEL_LOCK_FILE,
    "systems/ai-plane/compose.yml",
  ].sort();
  const chunks: Buffer[] = [];
  for (const relative of entries) {
    const data = readFileSync(path.join(root, ...relative.split("/")));
    const header = Buffer.alloc(512, 0);
    header.write(relative, 0, 100, "utf8");
    header.write("0000644\0", 100, 8, "ascii");
    header.write("0000000\0", 108, 8, "ascii");
    header.write("0000000\0", 116, 8, "ascii");
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
    header.write("00000000000\0", 136, 12, "ascii");
    header.write("        ", 148, 8, "ascii");
    header.write("0", 156, 1, "ascii");
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    let checksum = 0;
    for (const byte of header) checksum += byte;
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
    chunks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  writeFileSync(archivePath, Buffer.concat(chunks));
}

function mockObservation(profile: AiHostProfile): AiHostDockerObservation {
  const container = (
    serviceKey: keyof typeof AI_HOST_SERVICES,
    imageReference: string,
  ): Record<string, unknown> => {
    const service = AI_HOST_SERVICES[serviceKey];
    const config = profile.config.services[serviceKey];
    const rawEntrypoint = config["entrypoint"];
    const rawCommand = config["command"];
    const asStrings = (value: unknown): string[] =>
      typeof value === "string"
        ? [value]
        : isUnknownArray(value)
          ? value.filter((item): item is string => typeof item === "string")
          : [];
    const entrypoint = asStrings(rawEntrypoint);
    const command = asStrings(rawCommand);
    const envRecord = isRecord(config["environment"]) ? config["environment"] : {};
    const revision =
      serviceKey === "mineru" ? profile.models.mineru.revision : profile.models.reranker.revision;
    return {
      State: { Running: true },
      Image: IMAGE_ID,
      Config: {
        Image: imageReference,
        Labels: {
          "gemastik.repository": "gemastik2026/gemastik",
          "gemastik.installationId": INSTALLATION_ID,
          "gemastik.ownership": "project-exclusive",
          "gemastik.consumers": "both",
          "gemastik.role": service.role,
        },
        Entrypoint: entrypoint.slice(0, 1),
        Cmd: [...entrypoint.slice(1), ...command],
        Env: [
          ...Object.entries(envRecord).map(([key, value]) => `${key}=${String(value)}`),
          "PATH=/opt/mineru-packages/bin:/usr/bin",
        ],
      },
      Mounts: [
        {
          Type: "bind",
          Source: `/home/faishal/.gemastik/cache/models/model/snapshots/${revision}`,
          Destination: service.modelTarget,
          RW: false,
        },
      ],
    };
  };
  return {
    containers: {
      mineru: container("mineru", IMAGE_REFERENCE),
      reranker: container("reranker", IMAGE_REFERENCE),
    },
    imageByReference: { Id: IMAGE_ID, RepoTags: [IMAGE_REFERENCE] },
    imageById: { Id: IMAGE_ID, RepoTags: [IMAGE_REFERENCE] },
  };
}

function expectedImageFileHashes(profile: AiHostProfile): Record<string, string> {
  const mineruFile =
    profile.scripts.find(
      (entry) => entry.path === "systems/ai-plane/mineru/inference_supervisor.py",
    )?.sha256 ?? "";
  return {
    "/opt/gemastik/inference_supervisor.py": mineruFile,
    "/opt/gemastik/inference_health.py":
      profile.scripts.find((entry) => entry.path === "systems/ai-plane/mineru/inference_health.py")
        ?.sha256 ?? "",
    "/opt/gemastik/mineru_gpu_check.py":
      profile.scripts.find((entry) => entry.path === "systems/ai-plane/mineru/mineru_gpu_check.py")
        ?.sha256 ?? "",
    "/etc/mineru/mineru-api.json": profile.config.mineruApiJsonSha256,
  };
}

void test("manifest AI host memverifikasi image, container, dan berkas terhadap profil kandidat", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-ai-host-"));
  try {
    const sourceRoot = path.join(root, "source");
    createFixture(sourceRoot);
    const profile = computeAiHostProfile(sourceRoot);
    const observation = mockObservation(profile);
    const manifest = generateAiHostManifest({
      sourceRoot,
      installationId: INSTALLATION_ID,
      imageReference: IMAGE_REFERENCE,
      observation,
      imageFileHashes: expectedImageFileHashes(profile),
      now: () => new Date("2027-01-01T00:00:00Z"),
    });
    assert.equal(manifest.compatibility.profileKey, aiHostProfileKey(profile));
    assert.equal(manifest.image.imageId, IMAGE_ID);
    const manifestPath = path.join(root, "config", "ai-host-manifest.json");
    writeAiHostManifest(manifestPath, manifest);
    const verified = loadVerifiedAiHostManifest({ manifestPath, observation });
    assert.equal(verified.ok, true, verified.errors.join("; "));
    const reuse = resolvePreviewHostAiReuse({ manifestPath, sourceRoot, observation });
    assert.equal(reuse.ok, true, reuse.reason);
    assert.equal(reuse.mode, "host");
    assert.equal(reuse.profileKey, manifest.compatibility.profileKey);
    assert.equal(reuse.hostProfileKey, manifest.compatibility.profileKey);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("manifest AI host menolak image, label, argumen, env, dan mount yang tidak cocok", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-ai-host-"));
  try {
    const sourceRoot = path.join(root, "source");
    createFixture(sourceRoot);
    const profile = computeAiHostProfile(sourceRoot);
    const baseObservation = mockObservation(profile);
    const manifest = generateAiHostManifest({
      sourceRoot,
      installationId: INSTALLATION_ID,
      imageReference: IMAGE_REFERENCE,
      observation: baseObservation,
      imageFileHashes: expectedImageFileHashes(profile),
    });
    const check = (
      mutate: (observation: AiHostDockerObservation) => void,
      pattern: RegExp,
    ): void => {
      const observation = structuredClone(baseObservation);
      mutate(observation);
      const result = validateAiHostManifest(manifest);
      assert.equal(result.ok, true);
      assert.ok(result.manifest);
      const verified = loadVerifiedAiHostManifest({
        manifestPath: path.join(root, "manifest.json"),
        observation,
      });
      assert.equal(verified.ok, false);
      assert.match(verified.errors.join("; "), pattern);
    };
    writeAiHostManifest(path.join(root, "manifest.json"), manifest);
    check((observation) => {
      record(observation.imageByReference)["Id"] = `sha256:${"d".repeat(64)}`;
    }, /image referensi/i);
    check((observation) => {
      record(observation.containers.mineru)["Image"] = `sha256:${"d".repeat(64)}`;
    }, /Image container/);
    check((observation) => {
      const container = record(observation.containers.mineru);
      const config = record(container["Config"]);
      const labels = record(config["Labels"]);
      labels["gemastik.role"] = "ai-host-lain";
    }, /Label gemastik\.role/);
    check((observation) => {
      const container = record(observation.containers.reranker);
      const config = record(container["Config"]);
      config["Cmd"] = ["/opt/gemastik/inference_supervisor.py", "--extra"];
    }, /Argumen layanan reranker/);
    check((observation) => {
      const container = record(observation.containers.mineru);
      const config = record(container["Config"]);
      const env = unknownArray(config["Env"]);
      config["Env"] = env.map((entry) =>
        typeof entry === "string" && entry.startsWith("MINERU_CONFIG=")
          ? "MINERU_CONFIG=/tmp/lain.json"
          : entry,
      );
    }, /Environment MINERU_CONFIG/);
    check((observation) => {
      const container = record(observation.containers.mineru);
      const mounts = unknownArray(container["Mounts"]);
      record(mounts[0])["Source"] = "/home/faishal/.gemastik/cache/models/model/snapshots/0".repeat(
        2,
      );
    }, /Revisi model layanan mineru/);
    check((observation) => {
      const container = record(observation.containers.reranker);
      const mounts = unknownArray(container["Mounts"]);
      record(mounts[0])["RW"] = true;
    }, /wajib read-only/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("pembuatan manifest menolak image yang isinya atau konfigurasinya tidak cocok", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-ai-host-"));
  try {
    const sourceRoot = path.join(root, "source");
    createFixture(sourceRoot);
    const profile = computeAiHostProfile(sourceRoot);
    const observation = mockObservation(profile);
    assert.throws(
      () =>
        generateAiHostManifest({
          sourceRoot,
          installationId: INSTALLATION_ID,
          imageReference: IMAGE_REFERENCE,
          observation,
          imageFileHashes: {
            ...expectedImageFileHashes(profile),
            "/opt/gemastik/mineru_gpu_check.py": "0".repeat(64),
          },
        }),
      /Isi berkas image AI host tidak cocok/,
    );
    const changed = structuredClone(observation);
    const config = record(record(changed.containers.mineru)["Config"]);
    const labels = record(config["Labels"]);
    labels["gemastik.installationId"] = "instalasi-lain";
    assert.throws(
      () =>
        generateAiHostManifest({
          sourceRoot,
          installationId: INSTALLATION_ID,
          imageReference: IMAGE_REFERENCE,
          observation: changed,
          imageFileHashes: expectedImageFileHashes(profile),
        }),
      /tidak cocok dengan profil kandidat/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("manifest rusak atau tanpa image terverifikasi ditolak dan tidak memakai host", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-ai-host-"));
  try {
    const sourceRoot = path.join(root, "source");
    createFixture(sourceRoot);
    const profile = computeAiHostProfile(sourceRoot);
    const observation = mockObservation(profile);
    const manifest = generateAiHostManifest({
      sourceRoot,
      installationId: INSTALLATION_ID,
      imageReference: IMAGE_REFERENCE,
      observation,
      imageFileHashes: expectedImageFileHashes(profile),
    });
    const badKey = {
      ...manifest,
      compatibility: { ...manifest.compatibility, profileKey: "0".repeat(64) },
    };
    assert.equal(validateAiHostManifest(badKey).ok, false);
    const badFiles = {
      ...manifest,
      image: {
        ...manifest.image,
        verifiedFiles: manifest.image.verifiedFiles.map((entry, index) =>
          index === 0 ? { ...entry, sha256: "0".repeat(64) } : entry,
        ),
      },
    };
    assert.equal(validateAiHostManifest(badFiles).ok, false);
    const missing = resolvePreviewHostAiReuse({
      manifestPath: path.join(root, "tidak-ada.json"),
      sourceRoot,
      observation,
    });
    assert.equal(missing.ok, false);
    assert.match(missing.reason ?? "", /tidak ditemukan/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("perubahan skrip, konfigurasi, dependensi, atau model kandidat menolak reuse host", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-ai-host-"));
  try {
    const sourceRoot = path.join(root, "source");
    createFixture(sourceRoot);
    const profile = computeAiHostProfile(sourceRoot);
    const observation = mockObservation(profile);
    const manifest = generateAiHostManifest({
      sourceRoot,
      installationId: INSTALLATION_ID,
      imageReference: IMAGE_REFERENCE,
      observation,
      imageFileHashes: expectedImageFileHashes(profile),
    });
    const manifestPath = path.join(root, "manifest.json");
    writeAiHostManifest(manifestPath, manifest);
    const manifestBefore = readFileSync(manifestPath, "utf8");
    const variants: Array<{ name: string; apply: () => void; undo: () => void; pattern: RegExp }> =
      [
        {
          name: "skrip",
          apply: () => {
            write(sourceRoot, AI_HOST_SCRIPT_FILES[0], "print('supervisor v2')\n");
          },
          undo: () => {
            write(sourceRoot, AI_HOST_SCRIPT_FILES[0], "print('supervisor v1')\n");
          },
          pattern: /berbeda dari manifest/,
        },
        {
          name: "konfigurasi",
          apply: () => {
            write(sourceRoot, AI_HOST_MINERU_CONFIG_FILE, '{"model":{"small_backend":"vlm"}}\n');
          },
          undo: () => {
            write(sourceRoot, AI_HOST_MINERU_CONFIG_FILE, '{"model":{"small_backend":"torch"}}\n');
          },
          pattern: /berbeda dari manifest/,
        },
        {
          name: "dependensi",
          apply: () => {
            write(sourceRoot, AI_HOST_REQUIREMENTS_FILE, "a==2\n");
          },
          undo: () => {
            write(sourceRoot, AI_HOST_REQUIREMENTS_FILE, "a==1\n");
          },
          pattern: /berbeda dari manifest/,
        },
        {
          name: "model",
          apply: () => {
            const lockPath = path.join(sourceRoot, ...AI_HOST_MODEL_LOCK_FILE.split("/"));
            const lock = readRecordFile(lockPath);
            record(lock["mineru"])["opendatalab/MinerU-4_models_torch"] = "9".repeat(40);
            writeFileSync(lockPath, JSON.stringify(lock) + "\n", "utf8");
          },
          undo: () => {
            const lockPath = path.join(sourceRoot, ...AI_HOST_MODEL_LOCK_FILE.split("/"));
            const lock = readRecordFile(lockPath);
            record(lock["mineru"])["opendatalab/MinerU-4_models_torch"] = "e".repeat(40);
            writeFileSync(lockPath, JSON.stringify(lock) + "\n", "utf8");
          },
          pattern: /berbeda dari manifest/,
        },
      ];
    for (const variant of variants) {
      variant.apply();
      const result = resolvePreviewHostAiReuse({ manifestPath, sourceRoot, observation });
      assert.equal(result.ok, false, variant.name);
      assert.equal(result.mode, "isolated-candidate", variant.name);
      assert.equal(result.hostProfileKey, manifest.compatibility.profileKey, variant.name);
      assert.match(result.profileKey ?? "", /^[0-9a-f]{64}$/, variant.name);
      assert.notEqual(result.profileKey, manifest.compatibility.profileKey, variant.name);
      assert.match(result.reason ?? "", variant.pattern, variant.name);
      variant.undo();
    }
    assert.equal(readFileSync(manifestPath, "utf8"), manifestBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("arsip source kandidat diekstrak terbatas dan dibandingkan dengan manifest host", () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-ai-host-archive-"));
  try {
    const sourceRoot = path.join(root, "source");
    createFixture(sourceRoot);
    const profile = computeAiHostProfile(sourceRoot);
    const observation = mockObservation(profile);
    const manifest = generateAiHostManifest({
      sourceRoot,
      installationId: INSTALLATION_ID,
      imageReference: IMAGE_REFERENCE,
      observation,
      imageFileHashes: expectedImageFileHashes(profile),
    });
    const manifestPath = path.join(root, "manifest.json");
    writeAiHostManifest(manifestPath, manifest);
    const archivePath = path.join(root, "source.tar");
    writeSourceTar(sourceRoot, archivePath);
    const ok = resolvePreviewHostAiFromArchive({
      manifestPath,
      archivePath,
      workspaceDir: path.join(root, "workspace"),
      observation,
    });
    assert.equal(ok.ok, true, ok.reason);
    assert.equal(ok.mode, "host");
    const bad = resolvePreviewHostAiFromArchive({
      manifestPath: path.join(root, "tidak-ada.json"),
      archivePath,
      workspaceDir: path.join(root, "workspace2"),
      observation,
    });
    assert.equal(bad.ok, false);
    assert.match(bad.reason ?? "", /tidak ditemukan/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
