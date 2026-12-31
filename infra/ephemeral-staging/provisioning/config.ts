import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isRecord } from "../scripts/lib/contracts.ts";

const CONFIG_FILE = fileURLToPath(new URL("./config/apps.json", import.meta.url));
const ORGANIZATION = "gemastik2026";

export type ProfileName = "acceptance" | "release";
export type PermissionMap = Readonly<Record<string, string>>;

export interface RepositoryTarget {
  readonly name: string;
  readonly fullName: string;
  readonly private: false;
  readonly id?: number;
}

export interface ProvisioningApp {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly profile: ProfileName;
  readonly repository: RepositoryTarget;
  readonly permissions: PermissionMap;
  readonly variablePrefix: string;
  readonly variableNames: {
    readonly appId: string;
    readonly installationId: string;
  };
  readonly secretName: string;
  readonly environments: readonly string[];
  readonly hostOnly: boolean;
  readonly webhookUrl: string | null;
}

export interface ProfileDefinition {
  readonly name: ProfileName;
  readonly repository: RepositoryTarget;
  readonly target: RepositoryTarget;
  readonly repositories: readonly RepositoryTarget[];
  readonly settingsRepository: string;
  readonly apps: readonly ProvisioningApp[];
}

export interface ProvisioningProfile extends ProfileDefinition {
  readonly organization: string;
  readonly homepageUrl: string;
}

export interface AllConfig {
  readonly organization: string;
  readonly homepageUrl: string;
  readonly profiles: Readonly<Record<ProfileName, ProvisioningProfile>>;
}

export interface SelectedConfig {
  readonly profile: ProfileName;
  readonly name: ProfileName;
  readonly organization: string;
  readonly homepageUrl: string;
  readonly repository: RepositoryTarget;
  readonly target: RepositoryTarget;
  readonly repositories: readonly RepositoryTarget[];
  readonly settingsRepository: string;
  readonly apps: readonly ProvisioningApp[];
}

interface AppContractEntry {
  readonly id: string;
  readonly permissions: PermissionMap;
  readonly variablePrefix: string;
  readonly secretName: string;
  readonly environments: readonly string[];
  readonly hostOnly: boolean;
}

interface ProfileContractEntry {
  readonly repository: {
    readonly name: string;
    readonly fullName: string;
    readonly private: false;
  };
  readonly namePrefix: string;
}

export const PROFILE_NAMES: readonly ProfileName[] = Object.freeze(["acceptance", "release"]);

const PROFILE_CONTRACT: Readonly<Record<ProfileName, ProfileContractEntry>> = Object.freeze({
  acceptance: Object.freeze({
    repository: Object.freeze({
      name: "gemastik-ci-acceptance-public",
      fullName: `${ORGANIZATION}/gemastik-ci-acceptance-public`,
      private: false,
    }),
    namePrefix: "gemastik-ci-acceptance-public-",
  }),
  release: Object.freeze({
    repository: Object.freeze({
      name: "gemastik",
      fullName: `${ORGANIZATION}/gemastik`,
      private: false,
    }),
    namePrefix: "gemastik-release-",
  }),
});

export const APP_CONTRACT: readonly AppContractEntry[] = Object.freeze([
  {
    id: "public-verifier",
    permissions: { actions: "read", contents: "read", metadata: "read" },
    variablePrefix: "PUBLIC_VERIFIER",
    secretName: "PUBLIC_VERIFIER_APP_PRIVATE_KEY",
    environments: [],
    hostOnly: true,
  },
  {
    id: "jit-registrar",
    permissions: { administration: "write", metadata: "read" },
    variablePrefix: "JIT_REGISTRAR",
    secretName: "JIT_REGISTRAR_APP_PRIVATE_KEY",
    environments: ["staging-supervisor"],
    hostOnly: false,
  },
  {
    id: "status-publisher",
    permissions: { metadata: "read", statuses: "write" },
    variablePrefix: "STATUS_PUBLISHER",
    secretName: "STATUS_PUBLISHER_APP_PRIVATE_KEY",
    environments: ["nightly-status"],
    hostOnly: false,
  },
  {
    id: "promotion",
    permissions: {
      contents: "write",
      metadata: "read",
      workflows: "write",
    },
    variablePrefix: "PROMOTION",
    secretName: "PROMOTION_APP_PRIVATE_KEY",
    environments: ["promotion"],
    hostOnly: false,
  },
  {
    id: "preview",
    permissions: {
      actions: "read",
      checks: "read",
      contents: "read",
      deployments: "write",
      issues: "write",
      metadata: "read",
      pull_requests: "read",
      statuses: "read",
    },
    variablePrefix: "PREVIEW",
    secretName: "PREVIEW_APP_PRIVATE_KEY",
    environments: [],
    hostOnly: true,
  },
]);

