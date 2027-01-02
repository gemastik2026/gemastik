import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import { createPreviewRuntimeAdapter } from "./preview-host-adapter.ts";
import { loadPreviewHostLauncherConfig } from "./preview-runtime-adapter.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import { acquireHostLock } from "./runtime.ts";
import {
  buildPreviewQemuArgs,
  buildPreviewVmSpec,
  createIsolatedPreviewRuntimeAdapter,
  probeProxyIdentity,
  validatePreviewHostLauncherConfig,
  validatePreviewVmSpec,
} from "./preview-runtime-adapter.ts";
import type {
  IsolatedPreviewRuntimeOptions,
  PreviewHostLauncherConfig,
  PreviewProcessController,
  PreviewRuntimeProbes,
} from "./preview-runtime-adapter.ts";
import { sha256File } from "./util.ts";

const CONTRACT = loadPreviewContract(
  fileURLToPath(
    new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
  ),
);
const REPO = "gemastik2026/gemastik";
const REPO_ID = 1279226035;
const SHA = "a".repeat(40);
const BASE = "d".repeat(40);
const QEMU_CONTENT = "qemu-binary-uji";
const GUEST_CONTENT = "preview-guest-image-uji";

interface FakeProcessController extends PreviewProcessController {
  spawned: Array<{ command: string; args: readonly string[]; pid: number }>;
  stopped: number[];
  alive: Set<number>;
}

function fakeProcessController(): FakeProcessController {
  const spawned: Array<{ command: string; args: readonly string[]; pid: number }> = [];
  const stopped: number[] = [];
  const alive = new Set<number>();
  let nextPid = 5000;
  return {
    spawned,
    stopped,
    alive,
    spawn(input) {
      const pid = nextPid;
      nextPid += 1;
      spawned.push({ command: input.command, args: input.args, pid });
      alive.add(pid);
      return Promise.resolve({ pid });
    },
    stop(pid) {
      stopped.push(pid);
      alive.delete(pid);
      return Promise.resolve(true);
    },
    isAlive(pid) {
      return alive.has(pid);
    },
  };
}

