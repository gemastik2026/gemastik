import { describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { resolve } from "node:path";

const VERIFIER = resolve(__dirname, "../../../../../scripts/verify-lightrag-cutover.mjs");

describe("LlamaIndex Gov-Agent cutover", () => {
  it("passes the cutover verifier script", () => {
    const output = execSync(`node ${VERIFIER}`, {
      encoding: "utf-8",
      cwd: resolve(__dirname, "../.."),
    });
    expect(output).toContain("LIGHTRAG_CUTOVER_OK");
  }, 30_000);
});
