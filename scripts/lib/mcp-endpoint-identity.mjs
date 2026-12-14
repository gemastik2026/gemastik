const HOST_ALIASES = new Map([
  ["ppid-mcp-server", "127.0.0.1"],
  ["dukcapil-mcp-server", "127.0.0.1"],
  ["dpmptsp-mcp-server", "127.0.0.1"],
  ["localhost", "127.0.0.1"],
  ["host.docker.internal", "127.0.0.1"],
]);

/**
 * Mirror of `private.canonical_mcp_endpoint` in the platform database. The
 * identity keeps scheme, canonical host, port, and path. Query strings and
 * fragments are ignored because an MCP endpoint is defined by origin + path.
 */
export function canonicalMcpEndpoint(endpoint) {
  if (typeof endpoint !== "string" || endpoint.trim() === "") return null;
  const raw = endpoint.trim();
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return raw.toLowerCase().replace(/\/+$/, "");
  }
  const host = HOST_ALIASES.get(parsed.hostname.toLowerCase()) ?? parsed.hostname.toLowerCase();
  const path = parsed.pathname.replace(/\/+$/, "") || "/";
  return `${parsed.protocol.toLowerCase()}//${host}${parsed.port ? `:${parsed.port}` : ""}${path}`;
}

export function sameMcpEndpoint(left, right) {
  return canonicalMcpEndpoint(left) === canonicalMcpEndpoint(right);
}