function isProfileName(value: unknown): value is ProfileName {
  return value === "acceptance" || value === "release";
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return isUnknownArray(value) && value.every((entry) => typeof entry === "string");
}

function isPermissionMap(value: unknown): value is PermissionMap {
  if (!isRecord(value)) return false;
  for (const entry of Object.values(value)) {
    if (typeof entry !== "string") return false;
  }
  return true;
}

function isRepositoryTarget(value: unknown): value is RepositoryTarget {
  if (!isRecord(value)) return false;
  const name = value["name"];
  const fullName = value["fullName"];
  const isPrivate = value["private"];
  const id = value["id"];
  if (typeof name !== "string" || typeof fullName !== "string" || isPrivate !== false) return false;
  if (id !== undefined && (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)) {
    return false;
  }
  return true;
}

function isProvisioningApp(value: unknown): value is ProvisioningApp {
  if (!isRecord(value)) return false;
  const id = value["id"];
  const name = value["name"];
  const description = value["description"];
  const profile = value["profile"];
  const permissions = value["permissions"];
  const variablePrefix = value["variablePrefix"];
  const secretName = value["secretName"];
  const variableNames = value["variableNames"];
  const environments = value["environments"];
  const hostOnly = value["hostOnly"];
  const webhookUrl = value["webhookUrl"];
  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    typeof description !== "string" ||
    !isProfileName(profile) ||
    !isRepositoryTarget(value["repository"]) ||
    !isPermissionMap(permissions) ||
    typeof variablePrefix !== "string" ||
    typeof secretName !== "string" ||
    !isRecord(variableNames) ||
    typeof variableNames["appId"] !== "string" ||
    typeof variableNames["installationId"] !== "string" ||
    !isStringArray(environments) ||
    typeof hostOnly !== "boolean" ||
    (webhookUrl !== null && typeof webhookUrl !== "string")
  ) {
    return false;
  }
  return true;
}

function isSelectableProfile(value: unknown): value is ProfileDefinition {
  if (!isRecord(value)) return false;
  const repositories = value["repositories"];
  const apps = value["apps"];
  if (
    !isRepositoryTarget(value["repository"]) ||
    !isRepositoryTarget(value["target"]) ||
    !isUnknownArray(repositories) ||
    !repositories.every(isRepositoryTarget) ||
    typeof value["settingsRepository"] !== "string" ||
    !isUnknownArray(apps) ||
    !apps.every(isProvisioningApp)
  ) {
    return false;
  }
  return true;
}

function fail(message: string): never {
  throw new Error(`Konfigurasi provisioning tidak valid: ${message}`);
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) fail(`${label} wajib diisi`);
  return value;
}

function samePermissions(left: unknown, right: unknown): boolean {
  if (!isRecord(left) || !isRecord(right)) return false;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  if (leftKeys.some((key, index) => key !== rightKeys[index])) return false;
  return leftKeys.every((key) => left[key] === right[key]);
}

