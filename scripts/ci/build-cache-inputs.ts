import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import {
  isRecord,
  isUnknownArray,
  normalizeRelativePath,
  pathInside,
  readRegularUtf8File,
  sha256File,
  sha256Text,
  stableDigest,
} from "../ephemeral-staging/util.ts";

const SCHEMA_VERSION = 1;
const EXCLUDED_ARG_KEYS = new Set(["AI_PLANE_RELEASE_SHA"]);
export const DEFAULT_BUILD_CACHE_BUILDER_VERSION = "buildkit-docker-container-v0.35.2";
export const REVIEWED_MINERU_DOCKERFILE = "systems/ai-plane/mineru/Dockerfile";
export const REVIEWED_MINERU_CONTEXT = "systems/ai-plane/mineru";
export const REVIEWED_MINERU_TARGET_ID = "systems/ai-plane/mineru/Dockerfile|final|linux/amd64";
export const REVIEWED_MINERU_PLATFORM = "linux/amd64";
export const REVIEWED_MINERU_DEPENDENCY_RECIPE_SHA256 =
  "5273a942f00a0aebeee852c8287397669a62c8e1e1cbbb99e5cf7a4b9d165c91";
const REVIEWED_MINERU_DEPENDENCY_SOURCE_SHA256 =
  "ed00bf02dadeba681f802a9a798767651bd77653b2b247daef28a19a47322a0c";
const REVIEWED_MINERU_SERVICES = new Set(["mineru-api", "ai-inference"]);
const REVIEWED_MINERU_BASE_IMAGE =
  /^vllm\/vllm-openai:v?\d+\.\d+(?:\.\d+)?(?:[-._][A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$/;
const FORBIDDEN_LOCK_OPTION =
  /^(?:-e|--editable|-r|--requirement|-c|--constraint|--index-url|--extra-index-url|--find-links|-f|--trusted-host|--no-index)(?:\s|=|$)/;

export interface BuildCacheContextFile {
  path: string;
  sha256: string;
}

export interface BuildCacheInputs {
  schemaVersion: 1;
  dockerfile: string;
  dockerfileSha256: string;
  target: string;
  platform: string;
  baseImage: string;
  builderVersion: string;
  args: Record<string, string>;
  lockFiles: Array<{ path: string; sha256: string }>;
  modelLockSha256: string | null;
}

export interface ResolvedBuildCacheInputs extends BuildCacheInputs {
  key: string;
  cacheStage?: "dependencies" | "runtime" | undefined;
  dependencyKey?: string | undefined;
  dependencyRecipeSha256?: string | undefined;
  runtimeFamilyKey?: string | undefined;
  runtimeExactKey?: string | undefined;
}

export interface ResolveBuildCacheInputsOptions {
  root?: string | undefined;
  context?: string | undefined;
  dockerfile: string;
  target?: string | undefined;
  platform: string;
  args?: Record<string, unknown> | undefined;
  builderVersion?: string | undefined;
}

interface DockerfileStage {
  image: string;
  name: string | null;
  instructions: string[];
}

interface CopyInstruction {
  sources: string[];
  from: string | null;
}

interface StageInputCollection {
  files: BuildCacheContextFile[];
  dockerIgnoreSha256: string | null;
  referencedStages: DockerfileStage[];
  usesRemoteAdd: boolean;
  usesDisallowedMount: boolean;
}

function parseDockerfileStages(source: string): DockerfileStage[] {
  const stages: DockerfileStage[] = [];
  const lines = source.split(/\r?\n/);
  let current: DockerfileStage | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index]?.trim() ?? "";
    while (line.endsWith("\\") && index + 1 < lines.length) {
      index += 1;
      line = `${line.slice(0, -1).trim()} ${lines[index]?.trim() ?? ""}`;
    }
    if (!line || line.startsWith("#")) continue;
    if (/^FROM\s+/i.test(line)) {
      const match = /^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+([A-Za-z0-9_.-]+))?\s*$/i.exec(
        line,
      );
      if (!match?.[1]) throw new Error(`Instruksi FROM tidak valid: ${line}`);
      current = {
        image: match[1],
        name: match[2]?.toLowerCase() ?? null,
        instructions: [],
      };
      stages.push(current);
      continue;
    }
    if (current) current.instructions.push(line);
  }
  if (stages.length === 0) throw new Error("Dockerfile tidak memiliki instruksi FROM");
  const stageNames = new Set<string>();
  for (const stage of stages) {
    if (stage.name === null) continue;
    if (stageNames.has(stage.name)) {
      throw new Error(`Nama tahap Dockerfile duplikat: ${stage.name}`);
    }
    stageNames.add(stage.name);
  }
  return stages;
}

