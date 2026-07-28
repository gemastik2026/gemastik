import { describe, expect, it, vi } from "vitest";
import {
  validateEgressHostname,
  publicAddress,
} from "@/lib/web-scraping/egress-policy";

const publicDns = vi.fn(async () => [
  { address: "8.8.8.8", family: 4 },
]);

const privateDns = (address: string) =>
  vi.fn(async () => [{ address, family: address.includes(":") ? 6 : 4 }]);

describe("validateEgressHostname", () => {
  it("accepts a public IPv4 hostname", async () => {
    await expect(
      validateEgressHostname("example.com", { dnsLookup: publicDns }),
    ).resolves.toBeUndefined();
  });

  it("accepts a public IPv6 hostname", async () => {
    const ipv6Dns = vi.fn(async () => [
      { address: "2606:4700:4700::1111", family: 6 },
    ]);
    await expect(
      validateEgressHostname("ipv6.example", { dnsLookup: ipv6Dns }),
    ).resolves.toBeUndefined();
  });

  it("rejects hostname with credentials", async () => {
    await expect(
      validateEgressHostname("user:pass@example.com"),
    ).rejects.toThrow();
  });

  it("rejects an IP literal hostname (IPv4)", async () => {
    await expect(
      validateEgressHostname("192.168.1.1"),
    ).rejects.toThrow();
  });

  it("rejects an IP literal hostname (IPv6)", async () => {
    await expect(
      validateEgressHostname("::1"),
    ).rejects.toThrow();
  });

  it("rejects loopback address via DNS", async () => {
    await expect(
      validateEgressHostname("localhost", { dnsLookup: privateDns("127.0.0.1") }),
    ).rejects.toThrow();
  });

  it("rejects private address via DNS (10.x)", async () => {
    await expect(
      validateEgressHostname("internal.example", { dnsLookup: privateDns("10.0.0.1") }),
    ).rejects.toThrow();
  });

  it("rejects private address via DNS (172.16.x)", async () => {
    await expect(
      validateEgressHostname("internal.example", { dnsLookup: privateDns("172.16.0.1") }),
    ).rejects.toThrow();
  });

  it("rejects private address via DNS (192.168.x)", async () => {
    await expect(
      validateEgressHostname("internal.example", { dnsLookup: privateDns("192.168.0.1") }),
    ).rejects.toThrow();
  });

  it("rejects link-local address via DNS", async () => {
    await expect(
      validateEgressHostname("linklocal.example", { dnsLookup: privateDns("169.254.1.1") }),
    ).rejects.toThrow();
  });

  it("rejects metadata address (169.254.169.254) via DNS", async () => {
    await expect(
      validateEgressHostname("metadata.example", { dnsLookup: privateDns("169.254.169.254") }),
    ).rejects.toThrow();
  });

  it("rejects multicast address via DNS", async () => {
    await expect(
      validateEgressHostname("multicast.example", { dnsLookup: privateDns("224.0.0.1") }),
    ).rejects.toThrow();
  });

  it("rejects IPv6 loopback via DNS", async () => {
    await expect(
      validateEgressHostname("localhost6", { dnsLookup: privateDns("::1") }),
    ).rejects.toThrow();
  });

  it("rejects IPv6 unique-local via DNS", async () => {
    await expect(
      validateEgressHostname("ula.example", { dnsLookup: privateDns("fc00::1") }),
    ).rejects.toThrow();
  });

  it("rejects IPv6 link-local via DNS", async () => {
    await expect(
      validateEgressHostname("linklocal6.example", { dnsLookup: privateDns("fe80::1") }),
    ).rejects.toThrow();
  });

  it("rejects reserved (234.0.0.1) via DNS", async () => {
    await expect(
      validateEgressHostname("reserved.example", { dnsLookup: privateDns("234.0.0.1") }),
    ).rejects.toThrow();
  });

  it("rejects mixed DNS answers where one is private", async () => {
    const mixedDns = vi.fn(async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ]);
    await expect(
      validateEgressHostname("split.example", { dnsLookup: mixedDns }),
    ).rejects.toThrow();
  });

  it("accepts hostname matching allowedFixtureOrigin when configured", async () => {
    const origin = "http://localhost:3000";
    const previous = process.env.FIRECRAWL_TEST_FIXTURE_ORIGIN;
    process.env.FIRECRAWL_TEST_FIXTURE_ORIGIN = origin;
    await expect(
      validateEgressHostname("localhost", {}, origin),
    ).resolves.toBeUndefined();
    if (previous === undefined) delete process.env.FIRECRAWL_TEST_FIXTURE_ORIGIN; else process.env.FIRECRAWL_TEST_FIXTURE_ORIGIN = previous;
  });

  it("requires the fixture origin port too", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalOrigin = process.env.FIRECRAWL_TEST_FIXTURE_ORIGIN;
    process.env.NODE_ENV = "test";
    process.env.FIRECRAWL_TEST_FIXTURE_ORIGIN = "http://fixture.e2e.test:4100";
    await expect(
      validateEgressHostname("fixture.e2e.test", {}, "http://fixture.e2e.test:4100", 4100),
    ).resolves.toBeUndefined();
    await expect(
      validateEgressHostname("fixture.e2e.test", {}, "http://fixture.e2e.test:4100", 4101),
    ).rejects.toThrow();
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = originalNodeEnv;
    if (originalOrigin === undefined) delete process.env.FIRECRAWL_TEST_FIXTURE_ORIGIN; else process.env.FIRECRAWL_TEST_FIXTURE_ORIGIN = originalOrigin;
  });

  it("rejects hostname that does not match allowedFixtureOrigin", async () => {
    await expect(
      validateEgressHostname("evil.example", {}, "http://localhost:3000"),
    ).rejects.toThrow();
  });

  it("rejects ambiguous numeric hostnames like 0x7f000001", async () => {
    await expect(
      validateEgressHostname("0x7f000001"),
    ).rejects.toThrow();
  });
});

describe("publicAddress", () => {
  it("returns true for public IPv4", () => {
    expect(publicAddress("8.8.8.8")).toBe(true);
  });

  it("returns false for loopback", () => {
    expect(publicAddress("127.0.0.1")).toBe(false);
  });

  it("returns false for private 10.x", () => {
    expect(publicAddress("10.0.0.1")).toBe(false);
  });

  it("returns false for private 172.16.x", () => {
    expect(publicAddress("172.16.0.1")).toBe(false);
  });

  it("returns false for private 192.168.x", () => {
    expect(publicAddress("192.168.0.1")).toBe(false);
  });

  it("returns false for link-local", () => {
    expect(publicAddress("169.254.1.1")).toBe(false);
  });

  it("returns false for metadata endpoint", () => {
    expect(publicAddress("169.254.169.254")).toBe(false);
  });

  it("returns false for multicast", () => {
    expect(publicAddress("224.0.0.1")).toBe(false);
  });

  it("returns false for reserved", () => {
    expect(publicAddress("234.0.0.1")).toBe(false);
  });

  it("returns true for public IPv6", () => {
    expect(publicAddress("2606:4700:4700::1111")).toBe(true);
  });

  it("returns false for IPv6 loopback", () => {
    expect(publicAddress("::1")).toBe(false);
  });

  it("returns false for IPv6 unique-local", () => {
    expect(publicAddress("fc00::1")).toBe(false);
  });

  it("returns false for IPv6 link-local", () => {
    expect(publicAddress("fe80::1")).toBe(false);
  });

  it("returns false for invalid input", () => {
    expect(publicAddress("not-an-address")).toBe(false);
  });
});
