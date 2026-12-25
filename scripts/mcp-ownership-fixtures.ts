import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";

function arg(name: string, fallback: string): string {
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

interface CatalogEntry {
  name: string;
  uri: string;
  description: string;
}

function catalog(label: string): CatalogEntry[] {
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
  const skills: CatalogEntry[] = [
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

type CounterKey = keyof typeof counters;

function fixtureServer(label: string, key: CounterKey): McpServer {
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
    (args) => {
      const parsedArgs = z.object({ query: z.string().max(80).optional() }).parse(args);
      counters[key] += 1;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              server: label,
              status: "contoh",
              query: parsedArgs.query ?? null,
            }),
          },
        ],
      };
    },
  );
  return server;
}

function start(port: number, label: string, key: CounterKey) {
  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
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
  };
  const http = createServer((req, res) => {
    void handler(req, res);
  });
  http.listen(port, "0.0.0.0", () => {
    console.log(`fixture ${label} listening on http://0.0.0.0:${String(port)}/mcp`);
  });
  return http;
}

const servers = [start(portA, "A", "a"), start(portB, "B", "b")];

const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM"];
for (const signal of signals) {
  process.on(signal, () => {
    for (const server of servers) server.close();
    process.exit(0);
  });
}
