const HOST_ALIASES = new Map<string, string>([
  ["ppid-mcp-server", "127.0.0.1"],
  ["dukcapil-mcp-server", "127.0.0.1"],
  ["dpmptsp-mcp-server", "127.0.0.1"],
  ["localhost", "127.0.0.1"],
  ["host.docker.internal", "127.0.0.1"],
]);

export function canonicalMcpEndpoint(endpoint: unknown): string | null {
  if (typeof endpoint !== "string" || endpoint.trim() === "") return null;
  const raw = endpoint.trim();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return raw.toLowerCase().replace(/\/+$/, "");
  }
  const host = HOST_ALIASES.get(parsed.hostname.toLowerCase()) ?? parsed.hostname.toLowerCase();
  const path = parsed.pathname.replace(/\/+$/, "") || "/";
  return `${parsed.protocol.toLowerCase()}//${host}${parsed.port ? `:${parsed.port}` : ""}${path}`;
}
