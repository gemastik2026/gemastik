import { fetch as undiciFetch, type Agent } from "undici";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasGetReader(value: unknown): value is { getReader(): unknown } {
  return isRecord(value) && typeof value["getReader"] === "function";
}

function isReader(value: unknown): value is { read(): Promise<unknown>; cancel(): Promise<void> } {
  return (
    isRecord(value) && typeof value["read"] === "function" && typeof value["cancel"] === "function"
  );
}

function isReadResult(value: unknown): value is { done: boolean; value?: unknown } {
  return isRecord(value) && typeof value["done"] === "boolean";
}

function normalizedHeaders(init: RequestInit["headers"]): [string, string][] | undefined {
  if (init === undefined) return undefined;
  const headers = new Headers(init);
  const entries: [string, string][] = [];
  headers.forEach((value, key) => {
    entries.push([key, value]);
  });
  return entries;
}

function normalizedBody(
  body: RequestInit["body"] | undefined,
): string | Uint8Array | null | undefined {
  if (body === undefined || body === null) return body;
  if (typeof body === "string") return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof Uint8Array) return new Uint8Array(body);
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  throw new Error("UNSUPPORTED_REQUEST_BODY");
}

function responseBody(response: unknown): ReadableStream<Uint8Array<ArrayBuffer>> | null {
  if (!isRecord(response)) throw new Error("INVALID_FETCH_RESPONSE");
  const body = response["body"];
  if (body === null || body === undefined) return null;
  if (!hasGetReader(body)) throw new Error("INVALID_FETCH_RESPONSE_BODY");
  const reader = body.getReader();
  if (!isReader(reader)) throw new Error("INVALID_FETCH_RESPONSE_BODY");
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      const result = await reader.read();
      if (!isReadResult(result)) throw new Error("INVALID_FETCH_RESPONSE_BODY");
      if (result.done) {
        controller.close();
        return;
      }
      if (!ArrayBuffer.isView(result.value)) throw new Error("INVALID_FETCH_RESPONSE_BODY");
      controller.enqueue(
        new Uint8Array(
          result.value.buffer,
          result.value.byteOffset,
          result.value.byteLength,
        ).slice(),
      );
    },
    async cancel() {
      await reader.cancel();
    },
  });
}

export async function fetchWithAgent(
  input: string | URL,
  init: RequestInit,
  dispatcher: Agent,
): Promise<Response> {
  const headers = normalizedHeaders(init.headers);
  const body = normalizedBody(init.body);
  const response = await undiciFetch(input instanceof URL ? input.toString() : input, {
    dispatcher,
    redirect: init.redirect ?? "manual",
    ...(init.method !== undefined ? { method: init.method } : {}),
    ...(init.signal !== undefined && init.signal !== null ? { signal: init.signal } : {}),
    ...(headers !== undefined ? { headers } : {}),
    ...(body !== undefined ? { body } : {}),
  });
  const responseHeaders = new Headers();
  response.headers.forEach((value, key) => {
    responseHeaders.append(key, value);
  });
  const stream = responseBody(response);
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  });
}
