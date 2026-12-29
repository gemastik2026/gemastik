import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  buildLauncherArgs,
  buildLauncherEnvironment,
  launchReceiverVm,
  parseRunnerArgs,
  readJitConfigFromStdin,
  runStartJitRunner,
  validateJitConfig,
  verifyTrustedLauncher,
} from "../scripts/start-jit-runner.ts";
import { cleanupDir, tempDir } from "./helpers.ts";

const scriptPath = fileURLToPath(new URL("../scripts/start-jit-runner.ts", import.meta.url));

interface LauncherFixture {
  launcherPath: string;
  launcherSha256: string;
}

function writeLauncher(
  dir: string,
  content = "#!/bin/sh\nexit 0\n",
  mode = 0o755,
): LauncherFixture {
  const launcherPath = join(dir, "receiver-vm-launcher");
  writeFileSync(launcherPath, content);
  if (process.platform !== "win32") chmodSync(launcherPath, mode);
  return {
    launcherPath,
    launcherSha256: createHash("sha256").update(content).digest("hex"),
  };
}

function validArgv(launcherPath: string, launcherSha256: string): string[] {
  return [
    "--run-key",
    "100-1",
    "--runner-id",
    "888",
    "--runner-label",
    "gemastik-ephemeral-100-1-777-abcdef",
    "--config-stdin",
    "--launcher",
    launcherPath,
    "--launcher-sha256",
    launcherSha256,
  ];
}

type StdinStep = { done: true; value: undefined } | { done: false; value: Buffer };

function fakeStdin(chunks: readonly string[]): AsyncIterable<Buffer> {
  let index = 0;
  return {
    [Symbol.asyncIterator](): AsyncIterator<Buffer> {
      return {
        next(): Promise<StdinStep> {
          if (index >= chunks.length) return Promise.resolve({ done: true, value: undefined });
          const chunk = chunks[index] ?? "";
          index += 1;
          return Promise.resolve({ done: false, value: Buffer.from(chunk, "utf8") });
        },
      };
    },
  };
}

