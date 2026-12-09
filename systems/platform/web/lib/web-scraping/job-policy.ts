import { assertUrlAllowed } from "./url-policy";
import type {
  CrawlOptions,
  MapOptions,
  ScrapeJobRequestOptions,
  ScrapeOptions,
} from "./job-schema";
import { SCRAPE_JOB_POLICY } from "./job-schema";

export async function validatePublicJobUrl(
  url: string,
  policy: { allowedHosts: readonly string[] },
): Promise<URL> {
  // Empty allowedHosts means no domain restriction: still enforce the
  // public-URL/SSRF policy (protocol, credentials, port, DNS, private
  // addresses) but allow any public host. Passing the URL's own hostname
  // makes the domain check pass for every host without weakening the rest.
  const allowedDomains =
    policy.allowedHosts.length > 0 ? [...policy.allowedHosts] : [ownHostname(url)];
  const validated = await assertUrlAllowed(url, {
    allowedDomains,
    includePaths: [],
    excludePaths: [],
  });
  return new URL(validated.canonicalUrl);
}

function ownHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function clampSelectors(selectors: readonly string[]): string[] {
  return selectors
    .slice(0, SCRAPE_JOB_POLICY.selectors.maxItems)
    .map((selector) => selector.slice(0, SCRAPE_JOB_POLICY.selectors.maxLength));
}

function clampScrapeOptions(options: ScrapeOptions): ScrapeOptions {
  return {
    ...options,
    additionalFormats: options.additionalFormats.slice(0, 8),
    onlyMainContent: options.onlyMainContent,
    includeSelectors: clampSelectors(options.includeSelectors),
    excludeSelectors: clampSelectors(options.excludeSelectors),
    waitMs: clampInt(options.waitMs, SCRAPE_JOB_POLICY.waitMs.min, SCRAPE_JOB_POLICY.waitMs.max),
    timeoutMs: clampInt(
      options.timeoutMs,
      SCRAPE_JOB_POLICY.timeoutMs.min,
      SCRAPE_JOB_POLICY.timeoutMs.max,
    ),
    mobile: options.mobile,
    blockAds: options.blockAds,
    // Legacy compatibility field. PDF parsing is server-owned and is handled
    // by the raw asset -> MinerU path, never by Firecrawl.
    parsePdf: false,
    attributes: options.attributes.slice(0, SCRAPE_JOB_POLICY.attributes.maxItems),
  };
}

function clampCrawlOptions(options: CrawlOptions): CrawlOptions {
  return {
    ...options,
    includePaths: options.includePaths.slice(0, SCRAPE_JOB_POLICY.paths.maxItems),
    excludePaths: options.excludePaths.slice(0, SCRAPE_JOB_POLICY.paths.maxItems),
    maxPathDepth: clampInt(
      options.maxPathDepth,
      SCRAPE_JOB_POLICY.depth.min,
      SCRAPE_JOB_POLICY.depth.max,
    ),
    maxDiscoveryDepth: clampInt(
      options.maxDiscoveryDepth,
      SCRAPE_JOB_POLICY.depth.min,
      SCRAPE_JOB_POLICY.depth.max,
    ),
    limit: clampInt(
      options.limit,
      SCRAPE_JOB_POLICY.crawlLimit.min,
      SCRAPE_JOB_POLICY.crawlLimit.max,
    ),
    sitemap: options.sitemap,
    ignoreQueryParameters: options.ignoreQueryParameters,
    allowedSubdomains: options.allowedSubdomains.slice(
      0,
      SCRAPE_JOB_POLICY.allowedSubdomains.maxItems,
    ),
    autoPublish: options.autoPublish,
    scrape: clampScrapeOptions(options.scrape),
  };
}

function clampMapOptions(options: MapOptions): MapOptions {
  return {
    ...options,
    search: options.search,
    sitemap: options.sitemap,
    includeSubdomains: options.includeSubdomains,
    limit: clampInt(options.limit, SCRAPE_JOB_POLICY.mapLimit.min, SCRAPE_JOB_POLICY.mapLimit.max),
    timeoutMs: clampInt(
      options.timeoutMs,
      SCRAPE_JOB_POLICY.timeoutMs.min,
      SCRAPE_JOB_POLICY.timeoutMs.max,
    ),
  };
}

export function clampOptionsForExecution<T extends ScrapeJobRequestOptions>(options: T): T {
  const clamped: ScrapeJobRequestOptions =
    "additionalFormats" in options
      ? clampScrapeOptions(options)
      : "includePaths" in options
        ? clampCrawlOptions(options)
        : clampMapOptions(options);
  return clamped as T;
}
