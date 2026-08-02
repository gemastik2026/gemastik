import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";

const composePath = resolve(process.cwd(), "../compose.firecrawl-e2e.yml");
const compose = YAML.parse(readFileSync(composePath, "utf8"));

const imagesLockPath = resolve(process.cwd(), "../../ai-plane/firecrawl/images.lock.json");
const imagesLock = JSON.parse(readFileSync(imagesLockPath, "utf8"));

const EXPECTED_SERVICES = [
  "firecrawl-api",
  "firecrawl-playwright",
  "firecrawl-postgres",
  "firecrawl-rabbitmq",
  "firecrawl-redis",
];

describe("Firecrawl E2E Compose conformance", () => {
  it("defines exactly 5 firecrawl-* services (excluding firecrawl-fixture)", () => {
    const firecrawlServices = Object.keys(compose.services ?? {})
      .filter((name) => name.startsWith("firecrawl-") && name !== "firecrawl-fixture");
    expect(firecrawlServices.sort()).toEqual([...EXPECTED_SERVICES].sort());
  });

  it("uses digest-pinned references from images.lock for every firecrawl service", () => {
    for (const svc of EXPECTED_SERVICES) {
      const service = compose.services[svc];
      expect(service, `service ${svc} is missing`).toBeDefined();
      expect(service.image, `${svc} must have an image`).toBeDefined();
      const lockEntry = imagesLock.images[svc];
      expect(lockEntry, `${svc} not found in images.lock.json`).toBeDefined();
      expect(service.image, `${svc} image must match lock reference`)
        .toBe(lockEntry.reference);
    }
  });

  it("uses the harness command on firecrawl-api", () => {
    expect(compose.services["firecrawl-api"]?.command).toEqual(
      ["node", "dist/src/harness.js", "--start-docker"],
    );
  });

  it("sets DISABLE_BLOCKLIST=true on firecrawl-api", () => {
    expect(compose.services["firecrawl-api"]?.environment?.DISABLE_BLOCKLIST)
      .toBe("true");
  });

  it("sets NODE_ENV=test and FIRECRAWL_BASE_URL on platform-scraping-worker", () => {
    expect(compose.services["platform-scraping-worker"]?.environment?.NODE_ENV)
      .toBe("test");
    expect(compose.services["platform-scraping-worker"]?.environment?.FIRECRAWL_BASE_URL)
      .toBe("http://firecrawl-api:3002");
  });

  it("uses literal test-only credentials (no ${FIRECRAWL_POSTGRES_PASSWORD} interpolation)", () => {
    const raw = readFileSync(composePath, "utf8");
    expect(raw).not.toContain("${FIRECRAWL_POSTGRES_PASSWORD}");
  });

  it("exposes no published ports on any firecrawl service", () => {
    for (const svc of EXPECTED_SERVICES) {
      const service = compose.services[svc];
      if (service.ports) {
        for (const port of service.ports) {
          const portStr = String(port);
          expect(portStr, `${svc} has a published port: ${portStr}`)
            .not.toMatch(/^\d+:/);
        }
      }
    }
  });

  it("places firecrawl-api and firecrawl-playwright on firecrawl-fixture-net", () => {
    const apiNetworks = compose.services["firecrawl-api"]?.networks ?? [];
    const pwNetworks = compose.services["firecrawl-playwright"]?.networks ?? [];
    expect(apiNetworks).toContain("firecrawl-fixture-net");
    expect(pwNetworks).toContain("firecrawl-fixture-net");
  });

  it("excludes firecrawl-postgres, firecrawl-rabbitmq, and firecrawl-redis from firecrawl-fixture-net", () => {
    for (const svc of ["firecrawl-postgres", "firecrawl-rabbitmq", "firecrawl-redis"]) {
      const nets = compose.services[svc]?.networks ?? [];
      expect(nets, `${svc} should NOT be on firecrawl-fixture-net`)
        .not.toContain("firecrawl-fixture-net");
    }
  });

  it("keeps the platform service set with no Vue/frontend/Nginx service", () => {
    const platformServices = Object.keys(compose.services ?? {})
      .filter((name) => name.startsWith("platform-") || name === "ai-plane-tunnel")
      .sort();
    expect(platformServices).toEqual([
      "platform-scraping-worker",
      "platform-web",
    ]);
    expect(platformServices.some((name) => /vue|frontend|nginx/i.test(name))).toBe(false);
    expect(Object.keys(compose.services ?? {})
      .some((name) => /vue|frontend|nginx/i.test(name))).toBe(false);
  });

  it("exposes no published ports on the platform services", () => {
    for (const svc of ["platform-web", "platform-scraping-worker"]) {
      const ports = compose.services[svc]?.ports;
      if (!ports) continue;
      for (const port of ports) {
        expect(String(port), `${svc} has a published port: ${port}`)
          .not.toMatch(/^\d+:/);
      }
    }
  });
});
