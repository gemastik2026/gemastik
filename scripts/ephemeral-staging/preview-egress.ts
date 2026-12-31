import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { connect } from "node:net";
import type { Socket } from "node:net";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

export interface PreviewEgressRule {
  host: string;
  port: number;
}

export interface PreviewEgressAllowlist {
  schemaVersion: 1;
  allow: readonly PreviewEgressRule[];
}

export interface PreviewEgressControl {
  seal(): void;
  close(): Promise<void>;
}

export interface EgressLookupResult {
  address: string;
  family: number;
}

export type EgressLookup = (host: string) => Promise<readonly EgressLookupResult[]>;

const HOST_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const MAX_PROXY_HEADER_BYTES = 64 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(message);
}

function parseIpv4(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const value = Number.parseInt(part, 10);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function isPublicIpv4(address: string): boolean {
  const octets = parseIpv4(address);
  if (octets === null) return false;
  const [a, b, c] = octets;
  if (a === undefined || b === undefined || c === undefined) return false;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a >= 224) return false;
  return true;
}

function isPublicIpv6(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower === "::" || lower === "::1") return false;
  if (lower.startsWith("::ffff:")) {
    const mapped = lower.slice("::ffff:".length);
    return isIP(mapped) === 4 ? isPublicIpv4(mapped) : false;
  }
  const first = lower.split(":")[0] ?? "";
  if (first.length === 0) return false;
  const value = Number.parseInt(first, 16);
  if (!Number.isFinite(value)) return false;
  if ((value & 0xfe00) === 0xfc00) return false;
  if ((value & 0xffc0) === 0xfe80) return false;
  if ((value & 0xff00) === 0xff00) return false;
  if (lower.startsWith("2001:db8:")) return false;
  if (lower.startsWith("2001:0:")) return false;
  return true;
}

export function isPublicUnicastIp(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family === 6) return isPublicIpv6(address);
  return false;
}

export function validatePreviewEgressAllowlist(input: unknown): PreviewEgressAllowlist {
  if (!isRecord(input)) fail("Allowlist egress preview wajib berupa objek");
  if (input["schemaVersion"] !== 1) fail("schemaVersion allowlist egress wajib 1");
  const allowedKeys = new Set(["schemaVersion", "allow"]);
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) fail(`Allowlist egress memuat field tidak dikenal: ${key}`);
  }
  const rawAllow = input["allow"];
  if (!Array.isArray(rawAllow)) fail("allow wajib berupa larik");
  const seen = new Set<string>();
  const allow: PreviewEgressRule[] = [];
  for (const entry of rawAllow) {
    if (!isRecord(entry)) fail("Entri allowlist egress tidak valid");
    const keys = Object.keys(entry);
    if (keys.length !== 2 || !keys.includes("host") || !keys.includes("port")) {
      fail("Entri allowlist egress wajib berisi host dan port");
    }
    const hostRaw = entry["host"];
    const port = entry["port"];
    if (typeof hostRaw !== "string") fail("host allowlist egress tidak valid");
    const host = hostRaw.toLowerCase();
    if (isIP(host) !== 0 || !HOST_PATTERN.test(host)) {
      fail(`host allowlist egress wajib FQDN persis: ${hostRaw}`);
    }
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
      fail("port allowlist egress tidak valid");
    }
    const key = `${host}:${String(port)}`;
    if (seen.has(key)) fail(`Entri allowlist egress duplikat: ${key}`);
    seen.add(key);
    allow.push({ host, port });
  }
  if (allow.length === 0) fail("Allowlist egress tidak boleh kosong");
  return { schemaVersion: 1, allow };
}

export function loadPreviewEgressAllowlist(file: string): PreviewEgressAllowlist {
  return validatePreviewEgressAllowlist(JSON.parse(readFileSync(file, "utf8")));
}

export function parseEgressAuthority(authority: string): { host: string; port: number } {
  const text = authority.trim();
  if (text.length === 0 || text.length > 300) fail("Authority proxy tidak valid");
  const bracket = /^\[([^\]]+)\]:([0-9]{1,5})$/.exec(text);
  if (bracket) {
    const host = bracket[1] ?? "";
    if (isIP(host) === 0) fail("Host literal tidak diizinkan");
    fail("Alamat IP literal tidak diizinkan");
  }
  const match = /^([^:/\s]+):([0-9]{1,5})$/.exec(text);
  if (!match) fail("Authority proxy wajib host:port");
  const host = (match[1] ?? "").toLowerCase();
  if (isIP(host) !== 0) fail("Alamat IP literal tidak diizinkan");
  const port = Number.parseInt(match[2] ?? "", 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail("Port tujuan tidak valid");
  return { host, port };
}

