import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  evaluationEventSchema,
  platformTurnResponseSchema,
  sessionCreatedSchema,
} from "@/lib/skill-evaluations/contracts";

const fixture = (name: string) =>
  readFileSync(
    resolve(process.cwd(), "../../../contracts/fixtures/skill-evaluator-v1", name),
    "utf8",
  );

describe("Skill evaluator v1 fixtures", () => {
  it("parses session created response", () => {
    expect(
      sessionCreatedSchema.parse(JSON.parse(fixture("session-created.json"))).status,
    ).toBe("created");
  });

  it("parses locked callback and event unions", () => {
    expect(
      platformTurnResponseSchema.parse(JSON.parse(fixture("turn-mcp-requested.json"))).type,
    ).toBe("mcp_requested");
    for (const line of fixture("events.ndjson").trim().split("\n")) {
      expect(evaluationEventSchema.parse(JSON.parse(line)).eventId).toBeGreaterThan(0);
    }
  });

  it("rejects unknown fields on event unions", () => {
    const event = JSON.parse(fixture("events.ndjson").trim().split("\n")[0]);
    expect(() => evaluationEventSchema.parse({ ...event, payload: "secret" })).toThrow();
  });
});
