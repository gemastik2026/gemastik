import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { isRecord } from "../scripts/lib/contracts.ts";
import {
  loadAllConfig,
  loadConfig,
  requireApp,
  selectProfile,
  validateConfig,
} from "../provisioning/config.ts";
import type { ProfileName, ProvisioningApp, SelectedConfig } from "../provisioning/config.ts";
import { buildManifest, manifestActionUrl } from "../provisioning/manifest.ts";
import { createStateStore } from "../provisioning/state.ts";
import { exchangeManifestCode, verifyInstallation } from "../provisioning/github.ts";
import type { FetchImpl, FetchInitLike, HttpResponseLike } from "../provisioning/github.ts";
import {
  runGhCommand,
  storeAppCredentials,
  verifyEnvironmentBranchPolicies,
} from "../provisioning/gh.ts";
import type { GhCall, RunGh, SpawnImpl, SpawnOptionsLike } from "../provisioning/gh.ts";
import { startProvisioningServer } from "../provisioning/server.ts";

interface RawTarget {
  name: string;
  fullName: string;
  private: boolean;
  id?: number;
}

interface RawRepositoryObject {
  name: string;
  fullName?: string;
  private?: boolean;
}

type RawRepository = string | RawRepositoryObject;

interface RawApp {
  id: string;
  name: string;
  description: string;
  repository: RawRepository;
  permissions: Record<string, string>;
  variablePrefix: string;
  secretName: string;
  environments: string[];
  hostOnly?: boolean;
  webhookUrl?: string;
}

interface RawProfile {
  target: RawTarget;
  settingsRepository?: string;
  repositories?: unknown;
  repository?: unknown;
  apps: [RawApp, RawApp, RawApp, RawApp, RawApp];
  [key: string]: unknown;
}

interface RawProfiles {
  acceptance: RawProfile;
  release: RawProfile;
  [key: string]: RawProfile;
}

interface RawConfig {
  organization: string;
  homepageUrl: string;
  profiles: RawProfiles;
  [key: string]: unknown;
}

interface ParsedManifest {
  name: string;
  public: boolean;
  default_permissions: Record<string, unknown>;
  default_events: unknown[];
  redirect_url: string;
  [key: string]: unknown;
}

interface RegistrationPage {
  action: string;
  state: string;
  manifest: ParsedManifest;
}

interface FakeInstallation {
  id: number;
  app_id: number;
  app_slug: string;
  app_name: string;
  account: { login: string; type: string };
  repository_selection: string;
  target_type: string;
  suspended_at: string | null;
  permissions: Record<string, string>;
}

interface FakeRepository {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  owner: { login: string };
}

interface FakeRepositories {
  total_count: number;
  repository_selection: string;
  repositories: FakeRepository[];
}

interface FakeBranchPolicy {
  id: number;
  name: string;
  type: string;
}

interface FakeDeploymentBranchPolicy {
  protected_branches: boolean;
  custom_branch_policies: boolean;
}

interface FakeEnvironment {
  name: string;
  deployment_branch_policy?: FakeDeploymentBranchPolicy;
  branch_policies?: FakeBranchPolicy[];
  total_count?: number;
}

interface FetchCall {
  url: string;
  method: string;
  headers: Readonly<Record<string, string>>;
  body: string | undefined;
}

interface FakeGithub {
  fetchImpl: FetchImpl;
  calls: FetchCall[];
  events: string[];
  registerAppForCode(code: string, app: ProvisioningApp): number;
  appIds: Map<string, number>;
  installations: Map<number, FakeInstallation>;
  installationByApp: Map<number, FakeInstallation>;
  repositoriesByApp: Map<number, FakeRepositories>;
  repositoryIdByApp: Map<number, number>;
  environments: Map<string, FakeEnvironment>;
}

interface GhCallRecord {
  args: string[];
  input: string | Buffer | undefined;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function required<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message);
  return value;
}

function at<T>(values: readonly T[], index: number): T {
  const value = values[index];
  if (value === undefined) throw new Error(`Indeks tidak tersedia: ${String(index)}`);
  return value;
}

function parseRawTarget(value: unknown): RawTarget {
  if (!isRecord(value)) throw new Error("target fixture tidak valid");
  const name = value["name"];
  const fullName = value["fullName"];
  const isPrivate = value["private"];
  const id = value["id"];
  if (typeof name !== "string" || typeof fullName !== "string" || typeof isPrivate !== "boolean") {
    throw new Error("target fixture tidak valid");
  }
  if (id !== undefined && (typeof id !== "number" || !Number.isSafeInteger(id))) {
    throw new Error("id target fixture tidak valid");
  }
  const target: RawTarget = { name, fullName, private: isPrivate };
  if (id !== undefined) target.id = id;
  return target;
}

function parseRawRepository(value: unknown): RawRepository {
  if (typeof value === "string") return value;
  if (!isRecord(value)) throw new Error("repo fixture tidak valid");
  const name = value["name"];
  const fullName = value["fullName"];
  const isPrivate = value["private"];
  if (typeof name !== "string") throw new Error("repo fixture tidak valid");
  if (fullName !== undefined && typeof fullName !== "string") {
    throw new Error("repo fixture tidak valid");
  }
  if (isPrivate !== undefined && typeof isPrivate !== "boolean") {
    throw new Error("repo fixture tidak valid");
  }
  const repository: RawRepositoryObject = { name };
  if (fullName !== undefined) repository.fullName = fullName;
  if (isPrivate !== undefined) repository.private = isPrivate;
  return repository;
}

function parseRawApp(value: unknown): RawApp {
  if (!isRecord(value)) throw new Error("app fixture tidak valid");
  const id = value["id"];
  const name = value["name"];
  const description = value["description"];
  const permissionsRaw = value["permissions"];
  const variablePrefix = value["variablePrefix"];
  const secretName = value["secretName"];
  const environmentsRaw = value["environments"];
  const hostOnly = value["hostOnly"];
  const webhookUrl = value["webhookUrl"];
  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    typeof description !== "string" ||
    typeof variablePrefix !== "string" ||
    typeof secretName !== "string" ||
    !isRecord(permissionsRaw) ||
    !isUnknownArray(environmentsRaw)
  ) {
    throw new Error("app fixture tidak valid");
  }
  const permissions: Record<string, string> = {};
  for (const [key, level] of Object.entries(permissionsRaw)) {
    if (typeof level !== "string") throw new Error("izin fixture tidak valid");
    permissions[key] = level;
  }
  const environments: string[] = [];
  for (const environment of environmentsRaw) {
    if (typeof environment !== "string") throw new Error("environment fixture tidak valid");
    environments.push(environment);
  }
  const app: RawApp = {
    id,
    name,
    description,
    repository: parseRawRepository(value["repository"]),
    permissions,
    variablePrefix,
    secretName,
    environments,
  };
  if (hostOnly !== undefined) {
    if (typeof hostOnly !== "boolean") throw new Error("hostOnly fixture tidak valid");
    app.hostOnly = hostOnly;
  }
  if (webhookUrl !== undefined) {
    if (typeof webhookUrl !== "string") throw new Error("webhookUrl fixture tidak valid");
    app.webhookUrl = webhookUrl;
  }
  return app;
}

function parseRawProfile(value: unknown): RawProfile {
  if (!isRecord(value)) throw new Error("profil fixture tidak valid");
  const rawApps = value["apps"];
  if (!isUnknownArray(rawApps) || rawApps.length !== 5) {
    throw new Error("apps fixture tidak valid");
  }
  const a0 = parseRawApp(rawApps[0]);
  const a1 = parseRawApp(rawApps[1]);
  const a2 = parseRawApp(rawApps[2]);
  const a3 = parseRawApp(rawApps[3]);
  const a4 = parseRawApp(rawApps[4]);
  const profile: RawProfile = {
    target: parseRawTarget(value["target"]),
    apps: [a0, a1, a2, a3, a4],
  };
  const settingsRepository = value["settingsRepository"];
  if (settingsRepository !== undefined) {
    if (typeof settingsRepository !== "string")
      throw new Error("settingsRepository fixture tidak valid");
    profile.settingsRepository = settingsRepository;
  }
  return profile;
}

function parseRawConfig(value: unknown): RawConfig {
  if (!isRecord(value)) throw new Error("konfigurasi fixture tidak valid");
  const organization = value["organization"];
  const homepageUrl = value["homepageUrl"];
  const profilesRaw = value["profiles"];
  if (
    typeof organization !== "string" ||
    typeof homepageUrl !== "string" ||
    !isRecord(profilesRaw)
  ) {
    throw new Error("konfigurasi fixture tidak valid");
  }
  const profiles: RawProfiles = {
    acceptance: parseRawProfile(profilesRaw["acceptance"]),
    release: parseRawProfile(profilesRaw["release"]),
  };
  return { organization, homepageUrl, profiles };
}

