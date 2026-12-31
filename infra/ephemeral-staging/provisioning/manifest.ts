import { fail, isRecord } from "../scripts/lib/contracts.ts";

export type ManifestPermissionLevel = "read" | "write";

export interface AppManifest {
  readonly name: string;
  readonly description: string;
  readonly url: string;
  readonly redirect_url: string;
  readonly public: false;
  readonly default_permissions: Record<string, ManifestPermissionLevel>;
  readonly default_events: string[];
  readonly hook_attributes?: { readonly url: string; readonly active: true };
  readonly request_oauth_on_install: false;
}

const PREVIEW_EVENTS = [
  "issue_comment",
  "pull_request",
  "workflow_run",
  "check_run",
  "check_suite",
  "status",
  "push",
  "installation",
  "installation_repositories",
];

function requireHttpsUrl(value: unknown, label: string): string {
  if (typeof value !== "string") fail(`${label} wajib berupa URL`);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    fail(`${label} tidak valid`);
  }
  if (parsed.protocol !== "https:") fail(`${label} wajib HTTPS`);
  return parsed.toString();
}

function requireLoopbackRedirect(value: unknown): string {
  if (typeof value !== "string") fail("redirect_url wajib berupa URL loopback");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    fail("redirect_url tidak valid");
  }
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.pathname !== "/callback"
  ) {
    fail("redirect_url wajib http://127.0.0.1:<port>/callback");
  }
  return parsed.toString();
}

export function manifestActionUrl({
  organization,
  state,
}: {
  readonly organization: unknown;
  readonly state: unknown;
}): string {
  if (organization !== "gemastik2026") fail("Organisasi manifest di luar scope");
  if (typeof state !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(state)) {
    fail("State manifest tidak valid");
  }
  return `https://github.com/organizations/${encodeURIComponent(organization)}/settings/apps/new?state=${encodeURIComponent(state)}`;
}

function appNameInScope(app: Record<string, unknown>): boolean {
  const name = app["name"];
  if (typeof name !== "string" || name.length === 0 || name.length > 34) return false;
  if (/-(?:vfy|stat|prom)$/.test(name)) return false;
  if (app["profile"] === "acceptance") {
    return name.startsWith("gemastik-ci-acceptance-public-");
  }
  if (app["profile"] === "release") {
    return name.startsWith("gemastik-release-");
  }
  return name.startsWith("gemastik-ci-acceptance-public-") || name.startsWith("gemastik-release-");
}

export function buildManifest({
  app,
  homepageUrl,
  redirectUrl,
}: {
  readonly app: unknown;
  readonly homepageUrl: unknown;
  readonly redirectUrl: unknown;
}): AppManifest {
  if (!isRecord(app)) fail("Definisi App wajib tersedia");
  const name = app["name"];
  if (typeof name !== "string" || name.length === 0 || name.length > 34) {
    fail("Nama App tidak valid");
  }
  if (!appNameInScope(app)) {
    fail("Nama App di luar scope profil");
  }
  const rawPermissions = app["permissions"];
  if (!isRecord(rawPermissions)) {
    fail("Izin App wajib berupa objek");
  }
  const permissions: Record<string, ManifestPermissionLevel> = {};
  for (const [permissionName, level] of Object.entries(rawPermissions)) {
    if (!/^[a-z][a-z0-9_]*$/.test(permissionName)) fail(`Nama izin tidak valid: ${permissionName}`);
    if (level !== "read" && level !== "write") fail(`Level izin tidak valid: ${permissionName}`);
    permissions[permissionName] = level;
  }
  const description = app["description"];
  const isPreview = app["id"] === "preview";
  const webhookUrl = app["webhookUrl"];
  const base: AppManifest = {
    name,
    description: typeof description === "string" ? description : "",
    url: requireHttpsUrl(homepageUrl, "homepageUrl"),
    redirect_url: requireLoopbackRedirect(redirectUrl),
    public: false,
    default_permissions: permissions,
    default_events: isPreview ? [...PREVIEW_EVENTS] : [],
    request_oauth_on_install: false,
  };
  if (!isPreview) return base;
  if (typeof webhookUrl !== "string") fail("webhookUrl preview wajib tersedia");
  const parsedWebhook = requireHttpsUrl(webhookUrl, "webhookUrl");
  if (new URL(parsedWebhook).pathname !== "/webhooks/github/preview") {
    fail("Path webhook preview tidak valid");
  }
  return {
    ...base,
    hook_attributes: {
      url: parsedWebhook,
      active: true,
    },
  };
}
