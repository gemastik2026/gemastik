import { writeSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

function portFrom(flag: string, envName: string): number {
  const index = process.argv.indexOf(flag);
  const raw = index >= 0 ? process.argv[index + 1] : process.env[envName];
  if (raw === undefined || raw === "") {
    throw new Error(`Missing ${flag} or ${envName}`);
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid port ${raw} for ${flag}/${envName}`);
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Port out of range for ${flag}/${envName}: ${raw}`);
  }
  return port;
}

const portA = portFrom("--port-a", "MCP_FIXTURE_PORT_A");
const portB = portFrom("--port-b", "MCP_FIXTURE_PORT_B");
if (portA === portB) throw new Error("Fixture ports must differ");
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

async function start(port: number, label: string, key: CounterKey): Promise<Server> {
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
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      http.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      http.off("error", onError);
      console.log(`fixture ${label} listening on http://0.0.0.0:${String(port)}/mcp`);
      resolve();
    };
    http.once("error", onError);
    http.once("listening", onListening);
    http.listen(port, "0.0.0.0");
  });
  return http;
}

function errorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = error.code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

const servers: Server[] = [];
try {
  for (const target of [
    { port: portA, label: "A", key: "a" as const },
    { port: portB, label: "B", key: "b" as const },
  ]) {
    servers.push(await start(target.port, target.label, target.key));
  }
} catch (error) {
  for (const server of servers) server.close();
  const code = errorCode(error);
  const payload = JSON.stringify({
    code,
    message: error instanceof Error ? error.message : String(error),
    ports: [portA, portB],
  });
  writeSync(2, `FIXTURE_BIND_ERROR ${payload}\n`);
  process.exitCode = 1;
}

const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM"];
for (const signal of signals) {
  process.on(signal, () => {
    for (const server of servers) server.close();
    process.exit(0);
  });
}