const PARSED_RAW_CONFIG: unknown = JSON.parse(
  readFileSync(fileURLToPath(new URL("../provisioning/config/apps.json", import.meta.url)), "utf8"),
);
const RAW_CONFIG = parseRawConfig(PARSED_RAW_CONFIG);

function testPrivateKey(type: "pkcs8" | "pkcs1" = "pkcs8"): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const exported = privateKey.export({ type, format: "pem" });
  if (typeof exported !== "string") throw new Error("kunci privat fixture bukan string");
  return exported;
}

function response(status: number, body?: unknown): HttpResponseLike {
  const text = body === undefined ? "" : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text(): Promise<string> {
      return Promise.resolve(text);
    },
  };
}

function decodeHtml(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function isParsedManifest(value: unknown): value is ParsedManifest {
  if (!isRecord(value)) return false;
  const name = value["name"];
  const isPublic = value["public"];
  const permissions = value["default_permissions"];
  const events = value["default_events"];
  const redirect = value["redirect_url"];
  return (
    typeof name === "string" &&
    typeof isPublic === "boolean" &&
    isRecord(permissions) &&
    isUnknownArray(events) &&
    typeof redirect === "string"
  );
}

function parseRegistrationPage(html: string): RegistrationPage {
  const actionMatch = html.match(/<form method="post" action="([^"]+)"/);
  assert.ok(actionMatch, "form manifest harus ada");
  const manifestMatch = html.match(/name="manifest" value="([^"]+)"/);
  assert.ok(manifestMatch, "input manifest harus ada");
  const actionRaw = actionMatch[1];
  const manifestRaw = manifestMatch[1];
  assert.ok(actionRaw);
  assert.ok(manifestRaw);
  const action = decodeHtml(actionRaw);
  const url = new URL(action);
  const state = url.searchParams.get("state");
  assert.ok(state);
  const manifestText = decodeHtml(manifestRaw);
  const parsedManifest: unknown = JSON.parse(manifestText);
  if (!isParsedManifest(parsedManifest)) throw new Error("manifest tidak valid");
  return {
    action,
    state,
    manifest: parsedManifest,
  };
}

function createFakeGithub(config: SelectedConfig, privateKeyPem: string): FakeGithub {
  const calls: FetchCall[] = [];
  const events: string[] = [];
  const exchangeByCode = new Map<string, { app: ProvisioningApp; appId: number }>();
  const appIds = new Map<string, number>();
  let appCounter = 5000;
  const installations = new Map<number, FakeInstallation>();
  const repositoriesByApp = new Map<number, FakeRepositories>();
  const installationByApp = new Map<number, FakeInstallation>();
  const repositoryIdByApp = new Map<number, number>();
  const environments = new Map<string, FakeEnvironment>();
  let branchPolicyId = 7000;
  for (const app of config.apps) {
    for (const environment of app.environments) {
      branchPolicyId += 1;
      environments.set(`${config.repository.fullName}/${environment}`, {
        name: environment,
        deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
        branch_policies: [{ id: branchPolicyId, name: "main", type: "branch" }],
      });
    }
  }

  function environmentKey(owner: string, repo: string, environment: string): string {
    return `${owner}/${repo}/${environment}`;
  }

  function registerAppForCode(code: string, app: ProvisioningApp): number {
    appCounter += 1;
    const appId = appCounter;
    const repositoryId = appId + 20000;
    appIds.set(app.id, appId);
    repositoryIdByApp.set(appId, repositoryId);
    exchangeByCode.set(code, { app, appId });
    installationByApp.set(appId, {
      id: appCounter + 10000,
      app_id: appId,
      app_slug: app.name,
      app_name: app.name,
      account: { login: config.organization, type: "Organization" },
      repository_selection: "selected",
      target_type: "Organization",
      suspended_at: null,
      permissions: { ...app.permissions },
    });
    repositoriesByApp.set(appId, {
      total_count: 1,
      repository_selection: "selected",
      repositories: [
        {
          id: repositoryId,
          name: app.repository.name,
          full_name: app.repository.fullName,
          private: app.repository.private,
          owner: { login: config.organization },
        },
      ],
    });
    return appId;
  }

  function fetchImpl(url: string, init: FetchInitLike = {}): Promise<HttpResponseLike> {
    const parsed = new URL(url);
    const method = init.method ?? "GET";
    calls.push({ url, method, headers: init.headers ?? {}, body: init.body });
    if (parsed.pathname.startsWith("/app-manifests/")) {
      const code = decodeURIComponent(parsed.pathname.split("/")[2] ?? "");
      events.push("fetch:exchange");
      const entry = exchangeByCode.get(code);
      if (!entry) return Promise.resolve(response(404, { message: "not found" }));
      const { app, appId } = entry;
      return Promise.resolve(
        response(201, {
          id: appId,
          slug: app.name,
          name: app.name,
          owner: { login: config.organization },
          permissions: { ...app.permissions },
          pem: privateKeyPem,
          client_secret: "client-secret-tidak-dipakai",
          webhook_secret: "webhook-secret-tidak-dipakai",
        }),
      );
    }
    if (parsed.pathname === "/app/installations" && method === "GET") {
      events.push("fetch:installations");
      return Promise.resolve(response(200, [...installations.values()]));
    }
    const tokenMatch = parsed.pathname.match(/^\/app\/installations\/(\d+)\/access_tokens$/);
    if (tokenMatch && method === "POST") {
      events.push("fetch:token");
      const installationId = Number(tokenMatch[1] ?? "");
      const installation = installations.get(installationId);
      const appId = [...installationByApp.entries()].find(
        ([, value]) => value.id === installationId,
      )?.[0];
      return Promise.resolve(
        response(201, {
          token: installation && appId ? `ghs_${String(appId)}` : "ghs_invalid",
          expires_at: "2026-12-28T01:00:00Z",
        }),
      );
    }
    if (parsed.pathname === "/installation/repositories" && method === "GET") {
      events.push("fetch:repositories");
      const auth = init.headers?.["Authorization"] ?? "";
      const appId = Number(auth.replace("Bearer ghs_", ""));
      const repositories = repositoriesByApp.get(appId);
      return Promise.resolve(response(200, repositories));
    }
    if (parsed.pathname === "/installation/token" && method === "DELETE") {
      events.push("fetch:revoke");
      return Promise.resolve(response(204));
    }
    const environmentMatch = parsed.pathname.match(
      /^\/repos\/([^/]+)\/([^/]+)\/environments\/([^/]+)$/,
    );
    if (environmentMatch) {
      if (method !== "GET") return Promise.resolve(response(405, { message: "read-only" }));
      const owner = decodeURIComponent(environmentMatch[1] ?? "");
      const repo = decodeURIComponent(environmentMatch[2] ?? "");
      const environment = decodeURIComponent(environmentMatch[3] ?? "");
      events.push(`fetch:environment:${environment}`);
      const entry = environments.get(environmentKey(owner, repo, environment));
      if (!entry) return Promise.resolve(response(404, { message: "not found" }));
      return Promise.resolve(
        response(200, {
          name: entry.name,
          deployment_branch_policy: entry.deployment_branch_policy,
        }),
      );
    }
    const branchPoliciesMatch = parsed.pathname.match(
      /^\/repos\/([^/]+)\/([^/]+)\/environments\/([^/]+)\/deployment-branch-policies$/,
    );
    if (branchPoliciesMatch) {
      if (method !== "GET") return Promise.resolve(response(405, { message: "read-only" }));
      const owner = decodeURIComponent(branchPoliciesMatch[1] ?? "");
      const repo = decodeURIComponent(branchPoliciesMatch[2] ?? "");
      const environment = decodeURIComponent(branchPoliciesMatch[3] ?? "");
      events.push(`fetch:branch-policies:${environment}`);
      const entry = environments.get(environmentKey(owner, repo, environment));
      if (!entry) return Promise.resolve(response(404, { message: "not found" }));
      const branchPolicies = entry.branch_policies ?? [];
      return Promise.resolve(
        response(200, {
          total_count: entry.total_count ?? branchPolicies.length,
          branch_policies: branchPolicies,
        }),
      );
    }
    return Promise.resolve(response(404, { message: "unexpected" }));
  }

  return {
    fetchImpl,
    calls,
    events,
    registerAppForCode,
    appIds,
    installations,
    installationByApp,
    repositoriesByApp,
    repositoryIdByApp,
    environments,
  };
}

