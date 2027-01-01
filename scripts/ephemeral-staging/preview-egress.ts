import { randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { connect } from "node:net";
import { isIP } from "node:net";
import type { Socket } from "node:net";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { isUnknownArray, isValidHostname } from "./util.ts";

export interface PreviewEgressRule {
  host: string;
  port: number;
}

export interface PreviewEgressAllowlist {
  schemaVersion: 1;
  allow: readonly PreviewEgressRule[];
}

export interface PreviewEgressAllowlistOptions {
  allowActionsWildcard?: boolean;
}

export interface PreviewEgressControl {
  seal(): Promise<void>;
  close(): Promise<void>;
}

export interface EgressLookupResult {
  address: string;
  family: number;
}

export type EgressLookup = (host: string) => Promise<readonly EgressLookupResult[]>;

const MAX_PROXY_HEADER_BYTES = 64 * 1024;
const CONNECT_TIMEOUT_MS = 15_000;
const PROXY_TERM_GRACE_MS = 1_500;
const PROXY_KILL_GRACE_MS = 3_000;
const ACTION_WILDCARD_HOST = "*.actions.githubusercontent.com";
const ACTIONS_SUFFIX = ".actions.githubusercontent.com";
const MAX_PROXY_LOG_BYTES = 256 * 1024;
const LOG_LOCK_STALE_MS = 5_000;
const LOG_LOCK_WAIT_MS = 1_000;

export function buildEgressGuestfwdCommand(options: {
  nodePath: string;
  scriptPath: string;
  logPath: string;
}): string {
  const quote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;
  const shell = 'exec 2>>"$1"; shift; exec "$@"';
  return [
    "/bin/sh",
    "-c",
    quote(shell),
    "gemastik-egress-proxy",
    quote(options.logPath),
    quote(options.nodePath),
    quote(options.scriptPath),
  ].join(" ");
}

function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function appendProxyLog(logFile: string | null, line: string): void {
  if (logFile === null) return;
  const payload = Buffer.from(`${new Date().toISOString()} ${line}\n`, "utf8");
  if (payload.length > MAX_PROXY_LOG_BYTES) return;
  const lockFile = `${logFile}.lock`;
  let lockFd: number | null = null;
  const deadline = Date.now() + LOG_LOCK_WAIT_MS;
  while (lockFd === null) {
    try {
      lockFd = openSync(lockFile, "wx", 0o600);
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error ? error.code : null;
      if (code !== "EEXIST") return;
      try {
        const stat = statSync(lockFile);
        if (Date.now() - stat.mtimeMs > LOG_LOCK_STALE_MS) {
          unlinkSync(lockFile);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) return;
      sleepSync(5);
    }
  }
  let logFd: number | null = null;
  try {
    const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
    logFd = openSync(
      logFile,
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | noFollow,
      0o600,
    );
    const stat = fstatSync(logFd);
    if (!stat.isFile()) return;
    if (stat.size + payload.length > MAX_PROXY_LOG_BYTES) return;
    writeSync(logFd, payload);
  } catch {
    void 0;
  } finally {
    if (logFd !== null) {
      try {
        closeSync(logFd);
      } catch {
        void 0;
      }
    }
    try {
      closeSync(lockFd);
    } catch {
      void 0;
    }
    try {
      unlinkSync(lockFile);
    } catch {
      void 0;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(message);
}

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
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

export function validatePreviewEgressAllowlist(
  input: unknown,
  options: PreviewEgressAllowlistOptions = {},
): PreviewEgressAllowlist {
  if (!isRecord(input)) fail("Allowlist egress preview wajib berupa objek");
  if (input["schemaVersion"] !== 1) fail("schemaVersion allowlist egress wajib 1");
  const allowedKeys = new Set(["schemaVersion", "allow"]);
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) fail(`Allowlist egress memuat field tidak dikenal: ${key}`);
  }
  const rawAllow = input["allow"];
  if (!isUnknownArray(rawAllow)) fail("allow wajib berupa larik");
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
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
      fail("port allowlist egress tidak valid");
    }
    if (host === ACTION_WILDCARD_HOST) {
      if (options.allowActionsWildcard !== true) {
        fail(`host allowlist egress wajib FQDN persis: ${hostRaw}`);
      }
      if (port !== 443) fail("port wildcard Actions egress wajib 443");
    } else if (isIP(host) !== 0 || !isValidHostname(host)) {
      fail(`host allowlist egress wajib FQDN persis: ${hostRaw}`);
    }
    const key = `${host}:${String(port)}`;
    if (seen.has(key)) fail(`Entri allowlist egress duplikat: ${key}`);
    seen.add(key);
    allow.push({ host, port });
  }
  if (allow.length === 0) fail("Allowlist egress tidak boleh kosong");
  return { schemaVersion: 1, allow };
}