function setup(
  options: {
    probes?: PreviewRuntimeProbes;
    qemuSha256?: string;
    resolveHostAi?: IsolatedPreviewRuntimeOptions["resolveHostAi"];
    candidateAiRuntime?: IsolatedPreviewRuntimeOptions["candidateAiRuntime"];
    startAiGateway?: IsolatedPreviewRuntimeOptions["startAiGateway"];
  } = {},
): {
  root: string;
  stateRoot: string;
  queue: PreviewQueueStore;
  session: NonNullable<ReturnType<PreviewQueueStore["getActiveSession"]>>;
  config: PreviewHostLauncherConfig;
  processController: FakeProcessController;
  adapter: ReturnType<typeof createIsolatedPreviewRuntimeAdapter>;
  close: () => void;
} {
  const root = mkdtempSync(path.join(tmpdir(), "preview-runtime-adapter-"));
  const stateRoot = path.join(root, "state");
  mkdirSync(stateRoot, { recursive: true });
  const egressConfigDir = path.join(root, "config");
  mkdirSync(egressConfigDir, { recursive: true });
  writeFileSync(
    path.join(egressConfigDir, "preview-egress-allowlist.json"),
    JSON.stringify({ schemaVersion: 1, allow: [{ host: "registry.npmjs.org", port: 443 }] }),
    "utf8",
  );
  const qemuBinary = path.join(root, "qemu-system-x86_64");
  const guestImage = path.join(root, "guest.qcow2");
  writeFileSync(qemuBinary, QEMU_CONTENT, "utf8");
  writeFileSync(guestImage, GUEST_CONTENT, "utf8");
  const config = validatePreviewHostLauncherConfig({
    schemaVersion: 1,
    stateRoot,
    workRoot: path.join(root, "previews"),
    qemuBinary,
    qemuBinarySha256: options.qemuSha256 ?? sha256File(qemuBinary),
    guestImage,
    guestImageSha256: sha256File(guestImage),
    qemuImgBinary: path.join(root, "qemu-img"),
    privateChannelSocketDir: path.join(root, "sockets"),
    platformChannelName: "preview-platform-http",
    ppidChannelName: "preview-ppid-http",
    aiChannelName: "preview-ai-http",
    platformTarget: "http://127.0.0.1:19190",
    ppidTarget: "http://127.0.0.1:19191",
    platformHealthUrl: "http://127.0.0.1:19190/api/health",
    ppidHealthUrl: "http://127.0.0.1:19191/api/health",
    aiOllamaBaseUrl: "http://127.0.0.1:11434",
    aiRerankBaseUrl: "http://127.0.0.1:8001",
    aiMineruBaseUrl: "http://127.0.0.1:8000",
    aiAllowedModels: ["gemma4:26b", "bge-m3:latest", "BAAI/bge-reranker-v2-m3"],
    aiRequestTimeoutMs: 30_000,
    readinessTimeoutMs: 50,
    probeIntervalMs: 10,
    processStopGraceMs: 50,
  });
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot, now: () => clock.value });
  queue.subscribePreview({
    repositoryId: REPO_ID,
    repository: REPO,
    prNumber: 142,
    headSha: SHA,
    baseSha: BASE,
    targetBranch: "staging",
    headRepositoryId: REPO_ID,
    headRepository: REPO,
    isFork: false,
    actorId: 141229114,
    actorLogin: "owner",
    source: "label",
    now: clock.value,
  });
  for (const check of CONTRACT.requiredChecks) {
    queue.recordValidationCheck({
      repositoryId: REPO_ID,
      prNumber: 142,
      headSha: SHA,
      checkName: check.name,
      passed: true,
      requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
      now: clock.value,
    });
  }
  const session = queue.reserveSession({
    kind: "preview",
    repositoryId: REPO_ID,
    repository: REPO,
    prNumber: 142,
    candidateSha: SHA,
    baseSha: BASE,
    owner: "preview:142",
    hostLockOwner: "preview:142",
    hostLockRunKey: "preview-142",
    now: clock.value,
  });
  acquireHostLock({
    stateRoot,
    runKey: session.hostLockRunKey,
    owner: session.hostLockOwner,
    ttlMs: 60_000,
    now: () => clock.value,
  });
  const processController = fakeProcessController();
  const probes: PreviewRuntimeProbes = options.probes ?? {
    check: () =>
      Promise.resolve({
        platformHealthy: true,
        ppidHealthy: true,
        ingressIdentityVerified: true,
      }),
  };
  const adapter = createIsolatedPreviewRuntimeAdapter({
    config,
    now: () => clock.value,
    processController,
    probes,
    startChannelBridge: ({ listenUrl }) =>
      Promise.resolve({ target: listenUrl, close: () => Promise.resolve() }),
    startAiGateway:
      options.startAiGateway ?? (() => Promise.resolve({ close: () => Promise.resolve() })),
    resolveHostAi:
      options.resolveHostAi ??
      (() => Promise.resolve({ ok: true, mode: "host", profileKey: "a".repeat(64) })),
    ...(options.candidateAiRuntime !== undefined
      ? { candidateAiRuntime: options.candidateAiRuntime }
      : {}),
    startEgressControl: ({ sealFile }) => {
      writeFileSync(sealFile, "sealed\\n", "utf8");
      return Promise.resolve({ seal: () => Promise.resolve(), close: () => Promise.resolve() });
    },
    sourceProvider: ({ workspaceDir }) => {
      const archivePath = path.join(workspaceDir, "source.tar");
      writeFileSync(archivePath, "source-uji", "utf8");
      return Promise.resolve({ archivePath, cleanup: () => Promise.resolve() });
    },
    createSeedDisk: ({ workspaceDir }) => {
      const seedPath = path.join(workspaceDir, "seed.raw");
      writeFileSync(seedPath, "seed-uji", "utf8");
      return Promise.resolve({
        contentDir: workspaceDir,
        manifest: {
          schemaVersion: 1,
          repository: REPO,
          repositoryId: REPO_ID,
          prNumber: 142,
          sessionId: 1,
          generation: 1,
          candidateSha: SHA,
          baseSha: BASE,
          files: [],
        },
        manifestSha256: "a".repeat(64),
        seedPath,
        seedSha256: sha256File(seedPath),
        sizeBytes: 8,
      });
    },
    createOverlay: ({ overlayPath }) => {
      mkdirSync(path.dirname(overlayPath), { recursive: true });
      writeFileSync(overlayPath, "overlay", "utf8");
      return Promise.resolve();
    },
    sleep: (ms) => {
      clock.value = new Date(clock.value.getTime() + ms);
      return Promise.resolve();
    },
  });
  return {
    root,
    stateRoot,
    queue,
    session,
    config,
    processController,
    adapter,
    close: () => {
      queue.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

void test("konfigurasi launcher preview ketat dan menolak kanal JIT atau path relatif", () => {
  const ctx = setup();
  try {
    assert.throws(
      () =>
        validatePreviewHostLauncherConfig({
          ...ctx.config,
          workRoot: "relatif",
        }),
      /absolut/,
    );
    assert.throws(
      () =>
        validatePreviewHostLauncherConfig({
          ...ctx.config,
          platformChannelName: "gemastik-jit",
        }),
      /kanal HTTP/,
    );
    assert.throws(
      () =>
        validatePreviewHostLauncherConfig({
          ...ctx.config,
          aiOllamaBaseUrl: "http://10.0.0.2:11434",
        }),
      /loopback/,
    );
    assert.throws(
      () =>
        validatePreviewHostLauncherConfig({
          ...ctx.config,
          platformTarget: "https://publik.example.com",
        }),
      /kanal privat/,
    );
    assert.throws(
      () =>
        validatePreviewHostLauncherConfig({
          ...ctx.config,
          aiHostManifest: "relatif/ai-host-manifest.json",
        }),
      /absolut/,
    );
  } finally {
    ctx.close();
  }
});

void test("spesifikasi VM preview dan argumen QEMU mempertahankan isolasi serta kanal HTTP privat", () => {
  const ctx = setup();
  try {
    const spec = buildPreviewVmSpec({
      config: ctx.config,
      contract: CONTRACT,
      session: ctx.session,
    });
    assert.equal(validatePreviewVmSpec(spec).ok, true);
    assert.equal(spec.kind, "preview-vm");
    assert.equal(spec.privileged, false);
    assert.equal(spec.dockerSocket, false);
    assert.equal(spec.jitChannel, false);
    assert.equal(spec.network.hostNetwork, false);
    assert.equal(spec.network.productionLan, false);
    assert.equal(spec.network.egress, "restricted");
    assert.deepEqual(spec.hostMounts, []);
    assert.deepEqual(spec.cacheMounts, []);
    assert.equal(validatePreviewVmSpec({ ...spec, privileged: true }).ok, false);
    assert.equal(
      validatePreviewVmSpec({ ...spec, network: { ...spec.network, hostNetwork: true } }).ok,
      false,
    );
    const args = buildPreviewQemuArgs({
      config: ctx.config,
      spec,
      seedManifestSha256: "b".repeat(64),
    });
    const joined = args.join(" ");
    assert.match(joined, /serial=gemastik-seed/);
    assert.match(joined, /preview-manifest-sha256,string=b{64}/);
    assert.doesNotMatch(joined, /file=.*guest\.qcow2.*if=virtio/);
    assert.match(joined, /-machine q35,accel=kvm/);
    assert.match(
      joined,
      /-netdev user,id=preview-net,restrict=on,ipv4=on,ipv6=off,guestfwd=tcp:10\.0\.2\.100:3128-cmd:/,
    );
    assert.match(joined, /-device virtio-net-pci,netdev=preview-net/);
    assert.match(joined, /preview-build-control/);
    assert.doesNotMatch(joined, /restrict=off/);
    assert.match(joined, /-sandbox on(?: |$)/);
    assert.match(joined, /-boot order=c/);
    assert.match(joined, /bootindex=0,serial=gemastik-root/);
    assert.doesNotMatch(joined, /vfio-pci/);
    assert.match(joined, /virtserialport,chardev=preview-platform,name=preview-platform-http/);
    assert.match(joined, /virtserialport,chardev=preview-ppid,name=preview-ppid-http/);
    assert.match(joined, /virtserialport,chardev=preview-ai,name=preview-ai-http/);
    assert.doesNotMatch(joined, /hostfwd|virtfs|9p|docker\.sock|gemastik-jit|gemastik-result/);
    assert.equal(spec.network.privateHttpChannel.platformSocketPath.endsWith(".sock"), true);
  } finally {
    ctx.close();
  }
});

void test("adapter runtime preview menjalankan QEMU terisolasi, memeriksa readiness, dan cleanup idempoten", async () => {
  const ctx = setup();
  try {
    const started = await ctx.adapter.start({
      session: ctx.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(ctx.stateRoot, "host.lock"),
        runKey: ctx.session.hostLockRunKey,
        owner: ctx.session.hostLockOwner,
        expiresAt: 0,
      },
    });
    assert.equal(started.ok, true, started.failureReason);
    assert.equal(started.platformHealthy, true);
    assert.equal(started.ppidHealthy, true);
    assert.equal(started.ingressIdentityVerified, true);
    assert.equal(started.platformTarget, "http://127.0.0.1:19190");
    assert.equal(started.ppidTarget, "http://127.0.0.1:19191");
    assert.equal(ctx.processController.spawned.length, 1);
    const spawned = ctx.processController.spawned[0];
    assert.ok(spawned);
    assert.equal(spawned.command, ctx.config.qemuBinary);
    assert.match(spawned.args.join(" "), /preview-platform-http/);
    assert.match(spawned.args.join(" "), /serial=gemastik-seed/);
    assert.match(spawned.args.join(" "), /preview-manifest-sha256/);
    const inspection = await ctx.adapter.inspect({ contract: CONTRACT, stateRoot: ctx.stateRoot });
    assert.equal(inspection.empty, false);
    assert.equal(inspection.liveProcesses.length, 1);
    const stopped = await ctx.adapter.stop({
      session: ctx.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(ctx.stateRoot, "host.lock"),
        runKey: ctx.session.hostLockRunKey,
        owner: ctx.session.hostLockOwner,
        expiresAt: 0,
      },
    });
    assert.equal(stopped.ok, true);
    assert.equal(stopped.verifiedEmpty, true);
    assert.equal(ctx.processController.stopped.includes(spawned.pid), true);
    const after = await ctx.adapter.inspect({ contract: CONTRACT, stateRoot: ctx.stateRoot });
    assert.equal(after.empty, true);
    assert.equal(after.residualResources.length, 0);
    const stoppedAgain = await ctx.adapter.stop({
      session: ctx.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(ctx.stateRoot, "host.lock"),
        runKey: ctx.session.hostLockRunKey,
        owner: ctx.session.hostLockOwner,
        expiresAt: 0,
      },
    });
    assert.equal(stoppedAgain.ok, true);
    assert.equal(stoppedAgain.verifiedEmpty, true);
  } finally {
    ctx.close();
  }
});

