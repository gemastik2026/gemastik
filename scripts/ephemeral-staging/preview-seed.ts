import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { buildPreviewEnvironment } from "./preview-access.ts";
import { previewPlatformHostname, previewPpidHostname } from "./preview-contract.ts";
import type { PreviewContract } from "./preview-contract.ts";
import { sha256File } from "./util.ts";

const execFileAsync = promisify(execFile);
const MAX_SEED_CONTENT_BYTES = 512 * 1024 * 1024;
const MAX_BUILD_CACHE_SEED_BYTES = 32 * 1024 ** 3;
const MIN_SEED_DISK_BYTES = 128 * 1024 * 1024;
const SEED_LABEL = "GEMPREVIEW";

export interface PreviewSeedManifestFile {
  path: string;
  size: number;
  sha256: string;
}

export interface PreviewSeedManifest {
  schemaVersion: 1;
  repository: string;
  repositoryId: number;
  prNumber: number;
  sessionId: number;
  generation: number;
  candidateSha: string;
  baseSha: string | null;
  files: readonly PreviewSeedManifestFile[];
}

export interface PreviewSeedInput {
  contract: PreviewContract;
  repository: string;
  prNumber: number;
  sessionId: number;
  generation: number;
  candidateSha: string;
  baseSha: string | null;
  archivePath: string;
  workspaceDir: string;
  buildCacheTarPath?: string | undefined;
  tokenFactory?: (() => string) | undefined;
}

export interface PreviewSeedContentResult {
  contentDir: string;
  manifest: PreviewSeedManifest;
  manifestSha256: string;
}

export interface PreviewSeedDiskResult extends PreviewSeedContentResult {
  seedPath: string;
  seedSha256: string;
  sizeBytes: number;
}

function fail(message: string): never {
  throw new Error(message);
}

function secretBase64(): string {
  return randomBytes(32).toString("base64");
}

function envValue(value: string): string {
  if (/[\r\n\0]/.test(value)) fail("Nilai environment preview memuat karakter terlarang");
  return /\s|#|["'\\]/.test(value) ? JSON.stringify(value) : value;
}

export function serializePreviewEnv(env: Record<string, string>): string {
  return `${Object.keys(env)
    .sort()
    .map((key) => `${key}=${envValue(env[key] ?? "")}`)
    .join("\n")}\n`;
}

export function buildPreviewSeedBootstrap(input: {
  contract: PreviewContract;
  prNumber: number;
  sessionId: number;
  generation: number;
  candidateSha: string;
}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    sessionId: input.sessionId,
    generation: input.generation,
    candidateSha: input.candidateSha,
    sourceRoot: "/opt/gemastik-preview/source",
    composeProject: `gemastik-preview-${String(input.prNumber)}-${String(input.sessionId)}-${String(input.generation)}`,
    composeFiles: ["compose.preview.yml", "compose.preview.override.yml"],
    envFile: "preview.env",
    services: [
      "platform-web",
      "platform-api",
      "platform-knowledge-worker",
      "platform-attachment-worker",
      "platform-scraping-worker",
      "ppid-web",
      "ppid-api",
      "ppid-mcp-server",
      "dukcapil-api",
      "dukcapil-mcp-server",
      "dpmptsp-api",
      "dpmptsp-mcp-server",
      "lightrag-postgres",
      "lightrag-adapter",
      "firecrawl-api",
      "firecrawl-playwright",
      "firecrawl-redis",
      "firecrawl-rabbitmq",
      "firecrawl-postgres",
    ],
    readinessChecks: [
      { url: "http://127.0.0.1:3000/api/health", timeoutMs: 1_800_000 },
      { url: "http://127.0.0.1:8080/api/health", timeoutMs: 1_800_000 },
      { url: "http://127.0.0.1:9621/health", timeoutMs: 1_800_000 },
    ],
    readyMarker: "/run/gemastik-preview/ready.json",
  };
}