function createFakeGh(
  events: string[],
  calls: GhCallRecord[],
  fakeGithub: FakeGithub | undefined,
): RunGh {
  return ({ args, input }: GhCall): Promise<{ stdout: string; stderr: string }> => {
    return Promise.resolve().then(() => {
      calls.push({
        args: [...args],
        input: Buffer.isBuffer(input) ? Buffer.from(input) : input,
      });
      events.push(`gh:${args[0] ?? ""}:${args[1] ?? ""}:${args[2] ?? ""}`);
      if (args[0] !== "api") return { stdout: "", stderr: "" };
      if (args.length !== 4 || args[1] !== "--method" || args[2] !== "GET") {
        throw new Error("Perintah gh api tidak dikenal");
      }
      if (!fakeGithub) throw new Error("Fixture GitHub untuk gh api tidak tersedia");
      const endpoint = args[3];
      if (endpoint === undefined) throw new Error("Perintah gh api tidak dikenal");
      const parsed = new URL(endpoint, "https://api.github.com");
      const environmentMatch = parsed.pathname.match(
        /^\/repos\/([^/]+)\/([^/]+)\/environments\/([^/]+)$/,
      );
      if (environmentMatch) {
        const owner = decodeURIComponent(environmentMatch[1] ?? "");
        const repo = decodeURIComponent(environmentMatch[2] ?? "");
        const environment = decodeURIComponent(environmentMatch[3] ?? "");
        const entry = fakeGithub.environments.get(`${owner}/${repo}/${environment}`);
        if (!entry) throw new Error("Perintah gh gagal dengan kode 1: status HTTP 404");
        return {
          stdout: JSON.stringify({
            name: entry.name,
            deployment_branch_policy: entry.deployment_branch_policy,
          }),
          stderr: "",
        };
      }
      const branchPoliciesMatch = parsed.pathname.match(
        /^\/repos\/([^/]+)\/([^/]+)\/environments\/([^/]+)\/deployment-branch-policies$/,
      );
      if (branchPoliciesMatch) {
        const owner = decodeURIComponent(branchPoliciesMatch[1] ?? "");
        const repo = decodeURIComponent(branchPoliciesMatch[2] ?? "");
        const environment = decodeURIComponent(branchPoliciesMatch[3] ?? "");
        const entry = fakeGithub.environments.get(`${owner}/${repo}/${environment}`);
        if (!entry) throw new Error("Perintah gh gagal dengan kode 1: status HTTP 404");
        const branchPolicies = entry.branch_policies ?? [];
        return {
          stdout: JSON.stringify({
            total_count: entry.total_count ?? branchPolicies.length,
            branch_policies: branchPolicies,
          }),
          stderr: "",
        };
      }
      throw new Error(`Endpoint gh api tidak dikenal: ${parsed.pathname}`);
    });
  };
}

void test("konfigurasi memuat profil single-public acceptance dan release dengan satu target masing-masing", () => {
  const all = loadAllConfig();
  assert.equal(all.organization, "gemastik2026");
  assert.deepEqual(Object.keys(all.profiles).sort(), ["acceptance", "release"]);
  assert.equal(JSON.stringify(RAW_CONFIG).includes("gemastik-ci-acceptance-private"), false);
  assert.equal(JSON.stringify(RAW_CONFIG).includes("public-caller"), false);

  const expectedTargets: Record<ProfileName, string> = {
    acceptance: "gemastik2026/gemastik-ci-acceptance-public",
    release: "gemastik2026/gemastik",
  };
  const profileNames: readonly ProfileName[] = ["acceptance", "release"];
  const seenNames = new Set<string>();
  for (const profileName of profileNames) {
    const config = loadConfig(profileName);
    assert.equal(config.profile, profileName);
    assert.equal(config.organization, "gemastik2026");
    assert.equal(config.repository.fullName, expectedTargets[profileName]);
    assert.equal(config.repository.private, false);
    assert.equal(config.settingsRepository, expectedTargets[profileName]);
    assert.equal(config.repositories.length, 1);
    assert.deepEqual(at(config.repositories, 0), config.repository);
    assert.equal(config.apps.length, 5);
    assert.deepEqual(
      config.apps.map((app) => app.id),
      ["public-verifier", "jit-registrar", "status-publisher", "promotion", "preview"],
    );
    const byId = {
      "public-verifier": requireApp(config, "public-verifier"),
      "jit-registrar": requireApp(config, "jit-registrar"),
      "status-publisher": requireApp(config, "status-publisher"),
      promotion: requireApp(config, "promotion"),
      preview: requireApp(config, "preview"),
    };
    assert.deepEqual(byId["public-verifier"].environments, []);
    assert.equal(byId["public-verifier"].hostOnly, true);
    assert.deepEqual(byId["public-verifier"].permissions, {
      actions: "read",
      contents: "read",
      metadata: "read",
    });
    assert.deepEqual(byId["jit-registrar"].environments, ["staging-supervisor"]);
    assert.equal(byId["jit-registrar"].hostOnly, false);
    assert.deepEqual(byId["jit-registrar"].permissions, {
      administration: "write",
      metadata: "read",
    });
    assert.deepEqual(byId["status-publisher"].environments, ["nightly-status"]);
    assert.deepEqual(byId["status-publisher"].permissions, {
      metadata: "read",
      statuses: "write",
    });
    assert.equal(Object.hasOwn(byId["status-publisher"].permissions, "administration"), false);
    assert.deepEqual(byId["promotion"].environments, ["promotion"]);
    assert.deepEqual(byId["promotion"].permissions, {
      contents: "write",
      metadata: "read",
      workflows: "write",
    });
    assert.equal(Object.hasOwn(byId["promotion"].permissions, "administration"), false);
    assert.deepEqual(byId["preview"].environments, []);
    assert.equal(byId["preview"].hostOnly, true);
    assert.deepEqual(byId["preview"].permissions, {
      actions: "read",
      checks: "read",
      contents: "read",
      deployments: "write",
      issues: "write",
      metadata: "read",
      pull_requests: "read",
      statuses: "read",
    });
    assert.equal(
      byId["preview"].webhookUrl,
      "https://hooks.preview.example.com/webhooks/github/preview",
    );
    assert.ok(byId["public-verifier"].name.endsWith("-v1"));
    assert.ok(byId["status-publisher"].name.endsWith("-s1"));
    assert.ok(byId["promotion"].name.endsWith("-p1"));
    for (const app of config.apps) {
      assert.ok(app.name.length <= 34);
      assert.equal(/-(?:vfy|stat|prom)$/.test(app.name), false);
      assert.equal(app.repository.fullName, expectedTargets[profileName]);
      assert.equal(app.repository.private, false);
      assert.equal(app.profile, profileName);
      assert.equal(seenNames.has(app.name), false);
      seenNames.add(app.name);
      assert.deepEqual(app.variableNames, {
        appId: `${app.variablePrefix}_APP_ID`,
        installationId: `${app.variablePrefix}_INSTALLATION_ID`,
      });
      assert.equal(app.secretName, `${app.variablePrefix}_APP_PRIVATE_KEY`);
    }
  }
});

void test("validasi konfigurasi menolak target privat, target ganda, lintas target, dan environment lama", () => {
  const accept = (): RawConfig => structuredClone(RAW_CONFIG);
  const cases: [RegExp, (raw: RawConfig) => void][] = [
    [
      /target profil acceptance/,
      (raw) => {
        raw.profiles.acceptance.target.private = true;
      },
    ],
    [
      /target profil acceptance/,
      (raw) => {
        raw.profiles.acceptance.target.fullName = "gemastik2026/gemastik-ci-acceptance-private";
        raw.profiles.acceptance.target.name = "gemastik-ci-acceptance-private";
      },
    ],
    [
      /daftar repositories lama|satu target/,
      (raw) => {
        raw.profiles.acceptance.repositories = [
          raw.profiles.acceptance.target,
          { name: "dream", fullName: "gemastik2026/dream", private: true },
        ];
      },
    ],
    [
      /settingsRepository/,
      (raw) => {
        raw.profiles.release.settingsRepository = "gemastik2026/gemastik-ci-acceptance-public";
      },
    ],
    [
      /repo instalasi App/,
      (raw) => {
        raw.profiles.release.apps[1].repository = "gemastik-ci-acceptance-public";
      },
    ],
    [
      /nama app di luar scope/,
      (raw) => {
        raw.profiles.release.apps[0].name = "gemastik-ci-acceptance-public-v1";
      },
    ],
    [
      /suffix lama/,
      (raw) => {
        raw.profiles.acceptance.apps[0].name = "gemastik-ci-acceptance-public-vfy";
      },
    ],
    [
      /nama app duplikat/,
      (raw) => {
        raw.profiles.release.apps[1].name = raw.profiles.release.apps[0].name;
      },
    ],
    [
      /environment public-verifier/,
      (raw) => {
        raw.profiles.acceptance.apps[0].environments = ["public-verifier"];
      },
    ],
    [
      /environment jit-registrar/,
      (raw) => {
        raw.profiles.release.apps[1].environments = ["promotion"];
      },
    ],
    [
      /app public-verifier wajib host-only/,
      (raw) => {
        delete raw.profiles.acceptance.apps[0].hostOnly;
      },
    ],
    [
      /app jit-registrar tidak boleh host-only/,
      (raw) => {
        raw.profiles.acceptance.apps[1].hostOnly = true;
      },
    ],
    [
      /izin status-publisher tidak sesuai kontrak/,
      (raw) => {
        raw.profiles.acceptance.apps[2].permissions["administration"] = "read";
      },
    ],
    [
      /izin promotion tidak sesuai kontrak/,
      (raw) => {
        raw.profiles.release.apps[3].permissions["administration"] = "read";
      },
    ],
  ];
  for (const [pattern, mutate] of cases) {
    const raw = accept();
    mutate(raw);
    assert.throws(() => validateConfig(raw), pattern);
  }
  assert.throws(
    () =>
      validateConfig({
        ...accept(),
        profiles: {
          ...accept().profiles,
          extra: structuredClone(accept().profiles.release),
        },
      }),
    /tepat acceptance dan release/,
  );
  assert.throws(() => loadConfig("production"), /profil tidak dikenal/);
  assert.throws(() => {
    const full = validateConfig(accept());
    selectProfile(full, "production");
  }, /profil tidak dikenal/);
  const acceptance = loadConfig("acceptance");
  assert.equal(requireApp(acceptance, "public-verifier").hostOnly, true);
  assert.throws(() => requireApp(acceptance, "public-caller"), /App tidak dikenal/);
});

