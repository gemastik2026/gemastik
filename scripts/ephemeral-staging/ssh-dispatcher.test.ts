import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  DISPATCHER_COMMANDS,
  dispatcherEnvironment,
  resolveStagingCommand,
  runSshDispatcher,
} from "./ssh-dispatcher.ts";
import type { DispatcherChildProcess, DispatcherSpawnOptions } from "./ssh-dispatcher.ts";

class FakeChildProcess extends EventEmitter implements DispatcherChildProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
}

void test("dispatcher hanya menerima tujuh perintah terdaftar lewat fixed command", () => {
  for (const command of DISPATCHER_COMMANDS) {
    assert.equal(resolveStagingCommand(`~/.gemastik/bin/${command}`), command);
    assert.equal(resolveStagingCommand(`$HOME/.gemastik/bin/${command}`), command);
    assert.equal(resolveStagingCommand(`/home/faishal/.gemastik/bin/${command}`), command);
    assert.equal(resolveStagingCommand(command), command);
  }
  for (const input of [
    undefined,
    "",
    "~/.gemastik/bin/staging-broker; id",
    "~/.gemastik/bin/staging-broker --flag",
    "/opt/gemastik-ephemeral/bin/staging-broker",
    "/tmp/staging-broker",
    "~/.gemastik/bin/../../bin/staging-broker",
    "bash -lc id",
    "staging-reserve\nid",
    "sudo staging-reserve",
  ]) {
    assert.throws(() => resolveStagingCommand(input), /tidak/i, String(input));
  }
});

void test("environment dispatcher minimal dan memakai state preview user", () => {
  const env = dispatcherEnvironment({
    command: "staging-reserve",
    home: "/home/faishal",
    env: { SSH_ORIGINAL_COMMAND: "x", GEMASTIK_BROKER_SIGNING_KEY: "rahasia" },
  });
  assert.equal(env["HOME"], "/home/faishal");
  assert.equal(env["GEMASTIK_PREVIEW_STATE_ROOT"], "/home/faishal/.gemastik/state");
  assert.equal(
    env["GEMASTIK_PREVIEW_CONTRACT"],
    "/home/faishal/.gemastik/config/preview-contract.json",
  );
  assert.equal(env["SSH_ORIGINAL_COMMAND"], undefined);
  assert.equal(env["GEMASTIK_BROKER_SIGNING_KEY"], undefined);
  const broker = dispatcherEnvironment({ command: "staging-broker", home: "/home/faishal" });
  assert.equal(broker["GEMASTIK_PREVIEW_STATE_ROOT"], undefined);
  const launcher = dispatcherEnvironment({
    command: "jit-launcher",
    home: "/home/faishal",
    env: { XDG_RUNTIME_DIR: "/run/user/1004" },
  });
  assert.equal(launcher["XDG_RUNTIME_DIR"], "/run/user/1004");
  assert.equal(launcher["DBUS_SESSION_BUS_ADDRESS"], "unix:path=/run/user/1004/bus");
});

void test("dispatcher menolak rilis hilang atau symlink keluar instalasi tanpa spawn", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "ssh-dispatcher-"));
  try {
    const home = path.join(root, "home");
    mkdirSync(home, { recursive: true });
    let spawned = 0;
    const stderr = new PassThrough();
    stderr.resume();
    const failingSpawn = (): FakeChildProcess => {
      spawned += 1;
      throw new Error("tidak boleh spawn");
    };
    const code = await runSshDispatcher({
      originalCommand: "~/.gemastik/bin/staging-reserve",
      home,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr,
      spawnProcess: failingSpawn,
    });
    assert.equal(code, 2);
    assert.equal(spawned, 0);

    const outside = path.join(root, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(path.join(outside, "preview-cli.ts"), "export {};\n");
    mkdirSync(path.join(home, ".gemastik", "releases", "v1", "lib"), { recursive: true });
    symlinkSync(
      outside,
      path.join(home, ".gemastik", "releases", "v1", "lib", "scripts"),
      process.platform === "win32" ? "junction" : "dir",
    );
    symlinkSync(
      path.join(home, ".gemastik", "releases", "v1"),
      path.join(home, ".gemastik", "current"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const code2 = await runSshDispatcher({
      originalCommand: "~/.gemastik/bin/staging-reserve",
      home,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr,
      spawnProcess: failingSpawn,
    });
    assert.equal(code2, 2);
    assert.equal(spawned, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("dispatcher meneruskan stdin ke child tanpa shell dan mengembalikan kode keluar", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "ssh-dispatcher-"));
  try {
    const home = path.join(root, "home");
    const release = path.join(home, ".gemastik", "releases", "v1");
    const scriptDir = path.join(release, "lib", "scripts", "ephemeral-staging");
    mkdirSync(scriptDir, { recursive: true });
    writeFileSync(path.join(scriptDir, "preview-cli.ts"), "export {};\n");
    symlinkSync(
      release,
      path.join(home, ".gemastik", "current"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const calls: Array<{
      command: string;
      args: readonly string[];
      options: DispatcherSpawnOptions;
    }> = [];
    const output = new PassThrough();
    let outputText = "";
    output.on("data", (chunk: Buffer) => {
      outputText += chunk.toString("utf8");
    });
    const code = await runSshDispatcher({
      originalCommand: "~/.gemastik/bin/staging-reserve",
      home,
      stdin: new PassThrough(),
      stdout: output,
      stderr: new PassThrough(),
      spawnProcess: (command, args, options) => {
        calls.push({ command, args, options });
        const child = new FakeChildProcess();
        setImmediate(() => {
          child.stdout.write("ok");
          child.emit("close", 7, null);
        });
        return child;
      },
    });
    assert.equal(code, 7);
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.ok(call);
    assert.equal(call.options.shell, false);
    assert.deepEqual(call.args.slice(1), ["staging-reserve"]);
    assert.match(call.args[0] ?? "", /preview-cli\.ts$/);
    assert.equal(outputText, "ok");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("dispatcher menjalankan jit-launcher dalam scope user untuk cgroup terdelegasi", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "ssh-dispatcher-"));
  try {
    const home = path.join(root, "home");
    const release = path.join(home, ".gemastik", "releases", "v1");
    const scriptDir = path.join(release, "lib", "scripts", "ephemeral-staging");
    mkdirSync(scriptDir, { recursive: true });
    writeFileSync(path.join(scriptDir, "broker-entry.ts"), "export {};\n");
    symlinkSync(
      release,
      path.join(home, ".gemastik", "current"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const calls: Array<{
      command: string;
      args: readonly string[];
      options: DispatcherSpawnOptions;
    }> = [];
    const code = await runSshDispatcher({
      originalCommand: "~/.gemastik/bin/jit-launcher",
      home,
      env: { XDG_RUNTIME_DIR: "/run/user/1004" },
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      spawnProcess: (command, args, options) => {
        calls.push({ command, args, options });
        const child = new FakeChildProcess();
        setImmediate(() => {
          child.emit("close", 0, null);
        });
        return child;
      },
    });
    assert.equal(code, 0);
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.ok(call);
    assert.equal(call.command, "/usr/bin/systemd-run");
    assert.deepEqual(call.args.slice(0, 5), [
      "--user",
      "--scope",
      "--quiet",
      "--",
      process.execPath,
    ]);
    assert.match(call.args[5] ?? "", /broker-entry\.ts$/);
    assert.equal(call.args[6], "jit-launcher");
    assert.equal(call.options.env["XDG_RUNTIME_DIR"], "/run/user/1004");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