function sameStringArray(left: unknown, right: readonly string[]): boolean {
  if (!isUnknownArray(left) || left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

function validateTarget(profileName: ProfileName, rawTarget: unknown): RepositoryTarget {
  const contract = PROFILE_CONTRACT[profileName].repository;
  if (!isRecord(rawTarget)) fail(`target profil ${profileName} harus berupa objek`);
  const keys = Object.keys(rawTarget).sort();
  const requiredKeys = ["fullName", "name", "private"];
  const allowedKeys = [...requiredKeys, "id"];
  if (
    !requiredKeys.every((key) => keys.includes(key)) ||
    keys.some((key) => !allowedKeys.includes(key))
  ) {
    fail(`target profil ${profileName} hanya boleh memuat name, fullName, private, dan id`);
  }
  const name = requireString(rawTarget["name"], `profiles.${profileName}.target.name`);
  const fullName = requireString(rawTarget["fullName"], `profiles.${profileName}.target.fullName`);
  const isPrivate = rawTarget["private"];
  if (typeof isPrivate !== "boolean") {
    fail(`profiles.${profileName}.target.private wajib boolean`);
  }
  if (name !== contract.name || fullName !== contract.fullName) {
    fail(`target profil ${profileName} harus ${contract.fullName}`);
  }
  if (isPrivate !== contract.private) {
    fail(`target profil ${profileName} wajib repo publik`);
  }
  const target: {
    name: string;
    fullName: string;
    private: false;
    id?: number;
  } = { name, fullName, private: false };
  if (rawTarget["id"] !== undefined) {
    const id = rawTarget["id"];
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) {
      fail(`profiles.${profileName}.target.id harus bilangan bulat positif`);
    }
    target.id = id;
  }
  return Object.freeze(target);
}

function validateAppRepository(
  value: unknown,
  profileName: ProfileName,
  target: RepositoryTarget,
): RepositoryTarget {
  if (typeof value === "string") {
    if (value !== target.name) {
      fail(`repo instalasi App profil ${profileName} harus ${target.name}`);
    }
    return target;
  }
  if (isRecord(value)) {
    const name = requireString(value["name"], `profiles.${profileName}.apps.repository.name`);
    if (name !== target.name) {
      fail(`repo instalasi App profil ${profileName} harus ${target.name}`);
    }
    if (
      value["fullName"] !== undefined &&
      requireString(value["fullName"], `profiles.${profileName}.apps.repository.fullName`) !==
        target.fullName
    ) {
      fail(`repo instalasi App profil ${profileName} harus ${target.fullName}`);
    }
    if (value["private"] !== undefined && value["private"] !== target.private) {
      fail(`visibilitas repo instalasi App profil ${profileName} harus publik`);
    }
    return target;
  }
  fail(`repo instalasi App profil ${profileName} tidak valid`);
}

function validateProfile(
  profileName: ProfileName,
  rawProfile: unknown,
  seenNames: Set<string>,
): ProfileDefinition {
  const contract = PROFILE_CONTRACT[profileName];
  if (!isRecord(rawProfile)) fail(`profil ${profileName} harus berupa objek`);
  if (rawProfile["target"] !== undefined && rawProfile["repository"] !== undefined) {
    fail(`profil ${profileName} tidak boleh memuat target dan repository sekaligus`);
  }
  const target = validateTarget(profileName, rawProfile["target"] ?? rawProfile["repository"]);
  let settingsRepository = target.fullName;
  if (rawProfile["settingsRepository"] !== undefined) {
    settingsRepository = requireString(
      rawProfile["settingsRepository"],
      `profiles.${profileName}.settingsRepository`,
    );
    if (settingsRepository !== target.fullName) {
      fail(`settingsRepository profil ${profileName} harus ${target.fullName}`);
    }
  }
  const rawApps = rawProfile["apps"];
  if (rawProfile["repositories"] !== undefined || rawApps === undefined) {
    fail(`profil ${profileName} wajib memuat satu target dan daftar apps`);
  }
  if (!isUnknownArray(rawApps) || rawApps.length !== APP_CONTRACT.length) {
    fail(`profil ${profileName} wajib berisi tepat ${String(APP_CONTRACT.length)} GitHub App`);
  }
  const apps: ProvisioningApp[] = [];
  const seenIds = new Set<string>();
  for (const value of rawApps) {
    if (!isRecord(value)) fail(`entri apps profil ${profileName} harus berupa objek`);
    const id = requireString(value["id"], "apps.id");
    const appContract = APP_CONTRACT.find((candidate) => candidate.id === id);
    if (!appContract) fail(`app di luar kontrak: ${id}`);
    if (seenIds.has(id)) fail(`app duplikat pada profil ${profileName}: ${id}`);
    seenIds.add(id);

    const name = requireString(value["name"], "apps.name");
    if (name.length > 34) fail(`nama app melebihi 34 karakter: ${name}`);
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(name)) fail(`nama app tidak valid: ${name}`);
    if (!name.startsWith(contract.namePrefix) || name.length <= contract.namePrefix.length) {
      fail(`nama app di luar scope profil ${profileName}: ${name}`);
    }
    if (/-(?:vfy|stat|prom)$/.test(name)) {
      fail(`nama app memakai suffix lama yang bertabrakan: ${name}`);
    }
    if (seenNames.has(name)) fail(`nama app duplikat antar profil: ${name}`);
    seenNames.add(name);

    const description = requireString(value["description"], "apps.description");
    if (description.length > 255) fail(`deskripsi app terlalu panjang: ${name}`);
    const repository = validateAppRepository(value["repository"], profileName, target);

    if (!samePermissions(value["permissions"], appContract.permissions)) {
      fail(`izin ${id} tidak sesuai kontrak`);
    }
    if (value["variablePrefix"] !== appContract.variablePrefix) {
      fail(`variablePrefix ${id} tidak sesuai kontrak`);
    }
    if (value["secretName"] !== appContract.secretName) {
      fail(`secretName ${id} tidak sesuai kontrak`);
    }
    if (!sameStringArray(value["environments"], appContract.environments)) {
      fail(`environment ${id} tidak sesuai kontrak`);
    }
    if (appContract.hostOnly) {
      if (value["hostOnly"] !== true) fail(`app ${id} wajib host-only`);
    } else if (value["hostOnly"] !== undefined && value["hostOnly"] !== false) {
      fail(`app ${id} tidak boleh host-only`);
    }
    let webhookUrl: string | null = null;
    if (appContract.id === "preview") {
      const rawWebhookUrl = requireString(value["webhookUrl"], "apps.webhookUrl");
      let parsedWebhook: URL;
      try {
        parsedWebhook = new URL(rawWebhookUrl);
      } catch {
        fail("apps.webhookUrl tidak valid");
      }
      if (
        parsedWebhook.protocol !== "https:" ||
        parsedWebhook.pathname !== "/webhooks/github/preview" ||
        parsedWebhook.username ||
        parsedWebhook.password
      ) {
        fail("apps.webhookUrl preview tidak valid");
      }
      webhookUrl = parsedWebhook.toString();
    } else if (value["webhookUrl"] !== undefined && value["webhookUrl"] !== null) {
      fail(`app ${id} tidak boleh memakai webhookUrl`);
    }
    for (const environment of appContract.environments) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(environment)) {
        fail(`nama environment tidak valid: ${environment}`);
      }
    }
    if (!/^[A-Z][A-Z0-9_]*$/.test(appContract.variablePrefix)) {
      fail(`prefix variabel tidak valid: ${appContract.variablePrefix}`);
    }
    if (!/^[A-Z][A-Z0-9_]*$/.test(appContract.secretName)) {
      fail(`nama secret tidak valid: ${appContract.secretName}`);
    }
    apps.push(
      Object.freeze({
        id,
        name,
        description,
        profile: profileName,
        repository,
        permissions: Object.freeze({ ...appContract.permissions }),
        variablePrefix: appContract.variablePrefix,
        variableNames: Object.freeze({
          appId: `${appContract.variablePrefix}_APP_ID`,
          installationId: `${appContract.variablePrefix}_INSTALLATION_ID`,
        }),
        secretName: appContract.secretName,
        environments: Object.freeze([...appContract.environments]),
        hostOnly: appContract.hostOnly,
        webhookUrl,
      }),
    );
  }
  if (seenIds.size !== APP_CONTRACT.length) fail(`daftar app profil ${profileName} tidak lengkap`);
  apps.sort(
    (left, right) =>
      APP_CONTRACT.findIndex((entry) => entry.id === left.id) -
      APP_CONTRACT.findIndex((entry) => entry.id === right.id),
  );
  return Object.freeze({
    name: profileName,
    repository: target,
    target,
    repositories: Object.freeze([target]),
    settingsRepository,
    apps: Object.freeze(apps),
  });
}