void test("manifest resmi memakai POST organisasi, state acak, tanpa webhook, dan izin minimum", () => {
  const acceptance = loadConfig("acceptance");
  const release = loadConfig("release");
  const store = createStateStore();
  const state = store.issue("public-verifier");
  assert.match(state, /^[A-Za-z0-9_-]{43}$/);
  const action = manifestActionUrl({ organization: acceptance.organization, state });
  assert.equal(
    action,
    `https://github.com/organizations/gemastik2026/settings/apps/new?state=${state}`,
  );
  for (const config of [acceptance, release]) {
    const app = at(config.apps, 0);
    const manifest = buildManifest({
      app,
      homepageUrl: config.homepageUrl,
      redirectUrl: "http://127.0.0.1:4321/callback",
    });
    assert.equal(manifest.name, app.name);
    assert.equal(manifest["url"], "https://github.com/gemastik2026");
    assert.equal(manifest["redirect_url"], "http://127.0.0.1:4321/callback");
    assert.equal(manifest["public"], false);
    assert.deepEqual(manifest["default_permissions"], app.permissions);
    assert.deepEqual(manifest["default_events"], []);
    assert.equal(Object.hasOwn(manifest, "hook_attributes"), false);
  }
  const previewManifest = buildManifest({
    app: requireApp(acceptance, "preview"),
    homepageUrl: acceptance.homepageUrl,
    redirectUrl: "http://127.0.0.1:4321/callback",
  });
  assert.match(previewManifest.default_events.join(","), /issue_comment,pull_request,workflow_run/);
  assert.equal(
    previewManifest.hook_attributes?.url,
    "https://hooks.preview.example.com/webhooks/github/preview",
  );
  assert.ok(previewManifest.hook_attributes);
  assert.equal(previewManifest.hook_attributes.active, true);
  assert.throws(() => manifestActionUrl({ organization: "gemastik", state }), /Organisasi/);
  assert.throws(
    () =>
      buildManifest({
        app: { ...at(acceptance.apps, 0), name: "aplikasi-luar" },
        homepageUrl: acceptance.homepageUrl,
        redirectUrl: "http://127.0.0.1:4321/callback",
      }),
    /scope/,
  );
  assert.throws(
    () =>
      buildManifest({
        app: { ...at(acceptance.apps, 0), name: at(release.apps, 0).name },
        homepageUrl: acceptance.homepageUrl,
        redirectUrl: "http://127.0.0.1:4321/callback",
      }),
    /scope/,
  );
  assert.throws(
    () =>
      buildManifest({
        app: { ...at(acceptance.apps, 0), name: "gemastik-ci-acceptance-public-vfy" },
        homepageUrl: acceptance.homepageUrl,
        redirectUrl: "http://127.0.0.1:4321/callback",
      }),
    /scope/,
  );
});

void test("state CSRF hanya berlaku sekali, acak, kedaluwarsa, dan state lama dibatalkan", () => {
  let time = 1000;
  let counter = 0;
  const store = createStateStore({
    now: () => time,
    ttlMs: 5000,
    randomBytesImpl: (length) => {
      counter += 1;
      return Buffer.alloc(length, counter);
    },
  });
  const first = store.issue("public-verifier");
  const second = store.issue("public-verifier");
  assert.notEqual(first, second);
  assert.throws(() => store.consume(first), /tidak dikenal|sudah dipakai/);
  assert.equal(store.consume(second), "public-verifier");
  assert.throws(() => store.consume(second), /tidak dikenal|sudah dipakai/);

  const expiring = store.issue("promotion");
  time += 5001;
  assert.throws(() => store.consume(expiring), /kedaluwarsa/);
  assert.throws(() => store.consume("x".repeat(43)), /tidak dikenal/);
  assert.throws(() => store.consume("pendek"), /tidak valid/);
});

void test("verifikasi instalasi mencocokkan repo ID, nama, App, dan ID instalasi lalu mencabut token", async () => {
  const config = loadConfig("acceptance");
  const app = requireApp(config, "public-verifier");
  const privateKey = Buffer.from(testPrivateKey(), "utf8");
  const fake = createFakeGithub(config, privateKey.toString("utf8"));
  const appId = fake.registerAppForCode("code", app);
  const installation = required(fake.installationByApp.get(appId), "instalasi fixture");
  const verify = (
    overrides: { readonly expectedInstallationId?: unknown; readonly repository?: unknown } = {},
  ): ReturnType<typeof verifyInstallation> =>
    verifyInstallation({
      fetchImpl: fake.fetchImpl,
      appId,
      privateKey,
      organization: config.organization,
      repository: app.repository,
      expectedPermissions: app.permissions,
      expectedName: app.name,
      expectedSlug: app.name,
      ...overrides,
    });

  await assert.rejects(() => verify(), /belum terpasang/);

  fake.installations.set(installation.id, { ...installation, repository_selection: "all" });
  await assert.rejects(() => verify(), /selected repositories/);
  assert.equal(fake.events.includes("fetch:revoke"), false);

  fake.installations.set(installation.id, { ...installation, app_slug: "app-lain" });
  await assert.rejects(() => verify(), /Slug App/);
  fake.installations.set(installation.id, { ...installation, app_id: appId + 1 });
  await assert.rejects(() => verify(), /belum terpasang/);
  fake.installations.set(installation.id, installation);
  await assert.rejects(
    () => verify({ expectedInstallationId: installation.id + 1 }),
    /ID instalasi/,
  );

  fake.installations.set(installation.id, installation);
  const repositories = required(fake.repositoriesByApp.get(appId), "repo fixture");
  const firstRepository = at(repositories.repositories, 0);
  fake.repositoriesByApp.set(appId, {
    ...repositories,
    total_count: 2,
    repositories: [
      ...repositories.repositories,
      {
        ...firstRepository,
        id: 999,
        name: "repo-lain",
        full_name: "gemastik2026/repo-lain",
      },
    ],
  });
  await assert.rejects(() => verify(), /satu repo uji/);
  assert.equal(fake.events.includes("fetch:revoke"), true);

  const repoId = required(fake.repositoryIdByApp.get(appId), "id repo fixture");
  fake.repositoriesByApp.set(appId, {
    ...repositories,
    repositories: [{ ...firstRepository, id: repoId + 1 }],
  });
  await assert.rejects(() => verify({ repository: { ...app.repository, id: repoId } }), /ID repo/);

  fake.repositoriesByApp.set(appId, {
    ...repositories,
    repositories: [{ ...firstRepository, private: true }],
  });
  await assert.rejects(() => verify(), /Visibilitas/);

  fake.repositoriesByApp.set(appId, repositories);
  const verified = await verify({ repository: { ...app.repository, id: repoId } });
  assert.deepEqual(verified, {
    appId,
    appName: app.name,
    slug: app.name,
    installationId: installation.id,
    repositoryId: repoId,
    repository: app.repository.fullName,
    visibility: "public",
  });
});

