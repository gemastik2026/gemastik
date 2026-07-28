import type {
  FirecrawlDiscovery,
  FirecrawlDocument,
  FirecrawlJobPage,
} from "./contracts";
import {
  firecrawlJobPageResponseSchema,
  firecrawlJobStartResponseSchema,
  firecrawlMapResponseSchema,
  firecrawlScrapeResponseSchema,
} from "./contracts";

const CRAWLER_USER_AGENT = "GemastikPublicKnowledgeBot/1.0";
const CRAWLER_HEADERS = { "User-Agent": CRAWLER_USER_AGENT } as const;
const FIRECRAWL_DOMAIN_CONCURRENCY = 2;
const FIRECRAWL_DOMAIN_DELAY_SECONDS = 1;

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
  constructor(private options: {
    baseUrl: string;
    fetchImpl?: FetchImpl;
  }) {}

  private get fetch(): FetchImpl {
    return this.options.fetchImpl ?? (globalThis.fetch as unknown as FetchImpl);
  }

  private async request(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    const combined = AbortSignal.any?.([signal, controller.signal]) ?? signal;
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
        throw new FirecrawlError("FIRECRAWL_UNAVAILABLE", true, "Permintaan Firecrawl melewati batas waktu.");
      }
      throw new FirecrawlError("FIRECRAWL_UNAVAILABLE", true, "Koneksi Firecrawl gagal.");
    } finally {
      clearTimeout(timeout);
    }
  }

  private async parseJson<T>(response: Response, schema: { parse(data: unknown): T }): Promise<T> {
    if (response.status === 429 || response.status >= 500) {
      throw new FirecrawlError("FIRECRAWL_UNAVAILABLE", true, `Firecrawl merespons ${response.status}.`);
    }
    if (response.status >= 400) {
      throw new FirecrawlError("FIRECRAWL_REJECTED", false, `Firecrawl menolak permintaan (${response.status}).`);
    }
    let text: string;
    try {
      text = await response.text();
      if (text.length > 1_048_576) {
        throw new FirecrawlError("FIRECRAWL_CONTRACT", false, "Respons Firecrawl terlalu besar.");
      }
    } catch (error) {
      if (error instanceof FirecrawlError) throw error;
      throw new FirecrawlError("FIRECRAWL_UNAVAILABLE", true, "Gagal membaca respons Firecrawl.");
    }
    try {
      const parsed = JSON.parse(text);
      const result = schema.parse(parsed);
      return result;
    } catch {
      throw new FirecrawlError("FIRECRAWL_CONTRACT", false, "Respons Firecrawl tidak sesuai kontrak.");
    }
  }

  private normalizeDocument(data: {
    markdown: string;
    html: string;
    links?: string[];
    metadata: Record<string, unknown> & {
      sourceURL?: string;
      url?: string;
      title?: string | null;
    };
  }): FirecrawlDocument {
    let publicationDate: string | null = null;
    const meta = data.metadata;
    for (const key of ["publishedTime", "date"]) {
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
      html: data.html,
      links: data.links ?? [],
      metadata: meta,
    };
  }

  async scrape(request: {
    url: string;
    excludeTags: string[];
  }, signal: AbortSignal): Promise<FirecrawlDocument> {
    const payload = {
      url: request.url,
      formats: ["markdown", "html", "links"],
      onlyMainContent: true,
      excludeTags: request.excludeTags,
      headers: { ...CRAWLER_HEADERS },
      waitFor: 0,
      timeout: 30_000,
    };
    const response = await this.request("/scrape", payload, signal);
    const result = await this.parseJson(response, firecrawlScrapeResponseSchema);
    return this.normalizeDocument(result.data);
  }

  async map(request: {
    url: string;
    limit: number;
  }, signal: AbortSignal): Promise<FirecrawlDiscovery[]> {
    const payload = {
      url: request.url,
      limit: request.limit,
      includeSubdomains: false,
      ignoreQueryParameters: false,
      ignoreRobotsTxt: false,
      delay: FIRECRAWL_DOMAIN_DELAY_SECONDS,
      headers: { ...CRAWLER_HEADERS },
    };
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
    const document = await this.scrape({ url: request.url, excludeTags: [] }, signal);
    return [...new Set(document.links)]
      .slice(0, request.limit)
      .map((url) => ({ url, title: null, description: null }));
  }

  async startBatch(request: {
    urls: string[];
  }, signal: AbortSignal): Promise<{ jobId: string }> {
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

  async startCrawl(request: {
    url: string;
    limit: number;
    maxDiscoveryDepth: number;
    includePaths: string[];
    excludePaths: string[];
  }, signal: AbortSignal): Promise<{ jobId: string }> {
    const payload = {
      url: request.url,
      limit: request.limit,
      maxDiscoveryDepth: request.maxDiscoveryDepth,
      includePaths: request.includePaths,
      excludePaths: request.excludePaths,
      allowExternalLinks: false,
      ignoreRobotsTxt: false,
      delay: FIRECRAWL_DOMAIN_DELAY_SECONDS,
      maxConcurrency: FIRECRAWL_DOMAIN_CONCURRENCY,
      scrapeOptions: {
        formats: ["markdown", "html", "links"],
        onlyMainContent: true,
        headers: { ...CRAWLER_HEADERS },
        timeout: 30_000,
      },
    };
    const response = await this.request("/crawl", payload, signal);
    const result = await this.parseJson(response, firecrawlJobStartResponseSchema);
    return { jobId: result.id };
  }

  async getJobPage(
    operation: "batch_scrape" | "crawl",
    jobId: string,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<FirecrawlJobPage> {
    const resource = operation === "batch_scrape" ? "batch/scrape" : "crawl";
    const baseUrl = new URL(this.options.baseUrl);
    let url: string;
    if (cursor?.startsWith("http://") || cursor?.startsWith("https://")) {
      const nextUrl = new URL(cursor);
      if (nextUrl.origin !== baseUrl.origin) {
        throw new FirecrawlError("FIRECRAWL_CONTRACT", false, "Pagination Firecrawl berada di luar layanan internal.");
      }
      url = nextUrl.toString();
    } else {
      const path = cursor
        ? `/${resource}/${encodeURIComponent(jobId)}?cursor=${encodeURIComponent(cursor)}`
        : `/${resource}/${encodeURIComponent(jobId)}`;
      url = `${this.options.baseUrl}/v2${path}`;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    const combined = AbortSignal.any?.([signal, controller.signal]) ?? signal;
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
        total: result.total ?? null,
        completed: result.completed ?? null,
        documents: result.data.map((d) => this.normalizeDocument(d)),
        failures: result.failures ?? [],
        nextCursor: result.next,
      };
    } catch (error) {
      if (error instanceof FirecrawlError) throw error;
      throw new FirecrawlError("FIRECRAWL_UNAVAILABLE", true, "Gagal mengambil halaman pekerjaan Firecrawl.");
    } finally {
      clearTimeout(timeout);
    }
  }

  async cancel(jobId: string, signal: AbortSignal): Promise<void> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    const combined = AbortSignal.any?.([signal, controller.signal]) ?? signal;
    try {
      const response = await this.fetch(
        `${this.options.baseUrl}/v2/crawl/${encodeURIComponent(jobId)}`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          signal: combined,
          redirect: "error",
        },
      );
      if (response.status === 429 || response.status >= 500) {
        throw new FirecrawlError("FIRECRAWL_UNAVAILABLE", true, `Firecrawl gagal membatalkan (${response.status}).`);
      }
      if (response.status >= 400) {
        throw new FirecrawlError("FIRECRAWL_REJECTED", false, `Firecrawl menolak pembatalan (${response.status}).`);
      }
    } catch (error) {
      if (error instanceof FirecrawlError) throw error;
      throw new FirecrawlError("FIRECRAWL_UNAVAILABLE", true, "Gagal membatalkan pekerjaan Firecrawl.");
    } finally {
      clearTimeout(timeout);
    }
  }
}