void test("loader konfigurasi launcher dan adapter host memakai path state yang cocok", async () => {
  const exampleFile = fileURLToPath(
    new URL("../../infra/ephemeral-staging/config/preview-launcher.example.json", import.meta.url),
  );
  const example = loadPreviewHostLauncherConfig(exampleFile);
  assert.equal(example.schemaVersion, 1);
  assert.equal(example.platformChannelName, "preview-platform-http");
  const ctx = setup();
  try {
    const launcherFile = path.join(ctx.root, "launcher.json");
    writeFileSync(launcherFile, JSON.stringify(ctx.config), "utf8");
    const previous = process.env["GEMASTIK_PREVIEW_LAUNCHER_CONFIG"];
    process.env["GEMASTIK_PREVIEW_LAUNCHER_CONFIG"] = launcherFile;
    try {
      const adapter = createPreviewRuntimeAdapter({
        config: { stateRoot: ctx.stateRoot },
      });
      const inspection = await adapter.inspect({ contract: CONTRACT, stateRoot: ctx.stateRoot });
      assert.equal(inspection.empty, true);
      const mismatch = createPreviewRuntimeAdapter({
        config: { stateRoot: path.join(ctx.root, "lain") },
      });
      const failed = await mismatch.start({
        session: ctx.session,
        contract: CONTRACT,
        hostLock: {
          lockFile: path.join(ctx.stateRoot, "host.lock"),
          runKey: ctx.session.hostLockRunKey,
          owner: ctx.session.hostLockOwner,
          expiresAt: 0,
        },
      });
      assert.equal(failed.ok, false);
      assert.match(failed.failureReason ?? "", /tidak ditemukan|tidak cocok|tidak valid/);
    } finally {
      if (previous === undefined) delete process.env["GEMASTIK_PREVIEW_LAUNCHER_CONFIG"];
      else process.env["GEMASTIK_PREVIEW_LAUNCHER_CONFIG"] = previous;
    }
  } finally {
    ctx.close();
  }
});

