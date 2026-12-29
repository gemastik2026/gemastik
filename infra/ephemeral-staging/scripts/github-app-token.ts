import { createSign } from "node:crypto";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  appendGithubOutputs,
  fail,
  isRecord,
  jsonOutput,
  optionalArg,
  parseArgs,
  parseJson,
  requireArg,
  requireBoolean,
  requirePositiveInteger,
  requireRepository,
  requireString,
} from "./lib/contracts.ts";

interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<FetchResponse>;

interface CreateAppJwtOptions {
  appId: unknown;
  privateKey: unknown;
  nowSeconds?: number | undefined;
}

interface MintInstallationTokenOptions {
  fetchImpl?: FetchLike | null | undefined;
  apiUrl?: unknown;
  appId: unknown;
  installationId: unknown;
  privateKey: unknown;
  repository?: unknown;
  permissions: unknown;
  nowSeconds?: number | undefined;
}

interface MintedInstallationToken {
  token: string;
  expiresAt: string | null;
}

interface RevokeTokenOptions {
  fetchImpl?: FetchLike | null | undefined;
  apiUrl?: unknown;
  token: unknown;
}

function base64Url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

export function createAppJwt({
  appId,
  privateKey,
  nowSeconds = Math.floor(Date.now() / 1000),
}: CreateAppJwtOptions): string {
  const id = requirePositiveInteger(appId, "app_id");
  const key = requireString(privateKey, "private_key");
  if (!key.includes("-----BEGIN") || !key.includes("PRIVATE KEY-----")) {
    fail("Kunci privat App tidak valid");
  }
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64Url(
    JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 540, iss: String(id) }),
  );
  const unsigned = `${header}.${payload}`;
  let signature: string;
  try {
    const signer = createSign("RSA-SHA256");
    signer.update(unsigned);
    signer.end();
    signature = signer.sign(key).toString("base64url");
  } catch {
    fail("Gagal menandatangani JWT App");
  }
  return `${unsigned}.${signature}`;
}

function validatePermissions(input: unknown): Record<string, "read" | "write"> {
  const permissions = isRecord(input) ? input : fail("permissions wajib berupa objek");
  const entries = Object.entries(permissions);
  if (entries.length === 0) fail("permissions tidak boleh kosong");
  const normalizedEntries: Array<[string, "read" | "write"]> = [];
  for (const [name, value] of entries) {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) fail(`Nama izin tidak valid: ${name}`);
    if (value !== "read" && value !== "write") {
      fail(`Nilai izin tidak diizinkan untuk ${name}: ${String(value)}`);
    }
    normalizedEntries.push([name, value]);
  }
  return Object.fromEntries(normalizedEntries);
}

