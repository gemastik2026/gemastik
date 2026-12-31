import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import { createFetchPreviewGitHubApi, handlePreviewWebhook } from "./preview-github.ts";
import type { PreviewGitHubApi, PreviewWebhookResponse } from "./preview-github.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import { createGitHubTokenProvider } from "./preview-supervisor.ts";

const WEBHOOK_PATH = "/webhooks/github/preview";
const MAX_BODY_BYTES = 1024 * 1024;

export interface PreviewWebhookServerOptions {
  contractFile: string;
  stateRoot: string;
  secret: string;
  api: PreviewGitHubApi;
  now?: (() => Date) | undefined;
}

function writeJsonResponse(
  response: ServerResponse,
  status: number,
  body: Record<string, unknown>,
): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-length": String(Buffer.byteLength(text, "utf8")),
  });
  response.end(text);
}

function headerRecord(request: IncomingMessage): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(request.headers)) {
    if (typeof value === "string") result[key] = value;
    else if (Array.isArray(value)) result[key] = value.join(", ");
  }
  return result;
}

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    request.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      total += buffer.length;
      if (total > MAX_BODY_BYTES) {
        fail(new Error("body-too-large"));
        request.resume();
        return;
      }
      chunks.push(buffer);
    });
    request.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    request.on("error", (error) => {
      fail(error);
    });
  });
}

export function createPreviewWebhookServer(options: PreviewWebhookServerOptions): Server {
  const contract = loadPreviewContract(options.contractFile);
  const queue = new PreviewQueueStore({ stateRoot: options.stateRoot, now: options.now });
  const server = createServer((request, response) => {
    void (async () => {
      const url = request.url ?? "/";
      if (url.split("?")[0] !== WEBHOOK_PATH) {
        writeJsonResponse(response, 404, { accepted: false, error: "not-found" });
        return;
      }
      if (request.method !== "POST") {
        writeJsonResponse(response, 405, { accepted: false, error: "method" });
        return;
      }
      const contentType = request.headers["content-type"];
      if (
        typeof contentType !== "string" ||
        !contentType.toLowerCase().startsWith("application/json")
      ) {
        writeJsonResponse(response, 415, { accepted: false, error: "content-type" });
        return;
      }
      let rawBody: Buffer;
      try {
        rawBody = await readBody(request);
      } catch {
        writeJsonResponse(response, 413, { accepted: false, error: "size" });
        return;
      }
      let result: PreviewWebhookResponse;
      try {
        result = await handlePreviewWebhook(
          { headers: headerRecord(request), rawBody },
          {
            contract,
            queue,
            api: options.api,
            secret: options.secret,
            now: options.now,
          },
        );
      } catch (error) {
        writeJsonResponse(response, 503, {
          accepted: false,
          error: "storage",
          message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
        });
        return;
      }
      writeJsonResponse(response, result.status, result.body);
    })();
  });
  server.on("close", () => {
    queue.close();
  });
  return server;
}

function requireEnv(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${key} wajib diisi`);
  }
  return value;
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value === "") return 19181;
  if (!/^[0-9]{2,5}$/.test(value)) throw new Error("Port webhook preview tidak valid");
  const port = Number.parseInt(value, 10);
  if (port < 1 || port > 65535) throw new Error("Port webhook preview tidak valid");
  return port;
}

async function main(): Promise<void> {
  const stateRoot = requireEnv(process.env, "GEMASTIK_PREVIEW_STATE_ROOT");
  const contractFile = requireEnv(process.env, "GEMASTIK_PREVIEW_CONTRACT");
  const secret = requireEnv(process.env, "GEMASTIK_PREVIEW_WEBHOOK_SECRET");
  if (!path.isAbsolute(stateRoot) || !path.isAbsolute(contractFile)) {
    throw new Error("Path state dan kontrak preview wajib absolut");
  }
  const port = parsePort(process.env["GEMASTIK_PREVIEW_WEBHOOK_PORT"]);
  const api = createFetchPreviewGitHubApi({
    tokenProvider: createGitHubTokenProvider(process.env),
  });
  const server = createPreviewWebhookServer({
    stateRoot,
    contractFile,
    secret,
    api,
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      resolve();
    });
  });
  process.stdout.write(
    `${JSON.stringify({ timestamp: new Date().toISOString(), event: "preview_webhook_listen", host: "127.0.0.1", port })}\n`,
  );
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `[preview-webhook] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