void test("adapter gagal tertutup untuk digest salah, probe gagal, dan kunci host tidak cocok", async () => {
  const wrongDigest = setup({ qemuSha256: "0".repeat(64) });
  try {
    const result = await wrongDigest.adapter.start({
      session: wrongDigest.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(wrongDigest.stateRoot, "host.lock"),
        runKey: wrongDigest.session.hostLockRunKey,
        owner: wrongDigest.session.hostLockOwner,
        expiresAt: 0,
      },
    });
    assert.equal(result.ok, false);
    assert.match(result.failureReason ?? "", /Digest binary QEMU/);
    assert.equal(wrongDigest.processController.spawned.length, 0);
  } finally {
    wrongDigest.close();
  }
  const failingProbe = setup({
    probes: {
      check: () =>
        Promise.resolve({
          platformHealthy: true,
          ppidHealthy: false,
          ingressIdentityVerified: false,
        }),
    },
  });
  try {
    const result = await failingProbe.adapter.start({
      session: failingProbe.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(failingProbe.stateRoot, "host.lock"),
        runKey: failingProbe.session.hostLockRunKey,
        owner: failingProbe.session.hostLockOwner,
        expiresAt: 0,
      },
    });
    assert.equal(result.ok, false);
    assert.match(result.failureReason ?? "", /Readiness preview gagal/);
    assert.equal(failingProbe.processController.stopped.length, 1);
    assert.equal(
      existsSync(
        path.join(
          failingProbe.config.workRoot,
          `gemastik-preview-142-${String(failingProbe.session.generation)}-${SHA.slice(0, 8)}`,
        ),
      ),
      false,
    );
    const wrongOwner = await failingProbe.adapter.start({
      session: failingProbe.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(failingProbe.stateRoot, "host.lock"),
        runKey: failingProbe.session.hostLockRunKey,
        owner: "preview:lain",
        expiresAt: 0,
      },
    });
    assert.equal(wrongOwner.ok, false);
    assert.match(wrongOwner.failureReason ?? "", /kunci host/i);
  } finally {
    failingProbe.close();
  }
});

