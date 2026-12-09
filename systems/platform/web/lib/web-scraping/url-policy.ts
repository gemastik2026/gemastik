import { lookup as nodeLookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import { InputFailure } from "@/lib/knowledge/retry";

type DnsAddress = { address: string; family: number };

const TRACKING = new Set([
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "utm_campaign",
  "utm_content",
  "utm_medium",
  "utm_source",
  "utm_term",
]);

export type UrlScopePolicy = {
  allowedDomains: string[];
  includePaths: string[];
  excludePaths: string[];
};
export type UrlSecurityDependencies = {
  dnsLookup?: (hostname: string, options: { all: true; verbatim: true }) => Promise<DnsAddress[]>;
};
export type ValidatedUrl = {
  canonicalUrl: string;
  hostname: string;
  addresses: Array<{ address: string; family: number }>;
};

class ScrapeUrlError extends InputFailure {}

/**
 * The scraping fixture lives on a private Docker network.  It is deliberately
 * never a general-purpose private-address escape hatch: the process must be a
 * test process and the URL must match the complete configured origin.
 */
export function testFixtureOrigin(): URL | null {
  const value = process.env.FIRECRAWL_TEST_FIXTURE_ORIGIN;
  if (!value || process.env.NODE_ENV !== "test") return null;
  try {
    const origin = new URL(value);
    if (
      !/^https?:$/.test(origin.protocol) ||
      origin.username ||
      origin.password ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash
    ) {
      return null;
    }
    return origin;
  } catch {
    return null;
  }
}

function isExactTestFixture(url: URL) {
  const origin = testFixtureOrigin();
  return origin !== null && url.origin === origin.origin;
}

function glob(pattern: string) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`);
}

function hostAllowed(hostname: string, entries: string[]) {
  return entries.some((entry) =>
    entry.startsWith("*.")
      ? hostname.endsWith(entry.slice(1)) && hostname !== entry.slice(2)
      : hostname === entry,
  );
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
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ScrapeUrlError("URL_INVALID", "URL is invalid.");
  }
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
  const sorted = [...url.searchParams.entries()].sort(
    ([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv),
  );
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
  const fixtureUrl = isExactTestFixture(url);
  if (
    !fixtureUrl &&
    ((url.protocol === "http:" && url.port && url.port !== "80") ||
      (url.protocol === "https:" && url.port && url.port !== "443"))
  ) {
    throw new ScrapeUrlError("URL_PORT", "URL port is not allowed.");
  }
  if (
    !hostAllowed(
      url.hostname,
      policy.allowedDomains.map((value) => value.toLowerCase()),
    )
  ) {
    throw new ScrapeUrlError("URL_DOMAIN", "URL domain is outside the configuration.");
  }
  const path = `${url.pathname}${url.search}`;
  if (policy.includePaths.length && !policy.includePaths.some((value) => glob(value).test(path))) {
    throw new ScrapeUrlError("URL_PATH", "URL path is outside the include policy.");
  }
  if (policy.excludePaths.some((value) => glob(value).test(path))) {
    throw new ScrapeUrlError("URL_PATH", "URL path is excluded.");
  }
  const lookupOptions = { all: true as const, verbatim: true as const };
  const addresses: DnsAddress[] = dependencies.dnsLookup
    ? await dependencies.dnsLookup(url.hostname, lookupOptions)
    : await nodeLookup(url.hostname, lookupOptions);
  if (!addresses.length) throw new ScrapeUrlError("URL_DNS", "URL hostname did not resolve.");
  if (!fixtureUrl && addresses.some(({ address }) => !publicAddress(address))) {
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
