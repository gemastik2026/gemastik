import { readFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import type { Server } from "node:https";
import { request as httpRequest } from "node:http";
import type { ClientRequest, IncomingMessage, ServerResponse } from "node:http";
import { TLSSocket } from "node:tls";
import { chmodSync, mkdirSync, unlinkSync } from "node:fs";
import type { Socket } from "node:net";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import type { PreviewContract } from "./preview-contract.ts";
import { authorizePreviewProxyRequest, resolvePreviewRoute } from "./preview-access.ts";
import { PreviewQueueStore } from "./preview-queue.ts";

function fail(message: string): never {
  throw new Error(message);
}

function normalizeHeaders(headers: IncomingMessage["headers"]): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") result[key] = value;
    else if (Array.isArray(value)) result[key] = value.join(", ");
  }
  return result;
}

function parseHostHeader(hostHeader: string | undefined, expectedPort: number): string | null {
  if (typeof hostHeader !== "string") return null;
  const trimmed = hostHeader.trim().toLowerCase();
  if (
    trimmed.includes(",") ||
    trimmed.includes("/") ||
    trimmed.includes(" ") ||
    trimmed.includes("@")
  ) {
    return null;
  }
  const match = /^([a-z0-9.-]+):([0-9]{2,5})$/.exec(trimmed);
  if (!match || match[1] === undefined || match[2] === undefined) return null;
  if (Number.parseInt(match[2], 10) !== expectedPort) return null;
  return match[1];
}

