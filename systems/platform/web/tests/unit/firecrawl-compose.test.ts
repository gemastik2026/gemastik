import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const composeSchema = z.object({
  services: z.record(
    z.string(),
    z.object({
      ports: z.unknown().optional(),
      environment: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
  networks: z.record(z.string(), z.unknown()).optional(),
  volumes: z.record(z.string(), z.unknown()).optional(),
});

const parsedCompose: unknown = YAML.parse(
  readFileSync(resolve(process.cwd(), "../compose.yml"), "utf8"),
);
const compose = composeSchema.parse(parsedCompose);

function publishedHostPorts(ports: unknown): string[] {
  const entries = Array.isArray(ports) ? ports.map(String) : [];
  return entries
    .map((entry) => {
      const idx = entry.lastIndexOf(":");
      const host = idx >= 0 ? entry.slice(0, idx).trim() : entry;
      const interpolated = host.match(/^\$\{[^}]*:-([^}]*)\}$/);
      return interpolated ? interpolated[1] : host;
    })
    .filter((value): value is string => Boolean(value));
}

const BASELINE_PUBLISHED_PORTS: Array<[string, string[]]> = [
  ["platform-api", ["4000"]],
  ["platform-web", ["3000"]],
];

describe("self-hosted Firecrawl deployment", () => {
  it("no production Firecrawl services remain", () => {
    const firecrawlServices = Object.keys(compose.services).filter((name) =>
      name.startsWith("firecrawl-"),
    );
    expect(firecrawlServices).toEqual([]);
    expect(compose.networks?.["firecrawl-backend"]).toBeUndefined();
    expect(compose.networks?.["firecrawl-egress"]).toBeUndefined();
    expect(compose.volumes?.["firecrawl_postgres"]).toBeUndefined();
    expect(
      requiredValue(requiredValue(compose.services["platform-web"]).environment)[
        "FIRECRAWL_BASE_URL"
      ],
    ).toBe("${FIRECRAWL_BASE_URL:-http://host.docker.internal:13002}");
    expect(
      requiredValue(requiredValue(compose.services["platform-scraping-worker"]).environment)[
        "FIRECRAWL_BASE_URL"
      ],
    ).toBe("${FIRECRAWL_BASE_URL:-http://host.docker.internal:13002}");
    expect(
      requiredValue(requiredValue(compose.services["platform-knowledge-worker"]).environment)[
        "FIRECRAWL_BASE_URL"
      ],
    ).toBeUndefined();
  });

  it("keeps the platform service set with no Vue/frontend/Nginx service", () => {
    const platformServices = Object.keys(compose.services)
      .filter((name) => name.startsWith("platform-"))
      .sort();
    expect(platformServices).toEqual([
      "platform-api",
      "platform-attachment-worker",
      "platform-db",
      "platform-knowledge-worker",
      "platform-scraping-worker",
      "platform-seaweedfs",
      "platform-seaweedfs-s3",
      "platform-web",
    ]);
    expect(platformServices.some((name) => /vue|frontend|nginx/i.test(name))).toBe(false);
  });

  it("publishes no new ports beyond the baseline snapshot", () => {
    const published = Object.entries(compose.services)
      .map(([name, service]) => [name, publishedHostPorts(service.ports)] as [string, string[]])
      .filter(([, ports]) => ports.length > 0)
      .sort(([a], [b]) => a.localeCompare(b));
    expect(published).toEqual(BASELINE_PUBLISHED_PORTS);
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