void test("penukaran manifest menolak identitas atau izin di luar kontrak", async () => {
  const config = loadConfig("release");
  const app = requireApp(config, "jit-registrar");
  const pem = testPrivateKey("pkcs1");
  const fake = createFakeGithub(config, pem);
  const appId = fake.registerAppForCode("kode-sah", app);
  await assert.rejects(
    () =>
      exchangeManifestCode({
        fetchImpl: fake.fetchImpl,
        code: "kode-sah",
        expectedName: "nama-lain",
        expectedOrganization: config.organization,
        expectedPermissions: app.permissions,
      }),
    /Nama App/,
  );
  await assert.rejects(
    () =>
      exchangeManifestCode({
        fetchImpl: fake.fetchImpl,
        code: "kode-sah",
        expectedName: app.name,
        expectedOrganization: "org-lain",
        expectedPermissions: app.permissions,
      }),
    /Pemilik App/,
  );
  await assert.rejects(
    () =>
      exchangeManifestCode({
        fetchImpl: fake.fetchImpl,
        code: "kode-sah",
        expectedName: app.name,
        expectedOrganization: config.organization,
        expectedPermissions: { ...app.permissions, issues: "read" },
      }),
    /izin App/,
  );
  const exchanged = await exchangeManifestCode({
    fetchImpl: fake.fetchImpl,
    code: "kode-sah",
    expectedName: app.name,
    expectedOrganization: config.organization,
    expectedPermissions: app.permissions,
  });
  assert.equal(exchanged.appId, appId);
  assert.equal(exchanged.privateKey.toString("utf8"), pem);
  assert.equal(exchanged.privateKey.includes("PRIVATE KEY"), true);
  assert.equal(Object.hasOwn(exchanged, "webhook_secret"), false);
  assert.equal(Object.hasOwn(exchanged, "client_secret"), false);
});

void test("penyimpanan gh memakai stdin, target profil yang sama, dan menolak App verifier host-only", async () => {
  const acceptance = loadConfig("acceptance");
  const release = loadConfig("release");
  const app = requireApp(acceptance, "jit-registrar");
  const pem = Buffer.from(testPrivateKey(), "utf8");
  const fakeGithub = createFakeGithub(acceptance, "");
  const calls: GhCallRecord[] = [];
  const runGh = createFakeGh([], calls, fakeGithub);
  const verified = {
    appId: 9001,
    installationId: 9002,
    repositoryId: 9100,
    repository: app.repository.fullName,
  };
  const result = await storeAppCredentials({
    app,
    appId: 9001,
    installationId: 9002,
    privateKey: pem,
    settingsRepository: acceptance.settingsRepository,
    verified,
    runGh,
  });
  const gateCalls = calls.filter((call) => call.args[0] === "api");
  assert.deepEqual(
    gateCalls.map((call) => call.args.slice(1)),
    [
      [
        "--method",
        "GET",
        "/repos/gemastik2026/gemastik-ci-acceptance-public/environments/staging-supervisor",
      ],
      [
        "--method",
        "GET",
        "/repos/gemastik2026/gemastik-ci-acceptance-public/environments/staging-supervisor/deployment-branch-policies?per_page=100",
      ],
    ],
  );
  assert.equal(
    gateCalls.every((call) => call.input === undefined),
    true,
  );
  const writeCalls = calls.filter((call) => call.args[0] !== "api");
  assert.equal(writeCalls.length, 3);
  assert.deepEqual(
    writeCalls.map((call) => call.args.slice(0, 3)),
    [
      ["variable", "set", "JIT_REGISTRAR_APP_ID"],
      ["variable", "set", "JIT_REGISTRAR_INSTALLATION_ID"],
      ["secret", "set", "JIT_REGISTRAR_APP_PRIVATE_KEY"],
    ],
  );
  for (const call of writeCalls) {
    assert.deepEqual(call.args.slice(3, 7), [
      "--repo",
      "gemastik2026/gemastik-ci-acceptance-public",
      "--env",
      "staging-supervisor",
    ]);
    assert.equal(call.args.includes("--body"), false);
  }
  assert.equal(
    calls.some((call) => call.args.some((arg) => arg.includes("PRIVATE KEY"))),
    false,
  );
  assert.deepEqual(at(writeCalls, 2).input, Buffer.from(pem));
  assert.deepEqual(
    result.written.map((entry) => [entry.kind, entry.name, entry.environment]),
    [
      ["variable", "JIT_REGISTRAR_APP_ID", "staging-supervisor"],
      ["variable", "JIT_REGISTRAR_INSTALLATION_ID", "staging-supervisor"],
      ["secret", "JIT_REGISTRAR_APP_PRIVATE_KEY", "staging-supervisor"],
    ],
  );

  const rejectedWrites: (readonly string[])[] = [];
  await assert.rejects(
    () =>
      storeAppCredentials({
        app,
        appId: 9001,
        installationId: 9002,
        privateKey: pem,
        settingsRepository: acceptance.settingsRepository,
        verified,
        runGh: ({ args }) => {
          if (args[0] === "api") {
            return Promise.resolve({
              stdout: JSON.stringify({
                name: "staging-supervisor",
                deployment_branch_policy: {
                  protected_branches: false,
                  custom_branch_policies: true,
                },
              }),
              stderr: "",
            });
          }
          rejectedWrites.push(args);
          return Promise.resolve({ stdout: "", stderr: "" });
        },
      }),
    /tepat satu kebijakan branch/,
  );
  assert.equal(rejectedWrites.length, 0);

  const verifier = requireApp(acceptance, "public-verifier");
  await assert.rejects(
    () =>
      storeAppCredentials({
        app: verifier,
        appId: 9001,
        installationId: 9002,
        privateKey: pem,
        settingsRepository: acceptance.settingsRepository,
        verified: {
          ...verified,
          repository: verifier.repository.fullName,
        },
        runGh: () => {
          throw new Error("tidak boleh dipanggil");
        },
      }),
    /host-only/,
  );
  await assert.rejects(
    () =>
      storeAppCredentials({
        app,
        appId: 9001,
        installationId: 9002,
        privateKey: pem,
        settingsRepository: release.settingsRepository,
        verified,
        runGh: () => {
          throw new Error("tidak boleh dipanggil");
        },
      }),
    /target repo/,
  );
  await assert.rejects(
    () =>
      storeAppCredentials({
        app,
        appId: 9001,
        installationId: 9002,
        privateKey: pem,
        settingsRepository: acceptance.settingsRepository,
        verified: { ...verified, installationId: 9999 },
        runGh: () => {
          throw new Error("tidak boleh dipanggil");
        },
      }),
    /Identitas hasil verifikasi/,
  );

  const pemText = pem.toString("utf8");
  await assert.rejects(
    () =>
      runGhCommand({
        args: ["secret", "set", "X", "--body", pemText],
        input: pem,
        secret: pem,
      }),
    /argumen|env-file/,
  );
  await assert.rejects(
    () =>
      runGhCommand({
        args: ["secret", "set", "X", pemText],
        input: pem,
        secret: pem,
      }),
    /rahasia|tidak boleh/,
  );
});

void test("runGhCommand mengirim private key lewat stdin tanpa argumen atau shell", async () => {
  const pem = Buffer.from(testPrivateKey(), "utf8");
  let captured:
    { command: string; args: string[]; options: SpawnOptionsLike; input: Buffer } | undefined;
  const spawnImpl: SpawnImpl = (command, args, options) => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const stdin = new PassThrough();
    const chunks: Buffer[] = [];
    const closeListeners: ((code: number | null) => void)[] = [];
    stdin.on("data", (chunk: unknown) => {
      if (Buffer.isBuffer(chunk)) chunks.push(Buffer.from(chunk));
      else if (typeof chunk === "string") chunks.push(Buffer.from(chunk));
    });
    stdin.on("finish", () => {
      captured = {
        command,
        args: [...args],
        options,
        input: Buffer.concat(chunks),
      };
      process.nextTick(() => {
        for (const listener of closeListeners) listener(0);
      });
    });
    return {
      stdout,
      stderr,
      stdin,
      onError(): unknown {
        return undefined;
      },
      onClose(listener: (code: number | null) => void): unknown {
        closeListeners.push(listener);
        return undefined;
      },
      kill(): unknown {
        return undefined;
      },
    };
  };
  await runGhCommand({
    args: [
      "secret",
      "set",
      "PROMOTION_APP_PRIVATE_KEY",
      "--repo",
      "gemastik2026/gemastik",
      "--env",
      "promotion",
    ],
    input: pem,
    secret: pem,
    spawnImpl,
  });
  if (!captured) throw new Error("spawn tidak menangkap input");
  const recorded = captured;
  assert.equal(recorded.command, "gh");
  assert.equal(recorded.options.shell, false);
  assert.equal(
    recorded.args.some((arg) => arg.includes("PRIVATE KEY")),
    false,
  );
  assert.deepEqual(recorded.input, Buffer.from(pem));
});

