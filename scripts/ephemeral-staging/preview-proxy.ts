import { createPublicKey, verify as verifySignature } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import type { IncomingHttpHeaders, Server, ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import type { PreviewContract } from "./preview-contract.ts";
import { authorizePreviewProxyRequest } from "./preview-access.ts";
import type { AccessIdentity } from "./preview-access.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import { isRecord, isUnknownArray } from "./util.ts";

const MAX_JWKS_AGE_MS = 5 * 60 * 1000;

export interface PreviewAccessConfig {
  schemaVersion: 1;
  teamDomain: string;
  issuer: string;
  audience: string;
  allowedEmails: readonly string[];
  allowedEmailDomains: readonly string[];
  jwksUrl: string;
  allowedAlgorithms: readonly ["RS256"];
  clockToleranceSeconds: number;
  stripHeaders: readonly string[];
}

export interface JwkSet {
  keys: readonly Record<string, unknown>[];
}

function fail(message: string): never {
  throw new Error(message);
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) fail(`${label} wajib berupa string`);
  return value;
}

function requireHttps(value: unknown, label: string): string {
  const text = requireString(value, label);
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    fail(`${label} tidak valid`);
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    fail(`${label} wajib HTTPS tanpa kredensial`);
  }
  return parsed.toString();
}

function stringList(value: unknown, label: string): string[] {
  if (!isUnknownArray(value) || value.some((entry) => typeof entry !== "string")) {
    fail(`${label} wajib larik string`);
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

export function validatePreviewAccessConfig(input: unknown): PreviewAccessConfig {
  if (!isRecord(input)) fail("Konfigurasi akses preview wajib berupa objek");
  if (input["schemaVersion"] !== 1) fail("schemaVersion akses preview wajib 1");
  const allowed = new Set([
    "schemaVersion",
    "teamDomain",
    "issuer",
    "audience",
    "allowedEmails",
    "allowedEmailDomains",
    "jwksUrl",
    "allowedAlgorithms",
    "clockToleranceSeconds",
    "stripHeaders",
    "cookie",
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) fail(`Konfigurasi akses preview memuat field tidak dikenal: ${key}`);
  }
  const clockToleranceSeconds = input["clockToleranceSeconds"];
  if (
    typeof clockToleranceSeconds !== "number" ||
    !Number.isSafeInteger(clockToleranceSeconds) ||
    clockToleranceSeconds < 0 ||
    clockToleranceSeconds > 300
  ) {
    fail("clockToleranceSeconds akses preview tidak valid");
  }
  const algorithms = input["allowedAlgorithms"];
  if (!isUnknownArray(algorithms) || algorithms.length !== 1 || algorithms[0] !== "RS256") {
    fail("allowedAlgorithms akses preview wajib RS256");
  }
  const emails = stringList(input["allowedEmails"], "allowedEmails").map((email) =>
    email.toLowerCase(),
  );
  const domains = stringList(input["allowedEmailDomains"], "allowedEmailDomains").map((domain) =>
    domain.toLowerCase(),
  );
  if (emails.length === 0 && domains.length === 0) {
    fail("Kebijakan akses preview wajib membatasi anggota");
  }
  const stripHeaders = stringList(input["stripHeaders"], "stripHeaders").map((header) =>
    header.toLowerCase(),
  );
  for (const requiredHeader of [
    "cf-access-jwt-assertion",
    "cf-access-authenticated-user-email",
    "cf-authorization",
  ]) {
    if (!stripHeaders.includes(requiredHeader)) {
      fail(`stripHeaders wajib memuat ${requiredHeader}`);
    }
  }
  const cookie = input["cookie"];
  if (!isRecord(cookie)) fail("cookie akses preview wajib objek");
  if (cookie["secure"] !== true || cookie["httpOnly"] !== true || cookie["sameSite"] !== "lax") {
    fail("Cookie preview wajib secure, httpOnly, dan SameSite lax");
  }
  requireString(cookie["domain"], "cookie.domain");
  return {
    schemaVersion: 1,
    teamDomain: requireHttps(input["teamDomain"], "teamDomain"),
    issuer: requireHttps(input["issuer"], "issuer"),
    audience: requireString(input["audience"], "audience"),
    allowedEmails: emails,
    allowedEmailDomains: domains,
    jwksUrl: requireHttps(input["jwksUrl"], "jwksUrl"),
    allowedAlgorithms: ["RS256"],
    clockToleranceSeconds,
    stripHeaders,
  };
}

export function loadPreviewAccessConfig(file: string): PreviewAccessConfig {
  const parsed: unknown = JSON.parse(
    readFileSync(path.resolve(file), "utf8").replace(/^\uFEFF/, ""),
  );
  return validatePreviewAccessConfig(parsed);
}

function decodeJwtPart(part: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
  } catch {
    fail(`${label} JWT tidak valid`);
  }
  if (!isRecord(parsed)) fail(`${label} JWT tidak valid`);
  return parsed;
}

function parseJwks(input: unknown): JwkSet {
  if (!isRecord(input) || !isUnknownArray(input["keys"])) fail("JWKS tidak valid");
  const keys: Record<string, unknown>[] = [];
  for (const entry of input["keys"]) {
    if (!isRecord(entry)) fail("JWK tidak valid");
    keys.push(entry);
  }
  return { keys };
}

export interface AccessVerifierOptions {
  fetchJwks?: ((url: string) => Promise<JwkSet>) | undefined;
  now?: (() => Date) | undefined;
}

export function createCloudflareAccessVerifier(
  config: PreviewAccessConfig,
  options: AccessVerifierOptions = {},
): (input: { token: string; hostname: string }) => Promise<AccessIdentity | null> {
  const now = options.now ?? (() => new Date());
  const fetchJwks =
    options.fetchJwks ??
    (async (url: string): Promise<JwkSet> => {
      const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (!response.ok) throw new Error("Pengambilan JWKS gagal");
      const parsed: unknown = await response.json();
      return parseJwks(parsed);
    });
  let cached: { jwks: JwkSet; fetchedAt: number } | null = null;
  async function getJwks(): Promise<JwkSet> {
    const current = now().getTime();
    if (cached !== null && current - cached.fetchedAt < MAX_JWKS_AGE_MS) return cached.jwks;
    const jwks = await fetchJwks(config.jwksUrl);
    cached = { jwks, fetchedAt: current };
    return jwks;
  }
  return async ({ token }) => {
    try {
      const parts = token.split(".");
      if (parts.length !== 3) return null;
      const [headerPart, payloadPart, signaturePart] = parts;
      if (headerPart === undefined || payloadPart === undefined || signaturePart === undefined) {
        return null;
      }
      const header = decodeJwtPart(headerPart, "Header");
      const payload = decodeJwtPart(payloadPart, "Payload");
      if (header["alg"] !== "RS256" || typeof header["kid"] !== "string") return null;
      const jwks = await getJwks();
      const jwk = jwks.keys.find(
        (key) => key["kid"] === header["kid"] && key["kty"] === "RSA" && key["use"] === "sig",
      );
      if (!jwk) return null;
      let publicKey;
      try {
        publicKey = createPublicKey({ key: jwk, format: "jwk" });
      } catch {
        return null;
      }
      const valid = verifySignature(
        "RSA-SHA256",
        Buffer.from(`${headerPart}.${payloadPart}`, "utf8"),
        publicKey,
        Buffer.from(signaturePart, "base64url"),
      );
      if (!valid) return null;
      const currentSeconds = Math.floor(now().getTime() / 1000);
      const tolerance = config.clockToleranceSeconds;
      const exp = payload["exp"];
      const nbf = payload["nbf"];
      if (typeof exp !== "number" || exp + tolerance <= currentSeconds) return null;
      if (typeof nbf === "number" && nbf - tolerance > currentSeconds) return null;
      const issuer = payload["iss"];
      const expectedIssuer = config.issuer.replace(/\/$/, "");
      if (typeof issuer !== "string" || issuer.replace(/\/$/, "") !== expectedIssuer) return null;
      const audience = payload["aud"];
      const audienceMatches =
        audience === config.audience ||
        (isUnknownArray(audience) && audience.includes(config.audience));
      if (!audienceMatches) return null;
      const emailRaw = payload["email"];
      if (typeof emailRaw !== "string" || !emailRaw.includes("@")) return null;
      const email = emailRaw.toLowerCase();
      const domain = email.slice(email.indexOf("@") + 1);
      const member =
        config.allowedEmails.includes(email) || config.allowedEmailDomains.includes(domain);
      return {
        email,
        subject: typeof payload["sub"] === "string" ? payload["sub"] : email,
        member,
      };
    } catch {
      return null;
    }
  };
}

function normalizeHeaders(headers: IncomingHttpHeaders): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") result[key] = value;
    else if (Array.isArray(value)) result[key] = value.join(", ");
  }
  return result;
}

