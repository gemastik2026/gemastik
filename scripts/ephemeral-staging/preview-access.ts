import { randomToken } from "./util.ts";
import { previewPlatformHostname, previewPpidHostname } from "./preview-contract.ts";
import type { PreviewContract } from "./preview-contract.ts";
import type { PreviewQueueStore, PreviewRoute, PreviewSession } from "./preview-queue.ts";

export interface AccessIdentity {
  email: string;
  subject: string;
  member: boolean;
}

export type AccessIdentityVerifier = (input: {
  token: string;
  hostname: string;
}) => Promise<AccessIdentity | null>;

export type PreviewProxyDecision =
  | {
      action: "proxy";
      status: 200;
      service: "platform" | "ppid-gateway";
      target: string;
      hostname: string;
      headers: Record<string, string>;
      identity: AccessIdentity;
    }
  | {
      action: "respond";
      status: 401 | 403 | 404 | 410;
      reason: string;
      hostname: string;
    };

export function resolvePreviewRoute(
  queue: PreviewQueueStore,
  contract: PreviewContract,
  hostname: string,
  now: Date = new Date(),
): { route: PreviewRoute | null; status: 404 | 410; reason: string } {
  const normalized = hostname.trim().toLowerCase();
  const route = queue.lookupRoute(normalized);
  if (!route) return { route: null, status: contract.proxy.inactiveStatus, reason: "route_absent" };
  if (route.state === "revoked") {
    return { route, status: route.revokedStatus, reason: "route_revoked" };
  }
  const session = queue.getSession(route.sessionId);
  if (
    !session ||
    session.generation !== route.generation ||
    session.status !== "ready" ||
    session.platformHostname === null ||
    session.ppidHostname === null ||
    (normalized !== session.platformHostname && normalized !== session.ppidHostname)
  ) {
    return { route, status: contract.proxy.revokedStatus, reason: "generation_mismatch" };
  }
  const expectedService = normalized === session.platformHostname ? "platform" : "ppid-gateway";
  if (route.service !== expectedService) {
    return { route, status: contract.proxy.revokedStatus, reason: "service_mismatch" };
  }
  if (session.expiresAt !== null && Date.parse(session.expiresAt) <= now.getTime()) {
    return { route, status: contract.proxy.revokedStatus, reason: "session_expired" };
  }
  if (session.subscriptionKey !== null) {
    const parts = session.subscriptionKey.split(":");
    const repositoryId = Number(parts[0]);
    const prNumber = Number(parts[1]);
    const subscription = queue.getSubscription(repositoryId, prNumber);
    if (!subscription || !subscription.active || subscription.activeSessionId !== session.id) {
      return { route, status: contract.proxy.revokedStatus, reason: "request_inactive" };
    }
  }
  return { route, status: 404, reason: "ok" };
}

function forwardedHeaders(
  headers: Record<string, string | undefined>,
  contract: PreviewContract,
  identity: AccessIdentity,
): Record<string, string> {
  const result: Record<string, string> = {};
  const forbidden = new Set([
    contract.proxy.accessIdentityHeader.toLowerCase(),
    "cf-access-authenticated-user-email",
    "cf-access-token",
    "cf-access-client-id",
    "cf-access-client-secret",
    "cf-authorization",
    "cf-connecting-ip",
    "x-forwarded-user",
    "x-forwarded-email",
  ]);
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (forbidden.has(lower)) continue;
    if (lower.startsWith("x-preview-")) continue;
    result[lower] = value;
  }
  result["x-preview-authenticated-email"] = identity.email;
  result["x-preview-authenticated-subject"] = identity.subject;
  result["x-preview-host"] = contract.previewDomain;
  return result;
}

export async function authorizePreviewProxyRequest(input: {
  queue: PreviewQueueStore;
  contract: PreviewContract;
  hostname: string;
  headers: Record<string, string | undefined>;
  verifyAccess: AccessIdentityVerifier;
  now?: Date | undefined;
}): Promise<PreviewProxyDecision> {
  const resolved = resolvePreviewRoute(
    input.queue,
    input.contract,
    input.hostname,
    input.now ?? new Date(),
  );
  if (resolved.route === null || resolved.reason !== "ok") {
    return {
      action: "respond",
      status: resolved.status,
      reason: resolved.reason,
      hostname: input.hostname,
    };
  }
  const tokenKey = Object.keys(input.headers).find(
    (key) => key.toLowerCase() === input.contract.proxy.accessIdentityHeader.toLowerCase(),
  );
  const token = tokenKey === undefined ? undefined : input.headers[tokenKey];
  if (!token) {
    return {
      action: "respond",
      status: 401,
      reason: "access_token_missing",
      hostname: input.hostname,
    };
  }
  let identity: AccessIdentity | null = null;
  try {
    identity = await input.verifyAccess({ token, hostname: input.hostname });
  } catch {
    identity = null;
  }
  if (!identity) {
    return {
      action: "respond",
      status: 401,
      reason: "access_token_invalid",
      hostname: input.hostname,
    };
  }
  if (!identity.member) {
    return {
      action: "respond",
      status: 403,
      reason: "access_not_member",
      hostname: input.hostname,
    };
  }
  const route = resolved.route;
  return {
    action: "proxy",
    status: 200,
    service: route.service,
    target: route.target,
    hostname: route.hostname,
    headers: forwardedHeaders(input.headers, input.contract, identity),
    identity,
  };
}

