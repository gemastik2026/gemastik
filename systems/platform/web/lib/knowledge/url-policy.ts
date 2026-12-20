import { lookup as nodeLookup } from "node:dns/promises";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";
import { fetchWithAgent } from "@/lib/undici-fetch";
import { InputFailure } from "./retry";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TOTAL_TIMEOUT_MS = 15_000;

export type PublicDocument = {
  finalUrl: string;
  contentType: "text/html" | "text/plain";
  bytes: Uint8Array;
};
type DnsAddress = { address: string; family: number };
export type UrlPolicyDependencies = {
  dnsLookup?:
    | ((hostname: string, options: { all: true; verbatim: true }) => Promise<DnsAddress[]>)
    | undefined;
  fetchImpl?: ((url: string, init: RequestInit) => Promise<Response>) | undefined;
  createDispatcher?:
    ((address: string, family: number) => { close(): Promise<void> } | undefined) | undefined;
  externalSignal?: AbortSignal | undefined;
};

export class UrlPolicyError extends InputFailure {}

function urlError(code: string, message: string) {
  return new UrlPolicyError(code, message);
}

function parseHttpUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw urlError("URL_INVALID", "URL sumber tidak valid.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw urlError("URL_PROTOCOL", "URL harus menggunakan HTTP atau HTTPS.");
  if (url.username || url.password)
    throw urlError("URL_CREDENTIALS", "URL tidak boleh memiliki kredensial.");
  return url;
}

function validateAddress(address: string) {
  try {
    const parsed = ipaddr.parse(address);
    if (address === "169.254.169.254" || parsed.range() !== "unicast") throw new Error("blocked");
  } catch {
    throw urlError("URL_PRIVATE_ADDRESS", "Alamat URL tidak diizinkan.");
  }
}

export function createPinnedLookup(address: string, family: number): LookupFunction {
  return (
    _hostname: string,
    options: { all?: boolean | undefined } | number,
    callback: (
      error: NodeJS.ErrnoException | null,
      result: string | DnsAddress[],
      resultFamily?: number,
    ) => void,
  ) => {
    if (typeof options === "object" && options.all) {
      callback(null, [{ address, family }]);
      return;
    }
    callback(null, address, family);
  };
}

function normalizedContentType(value: string | null): PublicDocument["contentType"] {
  const type = value?.split(";", 1)[0]?.trim().toLowerCase();
  if (type === "text/html") return "text/html";
  if (type === "text/plain" || type === "text/markdown") return "text/plain";
  throw urlError("URL_CONTENT_TYPE", "Jenis konten URL tidak didukung.");
}

function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted)
    return Promise.reject(urlError("URL_TIMEOUT", "Permintaan URL melewati batas waktu."));
  return Promise.race([
    operation,
    new Promise<T>((_resolve, reject) => {
      signal.addEventListener(
        "abort",
        () => {
          reject(urlError("URL_TIMEOUT", "Permintaan URL melewati batas waktu."));
        },
        { once: true },
      );
    }),
  ]);
}

async function bodyBytes(response: Response, signal: AbortSignal) {
  const declared = response.headers.get("content-length");
  if (declared && Number(declared) > MAX_BYTES)
    throw urlError("URL_TOO_LARGE", "Ukuran konten URL melebihi batas.");
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal.aborted) throw urlError("URL_TIMEOUT", "Permintaan URL melewati batas waktu.");
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        await reader.cancel();
        throw urlError("URL_TOO_LARGE", "Ukuran konten URL melebihi batas.");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof InputFailure) throw error;
    if (signal.aborted) throw urlError("URL_TIMEOUT", "Permintaan URL melewati batas waktu.");
    throw error;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function fetchPublicDocument(
  rawUrl: string,
  deps: UrlPolicyDependencies = {},
): Promise<PublicDocument> {
  const dnsLookup: NonNullable<UrlPolicyDependencies["dnsLookup"]> = deps.dnsLookup ?? nodeLookup;
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, TOTAL_TIMEOUT_MS);
  deps.externalSignal?.addEventListener(
    "abort",
    () => {
      controller.abort();
    },
    { once: true },
  );
  let current = parseHttpUrl(rawUrl);
  try {
    for (let redirectCount = 0; ; redirectCount += 1) {
      const addresses = await abortable(
        requiredValue_(dnsLookup(current.hostname, { all: true, verbatim: true })),
        controller.signal,
      );
      if (!addresses.length) throw urlError("URL_DNS", "Hostname URL tidak dapat diurai.");
      for (const address of addresses) validateAddress(address.address);
      const pinnedAddress = requiredValue(addresses[0]).address;
      const customDispatcher = deps.createDispatcher?.(
        pinnedAddress,
        requiredValue(addresses[0]).family,
      );
      const dispatcher =
        customDispatcher ??
        new Agent({
          connect: {
            lookup: createPinnedLookup(pinnedAddress, requiredValue(addresses[0]).family),
          },
        });
      try {
        const response = deps.fetchImpl
          ? await deps.fetchImpl(current.toString(), {
              redirect: "manual",
              signal: controller.signal,
            })
          : await fetchWithAgent(
              current,
              { redirect: "manual", signal: controller.signal },
              requireAgentDispatcher(dispatcher),
            );
        if ([301, 302, 303, 307, 308].includes(requiredValue(response).status)) {
          await requiredValue(response)
            .body?.cancel()
            .catch(() => undefined);
          if (redirectCount >= MAX_REDIRECTS)
            throw urlError("URL_REDIRECT_LIMIT", "Terlalu banyak pengalihan URL.");
          const location = requiredValue(response).headers.get("location");
          if (!location) throw urlError("URL_REDIRECT", "Pengalihan URL tidak memiliki lokasi.");
          current = parseHttpUrl(new URL(location, current).toString());
          continue;
        }
        if (requiredValue(response).status < 200 || requiredValue(response).status >= 300)
          throw Object.assign(
            new Error(`URL merespons HTTP ${String(requiredValue(response).status)}.`),
            {
              status: requiredValue(response).status,
              code: "URL_HTTP",
            },
          );
        const contentType = normalizedContentType(
          requiredValue(response).headers.get("content-type"),
        );
        return {
          finalUrl: current.toString(),
          contentType,
          bytes: await bodyBytes(requiredValue_(response), controller.signal),
        };
      } catch (error) {
        if (controller.signal.aborted)
          throw urlError("URL_TIMEOUT", "Permintaan URL melewati batas waktu.");
        throw error;
      } finally {
        await dispatcher.close().catch(() => undefined);
      }
    }
  } finally {
    clearTimeout(timeout);
  }
}

function requireAgentDispatcher(value: { close(): Promise<void> }): Agent {
  if (!(value instanceof Agent)) throw urlError("URL_DISPATCHER", "Dispatcher tidak valid.");
  return value;
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function requiredValue_<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
