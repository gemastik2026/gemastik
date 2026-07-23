import { access, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const readSource = (file: string) => readFile(path.join(root, file), "utf8");

describe("full-stack runtime scripts", () => {
  it("provides an executable Bash controller for the entire stack", async () => {
    const file = path.join(root, "scripts/fullstack");
    await access(file);
    const source = await readSource("scripts/fullstack");
    expect((await stat(file)).mode & 0o111).not.toBe(0);
    for (const required of [
      "#!/usr/bin/env bash", ".data/runtime", "NEXT_PUBLIC_SUPABASE_URL",
      "node_modules/.bin/next", "worker/knowledge-worker.ts",
      "scripts/ollama-tunnel.sh",
      "start|stop|restart|status|logs", "ps -p", "kill -TERM", "tail -n 100 -f",
    ]) expect(source).toContain(required);
  });

  it("provides an equivalent PowerShell controller for the entire stack", async () => {
    const source = await readSource("scripts/fullstack.ps1");
    for (const required of [
      "ValidateSet('start', 'stop', 'restart', 'status', 'logs')", ".data/runtime",
      "NEXT_PUBLIC_SUPABASE_URL", "next.cmd", "knowledge-worker.ts",
      "ollama-tunnel.sh", "Start-Process", "taskkill",
      "Join-Path $RuntimeDir \"$Name.pid\"", "Join-Path $RuntimeDir \"$Name.log\"",
      "/PID $pid /T /F", "Get-Content -Wait -Tail 100",
    ]) expect(source).toContain(required);
  });

  it("can start only the Ollama tunnel for a containerized development stack", async () => {
    const source = await readSource("scripts/fullstack");

    expect(source).toContain("start_ollama()")
    expect(source).toContain('[[ "${2:-}" == "ollama" ]]')
    expect(source).toContain("start_ollama")
    expect(source).toContain('nohup setsid "$@"')
  });
});
