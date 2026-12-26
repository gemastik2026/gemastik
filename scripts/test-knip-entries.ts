import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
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

function webPlatformReachable(root: string, dir: string): Set<string> {
  const files = new Set(
    execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", dir], {
      cwd: root,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean)
      .map((file) => posix.relative(dir, file))
      .filter((file) => /\.tsx?$/.test(file) && existsSync(join(root, dir, file))),
  );
  const reachable = new Set([...files].filter((f) => /^tests\/.*\.test\.tsx?$/.test(f)));
  for (const file of reachable) {
    const imports = ts.preProcessFile(
      readFileSync(join(root, dir, file), "utf8"),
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
  return reachable;
}

void test("entry internal web Platform harus memiliki pemanggil dari suite tes", () => {
  const dir = "systems/platform/web";
  const config = knipSchema.parse(JSON.parse(readFileSync("knip.json", "utf8")));
  const workspaceConfig = config.workspaces[dir];
  assert.ok(workspaceConfig);
  const entries = workspaceConfig.entry;
  const reachable = webPlatformReachable(process.cwd(), dir);
  for (const pattern of entries.filter((entry) => /^(lib|components|hooks)\//.test(entry))) {
    assert.ok(!pattern.endsWith("!"), pattern);
    const paths = globSync(pattern, { cwd: dir });
    assert.ok(paths.length > 0, pattern);
    for (const path of paths) assert.ok(reachable.has(path.replace(/\\/g, "/")), path);
  }
});

void test("berkas terhapus belum di-stage diabaikan tanpa menghilangkan berkas tracked dan untracked", () => {
  const root = mkdtempSync(join(tmpdir(), "knip-entries-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    const dir = "systems/platform/web";
    const write = (file: string, content: string): void => {
      const target = join(root, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    };
    write(`${dir}/tests/contract/deleted.test.ts`, 'import "../../src/used";\n');
    write(`${dir}/tests/unit/existing.test.ts`, 'import "../../src/tracked";\n');
    write(`${dir}/src/used.ts`, "export const used = 1;\n");
    write(`${dir}/src/tracked.ts`, "export const tracked = 1;\n");
    execFileSync("git", ["add", "."], { cwd: root });
    write(`${dir}/tests/unit/untracked.test.ts`, 'import "../../src/untracked";\n');
    write(`${dir}/src/untracked.ts`, "export const untracked = 1;\n");
    unlinkSync(join(root, `${dir}/tests/contract/deleted.test.ts`));
    const reachable = webPlatformReachable(root, dir);
    assert.ok(!reachable.has("tests/contract/deleted.test.ts"));
    assert.ok(reachable.has("src/tracked.ts"));
    assert.ok(reachable.has("tests/unit/untracked.test.ts"));
    assert.ok(reachable.has("src/untracked.ts"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
