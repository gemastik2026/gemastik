import { existsSync, readFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";

const AI_HEAVY_TARGETS = new Set(["mineru", "ai-inference"]);
const SKIPPED_CONSUMERS = new Set(["firecrawl-api"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function scalarText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return "";
}

interface NormalizedBuild {
  key: string;
  composeFile: string;
  service: string;
  context: string;
  dockerfile: string;
  target: string;
  platform: string;
  args: Record<string, string>;
  image: string | null;
  heavy: boolean;
}

export interface BuildTarget {
  id: string;
  context: string;
  dockerfile: string;
  target: string;
  platform: string;
  args: Record<string, string>;
  services: string[];
  composeFiles: string[];
  images: string[];
  heavy: boolean;
}

export interface BuildPlan {
  platform: string;
  composeFiles: string[];
  targets: BuildTarget[];
  failures: string[];
  ok: boolean;
}

export interface BuildMatrixEntry {
  index: number;
  id: string;
  slug: string;
  context: string;
  dockerfile: string;
  target: string;
  platform: string;
  services: string;
  images: string;
  heavy: string;
  args: string;
}

function resolveIncludes(root: string, composeFile: string, seen = new Set<string>()): string[] {
  const absolute = path.resolve(root, composeFile);
  if (seen.has(absolute)) return [];
  seen.add(absolute);
  if (!existsSync(absolute)) return [composeFile];
  const parsed: unknown = parseDocument(readFileSync(absolute, "utf8")).toJS();
  const files = [composeFile];
  const includeRaw = isRecord(parsed) ? parsed["include"] : undefined;
  const includes = isUnknownArray(includeRaw) ? includeRaw : [];
  for (const include of includes) {
    const entry =
      typeof include === "string"
        ? include
        : isRecord(include) && typeof include["path"] === "string"
          ? include["path"]
          : "";
    if (!entry) continue;
    const relative = path
      .relative(root, path.resolve(path.dirname(absolute), entry))
      .replace(/\\/g, "/");
    files.push(...resolveIncludes(root, relative, seen));
  }
  return [...new Set(files)];
}

function normalizeBuild(
  root: string,
  composeFile: string,
  serviceName: string,
  service: unknown,
  platform: string,
): NormalizedBuild | null {
  if (!isRecord(service)) return null;
  const rawBuild = service["build"];
  if (!rawBuild) return null;
  const composeDir = path.dirname(path.resolve(root, composeFile));
  const build: Record<string, unknown> =
    typeof rawBuild === "string" ? { context: rawBuild } : isRecord(rawBuild) ? rawBuild : {};
  if (typeof rawBuild !== "string" && !isRecord(rawBuild)) return null;
  const contextValue = typeof build["context"] === "string" ? build["context"] : ".";
  const contextAbsolute = path.resolve(composeDir, contextValue);
  const context = path.relative(root, contextAbsolute).replace(/\\/g, "/") || ".";
  const dockerfileRelative =
    typeof build["dockerfile"] === "string" ? build["dockerfile"] : "Dockerfile";
  const dockerfileAbsolute = path.resolve(contextAbsolute, dockerfileRelative);
  const dockerfile = path.relative(root, dockerfileAbsolute).replace(/\\/g, "/");
  const target = typeof build["target"] === "string" ? build["target"] : "";
  const args: Record<string, string> = {};
  const rawArgs = build["args"];
  if (isUnknownArray(rawArgs)) {
    for (const item of rawArgs) {
      const [key = "", ...rest] = scalarText(item).split("=");
      args[key] = rest.join("=");
    }
  } else if (isRecord(rawArgs)) {
    for (const [key, value] of Object.entries(rawArgs)) {
      args[key] = scalarText(value);
    }
  }
  const canonicalArgs: Record<string, string> = Object.fromEntries(
    Object.entries(args).sort(([left], [right]) => left.localeCompare(right)),
  );
  const key = [context, dockerfile, target, platform, JSON.stringify(canonicalArgs)].join("|");
  return {
    key,
    composeFile,
    service: serviceName,
    context,
    dockerfile,
    target,
    platform,
    args: canonicalArgs,
    image: typeof service["image"] === "string" ? service["image"] : null,
    heavy: AI_HEAVY_TARGETS.has(serviceName),
  };
}

function servicesFromCompose(source: string): Record<string, unknown> {
  const parsed: unknown = parseDocument(source).toJS();
  if (!isRecord(parsed)) return {};
  const services = parsed["services"];
  return isRecord(services) ? services : {};
}

export function deriveBuildPlan({
  root = process.cwd(),
  platform = "linux/amd64",
}: { root?: string; platform?: string } = {}): BuildPlan {
  const rootCompose = "compose.yml";
  const aiCompose = "systems/ai-plane/compose.yml";
  const failures: string[] = [];
  const services: NormalizedBuild[] = [];
  const composeFiles = resolveIncludes(root, rootCompose);
  const aiFiles = resolveIncludes(root, aiCompose).filter((file) => !file.startsWith("compose"));
  for (const composeFile of composeFiles) {
    const parsedServices = servicesFromCompose(readFileSync(path.join(root, composeFile), "utf8"));
    for (const [serviceName, service] of Object.entries(parsedServices)) {
      if (SKIPPED_CONSUMERS.has(serviceName)) continue;
      const build = normalizeBuild(root, composeFile, serviceName, service, platform);
      if (build) services.push(build);
    }
  }
  for (const composeFile of [...new Set([...aiFiles, aiCompose])]) {
    const absolute = path.join(root, composeFile);
    if (!existsSync(absolute)) continue;
    const parsedServices = servicesFromCompose(readFileSync(absolute, "utf8"));
    for (const [serviceName, service] of Object.entries(parsedServices)) {
      if (SKIPPED_CONSUMERS.has(serviceName)) continue;
      const build = normalizeBuild(root, composeFile, serviceName, service, platform);
      if (build) services.push(build);
    }
  }
  const grouped = new Map<string, BuildTarget>();
  for (const service of services) {
    if (!existsSync(path.join(root, service.dockerfile))) {
      failures.push(`Dockerfile tidak ditemukan untuk ${service.service}: ${service.dockerfile}`);
      continue;
    }
    const existing = grouped.get(service.key);
    if (existing) {
      existing.services.push(service.service);
      existing.composeFiles.push(service.composeFile);
      existing.images = [
        ...new Set([...existing.images, ...(service.image ? [service.image] : [])]),
      ];
      existing.heavy = existing.heavy || service.heavy;
    } else {
      grouped.set(service.key, {
        id: `${service.dockerfile}|${service.target || "final"}|${service.platform}`,
        context: service.context,
        dockerfile: service.dockerfile,
        target: service.target,
        platform: service.platform,
        args: service.args,
        services: [service.service],
        composeFiles: [service.composeFile],
        images: service.image ? [service.image] : [],
        heavy: service.heavy,
      });
    }
  }
  const targets = [...grouped.values()].sort((left, right) => {
    if (left.heavy !== right.heavy) return left.heavy ? 1 : -1;
    return left.id.localeCompare(right.id);
  });
  return {
    platform,
    composeFiles: [...new Set([...composeFiles, ...aiFiles, aiCompose])],
    targets,
    failures,
    ok: failures.length === 0 && targets.length > 0,
  };
}

export function slug(target: BuildTarget): string {
  return target.id
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 80);
}

export function toMatrix(plan: BuildPlan): BuildMatrixEntry[] {
  return plan.targets.map((target, index) => ({
    index,
    id: target.id,
    slug: slug(target),
    context: target.context,
    dockerfile: target.dockerfile,
    target: target.target || "final",
    platform: target.platform,
    services: target.services.join(","),
    images: target.images.join(","),
    heavy: String(target.heavy),
    args: JSON.stringify(target.args),
  }));
}

export function buildArgs(target: BuildTarget): string[] {
  const args: string[] = [];
  for (const [key, value] of Object.entries(target.args)) {
    if (value.startsWith("${") || value === "") continue;
    args.push("--build-arg", `${key}=${value}`);
  }
  return args;
}

export function slugFor(target: BuildTarget): string {
  return slug(target);
}

export function filterPlan(plan: BuildPlan, group: string | undefined): BuildTarget[] {
  if (!group || group === "all") return plan.targets;
  if (group === "standard") {
    return plan.targets.filter(
      (target) =>
        !target.heavy && !/systems\/ai-plane\/postgres\/Dockerfile$/.test(target.dockerfile),
    );
  }
  if (group === "heavy") return plan.targets.filter((target) => target.heavy);
  if (group === "ai-db") {
    return plan.targets.filter((target) =>
      /systems\/ai-plane\/postgres\/Dockerfile$/.test(target.dockerfile),
    );
  }
  throw new Error(`Grup build tidak dikenal: ${group}`);
}

export function dockerBuildCommand(
  target: BuildTarget,
  imageTag: string,
  extraArgs: string[] = [],
): string[] {
  const args = ["buildx", "build", "--load"];
  args.push("--platform", target.platform);
  args.push("--file", target.dockerfile);
  if (target.target) args.push("--target", target.target);
  for (const entry of buildArgs(target)) args.push(entry);
  const scope = `gemastik-${slug(target)}-${target.platform.replace(/\//g, "-")}`;
  args.push("--cache-from", `type=gha,scope=${scope}`);
  args.push("--cache-to", `type=gha,scope=${scope},mode=max`);
  args.push(...extraArgs);
  args.push("--tag", imageTag);
  args.push(target.context);
  return args;
}

function main(): void {
  const args = process.argv.slice(2);
  const platformIndex = args.indexOf("--platform");
  const platform = platformIndex >= 0 ? (args[platformIndex + 1] ?? "linux/amd64") : "linux/amd64";
  const groupIndex = args.indexOf("--matrix-group");
  const group = groupIndex >= 0 ? (args[groupIndex + 1] ?? "all") : "all";
  const plan = deriveBuildPlan({ root: process.cwd(), platform });
  if (args.includes("--matrix")) {
    const filtered = { ...plan, targets: filterPlan(plan, group) };
    process.stdout.write(JSON.stringify({ include: toMatrix(filtered) }) + "\n");
  } else if (args.includes("--json")) {
    process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
  } else {
    console.log(`Rencana build: ${String(plan.targets.length)} target unik untuk ${plan.platform}`);
    for (const target of plan.targets) {
      console.log(
        `- ${target.dockerfile} target ${target.target || "final"}: ${target.services.join(", ")}${target.heavy ? " [berat]" : ""}`,
      );
    }
    const summaryFile = process.env["GITHUB_STEP_SUMMARY"];
    if (summaryFile) {
      const lines = [
        "## Rencana build image",
        "",
        `Target unik: ${String(plan.targets.length)} (${plan.platform})`,
        "",
        "| Dockerfile | Target | Layanan | Berat |",
        "| --- | --- | --- | --- |",
        ...plan.targets.map(
          (target) =>
            `| \`${target.dockerfile}\` | \`${target.target || "final"}\` | ${target.services.join(", ")} | ${target.heavy ? "ya" : "tidak"} |`,
        ),
        "",
      ];
      appendFileSync(summaryFile, lines.join("\n"));
    }
  }
  if (!plan.ok) {
    for (const failure of plan.failures) console.error(failure);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
