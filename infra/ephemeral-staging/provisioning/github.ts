import { createPrivateKey, createSign } from "node:crypto";
import { fail, isRecord, requirePositiveInteger, requireString } from "../scripts/lib/contracts.ts";

export const GITHUB_API_VERSION = "2022-11-28";
export const DEFAULT_API_URL = "https://api.github.com";
export const DEFAULT_GITHUB_URL = "https://github.com";

export interface FetchInitLike {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface HttpResponseLike {
  readonly ok?: boolean;
  readonly status?: number;
  text(): Promise<string>;
}

export type FetchImpl = (url: string, init?: FetchInitLike) => Promise<HttpResponseLike>;

export interface ExchangedManifest {
  readonly appId: number;
  readonly slug: string;
  readonly name: string;
  readonly ownerLogin: string;
  readonly permissions: Record<string, unknown>;
  readonly privateKey: Buffer;
}

export interface VerifiedInstallation {
  readonly appId: number;
  readonly appName: string | null;
  readonly slug: string | null;
  readonly installationId: number;
  readonly repositoryId: number;
  readonly repository: string;
  readonly visibility: "private" | "public";
}

interface RepositoryExpectation {
  readonly fullName: string;
  readonly name: string;
  readonly private: boolean;
  readonly id: unknown;
  readonly repositoryId: unknown;
}

interface VerifyInstallationInput {
  readonly fetchImpl?: FetchImpl;
  readonly apiUrl?: unknown;
  readonly appId: unknown;
  readonly privateKey: unknown;
  readonly organization: string;
  readonly repository: unknown;
  readonly expectedPermissions: unknown;
  readonly expectedName?: unknown;
  readonly expectedSlug?: unknown;
  readonly expectedInstallationId?: unknown;
  readonly nowSeconds?: number;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function base64Url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

function normalizePrivateKey(privateKey: unknown): Buffer {
  if (Buffer.isBuffer(privateKey)) {
    if (privateKey.length === 0) fail("Kunci privat App wajib tersedia");
    return privateKey;
  }
  if (typeof privateKey === "string" && privateKey.length > 0) {
    return Buffer.from(privateKey, "utf8");
  }
  fail("Kunci privat App wajib tersedia");
}

function validatePrivateKey(
  privateKey: unknown,
  { zeroOnFailure = false }: { readonly zeroOnFailure?: boolean } = {},
): Buffer {
  const key = normalizePrivateKey(privateKey);
  try {
    const parsed = createPrivateKey({ key, format: "pem" });
    if (parsed.asymmetricKeyType !== "rsa") fail("Kunci privat App wajib RSA");
    return key;
  } catch {
    if (zeroOnFailure && Buffer.isBuffer(privateKey)) privateKey.fill(0);
    fail("Kunci privat App tidak valid");
  }
}

export function createAppJwt({
  appId,
  privateKey,
  nowSeconds = Math.floor(Date.now() / 1000),
}: {
  readonly appId: unknown;
  readonly privateKey: unknown;
  readonly nowSeconds?: number;
}): string {
  const id = requirePositiveInteger(appId, "app_id");
  const key = validatePrivateKey(privateKey, { zeroOnFailure: false });
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64Url(
    JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 540, iss: String(id) }),
  );
  const unsigned = `${header}.${payload}`;
  try {
    const signer = createSign("RSA-SHA256");
    signer.update(unsigned);
    signer.end();
    const signature = signer.sign(key).toString("base64url");
    return `${unsigned}.${signature}`;
  } catch {
    fail("Gagal menandatangani JWT App");
  }
}

export function assertPermissions(actual: unknown, expected: unknown, label = "izin App"): void {
  if (!isRecord(actual) || !isRecord(expected)) fail(`${label} tidak valid`);
  for (const [name, level] of Object.entries(expected)) {
    const value = actual[name];
    if (name === "metadata" && level === "read" && value === undefined) continue;
    if (value !== level) fail(`${label} tidak sesuai kontrak untuk ${name}`);
  }
  for (const [name, level] of Object.entries(actual)) {
    if (name === "metadata" && level === "read" && expected[name] === undefined) continue;
    if (expected[name] !== level) fail(`${label} memiliki izin tambahan: ${name}`);
  }
}

function headers({
  token,
  contentType = false,
}: { readonly token?: unknown; readonly contentType?: boolean } = {}): Record<string, string> {
  const result: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
  };
  if (typeof token === "string") result["Authorization"] = `Bearer ${token}`;
  if (contentType) result["Content-Type"] = "application/json";
  return result;
}

