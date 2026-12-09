import { describe, expect, it, vi } from "vitest";
import {
  submitToolName,
  compileSubmitParameters,
  buildSubmitTools,
  type SubmitToolDeps,
} from "@/lib/gov-agent/skill-tools";
import { initialGateState } from "@/lib/gov-agent/gatekeeper";
import { fingerprintArguments } from "@/lib/gov-agent/argument-fingerprint";
import type { GateState } from "@/lib/gov-agent/contracts";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

function live(): LiveGovAgent {
  return {
    institutionId: "inst-1",
    agentId: "a1",
    agentLockVersion: 1,
    name: "Agen",
    description: "",
    instructions: "",
    fallbackMessage: "",
    accessPolicies: [],
    documentPolicies: [],
    skills: [
      {
        id: "s1",
        name: "Permohonan",
        description: "Ajukan permohonan",
        instructions: "",
        fields: [
          {
            id: "f1",
            fieldKey: "nik",
            label: "NIK",
            fieldType: "text",
            required: true,
            sortOrder: 1,
            validation: { minLength: 16, maxLength: 16, pattern: "^[0-9]{16}$" },
          },
        ],
        runtimeMetadata: { submissionTool: "ppid.submit request" },
        packageRevisionId: "r1",
      },
    ],
    knowledge: [],
    tools: [
      {
        id: "t1",
        ownerScope: "institution",
        connectionId: "c1",
        name: "Submit PPID",
        runtimeName: "ppid.submit request",
        description: "Kirim permohonan",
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
        mutation: true,
        requiresConfirmation: true,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
      },
      {
        id: "t2",
        ownerScope: "institution",
        connectionId: "c1",
        name: "Lookup",
        runtimeName: "ppid_lookup_status",
        description: "",
        inputSchema: {},
        mutation: false,
        requiresConfirmation: false,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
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
    expect(submitToolName("ppid.submit request")).toBe("ppid_submit_request");
    expect(submitToolName("dukcapil/dukcapil.submit_birth_certificate")).toBe(
      "dukcapil_submit_birth_certificate",
    );
  });
});

