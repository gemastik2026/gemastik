import type {
  FirecrawlCrawlInput,
  FirecrawlDiscovery,
  FirecrawlDocument,
  FirecrawlJobPage,
  FirecrawlMapInput,
  FirecrawlScrapeInput,
} from "./contracts";
import {
  firecrawlJobPageResponseSchema,
  firecrawlJobStartResponseSchema,
  firecrawlMapResponseSchema,
  firecrawlScrapeResponseSchema,
} from "./contracts";
import { isPpidDownloadAssetUrl } from "@/lib/web-scraping/document-scope";

const CRAWLER_HEADERS = { "User-Agent": "GemastikPublicKnowledgeBot/1.0" } as const;
const FIRECRAWL_DOMAIN_CONCURRENCY = 2;
const FIRECRAWL_DOMAIN_DELAY_SECONDS = 1;
const FIRECRAWL_RESPONSE_BYTE_LIMIT = 1_048_576;

const METADATA_ALLOWLIST = [
  "title",
  "description",
  "language",
  "statusCode",
  "contentType",
  "publishedTime",
  "modifiedTime",
  "canonicalURL",
  "url",
] as const;

function reduceMetadata(raw: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of METADATA_ALLOWLIST) {
    if (raw[key] !== undefined) result[key] = raw[key];
  }
  return result;
}

function screenshotFormat(mode: "viewport" | "fullPage"): {
  type: "viewport" | "fullPage";
  fullPage: boolean;
} {
  return { type: mode, fullPage: mode === "fullPage" };
}

function buildScrapeFormats(input: FirecrawlScrapeInput): unknown[] {
  const formats: unknown[] = ["markdown"];
  let screenshotAdded = false;
  for (const format of input.formats) {
    if (format === "markdown") continue;
    if (format === "screenshot") {
      if (input.screenshot !== "none") {
        formats.push(screenshotFormat(input.screenshot));
        screenshotAdded = true;
      }
      continue;
    }
    formats.push(format);
  }
  if (input.screenshot !== "none" && !screenshotAdded) {
    formats.push(screenshotFormat(input.screenshot));
  }
  return formats;
}

function buildScrapeOptions(input: FirecrawlScrapeInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    formats: buildScrapeFormats(input),
    onlyMainContent: input.onlyMainContent,
    includeTags: input.includeTags,
    excludeTags: input.excludeTags,
    waitFor: input.waitFor,
    timeout: input.timeout,
    mobile: input.mobile,
    blockAds: input.blockAds,
    headers: { ...CRAWLER_HEADERS },
  };
  if (input.attributes.length > 0) {
    payload.attributes = input.attributes;
  }
  return payload;
}

export class FirecrawlError extends Error {
  readonly retryable: boolean;
  readonly code: string;
  constructor(code: string, retryable: boolean, message?: string) {
    super(message ?? "Firecrawl API error.");
    this.name = "FirecrawlError";
    this.code = code;
    this.retryable = retryable;
  }
}

type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;

export class FirecrawlClient {
  constructor(
    private options: {
      baseUrl: string;
      fetchImpl?: FetchImpl;
    },
  ) {}

  private get fetch(): FetchImpl {
    return this.options.fetchImpl ?? globalThis.fetch;
  }

