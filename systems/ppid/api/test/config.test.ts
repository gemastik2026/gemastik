import { describe, expect, it } from "vitest";
import { databaseUrlFrom, validateConfig } from "../src/config/configuration";

const base = {
  DATABASE_URL: "postgres://ppid:ppid@ppid-db:5432/ppid",
  SECRET_KEY: "x".repeat(32),
  CORS_ORIGINS: "http://localhost:5173",
  PPID_INTEGRATION_TOKEN: "y".repeat(32),
};

const production = {
  ...base,
  ENVIRONMENT: "production",
  NODE_ENV: "production",
  CORS_ORIGINS: "https://ppid.example.go.id",
  COOKIE_SECURE: "true",
  COOKIE_SAMESITE: "strict",
};

describe("PPID environment configuration", () => {
  it("accepts a development configuration without Supabase settings", () => {
    const config = validateConfig(base);
    expect(config.CORS_ORIGINS).toEqual(["http://localhost:5173"]);
    expect(config.ENVIRONMENT).toBe("development");
    expect(databaseUrlFrom(config)).toBe(base.DATABASE_URL);
  });

  it("builds a PostgreSQL URL from PPID_POSTGRES_* without a DATABASE_URL", () => {
    const config = validateConfig({
      SECRET_KEY: "x".repeat(32),
      CORS_ORIGINS: "http://localhost:5173",
      PPID_POSTGRES_HOST: "ppid-db",
      PPID_POSTGRES_PORT: "5432",
      PPID_POSTGRES_DB: "ppid",
      PPID_POSTGRES_USER: "ppid",
      PPID_POSTGRES_PASSWORD: "p@ss:word",
    });
    const url = new URL(databaseUrlFrom(config));
    expect(url.hostname).toBe("ppid-db");
    expect(url.port).toBe("5432");
    expect(url.pathname).toBe("/ppid");
    expect(decodeURIComponent(url.password)).toBe("p@ss:word");
  });

  it("accepts hardened production settings", () => {
    const config = validateConfig(production);
    expect(config.ENVIRONMENT).toBe("production");
    expect(config.COOKIE_SECURE).toBe(true);
    expect(config.COOKIE_SAMESITE).toBe("strict");
  });

  it.each([
    ["wildcard origin", { CORS_ORIGINS: "*" }],
    ["origin with a path", { CORS_ORIGINS: "https://ppid.example.go.id/path" }],
    ["production HTTP origin", { ...production, CORS_ORIGINS: "http://ppid.example.go.id" }],
    ["insecure production cookie", { ...production, COOKIE_SECURE: "false" }],
    ["lax production cookie", { ...production, COOKIE_SAMESITE: "lax" }],
    ["short secret", { SECRET_KEY: "short" }],
    ["missing database settings", { DATABASE_URL: "", PPID_POSTGRES_HOST: "" }],
    ["invalid integration token", { PPID_INTEGRATION_TOKEN: "short" }],
  ])("rejects %s", (_label, overrides) => {
    expect(() => validateConfig({ ...base, ...overrides })).toThrow(
      "Invalid PPID environment configuration",
    );
  });
});