void test("adapter menolak preview sebelum QEMU bila cocok layanan AI host gagal", async () => {
  let seenManifestPath = "";
  const ctx = setup({
    resolveHostAi: ({ manifestPath }) => {
      seenManifestPath = manifestPath;
      return Promise.resolve({
        ok: false,
        reason: "Kandidat AI berbeda dari manifest layanan AI host",
      });
    },
  });
  try {
    const result = await ctx.adapter.start({
      session: ctx.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(ctx.stateRoot, "host.lock"),
        runKey: ctx.session.hostLockRunKey,
        owner: ctx.session.hostLockOwner,
        expiresAt: 0,
      },
    });
    assert.equal(result.ok, false);
    assert.match(result.failureReason ?? "", /berbeda dari manifest layanan AI host/);
    assert.equal(
      seenManifestPath,
      path.join(path.dirname(ctx.stateRoot), "config", "ai-host-manifest.json"),
    );
    assert.equal(ctx.processController.spawned.length, 0);
    const inspection = await ctx.adapter.inspect({ contract: CONTRACT, stateRoot: ctx.stateRoot });
    assert.equal(inspection.empty, true);
  } finally {
    ctx.close();
  }
});

void test("mismatch tanpa provider runtime AI kandidat tetap gagal tertutup sebelum QEMU", async () => {
  const ctx = setup({
    resolveHostAi: () =>
      Promise.resolve({
        ok: false,
        mode: "isolated-candidate",
        profileKey: "b".repeat(64),
        hostProfileKey: "a".repeat(64),
        reason: "Kandidat AI berbeda dari manifest layanan AI host",
      }),
  });
  try {
    const result = await ctx.adapter.start({
      session: ctx.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(ctx.stateRoot, "host.lock"),
        runKey: ctx.session.hostLockRunKey,
        owner: ctx.session.hostLockOwner,
        expiresAt: 0,
      },
    });
    assert.equal(result.ok, false);
    assert.match(result.failureReason ?? "", /berbeda dari manifest layanan AI host/);
    assert.equal(ctx.processController.spawned.length, 0);
    const inspection = await ctx.adapter.inspect({ contract: CONTRACT, stateRoot: ctx.stateRoot });
    assert.equal(inspection.empty, true);
  } finally {
    ctx.close();
  }
});