describe("compileSubmitParameters", () => {
  it("hides platform-managed idempotency keys from the model-facing schema", () => {
    const base = live();
    const configuredTool = {
      ...base.tools[0],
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
      {
        ...base,
        skills: [
          { ...base.skills[0], runtimeMetadata: { submissionTool: configuredTool.runtimeName } },
        ],
        tools: [configuredTool],
      },
      configuredTool,
    );

    expect(schema.safeParse({ nik: "3201234567890001" }).success).toBe(true);
    expect(schema.parse({ nik: "3201234567890001" })).toEqual({
      nik: "3201234567890001",
    });
  });

  it("hides document fields that the platform injects after attachment review", () => {
    const base = live();
    const configuredTool = {
      ...base.tools[0],
      runtimeName: "ppid.create_information_request",
      inputSchema: {
        type: "object",
        properties: {
          nik: { type: "string" },
          ktp: { type: "object" },
          tor: { type: "object" },
        },
        required: ["nik", "ktp"],
      },
      documentPolicies: [
        {
          operation: "ppid.create_information_request",
          documentFields: [
            {
              fieldKey: "ktp",
              label: "KTP",
              required: true,
              minFiles: 1,
              maxFiles: 1,
              allowedMimeTypes: ["image/png"],
              maxBytesPerFile: 100,
              maxTotalBytes: 100,
              uploadMode: "direct" as const,
              adapterPolicyRef: null,
            },
            {
              fieldKey: "tor",
              label: "TOR",
              required: false,
              minFiles: 0,
              maxFiles: 1,
              allowedMimeTypes: [
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              ],
              maxBytesPerFile: 100,
              maxTotalBytes: 100,
              uploadMode: "direct" as const,
              adapterPolicyRef: null,
            },
          ],
        },
      ],
    };

    const schema = compileSubmitParameters(
      {
        ...base,
        skills: [
          { ...base.skills[0], runtimeMetadata: { submissionTool: configuredTool.runtimeName } },
        ],
        tools: [configuredTool],
      },
      configuredTool,
    );

    expect(schema.safeParse({ nik: "3201234567890001" }).success).toBe(true);
    expect(schema.parse({ nik: "3201234567890001" })).toEqual({
      nik: "3201234567890001",
    });
  });

  it("leaves email and enum validation to MCP", () => {
    const base = live();
    const skill = {
      ...base.skills[0],
      fields: [
        ...base.skills[0].fields,
        {
          id: "f-email",
          fieldKey: "email",
          label: "Email",
          fieldType: "email" as const,
          required: true,
          sortOrder: 2,
          validation: {},
        },
        {
          id: "f-cara",
          fieldKey: "cara_memperoleh",
          label: "Cara Memperoleh",
          fieldType: "select" as const,
          required: true,
          sortOrder: 3,
          validation: { options: ["melihat_membaca", "mendengarkan", "salinan"] },
        },
      ],
    };
    const configuredTool = {
      ...base.tools[0],
      inputSchema: {
        type: "object",
        properties: {
          nik: { type: "string" },
          email: { type: "string", format: "email" },
          cara_memperoleh: { type: "string", enum: ["melihat_membaca", "mendengarkan", "salinan"] },
        },
        required: ["nik", "email", "cara_memperoleh"],
      },
    };
    const schema = compileSubmitParameters(
      { ...base, skills: [skill], tools: [configuredTool] },
      configuredTool,
    );

    expect(
      schema.safeParse({
        nik: "3201234567890001",
        email: "email",
        cara_memperoleh: "baca",
      }).success,
    ).toBe(true);
    expect(
      schema.parse({
        nik: "3201234567890001",
        email: "email",
        cara_memperoleh: "baca",
      }),
    ).toEqual({
      nik: "3201234567890001",
      email: "email",
      cara_memperoleh: "baca",
    });
  });

  it("keeps fields optional without enforcing business bounds or requiredness", () => {
    const tool = live().tools[0];
    const schema = compileSubmitParameters(live(), tool);
    expect(schema.safeParse({ nik: "3201234567890001", topik: "a" }).success).toBe(true);
    expect(schema.safeParse({ nik: "123", topik: "zzz" }).success).toBe(true);
    expect(schema.safeParse({ nik: "3201234567890001", topik: "a", prioritas: 9 }).success).toBe(
      true,
    );
    expect(schema.safeParse({ nik: "3201234567890001", topik: "a", setuju: true }).success).toBe(
      true,
    );
    expect(schema.safeParse({ nik: "3201234567890001", topik: "a" }).success).toBe(true);
  });

  it("does not apply skill field validation to runtime arguments", () => {
    const tool = live().tools[0];
    const schema = compileSubmitParameters(live(), tool);
    expect(schema.safeParse({ nik: "abcdefabcdefabcd", topik: "a" }).success).toBe(true);
  });

  it("hides schema-managed document arrays for nested institution contracts", () => {
    const base = live();
    const configuredTool = {
      ...base.tools[0],
      name: "dukcapil.submit_birth_certificate",
      runtimeName: "dukcapil/dukcapil.submit_birth_certificate",
      inputSchema: {
        type: "object",
        properties: {
          payload: { type: "object", additionalProperties: true },
          documents: {
            type: "array",
            items: {
              type: "object",
              properties: {
                field_key: { type: "string" },
                filename: { type: "string" },
                mime_type: { type: "string" },
                size_bytes: { type: "integer" },
              },
            },
          },
          idempotency_key: { type: "string" },
        },
        required: ["idempotency_key"],
      },
    };
    const configured = {
      ...base,
      skills: [
        {
          ...base.skills[0],
          runtimeMetadata: { submissionTool: configuredTool.runtimeName },
        },
      ],
      tools: [configuredTool],
    };

    const schema = compileSubmitParameters(configured, configuredTool);

    expect(schema.shape.payload.safeParse(undefined).success).toBe(true);
    expect(schema.shape.payload.safeParse(null).success).toBe(true);
    expect(
      schema.parse({
        payload: { nik: "3201234567890001" },
        documents: [{ field_key: "birth_statement", filename: "fake.pdf" }],
      }),
    ).toEqual({ payload: { nik: "3201234567890001" } });
  });

  it("uses the explicit submission binding only to identify the operation", () => {
    const base = live();
    const baseSkill = base.skills[0];
    const narrowSkill = {
      ...baseSkill,
      id: "narrow-skill",
      fields: [
        {
          ...baseSkill.fields[0],
          validation: { pattern: "^FIRST$" },
        },
      ],
    };
    const strongestSkill = {
      ...baseSkill,
      id: "strongest-skill",
      fields: [
        {
          ...baseSkill.fields[0],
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
      ...base.tools[0],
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
    expect(schema.safeParse({ nik: "FIRST", topik: "a" }).success).toBe(true);
  });

  it("fails closed when a mutation has no matching skill", () => {
    const base = live();
    const unmatchedTool = {
      ...base.tools[0],
      runtimeName: "ppid_unmatched",
      inputSchema: {
        type: "object",
        properties: { unrelated: { type: "string" } },
        required: ["unrelated"],
      },
    };
    const configured = { ...base, tools: [unmatchedTool] };

    expect(() => compileSubmitParameters(configured, unmatchedTool)).toThrow(
      "MUTATION_SKILL_NOT_FOUND",
    );
    expect(buildSubmitTools(configured, deps(initialGateState()))).toEqual([]);
  });
});

describe("buildSubmitTools", () => {
  it("emits one submit tool per available mutation tool and never a read-only one", () => {
    const tools = buildSubmitTools(live(), deps(initialGateState()));
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe("ppid_submit_request");
    expect((tools[0] as unknown as { needsApproval: boolean }).needsApproval).toBe(true);
    expect(tools[0].description).toMatch(/gerbang persetujuan platform/i);
    expect(tools[0].description).toMatch(/jangan menulis ringkasan/i);
  });

  it("deduplicates mutation tools that share a runtime name", () => {
    const base = live();
    const duplicate = { ...base.tools[0], id: "duplicate-tool" };
    const tools = buildSubmitTools(
      { ...base, tools: [base.tools[0], duplicate, base.tools[1]] },
      deps(initialGateState()),
    );

    expect(tools.map((tool) => tool.name)).toEqual(["ppid_submit_request"]);
  });

  it("execute throws when the gate was not cleared (forgery defense)", async () => {
    const tools = buildSubmitTools(live(), deps(initialGateState()));
    await expect(
      tools[0].execute({ nik: "3201234567890001", topik: "a" }, undefined as never),
    ).rejects.toThrow("GATE_NOT_CLEARED");
  });

  it("execute dispatches and returns the outcome message when the gate is cleared", async () => {
    const gate = initialGateState();
    gate.checklist = {
      fieldsComplete: true,
      consentRecorded: true,
      reviewAcknowledged: true,
      confirmationAccepted: true,
    };
    gate.operation = "ppid.submit request";
    gate.pendingArguments = { nik: "3201234567890001", topik: "a" };
    gate.validationFingerprint = fingerprintArguments(gate.pendingArguments);
    const tools = buildSubmitTools(live(), deps(gate));
    const result = await tools[0].execute({ nik: "3201234567890001", topik: "a" }, undefined);
    expect(result).toBe("Terkirim. Nomor tiket: T-1");
  });

  it("forwards raw business arguments to MCP without normalization", async () => {
    const gate = initialGateState();
    gate.checklist = {
      fieldsComplete: true,
      consentRecorded: true,
      reviewAcknowledged: true,
      confirmationAccepted: true,
    };
    gate.operation = "ppid.submit request";
    gate.pendingArguments = { nik: "bukan-NIK", topik: "bahasa warga" };
    gate.validationFingerprint = fingerprintArguments(gate.pendingArguments);
    const dispatch = vi.fn(async (input: { arguments: Record<string, unknown> }) => ({
      outcome: "submitted" as const,
      message: JSON.stringify(input.arguments),
    }));
    const tools = buildSubmitTools(live(), {
      ...deps(gate),
      dispatch,
    });
    const result = await tools[0].execute({ nik: "bukan-NIK", topik: "bahasa warga" }, undefined);
    expect(result).toContain("bukan-NIK");
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        arguments: { nik: "bukan-NIK", topik: "bahasa warga" },
      }),
    );
  });
});
