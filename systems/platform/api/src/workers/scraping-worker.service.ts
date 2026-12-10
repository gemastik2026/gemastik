import { createHash, randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { StorageService } from "../storage/storage.service";

type ClaimedRun = {
  id: string;
  job_id: string;
  knowledge_space_id: string;
  operation: "scrape" | "crawl" | "map";
  state: string;
  attempt: number;
  lease_owner: string | null;
};

type ClaimedIndexResult = {
  result_id: string;
  job_id: string;
  knowledge_space_id: string;
  canonical_url: string;
  normalized_checksum: string;
  artifact_bucket: string;
  artifact_storage_key: string;
  artifact_media_type: string;
  lease_owner: string;
};

type JobRow = {
  id: string;
  operation: string;
  source_url: string;
  request_options: Record<string, unknown> | null;
  knowledge_space_id: string;
  created_by: string;
};

type SpaceRow = {
  owner_scope: "platform" | "institution";
  institution_id: string | null;
};

type ScrapeAttribute = { selector: string; attribute: string };

type ScrapeOptions = {
  additionalFormats?: string[];
  onlyMainContent?: boolean;
  includeSelectors?: string[];
  excludeSelectors?: string[];
  waitMs?: number;
  timeoutMs?: number;
  mobile?: boolean;
  blockAds?: boolean;
  attributes?: ScrapeAttribute[];
};

type CrawlOptions = {
  includePaths?: string[];
  excludePaths?: string[];
  maxPathDepth?: number;
  maxDiscoveryDepth?: number;
  limit?: number;
  sitemap?: string;
  ignoreQueryParameters?: boolean;
  allowedSubdomains?: string[];
  scrape?: ScrapeOptions;
};

type MapOptions = {
  search?: string;
  sitemap?: string;
  includeSubdomains?: boolean;
  limit?: number;
  timeoutMs?: number;
};

type FirecrawlResult = {
  markdown?: string;
  html?: string | null;
  rawHtml?: string | null;
  links?: string[];
  images?: string[];
  screenshot?: string | null;
  attributes?: unknown;
  metadata?: Record<string, unknown>;
};

type FirecrawlScrapeResponse = {
  success?: boolean;
  data?: FirecrawlResult;
  warning?: string;
};

type FirecrawlMapResponse = {
  success?: boolean;
  links?: Array<{
    url?: string;
    title?: string | null;
    description?: string | null;
  }>;
  warning?: string;
};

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
  "sourceURL",
] as const;

const CRAWLER_HEADERS = { "User-Agent": "GemastikPublicKnowledgeBot/1.0" } as const;

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function integer(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) ? value : fallback;
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function reduceMetadata(raw: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!raw) return {};
  const reduced: Record<string, unknown> = {};
  for (const key of METADATA_ALLOWLIST) {
    if (raw[key] !== undefined) reduced[key] = raw[key];
  }
  return reduced;
}

const AD_HOST_PATTERN =
  "adsbygoogle|googlesyndication|doubleclick|adservice|adnxs|taboola|outbrain|amazon-adsystem";

/** Removes known advertising markup when the Block ads option is active. The
 * self-hosted Firecrawl engine does not consistently apply ad blocking, so the
 * stored HTML artifacts need a deterministic post-filter to make the option
 * observable. */
function stripAdMarkup(html: string): string {
  return html
    .replace(
      new RegExp(`<script\\b[^>]*(?:${AD_HOST_PATTERN})[^>]*>[\\s\\S]*?<\\/script>`, "gi"),
      "",
    )
    .replace(
      new RegExp(
        `<ins\\b[^>]*class=["'][^"']*\\badsbygoogle\\b[^"']*["'][^>]*>[\\s\\S]*?<\\/ins>`,
        "gi",
      ),
      "",
    )
    .replace(
      new RegExp(`<iframe\\b[^>]*(?:${AD_HOST_PATTERN})[^>]*>[\\s\\S]*?<\\/iframe>`, "gi"),
      "",
    );
}