void test("runtime AI kandidat terisolasi dijalankan lewat gateway dan dibersihkan bersama sesi", async () => {
  const candidateProfileKey = "b".repeat(64);
  const hostProfileKey = "a".repeat(64);
  const seenRequests: Array<Record<string, unknown>> = [];
  let candidateClosed = 0;
  const gatewayConfigs: Array<
    Parameters<NonNullable<IsolatedPreviewRuntimeOptions["startAiGateway"]>>[0]
  > = [];
  let gatewayClosed = 0;
  const ctx = setup({
    resolveHostAi: () =>
      Promise.resolve({
        ok: false,
        mode: "isolated-candidate",
        profileKey: candidateProfileKey,
        hostProfileKey,
        reason: "Kandidat AI berbeda dari manifest layanan AI host",
      }),
    candidateAiRuntime: {
      start(request) {
        seenRequests.push({ ...request });
        return Promise.resolve({
          rerankBaseUrl: "http://127.0.0.1:28001",
          mineruBaseUrl: "http://127.0.0.1:28000",
          close() {
            candidateClosed += 1;
            return Promise.resolve();
          },
        });
      },
    },
    startAiGateway: (config) => {
      gatewayConfigs.push(config);
      return Promise.resolve({
        close() {
          gatewayClosed += 1;
          return Promise.resolve();
        },
      });
    },
  });
  try {
    const started = await ctx.adapter.start({
      session: ctx.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(ctx.stateRoot, "host.lock"),
        runKey: ctx.session.hostLockRunKey,
        owner: ctx.session.hostLockOwner,
        expiresAt: 0,
      },
    });
    assert.equal(started.ok, true, started.failureReason);
    assert.equal(seenRequests.length, 1);
    const request = seenRequests[0];
    assert.ok(request);
    assert.equal(request["sessionId"], ctx.session.id);
    assert.equal(request["generation"], ctx.session.generation);
    assert.equal(request["repositoryId"], ctx.session.repositoryId);
    assert.equal(request["prNumber"], 142);
    assert.equal(request["candidateSha"], SHA);
    assert.equal(request["candidateProfileKey"], candidateProfileKey);
    assert.equal(request["hostProfileKey"], hostProfileKey);
    assert.equal(
      request["workspaceDir"],
      path.join(
        ctx.config.workRoot,
        `gemastik-preview-142-${String(ctx.session.generation)}-${SHA.slice(0, 8)}`,
        "candidate-ai",
      ),
    );
    assert.equal(typeof request["sourceArchivePath"], "string");
    assert.deepEqual(Object.keys(request).sort(), [
      "candidateProfileKey",
      "candidateSha",
      "generation",
      "hostProfileKey",
      "prNumber",
      "repositoryId",
      "sessionId",
      "sourceArchivePath",
      "workspaceDir",
    ]);
    assert.equal(gatewayConfigs.length, 1);
    const gatewayConfig = gatewayConfigs[0];
    assert.ok(gatewayConfig);
    assert.equal(gatewayConfig.ollamaBaseUrl, ctx.config.aiOllamaBaseUrl);
    assert.equal(gatewayConfig.rerankBaseUrl, "http://127.0.0.1:28001");
    assert.equal(gatewayConfig.mineruBaseUrl, "http://127.0.0.1:28000");
    assert.equal(ctx.config.aiRerankBaseUrl, "http://127.0.0.1:8001");
    assert.equal(ctx.config.aiMineruBaseUrl, "http://127.0.0.1:8000");
    const stopped = await ctx.adapter.stop({
      session: ctx.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(ctx.stateRoot, "host.lock"),
        runKey: ctx.session.hostLockRunKey,
        owner: ctx.session.hostLockOwner,
        expiresAt: 0,
      },
    });
    assert.equal(stopped.ok, true, stopped.residue.join("; "));
    assert.equal(stopped.verifiedEmpty, true);
    assert.equal(candidateClosed, 1);
    assert.equal(gatewayClosed, 1);
    const inspection = await ctx.adapter.inspect({ contract: CONTRACT, stateRoot: ctx.stateRoot });
    assert.equal(inspection.empty, true);
  } finally {
    ctx.close();
  }
});