function resolveStageChain(stages: DockerfileStage[], target: string): DockerfileStage[] {
  const wanted = target.trim().toLowerCase();
  const initial =
    wanted !== "" && wanted !== "final"
      ? stages.find((stage) => stage.name === wanted)
      : stages.at(-1);
  if (!initial) throw new Error(`Tahap Dockerfile tidak ditemukan: ${target}`);
  const chain: DockerfileStage[] = [initial];
  let current = initial;
  const visited = new Set<DockerfileStage>();
  for (;;) {
    const image = current.image;
    const stageReference = stages.find(
      (stage) => stage.name !== null && stage.name === image.toLowerCase(),
    );
    if (stageReference) {
      if (visited.has(stageReference)) throw new Error("Rantai tahap Dockerfile tidak valid");
      visited.add(stageReference);
      chain.push(stageReference);
      current = stageReference;
      continue;
    }
    if (!/^[^@\s]+:[^@\s]+@sha256:[0-9a-f]{64}$/.test(image)) {
      throw new Error(`Base image wajib memakai tag spesifik dan digest sha256: ${image}`);
    }
    return chain;
  }
}

export function resolveBaseImageReference(source: string, target: string): string {
  const stages = parseDockerfileStages(source);
  const chain = resolveStageChain(stages, target);
  const base = chain.at(-1);
  if (!base) throw new Error(`Tahap Dockerfile tidak ditemukan: ${target}`);
  return base.image;
}

function recipeInstructions(stage: DockerfileStage): string[] {
  return stage.instructions.filter((line) => !/^ARG\s+AI_PLANE_RELEASE_SHA(?:=.*)?$/i.test(line));
}

export function dependencyStageRecipeSha256(
  dockerfileSource: string,
  target = "final",
): string | null {
  const stages = parseDockerfileStages(dockerfileSource);
  const chain = resolveStageChain(stages, target);
  const targetStage = chain[0];
  if (!targetStage) return null;
  const dependencyStage =
    targetStage.name === "dependencies"
      ? targetStage
      : chain.find((stage) => stage.name === "dependencies");
  if (!dependencyStage) return null;
  return sha256Text(JSON.stringify(recipeInstructions(dependencyStage)));
}

function tokenizeInstructionArguments(text: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaping = false;
  let started = false;
  const push = (): void => {
    if (started) tokens.push(current);
    current = "";
    started = false;
  };
  for (const character of text) {
    if (escaping) {
      current += character;
      started = true;
      escaping = false;
      continue;
    }
    if (quote !== null) {
      if (character === quote) {
        quote = null;
        started = true;
        continue;
      }
      if (character === "\\" && quote === '"') {
        escaping = true;
        continue;
      }
      current += character;
      started = true;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      started = true;
      continue;
    }
    if (character === "\\") {
      escaping = true;
      started = true;
      continue;
    }
    if (/\s/.test(character)) {
      push();
      continue;
    }
    current += character;
    started = true;
  }
  if (quote !== null) throw new Error("Kutipan instruksi Dockerfile tidak tertutup");
  if (escaping) throw new Error("Escape instruksi Dockerfile tidak lengkap");
  push();
  return tokens;
}

function parseInstructionTokens(rest: string): string[] {
  const trimmed = rest.trim();
  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch {
      parsed = null;
    }
    if (
      isUnknownArray(parsed) &&
      parsed.every((item): item is string => typeof item === "string")
    ) {
      return parsed;
    }
  }
  return tokenizeInstructionArguments(trimmed);
}

function parseCopyInstruction(instruction: string): CopyInstruction {
  const rest = instruction.replace(/^(?:COPY|ADD)\s+/i, "");
  const tokens = parseInstructionTokens(rest);
  let from: string | null = null;
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    if (!token.startsWith("--")) break;
    index += 1;
    let flag = token.slice(2);
    let value: string | undefined;
    const equals = flag.indexOf("=");
    if (equals >= 0) {
      value = flag.slice(equals + 1);
      flag = flag.slice(0, equals);
    } else if (
      ["from", "chown", "chmod", "exclude", "checksum", "parents", "link"].includes(
        flag.toLowerCase(),
      )
    ) {
      value = tokens[index];
      index += 1;
    }
    if (flag.toLowerCase() === "from") {
      if (!value || value.trim().length === 0) throw new Error("Flag --from COPY tidak valid");
      from = value.trim();
    }
  }
  const remaining = tokens.slice(index);
  if (remaining.length < 2) throw new Error(`Instruksi COPY/ADD tidak lengkap: ${instruction}`);
  const sources = remaining.slice(0, -1);
  return { sources, from };
}