void test("CLI provisioning menampilkan bantuan loopback tanpa akses jaringan dan menolak profil palsu", () => {
  const cli = fileURLToPath(new URL("../provisioning/provision-apps.ts", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "--help"], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /127\.0\.0\.1/);
  assert.match(result.stdout, /--port/);
  assert.match(result.stdout, /--profile/);
  assert.match(result.stdout, /host-only/);
  assert.equal(result.stderr, "");

  const invalid = spawnSync(process.execPath, [cli, "--profile", "produksi"], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /--profile/);
});

for (const profileName of ["acceptance"]) {
  void test(`alur loopback lengkap profil ${profileName}: verifikasi identitas, environment benar, verifier host-only tanpa plaintext`, async () => {
    const config = loadConfig(profileName);
    const pem = testPrivateKey();
    const fake = createFakeGithub(config, pem);
    const ghCalls: GhCallRecord[] = [];
    const logs: string[] = [];
    const runGh = createFakeGh(fake.events, ghCalls, fake);
    const server = await startProvisioningServer({
      config,
      fetchImpl: fake.fetchImpl,
      runGh,
      logger: (message) => logs.push(message),
    });
    const base = server.url;
    const seenStates = new Set<string>();
    try {
      const home = await fetch(`${base}/`);
      assert.equal(home.status, 200);
      const homeHtml = await home.text();
      assert.match(homeHtml, /lima GitHub App/i);
      assert.ok(homeHtml.includes(config.repository.fullName));
      assert.match(homeHtml, /host-only/);
      assert.equal(homeHtml.includes("PRIVATE KEY"), false);

      for (const [index, app] of config.apps.entries()) {
        const register = await fetch(`${base}/register/${app.id}`);
        assert.equal(register.status, 200);
        const registerHtml = await register.text();
        assert.equal(registerHtml.includes("PRIVATE KEY"), false);
        const parsed = parseRegistrationPage(registerHtml);
        assert.ok(parsed.state.length >= 43);
        assert.equal(seenStates.has(parsed.state), false);
        seenStates.add(parsed.state);
        assert.equal(
          parsed.action,
          `https://github.com/organizations/gemastik2026/settings/apps/new?state=${parsed.state}`,
        );
        assert.equal(parsed.manifest.name, app.name);
        assert.equal(parsed.manifest["public"], false);
        assert.deepEqual(parsed.manifest["default_permissions"], app.permissions);
        if (app.id === "preview") {
          const hook = parsed.manifest["hook_attributes"];
          assert.ok(isRecord(hook));
          assert.equal(hook["url"], "https://hooks.preview.example.com/webhooks/github/preview");
          assert.equal(hook["active"], true);
        } else {
          assert.equal(Object.hasOwn(parsed.manifest, "hook_attributes"), false);
        }
        assert.equal(parsed.manifest["redirect_url"], `${base}/callback`);

        const code = `kode-${profileName}-${String(index)}`;
        const appId = fake.registerAppForCode(code, app);
        const installation = required(fake.installationByApp.get(appId), "instalasi fixture");
        fake.installations.set(installation.id, installation);

        const callback = await fetch(
          `${base}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(parsed.state)}`,
        );
        assert.equal(callback.status, 200);
        const installHtml = await callback.text();
        assert.equal(installHtml.includes("PRIVATE KEY"), false);
        assert.match(installHtml, new RegExp(`/apps/${app.name}/installations/new`));
        assert.ok(installHtml.includes(app.repository.fullName));
        if (app.hostOnly) {
          assert.match(installHtml, /host-only/i);
        }

        const replay = await fetch(
          `${base}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(parsed.state)}`,
        );
        assert.equal(replay.status, 403);

        const ghBefore = ghCalls.length;
        const verify = await fetch(`${base}/verify/${app.id}`, { method: "POST" });
        assert.equal(verify.status, 200);
        const doneHtml = await verify.text();
        assert.equal(doneHtml.includes("PRIVATE KEY"), false);
        const record = required(
          server.records.find((entry) => entry.app.id === app.id),
          "record fixture",
        );
        assert.equal(record.privateKey, null);
        assert.equal(record.repositoryId, fake.repositoryIdByApp.get(appId));
        assert.equal(record.installationId, installation.id);

        if (app.hostOnly) {
          assert.equal(ghCalls.length, ghBefore);
          assert.deepEqual(record.written, []);
          assert.equal(record.status, "pending-host");
          assert.match(doneHtml, /host-only/i);
          assert.match(doneHtml, /pending pemasangan host/i);
          assert.match(doneHtml, /tidak ada variabel atau secret/i);
        } else {
          assert.equal(record.status, "done");
          for (const environment of app.environments) {
            assert.equal(fake.events.includes(`fetch:environment:${environment}`), false);
            assert.equal(fake.events.includes(`fetch:branch-policies:${environment}`), false);
          }
          const currentGh = ghCalls.slice(ghBefore);
          assert.equal(currentGh.length, app.environments.length * 5);
          const gateCalls = currentGh.filter((call) => call.args[0] === "api");
          assert.equal(gateCalls.length, app.environments.length * 2);
          for (const call of gateCalls) {
            assert.equal(call.args[1], "--method");
            assert.equal(call.args[2], "GET");
            assert.equal(
              (call.args[3] ?? "").startsWith(`/repos/${config.repository.fullName}/environments/`),
              true,
            );
            assert.equal(
              call.args.some((arg) => /authorization|ghs_|token/i.test(arg)),
              false,
            );
            assert.equal(call.input, undefined);
          }
          const firstWriteIndex = currentGh.findIndex((call) => call.args[0] !== "api");
          const lastGateIndex = currentGh.map((call) => call.args[0] === "api").lastIndexOf(true);
          assert.ok(firstWriteIndex > lastGateIndex);
          const writes = currentGh.filter((call) => call.args[0] !== "api");
          assert.equal(writes.length, app.environments.length * 3);
          for (const call of writes) {
            assert.equal(call.args[0] === "secret" || call.args[0] === "variable", true);
            assert.equal(call.args.includes("--body"), false);
            assert.equal(call.args.includes("--env-file"), false);
            assert.deepEqual(call.args.slice(3, 7), [
              "--repo",
              config.settingsRepository,
              "--env",
              at(app.environments, 0),
            ]);
            assert.equal(
              call.args.some((arg) => arg.includes("PRIVATE KEY")),
              false,
            );
          }
          const secrets = writes.filter((call) => call.args[0] === "secret");
          assert.equal(secrets.length, 1);
          const secretCall = at(secrets, 0);
          assert.equal(secretCall.args[2], app.secretName);
          assert.deepEqual(secretCall.input, Buffer.from(pem));
          const variables = writes.filter((call) => call.args[0] === "variable");
          assert.deepEqual(
            variables.map((call) => call.args[2]).sort(),
            [app.variableNames.appId, app.variableNames.installationId].sort(),
          );
          for (const call of variables) {
            const expectedValue =
              call.args[2] === app.variableNames.appId ? appId : installation.id;
            assert.equal(String(call.input).trim(), String(expectedValue));
          }
        }

        const events = fake.events;
        const lastGhIndex = events.map((event) => event.startsWith("gh:")).lastIndexOf(true);
        const revokeIndex = events.map((event) => event === "fetch:revoke").lastIndexOf(true);
        assert.ok(revokeIndex >= 0);
        if (!app.hostOnly) assert.ok(revokeIndex < lastGhIndex);
        assert.equal(fake.events.includes("fetch:repositories"), true);

        const homeAfter = await fetch(`${base}/`);
        assert.equal(homeAfter.status, 200);
      }

      await server.completion;
      const writeCalls = ghCalls.filter(
        (call) => call.args[0] === "secret" || call.args[0] === "variable",
      );
      assert.equal(ghCalls.length, 15);
      assert.equal(writeCalls.length, 9);
      const gateCalls = ghCalls.filter((call) => call.args[0] === "api");
      assert.equal(gateCalls.length, 6);
      assert.equal(
        gateCalls.every(
          (call) =>
            call.args[1] === "--method" &&
            call.args[2] === "GET" &&
            (call.args[3] ?? "").startsWith(`/repos/${config.repository.fullName}/environments/`) &&
            !call.args.some((arg) => /authorization|ghs_|token/i.test(arg)) &&
            call.input === undefined,
        ),
        true,
      );
      const writtenEnvironments = new Set(
        writeCalls.map((call) => call.args[6]).filter((value) => typeof value === "string"),
      );
      assert.deepEqual([...writtenEnvironments].sort(), [
        "nightly-status",
        "promotion",
        "staging-supervisor",
      ]);
      assert.equal(writtenEnvironments.has("nightly-caller"), false);
      assert.equal(writtenEnvironments.has("public-verifier"), false);
      assert.equal(
        ghCalls.some((call) => call.args[2] === "PUBLIC_VERIFIER_APP_PRIVATE_KEY"),
        false,
      );
      assert.equal(
        logs.some((line) => line.includes("PRIVATE KEY")),
        false,
      );
      assert.equal(
        logs.some((line) => line.includes(pem.trim().split("\n")[0] ?? "")),
        false,
      );
      assert.equal(
        fake.calls.some((call) => JSON.stringify(call).includes("PRIVATE KEY")),
        false,
      );
      assert.equal(
        server.records.every((record) => record.privateKey === null),
        true,
      );
      assert.equal(
        server.records.some((record) => record.status === "pending-host"),
        true,
      );
      assert.equal(
        server.records.every(
          (record) => record.status === "done" || record.status === "pending-host",
        ),
        true,
      );
      assert.equal(
        logs.some((line) => /Kelima GitHub App selesai/i.test(line)),
        false,
      );
      const environmentCalls = fake.calls.filter((call) =>
        /\/environments\//.test(new URL(call.url).pathname),
      );
      assert.deepEqual(environmentCalls, []);
    } finally {
      await server.close();
    }
  });
}

