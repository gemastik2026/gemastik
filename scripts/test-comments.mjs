import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

const cwd = mkdtempSync(join(tmpdir(), "zero-comments-"));
function write(name, value) {
  const path = join(cwd, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}
function verify(code, env = process.env) {
  const run = spawnSync(process.execPath, [join(import.meta.dirname, "verify-comments.mjs")], {
    cwd,
    env,
    encoding: "utf8",
  });
  assert.equal(run.status, code, run.stderr);
  return run.stderr;
}
try {
  execFileSync("git", ["init", "-q"], { cwd });
  write("safe.mjs", '#!/usr/bin/env node\nconst r = /https?:\\/\\//; const s = "// @ts-ignore";');
  write("safe.css", 'a { color: #123; content: "/*"; }');
  write("safe.sh", "#!/bin/sh\ncat <<'DATA'\n# data\nDATA\n");
  write("safe.py", '#!/usr/bin/env python3\nmessage = "# noqa"\n');
  write("safe.sql", "select '--', $$/* literal */$$;");
  write("safe.env", 'COLOR="#fff"\nUNQUOTED=#123\nURL=https://example.com/#anchor');
  write("safe.yml", 'url: "https://example.com/#heading"\nrun: true');
  write("safe.html", '<script>const url = "https://example.com";</script>');
  write("AGENTS.md", "<!-- docs -->");
  execFileSync("git", ["add", "."], { cwd });
  verify(0);
  verify(2, { ...process.env, PYTHONHOME: cwd });
  const failures = [
    ["tests/unit.test.ts", "let x=0; // eslint-disable-line", 1, 10, "suppression"],
    ["a.tsx", "const x=<p>{/* note */}</p>", 1, 13],
    ["a.js", "/** note */", 1, 1],
    ["a.css", "a{ /* note */ }", 1, 4],
    ["a.html", "<!-- note -->", 1, 1],
    ["handler.html", '<button onclick="/* x */ return false">x</button>', 1, 18],
    ["style.html", '<p style="color: red; /* x */">x</p>', 1, 23],
    ["compose.yml", 'services:\n  x:\n    command: ["sh", "-c", "echo x # note"]', 3, 35],
    ["fake.png", "// note", 1, 1, "invalid binary format"],
    [
      ".github/workflows/python.yml",
      "steps:\n  - shell: python\n    run: |\n      # note\n      print(1)\n",
      4,
      7,
    ],
    [
      "packages/mcp-apps/src/ui-generated.ts",
      'export const FORM_APP_HTML = "<style>/* note */</style>";',
      1,
      38,
    ],
    ["b.html", "<script>// x\n</script>", 1, 9],
    ["a.sh", "echo test # x", 1, 11],
    ["heredoc.sh", "bash <<'EOF'\n# note\nEOF", 2, 1],
    ["inline.sh", "sh -c 'echo x # note'", 1, 15],
    ["inline-python.sh", "python -c 'x=1 # note'", 1, 16],
    ["inline-node.sh", "node -e '// note'", 1, 10],
    ["flags.sh", "sh -eu -c 'echo x # note'", 1, 19],
    ["python-flags.sh", "python3 -u -c 'x=1 # note'", 1, 20],
    ["node-flags.sh", "node --input-type=module -e '// note'", 1, 30],
    ["wrapped.sh", "sudo bash <<'EOF'\n# note\nEOF", 2, 1],
    ["a.bats", '@test "a" {\n  # x\n  true\n}', 2, 3],
    ["Dockerfile", "FROM alpine\nRUN echo test # x", 2, 15],
    ["inline.Dockerfile", 'FROM alpine\nRUN ["node", "-e", "// note"]', 2, 21],
    ["health.Dockerfile", 'FROM alpine\nHEALTHCHECK CMD ["python", "-c", "# note"]', 2, 35],
    ["a.yml", "a: 1 # x", 1, 6],
    [".github/workflows/test.yml", "steps:\n  - run: |\n      echo x\n      # x", 4, 7],
    ["a.py", '"""note"""', 1, 1, "docstring"],
    ["b.py", "x=1 # type: ignore", 1, 5, "suppression"],
    ["a.sql", "select 1; -- noqa", 1, 11, "suppression"],
    [
      "escaped-body.sql",
      "create function f() returns void language plpgsql as E'begin\n-- note\nend;';",
      2,
      1,
    ],
    ["do.sql", "do language plpgsql $$\nbegin\n  -- note\nend;\n$$;", 3, 3],
    [
      "quoted.sql",
      "create function f() returns void language plpgsql as 'begin\n-- note\nend;';",
      2,
      1,
    ],
    [
      "body.sql",
      "create function f() returns void language plpgsql as $$\nbegin\n  -- note\nend;\n$$;",
      3,
      3,
    ],
    ["a.feature", "Feature: Test\n  # x", 2, 3],
    ["a.toml", "a=1 # x", 1, 5],
    ["a.env", "X=value # x", 1, 9],
    ["a.conf", "  # x", 1, 3],
    ["tsconfig.json", "{ /* note */ }", 1, 3],
    ["a.patch", "--- a/a.py\n+++ b/a.py\n@@ -0,0 +1 @@\n+# x\n", 4, 2],
    ["doc.patch", '--- a/a.py\n+++ b/a.py\n@@ -0,0 +1 @@\n+"""note"""\n', 4, 2, "docstring"],
    ["block.patch", "--- a/a.ts\n+++ b/a.ts\n@@ -0,0 +1,2 @@\n+/* note\n+ */\n", 4, 2],
    ["a.puml", "@startuml\n' x\n@enduml", 2, 1],
    [".gitignore", "# x", 1, 1],
    ["requirements.lock", "a==1 # x", 1, 6],
    ["eslint-suppressions.json", "{}", 1, 1, "suppression"],
    ["bad.ts", "// @ts-expect-error\nconst x:number='';", 1, 1, "suppression"],
    ["tsignore.ts", "// @ts-ignore\nconst x:number='';", 1, 1, "suppression"],
    ["tsnocheck.ts", "// @ts-nocheck\nconst x:number='';", 1, 1, "suppression"],
    ["format.js", "// prettier-ignore\nlet x=1;", 1, 1, "suppression"],
    ["format.py", "# fmt: off\nx=1", 1, 1, "suppression"],
    ["coverage.js", "/* istanbul ignore next */\nfunction f() {}", 1, 1, "suppression"],
    ["bad.mjs", "#!/bin/false\n", 1, 1],
    ["invalid.py", "if", 1, 3, "invalid"],
    ["unrecognized.xyz", "nothing", 1, 1, "unknown format"],
    ["missing.ts", "", 1, 1, "ENOENT"],
  ];
  for (const [name, value] of failures) write(name, value);
  execFileSync("git", ["add", "missing.ts"], { cwd });
  unlinkSync(join(cwd, "missing.ts"));
  const output = verify(1);
  for (const [name, , row, column, category = "comment"] of failures) {
    const expected = name + ":" + row + ":" + column + " " + category;
    assert.ok(output.includes(expected), expected + "\n" + output);
  }
  console.log(failures.length + " negative cases passed");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