function parseRunBindMountSources(instruction: string): {
  sources: string[];
  disallowed: boolean;
} {
  const tokens = tokenizeInstructionArguments(instruction.replace(/^RUN\s+/i, ""));
  const sources: string[] = [];
  let disallowed = false;
  for (const token of tokens) {
    if (!token.startsWith("--")) break;
    if (!token.startsWith("--mount=")) continue;
    const specification = token.slice("--mount=".length);
    const fields = new Map<string, string>();
    for (const part of specification.split(",")) {
      const equals = part.indexOf("=");
      if (equals <= 0) continue;
      const key = part.slice(0, equals).trim().toLowerCase();
      let value = part.slice(equals + 1).trim();
      if (
        value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'")))
      ) {
        value = value.slice(1, -1);
      }
      fields.set(key, value);
    }
    const type = (fields.get("type") ?? "bind").toLowerCase();
    if (type === "bind") {
      const source = fields.get("source") ?? fields.get("src") ?? ".";
      sources.push(source);
      continue;
    }
    if (type === "secret" || type === "ssh") disallowed = true;
  }
  return { sources, disallowed };
}

function resolveContextRoot(root: string, options: ResolveBuildCacheInputsOptions): string {
  const dockerfileDir = path.dirname(path.resolve(root, normalizeRelativePath(options.dockerfile)));
  const rawContext = options.context;
  let candidate: string;
  if (rawContext === undefined) {
    candidate = dockerfileDir;
  } else if (rawContext === ".") {
    candidate = root;
  } else {
    candidate = path.resolve(root, normalizeRelativePath(rawContext));
  }
  if (!pathInside(root, candidate)) {
    throw new Error("Konteks build keluar dari root yang diizinkan");
  }
  if (!existsSync(candidate))
    throw new Error(`Konteks build tidak ditemukan: ${rawContext ?? "."}`);
  const stat = lstatSync(candidate);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error("Konteks build harus direktori reguler tanpa symlink");
  }
  const resolved = realpathSync(candidate);
  const realRoot = realpathSync(root);
  if (!pathInside(realRoot, resolved)) {
    throw new Error("Konteks build keluar dari root setelah resolusi symlink");
  }
  return resolved;
}

type GlobToken =
  | { kind: "literal"; code: number }
  | { kind: "question" }
  | { kind: "star" }
  | { kind: "globstar" }
  | {
      kind: "class";
      negated: boolean;
      ranges: Array<{ start: number; end: number }>;
    };

function parseGlobClass(content: string): {
  negated: boolean;
  ranges: Array<{ start: number; end: number }>;
} {
  const negated = content.startsWith("^");
  const body = negated ? content.slice(1) : content;
  const ranges: Array<{ start: number; end: number }> = [];
  let index = 0;
  while (index < body.length) {
    const start = body.charCodeAt(index);
    if (index + 2 < body.length && body.charCodeAt(index + 1) === 45) {
      const end = body.charCodeAt(index + 2);
      if (start > end) throw new Error("Rentang kelas pola glob tidak valid");
      ranges.push({ start, end });
      index += 3;
      continue;
    }
    ranges.push({ start, end: start });
    index += 1;
  }
  return { negated, ranges };
}

function tokenizeGlob(pattern: string): GlobToken[] {
  const tokens: GlobToken[] = [];
  for (let index = 0; index < pattern.length; index += 1) {
    const code = pattern.charCodeAt(index);
    if (code === 42) {
      if (pattern.charCodeAt(index + 1) === 42) {
        tokens.push({ kind: "globstar" });
        index += 1;
      } else {
        tokens.push({ kind: "star" });
      }
      continue;
    }
    if (code === 63) {
      tokens.push({ kind: "question" });
      continue;
    }
    if (code === 91) {
      const end = pattern.indexOf("]", index + 1);
      if (end > index + 1) {
        tokens.push({
          kind: "class",
          ...parseGlobClass(pattern.slice(index + 1, end)),
        });
        index = end;
        continue;
      }
    }
    tokens.push({ kind: "literal", code });
  }
  return tokens;
}

function isRegexDotCharacter(code: number): boolean {
  return code !== 0x0a && code !== 0x0d && code !== 0x2028 && code !== 0x2029;
}

function matchesGlobToken(token: GlobToken, code: number): boolean {
  if (token.kind === "literal") return token.code === code;
  if (token.kind === "question") return code !== 47;
  if (token.kind === "class") {
    const matched = token.ranges.some((range) => code >= range.start && code <= range.end);
    return token.negated ? !matched : matched;
  }
  return false;
}

