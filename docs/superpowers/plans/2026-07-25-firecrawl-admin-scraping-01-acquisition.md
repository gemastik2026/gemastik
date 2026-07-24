# Firecrawl Acquisition Boundary Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provide deterministic URL identity, SSRF/domain/path enforcement, normalized content checksums, a fixture-locked Firecrawl v2 adapter, and a pinned internal-only Firecrawl deployment.

**Architecture:** The platform validates every seed/discovered/canonical/asset/redirect URL before passing it to Firecrawl and validates every returned final URL again. The adapter exposes only four server-owned operations and normalizes upstream pagination/errors into platform types; Compose builds the reviewed Firecrawl commit and runs API, queue workers, Playwright, and queue dependencies without host ports.

**Tech Stack:** TypeScript 6, Zod 4, Cheerio 1.2, Turndown 7.2, ipaddr.js, Undici, Vitest, Docker Compose, Firecrawl v2.11.0 commit `ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5`.

## Global Constraints

- Browser requests never contain raw Firecrawl options.
- Allowed domains/subdomains and paths are explicit; external links are never followed implicitly.
- URL fragments and known tracking parameters are removed; meaningful query parameters remain sorted.
- Only ports 80 and 443 are allowed.
- Every DNS result must be public unicast; redirects and final URLs are revalidated.
- Raw checksum is artifact integrity; normalized checksum is semantic change.
- Firecrawl publishes no host port and is callable only by `platform-scraping-worker`.
- Firecrawl Cloud and a direct-download fallback are not used for new scraping runs.
- Firecrawl release/commit changes require contract, SSRF, E2E, recovery, and license gates.

---

### Task 1: Implement canonical URL and scope policy

**Files:**
- Create: `systems/platform/web/lib/web-scraping/url-policy.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-url-policy.test.ts`
- Modify: `systems/platform/web/lib/web-scraping/schema.ts`

**Interfaces:**
- Consumes: `allowedDomains`, `includePaths`, and `excludePaths` from `ScrapeConfigInput`.
- Produces:
  - `canonicalizeUrl(rawUrl: string): string`
  - `assertUrlAllowed(rawUrl: string, policy: UrlScopePolicy, dependencies?: UrlSecurityDependencies): Promise<ValidatedUrl>`
  - `acceptCanonicalUrl(candidate: string | null, policy: UrlScopePolicy, dependencies?: UrlSecurityDependencies): Promise<string | null>`

- [ ] **Step 1: Write the failing policy tests**

Create `systems/platform/web/tests/unit/web-scrape-url-policy.test.ts`:

```typescript
import { describe, expect, it, vi } from "vitest";
import {
  acceptCanonicalUrl,
  assertUrlAllowed,
  canonicalizeUrl,
} from "@/lib/web-scraping/url-policy";

const publicDns = vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]);
const policy = {
  allowedDomains: ["ppid.bojonegorokab.go.id", "*.cdn.bojonegorokab.go.id"],
  includePaths: ["/berita*"],
  excludePaths: ["/berita/admin*"],
};

describe("web scrape URL policy", () => {
  it("keeps pagination, removes tracking and fragments, and sorts queries", () => {
    expect(canonicalizeUrl(
      "HTTPS://PPID.BOJONEGOROKAB.GO.ID:443/berita?utm_source=x&page=2&b=1#top",
    )).toBe("https://ppid.bojonegorokab.go.id/berita?b=1&page=2");
  });

  it("enforces explicit host, subdomain, path, and port policy", async () => {
    await expect(assertUrlAllowed(
      "https://ppid.bojonegorokab.go.id/berita?page=2",
      policy,
      { dnsLookup: publicDns },
    )).resolves.toMatchObject({ hostname: "ppid.bojonegorokab.go.id" });
    await expect(assertUrlAllowed(
      "https://images.cdn.bojonegorokab.go.id/berita/a.png",
      policy,
      { dnsLookup: publicDns },
    )).resolves.toBeDefined();
    for (const url of [
      "https://evil.example/berita",
      "https://ppid.bojonegorokab.go.id/admin",
      "https://ppid.bojonegorokab.go.id/berita/admin/users",
      "https://ppid.bojonegorokab.go.id:8443/berita",
    ]) await expect(assertUrlAllowed(url, policy, { dnsLookup: publicDns })).rejects.toBeDefined();
  });

  it("rejects every private address and unsafe canonical", async () => {
    for (const address of [
      "127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.0.1",
      "169.254.169.254", "::1", "fc00::1", "fe80::1",
    ]) {
      await expect(assertUrlAllowed(
        "https://ppid.bojonegorokab.go.id/berita",
        policy,
        { dnsLookup: vi.fn(async () => [{ address, family: address.includes(":") ? 6 : 4 }]) },
      )).rejects.toMatchObject({ code: "URL_PRIVATE_ADDRESS" });
    }
    await expect(acceptCanonicalUrl(
      "https://evil.example/article",
      policy,
      { dnsLookup: publicDns },
    )).resolves.toBeNull();
  });
});
```

