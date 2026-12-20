import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const webDir = resolve(process.cwd(), ".");
const dockerfile = readFileSync(resolve(webDir, "Dockerfile"), "utf8");
const composeSource = readFileSync(resolve(webDir, "../compose.yml"), "utf8");

const composeSchema = z.object({
  services: z.record(
    z.string(),
    z.object({
      security_opt: z.array(z.string()).optional(),
      cap_drop: z.array(z.string()).optional(),
      volumes: z.array(z.string()).optional(),
      environment: z.record(z.string(), z.unknown()).optional(),
      networks: z.unknown(),
    }),
  ),
});

const parsedCompose: unknown = YAML.parse(composeSource);
const compose = composeSchema.parse(parsedCompose);

describe("platform-web image without Creator sandbox", () => {
  it("does not build or copy a Creator shell runtime, seccomp filter, or toolkit", () => {
    for (const marker of [
      "bubblewrap",
      "bwrap",
      "/opt/creator-runtime",
      "creator-shell-seccomp",
      "/opt/skill-creator-toolkit",
      "prlimit",
      "taskset",
    ]) {
      expect(dockerfile, marker).not.toContain(marker);
    }
  });

  it("keeps the worker image unchanged by Creator runtime materials", () => {
    const worker = dockerfile.slice(dockerfile.indexOf("AS worker"));
    expect(worker).not.toContain("creator");
    expect(worker).not.toContain("seccomp");
    expect(worker).not.toContain("bubblewrap");
  });
});

describe("platform-web Compose hardening", () => {
  it("does not require a Creator flag or outer seccomp exception", () => {
    expect(composeSource).not.toContain("SKILL_CREATOR_ENABLED");
    expect(composeSource).not.toContain("seccomp=unconfined");
  });

  it("drops privileges on the web service only", () => {
    expect(requiredValue(compose.services["platform-web"]).security_opt).toContain(
      "no-new-privileges:true",
    );
    expect(requiredValue(compose.services["platform-web"]).cap_drop).toEqual(["ALL"]);
    for (const worker of [
      "platform-knowledge-worker",
      "platform-attachment-worker",
      "platform-scraping-worker",
    ]) {
      expect(requiredValue(compose.services[worker]).security_opt).toBeUndefined();
      expect(requiredValue(compose.services[worker]).cap_drop).toBeUndefined();
    }
  });

  it("does not mount a Docker socket or shared volume into platform-web", () => {
    for (const service of Object.values(compose.services)) {
      for (const volume of service.volumes ?? []) {
        expect(volume).not.toMatch(/docker\.sock/);
      }
    }
    expect(requiredValue(compose.services["platform-web"]).volumes).toBeUndefined();
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
