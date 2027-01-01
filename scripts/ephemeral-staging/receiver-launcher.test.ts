import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { BrokerError } from "./broker-request.ts";
import { validatePreviewEgressAllowlist } from "./preview-egress.ts";
import { buildJitReceiverVmSpec, verifyObservedReceiverVm } from "./isolation.ts";
import type { JitReceiverVmSpec } from "./isolation.ts";
import {
  RECEIVER_JIT_ACK_LINE,
  RECEIVER_JIT_PORT_NAME,
  RECEIVER_RESULT_PORT_NAME,
  buildReceiverQemuArgs,
  createReceiverLauncherAdapter,
  createUnixJitChannel,
  extractGithubActionsBlobHosts,
  validateReceiverLauncherConfig,
} from "./receiver-launcher.ts";
import type { ReceiverLauncherConfig, ReceiverLauncherDependencies } from "./receiver-launcher.ts";
import { isRecord } from "./util.ts";

const SECRET = "encoded-jit-config-rahasia-123";
const RUNNER_ID = 77;
const FIXED_TIME = new Date("2026-01-01T00:00:00Z");

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function parseJsonRecord(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("JSON bukan objek");
  return parsed;
}

async function withTempAsync<T>(
  prefix: string,
  callback: (root: string) => Promise<T>,
): Promise<T> {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  try {
    return await callback(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function withTemp<T>(prefix: string, callback: (root: string) => T): T {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  try {
    return callback(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function writeFixtureFile(file: string, content: string, mode: number): string {
  writeFileSync(file, content, "utf8");
  if (process.platform !== "win32") chmodSync(file, mode);
  return sha256(content);
}

function makeSpec(): JitReceiverVmSpec {
  return buildJitReceiverVmSpec({
    runId: "1001",
    runAttempt: "1",
    nonce: "5001-abcdef123456",
    allowedEgress: ["github.com"],
  });
}

interface Fixture {
  root: string;
  configRecord: Record<string, unknown>;
  config: ReceiverLauncherConfig;
  spec: JitReceiverVmSpec;
}

function makeFixture(root: string, overrides: Record<string, unknown> = {}): Fixture {
  const workRoot = path.join(root, "work");
  const cgroupRoot = path.join(root, "cgroup");
  mkdirSync(workRoot, { recursive: true });
  mkdirSync(cgroupRoot, { recursive: true });
  const guestImagePath = path.join(root, "guest.qcow2");
  const guestImageSha256 = writeFixtureFile(guestImagePath, "guest-image-fixture", 0o444);
  const qemuSystemPath = path.join(root, "qemu-system-x86_64");
  const qemuSystemSha256 = writeFixtureFile(qemuSystemPath, "qemu-system-fixture", 0o755);
  const qemuImgPath = path.join(root, "qemu-img");
  const qemuImgSha256 = writeFixtureFile(qemuImgPath, "qemu-img-fixture", 0o755);
  const egressAllowlistPath = path.join(root, "egress-allowlist.json");
  writeFixtureFile(
    egressAllowlistPath,
    JSON.stringify({
      schemaVersion: 1,
      allow: [
        { host: "api.github.com", port: 443 },
        { host: "*.actions.githubusercontent.com", port: 443 },
      ],
    }),
    0o444,
  );
  const configRecord: Record<string, unknown> = {
    schemaVersion: 1,
    workRoot,
    guestImagePath,
    guestImageSha256,
    qemuSystemPath,
    qemuSystemSha256,
    qemuImgPath,
    qemuImgSha256,
    kvmDevicePath: path.join(root, "kvm"),
    egressAllowlistPath,
    egressMetaCachePath: path.join(root, "github-meta-cache.json"),
    resultRelaySocket: path.join(root, "result.sock"),
    jitSocketRoot: path.join(root, "jit-sockets"),
    cgroupRoot,
    memoryMaxBytes: 512 * 1024 * 1024,
    pidsMax: 128,
    cpuQuotaMicros: 100_000,
    cpuPeriodMicros: 100_000,
    memoryMiB: 256,
    smp: 2,
    jitDeliveryTimeoutMs: 500,
    terminateTimeoutMs: 100,
    ...overrides,
  };
  return {
    root,
    configRecord,
    config: validateReceiverLauncherConfig(configRecord),
    spec: makeSpec(),
  };
}

class FakeProcess {
  readonly pid: number | undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  unrefed = false;
  readonly killSignals: Array<NodeJS.Signals | number | undefined> = [];
  private readonly spawnListeners: Array<() => void> = [];
  private readonly errorListeners: Array<(error: Error) => void> = [];
  private readonly exitListeners: Array<
    (code: number | null, signal: NodeJS.Signals | null) => void
  > = [];
  private readonly stderrListeners: Array<(text: string) => void> = [];

  constructor(pid: number | undefined) {
    this.pid = pid;
  }

  onceSpawn(listener: () => void): void {
    this.spawnListeners.push(listener);
  }

  onceError(listener: (error: Error) => void): void {
    this.errorListeners.push(listener);
  }

  onceExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void {
    if (this.exitCode !== null || this.signalCode !== null) {
      queueMicrotask(() => {
        listener(this.exitCode, this.signalCode);
      });
      return;
    }
    this.exitListeners.push(listener);
  }

  onStderr(listener: (text: string) => void): void {
    this.stderrListeners.push(listener);
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killSignals.push(signal);
    const nextSignal: NodeJS.Signals =
      typeof signal === "string"
        ? signal
        : signal === 15
          ? "SIGTERM"
          : signal === 9
            ? "SIGKILL"
            : "SIGTERM";
    this.signalCode = nextSignal;
    queueMicrotask(() => {
      for (const listener of this.exitListeners.splice(0)) listener(null, nextSignal);
    });
    return true;
  }

  unref(): void {
    this.unrefed = true;
  }

  emitSpawn(): void {
    for (const listener of this.spawnListeners.splice(0)) listener();
  }

  emitError(error: Error): void {
    for (const listener of this.errorListeners.splice(0)) listener(error);
  }

  emitExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.exitCode = code;
    this.signalCode = signal;
    for (const listener of this.exitListeners.splice(0)) listener(code, signal);
  }

  emitStderr(text: string): void {
    for (const listener of this.stderrListeners.splice(0)) listener(text);
  }
}

interface SpawnCall {
  command: string;
  args: readonly string[];
  options: {
    shell: false;
    detached: boolean;
    windowsHide: boolean;
    stdio: [string | number, string | number, string | number];
    env: NodeJS.ProcessEnv;
  };
}

interface HarnessOptions {
  failProbeKvm?: boolean;
  failProbeRelays?: boolean;
  failResourceProbe?: boolean;
  failDeliver?: boolean;
  failDeliverWithSecret?: boolean;
  qemuPid?: number;
  qemuExitCode?: number | null;
}

interface Harness {
  deps: ReceiverLauncherDependencies;
  spawnCalls: SpawnCall[];
  processes: FakeProcess[];
  events: string[];
  channels: Array<{
    socketPath: string;
    delivered: string[];
    closed: boolean;
    timeoutMs: number;
  }>;
  resource: {
    probes: number;
    creates: Array<{ config: ReceiverLauncherConfig; vmName: string }>;
    attaches: Array<{ cgroupPath: string; pid: number }>;
    releases: string[];
  };
}

function makeHarness(options: HarnessOptions = {}): Harness {
  const spawnCalls: SpawnCall[] = [];
  const processes: FakeProcess[] = [];
  const events: string[] = [];
  const channels: Harness["channels"] = [];
  const resource: Harness["resource"] = {
    probes: 0,
    creates: [],
    attaches: [],
    releases: [],
  };
  let nextPid = options.qemuPid ?? 2_147_400_000;
  const spawnImpl: NonNullable<ReceiverLauncherDependencies["spawn"]> = (
    command,
    args,
    spawnOptions,
  ) => {
    spawnCalls.push({
      command,
      args: [...args],
      options: {
        shell: spawnOptions.shell,
        detached: spawnOptions.detached,
        windowsHide: spawnOptions.windowsHide,
        stdio: [spawnOptions.stdio[0], spawnOptions.stdio[1], spawnOptions.stdio[2]],
        env: { ...spawnOptions.env },
      },
    });
    if (args[0] === "create") {
      events.push("qemu-img-spawn");
      const overlayPath = args[args.length - 1] ?? "";
      const proc = new FakeProcess(nextPid);
      if (options.qemuPid === undefined) nextPid += 1;
      processes.push(proc);
      queueMicrotask(() => {
        if (overlayPath) writeFileSync(overlayPath, "overlay-fixture", { flag: "wx" });
        proc.emitSpawn();
        proc.emitExit(0, null);
      });
      return proc;
    }
    events.push("qemu-spawn");
    const proc = new FakeProcess(options.qemuPid ?? nextPid);
    processes.push(proc);
    queueMicrotask(() => {
      proc.emitSpawn();
      if (options.qemuExitCode !== undefined && options.qemuExitCode !== null) {
        proc.emitExit(options.qemuExitCode, null);
      }
    });
    return proc;
  };
  const deps: ReceiverLauncherDependencies = {
    spawn: spawnImpl,
    probeKvm: () => {
      events.push("probe-kvm");
      if (options.failProbeKvm) throw new BrokerError("Probe KVM gagal");
    },
    probeRelays: () => {
      events.push("probe-relays");
      if (options.failProbeRelays) {
        throw new BrokerError("Relay egress/result terisolasi belum tersedia");
      }
    },
    resourceControl: {
      probe: () => {
        events.push("resource-probe");
        if (options.failResourceProbe) {
          throw new BrokerError("Kontrol resource cgroup v2 belum tersedia");
        }
      },
      create: (config, vmName) => {
        events.push("resource-create");
        resource.creates.push({ config, vmName });
        return path.join(config.cgroupRoot, vmName);
      },
      attach: (cgroupPath, pid) => {
        events.push("resource-attach");
        resource.attaches.push({ cgroupPath, pid });
      },
      release: (cgroupPath) => {
        events.push("resource-release");
        resource.releases.push(cgroupPath);
      },
    },
    createJitChannel: (channelOptions) => {
      events.push("jit-channel");
      const channel: Harness["channels"][number] = {
        socketPath: channelOptions.socketPath,
        delivered: [],
        closed: false,
        timeoutMs: channelOptions.timeoutMs,
      };
      channels.push(channel);
      return Promise.resolve({
        socketPath: channelOptions.socketPath,
        deliver(secret: string): Promise<void> {
          events.push("deliver");
          if (options.failDeliver || options.failDeliverWithSecret) {
            return Promise.reject(
              new BrokerError(
                options.failDeliverWithSecret
                  ? `Kanal gagal memproses ${secret}`
                  : "Kanal JIT gagal",
              ),
            );
          }
          channel.delivered.push(secret);
          return Promise.resolve();
        },
        close(): Promise<void> {
          channel.closed = true;
          return Promise.resolve();
        },
      });
    },
    env: {
      PATH: process.env["PATH"] ?? "/usr/bin",
      GITHUB_TOKEN: "token-host-tidak-boleh-bocor",
      SECRET_HOST: "rahasia-host-tidak-boleh-bocor",
    },
    now: () => FIXED_TIME,
    fetchGithubMeta: () =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: JSON.stringify({
          domains: {
            actions: [
              "api.github.com",
              "*.actions.githubusercontent.com",
              "productionresultssa1.blob.core.windows.net",
              "productionresultssa2.blob.core.windows.net",
            ],
          },
        }),
      }),
  };
  return { deps, spawnCalls, processes, events, channels, resource };
}

function makeInput(spec: JitReceiverVmSpec, jitConfig = SECRET) {
  return {
    spec,
    jitConfig,
    runKey: spec.runKey,
    runnerId: RUNNER_ID,
    runnerLabel: spec.runnerLabel,
  };
}

function runDirFor(fixture: Fixture, spec = fixture.spec): string {
  return path.join(fixture.config.workRoot, spec.runKey, spec.vmName);
}

void test("validasi konfigurasi launcher penerima menolak field dan nilai tidak aman", () => {
  withTemp("receiver-config-", (root) => {
    const fixture = makeFixture(root);
    const base = fixture.configRecord;
    assert.match(validateReceiverLauncherConfig(base).guestImageSha256, /^[0-9a-f]{64}$/);
    assert.throws(() => validateReceiverLauncherConfig({ ...base, extra: true }), /tidak dikenal/);
    assert.throws(
      () => validateReceiverLauncherConfig({ ...base, schemaVersion: 2 }),
      /schemaVersion/,
    );
    assert.throws(
      () => validateReceiverLauncherConfig({ ...base, workRoot: "work-relatif" }),
      /path absolut/,
    );
    assert.throws(
      () =>
        validateReceiverLauncherConfig({
          ...base,
          workRoot: `${String(base["workRoot"])},x`,
        }),
      /koma/,
    );
    assert.throws(
      () => validateReceiverLauncherConfig({ ...base, guestImageSha256: "0".repeat(63) }),
      /SHA-256/,
    );
    assert.throws(() => validateReceiverLauncherConfig({ ...base, memoryMiB: 4096 }), /memoryMiB/);
    assert.throws(
      () => validateReceiverLauncherConfig({ ...base, egressAllowlistPath: "relatif" }),
      /path absolut/,
    );
    assert.throws(
      () => validateReceiverLauncherConfig({ ...base, smp: 0 }),
      /bilangan bulat positif/,
    );
    assert.throws(
      () => createReceiverLauncherAdapter({ ...base, schemaVersion: 2 }),
      /schemaVersion/,
    );
  });
});

void test("Meta GitHub hanya mengambil FQDN Blob Actions yang valid", () => {
  const hosts = extractGithubActionsBlobHosts(
    JSON.stringify({
      domains: {
        actions: [
          "api.github.com",
          "*.actions.githubusercontent.com",
          "productionresultssa2.blob.core.windows.net",
          "productionresultssa1.blob.core.windows.net",
          "productionresultssa1.blob.core.windows.net",
          "evil.blob.core.windows.net.evil.example",
          "127.0.0.1",
          "*.blob.core.windows.net",
        ],
      },
    }),
  );
  assert.deepEqual(hosts, [
    "productionresultssa1.blob.core.windows.net",
    "productionresultssa2.blob.core.windows.net",
  ]);
  assert.throws(() => extractGithubActionsBlobHosts("bukan-json"));
  assert.throws(() =>
    extractGithubActionsBlobHosts(JSON.stringify({ domains: { actions: ["github.com"] } })),
  );
  assert.throws(() => extractGithubActionsBlobHosts(JSON.stringify({ domains: {} })));
});

void test("launch gagal tertutup saat Meta GitHub gagal dan memakai cache basi/seg ar bila masih berlaku", async () => {
  await withTempAsync("receiver-meta-cache-", async (root) => {
    const fixture = makeFixture(root);
    const failingHarness = makeHarness();
    let calls = 0;
    failingHarness.deps.fetchGithubMeta = () => {
      calls += 1;
      return Promise.reject(new Error("meta down"));
    };
    const failing = createReceiverLauncherAdapter(fixture.configRecord, failingHarness.deps);
    await assert.rejects(() => failing.launch(makeInput(fixture.spec)), /Meta GitHub gagal/);
    assert.equal(calls, 1);
    assert.equal(failingHarness.spawnCalls.length, 0);
    assert.equal(
      existsSync(path.join(fixture.config.workRoot, fixture.spec.runKey, fixture.spec.vmName)),
      false,
    );

    writeFileSync(
      fixture.config.egressMetaCachePath,
      JSON.stringify({
        schemaVersion: 1,
        fetchedAt: "2025-12-31T23:00:00.000Z",
        expiresAt: "2026-01-01T01:00:00.000Z",
        blobHosts: ["productionresultssa9.blob.core.windows.net"],
      }),
      { mode: 0o600 },
    );
    const cachedHarness = makeHarness();
    let cachedCalls = 0;
    cachedHarness.deps.fetchGithubMeta = () => {
      cachedCalls += 1;
      return Promise.reject(new Error("tidak boleh dipanggil"));
    };
    const cached = createReceiverLauncherAdapter(fixture.configRecord, cachedHarness.deps);
    const cachedResult = await cached.launch(makeInput(fixture.spec));
    assert.equal(cachedCalls, 0);
    const snapshot = parseJsonRecord(
      readFileSync(
        path.join(
          fixture.config.workRoot,
          fixture.spec.runKey,
          fixture.spec.vmName,
          "egress-allowlist.json",
        ),
        "utf8",
      ),
    );
    const allow = validatePreviewEgressAllowlist(snapshot, { allowActionsWildcard: true }).allow;
    assert.ok(allow.some((entry) => entry.host === "productionresultssa9.blob.core.windows.net"));
    const destroyed = await cached.destroy(cachedResult.handle, fixture.spec.runKey);
    assert.deepEqual(destroyed, { ok: true, errors: [] });

    writeFileSync(
      fixture.config.egressMetaCachePath,
      JSON.stringify({
        schemaVersion: 1,
        fetchedAt: "2025-12-31T23:00:00.000Z",
        expiresAt: "2026-01-01T00:00:00.000Z",
        blobHosts: ["productionresultssa9.blob.core.windows.net"],
      }),
      { mode: 0o600 },
    );
    const staleHarness = makeHarness();
    let staleCalls = 0;
    staleHarness.deps.fetchGithubMeta = () => {
      staleCalls += 1;
      return Promise.resolve({
        ok: true,
        status: 200,
        text: JSON.stringify({
          domains: {
            actions: ["productionresultssa7.blob.core.windows.net"],
          },
        }),
      });
    };
    const stale = createReceiverLauncherAdapter(fixture.configRecord, staleHarness.deps);
    const staleResult = await stale.launch(makeInput(fixture.spec));
    assert.equal(staleCalls, 1);
    const staleSnapshot = parseJsonRecord(
      readFileSync(
        path.join(
          fixture.config.workRoot,
          fixture.spec.runKey,
          fixture.spec.vmName,
          "egress-allowlist.json",
        ),
        "utf8",
      ),
    );
    const staleAllow = validatePreviewEgressAllowlist(staleSnapshot, {
      allowActionsWildcard: true,
    }).allow;
    assert.ok(
      staleAllow.some((entry) => entry.host === "productionresultssa7.blob.core.windows.net"),
    );
    const staleDestroyed = await stale.destroy(staleResult.handle, fixture.spec.runKey);
    assert.deepEqual(staleDestroyed, { ok: true, errors: [] });
  });
});

void test("artifact image guest yang hilang, salah digest, atau tidak read-only gagal tertutup", async () => {
  await withTempAsync("receiver-image-", async (root) => {
    const fixture = makeFixture(root);
    const harness = makeHarness();
    const missing = createReceiverLauncherAdapter(
      { ...fixture.configRecord, guestImagePath: path.join(root, "missing.qcow2") },
      harness.deps,
    );
    await assert.rejects(
      () => missing.launch(makeInput(fixture.spec)),
      /Image guest tidak tersedia/,
    );
    const wrongDigest = createReceiverLauncherAdapter(
      { ...fixture.configRecord, guestImageSha256: "0".repeat(64) },
      harness.deps,
    );
    await assert.rejects(
      () => wrongDigest.launch(makeInput(fixture.spec)),
      /Digest Image guest tidak cocok/,
    );
    assert.equal(harness.spawnCalls.length, 0);
    assert.equal(harness.channels.length, 0);
    assert.equal(harness.resource.creates.length, 0);
    if (process.platform !== "win32") {
      const writableImage = path.join(root, "writable.qcow2");
      const writableSha = writeFixtureFile(writableImage, "writable-image", 0o644);
      const writable = createReceiverLauncherAdapter(
        {
          ...fixture.configRecord,
          guestImagePath: writableImage,
          guestImageSha256: writableSha,
        },
        harness.deps,
      );
      await assert.rejects(
        () => writable.launch(makeInput(fixture.spec)),
        /Image guest wajib read-only/,
      );
      const target = path.join(root, "target.qcow2");
      const targetSha = writeFixtureFile(target, "target-image", 0o444);
      const link = path.join(root, "link.qcow2");
      symlinkSync(target, link);
      const symlinkAdapter = createReceiverLauncherAdapter(
        {
          ...fixture.configRecord,
          guestImagePath: link,
          guestImageSha256: targetSha,
        },
        harness.deps,
      );
      await assert.rejects(
        () => symlinkAdapter.launch(makeInput(fixture.spec)),
        /Image guest tidak boleh berupa symlink/,
      );
    }
    assert.equal(harness.spawnCalls.length, 0);
  });
});

void test("launcher QEMU dan qemu-img yang hilang atau salah digest gagal tertutup", async () => {
  await withTempAsync("receiver-qemu-pin-", async (root) => {
    const fixture = makeFixture(root);
    const harness = makeHarness();
    const missingQemu = createReceiverLauncherAdapter(
      { ...fixture.configRecord, qemuSystemPath: path.join(root, "missing-qemu") },
      harness.deps,
    );
    await assert.rejects(
      () => missingQemu.launch(makeInput(fixture.spec)),
      /QEMU sistem tidak tersedia/,
    );
    const wrongQemu = createReceiverLauncherAdapter(
      { ...fixture.configRecord, qemuSystemSha256: "0".repeat(64) },
      harness.deps,
    );
    await assert.rejects(
      () => wrongQemu.launch(makeInput(fixture.spec)),
      /Digest QEMU sistem tidak cocok/,
    );
    const missingImg = createReceiverLauncherAdapter(
      { ...fixture.configRecord, qemuImgPath: path.join(root, "missing-img") },
      harness.deps,
    );
    await assert.rejects(
      () => missingImg.launch(makeInput(fixture.spec)),
      /qemu-img tidak tersedia/,
    );
    const wrongImg = createReceiverLauncherAdapter(
      { ...fixture.configRecord, qemuImgSha256: "0".repeat(64) },
      harness.deps,
    );
    await assert.rejects(
      () => wrongImg.launch(makeInput(fixture.spec)),
      /Digest qemu-img tidak cocok/,
    );
    assert.equal(harness.spawnCalls.length, 0);
  });
});

void test("probe KVM, relay terisolasi, dan kontrol resource gagal tertutup sebelum spawn", async () => {
  await withTempAsync("receiver-probes-", async (root) => {
    const fixture = makeFixture(root);
    const failKvmHarness = makeHarness({ failProbeKvm: true });
    await assert.rejects(
      () =>
        createReceiverLauncherAdapter(fixture.configRecord, failKvmHarness.deps).launch(
          makeInput(fixture.spec),
        ),
      /Probe KVM gagal/,
    );
    assert.equal(failKvmHarness.spawnCalls.length, 0);
    assert.equal(failKvmHarness.channels.length, 0);

    const failRelayHarness = makeHarness({ failProbeRelays: true });
    await assert.rejects(
      () =>
        createReceiverLauncherAdapter(fixture.configRecord, failRelayHarness.deps).launch(
          makeInput(fixture.spec),
        ),
      /Relay egress\/result terisolasi/,
    );
    assert.equal(failRelayHarness.spawnCalls.length, 0);

    const failResourceHarness = makeHarness({ failResourceProbe: true });
    await assert.rejects(
      () =>
        createReceiverLauncherAdapter(fixture.configRecord, failResourceHarness.deps).launch(
          makeInput(fixture.spec),
        ),
      /Kontrol resource cgroup v2 belum tersedia/,
    );
    assert.equal(failResourceHarness.spawnCalls.length, 0);

    const { probeKvm: _probeKvm, ...withoutKvmProbe } = makeHarness().deps;
    const missingKvmConfig = {
      ...fixture.configRecord,
      kvmDevicePath: path.join(root, "missing-kvm"),
    };
    const defaultKvmHarness = makeHarness();
    await assert.rejects(
      () =>
        createReceiverLauncherAdapter(missingKvmConfig, {
          ...defaultKvmHarness.deps,
          ...withoutKvmProbe,
          probeKvm: undefined,
        }).launch(makeInput(fixture.spec)),
      /KVM/,
    );
    assert.equal(defaultKvmHarness.spawnCalls.length, 0);

    const { probeRelays: _probeRelays, ...withoutRelayProbe } = makeHarness().deps;
    const missingRelayConfig = {
      ...fixture.configRecord,
      egressAllowlistPath: path.join(root, "missing-allowlist.json"),
      resultRelaySocket: path.join(root, "missing-result.sock"),
    };
    const defaultRelayHarness = makeHarness();
    await assert.rejects(
      () =>
        createReceiverLauncherAdapter(missingRelayConfig, {
          ...defaultRelayHarness.deps,
          ...withoutRelayProbe,
          probeRelays: undefined,
        }).launch(makeInput(fixture.spec)),
      /Relay/,
    );
    assert.equal(defaultRelayHarness.spawnCalls.length, 0);

    const { resourceControl: _resourceControl, ...withoutResourceControl } = makeHarness().deps;
    const missingCgroupConfig = {
      ...fixture.configRecord,
      cgroupRoot: path.join(root, "missing-cgroup"),
    };
    const defaultResourceHarness = makeHarness();
    await assert.rejects(
      () =>
        createReceiverLauncherAdapter(missingCgroupConfig, {
          ...defaultResourceHarness.deps,
          ...withoutResourceControl,
          resourceControl: undefined,
        }).launch(makeInput(fixture.spec)),
      /cgroup v2/,
    );
    assert.equal(defaultResourceHarness.spawnCalls.length, 0);
  });
});

void test("launch QEMU/KVM memakai overlay ephemeral, kanal tetap tanpa secret di argv, dan destroy membersihkan", async () => {
  await withTempAsync("receiver-happy-", async (root) => {
    const fixture = makeFixture(root);
    const harness = makeHarness();
    const adapter = createReceiverLauncherAdapter(fixture.configRecord, harness.deps);
    const input = makeInput(fixture.spec);
    const result = await adapter.launch(input);
    const runDir = runDirFor(fixture);
    const overlayPath = path.join(runDir, "overlay.qcow2");
    const jitSocketPath = path.join(fixture.config.jitSocketRoot, `${fixture.spec.vmName}.sock`);
    const cgroupPath = path.join(fixture.config.cgroupRoot, fixture.spec.vmName);
    assert.equal(result.handle.vmName, fixture.spec.vmName);
    assert.equal(result.handle.runnerLabel, fixture.spec.runnerLabel);
    assert.equal(result.handle.nonce, fixture.spec.nonce);
    assert.equal(typeof result.handle.vmId, "string");
    assert.notEqual(result.handle.vmId.length, 0);
    assert.equal(
      verifyObservedReceiverVm({
        handle: result.handle,
        spec: fixture.spec,
        observed: result.observed,
      }).ok,
      true,
    );
    assert.ok(harness.events.indexOf("qemu-spawn") < harness.events.indexOf("resource-attach"));
    assert.ok(harness.events.indexOf("resource-attach") < harness.events.indexOf("deliver"));
    assert.equal(harness.spawnCalls.length, 2);
    const imgCall = harness.spawnCalls[0];
    const qemuCall = harness.spawnCalls[1];
    assert.ok(imgCall);
    assert.ok(qemuCall);
    assert.equal(imgCall.command, fixture.config.qemuImgPath);
    assert.deepEqual(imgCall.args, [
      "create",
      "-f",
      "qcow2",
      "-b",
      fixture.config.guestImagePath,
      "-F",
      "qcow2",
      overlayPath,
    ]);
    assert.equal(imgCall.options.shell, false);
    assert.equal(imgCall.options.detached, false);
    assert.equal(qemuCall.command, fixture.config.qemuSystemPath);
    assert.equal(qemuCall.options.shell, false);
    assert.equal(qemuCall.options.detached, true);
    assert.equal(Object.hasOwn(qemuCall.options.env, "GITHUB_TOKEN"), false);
    assert.equal(Object.hasOwn(qemuCall.options.env, "SECRET_HOST"), false);
    const qemuCommandText = qemuCall.args.join(" ");
    assert.equal(qemuCommandText.includes(SECRET), false);
    assert.equal(Object.values(qemuCall.options.env).join(" ").includes(SECRET), false);
    assert.ok(qemuCall.args.includes("-accel"));
    assert.ok(qemuCall.args.includes("kvm"));
    assert.ok(qemuCall.args.includes("q35"));
    assert.ok(qemuCall.args.includes("host"));
    assert.ok(qemuCall.args.includes("-nodefaults"));
    assert.ok(
      qemuCall.args.includes(`file=${overlayPath},format=qcow2,if=virtio,media=disk,readonly=off`),
    );
    assert.equal(qemuCommandText.includes(fixture.config.guestImagePath), false);
    assert.ok(
      qemuCommandText.includes("user,id=egress,net=10.77.0.0/24,host=10.77.0.1,restrict=on"),
    );
    assert.ok(qemuCommandText.includes("guestfwd=tcp:10.77.0.100:3128-cmd:"));
    assert.equal(
      qemuCall.options.env["GEMASTIK_EGRESS_ALLOWLIST"],
      path.join(runDir, "egress-allowlist.json"),
    );
    assert.equal(qemuCall.options.env["GEMASTIK_EGRESS_PROFILE"], "receiver");
    assert.equal(qemuCall.options.env["GEMASTIK_EGRESS_DEBUG"], "1");
    assert.equal(
      qemuCall.options.env["GEMASTIK_EGRESS_LOG"],
      path.join(runDir, "egress-proxy.log"),
    );
    assert.ok(qemuCall.options.env["GEMASTIK_EGRESS_SEAL"]?.endsWith("egress.sealed") === true);
    const snapshot = parseJsonRecord(
      readFileSync(path.join(runDir, "egress-allowlist.json"), "utf8"),
    );
    const allow = validatePreviewEgressAllowlist(snapshot, { allowActionsWildcard: true }).allow;
    assert.ok(allow.some((entry) => entry.host === "api.github.com" && entry.port === 443));
    assert.ok(
      allow.some((entry) => entry.host === "*.actions.githubusercontent.com" && entry.port === 443),
    );
    assert.ok(
      allow.some(
        (entry) =>
          entry.host === "productionresultssa1.blob.core.windows.net" && entry.port === 443,
      ),
    );
    assert.ok(
      allow.some(
        (entry) =>
          entry.host === "productionresultssa2.blob.core.windows.net" && entry.port === 443,
      ),
    );
    assert.equal(existsSync(path.join(runDir, "egress-proxy.log")), true);
    assert.match(qemuCommandText, /gemastik-egress-proxy/);
    assert.ok(qemuCommandText.includes(path.join(runDir, "egress-proxy.log")));
    assert.ok(qemuCommandText.includes(fixture.config.resultRelaySocket));
    assert.ok(qemuCommandText.includes(jitSocketPath));
    assert.ok(qemuCommandText.includes(RECEIVER_JIT_PORT_NAME));
    assert.ok(qemuCommandText.includes(RECEIVER_RESULT_PORT_NAME));
    for (const forbidden of [
      "-virtfs",
      "-fsdev",
      "vfio",
      "docker.sock",
      "hostfwd",
      "netdev tap",
      "netdev bridge",
      "chardev stdio",
      "-vga",
      "virtio-gpu",
    ]) {
      assert.equal(qemuCommandText.includes(forbidden), false, forbidden);
    }
    assert.equal(harness.channels.length, 1);
    const channel = harness.channels[0];
    assert.ok(channel);
    assert.equal(channel.socketPath, jitSocketPath);
    assert.deepEqual(channel.delivered, [SECRET]);
    assert.equal(channel.closed, true);
    assert.equal(harness.resource.creates.length, 1);
    assert.equal(harness.resource.creates[0]?.vmName, fixture.spec.vmName);
    assert.equal(harness.resource.attaches.length, 1);
    assert.equal(harness.resource.attaches[0]?.cgroupPath, cgroupPath);
    const attach = harness.resource.attaches[0];
    assert.ok(attach);
    const qemuProcess = harness.processes[1];
    assert.ok(qemuProcess);
    assert.equal(attach.pid, qemuProcess.pid);
    assert.equal(qemuProcess.unrefed, true);
    assert.equal(existsSync(overlayPath), true);
    const metadataPath = path.join(runDir, "metadata.json");
    assert.equal(existsSync(metadataPath), true);
    const metadataText = readFileSync(metadataPath, "utf8");
    assert.equal(metadataText.includes(SECRET), false);
    assert.equal(JSON.stringify(result).includes(SECRET), false);
    const metadata = parseJsonRecord(metadataText);
    assert.equal(metadata["pid"], qemuProcess.pid);
    assert.equal(metadata["overlayPath"], overlayPath);
    assert.equal(metadata["jitSocketPath"], jitSocketPath);
    assert.equal(metadata["cgroupPath"], cgroupPath);
    assert.equal(metadata["guestImageSha256"], fixture.config.guestImageSha256);
    assert.equal(qemuCall.args[0], "-machine");

    const destroyed = await adapter.destroy(result.handle, fixture.spec.runKey);
    assert.deepEqual(destroyed, { ok: true, errors: [] });
    assert.ok(qemuProcess.killSignals.includes("SIGTERM"));
    assert.deepEqual(harness.resource.releases, [cgroupPath]);
    assert.equal(existsSync(runDir), false);
    assert.equal(existsSync(overlayPath), false);
    const again = await adapter.destroy(result.handle, fixture.spec.runKey);
    assert.deepEqual(again, { ok: true, errors: [] });
  });
});

void test("kegagalan kanal JIT membersihkan QEMU, cgroup, overlay, dan meredaksi secret", async () => {
  await withTempAsync("receiver-fail-cleanup-", async (root) => {
    const fixture = makeFixture(root);
    const harness = makeHarness({ failDeliver: true, failDeliverWithSecret: true });
    const adapter = createReceiverLauncherAdapter(fixture.configRecord, harness.deps);
    await assert.rejects(
      () => adapter.launch(makeInput(fixture.spec)),
      (error: unknown) => {
        assert.ok(error instanceof BrokerError);
        assert.match(error.message, /\[REDACTED\]/);
        assert.equal(error.message.includes(SECRET), false);
        return true;
      },
    );
    const qemuProcess = harness.processes[1];
    assert.ok(qemuProcess);
    assert.equal(qemuProcess.killSignals.length >= 1, true);
    assert.equal(harness.channels[0]?.closed, true);
    assert.equal(harness.resource.creates.length, 1);
    assert.equal(harness.resource.releases.length, 1);
    assert.equal(existsSync(runDirFor(fixture)), false);
    assert.equal(
      existsSync(
        path.join(
          fixture.config.workRoot,
          fixture.spec.runKey,
          fixture.spec.vmName,
          "metadata.json",
        ),
      ),
      false,
    );
  });
});

void test("destroy lintas proses memakai metadata tanpa secret dan menolak handle atau PID yang salah", async () => {
  await withTempAsync("receiver-destroy-cross-", async (root) => {
    const fixture = makeFixture(root);
    const harness = makeHarness();
    const adapter = createReceiverLauncherAdapter(fixture.configRecord, harness.deps);
    const result = await adapter.launch(makeInput(fixture.spec));
    const runDir = runDirFor(fixture);
    const overlayPath = path.join(runDir, "overlay.qcow2");
    const secondHarness = makeHarness();
    const secondAdapter = createReceiverLauncherAdapter(fixture.configRecord, secondHarness.deps);
    const wrongRun = await secondAdapter.destroy(result.handle, "999-1");
    assert.equal(wrongRun.ok, false);
    assert.match(wrongRun.errors.join("; "), /bukan milik runKey/);
    assert.equal(existsSync(runDir), true);
    const wrongVmId = await secondAdapter.destroy(
      { ...result.handle, vmId: "qemu:palsu" },
      fixture.spec.runKey,
    );
    assert.equal(wrongVmId.ok, false);
    assert.match(wrongVmId.errors.join("; "), /vmId metadata tidak cocok/);
    assert.equal(existsSync(runDir), true);
    const liveMetadataPath = path.join(runDir, "metadata.json");
    const originalMetadata = readFileSync(liveMetadataPath, "utf8");
    const parsed = parseJsonRecord(originalMetadata);
    writeFileSync(liveMetadataPath, JSON.stringify({ ...parsed, pid: process.pid }), "utf8");
    const selfPid = await secondAdapter.destroy(result.handle, fixture.spec.runKey);
    assert.equal(selfPid.ok, false);
    assert.match(selfPid.errors.join("; "), /proses broker sendiri/);
    assert.equal(existsSync(runDir), true);
    writeFileSync(liveMetadataPath, originalMetadata, "utf8");
    const cleaned = await secondAdapter.destroy(result.handle, fixture.spec.runKey);
    assert.deepEqual(cleaned, { ok: true, errors: [] });
    assert.equal(existsSync(runDir), false);
    assert.equal(existsSync(overlayPath), false);
    assert.equal(secondHarness.resource.releases.length, 1);
    assert.equal(secondHarness.spawnCalls.length, 0);
  });
});

void test("destroy menolak residu tanpa metadata dan validasi JIT menolak sebelum spawn", async () => {
  await withTempAsync("receiver-residue-", async (root) => {
    const fixture = makeFixture(root);
    const harness = makeHarness();
    const adapter = createReceiverLauncherAdapter(fixture.configRecord, harness.deps);
    await assert.rejects(
      () => adapter.launch(makeInput(fixture.spec, "encoded token spasi")),
      /Konfigurasi JIT tidak valid/,
    );
    assert.equal(harness.spawnCalls.length, 0);
    assert.equal(harness.events.length, 0);
    const runDir = runDirFor(fixture);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(path.join(runDir, "residue.bin"), "residue", "utf8");
    const result = await adapter.destroy(
      {
        vmName: fixture.spec.vmName,
        vmId: "qemu:palsu",
        runnerLabel: fixture.spec.runnerLabel,
        nonce: fixture.spec.nonce,
      },
      fixture.spec.runKey,
    );
    assert.equal(result.ok, false);
    assert.match(result.errors.join("; "), /Metadata VM penerima tidak tersedia/);
    assert.equal(existsSync(runDir), true);
  });
});

void test(
  "kanal JIT Unix menunggu ACK guest sebelum menutup atau menyelesaikan pengiriman",
  { skip: process.platform === "win32" },
  async () => {
    await withTempAsync("receiver-jit-ack-", async (root) => {
      const socketPath = path.join(root, "j.sock");
      const channel = await createUnixJitChannel({ socketPath, timeoutMs: 1000 });
      const client = connect(socketPath);
      let received = "";
      const ready = new Promise<void>((resolve, reject) => {
        client.on("data", (chunk: Buffer) => {
          received += chunk.toString("utf8");
          if (received.includes("\n")) resolve();
        });
        client.on("error", reject);
      });
      let settled = false;
      const delivery = channel.deliver(SECRET).then(() => {
        settled = true;
      });
      await ready;
      assert.equal(received, `${SECRET}\n`);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(settled, false);
      assert.equal(client.destroyed, false);
      client.write(`${RECEIVER_JIT_ACK_LINE}\n`);
      await delivery;
      assert.equal(settled, true);
      assert.equal(client.destroyed, false);
      await channel.close();
      client.destroy();
    });
  },
);

void test(
  "kanal JIT Unix menolak ACK salah dan timeout sebelum ACK",
  { skip: process.platform === "win32" },
  async () => {
    await withTempAsync("receiver-jit-bad-ack-", async (root) => {
      const socketPath = path.join(root, "j.sock");
      const channel = await createUnixJitChannel({ socketPath, timeoutMs: 1000 });
      const client = connect(socketPath);
      const delivery = channel.deliver(SECRET);
      await new Promise<void>((resolve, reject) => {
        client.once("connect", () => {
          resolve();
        });
        client.once("error", reject);
      });
      client.write("BUKAN-ACK\n");
      await assert.rejects(delivery, /ACK/);
      await channel.close();
      client.destroy();
    });
    await withTempAsync("receiver-jit-timeout-", async (root) => {
      const socketPath = path.join(root, "j.sock");
      const channel = await createUnixJitChannel({ socketPath, timeoutMs: 150 });
      const client = connect(socketPath);
      client.on("data", () => {
        void 0;
      });
      await assert.rejects(channel.deliver(SECRET), /ACK/);
      await channel.close();
      client.destroy();
    });
  },
);

void test("buildReceiverQemuArgs menolak path relatif dan tidak menerima secret", () => {
  withTemp("receiver-args-", (root) => {
    const fixture = makeFixture(root);
    const runDir = path.join(fixture.config.workRoot, fixture.spec.runKey, fixture.spec.vmName);
    const args = buildReceiverQemuArgs({
      config: fixture.config,
      spec: fixture.spec,
      overlayPath: path.join(runDir, "overlay.qcow2"),
      jitSocketPath: path.join(runDir, "j.sock"),
    });
    assert.equal(args.includes(SECRET), false);
    assert.throws(
      () =>
        buildReceiverQemuArgs({
          config: fixture.config,
          spec: fixture.spec,
          overlayPath: "relatif/overlay.qcow2",
          jitSocketPath: path.join(fixture.root, "j.sock"),
        }),
      /path absolut/,
    );
  });
});