async function readJsonResponse(
  fetchImpl: FetchImpl,
  url: string,
  init: FetchInitLike | undefined,
  label: string,
): Promise<unknown> {
  if (typeof fetchImpl !== "function") fail("fetch tidak tersedia");
  let response: HttpResponseLike;
  try {
    response = await fetchImpl(url, init);
  } catch {
    fail(`${label} gagal: koneksi ke API gagal`);
  }
  const ok =
    typeof response.ok === "boolean"
      ? response.ok
      : typeof response.status === "number" && response.status >= 200 && response.status < 300;
  if (!ok) {
    fail(`${label} gagal dengan status HTTP ${String(response.status ?? "tidak diketahui")}`);
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    fail(`${label} gagal membaca respons`);
  }
  if (text.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    fail(`${label} menghasilkan JSON tidak valid`);
  }
}

function apiBase(apiUrl: unknown): string {
  const value = requireString(apiUrl, "api_url").replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    fail("api_url tidak valid");
  }
  if (
    parsed.protocol !== "https:" &&
    parsed.hostname !== "127.0.0.1" &&
    parsed.hostname !== "localhost"
  ) {
    fail("api_url wajib HTTPS atau loopback lokal");
  }
  return value;
}

function validateAppIdentity({
  id,
  slug,
  name,
  ownerLogin,
  permissions,
  expectedName,
  expectedOrganization,
  expectedPermissions,
}: {
  readonly id: unknown;
  readonly slug: unknown;
  readonly name: unknown;
  readonly ownerLogin: unknown;
  readonly permissions: unknown;
  readonly expectedName: unknown;
  readonly expectedOrganization: unknown;
  readonly expectedPermissions: unknown;
}): {
  readonly appId: number;
  readonly slug: string;
  readonly name: string;
  readonly ownerLogin: string;
  readonly permissions: Record<string, unknown>;
} {
  const appId = requirePositiveInteger(id, "ID App");
  if (typeof slug !== "string" || !/^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/.test(slug)) {
    fail("Slug App tidak valid");
  }
  if (typeof name !== "string" || name !== expectedName) fail("Nama App tidak sesuai manifest");
  if (
    typeof ownerLogin !== "string" ||
    typeof expectedOrganization !== "string" ||
    ownerLogin.toLowerCase() !== expectedOrganization.toLowerCase()
  ) {
    fail("Pemilik App tidak sesuai organisasi");
  }
  assertPermissions(permissions, expectedPermissions);
  if (!isRecord(permissions)) fail("izin App tidak valid");
  return { appId, slug, name, ownerLogin, permissions: { ...permissions } };
}

export async function exchangeManifestCode({
  fetchImpl = globalThis.fetch,
  apiUrl = DEFAULT_API_URL,
  code,
  expectedName,
  expectedOrganization,
  expectedPermissions,
}: {
  readonly fetchImpl?: FetchImpl;
  readonly apiUrl?: unknown;
  readonly code: unknown;
  readonly expectedName: unknown;
  readonly expectedOrganization: unknown;
  readonly expectedPermissions: unknown;
}): Promise<ExchangedManifest> {
  if (typeof code !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(code)) {
    fail("Kode manifest tidak valid");
  }
  const base = apiBase(apiUrl);
  const converted = await readJsonResponse(
    fetchImpl,
    `${base}/app-manifests/${encodeURIComponent(code)}/conversions`,
    {
      method: "POST",
      headers: headers({ contentType: false }),
    },
    "Penukaran kode manifest",
  );
  if (!isRecord(converted)) fail("Respons penukaran manifest tidak valid");
  const pem = converted["pem"];
  if (typeof pem !== "string" || pem.length === 0) {
    fail("Respons penukaran manifest tidak memuat kunci privat");
  }
  let privateKey: Buffer | undefined;
  try {
    privateKey = Buffer.from(pem, "utf8");
    const owner = converted["owner"];
    if (!isRecord(owner)) fail("Pemilik App tidak valid");
    const identity = validateAppIdentity({
      id: converted["id"],
      slug: converted["slug"],
      name: converted["name"],
      ownerLogin: owner["login"],
      permissions: converted["permissions"],
      expectedName,
      expectedOrganization,
      expectedPermissions,
    });
    validatePrivateKey(privateKey, { zeroOnFailure: true });
    return { ...identity, privateKey };
  } catch (error) {
    if (privateKey) privateKey.fill(0);
    throw error;
  }
}