  private async request(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
    }, 30_000);
    const combined =
      (AbortSignal as { any?: (signals: AbortSignal[]) => AbortSignal }).any?.([
        signal,
        controller.signal,
      ]) ?? signal;
    try {
      const response = await this.fetch(`${this.options.baseUrl}/v2${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: combined,
        redirect: "error",
      });
      return response;
    } catch (error) {
      if (error instanceof FirecrawlError) throw error;
      if (error instanceof Error && error.name === "AbortError") {
        throw new FirecrawlError(
          "FIRECRAWL_UNAVAILABLE",
          true,
          "Permintaan Firecrawl melewati batas waktu.",
        );
      }
      throw new FirecrawlError("FIRECRAWL_UNAVAILABLE", true, "Koneksi Firecrawl gagal.");
    } finally {
      clearTimeout(timeout);
    }
  }

  private async parseJson<T>(response: Response, schema: { parse(data: unknown): T }): Promise<T> {
    if (response.status === 429 || response.status >= 500) {
      throw new FirecrawlError(
        "FIRECRAWL_UNAVAILABLE",
        true,
        `Firecrawl merespons ${String(response.status)}.`,
      );
    }
    if (response.status >= 400) {
      throw new FirecrawlError(
        "FIRECRAWL_REJECTED",
        false,
        `Firecrawl menolak permintaan (${String(response.status)}).`,
      );
    }
    let text: string;
    try {
      text = await response.text();
      if (text.length > FIRECRAWL_RESPONSE_BYTE_LIMIT) {
        throw new FirecrawlError("FIRECRAWL_CONTRACT", false, "Respons Firecrawl terlalu besar.");
      }
    } catch (error) {
      if (error instanceof FirecrawlError) throw error;
      throw new FirecrawlError("FIRECRAWL_UNAVAILABLE", true, "Gagal membaca respons Firecrawl.");
    }
    try {
      const parsed: unknown = JSON.parse(text);
      const result = schema.parse(parsed);
      return result;
    } catch {
      throw new FirecrawlError(
        "FIRECRAWL_CONTRACT",
        false,
        "Respons Firecrawl tidak sesuai kontrak.",
      );
    }
  }

  private normalizeDocument(data: {
    markdown: string;
    html?: string | null;
    rawHtml?: string | null;
    links?: string[];
    images?: string[];
    screenshot?: string | null;
    attributes?: Array<Record<string, string>>;
    metadata: Record<string, unknown> & {
      sourceURL?: string;
      url?: string;
      title?: string | null;
    };
  }): FirecrawlDocument {
    let publicationDate: string | null = null;
    const meta = data.metadata;
    for (const key of ["publishedTime", "date"] as const) {
      const value = meta[key];
      if (typeof value === "string") {
        const parsed = new Date(value);
        if (!isNaN(parsed.getTime()) && parsed.getTime() <= Date.now()) {
          publicationDate = parsed.toISOString();
          break;
        }
      }
    }
    return {
      sourceUrl: meta.sourceURL ?? meta.url ?? "",
      finalUrl: meta.url ?? meta.sourceURL ?? "",
      title: meta.title ?? null,
      publicationDate,
      markdown: data.markdown,
      html: data.html ?? null,
      rawHtml: data.rawHtml ?? null,
      links: data.links ?? [],
      images: data.images ?? [],
      screenshot: data.screenshot ?? null,
      attributes: data.attributes ?? [],
      metadata: reduceMetadata(meta),
    };
  }

  async scrape(input: FirecrawlScrapeInput, signal: AbortSignal): Promise<FirecrawlDocument> {
    if (isPpidDownloadAssetUrl(input.url)) {
      throw new FirecrawlError(
        "FIRECRAWL_BINARY_URL",
        false,
        "URL dokumen harus diteruskan ke MinerU, bukan diproses Firecrawl.",
      );
    }
    const payload = {
      url: input.url,
      ...buildScrapeOptions(input),
    };
    const response = await this.request("/scrape", payload, signal);
    const result = await this.parseJson(response, firecrawlScrapeResponseSchema);
    return this.normalizeDocument(result.data);
  }

  async map(input: FirecrawlMapInput, signal: AbortSignal): Promise<FirecrawlDiscovery[]> {
    if (isPpidDownloadAssetUrl(input.url)) {
      throw new FirecrawlError(
        "FIRECRAWL_BINARY_URL",
        false,
        "URL dokumen harus diteruskan ke MinerU, bukan diproses Firecrawl.",
      );
    }
    const payload: Record<string, unknown> = {
      url: input.url,
      sitemap: input.sitemap,
      includeSubdomains: input.includeSubdomains,
      limit: input.limit,
      timeout: input.timeout,
      ignoreRobotsTxt: false,
      delay: FIRECRAWL_DOMAIN_DELAY_SECONDS,
      headers: { ...CRAWLER_HEADERS },
    };
    if (input.search !== "") payload.search = input.search;
    const response = await this.request("/map", payload, signal);
    const result = await this.parseJson(response, firecrawlMapResponseSchema);
    const discoveries = result.links.map((link) => ({
      url: link.url,
      title: link.title ?? null,
      description: link.description ?? null,
    }));
    if (discoveries.length > 0) return discoveries;

    // The self-hosted Map endpoint can return an empty list when a site has no
    // sitemap, despite the page exposing links.  Scrape's `links` format is a
    // reliable same-request fallback; scope enforcement still occurs in the
    // pipeline before any discovery is stored.
    const document = await this.scrape(
      {
        url: input.url,
        formats: ["links"],
        screenshot: "none",
        attributes: [],
        onlyMainContent: true,
        includeTags: [],
        excludeTags: [],
        waitFor: 0,
        timeout: input.timeout,
        mobile: false,
        blockAds: true,
      },
      signal,
    );
    return [...new Set(document.links)]
      .slice(0, input.limit)
      .map((url) => ({ url, title: null, description: null }));
  }

  async startBatch(
    request: {
      urls: string[];
    },
    signal: AbortSignal,
  ): Promise<{ jobId: string }> {
    const payload = {
      urls: request.urls,
      formats: ["markdown", "html", "links"],
      onlyMainContent: true,
      headers: { ...CRAWLER_HEADERS },
      maxConcurrency: FIRECRAWL_DOMAIN_CONCURRENCY,
      timeout: 30_000,
    };
    const response = await this.request("/batch/scrape", payload, signal);
    const result = await this.parseJson(response, firecrawlJobStartResponseSchema);
    return { jobId: result.id };
  }

  async startCrawl(input: FirecrawlCrawlInput, signal: AbortSignal): Promise<{ jobId: string }> {
    if (isPpidDownloadAssetUrl(input.url)) {
      throw new FirecrawlError(
        "FIRECRAWL_BINARY_URL",
        false,
        "URL dokumen harus diteruskan ke MinerU, bukan diproses Firecrawl.",
      );
    }
    const payload = {
      url: input.url,
      includePaths: input.includePaths,
      excludePaths: input.excludePaths,
      maxDiscoveryDepth: input.maxDiscoveryDepth,
      limit: input.limit,
      sitemap: input.sitemap,
      ignoreQueryParameters: input.ignoreQueryParameters,
      allowSubdomains: input.allowedSubdomains.length > 0,
      delay: FIRECRAWL_DOMAIN_DELAY_SECONDS,
      maxConcurrency: FIRECRAWL_DOMAIN_CONCURRENCY,
      scrapeOptions: buildScrapeOptions(input.scrape),
      allowExternalLinks: false,
      ignoreRobotsTxt: false,
    };
    const response = await this.request("/crawl", payload, signal);
    const result = await this.parseJson(response, firecrawlJobStartResponseSchema);
    return { jobId: result.id };
  }

  async getJobPage(
    operation: "crawl" | "legacy_batch",
    jobId: string,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<FirecrawlJobPage> {
    const resource = operation === "legacy_batch" ? "batch/scrape" : "crawl";
    const baseUrl = new URL(this.options.baseUrl);
    let url: string;
    if (cursor?.startsWith("http://") || cursor?.startsWith("https://")) {
      const nextUrl = new URL(cursor);
      if (nextUrl.origin !== baseUrl.origin) {
        throw new FirecrawlError(
          "FIRECRAWL_CONTRACT",
          false,
          "Pagination Firecrawl berada di luar layanan internal.",
        );
      }
      url = nextUrl.toString();
    } else {
      const path = cursor
        ? `/${resource}/${encodeURIComponent(jobId)}?cursor=${encodeURIComponent(cursor)}`
        : `/${resource}/${encodeURIComponent(jobId)}`;
      url = `${this.options.baseUrl}/v2${path}`;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
    }, 30_000);
    const combined =
      (AbortSignal as { any?: (signals: AbortSignal[]) => AbortSignal }).any?.([
        signal,
        controller.signal,
      ]) ?? signal;
    try {
      const response = await this.fetch(url, {
        method: "GET",
        headers: { "Content-Type": "application/json" },
        signal: combined,
        redirect: "error",
      });
      if (response.status === 404) {
        throw new FirecrawlError(
          "FIRECRAWL_JOB_MISSING",
          true,
          "Pekerjaan Firecrawl tidak ditemukan setelah layanan dibuat ulang.",
        );
      }
      const result = await this.parseJson(response, firecrawlJobPageResponseSchema);
      return {
        status: result.status,
        documents: result.data.map((d) => this.normalizeDocument(d)),
        failures: result.failures ?? [],
        nextCursor: result.next ?? null,
        total: result.total ?? null,
        completed: result.completed ?? null,
      };
    } catch (error) {
      if (error instanceof FirecrawlError) throw error;
      throw new FirecrawlError(
        "FIRECRAWL_UNAVAILABLE",
        true,
        "Gagal mengambil halaman pekerjaan Firecrawl.",
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  async cancel(
    operation: "crawl" | "legacy_batch",
    jobId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const resource = operation === "legacy_batch" ? "batch/scrape" : "crawl";
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
    }, 30_000);
    const combined =
      (AbortSignal as { any?: (signals: AbortSignal[]) => AbortSignal }).any?.([
        signal,
        controller.signal,
      ]) ?? signal;
    try {
      const response = await this.fetch(
        `${this.options.baseUrl}/v2/${resource}/${encodeURIComponent(jobId)}`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          signal: combined,
          redirect: "error",
        },
      );
      if (response.status === 429 || response.status >= 500) {
        throw new FirecrawlError(
          "FIRECRAWL_UNAVAILABLE",
          true,
          `Firecrawl gagal membatalkan (${String(response.status)}).`,
        );
      }
      if (response.status >= 400) {
        throw new FirecrawlError(
          "FIRECRAWL_REJECTED",
          false,
          `Firecrawl menolak pembatalan (${String(response.status)}).`,
        );
      }
    } catch (error) {
      if (error instanceof FirecrawlError) throw error;
      throw new FirecrawlError(
        "FIRECRAWL_UNAVAILABLE",
        true,
        "Gagal membatalkan pekerjaan Firecrawl.",
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}
