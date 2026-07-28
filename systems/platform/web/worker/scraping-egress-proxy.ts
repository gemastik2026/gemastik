import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse, type RequestOptions, type Server } from "node:http";
import { connect as netConnect, type Socket } from "node:net";
import { lookup as dnsPromisesLookup } from "node:dns/promises";
import { validateEgressHostname } from "@/lib/web-scraping/egress-policy";
import { scrapingEgressProxyEnv } from "@/lib/env";

type DnsAddress = { address: string; family: number };
type DnsLookup = (hostname: string, opts: { all: true; verbatim: true }) => Promise<DnsAddress[]>;

export type ProxyDependencies = {
  dnsLookup?: DnsLookup;
  createSocket?: (port: number, address: string) => Promise<Socket>;
};

function resolveHostname(hostname: string, deps?: ProxyDependencies): Promise<DnsAddress[]> {
  const lookup = deps?.dnsLookup
    ?? (dnsPromisesLookup as unknown as DnsLookup);
  return lookup(hostname, { all: true, verbatim: true });
}

function connectSocket(port: number, address: string, deps?: ProxyDependencies, timeoutMs = 10_000): Promise<Socket> {
  if (deps?.createSocket) return deps.createSocket(port, address);
  return new Promise((resolve, reject) => {
    const socket = netConnect(port, address);
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => {
      socket.removeListener("error", reject);
      resolve(socket);
    });
    socket.once("error", reject);
    socket.once("timeout", () => {
      socket.destroy();
      reject(new Error("Connect timeout"));
    });
  });
}

export function createProxyServer(deps?: ProxyDependencies): Server {
  const allowedFixtureOrigin = scrapingEgressProxyEnv().FIRECRAWL_TEST_FIXTURE_ORIGIN;
  const server = createServer({
    maxHeaderSize: 64 * 1024,
  });

  server.on("request", (req: IncomingMessage, res: ServerResponse) => {
    void handleHttpRequest(req, res, deps, allowedFixtureOrigin);
  });

  server.on("connect", (req: IncomingMessage, clientSocket: Socket, head: Buffer) => {
    void handleConnectRequest(req, clientSocket, head, deps, allowedFixtureOrigin);
  });

  return server;
}

async function handleHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps?: ProxyDependencies,
  allowedFixtureOrigin?: string,
): Promise<void> {
  try {
    if (!req.url) { res.writeHead(400); res.end(); return; }

    const parsedUrl = new URL(req.url);
    const port = parseInt(parsedUrl.port) || 80;
    const { hostname, pathname, search } = parsedUrl;

    await validateEgressHostname(hostname, deps, allowedFixtureOrigin, port);

    const resolved = await resolveHostname(hostname, deps);
    if (!resolved.length) { res.writeHead(502); res.end(); return; }

    const address = resolved[0].address;
    const path = pathname + search;
    const headers: Record<string, string | string[] | undefined> = {
      ...req.headers,
      host: hostname,
      connection: "close",
    };
    delete headers["proxy-connection"];

    const options: RequestOptions = {
      hostname: address,
      port,
      path,
      method: req.method,
      headers,
    };

    const proxyReq = httpRequest(options, (proxyRes: IncomingMessage) => {
      const responseHeaders = { ...proxyRes.headers };
      delete responseHeaders["transfer-encoding"];
      res.writeHead(proxyRes.statusCode ?? 502, proxyRes.statusMessage, responseHeaders);
      proxyRes.pipe(res);
    });

    proxyReq.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });

    req.pipe(proxyReq);
  } catch {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  }
}

async function handleConnectRequest(
  req: IncomingMessage,
  clientSocket: Socket,
  head: Buffer,
  deps?: ProxyDependencies,
  allowedFixtureOrigin?: string,
): Promise<void> {
  try {
    if (!req.url) { clientSocket.end(); return; }

    const [hostname, portStr] = req.url.split(":");
    const port = parseInt(portStr, 10) || 443;

    await validateEgressHostname(hostname, deps, allowedFixtureOrigin, port);

    const resolved = await resolveHostname(hostname, deps);
    if (!resolved.length) { clientSocket.end(); return; }

    const address = resolved[0].address;
    const upstream = await connectSocket(port, address, deps);

    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");

    if (head.length) upstream.write(head);

    let tunnelBytes = 0;
    const maxTunnelBytes = 104_857_600;
    const idleTimeout = 30_000;

    let idleTimer: NodeJS.Timeout | undefined;

    function resetIdle(): void {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        clientSocket.destroy();
        upstream.destroy();
      }, idleTimeout);
    }

    resetIdle();

    function onClientData(chunk: Buffer): void {
      tunnelBytes += chunk.length;
      if (tunnelBytes > maxTunnelBytes) {
        clientSocket.destroy();
        upstream.destroy();
        return;
      }
      resetIdle();
    }

    function onUpstreamData(chunk: Buffer): void {
      tunnelBytes += chunk.length;
      if (tunnelBytes > maxTunnelBytes) {
        clientSocket.destroy();
        upstream.destroy();
        return;
      }
      resetIdle();
    }

    clientSocket.on("data", onClientData);
    upstream.on("data", onUpstreamData);

    clientSocket.on("error", () => upstream.destroy());
    upstream.on("error", () => clientSocket.destroy());

    clientSocket.on("close", () => {
      if (idleTimer) clearTimeout(idleTimer);
      upstream.destroy();
    });
    upstream.on("close", () => {
      if (idleTimer) clearTimeout(idleTimer);
      clientSocket.destroy();
    });

    clientSocket.pipe(upstream);
    upstream.pipe(clientSocket);
  } catch {
    clientSocket.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = scrapingEgressProxyEnv();

  const server = createProxyServer();

  server.listen(env.SCRAPING_EGRESS_PROXY_PORT, env.SCRAPING_EGRESS_PROXY_HOST, () => {
    console.log(`scraping-egress-proxy listening on ${env.SCRAPING_EGRESS_PROXY_HOST}:${env.SCRAPING_EGRESS_PROXY_PORT}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5_000).unref();
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
