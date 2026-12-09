import { createHash } from "node:crypto";
import type { LookupFunction } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import { InputFailure } from "@/lib/knowledge/retry";
import { assertUrlAllowed, canonicalizeUrl } from "@/lib/web-scraping/url-policy";
import type { UrlScopePolicy, UrlSecurityDependencies } from "@/lib/web-scraping/url-policy";

export type MediaMimeType =
  | "application/pdf"
  | "image/png"
  | "image/jpeg"
  | "image/webp"
  | "text/plain"
  | "text/markdown"
  | "text/x-markdown"
  | "text/html"
  | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  | "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export const SUPPORTED_PUBLIC_DOCUMENT_MEDIA_TYPES: readonly MediaMimeType[] = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "text/html",
];

export type AcquiredAsset = {
  kind: "asset";
  sourceUrl: string;
  finalUrl: string;
  publicationDate: string | null;
  mediaType: MediaMimeType;
  bytes: Uint8Array;
  rawChecksum: string;
};

export type FetchAssetInput = {
  url: string;
  policy: UrlScopePolicy;
  maxBytes: number;
  enabledTypes: string[];
  parentPublicationDate?: Date;
};

export type AssetDependencies = UrlSecurityDependencies & {
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
};

class AssetError extends InputFailure {}

function isMediaMimeType(value: string): value is MediaMimeType {
  return Object.hasOwn(magic, value);
}

function assetError(code: string, message: string) {
  return new AssetError(code, message);
}

function createPinnedDispatcher(address: string, family: number) {
  const lookup: LookupFunction = (
    _hostname: string,
    options: { all?: boolean } | number,
    callback: (
      error: NodeJS.ErrnoException | null,
      result: string | Array<{ address: string; family: number }>,
      resultFamily?: number,
    ) => void,
  ) => {
    if (typeof options === "object" && options.all) {
      callback(null, [{ address, family }]);
      return;
    }
    callback(null, address, family);
  };
  return new Agent({ connect: { lookup } });
}

const magic: Record<MediaMimeType, (bytes: Uint8Array) => boolean> = {
  "application/pdf": (bytes) => new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-",
  "text/plain": utf8,
  "text/markdown": utf8,
  "text/x-markdown": utf8,
  "text/html": utf8,
  "image/png": (bytes) =>
    Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from("89504e470d0a1a0a", "hex")),
  "image/jpeg": (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8,
  "image/webp": (bytes) =>
    new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF" &&
    new TextDecoder().decode(bytes.subarray(8, 12)) === "WEBP",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": office,
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": office,
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": office,
};

