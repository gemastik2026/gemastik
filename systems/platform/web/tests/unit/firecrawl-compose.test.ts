import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";

const compose = YAML.parse(readFileSync(
  resolve(process.cwd(), "../compose.yml"),
  "utf8",
));

describe("self-hosted Firecrawl deployment", () => {
  it("no production Firecrawl services remain", () => {
    const firecrawlServices = Object.keys(compose.services)
      .filter((name) => name.startsWith("firecrawl-"));
    expect(firecrawlServices).toEqual([]);
    expect(compose.networks?.["firecrawl-backend"]).toBeUndefined();
    expect(compose.networks?.["firecrawl-egress"]).toBeUndefined();
    expect(compose.volumes?.firecrawl_postgres).toBeUndefined();
    expect(compose.services["platform-web"].environment.FIRECRAWL_BASE_URL)
      .toBe("http://ai-plane-tunnel:3002");
    expect(compose.services["platform-scraping-worker"].environment.FIRECRAWL_BASE_URL)
      .toBe("http://ai-plane-tunnel:3002");
    expect(compose.services["platform-knowledge-worker"].environment.FIRECRAWL_BASE_URL)
      .toBeUndefined();
  });
});
