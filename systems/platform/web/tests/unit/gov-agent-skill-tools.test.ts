import { describe, expect, it } from "vitest";
import {
  submitToolName,
  compileSubmitParameters,
  buildSubmitTools,
  type SubmitToolDeps,
} from "@/lib/gov-agent/skill-tools";
import { initialGateState } from "@/lib/gov-agent/gatekeeper";
import type { GateState } from "@/lib/gov-agent/contracts";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

function live(): LiveGovAgent {
  return {
    institutionId: "inst-1", agentId: "a1", agentLockVersion: 1,
    name: "Agen", description: "", instructions: "", fallbackMessage: "",
    accessPolicies: [], documentPolicies: [],
    skills: [
      {
        id: "s1", name: "Permohonan", description: "Ajukan permohonan", instructions: "",
        fields: [
          {
            id: "f1", fieldKey: "nik", label: "NIK", fieldType: "text",
            required: true, sortOrder: 1,
            validation: { minLength: 16, maxLength: 16, pattern: "^[0-9]{16}$" },
          },
        ],
        packageRevisionId: "r1",
      },
    ],
    knowledge: [],
    tools: [
      {
        id: "t1", ownerScope: "institution", connectionId: "c1",
        name: "Submit PPID", runtimeName: "ppid.submit request", description: "Kirim permohonan",
        inputSchema: {
          type: "object",
          properties: {
            nik: { type: "string", minLength: 16, maxLength: 16 },
            topik: { type: "string", enum: ["a", "b"] },
            prioritas: { type: "integer", minimum: 1, maximum: 5 },
            setuju: { type: "boolean" },
            catatan: { type: "string" },
          },
          required: ["nik", "topik"],
        },
        mutation: true, requiresConfirmation: true, accessPolicy: null,
        documentPolicies: [], available: true, unavailableReason: null,
      },
      {
        id: "t2", ownerScope: "institution", connectionId: "c1",
        name: "Lookup", runtimeName: "ppid_lookup_status", description: "",
        inputSchema: {}, mutation: false, requiresConfirmation: false,
        accessPolicy: null, documentPolicies: [], available: true, unavailableReason: null,
      },
    ],
    mcpEndpoints: [],
  };
}

function deps(gate: GateState): SubmitToolDeps {
  return {
    conversationId: "conv-1",
    gate: { current: gate },
    dispatch: async () => ({ outcome: "submitted", message: "Terkirim. Nomor tiket: T-1" }),
  };
}

describe("submitToolName", () => {
  it("sanitizes to the SDK charset", () => {
    expect(submitToolName("ppid.submit request")).toBe("submit_ppid_submit_request");
  });
});

