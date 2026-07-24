import { lookup as nodeLookup } from "node:dns/promises";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { InputFailure } from "@/lib/knowledge/retry";

type DnsAddress = { address: string; family: number };

export type EgressPolicyDependencies = {
  dnsLookup?: (
    hostname: string,
    options: { all: true; verbatim: true },
  ) => Promise<DnsAddress[]>;
};

class EgressPolicyError extends InputFailure {}

function hostnameFromAllowedFixtureOrigin(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    throw new EgressPolicyError(
      "EGRESS_FIXTURE_INVALID",
      "Allowed fixture origin is not a valid URL.",
    );
  }
}

export function publicAddress(address: string) {
  try {
    const parsed = ipaddr.parse(address);
    return address !== "169.254.169.254" && parsed.range() === "unicast";
  } catch {
    return false;
  }
}

function isAmbiguousNumeric(hostname: string): boolean {
  if (isIP(hostname) !== 0) return true;
  if (/^0x[0-9a-f]+$/i.test(hostname)) return true;
  if (/^[1-9]\d{1,10}$/.test(hostname)) return true;
  if (/^0[0-7]+(?:\.[0-7]+){0,3}$/.test(hostname)) return true;
  return false;
}

export async function validateEgressHostname(
  hostname: string,
  dependencies: EgressPolicyDependencies = {},
  allowedFixtureOrigin?: string,
): Promise<void> {
  if (hostname.includes("@")) {
    throw new EgressPolicyError(
      "EGRESS_CREDENTIALS",
      "Hostname must not contain credentials.",
    );
  }

  if (isAmbiguousNumeric(hostname)) {
    throw new EgressPolicyError(
      "EGRESS_IP_LITERAL",
      "Hostname must not be an IP literal or ambiguous numeric notation.",
    );
  }

  if (allowedFixtureOrigin) {
    const fixtureHostname = hostnameFromAllowedFixtureOrigin(allowedFixtureOrigin);
    if (hostname === fixtureHostname) return;
  }

  const dnsLookup = dependencies.dnsLookup
    ?? (nodeLookup as unknown as (
      hostname: string,
      options: { all: true; verbatim: true },
    ) => Promise<DnsAddress[]>);

  const resolvedAddresses = await dnsLookup(hostname, { all: true, verbatim: true });
  if (!resolvedAddresses.length) {
    throw new EgressPolicyError(
      "EGRESS_DNS_FAILED",
      "Hostname did not resolve to any address.",
    );
  }
  if (resolvedAddresses.some(({ address }) => !publicAddress(address))) {
    throw new EgressPolicyError(
      "EGRESS_PRIVATE_ADDRESS",
      "Hostname resolved to a non-public address.",
    );
  }
}
