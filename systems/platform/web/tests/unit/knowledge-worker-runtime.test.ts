import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const workerSource = readFileSync(
  resolve(process.cwd(), "worker/knowledge-worker.ts"),
  "utf8",
);

describe("knowledge worker runtime dependency boundary", () => {
  it("does not import the UI-bound Knowledge service", () => {
    expect(workerSource).not.toContain("@/lib/knowledge/service");
    expect(workerSource).toContain("@/lib/knowledge/storage-cleanup");
  });

  it("keeps storage cleanup free of Next.js and React runtime imports", () => {
    const cleanupSource = readFileSync(
      resolve(process.cwd(), "lib/knowledge/storage-cleanup.ts"),
      "utf8",
    );
    expect(cleanupSource).not.toMatch(/(?:next\/|react)/);
  });
});