function installationMatchesOrg(
  installation: unknown,
  organization: string,
  appId: unknown,
): boolean {
  if (!isRecord(installation)) return false;
  if (installation["app_id"] !== appId) return false;
  const account = installation["account"];
  if (!isRecord(account) || typeof account["login"] !== "string") return false;
  return account["login"].toLowerCase() === organization.toLowerCase();
}

async function findInstallation({
  fetchImpl,
  base,
  jwt,
  organization,
  appId,
  expectedPermissions,
  expectedName,
  expectedSlug,
  expectedInstallationId,
}: {
  readonly fetchImpl: FetchImpl;
  readonly base: string;
  readonly jwt: string;
  readonly organization: string;
  readonly appId: unknown;
  readonly expectedPermissions: unknown;
  readonly expectedName: unknown;
  readonly expectedSlug: unknown;
  readonly expectedInstallationId: unknown;
}): Promise<{ readonly installationId: number; readonly slug: string | null }> {
  const matches: Record<string, unknown>[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const list = await readJsonResponse(
      fetchImpl,
      `${base}/app/installations?per_page=100&page=${String(page)}`,
      { method: "GET", headers: headers({ token: jwt }) },
      "Daftar instalasi App",
    );
    if (!isUnknownArray(list)) fail("Respons daftar instalasi tidak valid");
    for (const candidate of list) {
      if (isRecord(candidate) && installationMatchesOrg(candidate, organization, appId)) {
        matches.push(candidate);
      }
    }
    if (list.length < 100) break;
  }
  if (matches.length === 0) {
    fail("Aplikasi belum terpasang di organisasi target");
  }
  if (matches.length > 1) {
    fail("Terdapat lebih dari satu instalasi App di organisasi target");
  }
  const installation = matches[0];
  if (!installation) fail("Aplikasi belum terpasang di organisasi target");
  if (installation["suspended_at"]) fail("Instalasi App sedang ditangguhkan");
  if (installation["repository_selection"] !== "selected") {
    fail("Instalasi App wajib memakai selected repositories");
  }
  if (installation["target_type"] !== undefined && installation["target_type"] !== "Organization") {
    fail("Instalasi App bukan pada organisasi");
  }
  const installationSlug = installation["app_slug"];
  if (installationSlug !== undefined) {
    if (typeof installationSlug !== "string" || installationSlug.length === 0) {
      fail("Slug App pada instalasi tidak valid");
    }
    const expected = expectedSlug ?? expectedName;
    if (typeof expected === "string" && expected.length > 0 && installationSlug !== expected) {
      fail("Slug App pada instalasi tidak sesuai");
    }
  }
  if (installation["app_name"] !== undefined) {
    if (typeof expectedName === "string" && installation["app_name"] !== expectedName) {
      fail("Nama App pada instalasi tidak sesuai");
    }
  }
  if (installation["permissions"] !== undefined) {
    assertPermissions(installation["permissions"], expectedPermissions, "izin instalasi App");
  }
  const installationId = requirePositiveInteger(installation["id"], "ID instalasi App");
  if (
    expectedInstallationId !== undefined &&
    requirePositiveInteger(expectedInstallationId, "ID instalasi App yang diharapkan") !==
      installationId
  ) {
    fail("ID instalasi App tidak sesuai target");
  }
  return { installationId, slug: typeof installationSlug === "string" ? installationSlug : null };
}

