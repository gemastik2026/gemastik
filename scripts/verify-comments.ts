import { execFileSync, spawnSync } from "node:child_process";
import {
  readFileSync,
  openSync,
  closeSync,
  existsSync,
  fstatSync,
  constants,
  lstatSync,
} from "node:fs";
import { basename, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseForESLint } from "@typescript-eslint/parser";
import ts from "typescript";
import { DockerfileParser } from "dockerfile-ast";
import { ErrorCodes, parse as html, type DefaultTreeAdapterMap } from "parse5";
import postcss from "postcss";
import { Parser, parseDocument, visit, isScalar, isSeq } from "yaml";
import { z } from "zod";
import { markdownPolicy } from "./ci/markdown.ts";

type HtmlNode = DefaultTreeAdapterMap["node"];
type Issue = [path: string, row: number, column: number, category: string | undefined];
type Task = [
  path: string,
  kind: string,
  text: string,
  row: number,
  column: number,
  allowed: string[],
];

const files = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  { encoding: "utf8" },
)
  .split("\0")
  .filter((file) => file && existsSync(file));
const issues: Issue[] = [];
const tasks: Task[] = [];
const decoder = new TextDecoder("utf-8", { fatal: true });
const js = /\.[cm]?[jt]sx?$/i;
function scan(
  path: string,
  source: string,
  formatPath = path,
  mapLocation?: (index: number) => number[],
): void {
  const name = basename(formatPath),
    ext = extname(formatPath).slice(1).toLowerCase();
  function location(index: number): [number, number] {
    if (mapLocation) {
      const mapped = mapLocation(index);
      return [mapped[0] ?? 1, mapped[1] ?? 1];
    }
    const lines = source.slice(0, index).split("\n");
    return [lines.length, (lines.at(-1)?.length ?? 0) + 1];
  }
  function issue(index: number, text = "", kind = "comment"): void {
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
  function queue(kind: string, text = source, index = 0, allowed: string[] = []): void {
    const [row, col] = location(index);
    tasks.push([path, kind, text, row - 1, col - 1, allowed]);
  }
  function javascript(text: string, index: number, filePath: string) {
    if (text.startsWith("#!") && (index || !/^#!\/usr\/bin\/env node(?:\n|$)/.test(text)))
      issue(index);
    const { ast } = parseForESLint(text, {
      filePath,
      comment: true,
      range: true,
      loc: true,
      ecmaFeatures: { jsx: true },
    });
    for (const token of ast.comments) {
      const start = token.range[0];
      issue(index + start, token.value);
    }
    return ast;
  }
  function executableArray(
    command: unknown,
    raw: string,
    index: number,
    locate?: (argumentIndex: number) => number,
  ): void {
    if (!Array.isArray(command)) throw Error();
    const commandParts: unknown[] = command;
    if (!commandParts.every((item): item is string => typeof item === "string")) throw Error();
    const args = commandParts[0] === "CMD" ? commandParts.slice(1) : commandParts;
    const executable = basename(args[0] ?? "");
    const position = (value: string, argumentIndex: number): number => {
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
    const interpreter = basename(args[interpreterIndex] ?? "");
    const flag = args.findIndex(
      (arg, index) => index > interpreterIndex && ["-c", "-e", "--eval"].includes(arg),
    );
    if (flag < 0) return;
    const mode = args[flag];
    const script = args[flag + 1];
    if (typeof mode !== "string" || typeof script !== "string") return;
    if (/^node(?:\.exe)?$/.test(interpreter) && ["-e", "--eval"].includes(mode)) {
      javascript(script, position(script, flag + 1), "embedded.js");
    } else if (/^python(?:3(?:\.\d+)?)?$/.test(interpreter) && mode === "-c") {
      queue("py", script, position(script, flag + 1));
    } else if (["bash", "sh"].includes(interpreter) && mode === "-c") {
      queue("shell", script, position(script, flag + 1));
    }
  }
  function css(text: string, index: number): void {
    postcss.parse(text).walkComments((token) => {
      issue(index + (token.source?.start?.offset ?? 0), token.text);
    });
  }
  function markup(node: HtmlNode): void {
    const loc = node.sourceCodeLocation ?? null;
    if ("data" in node && loc) {
      issue(loc.startOffset, node.data);
    }
    if ("attrs" in node) {
      const elementLoc = node.sourceCodeLocation ?? null;
      const elementLocations = elementLoc && "attrs" in elementLoc ? (elementLoc.attrs ?? {}) : {};
      for (const attr of node.attrs) {
        if (!/^on[a-z]+$/.test(attr.name) && attr.name !== "style") continue;
        const attrLoc = elementLocations[attr.name];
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
      if (["script", "style"].includes(node.tagName) && elementLoc) {
        const startTag = "startTag" in elementLoc ? elementLoc.startTag : undefined;
        const endTag = "endTag" in elementLoc ? elementLoc.endTag : undefined;
        const start = startTag ? startTag.endOffset : elementLoc.startOffset;
        const end = endTag ? endTag.startOffset : elementLoc.endOffset;
        const text = source.slice(start, end);
        const type = node.attrs.find((a) => a.name === "type")?.value ?? "";
        if (node.tagName === "style") css(text, start);
        else if (/json|importmap/.test(type)) JSON.parse(text);
        else javascript(text, start, "script.js");
      }
    }
    if ("content" in node) markup(node.content);
    if ("childNodes" in node) {
      for (const child of node.childNodes) markup(child);
    }
  }
  if (/^eslint-suppressions.*\.json$/i.test(name)) issue(0, "ignore");
  if (js.test(name)) {
    const ast = javascript(source, 0, formatPath);
    if (path === "packages/mcp-apps/src/ui-generated.ts") {
      for (const node of ast.body) {
        const declaration = "declaration" in node ? node.declaration : undefined;
        const declarations =
          declaration &&
          typeof declaration === "object" &&
          "declarations" in declaration &&
          Array.isArray(declaration.declarations)
            ? declaration.declarations
            : null;
        if (!declarations) throw Error();
        for (const declarator of declarations) {
          const literal = "init" in declarator ? declarator.init : undefined;
          if (
            !literal ||
            typeof literal !== "object" ||
            !("value" in literal) ||
            typeof literal.value !== "string"
          )
            throw Error();
          const range = "range" in literal ? literal.range : undefined;
          if (!Array.isArray(range) || typeof range[0] !== "number") throw Error();
          const literalStart = range[0];
          const value = literal.value;
          scan(path, value, "generated.html", (index) =>
            location(literalStart + JSON.stringify(value.slice(0, index)).length - 1),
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
        issue(scanner.getTokenStart(), scanner.getTokenText());
    }
    if (/^tsconfig.*\.json$/.test(name)) {
      if (ts.parseConfigFileTextToJson(path, source).error) throw Error();
      return;
    }
    JSON.parse(source);
    return;
  }
  if (ext === "html") {
    markup(
      html(source, {
        sourceCodeLocationInfo: true,
        onParseError: (e) => {
          if (e.code !== ErrorCodes.missingDoctype) issue(e.startOffset, "", "invalid HTML");
        },
      }),
    );
    return;
  }
  if (ext === "css") {
    css(source, 0);
    return;
  }
  if (["yaml", "yml"].includes(ext)) {
    const isPinnedUsesLine = (before: string): boolean => {
      const match = before.trim().match(/^(?:-\s+)?uses:\s+(\S+)$/);
      if (!match) return false;
      const reference = match[1];
      if (!reference) return false;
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
    const allowedYamlComment = (offset: number, text: string): boolean => {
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
        const indent = before.match(/^\s*/)?.[0].length ?? 0;
        const lines = source.slice(0, lineStart).split("\n");
        for (let index = lines.length - 1; index >= 0; index -= 1) {
          const currentLine = lines[index] ?? "";
          if (!currentLine.trim()) continue;
          const parentIndent = currentLine.match(/^\s*/)?.[0].length ?? 0;
          if (parentIndent < indent) return currentLine.trim() === "permissions:";
        }
      }
      return false;
    };
    const doc = parseDocument(source);
    for (const e of doc.errors) issue(e.pos[0], "", "invalid YAML");
    function walk(token: unknown): void {
      if (!token || typeof token !== "object") return;
      if (
        "type" in token &&
        token.type === "comment" &&
        "offset" in token &&
        typeof token.offset === "number" &&
        "source" in token &&
        typeof token.source === "string"
      ) {
        if (!allowedYamlComment(token.offset, token.source)) issue(token.offset, token.source);
      } else {
        for (const value of Object.values(token) as unknown[]) walk(value);
      }
    }
    const yamlString = (value: unknown): string | undefined =>
      isScalar(value) && typeof value.value === "string" ? value.value : undefined;
    for (const token of new Parser().parse(source)) walk(token);
    if (path.startsWith(".github/workflows/") || path.startsWith(".github/actions/"))
      visit(doc, {
        Pair(_, pair, ancestors) {
          if (yamlString(pair.key) !== "run") return;
          if (!isScalar(pair.value) || typeof pair.value.value !== "string") throw Error();
          const text = pair.value.value;
          const firstLine = text.trimStart().split("\n")[0] ?? "";
          const index = source.indexOf(firstLine, pair.value.range?.[0] ?? 0);
          const parent = ancestors.at(-1);
          const shell =
            parent && typeof parent === "object" && "get" in parent
              ? parent.get("shell")
              : undefined;
          const language = typeof shell === "string" ? shell.split(/\s+/)[0] : "bash";
          if (!language || !["bash", "sh", "python", "python3"].includes(language)) {
            issue(pair.value.range?.[0] ?? 0, "", "unsupported workflow shell");
            return;
          }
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
          const key = yamlString(pair.key);
          if (typeof key !== "string" || !["command", "entrypoint", "test"].includes(key)) return;
          if (!isSeq(pair.value)) return;
          const items = pair.value.items;
          const values: string[] = [];
          const entries: Array<{ value: string; start: number; end: number }> = [];
          for (const item of items) {
            if (!isScalar(item) || typeof item.value !== "string") return;
            if (!item.range) throw Error();
            values.push(item.value);
            entries.push({ value: item.value, start: item.range[0], end: item.range[1] });
          }
          executableArray(values, "", 0, (argumentIndex) => {
            const entry = entries[argumentIndex];
            if (!entry) return 0;
            const raw = source.slice(entry.start, entry.end);
            const first = entry.value.trimStart().split("\n")[0] ?? "";
            const index = raw.indexOf(first);
            return entry.start + (index >= 0 ? index : /^["']/.test(raw) ? 1 : 0);
          });
        },
      });
    return;
  }
  if (/^Dockerfile(?:\.|$)|\.Dockerfile$/.test(name)) {
    const docker = DockerfileParser.parse(source);
    function offset(point: { line: number; character: number }): number {
      return source
        .split("\n")
        .slice(0, point.line)
        .reduce((sum, s) => sum + s.length + 1, point.character);
    }
    for (const comment of docker.getComments())
      issue(offset(comment.getRange().start), comment.getContent());
    for (const directive of docker.getDirectives()) {
      const range = directive.getRange();
      if (
        range.start.line !== 0 ||
        String(directive.getDirective()) !== "syntax" ||
        !/^docker\/dockerfile:1(?:\.\d+)?$/.test(directive.getValue())
      ) {
        issue(offset(range.start), "", "unsupported Dockerfile directive");
      }
    }
    if (!docker.getFROMs().length) throw Error();
    for (const instr of docker.getInstructions()) {
      if (!["RUN", "CMD", "ENTRYPOINT", "HEALTHCHECK"].includes(instr.getKeyword())) continue;
      const range = instr.getArgumentsRange();
      if (!range) throw Error();
      const start = offset(range.start),
        text = source.slice(start, offset(range.end));
      if (instr.getKeyword() === "HEALTHCHECK") {
        const match = /\bCMD\s+([\s\S]+)$/.exec(text);
        if (!match) {
          if (text.trim() !== "NONE") throw Error();
          continue;
        }
        const body = match[1] ?? "";
        const bodyStart = start + match.index + match[0].indexOf(body);
        if (body.startsWith("[")) {
          const parsed: unknown = JSON.parse(body);
          executableArray(parsed, body, bodyStart);
        } else queue("shell", body, bodyStart);
      } else if (text.startsWith("[")) {
        const parsed: unknown = JSON.parse(text);
        executableArray(parsed, text, start);
      } else queue("shell", text, start);
    }
    return;
  }
  if (["py", "pyi", "pyw"].includes(ext)) {
    queue("py", source, 0, ["#!/usr/bin/env python3"]);
    return;
  }
  if (!ext && source.startsWith("#!/usr/bin/env bash\n")) {
    queue("shell", source, 0, ["#!/usr/bin/env bash"]);
    return;
  }
  if (["sh", "bats"].includes(ext)) {
    queue(
      "shell",
      source,
      0,
      ext === "sh"
        ? ["#!/usr/bin/env bash", "#!/bin/sh"]
        : ["#!/usr/bin/env bats", "#!/usr/bin/env bash"],
    );
    return;
  }
  if (["feature", "sql", "toml", "patch"].includes(ext)) {
    queue(ext);
    return;
  }
  if (["service", "slice"].includes(ext)) {
    for (const match of source.matchAll(/^[ \t]*[#;]/gm)) {
      const start = match.index;
      issue(start + match[0].search(/[^ \t\n]/), source.slice(start).split("\n")[0] ?? "");
    }
    return;
  }
  const patterns: Record<string, RegExp> = {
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
    for (const match of source.matchAll(pattern)) {
      if (match.length === 1 || match[1]) {
        const start = match.index;
        issue(start + match[0].search(/[^ \t\n]/), source.slice(start).split("\n")[0] ?? "");
      }
    }
    return;
  }
  if (name === ".gitkeep" && !source.trim()) return;
  issue(0, "", "unknown format");
}
for (const path of files) {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let bytes: Buffer;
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
    scan(path, decoder.decode(bytes).replace(/\r\n/g, "\n"));
  } catch (error) {
    let line = 1;
    let column = 1;
    let code = "invalid syntax";
    if (error instanceof Error) {
      if ("lineNumber" in error && typeof error.lineNumber === "number") line = error.lineNumber;
      else if ("line" in error && typeof error.line === "number") line = error.line;
      if ("column" in error && typeof error.column === "number") column = error.column;
      if ("code" in error && typeof error.code === "string") code = error.code;
    }
    issues.push([path, line, column, code]);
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
const pythonOutputSchema = z.object({
  issues: z.array(z.tuple([z.string(), z.number(), z.number(), z.string().optional()])),
  embedded: z.array(z.tuple([z.string(), z.string(), z.number(), z.number()])),
});
const parsed: unknown = JSON.parse(result.stdout);
const parsedOutput = pythonOutputSchema.parse(parsed);
for (const [pathValue, row, column, category] of parsedOutput.issues) {
  issues.push([pathValue, row, column, category]);
}
for (const [path, text, row, column] of parsedOutput.embedded) {
  try {
    scan(path, text, "embedded.js", (index) => {
      const lines = text.slice(0, index).split("\n");
      return [
        row + lines.length - 1,
        (lines.at(-1)?.length ?? 0) + (lines.length === 1 ? column : 1),
      ];
    });
  } catch {
    issues.push([path, row, column, "invalid embedded JavaScript"]);
  }
}
for (const [path, row, col, category] of issues) {
  console.error(`${path}:${String(row)}:${String(col)} ${String(category)}`);
}
console.log(`${String(files.length)} files, ${String(issues.length)} violations`);
if (issues.length) process.exitCode = 1;
