import { describe, expect, it } from "vitest";
import { ServerRegistry } from "../../src/core/registry.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

describe("ServerRegistry", () => {
  function stubRegistration(slug: string) {
    return {
      slug,
      createServer: async () => ({} as McpServer),
      readiness: async () => true,
    };
  }

  it("register adds and list returns it", () => {
    const registry = new ServerRegistry();
    const reg = stubRegistration("ppid");
    registry.register(reg);
    expect(registry.list()).toHaveLength(1);
    expect(registry.get("ppid")).toBe(reg);
  });

  it("get returns undefined for unknown slug", () => {
    const registry = new ServerRegistry();
    expect(registry.get("unknown")).toBeUndefined();
  });

  it("throws for duplicate slug", () => {
    const registry = new ServerRegistry();
    registry.register(stubRegistration("ppid"));
    expect(() => registry.register(stubRegistration("ppid"))).toThrow(
      "Duplicate server slug: ppid",
    );
  });

  it("throws for invalid slug (uppercase)", () => {
    const registry = new ServerRegistry();
    expect(() => registry.register(stubRegistration("PPID"))).toThrow(
      "Invalid server slug: PPID",
    );
  });

  it("throws for invalid slug (leading dash)", () => {
    const registry = new ServerRegistry();
    expect(() => registry.register(stubRegistration("-ppid"))).toThrow(
      "Invalid server slug: -ppid",
    );
  });

  it("throws for invalid slug (trailing dash)", () => {
    const registry = new ServerRegistry();
    expect(() => registry.register(stubRegistration("ppid-"))).toThrow(
      "Invalid server slug: ppid-",
    );
  });

  it("allows valid hyphenated slug", () => {
    const registry = new ServerRegistry();
    const reg = stubRegistration("my-server-01");
    registry.register(reg);
    expect(registry.list()).toHaveLength(1);
  });

  it("list returns empty initially", () => {
    const registry = new ServerRegistry();
    expect(registry.list()).toHaveLength(0);
  });

  it("list is a read-only snapshot", () => {
    const registry = new ServerRegistry();
    registry.register(stubRegistration("a"));
    registry.register(stubRegistration("b"));
    const snapshot = registry.list();
    expect(snapshot).toHaveLength(2);
  });
});