export async function resolveAllowedEgressTarget(input: {
  host: string;
  port: number;
  allowlist: PreviewEgressAllowlist;
  lookup?: EgressLookup | undefined;
}): Promise<readonly EgressLookupResult[]> {
  const host = input.host.toLowerCase();
  if (isIP(host) !== 0 || !HOST_PATTERN.test(host)) {
    throw new Error("Host tujuan egress tidak valid");
  }
  if (!input.allowlist.allow.some((rule) => rule.host === host && rule.port === input.port)) {
    throw new Error(`Tujuan egress tidak diizinkan: ${host}:${String(input.port)}`);
  }
  const resolver: EgressLookup =
    input.lookup ??
    ((name) =>
      dnsLookup(name, { all: true, verbatim: true }).then((entries) =>
        entries.map((entry) => ({ address: entry.address, family: entry.family })),
      ));
  let results: readonly EgressLookupResult[];
  try {
    results = await resolver(host);
  } catch {
    throw new Error(`Resolusi DNS egress gagal: ${host}`);
  }
  if (results.length === 0) throw new Error(`Resolusi DNS egress kosong: ${host}`);
  for (const entry of results) {
    if (!isPublicUnicastIp(entry.address)) {
      throw new Error(`Tujuan egress menuju alamat terlarang: ${host}`);
    }
  }
  return results;
}

function isSealed(sealFile: string): boolean {
  if (existsSync(sealFile)) return true;
  return !existsSync(path.dirname(sealFile));
}

function writeSealed(sealFile: string): void {
  try {
    if (!existsSync(path.dirname(sealFile))) return;
    if (!existsSync(sealFile)) writeFileSync(sealFile, "sealed\n", { mode: 0o600 });
  } catch {
    void 0;
  }
}

export async function startPreviewEgressControl(input: {
  socketPath: string;
  sealFile: string;
  readyTimeoutMs: number;
}): Promise<PreviewEgressControl> {
  const deadline = Date.now() + Math.max(500, input.readyTimeoutMs);
  let socket: Socket | null = null;
  for (;;) {
    socket = await new Promise<Socket | null>((resolve) => {
      const candidate = connect(input.socketPath);
      const timer = setTimeout(() => {
        candidate.destroy();
        resolve(null);
      }, 1000);
      candidate.once("connect", () => {
        clearTimeout(timer);
        resolve(candidate);
      });
      candidate.once("error", () => {
        clearTimeout(timer);
        candidate.destroy();
        resolve(null);
      });
    });
    if (socket !== null) break;
    if (Date.now() >= deadline) throw new Error("Kanal kontrol egress build tidak tersedia");
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 100);
    });
  }
  const active = socket;
  let pending = "";
  let sealed = false;
  const seal = (): void => {
    if (sealed) return;
    sealed = true;
    writeSealed(input.sealFile);
  };
  active.on("data", (chunk: Buffer) => {
    pending += chunk.toString("utf8");
    while (pending.includes("\n")) {
      const index = pending.indexOf("\n");
      const line = pending.slice(0, index).trim();
      pending = pending.slice(index + 1);
      if (line === "BUILD_DONE") {
        seal();
        if (!active.destroyed) active.write("SEALED\n");
      }
    }
  });
  active.on("error", () => {
    void 0;
  });
  active.on("close", () => {
    void 0;
  });
  return {
    seal,
    close() {
      seal();
      active.destroy();
      return Promise.resolve();
    },
  };
}

function readProxyHeader(stream: NodeJS.ReadableStream): Promise<{ header: string; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const cleanup = (): void => {
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", onError);
    };
    const onError = (): void => {
      cleanup();
      reject(new Error("Gagal membaca header proxy"));
    };
    const onEnd = (): void => {
      cleanup();
      reject(new Error("Koneksi proxy berakhir sebelum header lengkap"));
    };
    const onData = (chunk: Buffer | string): void => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > MAX_PROXY_HEADER_BYTES) {
        cleanup();
        reject(new Error("Header proxy terlalu besar"));
        return;
      }
      chunks.push(buffer);
      const joined = Buffer.concat(chunks);
      const marker = joined.indexOf(Buffer.from("\r\n\r\n"));
      if (marker < 0) return;
      cleanup();
      stream.pause();
      resolve({
        header: joined.subarray(0, marker).toString("utf8"),
        rest: Buffer.from(joined.subarray(marker + 4)),
      });
    };
    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("error", onError);
  });
}

