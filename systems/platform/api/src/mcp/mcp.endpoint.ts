import { lookup as nodeLookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";
import { fetchWithAgent } from "../common/undici-fetch";

type DnsAddress = { address: string; family: number };
export type DnsLookup = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<DnsAddress[]>;

export type McpEndpointOptions = {
  nodeEnv: string | undefined;
  referenceAdapter: boolean;
  timeoutMs?: number | undefined;
  dnsLookup?: DnsLookup | undefined;
  allowAggregateDevelopment?: boolean | undefined;
  internalAllowedEndpoints?: readonly string[] | undefined;
};

export class McpEndpointError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

function internalAllowedEndpointsFromEnv(): string[] {
  const raw = process.env["MCP_INTERNAL_ALLOWED_ENDPOINTS"] ?? "";
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function mcpEndpointOptions(
  referenceAdapter: boolean,
  timeoutMs?: number,
): McpEndpointOptions {
  return {
    nodeEnv: process.env["NODE_ENV"],
    referenceAdapter,
    timeoutMs,
    allowAggregateDevelopment:
      process.env["NODE_ENV"] === "development" &&
      process.env["PLATFORM_MCP_AGGREGATE_DEV"] === "true",
    internalAllowedEndpoints: internalAllowedEndpointsFromEnv(),
  };
}

const fail = (code: string, message: string): never => {
  throw new McpEndpointError(code, message);
};

function allowedAddress(address: string) {
  try {
    return address !== "169.254.169.254" && ipaddr.parse(address).range() === "unicast";
  } catch {
    return false;
  }
}

function internalAllowedAddress(address: string) {
  try {
    const parsed = ipaddr.parse(address);
    const range = parsed.range();
    return address !== "169.254.169.254" && (range === "private" || range === "uniqueLocal");
  } catch {
    return false;
  }
}

function internalAllowlistEntry(raw: string): URL | null {
  let candidate: URL;
  try {
    candidate = new URL(raw);
  } catch {
    return null;
  }
  if (candidate.username || candidate.password || candidate.hash || candidate.search) return null;
  if (candidate.protocol !== "http:" && candidate.protocol !== "https:") return null;
  if (candidate.pathname !== "/mcp") return null;
  if (
    candidate.hostname === "localhost" ||
    candidate.hostname === "127.0.0.1" ||
    candidate.hostname === "::1" ||
    candidate.hostname === "169.254.169.254" ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(candidate.hostname)
  ) {
    return null;
  }
  if (!candidate.port) return null;
  return candidate;
}

function isInternalAllowedEndpoint(endpoint: URL, allowed: readonly string[] | undefined) {
  for (const raw of allowed ?? []) {
    const candidate = internalAllowlistEntry(raw);
    if (candidate !== null && endpoint.href === candidate.href) return true;
  }
  return false;
}

async function resolve(lookup: DnsLookup | undefined, hostname: string, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const resolver: DnsLookup = lookup ?? nodeLookup;
    return await Promise.race([
      resolver(hostname, { all: true, verbatim: true }),
      new Promise<DnsAddress[]>((_, reject) => {
        timer = setTimeout(() => {
          reject(new McpEndpointError("MCP_DNS_TIMEOUT", "MCP endpoint DNS lookup timed out"));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type PreparedMcpEndpoint = {
  endpoint: URL;
  fetch: typeof fetch;
  close: () => Promise<void>;
};

export async function prepareMcpEndpoint(
  raw: string,
  options: McpEndpointOptions,
): Promise<PreparedMcpEndpoint> {
  let endpoint: URL;
  try {
    endpoint = new URL(raw);
  } catch {
    return fail("MCP_URL_INVALID", "MCP endpoint is invalid");
  }
  if (endpoint.username || endpoint.password) {
    return fail("MCP_URL_CREDENTIALS", "MCP endpoints cannot include URL credentials");
  }
  if (endpoint.hash) {
    return fail("MCP_URL_FRAGMENT", "MCP endpoints cannot include fragments");
  }
  const internalAllowed = isInternalAllowedEndpoint(endpoint, options.internalAllowedEndpoints);
  const devReference =
    options.nodeEnv === "development" &&
    options.referenceAdapter &&
    endpoint.protocol === "http:" &&
    endpoint.hostname === "127.0.0.1";
  const aggregateDevelopment =
    options.nodeEnv === "development" &&
    options.allowAggregateDevelopment === true &&
    endpoint.protocol === "http:" &&
    endpoint.pathname === "/mcp" &&
    ((endpoint.hostname === "ppid-mcp-server" && endpoint.port === "8001") ||
      (endpoint.hostname === "dukcapil-mcp-server" && endpoint.port === "8101") ||
      (endpoint.hostname === "dpmptsp-mcp-server" && endpoint.port === "8201") ||
      endpoint.hostname === "host.docker.internal");
  if (
    !devReference &&
    !aggregateDevelopment &&
    !internalAllowed &&
    endpoint.protocol !== "https:"
  ) {
    return fail("MCP_LOOPBACK_FORBIDDEN", "Only HTTPS MCP endpoints are allowed");
  }
  if (!devReference && !aggregateDevelopment && !internalAllowed && endpoint.port) {
    return fail("MCP_PORT_FORBIDDEN", "MCP endpoint port is not allowed");
  }
  if (
    !devReference &&
    !internalAllowed &&
    (endpoint.hostname === "127.0.0.1" || endpoint.hostname === "localhost")
  ) {
    return fail("MCP_LOOPBACK_FORBIDDEN", "Loopback MCP endpoint is not allowed");
  }
  const addresses = devReference
    ? [{ address: "127.0.0.1", family: 4 }]
    : await resolve(options.dnsLookup, endpoint.hostname, options.timeoutMs ?? 10_000).catch(
        (error: unknown) => {
          if (error instanceof McpEndpointError) throw error;
          return fail("MCP_DNS", "MCP endpoint hostname could not be resolved");
        },
      );
  if (
    !addresses.length ||
    (internalAllowed && addresses.some((address) => !internalAllowedAddress(address.address))) ||
    (!devReference &&
      !aggregateDevelopment &&
      !internalAllowed &&
      addresses.some((address) => !allowedAddress(address.address)))
  ) {
    return fail("MCP_PRIVATE_ADDRESS", "MCP endpoint resolves to a blocked address");
  }
  const pinned = addresses[0];
  if (!pinned) throw new Error("Missing pinned");
  const dispatcher = new Agent({
    connect: {
      lookup: (_host, opts, callback) => {
        const cb = typeof opts === "function" ? opts : callback;
        const optionsValue = typeof opts === "object" ? opts : {};
        if (optionsValue.all) {
          cb(null, [{ address: pinned.address, family: pinned.family }]);
        } else {
          cb(null, pinned.address, pinned.family);
        }
      },
    },
  });
  const pinnedFetch: typeof fetch = async (input, init) => {
    const requestUrl = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
    );
    if (
      requestUrl.protocol !== endpoint.protocol ||
      requestUrl.hostname !== endpoint.hostname ||
      requestUrl.port !== endpoint.port
    ) {
      return fail("MCP_REDIRECT_FORBIDDEN", "MCP transport left the approved endpoint");
    }
    const response = await fetchWithAgent(
      requestUrl,
      { ...(init ?? {}), redirect: "manual" },
      dispatcher,
    );
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      return fail("MCP_REDIRECT_FORBIDDEN", "MCP endpoint redirects are forbidden");
    }
    return response;
  };
  return { endpoint, fetch: pinnedFetch, close: () => dispatcher.close() };
}

export async function validateMcpEndpoint(raw: string, options: McpEndpointOptions): Promise<URL> {
  const prepared = await prepareMcpEndpoint(raw, options);
  await prepared.close();
  return prepared.endpoint;
}