export function buildPreviewSeedEnvironment(input: PreviewSeedInput): Record<string, string> {
  const tokenFactory = input.tokenFactory ?? (() => randomBytes(24).toString("base64url"));
  const environment = buildPreviewEnvironment({
    contract: input.contract,
    repository: input.repository,
    prNumber: input.prNumber,
    sessionId: input.sessionId,
    generation: input.generation,
    candidateSha: input.candidateSha,
    platformHostname: previewPlatformHostname(input.contract, input.prNumber),
    ppidHostname: previewPpidHostname(input.contract, input.prNumber),
    tokenFactory,
  });
  const env = { ...environment.env };
  const reviewPassword = env["PREVIEW_REVIEW_PASSWORD"] ?? tokenFactory();
  const reviewSlug = environment.uniqueNames.reviewAccount;
  const reviewEmail = `${reviewSlug}@preview.localhost`;
  const ppidUsername = `reviewer_${String(input.prNumber)}`;
  const integrationToken = tokenFactory();
  const lightragServiceToken = tokenFactory();
  const signingSecret = secretBase64();
  const workspaceSecret = secretBase64();
  const firecrawlPassword = tokenFactory();
  const firecrawlBullKey = tokenFactory();
  Object.assign(env, {
    PREVIEW_REVIEW_EMAIL: reviewEmail,
    PREVIEW_REVIEW_ACCOUNT: reviewEmail,
    PREVIEW_REVIEW_PASSWORD: reviewPassword,
    PREVIEW_PPID_USERNAME: ppidUsername,
    PREVIEW_PPID_PASSWORD: reviewPassword,
    BOOTSTRAP_ADMIN_EMAIL: reviewEmail,
    BOOTSTRAP_ADMIN_PASSWORD: reviewPassword,
    BOOTSTRAP_ADMIN_NAME: "Preview Reviewer",
    FIRST_ADMIN_USERNAME: ppidUsername,
    FIRST_ADMIN_PASSWORD: reviewPassword,
    PPID_POSTGRES_USER: `preview_ppid_${String(input.prNumber)}`,
    PPID_POSTGRES_PASSWORD: tokenFactory(),
    PPID_POSTGRES_DB: `preview_ppid_${String(input.prNumber)}`,
    SECRET_KEY: secretBase64(),
    PPID_INTEGRATION_TOKEN: integrationToken,
    PPID_MCP_ACCESS_TOKEN: tokenFactory(),
    DUKCAPIL_INTEGRATION_TOKEN: tokenFactory(),
    DUKCAPIL_MCP_ACCESS_TOKEN: tokenFactory(),
    DUKCAPIL_ADMIN_USERNAME: `reviewer_${String(input.prNumber)}`,
    DUKCAPIL_ADMIN_PASSWORD: reviewPassword,
    DUKCAPIL_SESSION_SECRET: secretBase64(),
    DPMPTSP_INTEGRATION_TOKEN: tokenFactory(),
    DPMPTSP_MCP_ACCESS_TOKEN: tokenFactory(),
    DPMPTSP_ADMIN_USERNAME: `reviewer_${String(input.prNumber)}`,
    DPMPTSP_ADMIN_PASSWORD: reviewPassword,
    DPMPTSP_SESSION_SECRET: secretBase64(),
    INTERNAL_API_TOKEN: tokenFactory(),
    GOV_AGENT_ATTACHMENT_KEY: secretBase64(),
    GOV_AGENT_COOKIE_HASH_KEY: secretBase64(),
    MCP_CREDENTIAL_KEY_BASE64: secretBase64(),
    AI_PLANE_RELEASE_SHA: input.candidateSha,
    AI_PLANE_HOME: "/opt/gemastik-preview/ai-plane",
    AI_PLANE_INDEX_SLOT: environment.uniqueNames.indexSlot,
    AI_PLANE_UID: "1000",
    AI_PLANE_GID: "1000",
    AI_PLANE_ENV_FILE: "/run/gemastik-preview/preview.env",
    AI_PLANE_SERVICE_TOKEN: lightragServiceToken,
    AI_PLANE_SIGNING_SECRET: signingSecret,
    LIGHTRAG_SERVICE_TOKEN: lightragServiceToken,
    LIGHTRAG_SIGNING_SECRET: signingSecret,
    LIGHTRAG_WORKSPACE_SECRET: workspaceSecret,
    LIGHTRAG_POSTGRES_USER: `preview_lightrag_${String(input.prNumber)}`,
    LIGHTRAG_POSTGRES_PASSWORD: tokenFactory(),
    LIGHTRAG_POSTGRES_DB: `preview_lightrag_${String(input.prNumber)}_${String(input.sessionId)}_${String(input.generation)}`,
    PLATFORM_POSTGRES_VOLUME: `${environment.uniqueNames.volumePrefix}-platform-postgres`,
    PLATFORM_SEAWEEDFS_VOLUME: `${environment.uniqueNames.volumePrefix}-platform-seaweedfs`,
    AI_PLANE_OLLAMA_URL: "http://host.docker.internal:11434",
    OLLAMA_BASE_URL: "http://host.docker.internal:11434",
    OLLAMA_MODEL: "gemma4:26b",
    OLLAMA_EMBEDDING_MODEL: "bge-m3",
    AI_PLANE_RERANK_URL: "http://ai-inference:8001/v1/rerank",
    MINERU_LOCAL_ENDPOINT: "http://mineru-api:8000",
    FIRECRAWL_BASE_URL: "http://firecrawl-api:3002",
    FIRECRAWL_HOST_PORT: "3002",
    FIRECRAWL_POSTGRES_PASSWORD: firecrawlPassword,
    FIRECRAWL_BULL_AUTH_KEY: firecrawlBullKey,
    LIGHTRAG_ADAPTER_URL: "http://lightrag-adapter:9621",
    PPID_APP_URL: `https://${previewPpidHostname(input.contract, input.prNumber)}:${String(input.contract.previewPort)}`,
    PPID_WEB_PORT: "8080",
    PLATFORM_WEB_PORT: "3000",
    PLATFORM_API_PORT: "4000",
  });
  return env;
}

