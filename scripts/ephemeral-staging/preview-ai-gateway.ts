import { connect } from "node:net";
import type { Socket } from "node:net";
import { isRecord, isUnknownArray } from "./util.ts";

export const AI_FRAME_OPEN = 1;
export const AI_FRAME_DATA = 2;
export const AI_FRAME_END = 3;
export const AI_FRAME_CLOSE = 4;
export const AI_FRAME_HEADERS = 5;
export const AI_FRAME_ERROR = 6;
export const AI_MAX_FRAME = 65536;

export interface PreviewAiGatewayConfig {
  channelSocketPath: string;
  sessionId: number;
  generation: number;
  ollamaBaseUrl: string;
  rerankBaseUrl: string;
  mineruBaseUrl: string;
  allowedModels: readonly string[];
  maxBodyBytes: number;
  requestTimeoutMs: number;
  ollamaKeepAlive?: string | undefined;
  closeTimeoutMs?: number | undefined;
}

export interface PreviewAiGateway {
  close(): Promise<void>;
}

interface AiRequestMeta {
  service: "ollama" | "rerank" | "mineru";
  method: string;
  path: string;
  headers: Record<string, string>;
}

interface ConnectionState {
  id: number;
  meta: AiRequestMeta | null;
  body: Buffer[];
  bodyBytes: number;
  rejected: string | null;
  closed: boolean;
  upstream: AbortController | null;
}

const ALLOWED_REQUEST_HEADERS = new Set(["accept", "content-type", "authorization", "x-api-key"]);

function fail(message: string): never {
  throw new Error(message);
}

function frame(type: number, id: number, payload: Buffer): Buffer {
  const result = Buffer.allocUnsafe(9 + payload.length);
  result.writeUInt8(type, 0);
  result.writeUInt32BE(id >>> 0, 1);
  result.writeUInt32BE(payload.length, 5);
  payload.copy(result, 9);
  return result;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function connectWithRetry(socketPath: string, timeoutMs: number): Promise<Socket> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await new Promise<Socket>((resolve, reject) => {
        const socket = connect(socketPath);
        const onError = (error: Error): void => {
          socket.destroy();
          reject(error);
        };
        socket.once("error", onError);
        socket.once("connect", () => {
          socket.off("error", onError);
          resolve(socket);
        });
      });
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(100);
    }
  }
}

function validatePath(meta: AiRequestMeta): string | null {
  if (meta.path.length > 500 || meta.path.startsWith("//") || meta.path.includes("\\")) {
    return "path_invalid";
  }
  if (meta.path.includes("?")) return "query_not_allowed";
  if (meta.service === "ollama") {
    const allowed =
      (meta.method === "GET" && (meta.path === "/api/tags" || meta.path === "/api/version")) ||
      (meta.method === "POST" &&
        ["/api/chat", "/api/generate", "/api/embed", "/api/embeddings", "/api/show"].includes(
          meta.path,
        ));
    return allowed ? null : "endpoint_not_allowed";
  }
  if (meta.service === "rerank") {
    const allowed =
      (meta.method === "POST" && meta.path === "/v1/rerank") ||
      (meta.method === "GET" && meta.path === "/health");
    return allowed ? null : "endpoint_not_allowed";
  }
  const allowed =
    (meta.method === "GET" && meta.path === "/v1/health") ||
    (meta.method === "POST" && meta.path === "/v1/tasks") ||
    (meta.method === "GET" && /^\/v1\/tasks\/[A-Za-z0-9_-]+$/.test(meta.path)) ||
    (meta.method === "PUT" &&
      /^\/v1\/tasks\/[A-Za-z0-9_-]+\/uploads\/[A-Za-z0-9_-]+$/.test(meta.path)) ||
    (meta.method === "GET" && /^\/v1\/files\/[A-Za-z0-9_-]+\/content$/.test(meta.path));
  return allowed ? null : "endpoint_not_allowed";
}

function parseMeta(input: unknown): { meta: AiRequestMeta } | { error: string } {
  if (!isRecord(input)) return { error: "metadata_invalid" };
  const service = input["service"];
  const method = input["method"];
  const requestPath = input["path"];
  if (
    (service !== "ollama" && service !== "rerank" && service !== "mineru") ||
    typeof method !== "string" ||
    !["GET", "POST", "PUT"].includes(method) ||
    typeof requestPath !== "string"
  ) {
    return { error: "metadata_invalid" };
  }
  const headers: Record<string, string> = {};
  if (input["headers"] !== undefined) {
    if (!isRecord(input["headers"])) return { error: "headers_invalid" };
    for (const [key, value] of Object.entries(input["headers"])) {
      const lower = key.toLowerCase();
      if (!ALLOWED_REQUEST_HEADERS.has(lower)) continue;
      if (typeof value !== "string" || value.length > 4096) return { error: "headers_invalid" };
      headers[lower] = value;
    }
  }
  const meta: AiRequestMeta = { service, method, path: requestPath, headers };
  const pathError = validatePath(meta);
  if (pathError !== null) return { error: pathError };
  return { meta };
}