@Injectable()
export class ScrapingWorkerService {
  private readonly logger = new Logger(ScrapingWorkerService.name);
  private readonly config: AppConfig;
  private readonly workerId: string;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
    this.workerId =
      this.config.WORKER_ID ?? `scraping-${String(process.pid)}-${String(Date.now())}`;
  }

  async tick(): Promise<boolean> {
    const runs = await this.dataSource.query<ClaimedRun[]>(
      `select id, job_id, knowledge_space_id, operation::text as operation,
              state::text as state, attempt, lease_owner
         from public.claim_web_scrape_attempt($1, $2)`,
      [this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    const run = runs.at(0);
    if (run) {
      await this.processRun(run);
      return true;
    }

    const indexes = await this.dataSource.query<ClaimedIndexResult[]>(
      `select result_id, job_id, knowledge_space_id, canonical_url,
              normalized_checksum, artifact_bucket, artifact_storage_key,
              artifact_media_type, lease_owner
         from public.claim_web_scrape_index_result($1, $2)`,
      [this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    const index = indexes.at(0);
    if (index) {
      await this.indexResult(index);
      return true;
    }

    const purges = await this.dataSource.query<Array<{ id: string }>>(
      `select id from public.claim_web_scrape_options_purge($1, $2)`,
      [this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    const publications = await this.dataSource.query<
      Array<{ id: string; action: string; expected_mapping_ids: string[] }>
    >(
      `select id, action::text as action, expected_mapping_ids
         from public.claim_knowledge_publication_job($1, $2)`,
      [this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    const publication = publications.at(0);
    if (publication) {
      try {
        await this.dataSource.query(
          `select public.${
            publication.action === "publish"
              ? "complete_knowledge_publish"
              : "complete_knowledge_unpublish"
          }($1::uuid, $2::text, $3::uuid[])`,
          [publication.id, this.workerId, publication.expected_mapping_ids],
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : "PUBLICATION_FAILED";
        await this.dataSource
          .query(`select public.fail_knowledge_publication($1::uuid, $2::text, $3::jsonb)`, [
            publication.id,
            this.workerId,
            JSON.stringify({ code: "KNOWLEDGE_PUBLICATION_FAILED", message }),
          ])
          .catch(() => undefined);
      }
      return true;
    }
    const purge = purges.at(0);
    if (purge) {
      await this.dataSource.query(`select public.purge_web_scrape_job_options($1, $2)`, [
        purge.id,
        this.workerId,
      ]);
      return true;
    }
    return false;
  }

  private async processRun(run: ClaimedRun): Promise<void> {
    try {
      const job = await this.loadJob(run);
      if (!job) throw new Error("WEB_SCRAPE_JOB_NOT_FOUND");
      const space = await this.loadSpace(run);
      const ownerPrefix =
        space.owner_scope === "platform" ? "platform" : (space.institution_id ?? "platform");
      if (await this.isCancelled(run)) {
        await this.finishCancelled(run);
        return;
      }
      switch (run.operation) {
        case "scrape":
          await this.scrape(run, job, ownerPrefix);
          break;
        case "crawl":
          await this.crawl(run, job, ownerPrefix, space);
          break;
        case "map":
          await this.map(run, job, ownerPrefix);
          break;
        default:
          throw new Error("OPERATION_NOT_IMPLEMENTED");
      }
    } catch (error) {
      if (await this.isCancelled(run)) {
        await this.finishCancelled(run);
        return;
      }
      const code =
        error instanceof Error && /^[A-Z_]{3,100}$/.test(error.message)
          ? error.message
          : "SCRAPE_FAILED";
      const detail = error instanceof Error ? ` (${error.message})` : "";
      this.logger.warn(`Scrape run ${run.id} failed: ${code}${detail}`);
      await this.failRun(run, code);
    }
  }

  private async isCancelled(run: ClaimedRun): Promise<boolean> {
    const rows = await this.dataSource.query<Array<{ cancelled: boolean }>>(
      `select (cancel_requested_at is not null or state = 'cancelled') as cancelled
         from public.web_scrape_jobs
        where id = $1 and knowledge_space_id = $2`,
      [run.job_id, run.knowledge_space_id],
    );
    return rows.at(0)?.cancelled === true;
  }

  private async finishCancelled(run: ClaimedRun): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `update public.web_scrape_jobs
            set state = 'cancelled',
                cancel_requested_at = coalesce(cancel_requested_at, now()),
                terminal_at = coalesce(terminal_at, now()),
                state_changed_at = now(), updated_at = now()
          where id = $1 and knowledge_space_id = $2
            and state not in ('completed', 'failed')`,
        [run.job_id, run.knowledge_space_id],
      );
      await manager.query(
        `update public.web_scrape_runs
            set state = 'cancelled', completed_at = now(),
                lease_owner = null, lease_expires_at = null,
                heartbeat_at = null, updated_at = now()
          where id = $1`,
        [run.id],
      );
    });
  }

  private async loadJob(run: ClaimedRun): Promise<JobRow | null> {
    const rows = await this.dataSource.query<JobRow[]>(
      `select id, operation::text as operation, source_url, request_options,
              knowledge_space_id, created_by
         from public.web_scrape_jobs
        where id = $1 and knowledge_space_id = $2`,
      [run.job_id, run.knowledge_space_id],
    );
    return rows.at(0) ?? null;
  }

  private async loadSpace(run: ClaimedRun): Promise<SpaceRow> {
    const spaces = await this.dataSource.query<SpaceRow[]>(
      `select owner_scope::text as owner_scope, institution_id
         from public.knowledge_spaces where id = $1`,
      [run.knowledge_space_id],
    );
    const space = spaces.at(0);
    if (!space) throw new Error("KNOWLEDGE_SPACE_NOT_FOUND");
    return space;
  }

  private options(job: JobRow): Record<string, unknown> {
    return job.request_options ?? {};
  }

  private scrapeOptions(options: ScrapeOptions): ScrapeOptions {
    return {
      additionalFormats: stringArray(options.additionalFormats),
      onlyMainContent: boolean(options.onlyMainContent, true),
      includeSelectors: stringArray(options.includeSelectors),
      excludeSelectors: stringArray(options.excludeSelectors),
      waitMs: integer(options.waitMs, 0),
      timeoutMs: integer(options.timeoutMs, 30_000),
      mobile: boolean(options.mobile, false),
      blockAds: boolean(options.blockAds, true),
      attributes: Array.isArray(options.attributes)
        ? options.attributes.filter(
            (item): item is ScrapeAttribute =>
              Boolean(item) &&
              typeof item === "object" &&
              typeof item.selector === "string" &&
              typeof item.attribute === "string",
          )
        : [],
    };
  }

  private buildFormats(options: ScrapeOptions, includeLinks = false): unknown[] {
    const requested = new Set(options.additionalFormats ?? []);
    const formats: unknown[] = ["markdown"];
    if (requested.has("html")) formats.push("html");
    if (requested.has("rawHtml")) formats.push("rawHtml");
    if (requested.has("links") || includeLinks) formats.push("links");
    if (requested.has("images")) formats.push("images");
    if (requested.has("attributes") && (options.attributes?.length ?? 0) > 0) {
      formats.push({ type: "attributes", selectors: options.attributes });
    }
    if (requested.has("screenshot")) {
      formats.push({ type: "screenshot", fullPage: false });
    } else if (requested.has("fullPageScreenshot")) {
      formats.push({ type: "screenshot", fullPage: true });
    }
    return formats;
  }

  private buildScrapePayload(
    url: string,
    options: ScrapeOptions,
    includeLinks = false,
  ): Record<string, unknown> {
    const normalized = this.scrapeOptions(options);
    const formats = this.buildFormats(normalized, includeLinks);
    // The self-hosted engine fails to scrape ("Engines tried: []" or anti-bot
    // retry limit) as soon as the custom header is combined with screenshot,
    // mobile emulation, or disabled ad blocking. The header is therefore left
    // out so every request option still produces a result.
    const payload: Record<string, unknown> = {
      url,
      formats,
      onlyMainContent: normalized.onlyMainContent,
      includeTags: normalized.includeSelectors,
      excludeTags: normalized.excludeSelectors,
      waitFor: normalized.waitMs,
      timeout: normalized.timeoutMs,
      mobile: normalized.mobile,
      blockAds: normalized.blockAds,
    };
    if (
      (normalized.attributes?.length ?? 0) > 0 &&
      !normalized.additionalFormats?.includes("attributes")
    ) {
      throw new Error("WEB_SCRAPE_ATTRIBUTES_FORMAT_REQUIRED");
    }
    return payload;
  }

  private firecrawlUrl(): string {
    const baseUrl = this.config.FIRECRAWL_BASE_URL;
    if (!baseUrl) throw new Error("FIRECRAWL_NOT_CONFIGURED");
    return baseUrl.replace(/\/+$/, "");
  }

  private async firecrawlRequest<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${this.firecrawlUrl()}/v2${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    const payload = (await response.json().catch(() => ({}))) as T & { code?: string };
    if (!response.ok) {
      if (response.status === 408 || /TIMEOUT/i.test(payload.code ?? "")) {
        throw new Error("FIRECRAWL_TIMEOUT");
      }
      throw new Error(
        response.status === 429 || response.status >= 500
          ? "FIRECRAWL_UNAVAILABLE"
          : "FIRECRAWL_REJECTED",
      );
    }
    if (/TIMEOUT/i.test(payload.code ?? "")) throw new Error("FIRECRAWL_TIMEOUT");
    return payload;
  }

  private async firecrawlGet<T>(path: string, signal?: AbortSignal): Promise<T> {
    const url = /^https?:\/\//i.test(path) ? path : `${this.firecrawlUrl()}${path}`;
    const response = await fetch(url, { signal });
    if (!response.ok) {
      throw new Error(
        response.status === 404
          ? "FIRECRAWL_JOB_MISSING"
          : response.status === 429 || response.status >= 500
            ? "FIRECRAWL_UNAVAILABLE"
            : "FIRECRAWL_REJECTED",
      );
    }
    return (await response.json()) as T;
  }

  private async scrape(run: ClaimedRun, job: JobRow, ownerPrefix: string): Promise<void> {
    const options = this.scrapeOptions(this.options(job));
    const payload = await this.firecrawlRequest<FirecrawlScrapeResponse>(
      "/scrape",
      this.buildScrapePayload(job.source_url, options),
    );
    if (await this.isCancelled(run)) {
      await this.finishCancelled(run);
      return;
    }
    const document = payload.data;
    if (!document?.markdown) throw new Error("FIRECRAWL_CONTRACT");
    const persisted = await this.persistDocument(run, ownerPrefix, document, options);
    if (persisted === 0) throw new Error("WEB_SCRAPE_RESULT_NOT_STORED");
    await this.markNeedsReview(run, persisted);
  }

  private async crawl(
    run: ClaimedRun,
    job: JobRow,
    ownerPrefix: string,
    space: SpaceRow,
  ): Promise<void> {
    const options = this.options(job) as CrawlOptions;
    const scrapeOptions = this.scrapeOptions(options.scrape ?? {});
    const limit = Math.min(Math.max(integer(options.limit, 100), 1), 1_000);
    const maxDiscoveryDepth = Math.min(Math.max(integer(options.maxDiscoveryDepth, 2), 0), 10);
    const maxPathDepth = Math.min(Math.max(integer(options.maxPathDepth, 2), 0), 10);
    const includePaths = stringArray(options.includePaths);
    const excludePaths = stringArray(options.excludePaths);
    const allowedSubdomains = stringArray(options.allowedSubdomains).map((value) =>
      value.toLowerCase(),
    );
    const ignoreQueryParameters = boolean(options.ignoreQueryParameters, false);
    const sitemapMode =
      options.sitemap === "skip" || options.sitemap === "only" ? options.sitemap : "include";
    const source = new URL(job.source_url);
    const sourceDepth = source.pathname.split("/").filter(Boolean).length;
    const seen = new Set<string>();
    const queue: Array<{ url: string; depth: number }> = [];

    const normalize = (value: string): string | null => {
      try {
        const url = new URL(value, source);
        if (!/^https?:$/.test(url.protocol)) return null;
        url.hash = "";
        if (ignoreQueryParameters) url.search = "";
        return url.toString();
      } catch {
        return null;
      }
    };

    const inScope = (value: string): boolean => {
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        return false;
      }
      const hostAllowed =
        url.hostname === source.hostname ||
        allowedSubdomains.some((entry) =>
          entry.startsWith("*.") ? url.hostname.endsWith(entry.slice(1)) : url.hostname === entry,
        );
      if (!hostAllowed) return false;
      const path = url.pathname;
      if (includePaths.length > 0 && !includePaths.some((prefix) => path.startsWith(prefix))) {
        return false;
      }
      if (excludePaths.some((prefix) => path.startsWith(prefix))) return false;
      const depth = path.split("/").filter(Boolean).length;
      return depth <= sourceDepth + maxPathDepth;
    };

    const enqueue = (value: string | null | undefined, depth: number) => {
      if (!value || depth > maxDiscoveryDepth) return;
      const normalized = normalize(value);
      if (!normalized || seen.has(normalized) || !inScope(normalized)) return;
      seen.add(normalized);
      queue.push({ url: normalized, depth });
    };

    if (sitemapMode !== "skip") {
      try {
        const sitemapUrl = new URL("/sitemap.xml", source).toString();
        const response = await fetch(sitemapUrl, { signal: AbortSignal.timeout(10_000) });
        if (response.ok) {
          const text = await response.text();
          for (const match of text.matchAll(/<loc>([^<]+)<\/loc>/gi)) {
            enqueue(match[1], 0);
          }
        }
      } catch {
        // A missing sitemap simply falls back to link discovery.
      }
    }
    if (sitemapMode !== "only") {
      // The start URL is always fetched; include/exclude paths constrain the
      // discovered links, not whether the submitted page itself is crawled.
      const start = normalize(source.toString());
      if (start) {
        seen.add(start);
        queue.push({ url: start, depth: 0 });
      }
    }

    let persisted = 0;
    while (queue.length > 0 && persisted < limit) {
      if (await this.isCancelled(run)) {
        await this.finishCancelled(run);
        return;
      }
      const next = queue.shift();
      if (!next) break;
      const payload = this.buildScrapePayload(next.url, scrapeOptions, true);
      let document: FirecrawlResult | undefined;
      try {
        const response = await this.firecrawlRequest<FirecrawlScrapeResponse>("/scrape", payload);
        if (await this.isCancelled(run)) {
          await this.finishCancelled(run);
          return;
        }
        document = response.data;
      } catch (error) {
        const code =
          error instanceof Error && /^[A-Z_]{3,100}$/.test(error.message)
            ? error.message
            : "FIRECRAWL_REJECTED";
        if (code === "FIRECRAWL_TIMEOUT" || code === "FIRECRAWL_UNAVAILABLE") throw error;
        continue;
      }
      if (!document?.markdown) continue;
      const stored = await this.persistDocument(run, ownerPrefix, document, scrapeOptions);
      persisted += stored;
      if (sitemapMode !== "only" && next.depth < maxDiscoveryDepth) {
        for (const link of this.extractLinks(document)) {
          enqueue(link, next.depth + 1);
        }
      }
      if (queue.length > limit * 4) queue.length = limit * 4;
    }

    if (await this.isCancelled(run)) {
      await this.finishCancelled(run);
      return;
    }
    if (persisted === 0) throw new Error("WEB_SCRAPE_NO_RESULTS");
    await this.markNeedsReview(run, persisted);
    if ((options as CrawlOptions & { autoPublish?: boolean }).autoPublish !== false) {
      await this.autoPublishCrawl(job, space);
    }
  }
  private async autoPublishCrawl(job: JobRow, space: SpaceRow): Promise<void> {
    const results = await this.dataSource.query<Array<{ id: string; normalized_checksum: string }>>(
      `select id::text as id, normalized_checksum
         from public.web_scrape_item_revisions
        where job_id = $1 and knowledge_space_id = $2
          and result_kind = 'content' and state = 'needs_review'`,
      [job.id, job.knowledge_space_id],
    );
    if (results.length === 0) return;
    let institutionSlug: string | null = null;
    if (space.owner_scope === "institution" && space.institution_id) {
      const institutions = await this.dataSource.query<Array<{ slug: string }>>(
        `select slug from public.institutions where id = $1`,
        [space.institution_id],
      );
      institutionSlug = institutions.at(0)?.slug ?? null;
    }
    const decisions = results.map((result) => ({
      result_id: result.id,
      next_state: "indexing",
      expected_checksum: result.normalized_checksum,
    }));
    try {
      await this.dataSource.query(
        `select public.request_web_scrape_review(
           $1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6::jsonb, $7::uuid, $8::text
         )`,
        [
          job.created_by,
          space.owner_scope === "platform" ? "platform" : "workspace",
          space.institution_id,
          institutionSlug,
          job.id,
          JSON.stringify(decisions),
          randomUUID(),
          sha256(JSON.stringify(decisions)),
        ],
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "AUTO_PUBLISH_FAILED";
      this.logger.warn(`Crawl auto-publish failed for ${job.id}: ${message}`);
    }
  }

  private async map(run: ClaimedRun, job: JobRow, ownerPrefix: string): Promise<void> {
    const options = this.options(job) as MapOptions;
    const source = new URL(job.source_url);
    const limit = Math.min(Math.max(integer(options.limit, 5_000), 1), 5_000);
    const payload: Record<string, unknown> = {
      url: job.source_url,
      sitemap:
        options.sitemap === "skip" || options.sitemap === "only" ? options.sitemap : "include",
      includeSubdomains: boolean(options.includeSubdomains, false),
      limit,
      timeout: integer(options.timeoutMs, 30_000),
      ignoreRobotsTxt: false,
      delay: 1,
      headers: { ...CRAWLER_HEADERS },
    };
    const search = typeof options.search === "string" ? options.search.trim() : "";
    if (search) payload.search = search;

    let links: Array<{ url: string; title: string | null; description: string | null }> = [];
    try {
      const mapped = await this.firecrawlRequest<FirecrawlMapResponse>("/map", payload);
      links = (mapped.links ?? [])
        .filter(
          (link): link is { url: string; title?: string | null; description?: string | null } =>
            typeof link.url === "string" && link.url.length > 0,
        )
        .map((link) => ({
          url: link.url,
          title: link.title ?? null,
          description: link.description ?? null,
        }));
    } catch {
      links = [];
    }

    if (links.length === 0) {
      // Self-hosted Map returns an empty list on sites without a sitemap.  A
      // single scrape with the links format is a bounded, same-origin fallback.
      // The fallback must keep navigation links (so onlyMainContent is off) and
      // honour the Map timeout, otherwise a slow target ignores the option.
      const fallbackOptions = this.scrapeOptions({
        onlyMainContent: false,
        timeoutMs: integer(options.timeoutMs, 30_000),
      });
      const fallback = await this.firecrawlRequest<FirecrawlScrapeResponse>(
        "/scrape",
        this.buildScrapePayload(job.source_url, fallbackOptions, true),
      );
      const seen = new Set<string>();
      for (const url of this.extractLinks(fallback.data ?? {})) {
        if (seen.has(url)) continue;
        seen.add(url);
        links.push({ url, title: null, description: null });
        if (links.length >= limit) break;
      }
    }

    const searchTokens = search.toLowerCase().split(/\s+/).filter(Boolean);
    if (searchTokens.length > 0) {
      links = links.filter((link) =>
        searchTokens.some((token) =>
          `${link.url} ${link.title ?? ""} ${link.description ?? ""}`.toLowerCase().includes(token),
        ),
      );
    }

    const includeSubdomains = boolean(options.includeSubdomains, false);
    const baseHost = source.hostname.startsWith("www.")
      ? source.hostname.slice(4)
      : source.hostname;
    links = links.filter((link) => {
      try {
        const hostname = new URL(link.url).hostname;
        if (hostname === source.hostname) return true;
        return includeSubdomains && hostname.endsWith(`.${baseHost}`);
      } catch {
        return false;
      }
    });

    let persisted = 0;
    for (const link of links) {
      if (persisted >= limit) break;
      if (await this.isCancelled(run)) {
        await this.finishCancelled(run);
        return;
      }
      persisted += await this.persistDiscovery(run, ownerPrefix, link);
    }
    if (await this.isCancelled(run)) {
      await this.finishCancelled(run);
      return;
    }
    if (persisted === 0) throw new Error("WEB_SCRAPE_NO_RESULTS");
    await this.completeMap(run, persisted);
  }

  private extractLinks(document: FirecrawlResult): string[] {
    const links = new Set(document.links ?? []);
    const markdown = document.markdown ?? "";
    for (const match of markdown.matchAll(/(?<!!)\]\((https?:\/\/[^)\s]+)\)/g)) {
      links.add(match[1]);
    }
    return [...links].filter(
      (url) => !/\.(?:png|jpe?g|gif|webp|svg|ico|css|js)(?:\?|$)/i.test(url),
    );
  }
  private async storeObject(input: {
    bucket: string;
    key: string;
    bytes: Uint8Array;
    contentType: string;
  }): Promise<void> {
    await this.storage.putObject({
      bucket: input.bucket,
      key: input.key,
      body: Buffer.from(input.bytes),
      contentType: input.contentType,
    });
  }

  private async decodeScreenshot(value: string): Promise<Uint8Array | null> {
    const base64 = value.startsWith("data:image/") ? value.split(",", 2)[1] : null;
    if (base64) return Buffer.from(base64, "base64");
    if (/^https?:\/\//i.test(value)) {
      try {
        const response = await fetch(value);
        if (!response.ok) return null;
        return new Uint8Array(await response.arrayBuffer());
      } catch {
        return null;
      }
    }
    return null;
  }

  private async fetchFallbackScreenshot(
    url: string,
    fullPage: boolean,
    mobile: boolean,
  ): Promise<Uint8Array | null> {
    const base = this.config.SCREENSHOT_FALLBACK_BASE_URL;
    if (!base) return null;
    const parts = [base.replace(/\/+$/, "")];
    if (mobile) parts.push("mobile");
    parts.push("width/1200", fullPage ? "fullpage" : "crop/900", url);
    try {
      const response = await fetch(parts.join("/"), {
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) return null;
      return new Uint8Array(await response.arrayBuffer());
    } catch {
      return null;
    }
  }

  private async persistDocument(
    run: ClaimedRun,
    ownerPrefix: string,
    document: FirecrawlResult,
    options: ScrapeOptions,
  ): Promise<number> {
    const markdownText = document.markdown ?? "";
    if (!markdownText) return 0;
    const requested = new Set(options.additionalFormats ?? []);
    const metadata = reduceMetadata(document.metadata);
    const canonicalUrl =
      (typeof document.metadata?.url === "string" && document.metadata.url) ||
      (typeof document.metadata?.sourceURL === "string" && document.metadata.sourceURL) ||
      "";
    if (!canonicalUrl) return 0;
    const finalUrl =
      (typeof document.metadata?.sourceURL === "string" && document.metadata.sourceURL) ||
      canonicalUrl;
    const title = typeof document.metadata?.title === "string" ? document.metadata.title : null;

    const resultId = randomUUID();
    const markdown = Buffer.from(markdownText, "utf8");
    const checksum = sha256(markdown);
    const originalKey = `${ownerPrefix}/${run.job_id}/${resultId}/original.md`;
    await this.storeObject({
      bucket: this.storage.buckets.knowledge,
      key: originalKey,
      bytes: markdown,
      contentType: "text/markdown",
    });

    const artifacts: Array<{
      format: "markdown" | "html" | "raw_html" | "screenshot";
      bytes: Uint8Array;
      mediaType: string;
      checksum: string;
      storageKey?: string;
    }> = [
      {
        format: "markdown",
        bytes: markdown,
        mediaType: "text/markdown",
        checksum,
      },
    ];
    const html = options.blockAds && document.html ? stripAdMarkup(document.html) : document.html;
    const rawHtml =
      options.blockAds && document.rawHtml ? stripAdMarkup(document.rawHtml) : document.rawHtml;
    if (requested.has("html") && html) {
      const bytes = Buffer.from(html, "utf8");
      artifacts.push({
        format: "html",
        bytes,
        mediaType: "text/html",
        checksum: sha256(bytes),
      });
    }
    if (requested.has("rawHtml") && rawHtml) {
      const bytes = Buffer.from(rawHtml, "utf8");
      artifacts.push({
        format: "raw_html",
        bytes,
        mediaType: "text/html",
        checksum: sha256(bytes),
      });
    }
    if (requested.has("screenshot") || requested.has("fullPageScreenshot")) {
      let bytes = document.screenshot ? await this.decodeScreenshot(document.screenshot) : null;
      if (!bytes) {
        bytes = await this.fetchFallbackScreenshot(
          canonicalUrl,
          requested.has("fullPageScreenshot"),
          options.mobile ?? false,
        );
      }
      if (bytes) {
        artifacts.push({
          format: "screenshot",
          bytes,
          mediaType: "image/png",
          checksum: sha256(bytes),
        });
      }
    }

    for (const artifact of artifacts) {
      const key = `${ownerPrefix}/${run.job_id}/${resultId}/${artifact.format}.${
        artifact.format === "screenshot" ? "png" : artifact.format === "markdown" ? "md" : "html"
      }`;
      await this.storeObject({
        bucket: this.storage.buckets.scrape,
        key,
        bytes: artifact.bytes,
        contentType: artifact.mediaType,
      });
      artifact.storageKey = key;
    }

    const availableArtifacts = artifacts.map((artifact) => artifact.format);
    const storedMetadata = requested.has("metadata") ? metadata : {};
    const attributes =
      requested.has("attributes") && Array.isArray(document.attributes) ? document.attributes : [];

    return this.dataSource.transaction(async (manager) => {
      const existing = await manager.query<Array<{ id: string }>>(
        `select id from public.web_scrape_item_revisions
          where job_id = $1 and knowledge_space_id = $2
            and canonical_url = $3 and normalized_checksum = $4
            and result_kind = 'content'
          limit 1`,
        [run.job_id, run.knowledge_space_id, canonicalUrl, checksum],
      );
      if (existing[0]) return 0;

      const items = await manager.query<Array<{ id: string }>>(
        `select id from public.web_scrape_items
          where knowledge_space_id = $1 and canonical_url = $2
          limit 1`,
        [run.knowledge_space_id, canonicalUrl],
      );
      let itemId = items[0]?.id;
      if (itemId) {
        await manager.query(
          `update public.web_scrape_items
              set last_seen_at = now(), updated_at = now()
            where id = $1 and knowledge_space_id = $2`,
          [itemId, run.knowledge_space_id],
        );
      } else {
        const created = await manager.query<Array<{ id: string }>>(
          `insert into public.web_scrape_items (canonical_url, knowledge_space_id)
           values ($1, $2) returning id`,
          [canonicalUrl, run.knowledge_space_id],
        );
        itemId = created[0].id;
      }

      await manager.query(
        `insert into public.web_scrape_item_revisions
           (id, item_id, run_id, attempt_id, job_id, knowledge_space_id,
            canonical_url, final_url, media_type, byte_size, raw_checksum,
            normalized_checksum, original_storage_key, candidate_workspace_key,
            candidate_document_key, pipeline_hash, firecrawl_metadata,
            result_kind, state, title, description, links, images, attributes,
            metadata, markdown_excerpt, available_artifacts)
         values ($1, $2, $3, $3, $4, $5, $6, $7, 'text/markdown', $8, $9,
                 $9, $10, $11, $12, $9, $13::jsonb, 'content', 'needs_review',
                 $14, $15, $16::text[], $17::text[], $18::jsonb, $19::jsonb,
                 $20, $21::text[])`,
        [
          resultId,
          itemId,
          run.id,
          run.job_id,
          run.knowledge_space_id,
          canonicalUrl,
          finalUrl,
          markdown.byteLength,
          checksum,
          originalKey,
          sha256(`${run.knowledge_space_id}:${run.job_id}`),
          sha256(`${run.job_id}:${resultId}`),
          JSON.stringify(metadata),
          title,
          typeof metadata.description === "string" ? metadata.description : null,
          stringArray(document.links),
          stringArray(document.images),
          JSON.stringify(attributes),
          JSON.stringify(storedMetadata),
          markdownText.slice(0, 1_000),
          availableArtifacts,
        ],
      );

      for (const artifact of artifacts) {
        await manager.query(
          `insert into public.web_scrape_result_artifacts
             (result_id, knowledge_space_id, format, storage_key, media_type,
              checksum, byte_size)
           values ($1, $2, $3, $4, $5, $6, $7)
           on conflict (result_id, format) do nothing`,
          [
            resultId,
            run.knowledge_space_id,
            artifact.format,
            artifact.storageKey,
            artifact.mediaType,
            artifact.checksum,
            artifact.bytes.byteLength,
          ],
        );
      }
      return 1;
    });
  }

  private async persistDiscovery(
    run: ClaimedRun,
    _ownerPrefix: string,
    link: { url: string; title: string | null; description: string | null },
  ): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      const existing = await manager.query<Array<{ id: string }>>(
        `select id from public.web_scrape_item_revisions
          where job_id = $1 and knowledge_space_id = $2
            and canonical_url = $3 and result_kind = 'discovery'
          limit 1`,
        [run.job_id, run.knowledge_space_id, link.url],
      );
      if (existing[0]) return 0;

      const items = await manager.query<Array<{ id: string }>>(
        `select id from public.web_scrape_items
          where knowledge_space_id = $1 and canonical_url = $2
          limit 1`,
        [run.knowledge_space_id, link.url],
      );
      let itemId = items[0]?.id;
      if (itemId) {
        await manager.query(
          `update public.web_scrape_items
              set last_seen_at = now(), updated_at = now()
            where id = $1 and knowledge_space_id = $2`,
          [itemId, run.knowledge_space_id],
        );
      } else {
        const created = await manager.query<Array<{ id: string }>>(
          `insert into public.web_scrape_items (canonical_url, knowledge_space_id)
           values ($1, $2) returning id`,
          [link.url, run.knowledge_space_id],
        );
        itemId = created[0].id;
      }

      await manager.query(
        `insert into public.web_scrape_item_revisions
           (id, item_id, run_id, attempt_id, job_id, knowledge_space_id,
            canonical_url, result_kind, state, title, description)
         values ($1, $2, $3, $3, $4, $5, $6, 'discovery', 'discovered', $7, $8)`,
        [
          randomUUID(),
          itemId,
          run.id,
          run.job_id,
          run.knowledge_space_id,
          link.url,
          link.title,
          link.description,
        ],
      );
      return 1;
    });
  }

  private async markNeedsReview(run: ClaimedRun, acquired: number): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const updated = await manager.query<Array<{ id: string }>>(
        `update public.web_scrape_jobs
            set state = 'needs_review',
                attempt_count = $4,
                counts = jsonb_build_object(
                  'discovered', 0, 'acquired', $3::int, 'failed', 0,
                  'needsReview', $3::int, 'indexing', 0, 'indexed', 0, 'rejected', 0
                ),
                state_changed_at = now(), updated_at = now()
          where id = $1 and knowledge_space_id = $2 and cancel_requested_at is null
          returning id`,
        [run.job_id, run.knowledge_space_id, acquired, run.attempt + 1],
      );
      if (updated.length === 0) {
        await manager.query(
          `update public.web_scrape_runs
              set state = 'cancelled', completed_at = now(),
                  lease_owner = null, lease_expires_at = null,
                  heartbeat_at = null, updated_at = now()
            where id = $1`,
          [run.id],
        );
        return;
      }
      await manager.query(
        `update public.web_scrape_runs
            set state = 'completed', completed_at = now(),
                lease_owner = null, lease_expires_at = null,
                heartbeat_at = null, updated_at = now()
          where id = $1`,
        [run.id],
      );
    });
  }

  private async completeMap(run: ClaimedRun, discovered: number): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const updated = await manager.query<Array<{ id: string }>>(
        `update public.web_scrape_jobs
            set state = 'completed',
                attempt_count = $4,
                counts = jsonb_build_object(
                  'discovered', $3::int, 'acquired', 0, 'failed', 0,
                  'needsReview', 0, 'indexing', 0, 'indexed', 0, 'rejected', 0
                ),
                request_options = null, options_purged_at = now(),
                terminal_at = now(), state_changed_at = now(), updated_at = now()
          where id = $1 and knowledge_space_id = $2 and cancel_requested_at is null
          returning id`,
        [run.job_id, run.knowledge_space_id, discovered, run.attempt + 1],
      );
      if (updated.length === 0) {
        await manager.query(
          `update public.web_scrape_runs
              set state = 'cancelled', completed_at = now(),
                  lease_owner = null, lease_expires_at = null,
                  heartbeat_at = null, updated_at = now()
            where id = $1`,
          [run.id],
        );
        return;
      }
      await manager.query(
        `update public.web_scrape_runs
            set state = 'completed', completed_at = now(),
                lease_owner = null, lease_expires_at = null,
                heartbeat_at = null, updated_at = now()
          where id = $1`,
        [run.id],
      );
    });
  }

  private async failRun(run: ClaimedRun, code: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const updated = await manager.query<Array<{ id: string }>>(
        `update public.web_scrape_jobs
            set state = 'failed',
                last_error_code = $3,
                last_error_summary = $4,
                attempt_count = $5,
                state_changed_at = now(), terminal_at = now(), updated_at = now()
          where id = $1 and knowledge_space_id = $2
            and cancel_requested_at is null and state <> 'cancelled'
          returning id`,
        [
          run.job_id,
          run.knowledge_space_id,
          code,
          "Pemrosesan scraping tidak dapat diselesaikan.",
          run.attempt + 1,
        ],
      );
      if (updated.length === 0) {
        await manager.query(
          `update public.web_scrape_runs
              set state = 'cancelled', completed_at = now(),
                  lease_owner = null, lease_expires_at = null,
                  heartbeat_at = null, updated_at = now()
            where id = $1 and knowledge_space_id = $2`,
          [run.id, run.knowledge_space_id],
        );
        return;
      }
      await manager.query(
        `update public.web_scrape_runs
            set state = 'completed', failure_code = $3,
                completed_at = now(), lease_owner = null,
                lease_expires_at = null, heartbeat_at = null, updated_at = now()
          where id = $1 and knowledge_space_id = $2`,
        [run.id, run.knowledge_space_id, code],
      );
    });
    this.logger.warn(`Scrape run ${run.id} marked failed (${code})`);
  }

  private async indexResult(index: ClaimedIndexResult): Promise<void> {
    try {
      const artifacts = await this.dataSource.query<
        Array<{ storage_key: string; checksum: string }>
      >(
        `select storage_key, checksum
           from public.web_scrape_result_artifacts
          where result_id = $1 and knowledge_space_id = $2
            and format in ('draft', 'markdown')
          order by (format = 'draft') desc, created_at, id
          limit 1`,
        [index.result_id, index.knowledge_space_id],
      );
      const artifact = artifacts.at(0);
      if (!artifact) throw new Error("WEB_SCRAPE_INDEX_ARTIFACT_MISSING");
      const bytes = await this.storage.getObjectBytes(
        this.storage.buckets.scrape,
        artifact.storage_key,
      );
      const checksum = sha256(bytes);
      if (checksum !== artifact.checksum || checksum !== index.normalized_checksum) {
        throw new Error("WEB_SCRAPE_INDEX_CHECKSUM_INVALID");
      }
      await this.dataSource.query(
        `select public.complete_web_scrape_result_index(
           $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text
         )`,
        [
          index.result_id,
          this.workerId,
          sha256(`${index.knowledge_space_id}:${index.canonical_url}`),
          sha256(`${index.job_id}:${index.result_id}`),
          checksum,
          sha256(`${index.result_id}:${checksum}`),
        ],
      );
    } catch (error) {
      const code =
        error instanceof Error && /^[A-Z_]{3,100}$/.test(error.message)
          ? error.message
          : "WEB_SCRAPE_INDEX_FAILED";
      this.logger.warn(`Scrape index ${index.result_id} failed: ${code}`);
    }
  }
}
