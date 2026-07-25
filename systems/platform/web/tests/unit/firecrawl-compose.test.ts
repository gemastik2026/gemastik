import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";

type Service = { ports?: string[]; networks?: string[]; environment?: Record<string, string | undefined> };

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
    expect(compose.services["platform-web"].environment.FIRECRAWL_BASE_URL)
      .toBe("http://firecrawl-api:3002");
    expect(compose.services["platform-web"].networks).toContain("platform-scraping");
    expect(compose.services["platform-knowledge-worker"].environment.FIRECRAWL_BASE_URL).toBeUndefined();
    expect(compose.services["platform-scraping-worker"].environment.FIRECRAWL_BASE_URL)
      .toBe("http://firecrawl-api:3002");
    const publicEgressServices = Object.entries<Service>(compose.services)
      .filter(([, service]) => (service.networks ?? []).includes("firecrawl-egress"))
      .map(([name]) => name);
    expect(publicEgressServices).toEqual(["firecrawl-egress-proxy"]);
  });
});