function validateModel(
  meta: AiRequestMeta,
  body: Buffer,
  allowedModels: readonly string[],
): string | null {
  if (meta.method === "POST" && body.length === 0) return "body_required";
  if (body.length === 0) return null;
  if (meta.method === "PUT" && /\/uploads\/[A-Za-z0-9_-]+$/.test(meta.path)) return null;
  const contentType = meta.headers["content-type"] ?? "";
  if (!contentType.includes("application/json")) return "content_type_invalid";
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8")) as unknown;
  } catch {
    return "json_invalid";
  }
  if (!isRecord(parsed)) return "json_invalid";
  const modelValue = parsed["model"] ?? parsed["name"];
  if (typeof modelValue === "string" && !allowedModels.includes(modelValue)) {
    return "model_not_allowed";
  }
  if (meta.service === "ollama" && meta.method === "POST" && typeof modelValue !== "string") {
    return "model_required";
  }
  return null;
}

function isZeroOrNegativeDuration(value: unknown): boolean {
  if (typeof value === "number") return !Number.isFinite(value) || value <= 0;
  if (typeof value !== "string") return true;
  const normalized = value.trim().toLowerCase();
  if (normalized.length === 0) return true;
  if (normalized.startsWith("-")) return true;
  return /^0+(?:\.0+)?(?:ns|us|µs|ms|s|m|h)?$/.test(normalized);
}

function rewriteOllamaRequestBody(
  meta: AiRequestMeta,
  body: Buffer,
  keepAlive: string,
): { body: Buffer } | { error: string } {
  if (
    meta.service !== "ollama" ||
    meta.method !== "POST" ||
    body.length === 0 ||
    !["/api/chat", "/api/generate", "/api/embed", "/api/embeddings"].includes(meta.path)
  ) {
    return { body };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8")) as unknown;
  } catch {
    return { error: "json_invalid" };
  }
  if (!isRecord(parsed)) return { error: "json_invalid" };
  if (Object.hasOwn(parsed, "keep_alive") && isZeroOrNegativeDuration(parsed["keep_alive"])) {
    return { error: "keep_alive_not_allowed" };
  }
  return {
    body: Buffer.from(JSON.stringify({ ...parsed, keep_alive: keepAlive }), "utf8"),
  };
}

function rewriteResponse(
  meta: AiRequestMeta,
  body: Buffer,
  allowedModels: readonly string[],
): Buffer {
  if (meta.service === "ollama" && meta.path === "/api/tags") {
    try {
      const parsed: unknown = JSON.parse(body.toString("utf8")) as unknown;
      if (isRecord(parsed) && isUnknownArray(parsed["models"])) {
        const models = parsed["models"].filter(
          (entry) =>
            isRecord(entry) &&
            typeof entry["name"] === "string" &&
            allowedModels.includes(entry["name"]),
        );
        return Buffer.from(JSON.stringify({ ...parsed, models }), "utf8");
      }
    } catch {
      return body;
    }
  }
  return body;
}