void test("profil release selama uji hanya read-only tanpa panggilan jaringan, gh, atau instalasi kunci", async () => {
  const config = loadConfig("release");
  let fetchCalls = 0;
  let ghCalls = 0;
  const server = await startProvisioningServer({
    config,
    fetchImpl: () => {
      fetchCalls += 1;
      throw new Error("tidak boleh memanggil API selama uji read-only");
    },
    runGh: () => {
      ghCalls += 1;
      throw new Error("tidak boleh memanggil gh selama uji read-only");
    },
    logger: () => {},
  });
  try {
    const home = await fetch(`${server.url}/`);
    assert.equal(home.status, 200);
    const homeHtml = await home.text();
    assert.ok(homeHtml.includes(config.repository.fullName));
    assert.match(homeHtml, /pending pemasangan host/i);
    for (const app of config.apps) {
      assert.equal(app.profile, "release");
      assert.equal(/-(?:vfy|stat|prom)$/.test(app.name), false);
      const register = await fetch(`${server.url}/register/${app.id}`);
      assert.equal(register.status, 200);
      const html = await register.text();
      assert.equal(html.includes("PRIVATE KEY"), false);
      const parsed = parseRegistrationPage(html);
      assert.equal(parsed.manifest.name, app.name);
      assert.equal(parsed.manifest["public"], false);
    }
  } finally {
    await server.close();
  }
  assert.equal(fetchCalls, 0);
  assert.equal(ghCalls, 0);
  assert.equal(
    server.records.every((record) => record.status === "pending" && record.privateKey === null),
    true,
  );
});