function safeRequestPath(rawUrl: string | undefined): string | null {
  if (typeof rawUrl !== "string") return null;
  if (!rawUrl.startsWith("/") || rawUrl.startsWith("//") || /[\r\n\0]/.test(rawUrl)) return null;
  try {
    const parsed = new URL(rawUrl, "https://preview.localhost");
    if (parsed.origin !== "https://preview.localhost") return null;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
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

function stripCookieDomain(values: string | string[] | undefined): string | string[] | undefined {
  if (values === undefined) return undefined;
  const clean = (value: string): string =>
    value
      .split(";")
      .filter((part) => !/^\s*domain=/i.test(part))
      .join(";");
  return Array.isArray(values) ? values.map(clean) : clean(values);
}

function isActivityPath(requestPath: string): boolean {
  return (
    !requestPath.startsWith("/api/health") &&
    !requestPath.startsWith("/_next/") &&
    requestPath !== "/favicon.ico"
  );
}

interface ConnectionTrack {
  hostname: string;
  sessionId: number;
  generation: number;
  upstreams: Set<ClientRequest>;
}

export interface PreviewProxyServerOptions {
  contractFile?: string | undefined;
  contract?: PreviewContract | undefined;
  stateRoot: string;
  socketPath?: string | undefined;
  tlsCertPem?: string | undefined;
  tlsKeyPem?: string | undefined;
  now?: (() => Date) | undefined;
}

export function createPreviewProxyServer(options: PreviewProxyServerOptions): Server {
  const contract = options.contract ?? loadPreviewContract(options.contractFile ?? "");
  const socketPath = options.socketPath ?? contract.proxy.socketPath;
  const cert = options.tlsCertPem ?? readFileSync(contract.proxy.tlsCertFile, "utf8");
  const key = options.tlsKeyPem ?? readFileSync(contract.proxy.tlsKeyFile, "utf8");
  const queue = new PreviewQueueStore({ stateRoot: options.stateRoot, now: options.now });
  const connections = new Map<Socket, ConnectionTrack>();
  const upstreamAll = new Set<ClientRequest>();
  const server = createHttpsServer(
    { cert, key, requestCert: false, rejectUnauthorized: false },
    (request, response) => {
      const socket = request.socket;
      const hostname = parseHostHeader(request.headers.host, contract.previewPort);
      if (hostname === null) {
        writeText(response, contract.proxy.inactiveStatus, "Hostname tidak valid");
        return;
      }
      const servername = socket instanceof TLSSocket ? socket.servername : undefined;
      if (servername !== hostname) {
        writeText(response, contract.proxy.revokedStatus, "sni_host_mismatch");
        return;
      }
      const requestPath = safeRequestPath(request.url);
      if (requestPath === null) {
        writeText(response, contract.proxy.inactiveStatus, "request_path_invalid");
        return;
      }
      const decision = authorizePreviewProxyRequest({
        queue,
        contract,
        hostname,
        headers: normalizeHeaders(request.headers),
        now: options.now?.(),
      });
      if (decision.action === "respond") {
        writeText(response, decision.status, decision.reason);
        return;
      }
      const track: ConnectionTrack = {
        hostname: decision.hostname,
        sessionId: decision.sessionId,
        generation: decision.generation,
        upstreams: new Set(),
      };
      connections.set(socket, track);
      socket.once("close", () => {
        connections.delete(socket);
        for (const upstream of track.upstreams) upstream.destroy();
        track.upstreams.clear();
      });
      let target: URL;
      try {
        target = new URL(targetForPath(decision.target, requestPath));
      } catch {
        writeText(response, contract.proxy.inactiveStatus, "route_target_invalid");
        return;
      }
      if (target.protocol !== "http:") {
        writeText(response, contract.proxy.revokedStatus, "route_target_invalid");
        return;
      }
      if (isActivityPath(requestPath)) {
        const session = queue.getSession(decision.sessionId);
        if (
          session &&
          session.generation === decision.generation &&
          session.subscriptionKey !== null &&
          session.prNumber !== null
        ) {
          queue.recordUserActivity({
            repositoryId: session.repositoryId,
            prNumber: session.prNumber,
            actorId: session.actorId ?? contract.ownerActorIds[0] ?? 0,
            now: options.now?.() ?? new Date(),
          });
          if (requestPath.includes("/turns") || requestPath.includes("/stream")) {
            queue.recordStreamActivity({
              sessionId: session.id,
              generation: session.generation,
              streamId: `proxy:${requestPath.slice(0, 120)}`,
              now: options.now?.() ?? new Date(),
            });
          }
        }
      }
      const headers: Record<string, string | undefined> = {
        ...decision.headers,
        host: target.host,
      };
      const upstream = httpRequest(
        {
          hostname: target.hostname,
          port: target.port,
          path: `${target.pathname}${target.search}`,
          method: request.method,
          headers,
          timeout: contract.proxy.upstreamTimeoutMs,
        },
        (upstreamResponse) => {
          if (socket.destroyed || response.destroyed) {
            upstreamResponse.destroy();
            return;
          }
          const responseHeaders: Record<string, string | string[] | undefined> = {
            ...upstreamResponse.headers,
            "cache-control": "private, no-store",
          };
          if (upstreamResponse.headers["set-cookie"] !== undefined) {
            responseHeaders["set-cookie"] = stripCookieDomain(
              upstreamResponse.headers["set-cookie"],
            );
          }
          response.writeHead(upstreamResponse.statusCode ?? 502, responseHeaders);
          upstreamResponse.pipe(response);
          upstreamResponse.on("error", () => response.destroy());
        },
      );
      track.upstreams.add(upstream);
      upstreamAll.add(upstream);
      upstream.on("close", () => {
        track.upstreams.delete(upstream);
        upstreamAll.delete(upstream);
      });
      upstream.on("timeout", () => {
        upstream.destroy(new Error("upstream-timeout"));
      });
      upstream.on("error", () => {
        if (!response.headersSent) writeText(response, 502, "upstream_error");
        else response.destroy();
      });
      request.on("aborted", () => upstream.destroy());
      request.pipe(upstream);
    },
  );
  const sweep = setInterval(() => {
    const now = options.now?.() ?? new Date();
    for (const [socket, track] of connections) {
      const resolved = resolvePreviewRoute(queue, contract, track.hostname, now);
      const valid =
        resolved.route !== null &&
        resolved.reason === "ok" &&
        resolved.route.sessionId === track.sessionId &&
        resolved.route.generation === track.generation;
      if (!valid) {
        for (const upstream of track.upstreams) upstream.destroy();
        track.upstreams.clear();
        socket.destroy();
        connections.delete(socket);
      }
    }
  }, contract.proxy.revocationSweepMs);
  sweep.unref();
  server.on("listening", () => {
    try {
      mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o750 });
      chmodSync(path.dirname(socketPath), 0o750);
      chmodSync(socketPath, 0o660);
    } catch {
      void 0;
    }
  });
  server.on("close", () => {
    clearInterval(sweep);
    for (const upstream of upstreamAll) upstream.destroy();
    upstreamAll.clear();
    for (const socket of connections.keys()) socket.destroy();
    connections.clear();
    try {
      unlinkSync(socketPath);
    } catch {
      void 0;
    }
    queue.close();
  });
  return server;
}

function targetForPath(target: string, requestPath: string): string {
  const base = new URL(target);
  return `${base.origin}${requestPath}`;
}

function requireEnv(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (typeof value !== "string" || value.length === 0) fail(`${key} wajib diisi`);
  return value;
}

async function main(): Promise<void> {
  const stateRoot = requireEnv(process.env, "GEMASTIK_PREVIEW_STATE_ROOT");
  const contractFile = requireEnv(process.env, "GEMASTIK_PREVIEW_CONTRACT");
  if (!path.isAbsolute(stateRoot) || !path.isAbsolute(contractFile)) {
    fail("Path konfigurasi proxy preview wajib absolut");
  }
  const contract = loadPreviewContract(contractFile);
  mkdirSync(path.dirname(contract.proxy.socketPath), { recursive: true, mode: 0o750 });
  try {
    unlinkSync(contract.proxy.socketPath);
  } catch {
    void 0;
  }
  const server = createPreviewProxyServer({
    contract,
    stateRoot,
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(contract.proxy.socketPath, () => {
      resolve();
    });
  });
  process.stdout.write(
    `${JSON.stringify({ timestamp: new Date().toISOString(), event: "preview_proxy_listen", socket: contract.proxy.socketPath })}\n`,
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