void test("jalur host normal tetap memakai layanan AI host tanpa runtime kandidat", async () => {
  let candidateStarted = false;
  const gatewayConfigs: Array<
    Parameters<NonNullable<IsolatedPreviewRuntimeOptions["startAiGateway"]>>[0]
  > = [];
  const ctx = setup({
    candidateAiRuntime: {
      start() {
        candidateStarted = true;
        return Promise.reject(new Error("runtime kandidat tidak boleh dipakai saat cocok"));
      },
    },
    startAiGateway: (config) => {
      gatewayConfigs.push(config);
      return Promise.resolve({ close: () => Promise.resolve() });
    },
  });
  try {
    const started = await ctx.adapter.start({
      session: ctx.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(ctx.stateRoot, "host.lock"),
        runKey: ctx.session.hostLockRunKey,
        owner: ctx.session.hostLockOwner,
        expiresAt: 0,
      },
    });
    assert.equal(started.ok, true, started.failureReason);
    assert.equal(candidateStarted, false);
    assert.equal(gatewayConfigs.length, 1);
    const gatewayConfig = gatewayConfigs[0];
    assert.ok(gatewayConfig);
    assert.equal(gatewayConfig.ollamaBaseUrl, ctx.config.aiOllamaBaseUrl);
    assert.equal(gatewayConfig.rerankBaseUrl, ctx.config.aiRerankBaseUrl);
    assert.equal(gatewayConfig.mineruBaseUrl, ctx.config.aiMineruBaseUrl);
    const stopped = await ctx.adapter.stop({
      session: ctx.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(ctx.stateRoot, "host.lock"),
        runKey: ctx.session.hostLockRunKey,
        owner: ctx.session.hostLockOwner,
        expiresAt: 0,
      },
    });
    assert.equal(stopped.ok, true, stopped.residue.join("; "));
  } finally {
    ctx.close();
  }
});