export interface LightweightProxyRoute {
  hostname: string;
  service: "platform" | "ppid-gateway";
  target: string;
  sessionId: number;
  generation: number;
}

export interface LightweightProxyConfig {
  listener: string;
  defaultStatus: 404 | 410;
  fallbackRoute: null;
  exactHostnames: true;
  routes: LightweightProxyRoute[];
  notes: string[];
}

export function buildLightweightProxyConfig(
  queue: PreviewQueueStore,
  contract: PreviewContract,
  now: Date = new Date(),
): LightweightProxyConfig {
  const routes: LightweightProxyRoute[] = [];
  for (const route of queue.listRoutes()) {
    if (route.state !== "active") continue;
    const resolved = resolvePreviewRoute(queue, contract, route.hostname, now);
    if (resolved.route === null || resolved.reason !== "ok") continue;
    routes.push({
      hostname: route.hostname,
      service: route.service,
      target: route.target,
      sessionId: route.sessionId,
      generation: route.generation,
    });
  }
  return {
    listener: contract.proxy.listener,
    defaultStatus: contract.proxy.inactiveStatus,
    fallbackRoute: null,
    exactHostnames: true,
    routes: routes.sort((left, right) => left.hostname.localeCompare(right.hostname)),
    notes: [
      "Hostname dicocokkan persis tanpa wildcard atau fallback antarsesi.",
      "Hostname tidak aktif mengembalikan 404 dan route yang dicabut mengembalikan 410.",
      "Hanya Platform dan gateway PPID yang diarahkan melalui kanal privat VM preview.",
      "Token Access tidak diteruskan ke kode kandidat.",
    ],
  };
}

export interface PreviewEnvironmentInput {
  contract: PreviewContract;
  repository: string;
  prNumber: number;
  sessionId: number;
  generation: number;
  candidateSha: string;
  platformHostname: string;
  ppidHostname: string;
  tokenFactory?: (() => string) | undefined;
}

export interface PreviewEnvironment {
  env: Record<string, string>;
  uniqueNames: {
    database: string;
    bucket: string;
    volumePrefix: string;
    indexSlot: string;
    reviewAccount: string;
  };
  forbiddenEnabledFlags: string[];
}