function globMatches(tokens: readonly GlobToken[], value: string): boolean {
  let next = new Array<boolean>(value.length + 1).fill(false);
  next[value.length] = true;
  for (let tokenIndex = tokens.length - 1; tokenIndex >= 0; tokenIndex -= 1) {
    const token = tokens[tokenIndex];
    if (!token) continue;
    const current = new Array<boolean>(value.length + 1).fill(false);
    if (token.kind === "star") {
      for (let index = value.length; index >= 0; index -= 1) {
        current[index] =
          next[index] === true ||
          (index < value.length && value.charCodeAt(index) !== 47 && current[index + 1] === true);
      }
    } else if (token.kind === "globstar") {
      for (let index = value.length; index >= 0; index -= 1) {
        current[index] =
          next[index] === true ||
          (index < value.length &&
            isRegexDotCharacter(value.charCodeAt(index)) &&
            current[index + 1] === true);
      }
    } else {
      for (let index = value.length - 1; index >= 0; index -= 1) {
        current[index] =
          next[index + 1] === true && matchesGlobToken(token, value.charCodeAt(index));
      }
    }
    next = current;
  }
  return next[0] === true;
}

function compileGlobMatcher(pattern: string): (value: string) => boolean {
  const tokens = tokenizeGlob(pattern);
  return (value) => globMatches(tokens, value);
}

function listContextEntries(root: string, relative = ""): string[] {
  const absolute = relative ? path.join(root, ...relative.split("/")) : root;
  const stat = lstatSync(absolute);
  if (stat.isSymbolicLink()) return [relative];
  if (stat.isFile()) return [relative];
  if (!stat.isDirectory()) return [relative];
  const entries: string[] = [];
  for (const name of [...readdirSync(absolute)].sort()) {
    entries.push(...listContextEntries(root, relative ? `${relative}/${name}` : name));
  }
  return entries;
}

function collectContextSource(
  contextRoot: string,
  sourceInput: string,
  collector: Map<string, string>,
  label: string,
): void {
  if (typeof sourceInput !== "string" || sourceInput.trim().length === 0) {
    throw new Error(`${label} tidak valid`);
  }
  if (sourceInput.startsWith("-") || /\$/.test(sourceInput) || sourceInput.includes("\0")) {
    throw new Error(`Sumber ${label} dinamis atau tidak didukung: ${sourceInput}`);
  }
  const raw = sourceInput.replace(/\\/g, "/");
  if (raw.startsWith("/") || /^[A-Za-z]:\//.test(raw)) {
    throw new Error(`Sumber ${label} harus relatif terhadap konteks: ${sourceInput}`);
  }
  const normalized = raw.replace(/^\.\//, "").replace(/\/+$/, "");
  const targetPath = normalized === "" || normalized === "." ? "." : normalized;
  const hasGlob = /[*?[]/.test(targetPath);
  if (!hasGlob) {
    const relative = targetPath === "." ? "" : normalizeRelativePath(targetPath);
    const absolute =
      relative === "" ? contextRoot : path.resolve(contextRoot, ...relative.split("/"));
    if (!pathInside(contextRoot, absolute)) {
      throw new Error(`Sumber ${label} keluar dari konteks build: ${sourceInput}`);
    }
    if (!existsSync(absolute)) {
      throw new Error(`Sumber ${label} tidak ditemukan: ${sourceInput}`);
    }
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink()) {
      throw new Error(`Simbolik tautan tidak diizinkan pada input cache build: ${sourceInput}`);
    }
    if (stat.isFile()) {
      collector.set(relative || path.basename(absolute), sha256File(absolute));
      return;
    }
    if (!stat.isDirectory()) {
      throw new Error(`Jenis sumber ${label} tidak didukung: ${sourceInput}`);
    }
    for (const entry of listContextEntries(absolute)) {
      const entryRelative = relative ? `${relative}/${entry}` : entry;
      const entryAbsolute = path.join(absolute, ...entry.split("/"));
      const entryStat = lstatSync(entryAbsolute);
      if (entryStat.isSymbolicLink()) {
        throw new Error(`Simbolik tautan tidak diizinkan pada input cache build: ${entryRelative}`);
      } else if (entryStat.isFile()) {
        collector.set(entryRelative, sha256File(entryAbsolute));
      } else if (!entryStat.isDirectory()) {
        throw new Error(`Jenis sumber ${label} tidak didukung: ${entryRelative}`);
      }
    }
    return;
  }
  if (targetPath.includes("..")) {
    throw new Error(`Pola sumber ${label} tidak aman: ${sourceInput}`);
  }
  const relativePattern = normalizeRelativePath(targetPath);
  const pattern = relativePattern === "." ? "**" : relativePattern;
  const matcher = compileGlobMatcher(pattern);
  const matches = listContextEntries(contextRoot).filter((entry) => entry !== "" && matcher(entry));
  if (matches.length === 0) {
    throw new Error(`Sumber ${label} tidak cocok dengan berkas apa pun: ${sourceInput}`);
  }
  for (const entry of matches) {
    const absolute = path.resolve(contextRoot, ...entry.split("/"));
    if (!pathInside(contextRoot, absolute)) {
      throw new Error(`Sumber ${label} keluar dari konteks build: ${sourceInput}`);
    }
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink()) {
      throw new Error(`Simbolik tautan tidak diizinkan pada input cache build: ${sourceInput}`);
    } else if (stat.isFile()) {
      collector.set(entry, sha256File(absolute));
    } else if (stat.isDirectory()) {
      for (const child of listContextEntries(absolute)) {
        const childRelative = `${entry}/${child}`;
        const childAbsolute = path.join(absolute, ...child.split("/"));
        const childStat = lstatSync(childAbsolute);
        if (childStat.isSymbolicLink()) {
          throw new Error(
            `Simbolik tautan tidak diizinkan pada input cache build: ${childRelative}`,
          );
        } else if (childStat.isFile()) {
          collector.set(childRelative, sha256File(childAbsolute));
        }
      }
    }
  }
}

