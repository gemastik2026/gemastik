import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("full-stack Ollama tunnel ownership", () => {
  it("recognizes the SSH process after the tunnel wrapper execs into ssh", async () => {
    const script = await readFile(path.join(process.cwd(), "scripts/fullstack"), "utf8");

    expect(script).toContain('ollama) echo "ssh"');
    expect(script).toContain("127.0.0.1:${OLLAMA_TUNNEL_PORT}:127.0.0.1:11434");
    expect(script).toContain("127.0.0.1:19621:127.0.0.1:9621");
    expect(script).toContain("127.0.0.1:13002:127.0.0.1:3002");
    expect(script).toContain('*"ai-server"* ]]');
  });
});