export async function startPreviewAiGateway(
  config: PreviewAiGatewayConfig,
): Promise<PreviewAiGateway> {
  for (const url of [config.ollamaBaseUrl, config.rerankBaseUrl, config.mineruBaseUrl]) {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") {
      fail("URL backend AI host wajib loopback HTTP");
    }
  }
  if (!Number.isSafeInteger(config.sessionId) || !Number.isSafeInteger(config.generation)) {
    fail("Identitas sesi gateway AI tidak valid");
  }
  const ollamaKeepAlive = config.ollamaKeepAlive ?? "30s";
  if (
    typeof ollamaKeepAlive !== "string" ||
    !/^[0-9]+(?:\.[0-9]+)?(?:ns|us|µs|ms|s|m|h)$/.test(ollamaKeepAlive) ||
    isZeroOrNegativeDuration(ollamaKeepAlive)
  ) {
    fail("TTL keep_alive gateway AI harus durasi positif pendek");
  }
  const closeTimeoutMs = config.closeTimeoutMs ?? 5000;
  if (!Number.isFinite(closeTimeoutMs) || closeTimeoutMs <= 0 || closeTimeoutMs > 30_000) {
    fail("Batas waktu penutupan gateway AI tidak valid");
  }
  const channel = await connectWithRetry(config.channelSocketPath, 30_000);
  const connections = new Map<number, ConnectionState>();
  const activeForwards = new Set<Promise<void>>();
  const ownedTaskIds = new Set<string>();
  const ownedFileIds = new Set<string>();
  let pending = Buffer.alloc(0);
  let closed = false;

  const send = (type: number, id: number, payload: Buffer): void => {
    if (closed || channel.destroyed) return;
    channel.write(frame(type, id, payload));
  };

  const closeConnection = (state: ConnectionState, error?: string): void => {
    if (state.closed) return;
    state.closed = true;
    state.upstream?.abort();
    connections.delete(state.id);
    if (error !== undefined) {
      send(AI_FRAME_ERROR, state.id, Buffer.from(JSON.stringify({ error }), "utf8"));
    }
    send(AI_FRAME_CLOSE, state.id, Buffer.alloc(0));
  };

  const registerOwnedIds = (state: ConnectionState, responseBody: Buffer): void => {
    if (state.meta?.service !== "mineru") return;
    try {
      const parsed: unknown = JSON.parse(responseBody.toString("utf8")) as unknown;
      if (!isRecord(parsed)) return;
      const id = state.meta.path.match(/^\/v1\/tasks\/([A-Za-z0-9_-]+)/)?.[1];
      if (typeof parsed["task_id"] === "string") ownedTaskIds.add(parsed["task_id"]);
      if (id) ownedTaskIds.add(id);
      if (typeof parsed["file_id"] === "string") ownedFileIds.add(parsed["file_id"]);
      const files = parsed["files"];
      if (isUnknownArray(files)) {
        for (const item of files) {
          if (isRecord(item) && typeof item["file_id"] === "string") {
            ownedFileIds.add(item["file_id"]);
          }
        }
      }
    } catch {
      void 0;
    }
  };

  const forward = async (state: ConnectionState): Promise<void> => {
    const meta = state.meta;
    if (!meta) return;
    const body = Buffer.concat(state.body);
    const modelError = validateModel(meta, body, config.allowedModels);
    if (modelError !== null) {
      closeConnection(state, modelError);
      return;
    }
    const rewrittenRequest = rewriteOllamaRequestBody(meta, body, ollamaKeepAlive);
    if ("error" in rewrittenRequest) {
      closeConnection(state, rewrittenRequest.error);
      return;
    }
    const forwardBody = rewrittenRequest.body;
    if (meta.service === "mineru") {
      const taskMatch = meta.path.match(/^\/v1\/tasks\/([A-Za-z0-9_-]+)/);
      const fileMatch = meta.path.match(/^\/v1\/files\/([A-Za-z0-9_-]+)\/content$/);
      if (taskMatch?.[1] && !ownedTaskIds.has(taskMatch[1])) {
        closeConnection(state, "task_not_owned");
        return;
      }
      if (fileMatch?.[1] && !ownedFileIds.has(fileMatch[1])) {
        closeConnection(state, "file_not_owned");
        return;
      }
    }
    const base =
      meta.service === "ollama"
        ? config.ollamaBaseUrl
        : meta.service === "rerank"
          ? config.rerankBaseUrl
          : config.mineruBaseUrl;
    const baseUrl = new URL(base);
    const target = new URL(meta.path, baseUrl);
    if (target.origin !== baseUrl.origin) {
      closeConnection(state, "path_invalid");
      return;
    }
    const controller = new AbortController();
    state.upstream = controller;
    const timer = setTimeout(() => {
      controller.abort();
    }, config.requestTimeoutMs);
    timer.unref();
    try {
      const init: RequestInit = {
        method: meta.method,
        headers: meta.headers,
        signal: controller.signal,
        redirect: "manual",
      };
      if (forwardBody.length > 0) {
        const forwardBytes = new Uint8Array(forwardBody.byteLength);
        forwardBytes.set(forwardBody);
        init.body = forwardBytes;
      }
      const response = await fetch(target, init);
      if (state.closed) {
        await response.body?.cancel().catch(() => undefined);
        return;
      }
      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (["connection", "transfer-encoding", "content-length"].includes(lower)) return;
        responseHeaders[lower] = value;
      });
      const contentType = responseHeaders["content-type"] ?? "";
      const needsBuffer =
        (meta.service === "ollama" && meta.path === "/api/tags") ||
        meta.service === "mineru" ||
        contentType.includes("application/json");
      if (!needsBuffer) {
        send(
          AI_FRAME_HEADERS,
          state.id,
          Buffer.from(
            JSON.stringify({ status: response.status, headers: responseHeaders }),
            "utf8",
          ),
        );
        if (response.body !== null) {
          const reader = response.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!connections.has(state.id)) {
              await reader.cancel().catch(() => undefined);
              return;
            }
            if (value.byteLength > 0) {
              send(AI_FRAME_DATA, state.id, Buffer.from(value));
            }
          }
        }
        if (connections.has(state.id)) {
          send(AI_FRAME_END, state.id, Buffer.alloc(0));
          state.closed = true;
          connections.delete(state.id);
        }
        return;
      }
      const payload = Buffer.from(await response.arrayBuffer());
      if (payload.byteLength > 2 * 1024 * 1024) {
        closeConnection(state, "upstream_response_too_large");
        return;
      }
      if (!connections.has(state.id)) return;
      registerOwnedIds(state, payload);
      const rewritten = rewriteResponse(meta, payload, config.allowedModels);
      const finalHeaders = {
        ...responseHeaders,
        "content-length": String(rewritten.length),
      };
      send(
        AI_FRAME_HEADERS,
        state.id,
        Buffer.from(JSON.stringify({ status: response.status, headers: finalHeaders }), "utf8"),
      );
      if (rewritten.length > 0) send(AI_FRAME_DATA, state.id, rewritten);
      send(AI_FRAME_END, state.id, Buffer.alloc(0));
      state.closed = true;
      connections.delete(state.id);
    } catch {
      if (!state.closed) closeConnection(state, "upstream_error");
    } finally {
      clearTimeout(timer);
      if (state.upstream === controller) state.upstream = null;
    }
  };

  const handleFrame = (type: number, id: number, payload: Buffer): void => {
    if (closed) return;
    if (type === AI_FRAME_OPEN) {
      if (connections.has(id)) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload.toString("utf8")) as unknown;
      } catch {
        send(
          AI_FRAME_ERROR,
          id,
          Buffer.from(JSON.stringify({ error: "metadata_invalid" }), "utf8"),
        );
        send(AI_FRAME_CLOSE, id, Buffer.alloc(0));
        return;
      }
      const metadata = parseMeta(parsed);
      const state: ConnectionState = {
        id,
        meta: "meta" in metadata ? metadata.meta : null,
        body: [],
        bodyBytes: 0,
        rejected: "error" in metadata ? metadata.error : null,
        closed: false,
        upstream: null,
      };
      connections.set(id, state);
      if (state.rejected !== null) {
        send(AI_FRAME_ERROR, id, Buffer.from(JSON.stringify({ error: state.rejected }), "utf8"));
        send(AI_FRAME_CLOSE, id, Buffer.alloc(0));
        state.closed = true;
        connections.delete(id);
      }
      return;
    }
    const state = connections.get(id);
    if (!state) return;
    if (type === AI_FRAME_DATA) {
      state.bodyBytes += payload.length;
      if (state.bodyBytes > config.maxBodyBytes) {
        closeConnection(state, "body_too_large");
        return;
      }
      state.body.push(payload);
    } else if (type === AI_FRAME_END) {
      const task = forward(state);
      activeForwards.add(task);
      void task.finally(() => {
        activeForwards.delete(task);
      });
    } else if (type === AI_FRAME_CLOSE) {
      state.closed = true;
      state.upstream?.abort();
      connections.delete(id);
    }
  };

  channel.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 9) {
      const type = pending.readUInt8(0);
      const id = pending.readUInt32BE(1);
      const length = pending.readUInt32BE(5);
      if (length > AI_MAX_FRAME) {
        pending = Buffer.alloc(0);
        break;
      }
      if (pending.length < 9 + length) break;
      const payload = pending.subarray(9, 9 + length);
      pending = pending.subarray(9 + length);
      handleFrame(type, id, payload);
    }
  });
  channel.on("error", () => {
    closed = true;
    for (const state of connections.values()) state.upstream?.abort();
    connections.clear();
  });
  channel.on("close", () => {
    closed = true;
    for (const state of connections.values()) state.upstream?.abort();
    connections.clear();
  });
  return {
    async close() {
      if (closed) {
        await Promise.allSettled([...activeForwards]);
        return;
      }
      closed = true;
      const pendingForwards = [...activeForwards];
      for (const state of connections.values()) {
        state.closed = true;
        state.upstream?.abort();
      }
      connections.clear();
      channel.destroy();
      if (pendingForwards.length > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const outcome = await Promise.race([
            Promise.allSettled(pendingForwards).then(() => "done" as const),
            new Promise<"timeout">((resolve) => {
              timer = setTimeout(() => {
                resolve("timeout");
              }, closeTimeoutMs);
              timer.unref();
            }),
          ]);
          if (outcome === "timeout") {
            throw new Error("Penutupan gateway AI melebihi batas drain");
          }
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      }
    },
  };
}