function dockerIgnoreDigest(contextRoot: string): string | null {
  const file = path.join(contextRoot, ".dockerignore");
  if (!existsSync(file)) return null;
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(".dockerignore harus berkas reguler tanpa symlink");
  }
  return sha256File(file);
}

function collectStageInputs(
  stage: DockerfileStage,
  stages: DockerfileStage[],
  contextRoot: string,
  options: { allowCrossStage: boolean },
): StageInputCollection {
  const collected = new Map<string, string>();
  const referencedStages: DockerfileStage[] = [];
  let usesRemoteAdd = false;
  let usesDisallowedMount = false;
  for (const instruction of stage.instructions) {
    if (/^(?:COPY|ADD)\s+/i.test(instruction)) {
      const parsed = parseCopyInstruction(instruction);
      if (/^ADD\s+/i.test(instruction)) {
        for (const source of parsed.sources) {
          if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source) || /^git@/i.test(source)) {
            usesRemoteAdd = true;
          }
        }
      }
      if (parsed.from !== null) {
        if (!options.allowCrossStage) {
          throw new Error("COPY --from tidak diizinkan pada tahap dependensi cache bersama");
        }
        const from = parsed.from;
        const referenced = /^\d+$/.test(from)
          ? stages[Number(from)]
          : stages.find((candidate) => candidate.name === from.toLowerCase());
        if (referenced) {
          if (!referencedStages.includes(referenced)) referencedStages.push(referenced);
        } else if (!/@sha256:[0-9a-f]{64}$/.test(from)) {
          throw new Error(`COPY --from eksternal wajib memakai digest sha256: ${from}`);
        }
        continue;
      }
      for (const source of parsed.sources) {
        collectContextSource(contextRoot, source, collected, "COPY/ADD");
      }
      continue;
    }
    if (/^RUN\s+/i.test(instruction)) {
      const mount = parseRunBindMountSources(instruction);
      if (mount.disallowed) usesDisallowedMount = true;
      for (const source of mount.sources) {
        collectContextSource(contextRoot, source, collected, "mount build");
      }
    }
  }
  const files = [...collected.entries()]
    .map(([filePath, sha256]) => ({ path: filePath, sha256 }))
    .sort((left, right) => left.path.localeCompare(right.path));
  return {
    files,
    dockerIgnoreSha256: dockerIgnoreDigest(contextRoot),
    referencedStages,
    usesRemoteAdd,
    usesDisallowedMount,
  };
}

function collectStageInputsWithReferences(
  stage: DockerfileStage,
  stages: DockerfileStage[],
  contextRoot: string,
  options: { allowCrossStage: boolean },
  seen = new Set<DockerfileStage>(),
): StageInputCollection {
  if (seen.has(stage)) throw new Error("Rantai COPY --from tahap Dockerfile tidak valid");
  seen.add(stage);
  const direct = collectStageInputs(stage, stages, contextRoot, options);
  const merged = new Map(direct.files.map((file) => [file.path, file.sha256]));
  let usesRemoteAdd = direct.usesRemoteAdd;
  let usesDisallowedMount = direct.usesDisallowedMount;
  for (const referenced of direct.referencedStages) {
    const nested = collectStageInputsWithReferences(
      referenced,
      stages,
      contextRoot,
      { allowCrossStage: true },
      seen,
    );
    usesRemoteAdd = usesRemoteAdd || nested.usesRemoteAdd;
    usesDisallowedMount = usesDisallowedMount || nested.usesDisallowedMount;
    for (const file of nested.files) {
      merged.set(`stage:${referenced.name ?? "anonymous"}:${file.path}`, file.sha256);
    }
    merged.set(
      `stage:${referenced.name ?? "anonymous"}:recipe`,
      sha256Text(JSON.stringify(recipeInstructions(referenced))),
    );
  }
  return {
    files: [...merged.entries()]
      .map(([filePath, sha256]) => ({ path: filePath, sha256 }))
      .sort((left, right) => left.path.localeCompare(right.path)),
    dockerIgnoreSha256: direct.dockerIgnoreSha256,
    referencedStages: direct.referencedStages,
    usesRemoteAdd,
    usesDisallowedMount,
  };
}