export function loadPreviewEgressAllowlist(
  file: string,
  options: PreviewEgressAllowlistOptions = {},
): PreviewEgressAllowlist {
  return validatePreviewEgressAllowlist(
    JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as unknown,
    options,
  );
}

export function parseEgressAuthority(authority: string): { host: string; port: number } {
  const text = authority.trim();
  if (text.length === 0 || text.length > 300) fail("Authority proxy tidak valid");
  if (/^\[[^\]]+\]:[0-9]{1,5}$/.test(text)) fail("Alamat IP literal tidak diizinkan");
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
  if (isIP(host) !== 0 || !isValidHostname(host)) {
    throw new Error("Host tujuan egress tidak valid");
  }
  const allowed = input.allowlist.allow.some((rule) => {
    if (rule.port !== input.port) return false;
    if (rule.host === host) return true;
    return (
      rule.host === ACTION_WILDCARD_HOST &&
      rule.port === 443 &&
      host.endsWith(ACTIONS_SUFFIX) &&
      host.length > ACTIONS_SUFFIX.length
    );
  });
  if (!allowed) {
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

function sealRequestedFile(sealFile: string): string {
  return `${sealFile}.requested`;
}

function isEgressBlocked(sealFile: string): boolean {
  if (existsSync(sealRequestedFile(sealFile)) || existsSync(sealFile)) return true;
  return !existsSync(path.dirname(sealFile));
}

interface ProcStat {
  state: string;
  startTime: number | null;
}

function readProcStat(pid: number): ProcStat | null {
  try {
    const text = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
    const close = text.lastIndexOf(")");
    if (close < 0) return null;
    const fields = text.slice(close + 2).split(" ");
    const state = fields[0] ?? "";
    const rawStart = fields[19];
    const parsed = rawStart === undefined ? null : Number.parseInt(rawStart, 10);
    return {
      state,
      startTime: parsed !== null && Number.isFinite(parsed) ? parsed : null,
    };
  } catch {
    return null;
  }
}

function hasProcFs(): boolean {
  return existsSync("/proc/self/stat");
}

function isRegisteredProcessAlive(pid: number, startTime: number | null): boolean {
  const stat = readProcStat(pid);
  if (stat !== null) {
    if (stat.state === "Z" || stat.state === "X") return false;
    if (startTime !== null && stat.startTime !== null && stat.startTime !== startTime) return false;
    return true;
  }
  if (hasProcFs()) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

interface ProxyPidRecord {
  pid: number;
  startTime: number | null;
}

interface RegisteredProxy {
  file: string;
  record: ProxyPidRecord;
}

function unlinkQuietly(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    void 0;
  }
}

function registerProxyProcess(pidDir: string, sealFile: string): () => void {
  if (isEgressBlocked(sealFile)) fail("Egress build sudah dicabut");
  if (!existsSync(pidDir)) fail("Registry proses egress tidak tersedia");
  const stat = readProcStat(process.pid);
  if (hasProcFs() && stat === null) fail("Registry proses egress tidak terbaca");
  const record: ProxyPidRecord = {
    pid: process.pid,
    startTime: stat?.startTime ?? null,
  };
  const finalFile = path.join(
    pidDir,
    `${String(process.pid)}-${randomBytes(8).toString("hex")}.pid`,
  );
  const tempFile = `${finalFile}.tmp`;
  writeFileSync(tempFile, JSON.stringify(record), { flag: "wx", mode: 0o600 });
  try {
    renameSync(tempFile, finalFile);
  } catch (error) {
    unlinkQuietly(tempFile);
    throw error;
  }
  if (isEgressBlocked(sealFile)) {
    unlinkQuietly(finalFile);
    fail("Egress build sudah dicabut");
  }
  return () => {
    unlinkQuietly(finalFile);
  };
}

function readRegisteredProxies(pidDir: string): RegisteredProxy[] {
  if (!existsSync(pidDir)) return [];
  const records: RegisteredProxy[] = [];
  for (const name of readdirSync(pidDir)) {
    if (!name.endsWith(".pid")) continue;
    const file = path.join(pidDir, name);
    try {
      const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!isRecord(raw)) continue;
      const pid = raw["pid"];
      const startTime = raw["startTime"];
      if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 1) continue;
      if (startTime !== null && (typeof startTime !== "number" || !Number.isInteger(startTime))) {
        continue;
      }
      records.push({ file, record: { pid, startTime } });
    } catch {
      void 0;
    }
  }
  return records;
}

