import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { markdownPolicy } from "./ci/markdown.ts";

assert.equal(markdownPolicy("README.md"), "forbidden");
assert.equal(markdownPolicy("AGENTS.md"), "forbidden");
assert.equal(markdownPolicy("docs/README.md"), "forbidden");
assert.equal(markdownPolicy("plans/ci-main.md"), "forbidden");
assert.equal(markdownPolicy("evidence/laporan.markdown"), "forbidden");
assert.equal(markdownPolicy("notes.MD"), "forbidden");
assert.equal(markdownPolicy("notes.Markdown"), "forbidden");
assert.equal(markdownPolicy("catatan.txt"), null);

const cwd = mkdtempSync(join(tmpdir(), "zero-comments-"));
function write(name: string, value: string): void {
  const path = join(cwd, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}
function verify(code: number, env: NodeJS.ProcessEnv = process.env): string {
  const run = spawnSync(process.execPath, [join(import.meta.dirname, "verify-comments.ts")], {
    cwd,
    env,
    encoding: "utf8",
  });
  assert.equal(run.status, code, run.stderr);
  return run.stderr;
}
type Failure = [name: string, value: string, row: number, column: number, category?: string];
try {
  execFileSync("git", ["init", "-q"], { cwd });
  write("safe.ts", '#!/usr/bin/env node\nconst r = /https?:\\/\\//; const s = "// @ts-ignore";');
  write("safe.css", 'a { color: #123; content: "/*"; }');
  write("safe.sh", "#!/bin/sh\ncat <<'DATA'\n# data\nDATA\n");
  write("safe.py", '#!/usr/bin/env python3\nmessage = "# noqa"\n');
  write("safe.sql", "select '--', $$/* literal */$$;");
  write("safe.env", 'COLOR="#fff"\nUNQUOTED=#123\nURL=https://example.com/#anchor');
  write("safe.yml", 'url: "https://example.com/#heading"\nrun: true');
  write(
    ".github/workflows/safe.yml",
    [
      "name: Safe",
      "on: workflow_dispatch",
      "permissions:",
      "  contents: read # izin: baca-repo",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0",
      "",
    ].join("\n"),
  );
  write("safe.html", '<script>const url = "https://example.com";</script>');
  execFileSync("git", ["add", "."], { cwd });
  verify(0);
  verify(2, { ...process.env, PYTHONHOME: cwd });
  write("untracked-safe.ts", "export const value = 1;");
  verify(0);
  write("deleted-unstaged.ts", "// note");
  execFileSync("git", ["add", "deleted-unstaged.ts"], { cwd });
  unlinkSync(join(cwd, "deleted-unstaged.ts"));
  const deletedOutput = verify(0);
  assert.ok(!deletedOutput.includes("deleted-unstaged.ts"), deletedOutput);
  write("tracked-existing.ts", "// note");
  execFileSync("git", ["add", "tracked-existing.ts"], { cwd });
  const trackedOutput = verify(1);
  assert.ok(trackedOutput.includes("tracked-existing.ts:1:1 comment"), trackedOutput);
  assert.ok(!trackedOutput.includes("deleted-unstaged.ts"), trackedOutput);
  unlinkSync(join(cwd, "tracked-existing.ts"));
  const failures: Failure[] = [
    ["README.md", "# Panduan", 1, 1, "forbidden Markdown"],
    ["AGENTS.md", "<!-- docs -->", 1, 1, "forbidden Markdown"],
    ["docs/README.md", "# Panduan", 1, 1, "forbidden Markdown"],
    ["notes.MD", "# Catatan", 1, 1, "forbidden Markdown"],
    ["plans-extra/AGENTS.md", "", 1, 1, "forbidden Markdown"],
    ["plans/ci-main.md", "# Rencana", 1, 1, "forbidden Markdown"],
    ["plans/nested/desain.md", "# Desain", 1, 1, "forbidden Markdown"],
    ["evidence/laporan.markdown", "# Laporan", 1, 1, "forbidden Markdown"],
    ["nested/evidence/report.mdx", "", 1, 1, "forbidden Markdown"],
    ["notes.Markdown", "", 1, 1, "forbidden Markdown"],
    ["module.pyi", "x: int # ty: ignore", 1, 8, "suppression"],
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
    [
      ".github/workflows/free.yml",
      "jobs:\n  test:\n    steps:\n      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0 extra\n",
      4,
      73,
    ],
    [
      ".github/workflows/free-permission.yml",
      "permissions:\n  contents: read # catatan bebas\n",
      2,
      18,
    ],
    [".github/workflows/version-elsewhere.yml", "name: Test # v1.2.3\n", 1, 12],
    [".github/workflows/test.yml", "steps:\n  - run: |\n      echo x\n      # x", 4, 7],
    ["any.py", "from typing import Any as Escape", 1, 20, "suppression"],
    ["alias.py", "import typing as t\nvalue: t.Any", 2, 8, "suppression"],
    ["bypass.py", "import typing\n@typing.no_type_check\ndef f(): pass", 2, 2, "suppression"],
    ["cast.py", "from typing import cast as disguise", 1, 20, "suppression"],
    ["false-pass.py", "assert True", 1, 1, "vacuous assertion"],
    ["quoted.py", 'import typing as t\nx: "t.Any"', 2, 1, "suppression"],
    ["callback.py", "def f(cb: Callable[..., int]) -> int: return cb()", 1, 7, "suppression"],
    ["empty_test.py", "def test_fake() -> None: pass", 1, 1, "suppression"],
    [
      "fake_raise.py",
      "with pytest.raises(ValueError):\n    raise ValueError()",
      1,
      1,
      "suppression",
    ],
    ["mock_module.py", 'sys.modules["hidden"] = mock', 1, 1, "suppression"],
    ["skip.py", "import pytest as p\np.mark.skipif(True)", 2, 1, "suppression"],
    ["silence.py", 'import warnings\nwarnings.simplefilter("ignore")', 2, 1, "suppression"],
    ["filter.py", "from warnings import filterwarnings as hide", 1, 22, "suppression"],
    ["pytest-filter.py", 'pytest.mark.filterwarnings("ignore")', 1, 1, "suppression"],
    ["xfail.py", "from pytest import xfail as hide", 1, 20, "suppression"],
    ["dynamic.py", 'getattr(typing, "Any")', 1, 1, "suppression"],
    ["exclude.py", "collect_ignore = ['test_app.py']", 1, 1, "suppression"],
    ["hook.py", "def pytest_collection_modifyitems(items): items.clear()", 1, 1, "suppression"],
    ["string.py", 'f"message"', 1, 1, "docstring"],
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
    ["shebang.ts", "#!/bin/false\n", 1, 1],
    ["invalid.py", "if", 1, 3, "invalid"],
    ["unrecognized.xyz", "nothing", 1, 1, "unknown format"],
  ];
  for (const [name, value] of failures) write(name, value);
  const output = verify(1);
  for (const [name, , row, column, category = "comment"] of failures) {
    const expected = `${name}:${String(row)}:${String(column)} ${category}`;
    assert.ok(output.includes(expected), expected + "\n" + output);
  }
  console.log(`${String(failures.length)} negative cases passed`);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
