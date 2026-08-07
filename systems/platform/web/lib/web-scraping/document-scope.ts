const PPID_LIST_PATH = "/dokumen-publik";
const PPID_NEWS_HOST = "ppid.bojonegorokab.go.id";
const PPID_NEWS_PATH = "/berita";
const PPID_DOWNLOAD_PATH = /^\/dokumen\/[^/]+\/download\/?$/;

function parseUrl(value: string, base?: string): URL | null {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

export function isPpidDocumentDownloadUrl(sourceUrl: string, candidateUrl: string): boolean {
  const source = parseUrl(sourceUrl);
  const candidate = parseUrl(candidateUrl, sourceUrl);
  if (!source || !candidate) return false;
  return source.protocol === candidate.protocol
    && source.hostname === candidate.hostname
    && source.pathname.replace(/\/$/, "") === PPID_LIST_PATH
    && PPID_DOWNLOAD_PATH.test(candidate.pathname);
}

export function isPpidNewsSourceUrl(sourceUrl: string): boolean {
  const source = parseUrl(sourceUrl);
  if (!source) return false;
  return source.protocol === "https:"
    && source.hostname === PPID_NEWS_HOST
    && source.pathname.replace(/\/$/, "") === PPID_NEWS_PATH;
}

export function isCrawlCandidateInScope(
  sourceUrl: string,
  candidateUrl: string,
  maxPathDepth: number,
): boolean {
  if (isPpidDocumentDownloadUrl(sourceUrl, candidateUrl)) return true;
  const source = parseUrl(sourceUrl);
  const candidate = parseUrl(candidateUrl, sourceUrl);
  if (!source || !candidate || source.hostname !== candidate.hostname) return false;

  const sourceSegments = source.pathname.split("/").filter(Boolean);
  const candidateSegments = candidate.pathname.split("/").filter(Boolean);
  return candidateSegments.length >= sourceSegments.length
    && sourceSegments.every((segment, index) => candidateSegments[index] === segment)
    && candidateSegments.length - sourceSegments.length <= maxPathDepth;
}