- [ ] **Step 2: Run the test and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/web-scrape-url-policy.test.ts
```

Expected: FAIL with `Cannot find module '@/lib/web-scraping/url-policy'`.

- [ ] **Step 3: Implement the policy**

Create `systems/platform/web/lib/web-scraping/url-policy.ts`:

```typescript
import { lookup as nodeLookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import { InputFailure } from "@/lib/knowledge/retry";

const TRACKING = new Set([
  "fbclid", "gclid", "mc_cid", "mc_eid",
  "utm_campaign", "utm_content", "utm_medium", "utm_source", "utm_term",
]);

export type UrlScopePolicy = {
  allowedDomains: string[];
  includePaths: string[];
  excludePaths: string[];
};
export type UrlSecurityDependencies = {
  dnsLookup?: typeof nodeLookup;
};
export type ValidatedUrl = {
  canonicalUrl: string;
  hostname: string;
  addresses: Array<{ address: string; family: number }>;
};

class ScrapeUrlError extends InputFailure {}

function glob(pattern: string) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`);
}

function hostAllowed(hostname: string, entries: string[]) {
  return entries.some((entry) => entry.startsWith("*.")
    ? hostname.endsWith(entry.slice(1)) && hostname !== entry.slice(2)
    : hostname === entry);
}

function publicAddress(address: string) {
  try {
    const parsed = ipaddr.parse(address);
    return address !== "169.254.169.254" && parsed.range() === "unicast";
  } catch {
    return false;
  }
}

export function canonicalizeUrl(rawUrl: string): string {
  let url: URL;
  try { url = new URL(rawUrl); }
  catch { throw new ScrapeUrlError("URL_INVALID", "URL is invalid."); }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new ScrapeUrlError("URL_PROTOCOL", "URL must use HTTP or HTTPS.");
  }
  if (url.username || url.password) {
    throw new ScrapeUrlError("URL_CREDENTIALS", "URL credentials are not allowed.");
  }
  url.hostname = url.hostname.toLowerCase();
  url.hash = "";
  for (const name of [...url.searchParams.keys()]) {
    if (TRACKING.has(name.toLowerCase())) url.searchParams.delete(name);
  }
  const sorted = [...url.searchParams.entries()].sort(([ak, av], [bk, bv]) =>
    ak.localeCompare(bk) || av.localeCompare(bv));
  url.search = "";
  for (const [name, value] of sorted) url.searchParams.append(name, value);
  return url.toString();
}

export async function assertUrlAllowed(
  rawUrl: string,
  policy: UrlScopePolicy,
  dependencies: UrlSecurityDependencies = {},
): Promise<ValidatedUrl> {
  const canonicalUrl = canonicalizeUrl(rawUrl);
  const url = new URL(canonicalUrl);
  if ((url.protocol === "http:" && url.port && url.port !== "80")
    || (url.protocol === "https:" && url.port && url.port !== "443")) {
    throw new ScrapeUrlError("URL_PORT", "URL port is not allowed.");
  }
  if (!hostAllowed(url.hostname, policy.allowedDomains.map((value) => value.toLowerCase()))) {
    throw new ScrapeUrlError("URL_DOMAIN", "URL domain is outside the configuration.");
  }
  const path = `${url.pathname}${url.search}`;
  if (policy.includePaths.length && !policy.includePaths.some((value) => glob(value).test(path))) {
    throw new ScrapeUrlError("URL_PATH", "URL path is outside the include policy.");
  }
  if (policy.excludePaths.some((value) => glob(value).test(path))) {
    throw new ScrapeUrlError("URL_PATH", "URL path is excluded.");
  }
  const dnsLookup = dependencies.dnsLookup ?? nodeLookup;
  const addresses = await dnsLookup(url.hostname, { all: true, verbatim: true });
  if (!addresses.length) throw new ScrapeUrlError("URL_DNS", "URL hostname did not resolve.");
  if (addresses.some(({ address }) => !publicAddress(address))) {
    throw new ScrapeUrlError("URL_PRIVATE_ADDRESS", "URL address is not public.");
  }
  return { canonicalUrl, hostname: url.hostname, addresses };
}

export async function acceptCanonicalUrl(
  candidate: string | null,
  policy: UrlScopePolicy,
  dependencies: UrlSecurityDependencies = {},
): Promise<string | null> {
  if (!candidate) return null;
  try {
    return (await assertUrlAllowed(candidate, policy, dependencies)).canonicalUrl;
  } catch {
    return null;
  }
}
```

Update the `domain` expression in `systems/platform/web/lib/web-scraping/schema.ts`:

```typescript
const domain = z.string().trim().toLowerCase()
  .regex(/^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);
```

- [ ] **Step 4: Run tests and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-url-policy.test.ts \
  tests/unit/url-policy.test.ts
```

Expected: PASS; the existing single-URL downloader remains green.

```bash
git add systems/platform/web/lib/web-scraping/url-policy.ts \
  systems/platform/web/lib/web-scraping/schema.ts \
  systems/platform/web/tests/unit/web-scrape-url-policy.test.ts
git commit -m "feat(scraping): enforce canonical URL scope"
```

### Task 2: Normalize main content and detect semantic change

**Files:**
- Modify: `systems/platform/web/package.json`
- Modify: `package-lock.json`
- Create: `systems/platform/web/lib/web-scraping/normalize.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-normalize.test.ts`

**Interfaces:**
- Consumes: Firecrawl HTML/Markdown and validated safe selectors.
- Produces: `normalizeAcquiredContent(input): NormalizedContent`.

- [ ] **Step 1: Write the failing normalization test**

Create `systems/platform/web/tests/unit/web-scrape-normalize.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { normalizeAcquiredContent } from "@/lib/web-scraping/normalize";

describe("scrape normalization", () => {
  it("removes configured chrome and rotating noise before checksumming", () => {
    const first = normalizeAcquiredContent({
      html: "<nav>Menu</nav><main><h1>FAQ</h1><p>Jawaban tetap.</p><span class='counter'>17</span></main><footer>2025</footer>",
      markdown: "# FAQ\n\nJawaban tetap.",
      selectors: ["nav", "footer", ".counter"],
    });
    const second = normalizeAcquiredContent({
      html: "<nav>Menu baru</nav><main><h1>FAQ</h1><p>Jawaban tetap.</p><span class='counter'>99</span></main><footer>2026</footer>",
      markdown: "# FAQ\n\nJawaban tetap.",
      selectors: ["nav", "footer", ".counter"],
    });
    expect(first.markdown).toBe("# FAQ\n\nJawaban tetap.");
    expect(first.normalizedChecksum).toBe(second.normalizedChecksum);
    expect(first.rawChecksum).not.toBe(second.rawChecksum);
  });
});
```

- [ ] **Step 2: Run the test and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/web-scrape-normalize.test.ts
```

Expected: FAIL with missing `normalizeAcquiredContent`.

- [ ] **Step 3: Add the Markdown conversion dependency**

Run:

```bash
npm install --workspace @gemastik/platform-web turndown@7.2.0
npm install --workspace @gemastik/platform-web --save-dev @types/turndown@5.0.5
```

Expected: `package.json` and root `package-lock.json` contain the exact versions.

- [ ] **Step 4: Implement deterministic normalization**

Create `systems/platform/web/lib/web-scraping/normalize.ts`:

```typescript
import { createHash } from "node:crypto";
import * as cheerio from "cheerio";
import TurndownService from "turndown";

export type NormalizedContent = {
  rawBytes: Uint8Array;
  markdown: string;
  rawChecksum: string;
  normalizedChecksum: string;
};

const hash = (value: Uint8Array | string) =>
  createHash("sha256").update(value).digest("hex");

export function normalizeAcquiredContent(input: {
  html: string;
  markdown: string;
  selectors: string[];
}): NormalizedContent {
  const rawBytes = new TextEncoder().encode(input.html);
  const $ = cheerio.load(input.html);
  $("script,style,noscript,template,nav,footer").remove();
  for (const selector of input.selectors) $(selector).remove();
  const root = $("main,article,[role=main]").first();
  const content = root.length ? root.html() ?? "" : $("body").html() ?? "";
  const turndown = new TurndownService({
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "_",
    strongDelimiter: "**",
  });
  const converted = turndown.turndown(content)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const markdown = converted || input.markdown
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return {
    rawBytes,
    markdown,
    rawChecksum: hash(rawBytes),
    normalizedChecksum: hash(markdown),
  };
}
```

- [ ] **Step 5: Run tests and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/web-scrape-normalize.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: PASS.

```bash
git add systems/platform/web/package.json package-lock.json \
  systems/platform/web/lib/web-scraping/normalize.ts \
  systems/platform/web/tests/unit/web-scrape-normalize.test.ts
git commit -m "feat(scraping): normalize acquired page content"
```

### Task 3: Add bounded original asset acquisition

**Files:**
- Create: `systems/platform/web/lib/web-scraping/assets.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-assets.test.ts`

**Interfaces:**
- Consumes: eligible links discovered by Firecrawl and the same URL scope policy.
- Produces: `fetchOriginalAsset(input, dependencies): Promise<AcquiredAsset>`.

- [ ] **Step 1: Write failing binary/redirect tests**

Create `systems/platform/web/tests/unit/web-scrape-assets.test.ts`:

```typescript
import { describe, expect, it, vi } from "vitest";
import { fetchOriginalAsset } from "@/lib/web-scraping/assets";

const policy = {
  allowedDomains: ["files.example.go.id"],
  includePaths: ["/public/*"],
  excludePaths: [],
};
const dnsLookup = vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]);

describe("original asset acquisition", () => {
  it("pins DNS, revalidates redirects, verifies PDF magic, and hashes bytes", async () => {
    const pdf = new TextEncoder().encode("%PDF-1.7\n%%EOF");
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(null, {
        status: 302,
        headers: { location: "/public/final.pdf" },
      }))
      .mockResolvedValueOnce(new Response(pdf, {
        headers: { "content-type": "application/pdf" },
      }));
    const asset = await fetchOriginalAsset({
      url: "https://files.example.go.id/public/policy.pdf",
      policy,
      maxBytes: 1024,
      enabledTypes: ["pdf"],
    }, { dnsLookup, fetchImpl });
    expect(asset.finalUrl).toBe("https://files.example.go.id/public/final.pdf");
    expect(asset.mediaType).toBe("application/pdf");
    expect(asset.bytes).toEqual(pdf);
    expect(asset.rawChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(dnsLookup).toHaveBeenCalledTimes(2);
  });

  it("rejects MIME/magic mismatch", async () => {
    await expect(fetchOriginalAsset({
      url: "https://files.example.go.id/public/image.png",
      policy,
      maxBytes: 1024,
      enabledTypes: ["png"],
    }, {
      dnsLookup,
      fetchImpl: vi.fn(async () => new Response(
        new TextEncoder().encode("<html>not an image</html>"),
        { headers: { "content-type": "image/png" } },
      )),
    })).rejects.toMatchObject({ code: "ASSET_MAGIC_INVALID" });
  });
});
```

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/web-scrape-assets.test.ts
```

Expected: missing asset module.

- [ ] **Step 3: Implement the bounded downloader**

Create `assets.ts` by reusing the pinned-dispatcher pattern from
`lib/knowledge/url-policy.ts`. Export:

```typescript
export type AcquiredAsset = {
  kind: "asset";
  sourceUrl: string;
  finalUrl: string;
  publicationDate: string | null;
  mediaType:
    | "application/pdf" | "image/png" | "image/jpeg" | "image/webp"
    | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    | "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  bytes: Uint8Array;
  rawChecksum: string;
};
```

`fetchOriginalAsset` accepts an optional validated parent-page publication date,
uses it for linked assets, and otherwise accepts `Last-Modified` only when it is
a valid non-future HTTP date. It performs at most three manual redirects, calls
`assertUrlAllowed` and a fresh pinned DNS dispatcher for every hop, accepts only
the enabled extension/media mapping, streams no more than `maxBytes`, and checks
these signatures:

```typescript
const magic = {
  "application/pdf": (bytes: Uint8Array) =>
    new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-",
  "image/png": (bytes: Uint8Array) =>
    Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from("89504e470d0a1a0a", "hex")),
  "image/jpeg": (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xd8,
  "image/webp": (bytes: Uint8Array) =>
    new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF"
    && new TextDecoder().decode(bytes.subarray(8, 12)) === "WEBP",
  office: (bytes: Uint8Array) =>
    bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04,
};
```

Office ZIP structure receives full validation in Plan 03. The platform
downloader still rejects encryption flags and a declared/streamed archive beyond
the configured byte limit.

- [ ] **Step 4: Run tests and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-assets.test.ts \
  tests/unit/url-policy.test.ts
```

Expected: PASS.

```bash
git add systems/platform/web/lib/web-scraping/assets.ts \
  systems/platform/web/tests/unit/web-scrape-assets.test.ts
git commit -m "feat(scraping): acquire bounded original assets"
```

### Task 4: Add a fixture-locked Firecrawl v2 adapter

**Files:**
- Create: `systems/platform/web/lib/firecrawl/contracts.ts`
- Create: `systems/platform/web/lib/firecrawl/client.ts`
- Create: `systems/platform/web/tests/fixtures/firecrawl/scrape.json`
- Create: `systems/platform/web/tests/fixtures/firecrawl/map.json`
- Create: `systems/platform/web/tests/fixtures/firecrawl/batch-start.json`
- Create: `systems/platform/web/tests/fixtures/firecrawl/job-page.json`
- Create: `systems/platform/web/tests/fixtures/firecrawl/job-partial-error.json`
- Create: `systems/platform/web/tests/contract/firecrawl-adapter.test.ts`

**Interfaces:**
- Consumes: only server-produced `FirecrawlScrapeRequest`, `FirecrawlMapRequest`, `FirecrawlBatchRequest`, and `FirecrawlCrawlRequest`.
- Produces:
  - `scrape(request, signal): Promise<FirecrawlDocument>`
  - `map(request, signal): Promise<FirecrawlDiscovery[]>`
  - `startBatch(request, signal): Promise<{ jobId: string }>`
  - `startCrawl(request, signal): Promise<{ jobId: string }>`
  - `getJobPage(jobId, cursor, signal): Promise<FirecrawlJobPage>`
  - `cancel(jobId, signal): Promise<void>`

- [ ] **Step 1: Capture pinned response fixtures**

Create language-neutral JSON fixtures from the v2.11.0 API shapes. The scrape fixture must contain `data.markdown`, `data.html`, and metadata `sourceURL`, `url`, `statusCode`, and `title`. The job fixtures must cover cursor pagination, per-document errors, `completed`, `failed`, and `cancelled`.

Example `systems/platform/web/tests/fixtures/firecrawl/scrape.json`:

```json
{
  "success": true,
  "data": {
    "markdown": "# FAQ\n\nJawaban.",
    "html": "<main><h1>FAQ</h1><p>Jawaban.</p></main>",
    "metadata": {
      "title": "FAQ",
      "sourceURL": "https://example.go.id/faq",
      "url": "https://example.go.id/faq",
      "statusCode": 200,
      "language": "id"
    }
  }
}
```

- [ ] **Step 2: Write the failing adapter contract test**

Create `systems/platform/web/tests/contract/firecrawl-adapter.test.ts`:

```typescript
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FirecrawlClient } from "@/lib/firecrawl/client";

const fixture = (name: string) => JSON.parse(readFileSync(
  resolve(process.cwd(), "tests/fixtures/firecrawl", name),
  "utf8",
));

describe("pinned Firecrawl v2 adapter", () => {
  it("sends server-owned scrape options and normalizes the document", async () => {
    const fetchImpl = vi.fn(async () => Response.json(fixture("scrape.json")));
    const client = new FirecrawlClient({
      baseUrl: "http://firecrawl-api:3002",
      fetchImpl,
    });
    const document = await client.scrape({
      url: "https://example.go.id/faq",
      excludeTags: ["nav", "footer"],
    }, AbortSignal.timeout(1000));
    expect(document.finalUrl).toBe("https://example.go.id/faq");
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(body).toEqual({
      url: "https://example.go.id/faq",
      formats: ["markdown", "html", "links"],
      onlyMainContent: true,
      excludeTags: ["nav", "footer"],
      headers: {
        "User-Agent": "GemastikPublicKnowledgeBot/1.0",
      },
      waitFor: 0,
      timeout: 30000,
    });
  });

  it("never exposes a robots bypass and fixes crawl conduct server-side", async () => {
    const fetchImpl = vi.fn(async () => Response.json({
      success: true,
      id: "fc-job-1",
      url: "http://firecrawl-api:3002/v2/crawl/fc-job-1",
    }));
    const client = new FirecrawlClient({
      baseUrl: "http://firecrawl-api:3002",
      fetchImpl,
    });
    await client.startCrawl({
      url: "https://example.go.id",
      limit: 10,
      maxDiscoveryDepth: 2,
      includePaths: ["/public*"],
      excludePaths: ["/admin*"],
    }, AbortSignal.timeout(1000));
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(body).toMatchObject({
      ignoreRobotsTxt: false,
      delay: 1,
      maxConcurrency: 2,
      scrapeOptions: {
        headers: {
          "User-Agent": "GemastikPublicKnowledgeBot/1.0",
        },
      },
    });
    expect(JSON.stringify(body)).not.toContain("robotsUserAgent");
  });

  it("normalizes transient and permanent upstream failures", async () => {
    const transient = new FirecrawlClient({
      baseUrl: "http://firecrawl-api:3002",
      fetchImpl: vi.fn(async () => Response.json({ success: false, error: "busy" }, { status: 503 })),
    });
    await expect(transient.map({
      url: "https://example.go.id",
      limit: 10,
    }, AbortSignal.timeout(1000))).rejects.toMatchObject({
      code: "FIRECRAWL_UNAVAILABLE",
      retryable: true,
    });
  });
});
```

- [ ] **Step 3: Run the test and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/contract/firecrawl-adapter.test.ts
```

Expected: FAIL with missing Firecrawl client.

- [ ] **Step 4: Implement strict contracts and client**

Create `systems/platform/web/lib/firecrawl/contracts.ts` with strict Zod schemas for every fixture and these public types:

```typescript
export type FirecrawlDocument = {
  sourceUrl: string;
  finalUrl: string;
  title: string | null;
  publicationDate: string | null;
  markdown: string;
  html: string;
  links: string[];
  metadata: Record<string, unknown>;
};
export type FirecrawlDiscovery = {
  url: string;
  title: string | null;
  description: string | null;
};
export type FirecrawlJobPage = {
  status: "scraping" | "completed" | "failed" | "cancelled";
  documents: FirecrawlDocument[];
  failures: Array<{ url: string; code: string; retryable: boolean }>;
  nextCursor: string | null;
};
```

Normalize `publicationDate` only from a valid, non-future ISO `publishedTime`
or `date` metadata value; ambiguous locale dates become `null`. This field and
the inherited asset field are the only values used by the worker's
`oldestContentDate` boundary.

Create `systems/platform/web/lib/firecrawl/client.ts` so all requests use `/v2/*`, `redirect: "error"`, JSON content type, a 30-second request timeout joined with the caller signal, a 1 MiB response limit, and Zod parsing. Use these exact operation payloads:

```typescript
const CRAWLER_USER_AGENT = "GemastikPublicKnowledgeBot/1.0";
const CRAWLER_HEADERS = { "User-Agent": CRAWLER_USER_AGENT } as const;
const FIRECRAWL_DOMAIN_CONCURRENCY = 2;
const FIRECRAWL_DOMAIN_DELAY_SECONDS = 1;

const scrapePayload = (request: { url: string; excludeTags: string[] }) => ({
  url: request.url,
  formats: ["markdown", "html", "links"],
  onlyMainContent: true,
  excludeTags: request.excludeTags,
  headers: CRAWLER_HEADERS,
  waitFor: 0,
  timeout: 30_000,
});
const mapPayload = (request: { url: string; limit: number }) => ({
  url: request.url,
  limit: request.limit,
  includeSubdomains: false,
  ignoreQueryParameters: false,
  ignoreRobotsTxt: false,
  delay: FIRECRAWL_DOMAIN_DELAY_SECONDS,
  headers: CRAWLER_HEADERS,
});
const crawlPayload = (request: {
  url: string;
  limit: number;
  maxDiscoveryDepth: number;
  includePaths: string[];
  excludePaths: string[];
}) => ({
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
    headers: CRAWLER_HEADERS,
    timeout: 30_000,
  },
});
```

Batch scrape spreads the same formats, main-content flag, headers, and timeout at
the request root and fixes `maxConcurrency` to
`FIRECRAWL_DOMAIN_CONCURRENCY`. None of the public request types contains
`ignoreRobotsTxt`, `robotsUserAgent`, headers, delay, or concurrency. Firecrawl
v2.11.0 respects robots by default; the adapter always sends
`ignoreRobotsTxt: false` for Map/Crawl, never sends a bypass, and uses the
platform-identifying header for every fetch-capable operation.

Map `429` and `5xx` to `FIRECRAWL_UNAVAILABLE`/retryable, `400` policy/media errors to stable non-retryable codes, malformed responses to `FIRECRAWL_CONTRACT`, and preserve no upstream body in thrown messages or logs.

- [ ] **Step 5: Run contract tests and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/contract/firecrawl-adapter.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: all fixtures parse and every request body matches the server-owned policy.

```bash
git add systems/platform/web/lib/firecrawl \
  systems/platform/web/tests/fixtures/firecrawl \
  systems/platform/web/tests/contract/firecrawl-adapter.test.ts
git commit -m "feat(scraping): add strict Firecrawl v2 adapter"
```

### Task 5: Add the pinned, internal-only Firecrawl stack

**Files:**
- Create: `systems/platform/firecrawl/upstream.lock.json`
- Create: `systems/platform/web/lib/web-scraping/egress-policy.ts`
- Create: `systems/platform/web/worker/scraping-egress-proxy.ts`
- Modify: `systems/platform/compose.yml`
- Modify: `systems/platform/compose.dev.yml`
- Modify: `systems/platform/.env.example`
- Modify: `systems/platform/web/lib/env.ts`
- Modify: `systems/platform/web/package.json`
- Modify: `systems/platform/web/Dockerfile`
- Create: `systems/platform/web/tests/unit/web-scrape-egress-proxy.test.ts`
- Create: `systems/platform/web/tests/unit/firecrawl-compose.test.ts`

**Interfaces:**
- Consumes: upstream commit `ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5`.
- Produces: internal endpoint `http://firecrawl-api:3002`, reachable from `platform-scraping-worker` only.

- [ ] **Step 1: Write the failing deployment contract test**

Create `systems/platform/web/tests/unit/firecrawl-compose.test.ts`:

```typescript
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";

const compose = YAML.parse(readFileSync(
  resolve(process.cwd(), "../compose.yml"),
  "utf8",
));

describe("self-hosted Firecrawl deployment", () => {
  it("pins upstream and publishes no Firecrawl dependency ports", () => {
    const names = [
      "firecrawl-api", "firecrawl-worker", "firecrawl-nuq-worker",
      "firecrawl-playwright", "firecrawl-redis", "firecrawl-rabbitmq",
      "firecrawl-postgres", "firecrawl-egress-proxy",
    ];
    for (const name of names) {
      expect(compose.services[name]).toBeDefined();
      expect(compose.services[name].ports ?? []).toEqual([]);
    }
    expect(JSON.stringify(compose)).toContain("ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5");
    expect(compose.services["platform-web"].environment.FIRECRAWL_BASE_URL).toBeUndefined();
    expect(compose.services["platform-knowledge-worker"].environment.FIRECRAWL_BASE_URL).toBeUndefined();
    expect(compose.services["platform-scraping-worker"].environment.FIRECRAWL_BASE_URL)
      .toBe("http://firecrawl-api:3002");
    const publicEgressServices = Object.entries(compose.services)
      .filter(([, service]) => (service.networks ?? []).includes("firecrawl-egress"))
      .map(([name]) => name);
    expect(publicEgressServices).toEqual(["firecrawl-egress-proxy"]);
  });
});
```

- [ ] **Step 2: Run the test and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/firecrawl-compose.test.ts
```

Expected: FAIL because the services do not exist.

- [ ] **Step 3: Record the reviewed upstream lock**

Create `systems/platform/firecrawl/upstream.lock.json`:

```json
{
  "repository": "https://github.com/firecrawl/firecrawl",
  "tag": "v2.11.0",
  "commit": "ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5",
  "license": "AGPL-3.0",
  "reviewedAt": "2026-07-25",
  "localModifications": false
}
```

- [ ] **Step 4: Add a DNS-pinning Firecrawl egress proxy**

Create `egress-policy.ts` and `scraping-egress-proxy.ts`. The proxy supports
absolute-form HTTP requests and HTTPS `CONNECT` only on ports 80/443. For every
new connection it:

1. parses a hostname with no credentials or ambiguous numeric notation;
2. resolves all A/AAAA results with an injected resolver;
3. rejects the request if any answer is loopback, private, link-local,
   multicast, reserved, or metadata space;
4. selects one validated address and opens the upstream socket to that IP,
   retaining the original hostname for HTTP `Host` and TLS SNI;
5. caps headers, connection time, idle time, and tunnel bytes; and
6. re-runs the full process for every redirected/new browser request.

No upstream request performs a second hostname resolution. Fail closed on mixed
public/non-public answers. Export the resolver/socket factory for unit tests. In
`web-scrape-egress-proxy.test.ts`, prove public IPv4/IPv6 succeeds and each
private/loopback/link-local/metadata/mixed-answer/DNS-rebinding fixture is
rejected before `connect` runs.

Add:

```json
"worker:scraping-egress-proxy": "tsx --env-file-if-exists=.env.local --conditions=react-server worker/scraping-egress-proxy.ts"
```

Add a non-root, read-only Dockerfile target for that command. The service has no
host port and is the only Firecrawl component attached to
`firecrawl-egress`; Firecrawl API/workers/Playwright reach it on
`firecrawl-backend`.

- [ ] **Step 5: Add internal services to Platform Compose**

Add anchors and services to `systems/platform/compose.yml`:

```yaml
x-firecrawl-build: &firecrawl-build
  context: https://github.com/firecrawl/firecrawl.git#ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5
  dockerfile: apps/api/Dockerfile
x-firecrawl-env: &firecrawl-env
  REDIS_URL: redis://firecrawl-redis:6379
  REDIS_RATE_LIMIT_URL: redis://firecrawl-redis:6379
  PLAYWRIGHT_MICROSERVICE_URL: http://firecrawl-playwright:3000/scrape
  POSTGRES_HOST: firecrawl-postgres
  POSTGRES_PORT: 5432
  POSTGRES_USER: firecrawl
  POSTGRES_PASSWORD: ${FIRECRAWL_POSTGRES_PASSWORD}
  POSTGRES_DB: firecrawl
  NUQ_RABBITMQ_URL: amqp://firecrawl-rabbitmq:5672
  USE_DB_AUTHENTICATION: "false"
  CRAWL_CONCURRENT_REQUESTS: ${FIRECRAWL_CRAWL_CONCURRENCY:-4}
  MAX_CONCURRENT_JOBS: ${FIRECRAWL_MAX_CONCURRENT_JOBS:-2}
  BROWSER_POOL_SIZE: ${FIRECRAWL_BROWSER_POOL_SIZE:-2}
  PROXY_SERVER: http://firecrawl-egress-proxy:3128
  LOGGING_LEVEL: info

services:
  firecrawl-api:
    build: *firecrawl-build
    command: node dist/src/index.js
    environment:
      <<: *firecrawl-env
      HOST: 0.0.0.0
      PORT: 3002
      NUQ_POD_NAME: api
    networks: [platform-scraping, firecrawl-backend]
    read_only: true
    tmpfs: ["/tmp:size=256m"]
    pids_limit: 128
    mem_limit: 1g
    cpus: 1.0
    healthcheck:
      test: ["CMD", "curl", "-fsS", "http://127.0.0.1:3002/test"]
      interval: 10s
      timeout: 3s
      retries: 12

  firecrawl-worker:
    build: *firecrawl-build
    command: node dist/src/services/queue-worker.js
    environment:
      <<: *firecrawl-env
      WORKER_PORT: 3005
      NUQ_POD_NAME: worker
    networks: [firecrawl-backend]
    read_only: true
    tmpfs: ["/tmp:size=512m"]
    pids_limit: 256
    mem_limit: 2g
    cpus: 2.0

  firecrawl-nuq-worker:
    build: *firecrawl-build
    command: node dist/src/services/worker/nuq-worker.js
    environment:
      <<: *firecrawl-env
      NUQ_WORKER_PORT: 3006
      NUQ_POD_NAME: nuq-worker-0
    networks: [firecrawl-backend]
    read_only: true
    tmpfs: ["/tmp:size=512m"]
    pids_limit: 256
    mem_limit: 2g
    cpus: 2.0

  firecrawl-extract-worker:
    build: *firecrawl-build
    command: node dist/src/services/extract-worker.js
    environment:
      <<: *firecrawl-env
      EXTRACT_WORKER_PORT: 3004
      NUQ_POD_NAME: extract-worker
    networks: [firecrawl-backend]
    read_only: true
    tmpfs: ["/tmp:size=512m"]
    pids_limit: 256
    mem_limit: 2g
    cpus: 2.0

  firecrawl-nuq-prefetch-worker:
    build: *firecrawl-build
    command: node dist/src/services/worker/nuq-prefetch-worker.js
    environment:
      <<: *firecrawl-env
      NUQ_PREFETCH_WORKER_PORT: 3011
      NUQ_PREFETCH_REPLICAS: 1
      NUQ_POD_NAME: nuq-prefetch-worker-0
    networks: [firecrawl-backend]
    read_only: true
    tmpfs: ["/tmp:size=512m"]
    pids_limit: 256
    mem_limit: 1g
    cpus: 1.0

  firecrawl-nuq-reconciler:
    build: *firecrawl-build
    command: node dist/src/services/worker/nuq-reconciler-worker.js
    environment:
      <<: *firecrawl-env
      NUQ_RECONCILER_WORKER_PORT: 3012
      NUQ_POD_NAME: nuq-reconciler-worker-0
    networks: [firecrawl-backend]
    read_only: true
    tmpfs: ["/tmp:size=256m"]
    pids_limit: 128
    mem_limit: 512m
    cpus: 0.5

  firecrawl-playwright:
    build:
      context: https://github.com/firecrawl/firecrawl.git#ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5
      dockerfile: apps/playwright-service-ts/Dockerfile
    environment:
      PORT: 3000
      MAX_CONCURRENT_PAGES: ${FIRECRAWL_CRAWL_CONCURRENCY:-4}
      BLOCK_MEDIA: "false"
      ALLOW_LOCAL_WEBHOOKS: "false"
      PROXY_SERVER: http://firecrawl-egress-proxy:3128
    networks: [firecrawl-backend]
    security_opt: ["no-new-privileges:true"]
    cap_drop: ["ALL"]
    read_only: true
    tmpfs: ["/tmp:size=1g"]
    pids_limit: 256
    mem_limit: 2g
    cpus: 1.5

  firecrawl-egress-proxy:
    build:
      context: ./web
      target: scraping-egress-proxy
    command: npm run worker:scraping-egress-proxy --workspace @gemastik/platform-web
    environment:
      SCRAPING_EGRESS_PROXY_HOST: 0.0.0.0
      SCRAPING_EGRESS_PROXY_PORT: 3128
      SCRAPING_EGRESS_CONNECT_TIMEOUT_MS: 10000
      SCRAPING_EGRESS_IDLE_TIMEOUT_MS: 30000
      SCRAPING_EGRESS_MAX_TUNNEL_BYTES: 104857600
    networks: [firecrawl-backend, firecrawl-egress]
    security_opt: ["no-new-privileges:true"]
    cap_drop: ["ALL"]
    read_only: true
    tmpfs: ["/tmp:size=64m"]
    pids_limit: 64
    mem_limit: 256m
    cpus: 0.5

  firecrawl-redis:
    image: redis:7.4.5-alpine
    command: redis-server --save "" --appendonly no
    networks: [firecrawl-backend]
    read_only: true
    tmpfs: ["/data:size=256m"]
    mem_limit: 256m

  firecrawl-rabbitmq:
    image: rabbitmq:3.13.7-alpine
    networks: [firecrawl-backend]
    read_only: true
    tmpfs: ["/var/lib/rabbitmq:size=512m"]
    mem_limit: 512m
    healthcheck:
      test: ["CMD", "rabbitmq-diagnostics", "-q", "check_running"]
      interval: 5s
      timeout: 5s
      retries: 12

  firecrawl-postgres:
    image: postgres:16.6-alpine
    environment:
      POSTGRES_USER: firecrawl
      POSTGRES_PASSWORD: ${FIRECRAWL_POSTGRES_PASSWORD}
      POSTGRES_DB: firecrawl
    networks: [firecrawl-backend]
    volumes: [firecrawl_postgres:/var/lib/postgresql/data]
    mem_limit: 512m
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U firecrawl -d firecrawl"]
      interval: 5s
      timeout: 5s
      retries: 12

networks:
  platform-scraping:
    internal: true
  firecrawl-backend:
    internal: true
  firecrawl-egress: {}

volumes:
  firecrawl_postgres:
```

Extend the compose test's `names` array with `firecrawl-extract-worker`,
`firecrawl-nuq-prefetch-worker`, and `firecrawl-nuq-reconciler`. Assert that
every Firecrawl fetch-capable service receives the proxy setting and only
`firecrawl-egress-proxy` joins `firecrawl-egress`.

- [ ] **Step 6: Add worker-only environment validation**

Add to `systems/platform/.env.example`:

```dotenv
FIRECRAWL_BASE_URL=http://firecrawl-api:3002
FIRECRAWL_POSTGRES_PASSWORD=replace-with-at-least-32-random-characters
FIRECRAWL_CRAWL_CONCURRENCY=4
FIRECRAWL_MAX_CONCURRENT_JOBS=2
FIRECRAWL_BROWSER_POOL_SIZE=2
SCRAPING_GLOBAL_CONCURRENCY=2
SCRAPING_INSTITUTION_CONCURRENCY=1
```

Add a separate exported `scrapingWorkerEnv()` to `systems/platform/web/lib/env.ts`; it extends `serverSchema` with a literal internal hostname:

```typescript
const scrapingWorkerSchema = serverSchema.extend({
  FIRECRAWL_BASE_URL: z.url().refine(
    (value) => new URL(value).hostname === "firecrawl-api",
    "FIRECRAWL_BASE_URL must use the internal Firecrawl service",
  ),
  SCRAPING_GLOBAL_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  SCRAPING_INSTITUTION_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
});
```

Add a separate minimal `scrapingEgressProxyEnv()` schema for host, port,
connection/idle/byte limits, `NODE_ENV`, and optional
`FIRECRAWL_TEST_FIXTURE_ORIGIN`. Its refinement rejects the fixture origin
unless `NODE_ENV === "test"`; the proxy then compares the complete normalized
origin and hostname exactly, never by suffix. The proxy schema does not inherit
Supabase, LightRAG, or Firecrawl credentials.

Do not add Firecrawl variables to `serverEnv()`, `platform-web`, or `platform-knowledge-worker`.

- [ ] **Step 7: Verify rendered Compose and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/firecrawl-compose.test.ts
npm test --workspace @gemastik/platform-web -- tests/unit/web-scrape-egress-proxy.test.ts
docker compose -f systems/platform/compose.yml --env-file systems/platform/.env.example config
npm run verify:compose
```

Expected: PASS; rendered Firecrawl services have no `ports`; only the scraping
worker shares `platform-scraping`, and only the egress proxy shares
`firecrawl-egress`.

```bash
git add systems/platform/firecrawl/upstream.lock.json \
  systems/platform/web/lib/web-scraping/egress-policy.ts \
  systems/platform/web/worker/scraping-egress-proxy.ts \
  systems/platform/compose.yml systems/platform/compose.dev.yml \
  systems/platform/.env.example systems/platform/web/lib/env.ts \
  systems/platform/web/package.json systems/platform/web/Dockerfile \
  systems/platform/web/tests/unit/web-scrape-egress-proxy.test.ts \
  systems/platform/web/tests/unit/firecrawl-compose.test.ts
git commit -m "feat(platform): add pinned internal Firecrawl stack"
```
