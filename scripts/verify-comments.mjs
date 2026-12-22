import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, openSync, closeSync, fstatSync, constants, lstatSync } from "node:fs";
import { basename, extname } from "node:path";
import { fileURLToPath } from "node:url";
import tseslint from "typescript-eslint";
import ts from "typescript";
import { DockerfileParser } from "dockerfile-ast";
import { parse as html } from "parse5";
import postcss from "postcss";
import { Parser, parseDocument, visit, isScalar, isSeq } from "yaml";
import { markdownPolicy } from "./ci/markdown.mjs";

const files = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  { encoding: "utf8" },
)
  .split("\0")
  .filter(Boolean);
const issues = [],
  tasks = [];
const decoder = new TextDecoder("utf-8", { fatal: true });
const js = /\.[cm]?[jt]sx?$/i;
function scan(path, source, formatPath = path, mapLocation) {
  const name = basename(formatPath),
    ext = extname(formatPath).slice(1).toLowerCase();
  function location(index) {
    if (mapLocation) return mapLocation(index);
    const lines = source.slice(0, index).split("\n");
    return [lines.length, lines.at(-1).length + 1];
  }
  function issue(index, text = "", kind = "comment") {
    issues.push([
      path,
      ...location(index),
      /disable|ignore|@ts-|noqa|istanbul|c8 |pragma|biome-|deno-lint|fmt:\s*off|coverage:\s*off/i.test(
        text,
      )
        ? "suppression"
        : kind,
    ]);
  }
  function queue(kind, text = source, index = 0, allowed = []) {
    const [row, col] = location(index);
    tasks.push([path, kind, text, row - 1, col - 1, allowed]);
  }
  function javascript(text, index, filePath) {
    if (text.startsWith("#!") && (index || !/^#!\/usr\/bin\/env node(?:\n|$)/.test(text)))
      issue(index);
    const { ast } = tseslint.parser.parseForESLint(text, {
      filePath,
      comment: true,
      range: true,
      loc: true,
      ecmaFeatures: { jsx: true },
    });
    for (const token of ast.comments) issue(index + token.range[0], token.value);
    return ast;
  }
  function executableArray(command, raw, index, locate) {
    if (!Array.isArray(command) || !command.every((item) => typeof item === "string"))
      throw Error();
    const args = command[0] === "CMD" ? command.slice(1) : command;
    const executable = basename(args[0] ?? "");
    const position = (value, argumentIndex) => {
      if (locate) return locate(argumentIndex + (command[0] === "CMD" ? 1 : 0));
      const encoded = JSON.stringify(value).slice(1, -1);
      const start = raw.indexOf(encoded);
      if (start < 0) throw Error();
      return index + start;
    };
    if (executable === "CMD-SHELL" && typeof args[1] === "string") {
      queue("shell", args[1], position(args[1], 1));
      return;
    }
    const interpreterIndex = ["sudo", "env", "exec", "command", "timeout", "docker"].includes(
      executable,
    )
      ? args.findIndex(
          (arg, index) =>
            index > 0 && /^(?:sh|bash|node|python(?:3(?:\.\d+)?)?)$/.test(basename(arg)),
        )
      : 0;
    if (interpreterIndex < 0) return;
    const interpreter = basename(args[interpreterIndex]);
    const flag = args.findIndex(
      (arg, index) => index > interpreterIndex && ["-c", "-e", "--eval"].includes(arg),
    );
    if (flag < 0) return;
    const mode = args[flag];
    const script = args[flag + 1];
    if (typeof script !== "string") return;
    if (/^node(?:\.exe)?$/.test(interpreter) && ["-e", "--eval"].includes(mode)) {
      javascript(script, position(script, flag + 1), "embedded.js");
    } else if (/^python(?:3(?:\.\d+)?)?$/.test(interpreter) && mode === "-c") {
      queue("py", script, position(script, flag + 1));
    } else if (["bash", "sh"].includes(interpreter) && mode === "-c") {
      queue("shell", script, position(script, flag + 1));
    }
  }
  function css(text, index) {
    postcss
      .parse(text)
      .walkComments((token) => issue(index + token.source.start.offset, token.text));
  }
  function markup(node) {
    const loc = node.sourceCodeLocation;
    if (node.nodeName === "#comment") issue(loc.startOffset, node.data);
    for (const attr of node.attrs ?? []) {
      if (!/^on[a-z]+$/.test(attr.name) && attr.name !== "style") continue;
      const attrLoc = loc?.attrs?.[attr.name];
      if (!attrLoc) continue;
      const raw = source.slice(attrLoc.startOffset, attrLoc.endOffset);
      const prefix = /^[^=]+\s*=\s*["']?/.exec(raw);
      if (!prefix) continue;
      const start = attrLoc.startOffset + prefix[0].length;
      if (attr.name === "style") css("x{" + attr.value + "}", start - 2);
      else {
        const wrapper = "function handler(event){";
        javascript(wrapper + attr.value + "}", start - wrapper.length, "handler.js");
      }
    }
    if (["script", "style"].includes(node.tagName)) {
      const start = loc.startTag.endOffset,
        text = source.slice(start, loc.endTag.startOffset);
      const type = node.attrs.find((a) => a.name === "type")?.value ?? "";
      if (node.tagName === "style") css(text, start);
      else if (/json|importmap/.test(type)) JSON.parse(text);
      else javascript(text, start, "script.js");
    }
    if (node.content) markup(node.content);
    node.childNodes?.forEach(markup);
  }
  if (/^eslint-suppressions.*\.json$/i.test(name)) issue(0, "ignore");
  if (js.test(name)) {
    const ast = javascript(source, 0, formatPath);
    if (path === "packages/mcp-apps/src/ui-generated.ts") {
      for (const node of ast.body) {
        const declarations = node.declaration?.declarations;
        if (!declarations) throw Error();
        for (const declaration of declarations) {
          const literal = declaration.init;
          if (literal?.type !== "Literal" || typeof literal.value !== "string") throw Error();
          scan(path, literal.value, "generated.html", (index) =>
            location(literal.range[0] + JSON.stringify(literal.value.slice(0, index)).length - 1),
          );
        }
      }
    }
    return;
  }
  if (ext === "ndjson" || ext === "jsonl") {
    for (const line of source.split("\n")) {
      if (line.trim()) JSON.parse(line);
    }
    return;
  }
  if (ext === "json" || name.endsWith(".json.template")) {
    const scanner = ts.createScanner(
      ts.ScriptTarget.Latest,
      false,
      ts.LanguageVariant.Standard,
      source,
    );
    for (
      let token = scanner.scan();
      token !== ts.SyntaxKind.EndOfFileToken;
      token = scanner.scan()
    ) {
      if (
        [ts.SyntaxKind.SingleLineCommentTrivia, ts.SyntaxKind.MultiLineCommentTrivia].includes(
          token,
        )
      )
        issue(scanner.getTokenPos(), scanner.getTokenText());
    }
    if (/^tsconfig.*\.json$/.test(name)) {
      if (ts.parseConfigFileTextToJson(path, source).error) throw Error();
      return;
    }
    return JSON.parse(source);
  }
  if (ext === "html")
    return markup(
      html(source, {
        sourceCodeLocationInfo: true,
        onParseError: (e) => {
          if (e.code !== "missing-doctype") issue(e.startOffset, "", "invalid HTML");
        },
      }),
    );
  if (ext === "css") return css(source, 0);
  if (["yaml", "yml"].includes(ext)) {
    const isPinnedUsesLine = (before) => {
      const match = before.trim().match(/^(?:-\s+)?uses:\s+(\S+)$/);
      if (!match) return false;
      const reference = match[1];
      const at = reference.lastIndexOf("@");
      if (at <= 0) return false;
      const action = reference.slice(0, at);
      const sha = reference.slice(at + 1);
      const parts = action.split("/");
      return (
        parts.length >= 2 &&
        parts.every((part) => part.length > 0 && /^[A-Za-z0-9_.-]+$/.test(part)) &&
        /^[0-9a-f]{40}$/.test(sha)
      );
    };
    const allowedYamlComment = (offset, text) => {
      if (!path.startsWith(".github/workflows/")) return false;
      const lineStart = source.lastIndexOf("\n", offset - 1) + 1;
      const lineEnd = source.indexOf("\n", offset);
      const line = source.slice(lineStart, lineEnd < 0 ? source.length : lineEnd);
      const before = line.slice(0, offset - lineStart);
      const after = line.slice(offset - lineStart);
      const comment = text.trim();
      if (after.trim() !== comment) return false;
      if (isPinnedUsesLine(before) && /^# v\d+\.\d+\.\d+$/.test(comment)) return true;
      if (
        /^\s*[a-z-]+:\s+(?:read|write|none)\s*$/.test(before) &&
        /^# izin: [a-z0-9-]+$/.test(comment)
      ) {
        const indent = before.match(/^\s*/)[0].length;
        const lines = source.slice(0, lineStart).split("\n");
        for (let index = lines.length - 1; index >= 0; index -= 1) {
          if (!lines[index].trim()) continue;
          const parentIndent = lines[index].match(/^\s*/)[0].length;
          if (parentIndent < indent) return lines[index].trim() === "permissions:";
        }
      }
      return false;
    };
    const doc = parseDocument(source);
    for (const e of doc.errors) issue(e.pos[0], "", "invalid YAML");
    function walk(token) {
      if (!token || typeof token !== "object") return;
      if (token.type === "comment") {
        if (!allowedYamlComment(token.offset, token.source)) issue(token.offset, token.source);
      } else Object.values(token).forEach(walk);
    }
    for (const token of new Parser().parse(source)) walk(token);
    if (path.startsWith(".github/workflows/") || path.startsWith(".github/actions/"))
      visit(doc, {
        Pair(_, pair, ancestors) {
          if (pair.key?.value !== "run") return;
          if (!isScalar(pair.value) || typeof pair.value.value !== "string") throw Error();
          const text = pair.value.value;
          const index = source.indexOf(text.trimStart().split("\n")[0], pair.value.range[0]);
          const shell = ancestors.at(-1)?.get?.("shell");
          const language = typeof shell === "string" ? shell.split(/\s+/)[0] : "bash";
          if (!["bash", "sh", "python", "python3"].includes(language))
            return issue(pair.value.range[0], "", "unsupported workflow shell");
          queue(
            language.startsWith("python") ? "py" : "shell",
            text.replace(/\$\{\{.*?\}\}/g, (m) => "x".repeat(m.length)),
            index,
          );
        },
      });
    if (/^compose(?:\.[^/]+)?\.ya?ml$/.test(name))
      visit(doc, {
        Pair(_, pair) {
          if (!["command", "entrypoint", "test"].includes(pair.key?.value)) return;
          if (!isSeq(pair.value)) return;
          const items = pair.value.items;
          if (!items.every((item) => isScalar(item) && typeof item.value === "string")) return;
          const values = items.map((item) => item.value);
          executableArray(values, "", 0, (argumentIndex) => {
            const item = items[argumentIndex];
            const raw = source.slice(item.range[0], item.range[1]);
            const first = item.value.trimStart().split("\n")[0];
            const index = raw.indexOf(first);
            return item.range[0] + (index >= 0 ? index : /^["']/.test(raw) ? 1 : 0);
          });
        },
      });
    return;
  }
  if (/^Dockerfile(?:\.|$)|\.Dockerfile$/.test(name)) {
    const docker = DockerfileParser.parse(source);
    function offset({ line, character }) {
      return source
        .split("\n")
        .slice(0, line)
        .reduce((sum, s) => sum + s.length + 1, character);
    }
    for (const comment of docker.getComments())
      issue(offset(comment.getRange().start), comment.getContent());
    for (const directive of docker.getDirectives()) {
      const range = directive.getRange();
      if (
        range.start.line !== 0 ||
        directive.getDirective() !== "syntax" ||
        !/^docker\/dockerfile:1(?:\.\d+)?$/.test(directive.getValue())
      ) {
        issue(offset(range.start), "", "unsupported Dockerfile directive");
      }
    }
    if (!docker.getFROMs().length) throw Error();
    for (const instr of docker.getInstructions()) {
      if (!["RUN", "CMD", "ENTRYPOINT", "HEALTHCHECK"].includes(instr.getKeyword())) continue;
      const range = instr.getArgumentsRange();
      const start = offset(range.start),
        text = source.slice(start, offset(range.end));
      if (instr.getKeyword() === "HEALTHCHECK") {
        const match = /\bCMD\s+([\s\S]+)$/.exec(text);
        if (!match) {
          if (text.trim() !== "NONE") throw Error();
          continue;
        }
        const body = match[1];
        const bodyStart = start + match.index + match[0].indexOf(body);
        if (body.startsWith("[")) executableArray(JSON.parse(body), body, bodyStart);
        else queue("shell", body, bodyStart);
      } else if (text.startsWith("[")) executableArray(JSON.parse(text), text, start);
      else queue("shell", text, start);
    }
    return;
  }
  if (["py", "pyi", "pyw"].includes(ext)) return queue("py", source, 0, ["#!/usr/bin/env python3"]);
  if (!ext && source.startsWith("#!/usr/bin/env bash\n"))
    return queue("shell", source, 0, ["#!/usr/bin/env bash"]);
  if (["sh", "bats"].includes(ext))
    return queue(
      "shell",
      source,
      0,
      ext === "sh"
        ? ["#!/usr/bin/env bash", "#!/bin/sh"]
        : ["#!/usr/bin/env bats", "#!/usr/bin/env bash"],
    );
  if (["feature", "sql", "toml", "patch"].includes(ext)) return queue(ext);
  const patterns = {
    ".gitignore": /^\s*#/gm,
    ".dockerignore": /^\s*#/gm,
    ".prettierignore": /^\s*#/gm,
    ".sqlfluffignore": /^\s*#/gm,
    ".gitattributes": /^\s*#/gm,
    ".sqlfluff": /^[ \t]*[#;]/gm,
    ".nvmrc": /^\s*#/gm,
    CODEOWNERS: /#/g,
  };
  const pattern =
    patterns[name] ??
    (/^(?:requirements.*|requirements-quality)\.(in|lock)$/.test(name)
      ? /(?:^|(?<=\s))#/gm
      : ext === "puml"
        ? /"(?:\\.|[^"\\])*"|(\/'|^[ \t]*')/gm
        : ext === "conf"
          ? /"(?:\\.|[^"\\])*"|'[^']*'|(#)/g
          : /^.*\.env(?:\..+)?$/.test(name)
            ? /"(?:\\.|[^"\\])*"|'[^']*'|((?:^|(?<=[ \t]))#)/gm
            : null);
  if (pattern) {
    for (const match of source.matchAll(pattern))
      if (match.length === 1 || match[1])
        issue(match.index + match[0].search(/[^ \t\n]/), source.slice(match.index).split("\n")[0]);
    return;
  }
  if (name === ".gitkeep" && !source.trim()) return;
  issue(0, "", "unknown format");
}
for (const path of files) {
  try {
    const fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    let bytes;
    try {
      const before = lstatSync(path);
      if (!before.isFile()) throw Error();
      const current = fstatSync(fd);
      if (!current.isFile() || before.dev !== current.dev || before.ino !== current.ino)
        throw Error();
      bytes = readFileSync(fd);
    } finally {
      closeSync(fd);
    }
    const signature = {
      ".png": "89504e470d0a1a0a",
      ".pdf": "255044462d",
      ".docx": "504b0304",
      ".pptx": "504b0304",
      ".xlsx": "504b0304",
      ".db": "53514c69746520666f726d6174203300",
      ".jpg": "ffd8ff",
      ".jpeg": "ffd8ff",
    }[extname(path).toLowerCase()];
    if (signature) {
      if (!bytes.subarray(0, signature.length / 2).equals(Buffer.from(signature, "hex")))
        issues.push([path, 1, 1, "invalid binary format"]);
      continue;
    }
    if (extname(path).toLowerCase() === ".webp") {
      if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WEBP")
        issues.push([path, 1, 1, "invalid binary format"]);
      continue;
    }
    const markdown = markdownPolicy(path);
    if (markdown === "forbidden") issues.push([path, 1, 1, "forbidden Markdown"]);
    if (
      markdown ||
      /^systems\/ai-plane\/tests\/fixtures\/[^/]+\.txt$/.test(path) ||
      /^systems\/dpmptsp\/api\/test\/fixtures\/legacy-documents\/legacy-application\/legacy-document-(identity|diploma)$/.test(
        path,
      )
    )
      continue;
    scan(path, decoder.decode(bytes).replaceAll("\r\n", "\n"));
  } catch (error) {
    issues.push([
      path,
      error.lineNumber || error.line || 1,
      error.column || 1,
      error.code ?? "invalid syntax",
    ]);
  }
}
const result = spawnSync(
  "python",
  ["-P", fileURLToPath(new URL("./verify_comments.py", import.meta.url))],
  { input: JSON.stringify(tasks), encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
);
if (result.status !== 0) {
  console.error(
    "Python parser failed. Install scripts/requirements-quality.in and check python on PATH.",
  );
  process.exit(2);
}
const parsed = JSON.parse(result.stdout);
issues.push(...parsed.issues);
for (const [path, text, row, column] of parsed.embedded) {
  try {
    scan(path, text, "embedded.js", (index) => {
      const lines = text.slice(0, index).split("\n");
      return [row + lines.length - 1, lines.at(-1).length + (lines.length === 1 ? column : 1)];
    });
  } catch {
    issues.push([path, row, column, "invalid embedded JavaScript"]);
  }
}
for (const [path, row, col, category] of issues)
  console.error(path + ":" + row + ":" + col + " " + category);
console.log(files.length + " files, " + issues.length + " violations");
if (issues.length) process.exitCode = 1;
