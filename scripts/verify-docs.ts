import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path, { posix } from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import type { Nodes } from "mdast";
import { z } from "zod";
import { markdownPolicy } from "./ci/markdown.ts";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string): string =>
  readFileSync(path.join(root, file), "utf8").replace(/^\uFEFF/, "");

const manifestSchema = z
  .object({
    workspaces: z.array(z.string()),
    scripts: z.record(z.string(), z.string()),
  })
  .loose();
const packageSchema = z
  .object({
    name: z.string(),
    scripts: z.record(z.string(), z.string()).default({}),
  })
  .loose();

type Manifest = z.infer<typeof manifestSchema>;
type PackageManifest = z.infer<typeof packageSchema>;

const manifest = manifestSchema.parse(JSON.parse(read("package.json")));
const packages = new Map<string, Manifest | PackageManifest>([["root", manifest]]);
for (const dir of manifest.workspaces) {
  const pkg = packageSchema.parse(JSON.parse(read(dir + "/package.json")));
  packages.set(pkg.name, pkg);
  packages.set(dir, pkg);
}

const files = new Set(
  execFileSync("git", ["ls-files", "-coz", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => file && existsSync(path.join(root, file))),
);
const directories = new Set<string>();
for (const file of files) {
  for (let dir = posix.dirname(file); dir !== "."; dir = posix.dirname(dir)) {
    directories.add(dir);
  }
}
interface Target {
  target: string;
  anchor: string;
  location: string;
  url: string;
}
interface Document {
  headings: Set<string>;
  targets: Target[];
}
const documents = new Map<string, Document>();
const errors: string[] = [];
let links = 0;
let commands = 0;

function checkCommands(node: { value: string }, location: string): void {
  for (const line of node.value.split("\n")) {
    const match = line.trim().match(/^(?:\$\s+)?npm\s+(?:run\s+([\w:.-]+)|(test|start))\b(.*)$/);
    if (!match) continue;
    commands++;
    const script = match[1] ?? match[2];
    if (!script) continue;
    const rest = match[3] ?? "";
    const workspace = rest.match(/(?:^|\s)(?:--workspace|-w)(?:=|\s+)([^\s]+)/)?.[1] ?? "root";
    const pkg = packages.get(workspace);
    if (!pkg) errors.push(location + "workspace tidak dikenal: " + workspace);
    else if (!Object.hasOwn(pkg.scripts, script))
      errors.push(location + "skrip tidak ada: " + workspace + " / " + script);
  }
}

for (const file of files) {
  const policy = markdownPolicy(file);
  if (policy === "forbidden") errors.push(`${file}: Markdown dilarang di lokasi ini`);
  if (policy !== "root" || file === "AGENTS.md") continue;
  const headings = new Set<string>();
  const targets: Target[] = [];
  function visit(node: Nodes): void {
    const location = file + ":" + String(node.position?.start.line ?? 0) + " — ";
    if (node.type === "heading") {
      const base = toString(node)
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
        .replace(/ /g, "-");
      let slug = base;
      for (let i = 1; headings.has(slug); i++) slug = `${base}-${String(i)}`;
      headings.add(slug);
    }
    if (node.type === "code" || node.type === "inlineCode") checkCommands(node, location);
    if (node.type === "link" || node.type === "image" || node.type === "definition") {
      if (!/^(?:[a-z][\w+.-]*:|\/\/)/i.test(node.url)) {
        const [url = "", anchor] = node.url.split("#");
        try {
          const relative = decodeURIComponent(url.split("?")[0] ?? "");
          const target = relative ? posix.join(posix.dirname(file), relative) : file;
          targets.push({
            target,
            anchor: decodeURIComponent(anchor ?? ""),
            location,
            url: node.url,
          });
        } catch {
          errors.push(location + "URL tidak valid: " + node.url);
        }
      }
    }
    if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  }
  visit(fromMarkdown(read(file)));
  documents.set(file, { headings, targets });
}

for (const { targets } of documents.values()) {
  for (const { target, anchor, location, url } of targets) {
    links++;
    const directory = target.replace(/\/$/, "");
    if (!files.has(target) && !directories.has(directory)) {
      errors.push(location + "tujuan tidak ditemukan: " + url);
    } else if (anchor && documents.has(target) && !documents.get(target)?.headings.has(anchor)) {
      errors.push(location + "judul tidak ditemukan: " + url);
    }
  }
}

console.log(
  `${String(documents.size)} dokumen, ${String(links)} tautan lokal, ${String(commands)} perintah npm.`,
);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
}
