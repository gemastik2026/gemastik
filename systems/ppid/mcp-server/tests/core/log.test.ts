import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createLogger } from "../../src/core/log.js";

describe("createLogger", () => {
  it("creates a logger that does not throw on valid events", () => {
    const logger = createLogger("info");
    expect(() => {
      logger({ event: "started" });
    }).not.toThrow();
    expect(() => {
      logger({
        event: "toolCall",
        toolName: "greet",
        sessionIdHash: "abc123",
        durationMs: 42,
        outcome: "success",
      });
    }).not.toThrow();
    expect(() => {
      logger({
        event: "shutdown",
        outcome: "cancelled",
        errorCode: "TIMEOUT",
      });
    }).not.toThrow();
  });

  it("logger is callable with all fields undefined except event", () => {
    const logger = createLogger("debug");
    expect(() => {
      logger({ event: "sessionOpened" });
    }).not.toThrow();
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
      const parsed = z
        .object({ event: z.string(), _logged: z.string() })
        .parse(JSON.parse(requiredValue(logs[0])));
      expect(parsed.event).toBe("started");
      expect(parsed._logged).toBeDefined();
      expect(new Date(parsed._logged).getTime()).toBeGreaterThan(0);
    } finally {
      console.log = origLog;
    }
  });

  it("serialized event does not leak sensitive fields", () => {
    const logger = createLogger("info");
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };
    try {
      logger({ event: "started", sessionIdHash: "abc123" });
      logger({ event: "sessionOpened", sessionIdHash: "def456" });
      logger({ event: "sessionError", sessionIdHash: "ghi789", errorCode: "ERR" });
      logger({
        event: "toolCall",
        toolName: "process",
        durationMs: 150,
        outcome: "success",
        sessionIdHash: "xyz",
      });
      logger({ event: "shutdown", outcome: "failure", errorCode: "TIMEOUT" });
      for (const line of logs) {
        expect(line).not.toMatch(
          /nik|authorization|bearer|credential|token|requestBody|responseBody/i,
        );
      }
    } finally {
      console.log = origLog;
    }
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