function canonicalArgs(args: Record<string, unknown> | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!args) return result;
  for (const key of Object.keys(args).sort()) {
    if (EXCLUDED_ARG_KEYS.has(key)) continue;
    const value = args[key];
    if (typeof value === "string") {
      result[key] = value;
    } else if (
      typeof value === "number" ||
      typeof value === "boolean" ||
      typeof value === "bigint"
    ) {
      result[key] = String(value);
    }
  }
  return result;
}

function validateVllmPin(options: {
  root: string;
  dockerfileSource: string;
  baseImage: string;
}): string | null {
  const mentionsVllm =
    /(?:^|\n)\s*FROM\s+vllm\/vllm-openai:/i.test(options.dockerfileSource) ||
    /vllm\/vllm-openai/i.test(options.baseImage);
  if (!mentionsVllm) return null;
  const modelLockPath = path.join(options.root, "systems", "ai-plane", "models.lock.json");
  if (!existsSync(modelLockPath)) return null;
  const modelLockSha256 = sha256File(modelLockPath);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(modelLockPath, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("models.lock.json AI Plane tidak dapat dibaca");
  }
  if (!isRecord(parsed) || !isRecord(parsed["dockerImages"])) {
    throw new Error("models.lock.json AI Plane tidak memuat dockerImages");
  }
  const dockerImages = parsed["dockerImages"];
  const baseName = options.baseImage.slice(0, options.baseImage.lastIndexOf("@"));
  const expectedDigest = dockerImages[baseName];
  if (typeof expectedDigest !== "string") {
    throw new Error(`Base image vLLM tidak tercatat di models.lock.json: ${baseName}`);
  }
  const actualDigest = options.baseImage.slice(options.baseImage.lastIndexOf("@") + 1);
  if (actualDigest !== expectedDigest) {
    throw new Error("Digest base vLLM tidak cocok dengan models.lock.json");
  }
  return modelLockSha256;
}

function stageDigestPayload(input: StageInputCollection): {
  copyFiles: BuildCacheContextFile[];
  dockerIgnoreSha256: string | null;
  stageHashesValid: boolean;
} {
  if (input.usesRemoteAdd) {
    throw new Error("ADD jarak jauh tidak didukung untuk kunci cache build");
  }
  if (input.usesDisallowedMount) {
    throw new Error("Mount secret/ssh tidak didukung untuk kunci cache build");
  }
  return {
    copyFiles: input.files,
    dockerIgnoreSha256: input.dockerIgnoreSha256,
    stageHashesValid: true,
  };
}