function signalProxy(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    void 0;
  }
}

async function terminateRegisteredProxies(pidDir: string): Promise<void> {
  if (!existsSync(pidDir)) throw new Error("Registry proses egress tidak tersedia");
  const startedAt = Date.now();
  let sentTerm = false;
  let sentKill = false;
  let stableEmptyScans = 0;
  for (;;) {
    const records = readRegisteredProxies(pidDir);
    const alive = records.filter((entry) =>
      isRegisteredProcessAlive(entry.record.pid, entry.record.startTime),
    );
    if (alive.length === 0) {
      stableEmptyScans += 1;
      if (stableEmptyScans >= 2) {
        for (const entry of records) rmSync(entry.file, { force: true });
        return;
      }
    } else {
      stableEmptyScans = 0;
      const elapsed = Date.now() - startedAt;
      if (!sentTerm) {
        for (const entry of alive) signalProxy(entry.record.pid, "SIGTERM");
        sentTerm = true;
      } else if (!sentKill && elapsed >= PROXY_TERM_GRACE_MS) {
        for (const entry of alive) signalProxy(entry.record.pid, "SIGKILL");
        sentKill = true;
      } else if (elapsed >= PROXY_TERM_GRACE_MS + PROXY_KILL_GRACE_MS) {
        throw new Error("Proxy egress masih aktif saat seal");
      }
    }
    await sleep(25);
  }
}

function createSealRequested(sealFile: string): void {
  try {
    writeFileSync(sealRequestedFile(sealFile), "seal\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
    if (code !== "EEXIST") throw error;
  }
}

export async function stopRegisteredEgressProxies(pidDir: string): Promise<void> {
  if (!existsSync(pidDir)) return;
  await terminateRegisteredProxies(pidDir);
}

export async function startPreviewEgressControl(input: {
  socketPath: string;
  sealFile: string;
  pidDir: string;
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
    await sleep(100);
  }
  const active = socket;
  let pending = "";
  let sealPromise: Promise<void> | null = null;

  const performSeal = async (): Promise<void> => {
    if (!existsSync(path.dirname(input.sealFile))) {
      throw new Error("Direktori seal egress tidak tersedia");
    }
    createSealRequested(input.sealFile);
    await terminateRegisteredProxies(input.pidDir);
    writeFileSync(input.sealFile, "sealed\n", { mode: 0o600 });
    if (!existsSync(input.sealFile)) throw new Error("Marker seal egress gagal dibuat");
  };

  const seal = (): Promise<void> => {
    if (sealPromise === null) {
      sealPromise = performSeal().catch((error: unknown) => {
        if (!active.destroyed) active.write("SEAL_FAILED\n");
        active.destroy();
        throw error instanceof Error ? error : new Error(String(error));
      });
    }
    return sealPromise;
  };

  active.on("data", (chunk: Buffer) => {
    pending += chunk.toString("utf8");
    while (pending.includes("\n")) {
      const index = pending.indexOf("\n");
      const line = pending.slice(0, index).trim();
      pending = pending.slice(index + 1);
      if (line === "BUILD_DONE") {
        void seal()
          .then(() => {
            if (!active.destroyed) active.write("SEALED\n");
          })
          .catch(() => {
            void 0;
          });
      }
    }
  });
  active.on("error", () => {
    void 0;
  });
  active.on("close", () => {
    void seal().catch(() => {
      void 0;
    });
  });
  return {
    seal,
    async close() {
      await seal().catch(() => undefined);
      active.destroy();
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
  if (isIP(host) !== 0 || !isValidHostname(host)) throw new Error("Host tujuan HTTP tidak valid");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Port tujuan HTTP tidak valid");
  }
  const rewrittenLine = `${method} ${url.pathname}${url.search} ${version}`;
  const restLines = lines.slice(1).filter((line) => !/^(?:proxy-)?connection\s*:/i.test(line));
  return {
    method,
    host,
    port,
    rewriteHeader: [rewrittenLine, ...restLines, "Connection: close"].join("\r\n"),
  };
}

function connectSocket(target: EgressLookupResult, port: number): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const socket = connect({ host: target.address, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("Koneksi ke tujuan egress timeout"));
    }, CONNECT_TIMEOUT_MS);
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off("error", onError);
      socket.off("connect", onConnect);
    };
    const onError = (error: Error): void => {
      cleanup();
      socket.destroy();
      reject(error);
    };
    const onConnect = (): void => {
      cleanup();
      resolve(socket);
    };
    socket.once("error", onError);
    socket.once("connect", onConnect);
  });
}

