import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function loadContract(): Record<string, unknown> {
  const path = resolve(__dirname, "../../../../contracts/ppid-mcp-v2.json");
  return JSON.parse(readFileSync(path, "utf-8"));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function* walkObjects(
  root: Record<string, unknown>,
  path: string = "$",
): Generator<{ path: string; obj: Record<string, unknown> }> {
  if (root.type === "object" || ("oneOf" in root)) {
    yield { path, obj: root };
  }
  for (const [key, value] of Object.entries(root)) {
    if (isObject(value)) {
      yield* walkObjects(value, `${path}.${key}`);
    } else if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        if (isObject(value[i])) {
          yield* walkObjects(value[i], `${path}.${key}[${i}]`);
        }
      }
    }
  }
}

describe("ppid-mcp-v2 contract manifest", () => {
  const contract = loadContract();

  it("has exactly 7 tool names", () => {
    const tools = contract.tools as Array<{ name: string }>;
    expect(tools).toHaveLength(7);
    const names = tools.map((t) => t.name);
    expect(names).toContain("ppid.validate_information_request");
    expect(names).toContain("ppid.create_information_request");
    expect(names).toContain("ppid.create_objection");
    expect(names).toContain("ppid.lookup_status");
    expect(names).toContain("ppid.search_public_information");
    expect(names).toContain("ppid.get_service_statistics");
    expect(names).toContain("ppid.reconcile_information_request");
  });

  it("has additionalProperties: false on every object in $defs", () => {
    const defs = contract.$defs as Record<string, unknown>;
    for (const [name, schema] of Object.entries(defs)) {
      if (!isObject(schema)) continue;
      for (const { path, obj } of walkObjects(schema, `$defs.${name}`)) {
        if (obj.type === "object" && !obj.oneOf) {
          expect(
            obj.additionalProperties,
            `additionalProperties missing or not false at ${path}`,
          ).toBe(false);
        }
      }
    }
  });

  it("has sensitivity annotations on every tool", () => {
    const tools = contract.tools as Array<{ name: string; annotations?: Record<string, boolean> }>;
    for (const tool of tools) {
      expect(tool.annotations, `annotations missing for ${tool.name}`).toBeDefined();
      expect(tool.annotations!.readOnlyHint).toBeTypeOf("boolean");
      expect(tool.annotations!.destructiveHint).toBeTypeOf("boolean");
      expect(tool.annotations!.idempotentHint).toBeTypeOf("boolean");
      expect(tool.annotations!.openWorldHint).toBeTypeOf("boolean");
    }
  });

  it("has all error codes present", () => {
    const defs = contract.$defs as Record<string, unknown>;
    const errorDef = defs.error as Record<string, unknown>;
    expect(errorDef).toBeDefined();
    const codeEnum = (errorDef.properties as Record<string, unknown>).code as { enum: string[] };
    expect(codeEnum.enum).toEqual(
      expect.arrayContaining([
        "INVALID_INPUT",
        "AUTHENTICATION_FAILED",
        "RATE_LIMITED",
        "IDEMPOTENCY_CONFLICT",
        "NOT_FOUND",
        "TEMPORARY_FAILURE",
        "MUTATION_RESULT_UNKNOWN",
        "RECONCILIATION_INCONSISTENT",
        "UPSTREAM_CONTRACT_INVALID",
      ]),
    );
    expect(codeEnum.enum).toHaveLength(9);
  });

  it("createResult has submitted|duplicate|unknown status enum", () => {
    const defs = contract.$defs as Record<string, unknown>;
    const createResult = defs.createResult as Record<string, unknown>;
    const statusProp = (createResult.properties as Record<string, unknown>).status as { enum: string[] };
    expect(statusProp.enum).toEqual(expect.arrayContaining(["submitted", "duplicate", "unknown"]));
  });

  it("all envelopes are oneOf success vs error", () => {
    const defs = contract.$defs as Record<string, unknown>;
    const envelopes = [
      "validationEnvelope",
      "createEnvelope",
      "statusEnvelope",
      "publicInformationSearchEnvelope",
      "serviceStatisticsEnvelope",
    ];
    for (const name of envelopes) {
      const env = defs[name] as Record<string, unknown>;
      expect(env.oneOf, `${name} missing oneOf`).toBeDefined();
      expect(env.oneOf).toHaveLength(2);
      const var0 = (env.oneOf as Array<Record<string, unknown>>)[0];
      const var1 = (env.oneOf as Array<Record<string, unknown>>)[1];
      expect((var0.properties as Record<string, unknown>).success).toEqual({ const: true });
      expect((var1.properties as Record<string, unknown>).success).toEqual({ const: false });
    }
  });
});