function office(bytes: Uint8Array) {
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function utf8(bytes: Uint8Array) {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

const TOTAL_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 3;
export const MAX_PUBLIC_DOCUMENT_BYTES = 10_485_760;

/** Reads `aborted` behind a function boundary so the check is not elided by
 * control-flow narrowing when an await may have triggered the abort. */
function throwIfAborted(signal: AbortSignal, code: string, message: string): void {
  if (signal.aborted) throw assetError(code, message);
}

export async function fetchPublicDocumentBytes(
  input: { url: string; maxBytes?: number },
  dependencies: AssetDependencies = {},
): Promise<Uint8Array> {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, TOTAL_TIMEOUT_MS);
  try {
    const maxBytes = input.maxBytes ?? MAX_PUBLIC_DOCUMENT_BYTES;
    const { addresses } = await assertUrlAllowed(
      input.url,
      {
        allowedDomains: [new URL(input.url).hostname],
        includePaths: [],
        excludePaths: [],
      },
      dependencies,
    );
    if (!addresses.length) throw assetError("URL_DNS", "Hostname dokumen tidak dapat diurai.");
    const pinnedAddress = addresses[0];
    const dispatcher = createPinnedDispatcher(pinnedAddress.address, pinnedAddress.family);
    try {
      const fetchFn =
        dependencies.fetchImpl ??
        (undiciFetch as unknown as (url: string, init: RequestInit) => Promise<Response>);
      let currentUrl = canonicalizeUrl(input.url);
      for (let redirects = 0; ; redirects++) {
        if (controller.signal.aborted)
          throw assetError("ASSET_TIMEOUT", "Unduhan dokumen melewati batas waktu.");
        const response = await fetchFn(currentUrl, {
          redirect: "manual",
          signal: controller.signal,
          ...(dependencies.fetchImpl ? {} : { dispatcher: dispatcher }),
        });
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          await response.body?.cancel().catch(() => undefined);
          if (redirects >= MAX_REDIRECTS)
            throw assetError("ASSET_REDIRECT_LIMIT", "Terlalu banyak pengalihan dokumen.");
          const location = response.headers.get("location");
          if (!location)
            throw assetError("ASSET_REDIRECT", "Pengalihan dokumen tidak memiliki lokasi.");
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }
        if (response.status < 200 || response.status >= 300) {
          throw Object.assign(new Error(`Dokumen merespons HTTP ${String(response.status)}.`), {
            status: response.status,
            code: "ASSET_HTTP",
          });
        }
        const reader = response.body?.getReader();
        if (!reader) return new Uint8Array();
        const chunks: Uint8Array[] = [];
        let total = 0;
        for (;;) {
          throwIfAborted(
            controller.signal,
            "ASSET_TIMEOUT",
            "Unduhan dokumen melewati batas waktu.",
          );
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw assetError("ASSET_TOO_LARGE", "Ukuran dokumen melebihi batas.");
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
    } finally {
      await dispatcher.close().catch(() => undefined);
    }
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchOriginalAsset(
  input: FetchAssetInput,
  dependencies: AssetDependencies = {},
): Promise<AcquiredAsset> {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, TOTAL_TIMEOUT_MS);

  try {
    const { url: rawUrl, policy, maxBytes, enabledTypes, parentPublicationDate } = input;
    let currentUrl = canonicalizeUrl(rawUrl);
    let lastModified: string | null = null;
    let finalContentType: string | null = null;
    let responseBody: Uint8Array | null = null;
    let redirectCount = 0;

    for (;;) {
      const { addresses } = await assertUrlAllowed(currentUrl, policy, dependencies);
      if (!addresses.length) {
        throw assetError("URL_DNS", "Hostname asset tidak dapat diurai.");
      }
      const pinnedAddress = addresses[0];
      const dispatcher = createPinnedDispatcher(pinnedAddress.address, pinnedAddress.family);

      try {
        const fetchFn =
          dependencies.fetchImpl ??
          (undiciFetch as unknown as (url: string, init: RequestInit) => Promise<Response>);
        let response: Response;
        try {
          response = await fetchFn(currentUrl, {
            redirect: "manual",
            signal: controller.signal,
            ...(dependencies.fetchImpl ? {} : { dispatcher: dispatcher }),
          });
        } catch (err) {
          if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
            throw assetError("ASSET_TIMEOUT", "Permintaan asset melewati batas waktu.");
          }
          throw err;
        }

        if ([301, 302, 303, 307, 308].includes(response.status)) {
          await response.body?.cancel().catch(() => undefined);
          if (redirectCount >= MAX_REDIRECTS) {
            throw assetError("ASSET_REDIRECT_LIMIT", "Terlalu banyak pengalihan asset.");
          }
          const location = response.headers.get("location");
          if (!location) {
            throw assetError("ASSET_REDIRECT", "Pengalihan asset tidak memiliki lokasi.");
          }
          currentUrl = new URL(location, currentUrl).toString();
          redirectCount++;
          continue;
        }

        if (response.status < 200 || response.status >= 300) {
          throw Object.assign(new Error(`Asset merespons HTTP ${String(response.status)}.`), {
            status: response.status,
            code: "ASSET_HTTP",
          });
        }

        const contentType = (response.headers.get("content-type") ?? "")
          .split(";", 1)[0]
          .trim()
          .toLowerCase();
        const typeMatched = enabledTypes.some((t) => contentType.includes(t));
        if (!typeMatched) {
          throw assetError("ASSET_TYPE_DISABLED", `Tipe asset ${contentType} tidak diizinkan.`);
        }

        lastModified = response.headers.get("last-modified");
        finalContentType = contentType;

        const reader = response.body?.getReader();
        if (!reader) {
          responseBody = new Uint8Array();
          break;
        }
        const chunks: Uint8Array[] = [];
        let total = 0;
        for (;;) {
          throwIfAborted(
            controller.signal,
            "ASSET_TIMEOUT",
            "Permintaan asset melewati batas waktu.",
          );
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw assetError("ASSET_TOO_LARGE", "Ukuran asset melebihi batas.");
          }
          chunks.push(value);
        }
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        responseBody = bytes;
        break;
      } finally {
        await dispatcher.close().catch(() => undefined);
      }
    }

    if (!finalContentType) {
      throw assetError("ASSET_FETCH_FAILED", "Gagal mengambil asset.");
    }

    if (!isMediaMimeType(finalContentType)) {
      throw assetError("ASSET_TYPE_DISABLED", `Tipe konten ${finalContentType} tidak didukung.`);
    }
    const magicChecker = magic[finalContentType];
    if (!magicChecker(responseBody)) {
      throw assetError(
        "ASSET_MAGIC_INVALID",
        "Bytemagic asset tidak cocok dengan tipe konten yang dideklarasikan.",
      );
    }

    let publicationDate: string | null = null;
    if (parentPublicationDate) {
      publicationDate = parentPublicationDate.toISOString();
    } else if (lastModified) {
      const parsed = new Date(lastModified);
      if (!isNaN(parsed.getTime()) && parsed.getTime() <= Date.now()) {
        publicationDate = parsed.toISOString();
      }
    }

    const rawChecksum = createHash("sha256").update(Buffer.from(responseBody)).digest("hex");

    return {
      kind: "asset",
      sourceUrl: canonicalizeUrl(rawUrl),
      finalUrl: currentUrl,
      publicationDate,
      mediaType: finalContentType,
      bytes: responseBody,
      rawChecksum,
    };
  } finally {
    clearTimeout(timeout);
  }
}