void test("gate kebijakan Environment lewat gh api operator mewajibkan tepat satu branch main dan gagal tertutup", async () => {
  const config = loadConfig("acceptance");
  const app = requireApp(config, "jit-registrar");
  const environment = at(app.environments, 0);
  const pem = testPrivateKey();
  const key = `${config.repository.fullName}/${environment}`;
  const environmentPath = `/repos/${config.repository.fullName}/environments/${environment}`;
  const setup = () => {
    const fake = createFakeGithub(config, pem);
    const calls: GhCallRecord[] = [];
    const runGh = createFakeGh([], calls, fake);
    return { fake, calls, runGh };
  };
  const assertReadOnlyApi = (calls: readonly GhCallRecord[]): void => {
    assert.ok(calls.length > 0);
    assert.equal(
      calls.every(
        (call) =>
          call.args.length === 4 &&
          call.args[0] === "api" &&
          call.args[1] === "--method" &&
          call.args[2] === "GET" &&
          (call.args[3] ?? "").startsWith(environmentPath) &&
          call.input === undefined &&
          !call.args.some((arg) => /authorization|ghs_|bearer|token/i.test(arg)),
      ),
      true,
      "gate hanya boleh memakai gh api GET identitas operator tanpa token App",
    );
  };

  const valid = setup();
  assert.deepEqual(
    await verifyEnvironmentBranchPolicies({
      repository: config.repository.fullName,
      environments: app.environments,
      runGh: valid.runGh,
    }),
    [environment],
  );
  assertReadOnlyApi(valid.calls);
  assert.deepEqual(
    valid.calls.map((call) => call.args[3]),
    [environmentPath, `${environmentPath}/deployment-branch-policies?per_page=100`],
  );

  const installationFake = createFakeGithub(config, pem);
  const installedAppId = installationFake.registerAppForCode("tanpa-gate-app", app);
  const installed = required(
    installationFake.installationByApp.get(installedAppId),
    "instalasi fixture",
  );
  installationFake.installations.set(installed.id, installed);
  await verifyInstallation({
    fetchImpl: installationFake.fetchImpl,
    appId: installedAppId,
    privateKey: Buffer.from(pem, "utf8"),
    organization: config.organization,
    repository: app.repository,
    expectedPermissions: app.permissions,
    expectedName: app.name,
    expectedSlug: app.name,
  });
  assert.equal(
    installationFake.calls.some((call) => /\/environments\//.test(new URL(call.url).pathname)),
    false,
    "verifikasi instalasi App tidak boleh membaca kebijakan Environment dengan token App",
  );

  const cases: [RegExp, (entry: FakeEnvironment) => void][] = [
    [
      /all atau protected/,
      (entry) => {
        entry.deployment_branch_policy = {
          protected_branches: true,
          custom_branch_policies: false,
        };
      },
    ],
    [
      /all atau protected/,
      (entry) => {
        entry.deployment_branch_policy = {
          protected_branches: false,
          custom_branch_policies: false,
        };
      },
    ],
    [
      /all atau protected/,
      (entry) => {
        delete entry.deployment_branch_policy;
      },
    ],
    [
      /tepat satu kebijakan branch/,
      (entry) => {
        entry.branch_policies = [];
      },
    ],
    [
      /tepat satu kebijakan branch/,
      (entry) => {
        entry.branch_policies = [
          { id: 1, name: "main", type: "branch" },
          { id: 2, name: "main", type: "branch" },
        ];
      },
    ],
    [
      /tepat satu kebijakan branch/,
      (entry) => {
        entry.total_count = 2;
      },
    ],
    [
      /kebijakan branch main saja/,
      (entry) => {
        entry.branch_policies = [{ id: 1, name: "main", type: "tag" }];
      },
    ],
    [
      /kebijakan branch main saja/,
      (entry) => {
        entry.branch_policies = [{ id: 1, name: "release", type: "branch" }];
      },
    ],
  ];
  for (const [pattern, mutate] of cases) {
    const { fake, calls, runGh } = setup();
    mutate(required(fake.environments.get(key), "environment fixture"));
    await assert.rejects(
      () =>
        verifyEnvironmentBranchPolicies({
          repository: config.repository.fullName,
          environments: app.environments,
          runGh,
        }),
      pattern,
    );
    assertReadOnlyApi(calls);
  }

  const missing = setup();
  missing.fake.environments.delete(key);
  await assert.rejects(
    () =>
      verifyEnvironmentBranchPolicies({
        repository: config.repository.fullName,
        environments: app.environments,
        runGh: missing.runGh,
      }),
    /HTTP 404/,
  );
  assertReadOnlyApi(missing.calls);

  await assert.rejects(
    () =>
      verifyEnvironmentBranchPolicies({
        repository: config.repository.fullName,
        environments: app.environments,
        runGh: () => Promise.resolve({ stdout: "bukan-json", stderr: "" }),
      }),
    /Respons environment .* tidak valid/,
  );
});

void test("gate environment gagal menolak penyimpanan key sebelum operasi tulis gh", async () => {
  const config = loadConfig("acceptance");
  const app = requireApp(config, "promotion");
  const pem = testPrivateKey();
  const fake = createFakeGithub(config, pem);
  required(
    fake.environments.get(`${config.repository.fullName}/${at(app.environments, 0)}`),
    "environment fixture",
  ).branch_policies = [{ id: 9, name: "main", type: "tag" }];
  const ghCalls: GhCallRecord[] = [];
  const runGh = createFakeGh(fake.events, ghCalls, fake);
  const server = await startProvisioningServer({
    config,
    fetchImpl: fake.fetchImpl,
    runGh,
    logger: () => {},
  });
  const base = server.url;
  try {
    const register = await fetch(`${base}/register/${app.id}`);
    const parsed = parseRegistrationPage(await register.text());
    const code = "kode-gate-gagal";
    const appId = fake.registerAppForCode(code, app);
    const installation = required(fake.installationByApp.get(appId), "instalasi fixture");
    fake.installations.set(installation.id, installation);
    const callback = await fetch(
      `${base}/callback?code=${code}&state=${encodeURIComponent(parsed.state)}`,
    );
    assert.equal(callback.status, 200);
    const verify = await fetch(`${base}/verify/${app.id}`, { method: "POST" });
    assert.equal(verify.status, 422);
    const body = await verify.text();
    assert.match(body, /kebijakan branch main saja/);
    assert.match(body, /Tidak ada variabel atau secret yang ditulis/);
    assert.equal(body.includes("PRIVATE KEY"), false);
    assert.equal(ghCalls.length, 2);
    assert.equal(
      ghCalls.every(
        (call) =>
          call.args[0] === "api" &&
          call.args[1] === "--method" &&
          call.args[2] === "GET" &&
          call.input === undefined &&
          !call.args.some((arg) => /authorization|ghs_|bearer|token/i.test(arg)),
      ),
      true,
    );
    assert.equal(
      ghCalls.some((call) => call.args[0] === "secret" || call.args[0] === "variable"),
      false,
    );
    const record = required(
      server.records.find((entry) => entry.app.id === app.id),
      "record fixture",
    );
    assert.equal(record.status, "registered");
    assert.equal(record.privateKey !== null, true);
    assert.deepEqual(
      fake.calls.filter((call) => /\/environments\//.test(new URL(call.url).pathname)),
      [],
    );
  } finally {
    await server.close();
  }
});

void test("verifikasi gagal tidak menulis gh variable/secret dan state tidak valid tidak memanggil exchange", async () => {
  const config = loadConfig("acceptance");
  const app = requireApp(config, "jit-registrar");
  const pem = testPrivateKey();
  const fake = createFakeGithub(config, pem);
  const ghCalls: GhCallRecord[] = [];
  const logs: string[] = [];
  const runGh = createFakeGh(fake.events, ghCalls, fake);
  const server = await startProvisioningServer({
    config,
    fetchImpl: fake.fetchImpl,
    runGh,
    logger: (message) => logs.push(message),
  });
  const base = server.url;
  try {
    const register = await fetch(`${base}/register/${app.id}`);
    const parsed = parseRegistrationPage(await register.text());
    const invalid = await fetch(`${base}/callback?code=kode-invalid&state=${"a".repeat(43)}`);
    assert.equal(invalid.status, 403);
    assert.equal(fake.events.includes("fetch:exchange"), false);

    const code = "kode-gagal-verifikasi";
    const appId = fake.registerAppForCode(code, app);
    const installation = required(fake.installationByApp.get(appId), "instalasi fixture");
    fake.installations.set(installation.id, { ...installation, repository_selection: "all" });
    const callback = await fetch(
      `${base}/callback?code=${code}&state=${encodeURIComponent(parsed.state)}`,
    );
    assert.equal(callback.status, 200);
    assert.equal((await callback.text()).includes("PRIVATE KEY"), false);

    const verify = await fetch(`${base}/verify/${app.id}`, { method: "POST" });
    assert.equal(verify.status, 422);
    const body = await verify.text();
    assert.match(body, /selected repositories/);
    assert.equal(body.includes("PRIVATE KEY"), false);
    assert.equal(ghCalls.length, 0);

    fake.installations.set(installation.id, installation);
    const retry = await fetch(`${base}/verify/${app.id}`, { method: "POST" });
    assert.equal(retry.status, 200);
    assert.deepEqual(
      ghCalls.map((call) => call.args[0]),
      ["api", "api", "variable", "variable", "secret"],
    );
    assert.equal(
      ghCalls
        .slice(0, 2)
        .every(
          (call) =>
            call.args[1] === "--method" && call.args[2] === "GET" && call.input === undefined,
        ),
      true,
    );
    assert.equal(
      logs.some((line) => line.includes("PRIVATE KEY")),
      false,
    );
  } finally {
    await server.close();
  }
});

void test("verifier host-only tidak menulis kredensial ke GitHub Actions saat verifikasi gagal maupun berhasil", async () => {
  const config = loadConfig("acceptance");
  const app = requireApp(config, "public-verifier");
  const pem = testPrivateKey();
  const fake = createFakeGithub(config, pem);
  const ghCalls: GhCallRecord[] = [];
  const logs: string[] = [];
  const runGh = createFakeGh(fake.events, ghCalls, fake);
  const server = await startProvisioningServer({
    config,
    fetchImpl: fake.fetchImpl,
    runGh,
    logger: (message) => logs.push(message),
  });
  const base = server.url;
  try {
    const register = await fetch(`${base}/register/${app.id}`);
    const parsed = parseRegistrationPage(await register.text());
    const code = "kode-host-only";
    const appId = fake.registerAppForCode(code, app);
    const installation = required(fake.installationByApp.get(appId), "instalasi fixture");
    fake.installations.set(installation.id, { ...installation, repository_selection: "all" });
    await fetch(`${base}/callback?code=${code}&state=${encodeURIComponent(parsed.state)}`);
    const failed = await fetch(`${base}/verify/${app.id}`, { method: "POST" });
    assert.equal(failed.status, 422);
    assert.equal((await failed.text()).includes("PRIVATE KEY"), false);
    assert.equal(ghCalls.length, 0);
    const record = required(
      server.records.find((entry) => entry.app.id === app.id),
      "record fixture",
    );
    assert.equal(record.privateKey !== null, true);
    assert.equal(record.status, "registered");

    fake.installations.set(installation.id, installation);
    const ok = await fetch(`${base}/verify/${app.id}`, { method: "POST" });
    assert.equal(ok.status, 200);
    assert.equal(ghCalls.length, 0);
    assert.equal(record.privateKey, null);
    assert.equal(record.status, "pending-host");
    const body = await ok.text();
    assert.equal(body.includes("PRIVATE KEY"), false);
    assert.match(body, /host-only/i);
    assert.match(body, /pending pemasangan host/i);
    assert.doesNotMatch(body, /Kelima GitHub App selesai/i);
    assert.equal(
      logs.some((line) => line.includes("PRIVATE KEY")),
      false,
    );
    assert.equal(
      logs.some((line) => /pending pemasangan host/i.test(line)),
      true,
    );
  } finally {
    await server.close();
  }
});

void test("verifier host-only disimpan aman ke host tanpa menulis ke GitHub Actions", async () => {
  const config = loadConfig("acceptance");
  const app = requireApp(config, "public-verifier");
  const pem = testPrivateKey();
  const fake = createFakeGithub(config, pem);
  const ghCalls: GhCallRecord[] = [];
  const logs: string[] = [];
  const runGh = createFakeGh(fake.events, ghCalls, fake);
  let capturedInput:
    | {
        appId: number;
        installationId: number;
        repositoryId: number;
        repository: string;
        privateKey: Buffer;
      }
    | undefined;
  let capturedText = "";
  const server = await startProvisioningServer({
    config,
    fetchImpl: fake.fetchImpl,
    runGh,
    logger: (message) => logs.push(message),
    storeHostVerifier: (input) => {
      capturedInput = input;
      capturedText = input.privateKey.toString("utf8");
      return Promise.resolve({
        keyPath: "/etc/gemastik-ephemeral/verifier-app.pem",
        metadataPath: "/etc/gemastik-ephemeral/verifier-app.json",
      });
    },
  });
  const base = server.url;
  try {
    const register = await fetch(`${base}/register/${app.id}`);
    const parsed = parseRegistrationPage(await register.text());
    const code = "kode-host-store";
    const appId = fake.registerAppForCode(code, app);
    const installation = required(fake.installationByApp.get(appId), "instalasi fixture");
    fake.installations.set(installation.id, installation);
    await fetch(`${base}/callback?code=${code}&state=${encodeURIComponent(parsed.state)}`);
    const verify = await fetch(`${base}/verify/${app.id}`, { method: "POST" });
    assert.equal(verify.status, 200);
    const body = await verify.text();
    assert.equal(body.includes("PRIVATE KEY"), false);
    assert.match(body, /host-only/i);
    assert.match(body, /Kredensial disimpan aman di host supervisor/i);
    assert.doesNotMatch(body, /pending pemasangan host/i);
    assert.equal(ghCalls.length, 0);
    const record = required(
      server.records.find((entry) => entry.app.id === app.id),
      "record fixture",
    );
    assert.equal(record.status, "done");
    assert.equal(record.privateKey, null);
    assert.deepEqual(record.hostInstall, {
      keyPath: "/etc/gemastik-ephemeral/verifier-app.pem",
      metadataPath: "/etc/gemastik-ephemeral/verifier-app.json",
    });
    assert.ok(capturedInput);
    assert.equal(capturedInput.appId, appId);
    assert.equal(capturedInput.installationId, installation.id);
    assert.equal(capturedInput.repositoryId, fake.repositoryIdByApp.get(appId));
    assert.equal(capturedInput.repository, app.repository.fullName);
    assert.equal(capturedText.includes("BEGIN"), true);
    assert.equal(
      capturedInput.privateKey.every((byte) => byte === 0),
      true,
    );
    assert.equal(
      logs.some((line) => line.includes("PRIVATE KEY")),
      false,
    );
  } finally {
    await server.close();
  }
});
