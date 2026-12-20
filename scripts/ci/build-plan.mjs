import { existsSync, readFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";

const AI_HEAVY_TARGETS = new Set(["mineru", "ai-inference"]);
const SKIPPED_CONSUMERS = new Set(["firecrawl-api"]);

function resolveIncludes(root, composeFile, seen = new Set()) {
  const absolute = path.resolve(root, composeFile);
  if (seen.has(absolute)) return [];
  seen.add(absolute);
  if (!existsSync(absolute)) return [composeFile];
  const parsed = parseDocument(readFileSync(absolute, "utf8")).toJS();
  const files = [composeFile];
  for (const include of parsed?.include ?? []) {
    const entry = typeof include === "string" ? include : include.path;
    if (!entry) continue;
    const relative = path
      .relative(root, path.resolve(path.dirname(absolute), entry))
      .replaceAll("\\", "/");
    files.push(...resolveIncludes(root, relative, seen));
  }
  return [...new Set(files)];
}

function normalizeBuild(root, composeFile, serviceName, service, platform) {
  if (!service?.build) return null;
  const composeDir = path.dirname(path.resolve(root, composeFile));
  const build = typeof service.build === "string" ? { context: service.build } : service.build;
  const contextAbsolute = path.resolve(composeDir, build.context ?? ".");
  const context = path.relative(root, contextAbsolute).replaceAll("\\", "/") || ".";
  const dockerfileRelative = build.dockerfile ?? "Dockerfile";
  const dockerfileAbsolute = path.resolve(contextAbsolute, dockerfileRelative);
  const dockerfile = path.relative(root, dockerfileAbsolute).replaceAll("\\", "/");
  const target = build.target ?? "";
  const args = {};
  const rawArgs = build.args ?? {};
  if (Array.isArray(rawArgs)) {
    for (const item of rawArgs) {
      const [key, ...rest] = String(item).split("=");
      args[key] = rest.join("=");
    }
  } else {
    for (const [key, value] of Object.entries(rawArgs)) {
      args[key] = value === null || value === undefined ? "" : String(value);
    }
  }
  const canonicalArgs = Object.fromEntries(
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
    image: typeof service.image === "string" ? service.image : null,
    heavy: AI_HEAVY_TARGETS.has(serviceName),
  };
}

export function deriveBuildPlan({ root = process.cwd(), platform = "linux/amd64" } = {}) {
  const rootCompose = "compose.yml";
  const aiCompose = "systems/ai-plane/compose.yml";
  const failures = [];
  const services = [];
  const composeFiles = resolveIncludes(root, rootCompose);
  const aiFiles = resolveIncludes(root, aiCompose).filter((file) => !file.startsWith("compose"));
  for (const composeFile of composeFiles) {
    const parsed = parseDocument(readFileSync(path.join(root, composeFile), "utf8")).toJS();
    for (const [serviceName, service] of Object.entries(parsed?.services ?? {})) {
      if (SKIPPED_CONSUMERS.has(serviceName)) continue;
      const build = normalizeBuild(root, composeFile, serviceName, service, platform);
      if (build) services.push(build);
    }
  }
  for (const composeFile of [...new Set([...aiFiles, aiCompose])]) {
    const absolute = path.join(root, composeFile);
    if (!existsSync(absolute)) continue;
    const parsed = parseDocument(readFileSync(absolute, "utf8")).toJS();
    for (const [serviceName, service] of Object.entries(parsed?.services ?? {})) {
      if (SKIPPED_CONSUMERS.has(serviceName)) continue;
      const build = normalizeBuild(root, composeFile, serviceName, service, platform);
      if (build) services.push(build);
    }
  }
  const grouped = new Map();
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

export function slug(target) {
  return target.id
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 80);
}

export function toMatrix(plan) {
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

export function buildArgs(target) {
  const args = [];
  for (const [key, value] of Object.entries(target.args)) {
    if (value.startsWith("${") || value === "") continue;
    args.push("--build-arg", `${key}=${value}`);
  }
  return args;
}

export function slugFor(target) {
  return slug(target);
}

export function filterPlan(plan, group) {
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

export function dockerBuildCommand(target, imageTag, extraArgs = []) {
  const args = ["buildx", "build", "--load"];
  args.push("--platform", target.platform);
  args.push("--file", target.dockerfile);
  if (target.target) args.push("--target", target.target);
  for (const entry of buildArgs(target)) args.push(entry);
  const scope = `gemastik-${slug(target)}-${target.platform.replaceAll("/", "-")}`;
  args.push("--cache-from", `type=gha,scope=${scope}`);
  args.push("--cache-to", `type=gha,scope=${scope},mode=max`);
  args.push(...extraArgs);
  args.push("--tag", imageTag);
  args.push(target.context);
  return args;
}

async function main() {
  const args = process.argv.slice(2);
  const platformIndex = args.indexOf("--platform");
  const platform = platformIndex >= 0 ? args[platformIndex + 1] : "linux/amd64";
  const groupIndex = args.indexOf("--matrix-group");
  const group = groupIndex >= 0 ? args[groupIndex + 1] : "all";
  const plan = deriveBuildPlan({ root: process.cwd(), platform });
  if (args.includes("--matrix")) {
    const filtered = { ...plan, targets: filterPlan(plan, group) };
    process.stdout.write(`${JSON.stringify({ include: toMatrix(filtered) })}\n`);
  } else if (args.includes("--json")) {
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
  } else {
    console.log(`Rencana build: ${plan.targets.length} target unik untuk ${plan.platform}`);
    for (const target of plan.targets) {
      console.log(
        `- ${target.dockerfile} target ${target.target || "final"}: ${target.services.join(", ")}${target.heavy ? " [berat]" : ""}`,
      );
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      const lines = [
        "## Rencana build image",
        "",
        `Target unik: ${plan.targets.length} (${plan.platform})`,
        "",
        "| Dockerfile | Target | Layanan | Berat |",
        "| --- | --- | --- | --- |",
        ...plan.targets.map(
          (target) =>
            `| \`${target.dockerfile}\` | \`${target.target || "final"}\` | ${target.services.join(", ")} | ${target.heavy ? "ya" : "tidak"} |`,
        ),
        "",
      ];
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n"));
    }
  }
  if (!plan.ok) {
    for (const failure of plan.failures) console.error(failure);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