void test("handle runtime AI kandidat yang menunjuk layanan host ditolak dan dibersihkan", async () => {
  let candidateClosed = 0;
  let gatewayStarted = false;
  const ctx = setup({
    resolveHostAi: () =>
      Promise.resolve({
        ok: false,
        mode: "isolated-candidate",
        profileKey: "b".repeat(64),
        hostProfileKey: "a".repeat(64),
        reason: "Kandidat AI berbeda dari manifest layanan AI host",
      }),
    candidateAiRuntime: {
      start() {
        return Promise.resolve({
          rerankBaseUrl: "http://127.0.0.1:8001",
          mineruBaseUrl: "http://127.0.0.1:28000",
          close() {
            candidateClosed += 1;
            return Promise.resolve();
          },
        });
      },
    },
    startAiGateway: () => {
      gatewayStarted = true;
      return Promise.resolve({ close: () => Promise.resolve() });
    },
  });
  try {
    const result = await ctx.adapter.start({
      session: ctx.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(ctx.stateRoot, "host.lock"),
        runKey: ctx.session.hostLockRunKey,
        owner: ctx.session.hostLockOwner,
        expiresAt: 0,
      },
    });
    assert.equal(result.ok, false);
    assert.match(result.failureReason ?? "", /tidak boleh menunjuk layanan AI host/);
    assert.equal(candidateClosed, 1);
    assert.equal(gatewayStarted, false);
    assert.equal(ctx.processController.spawned.length, 0);
    const inspection = await ctx.adapter.inspect({ contract: CONTRACT, stateRoot: ctx.stateRoot });
    assert.equal(inspection.empty, true);
  } finally {
    ctx.close();
  }
});

void test("probe identitas preview mengirim Host dan x-forwarded-host yang cocok", async () => {
  let seenHost: string | undefined;
  let seenForwardedHost: string | undefined;
  const server = createServer((request, response) => {
    seenHost = request.headers.host;
    const forwarded = request.headers["x-forwarded-host"];
    seenForwardedHost = Array.isArray(forwarded) ? forwarded.join(", ") : forwarded;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ hostname: seenForwardedHost }));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    const identity = await probeProxyIdentity({
      hostname: "pr-142.preview.localhost",
      target: `http://127.0.0.1:${String(address.port)}`,
    });
    assert.equal(seenHost, "pr-142.preview.localhost");
    assert.equal(seenForwardedHost, "pr-142.preview.localhost");
    assert.deepEqual(identity, { hostname: "pr-142.preview.localhost" });
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
});

void test("probe yang melempar tetap dianggap belum siap sampai berhasil", async () => {
  let calls = 0;
  const ctx = setup({
    probes: {
      check: () => {
        calls += 1;
        if (calls === 1) return Promise.reject(new Error("timeout"));
        return Promise.resolve({
          platformHealthy: true,
          ppidHealthy: true,
          ingressIdentityVerified: true,
        });
      },
    },
  });
  try {
    const result = await ctx.adapter.start({
      session: ctx.session,
      contract: CONTRACT,
      hostLock: {
        lockFile: path.join(ctx.stateRoot, "host.lock"),
        runKey: ctx.session.hostLockRunKey,
        owner: ctx.session.hostLockOwner,
        expiresAt: 0,
      },
    });
    assert.equal(result.ok, true);
    assert.equal(calls, 2);
  } finally {
    ctx.close();
  }
});
