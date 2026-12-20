import { lookup as nodeLookup } from "node:dns/promises";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";
import { fetchWithAgent } from "../common/undici-fetch";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TOTAL_TIMEOUT_MS = 15_000;

type DnsAddress = { address: string; family: number };

export type PublicDocument = {
  finalUrl: string;
  contentType: string;
  bytes: Uint8Array;
};

export class PublicUrlError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PublicUrlError";
  }
}

function urlError(code: string, message: string): PublicUrlError {
  return new PublicUrlError(code, message);
}

function parseHttpUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw urlError("URL_INVALID", "URL sumber tidak valid.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw urlError("URL_PROTOCOL", "URL harus menggunakan HTTP atau HTTPS.");
  }
  if (url.username || url.password) {
    throw urlError("URL_CREDENTIALS", "URL tidak boleh memiliki kredensial.");
  }
  return url;
}

function validateAddress(address: string): void {
  try {
    const parsed = ipaddr.parse(address);
    if (address === "169.254.169.254" || parsed.range() !== "unicast") {
      throw new Error("blocked");
    }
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

function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(urlError("URL_TIMEOUT", "Permintaan URL melewati batas waktu."));
  }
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

async function bodyBytes(response: Response, signal: AbortSignal): Promise<Uint8Array> {
  const declared = response.headers.get("content-length");
  if (declared && Number(declared) > MAX_BYTES) {
    throw urlError("URL_TOO_LARGE", "Ukuran konten URL melebihi batas.");
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    if (signal.aborted) {
      throw urlError("URL_TIMEOUT", "Permintaan URL melewati batas waktu.");
    }
    const { done, value } = await abortable(reader.read(), signal);
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw urlError("URL_TOO_LARGE", "Ukuran konten URL melebihi batas.");
    }
    chunks.push(value);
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
  signal?: AbortSignal,
): Promise<PublicDocument> {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, TOTAL_TIMEOUT_MS);
  signal?.addEventListener(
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
        nodeLookup(current.hostname, { all: true, verbatim: true }),
        controller.signal,
      );
      if (!addresses.length) {
        throw urlError("URL_DNS", "Hostname URL tidak dapat diurai.");
      }
      for (const address of addresses) validateAddress(address.address);
      const dispatcher = new Agent({
        connect: {
          lookup: createPinnedLookup(
            requiredValue(addresses[0]).address,
            requiredValue(addresses[0]).family,
          ),
        },
      });
      try {
        const response = await fetchWithAgent(
          current,
          { redirect: "manual", signal: controller.signal },
          dispatcher,
        );
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          await response.body?.cancel().catch(() => undefined);
          if (redirectCount >= MAX_REDIRECTS) {
            throw urlError("URL_REDIRECT_LIMIT", "Terlalu banyak pengalihan URL.");
          }
          const location = response.headers.get("location");
          if (!location) {
            throw urlError("URL_REDIRECT", "Pengalihan URL tidak memiliki lokasi.");
          }
          current = parseHttpUrl(new URL(location, current).toString());
          continue;
        }
        if (response.status < 200 || response.status >= 300) {
          throw Object.assign(new Error(`URL merespons HTTP ${String(response.status)}.`), {
            status: response.status,
            code: "URL_HTTP",
          });
        }
        return {
          finalUrl: current.toString(),
          contentType:
            response.headers.get("content-type")?.split(";", 1)[0]?.trim() ??
            "application/octet-stream",
          bytes: await bodyBytes(response, controller.signal),
        };
      } finally {
        await dispatcher.close().catch(() => undefined);
      }
    }
  } finally {
    clearTimeout(timeout);
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