export function buildPreviewEnvironment(input: PreviewEnvironmentInput): PreviewEnvironment {
  const tokenFactory = input.tokenFactory ?? (() => randomToken(24));
  const suffix = `${String(input.prNumber)}-${String(input.sessionId)}-${String(input.generation)}`;
  const slug = `preview-${suffix}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const platformUrl = `https://${input.platformHostname}`;
  const ppidUrl = `https://${input.ppidHostname}`;
  const database = `preview_${suffix.replace(/-/g, "_")}`;
  const bucket = `gemastik-${slug}`;
  const volumePrefix = `gemastik-${slug}`;
  const indexSlot = slug;
  const reviewAccount = `reviewer_${slug.replace(/-/g, "_")}`;
  const env: Record<string, string> = {
    NODE_ENV: "production",
    ENVIRONMENT: "preview",
    PREVIEW_MODE: "true",
    PREVIEW_REPOSITORY: input.repository,
    PREVIEW_PR_NUMBER: String(input.prNumber),
    PREVIEW_SESSION_ID: String(input.sessionId),
    PREVIEW_GENERATION: String(input.generation),
    RELEASE_SHA: input.candidateSha,
    AI_PLANE_RELEASE_SHA: input.candidateSha,
    APP_URL: platformUrl,
    PPID_APP_URL: ppidUrl,
    PUBLIC_APP_URL: platformUrl,
    TRUSTED_ORIGIN: platformUrl,
    TRUSTED_ORIGINS: `${platformUrl},${ppidUrl}`,
    CORS_ORIGINS: ppidUrl,
    PPID_MCP_ALLOWED_ORIGINS: platformUrl,
    DUKCAPIL_MCP_ALLOWED_ORIGINS: platformUrl,
    DPMPTSP_MCP_ALLOWED_ORIGINS: platformUrl,
    AUTH_CALLBACK_URL: `${platformUrl}/api/auth/callback`,
    ATTACHMENT_BASE_URL: `${platformUrl}/api/attachments`,
    ATTACHMENT_PUBLIC_URL: `${platformUrl}/api/attachments`,
    MCP_IFRAME_ORIGINS: platformUrl,
    MCP_IFRAME_ALLOWED_ORIGINS: platformUrl,
    PLATFORM_MCP_AGGREGATE_DEV: "false",
    MCP_INTERNAL_ALLOWED_ENDPOINTS:
      "http://ppid-mcp-server:8001/mcp,http://dukcapil-mcp-server:8101/mcp,http://dpmptsp-mcp-server:8201/mcp",
    COOKIE_SECURE: "true",
    COOKIE_SAMESITE: "strict",
    COOKIE_DOMAIN: "",
    COOKIE_PATH: "/",
    COOKIE_PREFIX: `__Host-preview_pr_${String(input.prNumber)}_${String(input.generation)}`,
    SESSION_COOKIE_NAME: `__Host-preview_pr_${String(input.prNumber)}_${String(input.generation)}_session`,
    CITIZEN_COOKIE_NAME: `__Host-preview_pr_${String(input.prNumber)}_${String(input.generation)}_citizen`,
    DUKCAPIL_COOKIE_SECURE: "true",
    DUKCAPIL_COOKIE_SAMESITE: "lax",
    DUKCAPIL_COOKIE_DOMAIN: "",
    DUKCAPIL_ADMIN_ORIGINS: platformUrl,
    DPMPTSP_COOKIE_SECURE: "true",
    DPMPTSP_COOKIE_SAMESITE: "lax",
    DPMPTSP_COOKIE_DOMAIN: "",
    DPMPTSP_ADMIN_ORIGINS: platformUrl,
    POSTGRES_DB: database,
    POSTGRES_USER: `preview_${String(input.prNumber)}`,
    POSTGRES_PASSWORD: tokenFactory(),
    STORAGE_BUCKET: bucket,
    STORAGE_ACCESS_KEY: `preview-${slug}`,
    STORAGE_SECRET_KEY: tokenFactory(),
    PREVIEW_VOLUME_PREFIX: volumePrefix,
    PREVIEW_REVIEW_ACCOUNT: reviewAccount,
    PREVIEW_REVIEW_PASSWORD: tokenFactory(),
    AI_PLANE_INDEX_SLOT: indexSlot,
    AI_PLANE_USE_REAL_SERVICE: "true",
    LIGHTRAG_ADAPTER_URL: "http://lightrag-adapter:9621",
    RUN_OFFICIAL_MIGRATIONS: "true",
    EXTERNAL_SENDING_ENABLED: "false",
    PRODUCTION_MUTATION_ENABLED: "false",
    PRODUCTION_CREDENTIALS_ENABLED: "false",
    FIXTURES_ENABLED: "false",
    MOCKS_ENABLED: "false",
    TEST_RUNNER_ENABLED: "false",
    SEED_DEMO_DATA: "false",
  };
  for (const key of [
    "FIXTURES_ENABLED",
    "MOCKS_ENABLED",
    "TEST_RUNNER_ENABLED",
    "EXTERNAL_SENDING_ENABLED",
    "PRODUCTION_MUTATION_ENABLED",
  ]) {
    if (env[key] === "true") {
      throw new Error(`Flag terlarang aktif untuk preview: ${key}`);
    }
  }
  return {
    env,
    uniqueNames: { database, bucket, volumePrefix, indexSlot, reviewAccount },
    forbiddenEnabledFlags: [
      "FIXTURES_ENABLED",
      "MOCKS_ENABLED",
      "TEST_RUNNER_ENABLED",
      "EXTERNAL_SENDING_ENABLED",
      "PRODUCTION_MUTATION_ENABLED",
    ],
  };
}

export function expectedPreviewHostnames(
  contract: PreviewContract,
  prNumber: number,
): { platform: string; ppid: string } {
  return {
    platform: previewPlatformHostname(contract, prNumber),
    ppid: previewPpidHostname(contract, prNumber),
  };
}

export function sessionRoutesHealthy(session: PreviewSession): boolean {
  return (
    session.status === "ready" &&
    session.platformHostname !== null &&
    session.ppidHostname !== null &&
    session.readyAt !== null
  );
}