export function validateConfig(raw: unknown): AllConfig {
  if (!isRecord(raw)) fail("akar harus berupa objek");
  if (raw["organization"] !== ORGANIZATION) {
    fail(`organisasi harus ${ORGANIZATION}`);
  }
  const homepageUrl = requireString(raw["homepageUrl"], "homepageUrl");
  let homepage: URL;
  try {
    homepage = new URL(homepageUrl);
  } catch {
    fail("homepageUrl tidak valid");
  }
  if (homepage.protocol !== "https:" || homepage.origin !== "https://github.com") {
    fail("homepageUrl harus URL HTTPS GitHub");
  }
  if (raw["repositories"] !== undefined) {
    fail("daftar repositories lama tidak diizinkan; gunakan profiles");
  }
  const rawProfiles = raw["profiles"];
  if (!isRecord(rawProfiles)) fail("profiles wajib berupa objek");
  const profileKeys = Object.keys(rawProfiles);
  if (
    profileKeys.length !== PROFILE_NAMES.length ||
    PROFILE_NAMES.some((name) => !profileKeys.includes(name))
  ) {
    fail(`profiles wajib berisi tepat ${PROFILE_NAMES.join(" dan ")}`);
  }
  const seenNames = new Set<string>();
  const profiles: Partial<Record<ProfileName, ProvisioningProfile>> = {};
  for (const profileName of PROFILE_NAMES) {
    const profile = validateProfile(profileName, rawProfiles[profileName], seenNames);
    profiles[profileName] = Object.freeze({
      ...profile,
      organization: ORGANIZATION,
      homepageUrl,
    });
  }
  const acceptance = profiles.acceptance;
  const release = profiles.release;
  if (!acceptance || !release) {
    fail(`profiles wajib berisi tepat ${PROFILE_NAMES.join(" dan ")}`);
  }
  return Object.freeze({
    organization: ORGANIZATION,
    homepageUrl,
    profiles: Object.freeze({ acceptance, release }),
  });
}