export function resolveBuildCacheInputs(
  options: ResolveBuildCacheInputsOptions,
): ResolvedBuildCacheInputs {
  const root = realpathSync(path.resolve(options.root ?? process.cwd()));
  const dockerfileRelative = normalizeRelativePath(options.dockerfile);
  const dockerfilePath = path.resolve(root, dockerfileRelative);
  if (!pathInside(root, dockerfilePath)) {
    throw new Error("Dockerfile cache build keluar dari root yang diizinkan");
  }
  const contextRoot = resolveContextRoot(root, options);
  const dockerfileSource = readRegularUtf8File(dockerfilePath);
  const targetValue = (options.target ?? "").trim().toLowerCase();
  const target = targetValue === "" || targetValue === "final" ? "final" : targetValue;
  const baseImage = resolveBaseImageReference(dockerfileSource, target);
  const builderVersion =
    typeof options.builderVersion === "string" && options.builderVersion.trim().length > 0
      ? options.builderVersion.trim()
      : DEFAULT_BUILD_CACHE_BUILDER_VERSION;
  const modelLockSha256 = validateVllmPin({
    root,
    dockerfileSource,
    baseImage,
  });
  const lockCandidates: string[] = [];
  const dockerfileDir = path.dirname(dockerfilePath);
  const localRequirements = path.join(dockerfileDir, "requirements.lock");
  if (/requirements\.lock/.test(dockerfileSource) && !existsSync(localRequirements)) {
    throw new Error(`Lock dependensi wajib tersedia: ${path.relative(root, localRequirements)}`);
  }
  if (existsSync(localRequirements)) {
    lockCandidates.push(path.relative(root, localRequirements).replace(/\\/g, "/"));
  }
  const rootPackageLock = path.join(root, "package-lock.json");
  if (existsSync(rootPackageLock)) {
    lockCandidates.push("package-lock.json");
  }
  const lockFiles = [...new Set(lockCandidates)].sort().map((lockPath) => ({
    path: normalizeRelativePath(lockPath),
    sha256: sha256File(path.join(root, lockPath)),
  }));
  const inputs: BuildCacheInputs = {
    schemaVersion: SCHEMA_VERSION,
    dockerfile: dockerfileRelative,
    dockerfileSha256: sha256Text(dockerfileSource),
    target,
    platform: options.platform,
    baseImage,
    builderVersion,
    args: canonicalArgs(options.args),
    lockFiles,
    modelLockSha256,
  };
  const stages = parseDockerfileStages(dockerfileSource);
  const chain = resolveStageChain(stages, target);
  const targetStage = chain[0];
  if (!targetStage) throw new Error(`Tahap Dockerfile tidak ditemukan: ${target}`);
  const dependencyStage =
    targetStage.name === "dependencies"
      ? targetStage
      : chain.find((stage) => stage.name === "dependencies");
  if (!dependencyStage) {
    const targetInputs = collectStageInputsWithReferences(targetStage, stages, contextRoot, {
      allowCrossStage: true,
    });
    const digest = stageDigestPayload(targetInputs);
    return {
      ...inputs,
      key: buildCacheKey({
        ...inputs,
        kind: "target",
        schemaVersion: SCHEMA_VERSION,
        copyFiles: digest.copyFiles,
        dockerIgnoreSha256: digest.dockerIgnoreSha256,
      }),
    };
  }
  const canonical = canonicalArgs(options.args);
  const dependencyInputsBase = collectStageInputsWithReferences(
    dependencyStage,
    stages,
    contextRoot,
    { allowCrossStage: false },
  );
  const dependencyDigest = stageDigestPayload(dependencyInputsBase);
  const dependencyRecipeSha256 = sha256Text(JSON.stringify(recipeInstructions(dependencyStage)));
  const dependencyInputs = {
    schemaVersion: SCHEMA_VERSION,
    kind: "dependencies",
    dockerfile: dockerfileRelative,
    platform: options.platform,
    baseImage,
    builderVersion,
    args: canonical,
    lockFiles: lockFiles.filter((file) => file.path !== "package-lock.json"),
    recipeSha256: dependencyRecipeSha256,
    copyFiles: dependencyDigest.copyFiles,
    dockerIgnoreSha256: dependencyDigest.dockerIgnoreSha256,
  };
  const dependencyKey = buildCacheKey(dependencyInputs);
  if (targetStage === dependencyStage) {
    return {
      ...inputs,
      key: dependencyKey,
      cacheStage: "dependencies",
      dependencyKey,
      dependencyRecipeSha256,
    };
  }
  const runtimeRecipeSha256 = sha256Text(JSON.stringify(recipeInstructions(targetStage)));
  const runtimeFamilyKey = buildCacheKey({
    schemaVersion: SCHEMA_VERSION,
    kind: "runtime-family",
    dependencyKey,
    dockerfile: dockerfileRelative,
    target,
    platform: options.platform,
    builderVersion,
    runtimeRecipeSha256,
  });
  const targetInputs = collectStageInputsWithReferences(targetStage, stages, contextRoot, {
    allowCrossStage: true,
  });
  const targetDigest = stageDigestPayload(targetInputs);
  const runtimeExactKey = buildCacheKey({
    schemaVersion: SCHEMA_VERSION,
    kind: "runtime-exact",
    dependencyKey,
    dockerfile: dockerfileRelative,
    target,
    platform: options.platform,
    builderVersion,
    runtimeRecipeSha256,
    copyFiles: targetDigest.copyFiles,
    dockerIgnoreSha256: targetDigest.dockerIgnoreSha256,
  });
  return {
    ...inputs,
    key: runtimeExactKey,
    cacheStage: "runtime",
    dependencyKey,
    dependencyRecipeSha256,
    runtimeFamilyKey,
    runtimeExactKey,
  };
}

export function buildCacheKey(inputs: unknown): string {
  return stableDigest(inputs);
}

