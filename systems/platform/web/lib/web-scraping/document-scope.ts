const PPID_LIST_PATH = "/dokumen-publik";
const PPID_HOST = "ppid.bojonegorokab.go.id";
const PPID_NEWS_HOST = PPID_HOST;
const PPID_NEWS_PATH = "/berita";
const PPID_DIP_SETIAP_SAAT_PATH = "/dip/setiap-saat";
const PPID_REGULASI_PATH = "/regulasi";
const PPID_DOWNLOAD_PATH = /^\/dokumen\/[^/]+\/download\/?$/;
const PPID_REGULASI_DOWNLOAD_PATH = /^\/regulasi\/[^/]+\/download\/?$/;

function parseUrl(value: string, base?: string): URL | null {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

/**
 * Identifies PPID binary download endpoints without needing Firecrawl to
 * inspect the response. This is intentionally limited to the canonical PPID
 * host and HTTPS because these URLs are handed to the raw asset fetcher.
 */
export function isPpidDownloadAssetUrl(candidateUrl: string): boolean {
  const candidate = parseUrl(candidateUrl);
  if (!candidate || candidate.protocol !== "https:" || candidate.hostname !== PPID_HOST)
    return false;
  return (
    PPID_DOWNLOAD_PATH.test(candidate.pathname) ||
    PPID_REGULASI_DOWNLOAD_PATH.test(candidate.pathname)
  );
}

/**
 * The PPID document index pages expose binary download links, but the
 * self-hosted Firecrawl crawl endpoint can remain in `scraping` without
 * producing its first page. These sources use one bounded page scrape for
 * link discovery; the worker still fetches every binary link directly.
 */
export function isPpidDocumentListingSourceUrl(sourceUrl: string): boolean {
  const source = parseUrl(sourceUrl);
  if (!source || source.protocol !== "https:" || source.hostname !== PPID_HOST) return false;
  const path = source.pathname.replace(/\/$/, "");
  return path === PPID_LIST_PATH || path === PPID_REGULASI_PATH;
}

/**
 * Firecrawl may discover document links from a listing page, but it must not
 * request those links itself. The worker fetches them as bytes and forwards
 * them to MinerU instead.
 */
export function ppidDocumentExcludePaths(sourceUrl: string): string[] {
  const source = parseUrl(sourceUrl);
  if (!source || source.protocol !== "https:" || source.hostname !== PPID_HOST) return [];
  const path = source.pathname.replace(/\/$/, "");
  if (path === PPID_LIST_PATH) return ["/dokumen/*"];
  if (path === PPID_REGULASI_PATH) return ["/regulasi/*"];
  return [];
}

export function isPpidDocumentDownloadUrl(sourceUrl: string, candidateUrl: string): boolean {
  const source = parseUrl(sourceUrl);
  const candidate = parseUrl(candidateUrl, sourceUrl);
  if (!source || !candidate) return false;
  return (
    source.protocol === candidate.protocol &&
    source.hostname === candidate.hostname &&
    source.pathname.replace(/\/$/, "") === PPID_LIST_PATH &&
    PPID_DOWNLOAD_PATH.test(candidate.pathname)
  );
}

export function isPpidRegulasiDownloadUrl(sourceUrl: string, candidateUrl: string): boolean {
  const source = parseUrl(sourceUrl);
  const candidate = parseUrl(candidateUrl, sourceUrl);
  if (!source || !candidate) return false;
  return (
    source.protocol === "https:" &&
    candidate.protocol === "https:" &&
    source.hostname === PPID_HOST &&
    candidate.hostname === PPID_HOST &&
    source.pathname.replace(/\/$/, "") === PPID_REGULASI_PATH &&
    PPID_REGULASI_DOWNLOAD_PATH.test(candidate.pathname)
  );
}

export function isPpidDirectDownloadUrl(sourceUrl: string, candidateUrl: string): boolean {
  return (
    isPpidDocumentDownloadUrl(sourceUrl, candidateUrl) ||
    isPpidRegulasiDownloadUrl(sourceUrl, candidateUrl)
  );
}

export function isPpidNewsSourceUrl(sourceUrl: string): boolean {
  const source = parseUrl(sourceUrl);
  if (!source) return false;
  return (
    source.protocol === "https:" &&
    source.hostname === PPID_NEWS_HOST &&
    source.pathname.replace(/\/$/, "") === PPID_NEWS_PATH
  );
}

export function isPpidDipSetiapSaatSourceUrl(sourceUrl: string): boolean {
  const source = parseUrl(sourceUrl);
  if (!source) return false;
  return (
    source.protocol === "https:" &&
    source.hostname === PPID_HOST &&
    source.pathname.replace(/\/$/, "") === PPID_DIP_SETIAP_SAAT_PATH
  );
}

export function isCrawlCandidateInScope(
  sourceUrl: string,
  candidateUrl: string,
  maxPathDepth: number,
): boolean {
  if (isPpidDirectDownloadUrl(sourceUrl, candidateUrl)) return true;
  const source = parseUrl(sourceUrl);
  const candidate = parseUrl(candidateUrl, sourceUrl);
  if (!source || !candidate || source.hostname !== candidate.hostname) return false;

  const sourceSegments = source.pathname.split("/").filter(Boolean);
  const candidateSegments = candidate.pathname.split("/").filter(Boolean);
  return (
    candidateSegments.length >= sourceSegments.length &&
    sourceSegments.every((segment, index) => candidateSegments[index] === segment) &&
    candidateSegments.length - sourceSegments.length <= maxPathDepth
  );
}