async function connectAnyTarget(
  targets: readonly EgressLookupResult[],
  port: number,
): Promise<Socket> {
  let lastError: Error = new Error("Tujuan egress kosong");
  for (const target of targets) {
    try {
      return await connectSocket(target, port);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }
  throw lastError;
}

function errorLogCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = error.code;
    if (typeof code === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(code)) return code;
  }
  return "error";
}

async function main(): Promise<void> {
  const allowlistFile = process.env["GEMASTIK_EGRESS_ALLOWLIST"];
  const sealFile = process.env["GEMASTIK_EGRESS_SEAL"];
  const pidDir = process.env["GEMASTIK_EGRESS_PIDS"];
  const debug = process.env["GEMASTIK_EGRESS_DEBUG"] === "1";
  const logFile = process.env["GEMASTIK_EGRESS_LOG"] || null;
  const receiverProfile = process.env["GEMASTIK_EGRESS_PROFILE"] === "receiver";
  if (!allowlistFile || !sealFile || !pidDir) {
    denyResponse("proxy_misconfigured");
    process.exitCode = 1;
    return;
  }
  let unregister: (() => void) | null = null;
  let target = "";
  let committed = false;
  const log = (line: string): void => {
    if (debug) appendProxyLog(logFile, line);
  };
  try {
    if (isEgressBlocked(sealFile)) throw new Error("Egress build sudah dicabut");
    const allowlist = loadPreviewEgressAllowlist(allowlistFile, {
      allowActionsWildcard: receiverProfile,
    });
    unregister = registerProxyProcess(pidDir, sealFile);
    process.once("exit", () => {
      unregister?.();
    });
    const { header, rest } = await readProxyHeader(process.stdin);
    const parsed = parseProxyTarget(header);
    target = `${parsed.host}:${String(parsed.port)}`;
    if (isEgressBlocked(sealFile)) throw new Error("Egress build sudah dicabut");
    const resolved = await resolveAllowedEgressTarget({
      host: parsed.host,
      port: parsed.port,
      allowlist,
    });
    if (isEgressBlocked(sealFile)) throw new Error("Egress build sudah dicabut");
    const upstream = await connectAnyTarget(resolved, parsed.port);
    if (isEgressBlocked(sealFile)) {
      upstream.destroy();
      throw new Error("Egress build sudah dicabut");
    }
    const stop = (): void => {
      clearInterval(monitor);
      process.stdin.unpipe(upstream);
      process.stdin.destroy();
      upstream.destroy();
      if (!process.stdout.destroyed) process.stdout.end();
    };
    const monitor = setInterval(() => {
      if (isEgressBlocked(sealFile)) {
        log(`phase=seal target=${target}`);
        stop();
        process.exitCode = 0;
      }
    }, 100);
    process.stdout.on("error", stop);
    process.stdin.on("error", stop);
    upstream.on("error", (upstreamError) => {
      log(`phase=upstream target=${target} code=${errorLogCode(upstreamError)}`);
      stop();
      process.exitCode = 0;
    });
    if (parsed.method === "CONNECT") {
      process.stdout.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    } else {
      upstream.write(`${parsed.rewriteHeader}\r\n\r\n`);
    }
    committed = true;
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
    unregister?.();
    const reason = error instanceof Error ? error.message : "egress_denied";
    const phase = isEgressBlocked(sealFile) ? "seal" : "deny";
    log(`phase=${phase} target=${target === "" ? "?" : target} code=${errorLogCode(error)}`);
    if (committed) {
      if (!process.stdin.destroyed) process.stdin.destroy();
      if (!process.stdout.destroyed) process.stdout.end();
    } else {
      denyResponse(reason);
    }
    process.exitCode = 0;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main();
}