function validateIntegrityLockedRequirementsText(text: string): void {
  const logicalLines: string[] = [];
  let current = "";
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (current.length === 0 && (trimmed.length === 0 || trimmed.startsWith("#"))) continue;
    if (trimmed.length === 0) continue;
    const continued = trimmed.endsWith("\\");
    const part = continued ? trimmed.slice(0, -1).trim() : trimmed;
    current = current.length === 0 ? part : `${current} ${part}`;
    if (!continued) {
      logicalLines.push(current);
      current = "";
    }
  }
  if (current.length > 0)
    throw new Error("requirements.lock memiliki sambungan baris tidak selesai");
  if (logicalLines.length === 0)
    throw new Error("requirements.lock tidak memiliki dependensi terkunci");
  for (const line of logicalLines) {
    if (line.startsWith("#")) continue;
    if (FORBIDDEN_LOCK_OPTION.test(line) || line.includes("://") || /\bgit\+/.test(line)) {
      throw new Error(
        `requirements.lock memuat opsi atau sumber tidak terkunci: ${line.slice(0, 120)}`,
      );
    }
    if (/--hash=(?!sha256:[0-9a-f]{64}(?:\s|$))/.test(line)) {
      throw new Error("requirements.lock memuat algoritma hash yang tidak didukung");
    }
    const hashes = [...line.matchAll(/--hash=sha256:[0-9a-f]{64}(?=\s|$)/g)];
    if (hashes.length === 0) {
      throw new Error(`requirements.lock tidak memiliki hash integritas: ${line.slice(0, 120)}`);
    }
    const stripped = line
      .replace(/--hash=sha256:[0-9a-f]{64}/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9._,-]+\])?==[^\s]+$/.test(stripped)) {
      throw new Error(`Baris requirements.lock tidak terkunci dengan benar: ${line.slice(0, 120)}`);
    }
  }
}

export interface ReviewedMineruDependencyInputCheck {
  root: string;
  input: ResolvedBuildCacheInputs;
  dockerfile: string;
  context?: string | undefined;
  targetName?: string | undefined;
  platform: string;
  targetId?: string | undefined;
  services?: readonly string[] | undefined;
}

export function assertReviewedMineruDependencyInputs(
  options: ReviewedMineruDependencyInputCheck,
): string {
  const root = realpathSync(path.resolve(options.root));
  const dockerfile = normalizeRelativePath(options.dockerfile);
  const context =
    options.context === undefined || options.context === "."
      ? path.relative(root, path.dirname(path.resolve(root, dockerfile))).replace(/\\/g, "/") || "."
      : normalizeRelativePath(options.context);
  if (
    dockerfile !== REVIEWED_MINERU_DOCKERFILE ||
    context !== REVIEWED_MINERU_CONTEXT ||
    options.platform !== REVIEWED_MINERU_PLATFORM ||
    (options.targetName !== undefined &&
      options.targetName !== "" &&
      options.targetName !== "final") ||
    (options.targetId !== undefined && options.targetId !== REVIEWED_MINERU_TARGET_ID) ||
    (options.services !== undefined &&
      (options.services.length === 0 ||
        options.services.some((service) => !REVIEWED_MINERU_SERVICES.has(service))))
  ) {
    throw new Error(
      "Publikasi cache bersama hanya mendukung target dependensi MinerU yang ditinjau pada platform linux/amd64",
    );
  }
  if (options.input.dependencyRecipeSha256 !== REVIEWED_MINERU_DEPENDENCY_RECIPE_SHA256) {
    throw new Error("Resep tahap dependensi kandidat berbeda dari resep MinerU yang ditinjau");
  }
  if (!REVIEWED_MINERU_BASE_IMAGE.test(options.input.baseImage)) {
    throw new Error(
      "Base image dependensi MinerU wajib vllm/vllm-openai dengan tag spesifik dan digest sha256",
    );
  }
  const source = readRegularUtf8File(path.join(root, dockerfile)).replace(/\r\n/g, "\n");
  const prefix = source.split(/^FROM dependencies AS runtime$/m, 2)[0];
  const reviewedPrefix = prefix?.replace(
    `FROM ${options.input.baseImage} AS dependencies\n`,
    "FROM <base> AS dependencies\n",
  );
  if (
    reviewedPrefix === undefined ||
    sha256Text(reviewedPrefix) !== REVIEWED_MINERU_DEPENDENCY_SOURCE_SHA256
  ) {
    throw new Error("Sumber tahap dependensi MinerU berbeda dari Dockerfile yang ditinjau");
  }
  if (options.input.modelLockSha256 === null) {
    throw new Error("models.lock.json AI Plane wajib tersedia untuk publikasi cache bersama");
  }
  if (Object.keys(options.input.args).length > 0) {
    throw new Error(
      "Argumen build dependensi MinerU di luar SHA rilis tidak didukung untuk cache bersama",
    );
  }
  const requirementsRelative = `${REVIEWED_MINERU_CONTEXT}/requirements.lock`;
  if (!options.input.lockFiles.some((file) => file.path === requirementsRelative)) {
    throw new Error("requirements.lock MinerU wajib masuk sebagai masukan terkunci");
  }
  const requirementsFile = path.resolve(root, ...requirementsRelative.split("/"));
  if (!pathInside(root, requirementsFile)) {
    throw new Error("requirements.lock MinerU tidak ditemukan");
  }
  validateIntegrityLockedRequirementsText(readRegularUtf8File(requirementsFile));
  return REVIEWED_MINERU_DEPENDENCY_RECIPE_SHA256;
}