function stripPort(hostHeader: string | undefined): string | null {
  if (typeof hostHeader !== "string") return null;
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.includes(",") || trimmed.includes("/") || trimmed.includes(" ")) return null;
  const withoutPort = trimmed.replace(/:[0-9]{2,5}$/, "");
  return withoutPort.length > 0 ? withoutPort : null;
}

function writeText(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-length": String(Buffer.byteLength(body, "utf8")),
  });
  response.end(body);
}

export interface PreviewProxyServerOptions {
  contractFile: string;
  stateRoot: string;
  accessConfig: PreviewAccessConfig;
  verifyAccess?:
    ((input: { token: string; hostname: string }) => Promise<AccessIdentity | null>) | undefined;
  now?: (() => Date) | undefined;
}

export function createPreviewProxyServer(options: PreviewProxyServerOptions): Server {
  const contract: PreviewContract = loadPreviewContract(options.contractFile);
  const queue = new PreviewQueueStore({ stateRoot: options.stateRoot, now: options.now });
  const verifyAccess =
    options.verifyAccess ??
    createCloudflareAccessVerifier(options.accessConfig, { now: options.now });
  const server = createServer((request, response) => {
    void (async () => {
      const hostname = stripPort(request.headers.host);
      if (hostname === null) {
        writeText(response, contract.proxy.inactiveStatus, "Hostname tidak valid");
        return;
      }
      const decision = await authorizePreviewProxyRequest({
        queue,
        contract,
        hostname,
        headers: normalizeHeaders(request.headers),
        verifyAccess,
        now: options.now?.(),
      });
      if (decision.action === "respond") {
        writeText(response, decision.status, decision.reason);
        return;
      }
      let target: URL;
      try {
        target = new URL(request.url ?? "/", decision.target);
      } catch {
        writeText(response, contract.proxy.inactiveStatus, "route_target_invalid");
        return;
      }
      const headers: Record<string, string | undefined> = {
        ...Object.fromEntries(
          Object.entries(decision.headers).filter(([key]) => !key.toLowerCase().startsWith("cf-")),
        ),
        host: target.host,
        "x-forwarded-host": decision.hostname,
        "x-forwarded-proto": "https",
      };
      const requestFn = target.protocol === "https:" ? httpsRequest : httpRequest;
      const upstream = requestFn(
        {
          hostname: target.hostname,
          port: target.port,
          path: `${target.pathname}${target.search}`,
          method: request.method,
          headers,
          timeout: 30_000,
        },
        (upstreamResponse) => {
          response.writeHead(upstreamResponse.statusCode ?? 502, {
            ...upstreamResponse.headers,
            "cache-control": "private, no-store",
          });
          upstreamResponse.pipe(response);
        },
      );
      upstream.on("timeout", () => {
        upstream.destroy(new Error("upstream-timeout"));
      });
      upstream.on("error", () => {
        if (!response.headersSent) writeText(response, 502, "upstream_error");
        else response.destroy();
      });
      request.pipe(upstream);
    })();
  });
  server.on("close", () => {
    queue.close();
  });
  return server;
}