function touchedStdin(onTouch: () => void): AsyncIterable<Buffer> {
  let touched = false;
  return {
    [Symbol.asyncIterator](): AsyncIterator<Buffer> {
      return {
        next(): Promise<StdinStep> {
          if (!touched) {
            touched = true;
            onTouch();
            return Promise.resolve({
              done: false,
              value: Buffer.from("encoded-secret", "utf8"),
            });
          }
          return Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  };
}

interface FakeSpawnOptions {
  shell?: boolean;
  detached?: boolean;
  windowsHide?: boolean;
  stdio?: readonly string[];
  env?: NodeJS.ProcessEnv;
}

interface NormalizedSpawnOptions {
  shell: boolean;
  detached: boolean;
  windowsHide: boolean;
  stdio: readonly string[];
  env: NodeJS.ProcessEnv;
}

interface FakeSpawnCall {
  command: string;
  args: readonly string[];
  options: NormalizedSpawnOptions;
  input: Buffer;
}

interface FakeChild extends EventEmitter {
  pid: number;
  stdout: PassThrough;
  stderr: PassThrough;
  stdin: PassThrough;
}

type FakeSpawnImpl = (
  command: string,
  args: readonly string[],
  options?: FakeSpawnOptions,
) => FakeChild;

interface FakeSpawnBehavior {
  code?: number | null;
  signal?: string | null;
  stderr?: string;
}

interface FakeSpawn {
  calls: FakeSpawnCall[];
  spawnImpl: FakeSpawnImpl;
}

function fakeSpawn({ code = 0, signal = null, stderr = "" }: FakeSpawnBehavior = {}): FakeSpawn {
  const calls: FakeSpawnCall[] = [];
  const spawnImpl: FakeSpawnImpl = (command, args, options = {}) => {
    const call: FakeSpawnCall = {
      command,
      args,
      options: {
        shell: options.shell ?? false,
        detached: options.detached ?? false,
        windowsHide: options.windowsHide ?? false,
        stdio: options.stdio ?? [],
        env: options.env ?? {},
      },
      input: Buffer.alloc(0),
    };
    calls.push(call);
    const child: FakeChild = Object.assign(new EventEmitter(), {
      pid: 4242,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
    });
    const chunks: Buffer[] = [];
    child.stdin.on("data", (chunk: Buffer | string) => chunks.push(Buffer.from(chunk)));
    child.stdin.on("finish", () => {
      call.input = Buffer.concat(chunks);
      if (stderr) child.stderr.write(stderr);
      child.stderr.end();
      child.stdout.end();
      setImmediate(() => child.emit("close", code, signal));
    });
    return child;
  };
  return { calls, spawnImpl };
}

void test("start-jit-runner tidak mengeksekusi run.sh host atau menyimpan JIT ke berkas", () => {
  const source = readFileSync(scriptPath, "utf8");
  assert.doesNotMatch(source, /run\.sh/);
  assert.doesNotMatch(source, /actions-runner/);
  assert.doesNotMatch(source, /runner-home/);
  assert.doesNotMatch(source, /jit-config\.json/);
  assert.doesNotMatch(source, /writeFileSync|appendFileSync|mkdirSync/);
  assert.doesNotMatch(source, /shell:\s*true/);
  assert.match(source, /shell:\s*false/);
});

void test("parseRunnerArgs memvalidasi parameter dan menerima alias snake_case", () => {
  const dir = tempDir();
  const launcher = join(dir, "launcher");
  try {
    const parsed = parseRunnerArgs(validArgv(launcher, "a".repeat(64)));
    assert.deepEqual(parsed, {
      runKey: "100-1",
      runnerId: 888,
      runnerLabel: "gemastik-ephemeral-100-1-777-abcdef",
      launcherPath: resolve(launcher),
      launcherSha256: "a".repeat(64),
    });
    const snakeCase = parseRunnerArgs([
      "--run_key",
      "100-1",
      "--runner_id",
      "888",
      "--runner_label",
      "gemastik-ephemeral-100-1-777-abcdef",
      "--config_stdin",
      "--launcher",
      launcher,
      "--launcher_sha256",
      "a".repeat(64),
    ]);
    assert.equal(snakeCase.runKey, "100-1");
    const base = validArgv(launcher, "a".repeat(64));
    assert.throws(
      () => parseRunnerArgs(base.filter((arg) => arg !== "--config-stdin")),
      /config-stdin/,
    );
    assert.throws(() => parseRunnerArgs([...base, "--run_key", "100-1"]), /ganda/);
  } finally {
    cleanupDir(dir);
  }
});

void test("parseRunnerArgs menolak nilai flag, parameter tidak aman, dan launcher tanpa pin", () => {
  const dir = tempDir();
  const launcher = join(dir, "launcher");
  try {
    const valid = validArgv(launcher, "b".repeat(64));
    const configIndex = valid.indexOf("--config-stdin");
    const withValue = valid.map((arg, index) => (index === configIndex ? "--config-stdin" : arg));
    withValue.splice(configIndex + 1, 0, "true");
    assert.throws(() => parseRunnerArgs(withValue), /flag tanpa nilai/);
    assert.throws(() => parseRunnerArgs([...valid, "--config-stdin"]), /ganda/);
    assert.throws(
      () => parseRunnerArgs([...valid, "--runner-home", "/opt/gemastik-ci/actions-runner"]),
      /tidak diizinkan/,
    );
    assert.throws(() => parseRunnerArgs([...valid, "--state-root", "/tmp"]), /tidak diizinkan/);
    assert.throws(() => parseRunnerArgs([...valid, "--jitconfig", "rahasia"]), /tidak diizinkan/);
    assert.throws(
      () => parseRunnerArgs(valid.map((arg) => (arg === "100-1" ? "../100-1" : arg))),
      /run_key tidak valid/,
    );
    assert.throws(
      () => parseRunnerArgs(valid.map((arg) => (arg === "888" ? "0" : arg))),
      /runner_id/,
    );
    assert.throws(
      () =>
        parseRunnerArgs(
          valid.map((arg) => (arg.includes("gemastik-ephemeral") ? "bad label" : arg)),
        ),
      /runner_label tidak valid/,
    );
    assert.throws(
      () => parseRunnerArgs(valid.map((arg) => (arg === launcher ? "relatif/launcher" : arg))),
      /path absolut/,
    );
    assert.throws(
      () => parseRunnerArgs(valid.map((arg) => (arg === "b".repeat(64) ? "B".repeat(64) : arg))),
      /launcher_sha256/,
    );
    const launcherIndex = valid.indexOf("--launcher");
    const withoutLauncher = valid.filter(
      (_, index) => index !== launcherIndex && index !== launcherIndex + 1,
    );
    assert.throws(() => parseRunnerArgs(withoutLauncher), /launcher/);
    const digestIndex = valid.indexOf("--launcher-sha256");
    const withoutDigest = valid.filter(
      (_, index) => index !== digestIndex && index !== digestIndex + 1,
    );
    assert.throws(() => parseRunnerArgs(withoutDigest), /launcher-sha256/);
  } finally {
    cleanupDir(dir);
  }
});

void test("verifyTrustedLauncher fail closed bila launcher hilang, bukan berkas, atau digest salah", () => {
  const dir = tempDir();
  try {
    assert.throws(
      () =>
        verifyTrustedLauncher({
          launcherPath: join(dir, "missing"),
          launcherSha256: "c".repeat(64),
        }),
      /tidak tersedia/,
    );
    assert.throws(
      () =>
        verifyTrustedLauncher({
          launcherPath: dir,
          launcherSha256: "c".repeat(64),
        }),
      /berkas reguler/,
    );
    const fixture = writeLauncher(dir);
    assert.throws(
      () =>
        verifyTrustedLauncher({
          launcherPath: fixture.launcherPath,
          launcherSha256: "0".repeat(64),
        }),
      /tidak cocok/,
    );
    const verified = verifyTrustedLauncher(fixture);
    assert.equal(verified.launcherSha256, fixture.launcherSha256);
    if (process.platform !== "win32") {
      const linkDir = tempDir();
      try {
        const linkPath = join(linkDir, "link-launcher");
        symlinkSync(fixture.launcherPath, linkPath);
        assert.throws(
          () =>
            verifyTrustedLauncher({
              launcherPath: linkPath,
              launcherSha256: fixture.launcherSha256,
            }),
          /symlink/,
        );
      } finally {
        cleanupDir(linkDir);
      }
    }
  } finally {
    cleanupDir(dir);
  }
});

void test("verifyTrustedLauncher menolak launcher tidak executable atau dapat ditulis orang lain di POSIX", () => {
  if (process.platform === "win32") return;
  const dir = tempDir();
  try {
    const noExec = writeLauncher(dir, "#!/bin/sh\nexit 0\n", 0o644);
    assert.throws(() => verifyTrustedLauncher(noExec), /tidak dapat dieksekusi/);
    const writable = writeLauncher(dir, "#!/bin/sh\nexit 1\n", 0o775);
    assert.throws(() => verifyTrustedLauncher(writable), /dapat ditulis/);
  } finally {
    cleanupDir(dir);
  }
});

void test("launcher hilang gagal tertutup sebelum stdin dibaca atau spawn dipanggil", async () => {
  const dir = tempDir();
  try {
    let stdinTouched = false;
    const stdin = touchedStdin(() => {
      stdinTouched = true;
    });
    const fake = fakeSpawn();
    await assert.rejects(
      () =>
        runStartJitRunner(validArgv(join(dir, "missing"), "d".repeat(64)), {
          stdin,
          spawnImpl: fake.spawnImpl,
          env: { PATH: process.env["PATH"] },
        }),
      /Launcher VM penerima yang dipin tidak tersedia/,
    );
    assert.equal(stdinTouched, false);
    assert.equal(fake.calls.length, 0);
  } finally {
    cleanupDir(dir);
  }
});

void test("digest launcher salah gagal tertutup sebelum stdin rahasia dibaca", async () => {
  const dir = tempDir();
  try {
    const fixture = writeLauncher(dir);
    let stdinTouched = false;
    const stdin = touchedStdin(() => {
      stdinTouched = true;
    });
    const fake = fakeSpawn();
    await assert.rejects(
      () =>
        runStartJitRunner(validArgv(fixture.launcherPath, "0".repeat(64)), {
          stdin,
          spawnImpl: fake.spawnImpl,
          env: {},
        }),
      /tidak cocok/,
    );
    assert.equal(stdinTouched, false);
    assert.equal(fake.calls.length, 0);
  } finally {
    cleanupDir(dir);
  }
});

void test("kontrak adapter mengirim JIT hanya lewat stdin tanpa argv, shell, env host, atau berkas", async () => {
  const dir = tempDir();
  try {
    const fixture = writeLauncher(dir);
    const secret = "encoded-jit-config-rahasia";
    const fake = fakeSpawn();
    const result = await runStartJitRunner(
      validArgv(fixture.launcherPath, fixture.launcherSha256),
      {
        stdin: fakeStdin(["encoded-jit-", "config-rahasia\n"]),
        spawnImpl: fake.spawnImpl,
        env: {
          PATH: process.env["PATH"],
          GITHUB_TOKEN: "token-host-tidak-boleh-bocor",
          JIT_CONFIG: secret,
        },
      },
    );
    assert.equal(result.started, true);
    assert.equal(result.runKey, "100-1");
    assert.equal(result.runnerId, 888);
    assert.equal(result.launcherSha256, fixture.launcherSha256);
    assert.equal(fake.calls.length, 1);
    const call = fake.calls[0];
    assert.ok(call);
    assert.equal(call.command, fixture.launcherPath);
    assert.equal(call.options.shell, false);
    assert.equal(call.options.detached, false);
    assert.deepEqual(call.args, [
      "--config-stdin",
      "--run-key",
      "100-1",
      "--runner-id",
      "888",
      "--runner-label",
      "gemastik-ephemeral-100-1-777-abcdef",
    ]);
    assert.equal(call.args.join(" ").includes(secret), false);
    assert.equal(Object.values(call.options.env).join(" ").includes(secret), false);
    assert.equal(Object.hasOwn(call.options.env, "GITHUB_TOKEN"), false);
    assert.equal(Object.hasOwn(call.options.env, "JIT_CONFIG"), false);
    assert.equal(call.input.toString("utf8"), secret);
    assert.equal(JSON.stringify(result).includes(secret), false);
  } finally {
    cleanupDir(dir);
  }
});

void test("launcher gagal tidak membocorkan JIT config dan menolak sinyal", async () => {
  const dir = tempDir();
  try {
    const fixture = writeLauncher(dir);
    const secret = "encoded-jit-config-super-rahasia";
    const fake = fakeSpawn({ code: 7, stderr: `gagal memproses ${secret}\n` });
    await assert.rejects(
      () =>
        launchReceiverVm({
          runKey: "100-1",
          runnerId: 888,
          runnerLabel: "gemastik-ephemeral-100-1-777-abcdef",
          jitConfig: secret,
          launcherPath: fixture.launcherPath,
          launcherSha256: fixture.launcherSha256,
          spawnImpl: fake.spawnImpl,
          env: {},
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /kode 7/);
        assert.match(error.message, /\[REDACTED\]/);
        assert.equal(error.message.includes(secret), false);
        return true;
      },
    );
    const signaled = fakeSpawn({ code: null, signal: "SIGKILL" });
    await assert.rejects(
      () =>
        launchReceiverVm({
          runKey: "100-1",
          runnerId: 888,
          runnerLabel: "gemastik-ephemeral-100-1-777-abcdef",
          jitConfig: secret,
          launcherPath: fixture.launcherPath,
          launcherSha256: fixture.launcherSha256,
          spawnImpl: signaled.spawnImpl,
          env: {},
        }),
      /sinyal SIGKILL/,
    );
  } finally {
    cleanupDir(dir);
  }
});

void test("validasi JIT menolak kosong, whitespace, kontrol, dan ukuran berlebih sebelum spawn", async () => {
  assert.equal(validateJitConfig("abc\n"), "abc");
  assert.throws(() => validateJitConfig(""), /tidak valid/);
  assert.throws(() => validateJitConfig("a\nb"), /tidak valid/);
  assert.throws(() => validateJitConfig("a b"), /tidak valid/);
  assert.throws(() => validateJitConfig("a\0b"), /tidak valid/);
  assert.throws(() => validateJitConfig("a".repeat(1024 * 1024 + 1)), /melebihi batas/);
  await assert.rejects(
    () => readJitConfigFromStdin(fakeStdin(["a".repeat(1024 * 1024 + 1)])),
    /melebihi batas/,
  );
  let calls = 0;
  await assert.rejects(
    () =>
      launchReceiverVm({
        runKey: "100-1",
        runnerId: 888,
        runnerLabel: "gemastik-ephemeral-100-1-777-abcdef",
        jitConfig: "a b",
        launcherPath: "/opt/launcher",
        launcherSha256: "a".repeat(64),
        spawnImpl: () => {
          calls += 1;
          throw new Error("spawn tidak boleh dipanggil");
        },
      }),
    /Konfigurasi JIT tidak valid/,
  );
  assert.equal(calls, 0);
  assert.deepEqual(buildLauncherArgs({ runKey: "100-1", runnerId: 1, runnerLabel: "label" }), [
    "--config-stdin",
    "--run-key",
    "100-1",
    "--runner-id",
    "1",
    "--runner-label",
    "label",
  ]);
  assert.deepEqual(
    buildLauncherEnvironment({
      PATH: "/usr/bin",
      GITHUB_TOKEN: "rahasia",
      JIT_CONFIG: "rahasia",
    }),
    { PATH: "/usr/bin" },
  );
});

void test("CLI dengan argumen workflow lama tanpa launcher gagal tertutup tanpa membocorkan JIT", () => {
  const secret = "encoded-jit-config-cli-rahasia";
  const result = spawnSync(
    process.execPath,
    [
      scriptPath,
      "--run-key",
      "100-1",
      "--runner-id",
      "888",
      "--runner-label",
      "gemastik-ephemeral-100-1-777-abcdef",
      "--config-stdin",
    ],
    { input: secret, encoding: "utf8" },
  );
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /launcher/);
  assert.equal(result.stderr.includes(secret), false);
});

void test("CLI dengan launcher tidak tersedia gagal tertutup tanpa membaca atau mencetak secret", () => {
  const dir = tempDir();
  const secret = "encoded-jit-config-cli-rahasia";
  try {
    const result = spawnSync(
      process.execPath,
      [scriptPath, ...validArgv(join(dir, "tidak-ada"), "e".repeat(64))],
      { input: secret, encoding: "utf8" },
    );
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Launcher VM penerima yang dipin tidak tersedia/);
    assert.equal(result.stderr.includes(secret), false);
  } finally {
    cleanupDir(dir);
  }
});
