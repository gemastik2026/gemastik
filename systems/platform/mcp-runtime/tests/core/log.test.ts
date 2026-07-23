import { describe, expect, it } from "vitest";
import { createLogger } from "../../src/core/log.js";

describe("createLogger", () => {
  it("creates a logger that does not throw on valid events", () => {
    const logger = createLogger("info");
    expect(() => logger({ event: "started" })).not.toThrow();
    expect(() =>
      logger({
        event: "toolCalled",
        serverSlug: "ppid",
        sessionIdHash: "abc123",
        durationMs: 42,
        outcome: "success",
      }),
    ).not.toThrow();
    expect(() =>
      logger({
        event: "shutdown",
        outcome: "cancelled",
        errorCode: "TIMEOUT",
      }),
    ).not.toThrow();
  });

  it("logger is callable with all fields undefined except event", () => {
    const logger = createLogger("debug");
    expect(() => logger({ event: "test" })).not.toThrow();
  });

  it("logger writes valid JSON to stdout", () => {
    const logger = createLogger("info");
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };
    try {
      logger({ event: "started" });
      expect(logs.length).toBe(1);
      const parsed = JSON.parse(logs[0]);
      expect(parsed.event).toBe("started");
      expect(parsed._logged).toBeDefined();
      expect(new Date(parsed._logged).getTime()).toBeGreaterThan(0);
    } finally {
      console.log = origLog;
    }
  });
});