export function selectProfile(
  config: unknown,
  profileName: unknown = "acceptance",
): SelectedConfig {
  if (!isRecord(config) || !isRecord(config["profiles"])) {
    fail("konfigurasi lengkap dengan profiles wajib tersedia");
  }
  if (!isProfileName(profileName)) {
    fail(`profil tidak dikenal: ${String(profileName)}`);
  }
  const profile = config["profiles"][profileName];
  if (!isSelectableProfile(profile)) fail(`profil tidak tersedia: ${profileName}`);
  const organization = config["organization"];
  const homepageUrl = config["homepageUrl"];
  if (typeof organization !== "string" || typeof homepageUrl !== "string") {
    fail("konfigurasi lengkap dengan profiles wajib tersedia");
  }
  return Object.freeze({
    profile: profileName,
    name: profileName,
    organization,
    homepageUrl,
    repository: profile.repository,
    target: profile.target,
    repositories: profile.repositories,
    settingsRepository: profile.settingsRepository,
    apps: profile.apps,
  });
}

function validateHomepageUrl(value: unknown): string {
  const homepageUrl = requireString(value, "homepageUrl");
  let homepage: URL;
  try {
    homepage = new URL(homepageUrl);
  } catch {
    fail("homepageUrl tidak valid");
  }
  if (homepage.protocol !== "https:" || homepage.origin !== "https://github.com") {
    fail("homepageUrl harus URL HTTPS GitHub");
  }
  return homepageUrl;
}

export function validateSelectedConfig(raw: unknown): SelectedConfig {
  if (!isRecord(raw)) fail("konfigurasi profil wajib berupa objek");
  if (raw["organization"] !== ORGANIZATION) fail(`organisasi harus ${ORGANIZATION}`);
  const homepageUrl = validateHomepageUrl(raw["homepageUrl"]);
  const profileName = raw["profile"] ?? raw["name"];
  if (!isProfileName(profileName)) {
    fail(`profil tidak dikenal: ${String(profileName)}`);
  }
  const seenNames = new Set<string>();
  const rawApps = raw["apps"];
  const mappedApps: unknown = isUnknownArray(rawApps)
    ? rawApps.map((app) => {
        if (!isRecord(app)) return app;
        const repository = app["repository"];
        let mappedRepository: unknown = repository;
        if (typeof repository === "string") mappedRepository = repository;
        else if (isRecord(repository)) {
          mappedRepository = {
            name: repository["name"],
            fullName: repository["fullName"],
            private: repository["private"],
          };
        }
        return {
          ...app,
          repository: mappedRepository,
          hostOnly: app["hostOnly"],
        };
      })
    : rawApps;
  const rawProfile: Record<string, unknown> = {
    target: raw["target"] ?? raw["repository"],
    settingsRepository: raw["settingsRepository"],
    apps: mappedApps,
  };
  const profile = validateProfile(profileName, rawProfile, seenNames);
  return Object.freeze({
    profile: profileName,
    name: profileName,
    organization: ORGANIZATION,
    homepageUrl,
    repository: profile.repository,
    target: profile.target,
    repositories: profile.repositories,
    settingsRepository: profile.settingsRepository,
    apps: profile.apps,
  });
}

export function loadAllConfig(): AllConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    fail("config/apps.json tidak dapat dibaca atau diurai");
  }
  return validateConfig(parsed);
}

export function loadConfig(profileName: unknown = "acceptance"): SelectedConfig {
  let resolvedProfileName = profileName;
  if (isRecord(resolvedProfileName)) {
    resolvedProfileName = resolvedProfileName["profile"] ?? "acceptance";
  }
  return selectProfile(loadAllConfig(), resolvedProfileName);
}

export function requireApp(
  config: { readonly apps: readonly ProvisioningApp[] },
  appId: unknown,
): ProvisioningApp {
  const app = config.apps.find((candidate) => candidate.id === appId);
  if (!app) throw new Error(`App tidak dikenal: ${String(appId)}`);
  return app;
}
