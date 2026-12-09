// @vitest-environment node

import { access, chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const readSource = (file: string) => readFile(path.join(root, file), "utf8");
const execFileAsync = promisify(execFile);

describe("full-stack runtime scripts", () => {
  it.skipIf(process.platform === "win32")(
    "provides an executable Bash controller for the entire stack",
    async () => {
      const file = path.join(root, "scripts/fullstack");
      await access(file);
      const source = await readSource("scripts/fullstack");
      expect((await stat(file)).mode & 0o111).not.toBe(0);
      for (const required of [
        "#!/usr/bin/env bash",
        ".data/runtime",
        "NEXT_PUBLIC_SUPABASE_URL",
        "node_modules/.bin/next",
        "worker/knowledge-worker.ts",
        "scripts/ollama-tunnel.sh",
        "start|stop|restart|status|logs",
        "ps -p",
        "kill -TERM",
        "tail -n 100 -f",
      ])
        expect(source).toContain(required);
    },
  );

  it("provides an equivalent PowerShell controller for the entire stack", async () => {
    const source = await readSource("scripts/fullstack.ps1");
    for (const required of [
      "ValidateSet('start', 'stop', 'restart', 'status', 'logs')",
      ".data/runtime",
      "NEXT_PUBLIC_SUPABASE_URL",
      "next.cmd",
      "knowledge-worker.ts",
      "ollama-tunnel.sh",
      "Start-Process",
      "taskkill",
      'Join-Path $RuntimeDir "$Name.pid"',
      'Join-Path $RuntimeDir "$Name.log"',
      "/PID $pid /T /F",
      "Get-Content -Wait -Tail 100",
    ])
      expect(source).toContain(required);
  });

  it("can start only the Ollama tunnel for a containerized development stack", async () => {
    const source = await readSource("scripts/fullstack");

    expect(source).toContain("start_ollama()");
    expect(source).toContain('[[ "${2:-}" == "ollama" ]]');
    expect(source).toContain("start_ollama");
    expect(source).toContain('nohup setsid "$@"');
  });

  it.skipIf(process.platform === "win32")(
    "clears stale Next dev artifacts before starting the web server",
    async () => {
      const script = path.join(root, "scripts/dev-with-cache-recovery.sh");
      const packageJson = JSON.parse(await readSource("package.json")) as {
        scripts?: { dev?: string };
      };
      const sandbox = await mkdtemp(path.join(tmpdir(), "gemastik-next-dev-"));
      const fakeBin = path.join(sandbox, "bin");
      const devDir = path.join(sandbox, ".next", "dev");
      const fakeNext = path.join(fakeBin, "next");

      try {
        expect(packageJson.scripts?.dev).toBe("sh scripts/dev-with-cache-recovery.sh --webpack");
        await mkdir(fakeBin, { recursive: true });
        await mkdir(devDir, { recursive: true });
        await writeFile(path.join(devDir, "stale-cache.sst"), "stale");
        await writeFile(fakeNext, '#!/bin/sh\nprintf "fake-next:%s\\n" "$*"\n');
        await chmod(fakeNext, 0o755);

        const result = await execFileAsync(script, ["--hostname", "0.0.0.0"], {
          cwd: sandbox,
          env: {
            ...process.env,
            NEXT_DEV_DIR: devDir,
            PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
          },
        });

        await expect(access(path.join(devDir, "stale-cache.sst"))).rejects.toThrow();
        expect(result.stdout).toContain("fake-next:dev --hostname 0.0.0.0");
      } finally {
        await rm(sandbox, { recursive: true, force: true });
      }
    },
  );
});
