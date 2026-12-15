import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path, { posix } from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => readFileSync(path.join(root, file), "utf8").replace(/^\uFEFF/, "");
const manifest = JSON.parse(read("package.json"));
const packages = new Map([["root", manifest]]);
for (const dir of manifest.workspaces) {
  const pkg = JSON.parse(read(dir + "/package.json"));
  packages.set(pkg.name, pkg);
  packages.set(dir, pkg);
}

// Gunakan ejaan path dari Git agar perbedaan kapitalisasi juga terdeteksi di Windows.
const files = new Set(
  execFileSync("git", ["ls-files", "-coz", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => file && existsSync(path.join(root, file))),
);
const directories = new Set();
for (const file of files) {
  for (let dir = posix.dirname(file); dir !== "."; dir = posix.dirname(dir)) {
    directories.add(dir);
  }
}
const documents = new Map();
const errors = [];
let links = 0;
let commands = 0;

function checkCommands(node, location) {
  for (const line of node.value.split("\n")) {
    const match = line.trim().match(/^(?:\$\s+)?npm\s+(?:run\s+([\w:.-]+)|(test|start))\b(.*)$/);
    if (!match) continue;
    commands++;
    const script = match[1] ?? match[2];
    const workspace = match[3].match(/(?:^|\s)(?:--workspace|-w)(?:=|\s+)([^\s]+)/)?.[1] ?? "root";
    const pkg = packages.get(workspace);
    if (!pkg) errors.push(location + "workspace tidak dikenal: " + workspace);
    else if (!Object.hasOwn(pkg.scripts, script))
      errors.push(location + "skrip tidak ada: " + workspace + " / " + script);
  }
}

for (const file of files) {
  if (!file.endsWith(".md")) continue;
  const headings = new Set();
  const targets = [];
  function visit(node) {
    const location = file + ":" + node.position.start.line + " — ";
    if (node.type === "heading") {
      const base = toString(node)
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
        .replaceAll(" ", "-");
      let slug = base;
      for (let i = 1; headings.has(slug); i++) slug = base + "-" + i;
      headings.add(slug);
    }
    if (node.type === "code" || node.type === "inlineCode") checkCommands(node, location);
    if (
      ["link", "image", "definition"].includes(node.type) &&
      !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(node.url)
    ) {
      const [url, anchor] = node.url.split("#");
      try {
        const relative = decodeURIComponent(url.split("?")[0]);
        const target = relative ? posix.join(posix.dirname(file), relative) : file;
        targets.push({ target, anchor: decodeURIComponent(anchor ?? ""), location, url: node.url });
      } catch {
        errors.push(location + "URL tidak valid: " + node.url);
      }
    }
    for (const child of node.children ?? []) visit(child);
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
    } else if (anchor && documents.has(target) && !documents.get(target).headings.has(anchor)) {
      errors.push(location + "judul tidak ditemukan: " + url);
    }
  }
}

const reachable = new Set(["README.md"]);
if (!documents.has("README.md")) errors.push("README.md utama tidak ditemukan");
for (const file of reachable) {
  for (const { target } of documents.get(file)?.targets ?? []) {
    if (documents.has(target)) reachable.add(target);
  }
}
const readmes = [...documents.keys()].filter((file) => posix.basename(file) === "README.md");
for (const file of readmes) {
  if (!reachable.has(file)) errors.push(file + " tidak terhubung dari README.md utama");
}

console.log(
  `${documents.size} dokumen, ${readmes.length} README, ${links} tautan lokal, ${commands} perintah npm.`,
);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
}