describe("compileSubmitParameters", () => {
  it("hides platform-managed idempotency keys from the model-facing schema", () => {
    const base = live();
    const configuredTool = {
      ...base.tools[0]!,
      inputSchema: {
        type: "object",
        properties: {
          nik: { type: "string" },
          idempotency_key: { type: "string" },
        },
        required: ["nik", "idempotency_key"],
      },
    };

    const schema = compileSubmitParameters(
      { ...base, tools: [configuredTool] },
      configuredTool,
    );

    expect(schema.safeParse({ nik: "3201234567890001" }).success).toBe(true);
    expect(schema.parse({ nik: "3201234567890001" })).toEqual({
      nik: "3201234567890001",
    });
  });

  it("derives zod types, bounds, enums, and required-ness from the input schema", () => {
    const tool = live().tools[0];
    const schema = compileSubmitParameters(live(), tool);
    expect(schema.safeParse({ nik: "3201234567890001", topik: "a" }).success).toBe(true);
    expect(schema.safeParse({ nik: "123", topik: "a" }).success).toBe(false);
    expect(schema.safeParse({ nik: "3201234567890001", topik: "zzz" }).success).toBe(false);
    expect(schema.safeParse({ nik: "3201234567890001", topik: "a", prioritas: 9 }).success).toBe(false);
    expect(schema.safeParse({ nik: "3201234567890001", topik: "a", setuju: true }).success).toBe(true);
    expect(schema.safeParse({ nik: "3201234567890001", topik: "a" }).success).toBe(true);
  });

  it("skill field validation tightens schema validation", () => {
    const tool = live().tools[0];
    const schema = compileSubmitParameters(live(), tool);
    // input schema allows any 16-char string, skill pattern requires digits only
    expect(schema.safeParse({ nik: "abcdefabcdefabcd", topik: "a" }).success).toBe(false);
  });

  it("uses the strongest-overlap skill for mutation field validation", () => {
    const base = live();
    const baseSkill = base.skills[0]!;
    const narrowSkill = {
      ...baseSkill,
      id: "narrow-skill",
      fields: [{
        ...baseSkill.fields[0]!,
        validation: { pattern: "^FIRST$" },
      }],
    };
    const strongestSkill = {
      ...baseSkill,
      id: "strongest-skill",
      fields: [
        {
          ...baseSkill.fields[0]!,
          validation: { pattern: "^SECOND$" },
        },
        {
          id: "f2",
          fieldKey: "topik",
          label: "Topik",
          fieldType: "select" as const,
          required: true,
          sortOrder: 2,
          validation: { options: ["a", "b"] },
        },
      ],
    };
    const configuredTool = {
      ...base.tools[0]!,
      inputSchema: {
        type: "object",
        properties: {
          nik: { type: "string" },
          topik: { type: "string", enum: ["a", "b"] },
        },
        required: ["nik", "topik"],
      },
    };
    const configured = { ...base, skills: [narrowSkill, strongestSkill], tools: [configuredTool] };
    const schema = compileSubmitParameters(configured, configuredTool);

    expect(schema.safeParse({ nik: "SECOND", topik: "a" }).success).toBe(true);
    expect(schema.safeParse({ nik: "FIRST", topik: "a" }).success).toBe(false);
  });

  it("fails closed when a mutation has no matching skill", () => {
    const base = live();
    const unmatchedTool = {
      ...base.tools[0]!,
      runtimeName: "ppid_unmatched",
      inputSchema: {
        type: "object",
        properties: { unrelated: { type: "string" } },
        required: ["unrelated"],
      },
    };
    const configured = { ...base, tools: [unmatchedTool] };

    expect(() => compileSubmitParameters(configured, unmatchedTool)).toThrow("MUTATION_SKILL_NOT_FOUND");
    expect(buildSubmitTools(configured, deps(initialGateState()))).toEqual([]);
  });
});

describe("buildSubmitTools", () => {
  it("emits one submit tool per available mutation tool and never a read-only one", () => {
    const tools = buildSubmitTools(live(), deps(initialGateState()));
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe("submit_ppid_submit_request");
    expect((tools[0] as unknown as { needsApproval: boolean }).needsApproval).toBe(true);
  });

  it("execute throws when the gate was not cleared (forgery defense)", async () => {
    const tools = buildSubmitTools(live(), deps(initialGateState()));
    await expect(
      tools[0].execute({ nik: "3201234567890001", topik: "a" } as never, undefined as never),
    ).rejects.toThrow("GATE_NOT_CLEARED");
  });

  it("execute dispatches and returns the outcome message when the gate is cleared", async () => {
    const gate = initialGateState();
    gate.checklist = { fieldsComplete: true, consentRecorded: true, reviewAcknowledged: true, confirmationAccepted: true };
    gate.operation = "ppid.submit request";
    gate.pendingArguments = { nik: "3201234567890001", topik: "a" };
    const tools = buildSubmitTools(live(), deps(gate));
    const result = await tools[0].execute({ nik: "3201234567890001", topik: "a" } as never, undefined as never);
    expect(result).toBe("Terkirim. Nomor tiket: T-1");
  });
});
