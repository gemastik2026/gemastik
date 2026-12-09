import { describe, expect, it } from "vitest";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";
import { resolveSkillForOperation } from "@/lib/gov-agent/operation-skill-resolver";

function live(overrides: Partial<LiveGovAgent> = {}): LiveGovAgent {
  const skill: LiveGovAgent["skills"][number] = {
    id: "skill-birth",
    ownerScope: "institution",
    institutionId: "inst-dukcapil",
    name: "Akta Kelahiran",
    description: "Akta kelahiran",
    instructions: "",
    fields: [
      {
        id: "field-name",
        fieldKey: "full_name",
        label: "Nama lengkap",
        fieldType: "text",
        required: true,
        sortOrder: 1,
        validation: {},
      },
    ],
    runtimeMetadata: {
      serviceCode: "birth_certificate",
      requirementsTool: "dukcapil.get_requirements",
      validationTool: "dukcapil.validate_birth_certificate",
      submissionTool: "dukcapil.submit_birth_certificate",
      statusTool: "dukcapil.get_application_status",
    },
    packageRevisionId: "revision-birth",
  };
  const tool: LiveGovAgent["tools"][number] = {
    id: "tool-submit-birth",
    ownerScope: "institution",
    institutionId: "inst-dukcapil",
    connectionId: "connection-dukcapil",
    name: "dukcapil.submit_birth_certificate",
    runtimeName: "dukcapil/dukcapil.submit_birth_certificate",
    description: "Ajukan Akta Kelahiran",
    inputSchema: {
      type: "object",
      properties: {
        payload: { type: "object", additionalProperties: true },
        documents: { type: "array" },
        idempotency_key: { type: "string" },
      },
    },
    mutation: true,
    requiresConfirmation: true,
    accessPolicy: null,
    documentPolicies: [],
    validationTool: "dukcapil/dukcapil.validate_birth_certificate",
    serviceCode: "birth_certificate",
    operationRole: "submission",
    available: true,
    unavailableReason: null,
  };
  return {
    institutionId: "inst-1",
    agentId: "agent-1",
    agentLockVersion: 1,
    name: "Gov Agent",
    description: "",
    instructions: "",
    fallbackMessage: "",
    accessPolicies: [],
    documentPolicies: [],
    skills: [skill],
    knowledge: [],
    tools: [tool],
    mcpEndpoints: [],
    ...overrides,
  };
}

describe("resolveSkillForOperation", () => {
  it("resolves a nested institution operation from the explicit Skill binding", () => {
    const current = live();

    expect(resolveSkillForOperation(current, "dukcapil/dukcapil.submit_birth_certificate")).toBe(
      current.skills[0],
    );
  });

  it("does not infer a Skill from root schema overlap", () => {
    const current = live({
      skills: [{ ...live().skills[0], runtimeMetadata: undefined }],
    });

    expect(
      resolveSkillForOperation(current, "dukcapil/dukcapil.submit_birth_certificate"),
    ).toBeNull();
  });
});
