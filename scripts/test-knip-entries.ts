import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, globSync } from "node:fs";
import { posix } from "node:path";
import test from "node:test";
import ts from "typescript";
import { z } from "zod";

const knipSchema = z
  .object({
    workspaces: z.record(
      z.string(),
      z
        .object({
          entry: z.array(z.string()),
        })
        .loose(),
    ),
  })
  .loose();

void test("entry internal web Platform harus memiliki pemanggil dari suite tes", () => {
  const dir = "systems/platform/web";
  const config = knipSchema.parse(JSON.parse(readFileSync("knip.json", "utf8")));
  const workspaceConfig = config.workspaces[dir];
  assert.ok(workspaceConfig);
  const entries = workspaceConfig.entry;
  const files = new Set(
    execFileSync("git", ["ls-files", "-z", dir], { encoding: "utf8" })
      .split("\0")
      .map((f) => f.slice(dir.length + 1))
      .filter((f) => /\.tsx?$/.test(f)),
  );
  const reachable = new Set([...files].filter((f) => /^tests\/.*\.test\.tsx?$/.test(f)));
  for (const file of reachable) {
    const imports = ts.preProcessFile(
      readFileSync(posix.join(dir, file), "utf8"),
      true,
      true,
    ).importedFiles;
    for (const { fileName: name } of imports) {
      if (!name.startsWith(".") && !name.startsWith("@/")) continue;
      const stem = name.startsWith("@/") ? name.slice(2) : posix.join(posix.dirname(file), name);
      const match = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
        .map((suffix) => stem + suffix)
        .find((candidate) => files.has(candidate));
      if (match) reachable.add(match);
    }
  }
  for (const pattern of entries.filter((entry) => /^(lib|components|hooks)\//.test(entry))) {
    assert.ok(!pattern.endsWith("!"), pattern);
    const paths = globSync(pattern, { cwd: dir });
    assert.ok(paths.length > 0, pattern);
    for (const path of paths) assert.ok(reachable.has(path.replace(/\\/g, "/")), path);
  }
});