function denyResponse(reason: string): void {
  const body = `${reason}\n`;
  process.stdout.write(
    `HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: ${String(Buffer.byteLength(body))}\r\nConnection: close\r\n\r\n${body}`,
  );
}

function parseProxyTarget(header: string): {
  method: string;
  host: string;
  port: number;
  path: string;
  version: string;
  rewriteHeader: string;
} {
  const lines = header.split("\r\n");
  const first = lines[0] ?? "";
  const parts = first.split(" ");
  if (parts.length !== 3) throw new Error("Request line proxy tidak valid");
  const [methodRaw, targetRaw, version] = parts;
  if (methodRaw === undefined || targetRaw === undefined || version === undefined) {
    throw new Error("Request line proxy tidak valid");
  }
  if (!/^HTTP\/1\.[01]$/.test(version)) throw new Error("Versi HTTP proxy tidak didukung");
  const method = methodRaw.toUpperCase();
  if (method === "CONNECT") {
    const authority = parseEgressAuthority(targetRaw);
    return {
      method,
      host: authority.host,
      port: authority.port,
      path: "",
      version,
      rewriteHeader: header,
    };
  }
  let url: URL;
  try {
    url = new URL(targetRaw);
  } catch {
    throw new Error("Target proxy HTTP tidak valid");
  }
  if (url.protocol !== "http:") throw new Error("Proxy hanya mendukung HTTP/HTTPS");
  const host = url.hostname.toLowerCase();
  const port = url.port === "" ? 80 : Number.parseInt(url.port, 10);
  if (isIP(host) !== 0 || !HOST_PATTERN.test(host)) throw new Error("Host tujuan HTTP tidak valid");
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Port tujuan HTTP tidak valid");
  const rewrittenLine = `${method} ${url.pathname}${url.search} ${version}`;
  const restLines = lines.slice(1);
  return {
    method,
    host,
    port,
    path: url.pathname,
    version,
    rewriteHeader: [rewrittenLine, ...restLines].join("\r\n"),
  };
}

async function connectSocket(address: string, port: number): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const socket = connect({ host: address, port });
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

async function main(): Promise<void> {
  const allowlistFile = process.env["GEMASTIK_EGRESS_ALLOWLIST"];
  const sealFile = process.env["GEMASTIK_EGRESS_SEAL"];
  if (!allowlistFile || !sealFile) {
    denyResponse("proxy_misconfigured");
    process.exitCode = 1;
    return;
  }
  let allowlist: PreviewEgressAllowlist;
  try {
    if (isSealed(sealFile)) throw new Error("egress_sealed");
    allowlist = loadPreviewEgressAllowlist(allowlistFile);
  } catch (error) {
    denyResponse(error instanceof Error ? error.message : "egress_unavailable");
    process.exitCode = 0;
    return;
  }
  let parsed: ReturnType<typeof parseProxyTarget>;
  try {
    const { header, rest } = await readProxyHeader(process.stdin);
    parsed = parseProxyTarget(header);
    const resolved = await resolveAllowedEgressTarget({
      host: parsed.host,
      port: parsed.port,
      allowlist,
    });
    const target = resolved[0];
    if (target === undefined) throw new Error("Tujuan egress kosong");
    if (isSealed(sealFile)) throw new Error("Egress build sudah dicabut");
    const upstream = await connectSocket(target.address, parsed.port);
    const monitor = setInterval(() => {
      if (isSealed(sealFile)) {
        upstream.destroy();
        process.stdin.unpipe(upstream);
        process.stdin.destroy();
        process.exitCode = 0;
      }
    }, 200);
    const finish = (): void => {
      clearInterval(monitor);
      upstream.destroy();
    };
    process.stdout.on("error", finish);
    process.stdin.on("error", finish);
    upstream.on("error", () => {
      clearInterval(monitor);
      if (!process.stdout.destroyed) {
        try {
          denyResponse("upstream_error");
        } catch {
          void 0;
        }
      }
      process.exitCode = 0;
    });
    if (parsed.method === "CONNECT") {
      process.stdout.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    } else {
      upstream.write(`${parsed.rewriteHeader}\r\n\r\n`);
    }
    if (rest.length > 0) upstream.write(rest);
    process.stdin.pipe(upstream);
    upstream.pipe(process.stdout);
    upstream.once("close", () => {
      clearInterval(monitor);
      process.stdin.unpipe(upstream);
      process.stdin.destroy();
      process.stdout.end();
      setTimeout(() => {
        process.exit(0);
      }, 50).unref();
    });
  } catch (error) {
    denyResponse(error instanceof Error ? error.message : "egress_denied");
    process.exitCode = 0;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main();
}
