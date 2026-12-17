/**
 * Two deterministic MCP fixture servers used by the ownership acceptance run.
 * Each server publishes the same tool name and skill URI but keeps its own
 * call counter, so a cross-server dispatch is observable.
 *
 *   node scripts/mcp-ownership-fixtures.mjs [--port-a 9101] [--port-b 9102]
 *   node scripts/mcp-ownership-fixtures.mjs --explore full
 *
 * The optional profiles mirror docs/uji-eksploratif-multi-mcp-putaran-2.md.
 * Restart with a new profile to change only the remote discovery payload.
 *
 * GET /__counts and POST /__reset expose the counters for the acceptance test.
 */
import { createServer } from "node:http";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

const portA = Number(arg("--port-a", "9101"));
const portB = Number(arg("--port-b", "9102"));
const skillUri = "skill://fixture/shared/SKILL.md";
const profile = arg("--explore", "");
if (
  process.argv.includes("--explore") &&
  !["full", "reduced", "restored", "new-b"].includes(profile)
) {
  throw new Error("Choose --explore full, reduced, restored or new-b");
}

function catalog(label) {
  if (!profile)
    return [{ name: `Fixture ${label}`, uri: skillUri, description: `Layanan fixture ${label}` }];
  const isA = label === "A";
  const desk = isA ? "Melati" : "Kenanga";
  const version = isA
    ? profile === "new-b"
      ? "restored"
      : profile
    : profile === "new-b"
      ? "baru"
      : "awal";
  const skills = [
    {
      name: "Status Loket Uji",
      uri: skillUri,
      description: `Cek status loket ${desk}, katalog ${version}`,
    },
  ];
  if (isA && profile !== "reduced") {
    skills.push({
      name: "Bukti Melati",
      uri: "skill://fixture/bukti/SKILL.md",
      description: "Periksa bukti contoh di loket Melati",
    });
  }
  return skills;
}

const counters = { a: 0, b: 0 };

function fixtureServer(label, key) {
  const server = new McpServer(
    { name: `mcp-fixture-${label}`, version: "1.0.0" },
    { capabilities: { tools: {}, resources: { listChanged: false } } },
  );
  for (const { name, uri, description } of catalog(label)) {
    const instructions = `${name}: gunakan tool fixture.status untuk memeriksa status contoh.`;
    server.registerResource(
      name,
      uri,
      { title: name, description, mimeType: "text/markdown" },
      () => ({
        contents: [{ uri, mimeType: "text/markdown", text: instructions }],
      }),
    );
  }
  server.registerTool(
    "fixture.status",
    {
      title: `Status fixture ${label}`,
      description: `Status contoh dari server ${label}.`,
      inputSchema: z.object({ query: z.string().max(80).optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: {
        "gov.gemastik/skillUri": skillUri,
        "gov.gemastik/operationClass": "read",
        "gov.gemastik/operationRole": "read",
      },
    },
    async ({ query }) => {
      counters[key] += 1;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              server: label,
              status: "contoh",
              query: query ?? null,
            }),
          },
        ],
      };
    },
  );
  return server;
}

function start(port, label, key) {
  const http = createServer(async (req, res) => {
    if (req.url === "/__counts" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(counters));
      return;
    }
    if (req.url === "/__reset" && req.method === "POST") {
      counters[key] = 0;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(counters));
      return;
    }
    if (!req.url?.startsWith("/mcp")) {
      res.writeHead(404).end();
      return;
    }
    const server = fixtureServer(label, key);
    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  http.listen(port, "0.0.0.0", () => {
    console.log(`fixture ${label} listening on http://0.0.0.0:${port}/mcp`);
  });
  return http;
}

const servers = [start(portA, "A", "a"), start(portB, "B", "b")];

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const server of servers) server.close();
    process.exit(0);
  });
}