export async function mintInstallationToken({
  fetchImpl,
  apiUrl = "https://api.github.com",
  appId,
  installationId,
  privateKey,
  repository,
  permissions,
  nowSeconds,
}: MintInstallationTokenOptions): Promise<MintedInstallationToken> {
  const fetcher = fetchImpl ?? globalThis.fetch;
  if (typeof fetcher !== "function") fail("fetch tidak tersedia");
  const apiBase = requireString(apiUrl, "api_url").replace(/\/+$/, "");
  const installation = requirePositiveInteger(installationId, "installation_id");
  const jwt = createAppJwt({ appId, privateKey, nowSeconds });
  const allowedPermissions = validatePermissions(permissions);
  const body: {
    permissions: Record<string, "read" | "write">;
    repositories?: string[];
  } = { permissions: allowedPermissions };
  if (repository !== undefined) {
    const repo = requireRepository(repository, "repository");
    body.repositories = [repo.slice(repo.indexOf("/") + 1)];
  }
  const response = await fetcher(
    `${apiBase}/app/installations/${String(installation)}/access_tokens`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${jwt}`,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify(body),
    },
  );
  const text = await response.text();
  if (!response.ok) {
    fail(`Pembuatan token instalasi gagal dengan status HTTP ${String(response.status)}`);
  }
  const parsed = parseJson(text, "respons token instalasi");
  if (!isRecord(parsed)) fail("Respons token instalasi tidak valid");
  const { token: rawToken, expires_at: rawExpiresAt } = parsed;
  const token = requireString(rawToken, "token");
  const expiresAt = typeof rawExpiresAt === "string" ? rawExpiresAt : null;
  return { token, expiresAt };
}

export async function revokeToken({
  fetchImpl,
  apiUrl = "https://api.github.com",
  token,
}: RevokeTokenOptions): Promise<{ revoked: true }> {
  const fetcher = fetchImpl ?? globalThis.fetch;
  if (typeof fetcher !== "function") fail("fetch tidak tersedia");
  const apiBase = requireString(apiUrl, "api_url").replace(/\/+$/, "");
  const authToken = requireString(token, "token");
  const response = await fetcher(`${apiBase}/installation/token`, {
    method: "DELETE",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${authToken}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok) {
    fail(`Pencabutan token gagal dengan status HTTP ${String(response.status)}`);
  }
  return { revoked: true };
}

function parsePermissions(value: unknown): Record<string, string> {
  const raw = requireString(value, "permissions");
  const entries: Array<[string, string]> = [];
  for (const entry of raw.split(",")) {
    const parts = entry.trim().split("=");
    if (parts.length !== 2) fail("Format permissions tidak valid");
    const name = parts[0];
    const permission = parts[1];
    if (!name || !permission) fail("Format permissions tidak valid");
    entries.push([name, permission]);
  }
  return Object.fromEntries(entries);
}

function readStdinText(): Promise<string> {
  return new Promise<string>((resolveText, rejectText) => {
    const chunks: Buffer[] = [];
    let total = 0;
    process.stdin.on("data", (chunk: Buffer | string) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buffer.length;
      if (total > 512 * 1024) {
        rejectText(new Error("Permintaan token dari stdin terlalu besar"));
        return;
      }
      chunks.push(buffer);
    });
    process.stdin.on("end", () => {
      resolveText(Buffer.concat(chunks).toString("utf8"));
    });
    process.stdin.on("error", (error: Error) => {
      rejectText(error);
    });
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.has("mint-stdin")) {
    const raw = await readStdinText();
    let parsedInput: unknown;
    try {
      parsedInput = JSON.parse(raw);
    } catch {
      fail("Permintaan token dari stdin bukan JSON valid");
    }
    if (!isRecord(parsedInput)) fail("Permintaan token dari stdin tidak valid");
    const { apiUrl, appId, installationId, privateKey, repository, permissions, nowSeconds } =
      parsedInput;
    const result = await mintInstallationToken({
      apiUrl: apiUrl ?? "https://api.github.com",
      appId,
      installationId,
      privateKey,
      repository,
      permissions,
      ...(typeof nowSeconds === "number" ? { nowSeconds } : {}),
    });
    jsonOutput({ token: result.token, expiresAt: result.expiresAt });
    return;
  }
  const apiUrl = optionalArg(args, "api-url") ?? "https://api.github.com";
  if (requireBoolean(optionalArg(args, "revoke") ?? "false", "revoke")) {
    const result = await revokeToken({
      apiUrl,
      token: requireString(process.env["GH_TOKEN"], "GH_TOKEN"),
    });
    jsonOutput(result);
    return;
  }
  const privateKeyEnv = optionalArg(args, "private-key-env") ?? "APP_PRIVATE_KEY";
  const result = await mintInstallationToken({
    apiUrl,
    appId: requireArg(args, "app-id"),
    installationId: requireArg(args, "installation-id"),
    privateKey: requireString(process.env[privateKeyEnv], privateKeyEnv),
    repository: optionalArg(args, "repository"),
    permissions: parsePermissions(optionalArg(args, "permissions")),
  });
  appendGithubOutputs(optionalArg(args, "github-output"), {
    token: result.token,
    expires_at: result.expiresAt ?? "",
  });
  jsonOutput({ issued: true, expiresAt: result.expiresAt });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(`[github-app-token] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
