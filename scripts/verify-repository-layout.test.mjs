import fs from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { verifyRepositoryLayout } from "./verify-repository-layout.mjs";

test("repository has one Git root, one Node lockfile, and no legacy source paths", () => {
  assert.deepEqual(verifyRepositoryLayout(path.resolve(import.meta.dirname, "..")), []);
});

test("root manifest owns the exact workspace set", async () => {
  const manifest = JSON.parse(await fs.promises.readFile(path.resolve(import.meta.dirname, "..", "package.json"), "utf8"));
  assert.deepEqual(manifest.workspaces, [
    "systems/platform/web",
    "systems/platform/mcp-runtime",
    "systems/ppid/web",
  ]);
});