function requireEnv(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (typeof value !== "string" || value.length === 0) fail(`${key} wajib diisi`);
  return value;
}

async function main(): Promise<void> {
  const stateRoot = requireEnv(process.env, "GEMASTIK_PREVIEW_STATE_ROOT");
  const contractFile = requireEnv(process.env, "GEMASTIK_PREVIEW_CONTRACT");
  const accessConfigFile = requireEnv(process.env, "GEMASTIK_PREVIEW_ACCESS_CONFIG");
  if (
    !path.isAbsolute(stateRoot) ||
    !path.isAbsolute(contractFile) ||
    !path.isAbsolute(accessConfigFile)
  ) {
    fail("Path konfigurasi proxy preview wajib absolut");
  }
  const portRaw = process.env["GEMASTIK_PREVIEW_PROXY_PORT"] ?? "19180";
  if (!/^[0-9]{2,5}$/.test(portRaw)) fail("Port proxy preview tidak valid");
  const port = Number.parseInt(portRaw, 10);
  if (port < 1 || port > 65535) fail("Port proxy preview tidak valid");
  const server = createPreviewProxyServer({
    contractFile,
    stateRoot,
    accessConfig: loadPreviewAccessConfig(accessConfigFile),
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      resolve();
    });
  });
  process.stdout.write(
    `${JSON.stringify({ timestamp: new Date().toISOString(), event: "preview_proxy_listen", host: "127.0.0.1", port })}\n`,
  );
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `[preview-proxy] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