async function verifyAccessibleRepositories({
  fetchImpl,
  base,
  token,
  repository,
  organization,
}: {
  readonly fetchImpl: FetchImpl;
  readonly base: string;
  readonly token: string;
  readonly repository: RepositoryExpectation;
  readonly organization: string;
}): Promise<number> {
  const response = await readJsonResponse(
    fetchImpl,
    `${base}/installation/repositories?per_page=100`,
    { method: "GET", headers: headers({ token }) },
    "Daftar repositori instalasi App",
  );
  if (!isRecord(response)) fail("Respons repositori instalasi tidak valid");
  if (
    response["repository_selection"] !== undefined &&
    response["repository_selection"] !== "selected"
  ) {
    fail("Instalasi App tidak memakai selected repositories");
  }
  if (response["total_count"] !== 1) {
    fail("Instalasi App wajib hanya memiliki akses ke satu repo uji");
  }
  const repositories = response["repositories"];
  if (!isUnknownArray(repositories) || repositories.length !== 1) {
    fail("Daftar repositori instalasi App tidak lengkap");
  }
  const actual = repositories[0];
  if (!isRecord(actual)) fail("Data repositori instalasi tidak valid");
  const repositoryId = requirePositiveInteger(actual["id"], "ID repo instalasi App");
  const expectedRepositoryId = repository.id ?? repository.repositoryId;
  if (
    expectedRepositoryId !== undefined &&
    requirePositiveInteger(expectedRepositoryId, "ID repo yang diharapkan") !== repositoryId
  ) {
    fail("ID repo instalasi App tidak sesuai target");
  }
  const actualFullName = actual["full_name"];
  if (
    typeof actualFullName !== "string" ||
    actualFullName.toLowerCase() !== repository.fullName.toLowerCase()
  ) {
    fail(`Repo instalasi App harus ${repository.fullName}`);
  }
  const actualName = actual["name"];
  if (
    typeof actualName !== "string" ||
    actualName.toLowerCase() !== repository.name.toLowerCase()
  ) {
    fail("Nama repo instalasi App tidak sesuai");
  }
  const owner = actual["owner"];
  if (
    !isRecord(owner) ||
    typeof owner["login"] !== "string" ||
    owner["login"].toLowerCase() !== organization.toLowerCase()
  ) {
    fail("Pemilik repo instalasi App tidak sesuai organisasi");
  }
  const isPrivate = actual["private"];
  if (typeof isPrivate !== "boolean" || isPrivate !== repository.private) {
    fail("Visibilitas repo instalasi App tidak sesuai");
  }
  return repositoryId;
}

export async function verifyInstallation({
  fetchImpl = globalThis.fetch,
  apiUrl = DEFAULT_API_URL,
  appId,
  privateKey,
  organization,
  repository,
  expectedPermissions,
  expectedName,
  expectedSlug,
  expectedInstallationId,
  nowSeconds = Math.floor(Date.now() / 1000),
}: VerifyInstallationInput): Promise<VerifiedInstallation> {
  if (
    !isRecord(repository) ||
    typeof repository["fullName"] !== "string" ||
    typeof repository["name"] !== "string" ||
    typeof repository["private"] !== "boolean"
  ) {
    fail("Repo instalasi yang diharapkan tidak valid");
  }
  const expectedRepository: RepositoryExpectation = {
    fullName: repository["fullName"],
    name: repository["name"],
    private: repository["private"],
    id: repository["id"],
    repositoryId: repository["repositoryId"],
  };
  const base = apiBase(apiUrl);
  const jwt = createAppJwt({ appId, privateKey, nowSeconds });
  const { installationId, slug } = await findInstallation({
    fetchImpl,
    base,
    jwt,
    organization,
    appId,
    expectedPermissions,
    expectedName,
    expectedSlug,
    expectedInstallationId,
  });
  const issued = await readJsonResponse(
    fetchImpl,
    `${base}/app/installations/${String(installationId)}/access_tokens`,
    {
      method: "POST",
      headers: headers({ token: jwt, contentType: true }),
      body: JSON.stringify({}),
    },
    "Pembuatan token instalasi",
  );
  if (!isRecord(issued)) {
    fail("Respons token instalasi tidak valid");
  }
  const { token: issuedToken } = issued;
  if (typeof issuedToken !== "string" || issuedToken.length === 0) {
    fail("Respons token instalasi tidak valid");
  }
  const token = issuedToken;
  let failure: unknown = null;
  let result: VerifiedInstallation | null = null;
  try {
    const repositoryId = await verifyAccessibleRepositories({
      fetchImpl,
      base,
      token,
      repository: expectedRepository,
      organization,
    });
    result = {
      appId: requirePositiveInteger(appId, "ID App"),
      appName: typeof expectedName === "string" ? expectedName : null,
      slug: typeof expectedSlug === "string" ? expectedSlug : slug,
      installationId,
      repositoryId,
      repository: expectedRepository.fullName,
      visibility: expectedRepository.private ? "private" : "public",
    };
  } catch (error) {
    failure = error;
  }
  let revokeFailure: unknown = null;
  try {
    await readJsonResponse(
      fetchImpl,
      `${base}/installation/token`,
      { method: "DELETE", headers: headers({ token }) },
      "Pencabutan token instalasi sementara",
    );
  } catch (error) {
    revokeFailure = error;
  }
  if (failure) {
    throw failure instanceof Error
      ? failure
      : new Error(typeof failure === "string" ? failure : "Verifikasi instalasi gagal");
  }
  if (revokeFailure) {
    throw revokeFailure instanceof Error
      ? revokeFailure
      : new Error(
          typeof revokeFailure === "string" ? revokeFailure : "Pencabutan token instalasi gagal",
        );
  }
  if (!result) fail("Verifikasi instalasi tidak menghasilkan data");
  return result;
}