export function writePreviewSeedContent(input: PreviewSeedInput): PreviewSeedContentResult {
  if (!existsSync(input.archivePath) || !statSync(input.archivePath).isFile()) {
    fail("Arsip source preview tidak ditemukan");
  }
  const archiveSize = statSync(input.archivePath).size;
  if (archiveSize <= 0 || archiveSize > MAX_SEED_CONTENT_BYTES) {
    fail("Ukuran arsip source preview di luar batas");
  }
  const contentDir = path.join(input.workspaceDir, "seed-content");
  mkdirSync(contentDir, { recursive: true, mode: 0o700 });
  const sourceTarget = path.join(contentDir, "source.tar");
  copyFileSync(input.archivePath, sourceTarget);
  chmodSync(sourceTarget, 0o600);
  const envText = serializePreviewEnv(buildPreviewSeedEnvironment(input));
  const envPath = path.join(contentDir, "preview.env");
  writeFileSync(envPath, envText, { encoding: "utf8", mode: 0o600 });
  const bootstrapPath = path.join(contentDir, "bootstrap.json");
  writeFileSync(
    bootstrapPath,
    JSON.stringify(
      buildPreviewSeedBootstrap({
        contract: input.contract,
        prNumber: input.prNumber,
        sessionId: input.sessionId,
        generation: input.generation,
        candidateSha: input.candidateSha,
      }),
      null,
      2,
    ) + "\n",
    { encoding: "utf8", mode: 0o600 },
  );
  const seedFileNames = ["source.tar", "bootstrap.json", "preview.env"];
  if (input.buildCacheTarPath !== undefined) {
    if (!existsSync(input.buildCacheTarPath) || !statSync(input.buildCacheTarPath).isFile()) {
      fail("Arsip cache build preview tidak ditemukan");
    }
    const cacheTarSize = statSync(input.buildCacheTarPath).size;
    if (cacheTarSize <= 0 || cacheTarSize > MAX_BUILD_CACHE_SEED_BYTES) {
      fail("Ukuran arsip cache build preview di luar batas");
    }
    const cacheTarTarget = path.join(contentDir, "build-cache.tar");
    copyFileSync(input.buildCacheTarPath, cacheTarTarget);
    chmodSync(cacheTarTarget, 0o600);
    seedFileNames.push("build-cache.tar");
  }
  const files: PreviewSeedManifestFile[] = seedFileNames.map((relative) => {
    const file = path.join(contentDir, relative);
    return { path: relative, size: statSync(file).size, sha256: sha256File(file) };
  });
  const manifest: PreviewSeedManifest = {
    schemaVersion: 1,
    repository: input.repository,
    repositoryId: input.contract.repositoryId,
    prNumber: input.prNumber,
    sessionId: input.sessionId,
    generation: input.generation,
    candidateSha: input.candidateSha,
    baseSha: input.baseSha,
    files,
  };
  const manifestPath = path.join(contentDir, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  return { contentDir, manifest, manifestSha256: sha256File(manifestPath) };
}

export async function createPreviewSeedDisk(
  input: PreviewSeedInput & { mke2fsBinary?: string | undefined },
): Promise<PreviewSeedDiskResult> {
  const content = writePreviewSeedContent(input);
  const seedPath = path.join(input.workspaceDir, "seed.raw");
  let contentBytesTotal = 0;
  for (const file of content.manifest.files) contentBytesTotal += file.size;
  const sizeBytes = Math.max(
    MIN_SEED_DISK_BYTES,
    Math.ceil((contentBytesTotal + 64 * 1024 * 1024) / (1024 * 1024)) * 1024 * 1024,
  );
  const fd = openSync(seedPath, "w", 0o600);
  try {
    truncateSync(seedPath, sizeBytes);
  } finally {
    closeSync(fd);
  }
  await execFileAsync(
    input.mke2fsBinary ?? "mke2fs",
    ["-q", "-t", "ext4", "-L", SEED_LABEL, "-d", content.contentDir, "-F", seedPath],
    { windowsHide: true, timeout: 120_000, maxBuffer: 2 * 1024 * 1024 },
  );
  chmodSync(seedPath, 0o600);
  return {
    ...content,
    seedPath,
    seedSha256: sha256File(seedPath),
    sizeBytes,
  };
}
