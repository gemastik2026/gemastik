import { describe, expect, it } from "vitest";
import { normalizeAgentDraft, normalizeAgentVersionSnapshot, parseAgentVersionSnapshot } from "@/lib/agents/version-schema";
import { agentDraftSchema } from "@/lib/agents/schema";
import type { AgentDraft } from "@/lib/agents/types";
import type { AccessMode } from "@/lib/runtime/access-policy";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { validDraft } from "./agent-schema.test";

const v1Snapshot = {
  schemaVersion: 1 as const,
  model: "gemma4:31b",
  embeddingModel: "nomic-embed-text",
  id: validDraft.id,
  name: validDraft.name,
  description: validDraft.description,
  instructions: validDraft.instructions,
  fallbackMessage: validDraft.fallbackMessage,
  skills: validDraft.skills.map((s) => ({
    ...s,
    fields: s.fields.toSorted((a, b) => a.sortOrder - b.sortOrder),
    knowledge: s.knowledge.toSorted((a, b) => a.sourceId.localeCompare(b.sourceId)),
    tools: s.tools.toSorted((a, b) => a.toolId.localeCompare(b.toolId)),
  })),
  agentKnowledge: validDraft.agentKnowledge.toSorted((a, b) => a.sourceId.localeCompare(b.sourceId)),
  scenarios: validDraft.scenarios.toSorted((a, b) => a.name.localeCompare(b.name)),
};

describe("normalizeAgentDraft", () => {
  it("adds safe defaults for v2 fields when they are absent", () => {
    const legacy: AgentDraft = {
      ...validDraft,
    };
    const normalized = normalizeAgentDraft(legacy);

    for (const skill of normalized.skills) {
      expect(skill.intentExamples).toEqual([]);
      expect(skill.outputSchema).toEqual({});
      expect(skill.humanHandoff).toEqual({ enabled: true, reason: "" });
    }
    expect(normalized.runtime.accessPolicies).toEqual([]);
    const resourceKeys = normalized.runtime.resources.map((r) => `${r.kind}:${r.objectId}`);
    expect(resourceKeys).toContain("knowledge:00000000-0000-4000-8000-000000000014");
    expect(resourceKeys).toContain("tool:00000000-0000-4000-8000-000000000015");
    expect(resourceKeys).toContain("scenario:00000000-0000-4000-8000-000000000016");
    expect(normalized.runtime.documentPolicy.uploadMode).toBe("disabled");
    expect(normalized.runtime.documentPolicy.maxBytes).toBe(0);
    expect(normalized.runtime.documentPolicy.mimeTypes).toEqual([]);
  });

  it("preserves explicit v2 values", () => {
    const draft: AgentDraft = {
      ...validDraft,
      skills: [{
        ...validDraft.skills[0],
        intentExamples: ["Contoh pertanyaan"],
        outputSchema: { type: "object" },
        humanHandoff: { enabled: false, reason: "Otomatis penuh" },
      }],
      runtime: {
        accessPolicies: [{
          operation: "read:public",
          mode: "public",
          lookupKeys: [],
          fieldSensitivity: {},
          publicProjection: [],
          documentVisibility: "none",
          consentPurpose: null,
          adapterPolicyRef: null,
          fallback: "deny",
        }],
        resources: [{ kind: "knowledge" as const, objectId: validDraft.skills[0].knowledge[0].sourceId, required: true }],
        documentPolicy: {
          uploadMode: "adapter_direct" as const,
          maxBytes: 10_485_760,
          mimeTypes: ["application/pdf"],
        },
      },
    };
    const normalized = normalizeAgentDraft(draft);

    expect(normalized.skills[0].intentExamples).toEqual(["Contoh pertanyaan"]);
    expect(normalized.skills[0].outputSchema).toEqual({ type: "object" });
    expect(normalized.skills[0].humanHandoff).toEqual({ enabled: false, reason: "Otomatis penuh" });
    expect(normalized.runtime.accessPolicies).toHaveLength(1);
    expect(normalized.runtime.resources).toHaveLength(1);
    expect(normalized.runtime.documentPolicy.uploadMode).toBe("adapter_direct");
  });

  it("derives runtime resources from existing required knowledge/tools/scenarios when not explicitly declared", () => {
    const draft: AgentDraft = {
      ...validDraft,
      skills: [{
        ...validDraft.skills[0],
        knowledge: [{ sourceId: "00000000-0000-4000-8000-000000000020", required: true }],
        tools: [{ toolId: "00000000-0000-4000-8000-000000000021", required: false, mutation: false, requiresConfirmation: false }],
      }],
      scenarios: [{
        ...validDraft.scenarios[0],
        id: "00000000-0000-4000-8000-000000000030",
        required: true,
      }],
    };
    const normalized = normalizeAgentDraft(draft);

    const requiredResources = normalized.runtime.resources.filter((r) => r.required);
    expect(requiredResources.some((r) => r.kind === "knowledge")).toBe(true);
    expect(normalized.runtime.resources.some((r) => r.kind === "tool")).toBe(true);
    expect(requiredResources.some((r) => r.kind === "scenario")).toBe(true);
  });

  it("normalizes unknown access mode to staff_handoff", () => {
    const draft: AgentDraft = {
      ...validDraft,
      runtime: {
        accessPolicies: [{
          operation: "unknown:op",
          mode: "unknown_mode" as unknown as AccessMode,
          lookupKeys: [],
          fieldSensitivity: {},
          publicProjection: [],
          documentVisibility: "none",
          consentPurpose: null,
          adapterPolicyRef: null,
          fallback: "deny",
        }],
        resources: [],
        documentPolicy: { uploadMode: "disabled", maxBytes: 0, mimeTypes: [] },
      },
    };
    const normalized = normalizeAgentDraft(draft);

    expect(normalized.runtime.accessPolicies[0].mode).toBe("staff_handoff");
  });
});

describe("parseAgentVersionSnapshot", () => {
  it("accepts a valid v1 snapshot", () => {
    const result = parseAgentVersionSnapshot(v1Snapshot);
    expect(result.schemaVersion).toBe(1);
  });

  it("rejects an object without schemaVersion", () => {
    expect(() => parseAgentVersionSnapshot({})).toThrow();
  });

  it("rejects null/undefined input", () => {
    expect(() => parseAgentVersionSnapshot(null)).toThrow();
    expect(() => parseAgentVersionSnapshot(undefined)).toThrow();
  });

  it("rejects the former Qwen identity without a compatibility parser", () => {
    expect(() => parseAgentVersionSnapshot({
      ...v1Snapshot,
      model: "qwen3:14b",
    })).toThrow("Invalid agent version snapshot");
  });
});

describe("normalizeAgentVersionSnapshot", () => {
  it("normalizes v1 snapshot to v5", () => {
    const v5 = normalizeAgentVersionSnapshot(v1Snapshot);
    expect(v5.schemaVersion).toBe(5);
    expect(v5.model).toBe(GENERATION_MODEL);
    expect(v5.embeddingModel).toBe("nomic-embed-text");
  });

  it("v5 round-trip is deterministic", () => {
    const first = normalizeAgentVersionSnapshot(v1Snapshot);
    const second = normalizeAgentVersionSnapshot(first);
    expect(second).toEqual(first);
  });

  it("produced snapshot has no secret-bearing keys", () => {
    const snap = normalizeAgentVersionSnapshot(v1Snapshot);
    const serialized = JSON.stringify(snap);
    expect(serialized).not.toMatch(/token|credential|endpoint|documentContent|vector/i);
  });

  it("v5 snapshot includes packageRevisionId on each skill", () => {
    const snap = normalizeAgentVersionSnapshot(v1Snapshot);
    for (const skill of snap.skills) {
      expect(skill).toHaveProperty("packageRevisionId");
      expect(skill.packageRevisionId).toBeNull();
    }
  });

  it("v5 snapshot includes empty documentPolicies", () => {
    const snap = normalizeAgentVersionSnapshot(v1Snapshot);
    expect(snap.runtime.documentPolicies).toEqual([]);
  });

  it("v3 round-trip is deterministic", () => {
    const first = normalizeAgentVersionSnapshot(v1Snapshot);
    const second = normalizeAgentVersionSnapshot(first);
    expect(second).toEqual(first);
  });
});

describe("v5 snapshot support", () => {
  it("normalizes v1 to v5 with empty documentPolicies", () => {
    const v5 = normalizeAgentVersionSnapshot(v1Snapshot);
    expect(v5.schemaVersion).toBe(5);
    expect(v5.runtime.documentPolicies).toEqual([]);
  });

  it("v4 round-trip normalizes to v5", () => {
    const v5 = normalizeAgentVersionSnapshot(v1Snapshot);
    const roundtrip = normalizeAgentVersionSnapshot(v5);
    expect(roundtrip.schemaVersion).toBe(5);
    expect(roundtrip).toEqual(v5);
  });

  it("v5 snapshot includes documentPolicies in runtime", () => {
    const v5 = normalizeAgentVersionSnapshot(v1Snapshot);
    expect(v5.runtime).toHaveProperty("documentPolicies");
    expect(Array.isArray(v5.runtime.documentPolicies)).toBe(true);
  });

  it("v5 snapshot produced by buildAgentSnapshot has empty documentPolicies", async () => {
    const { buildAgentSnapshot } = await import("@/lib/agents/snapshot");
    const snapshot = buildAgentSnapshot(validDraft);
    expect(snapshot.schemaVersion).toBe(5);
    expect(snapshot.runtime.documentPolicies).toEqual([]);
  });
});

describe("duplicate access policy rejection", () => {
  it("rejects runtime with duplicate operation in accessPolicies", () => {
    const draft: AgentDraft = {
      ...validDraft,
      runtime: {
        accessPolicies: [
          {
            operation: "read:public",
            mode: "public",
            lookupKeys: [],
            fieldSensitivity: {},
            publicProjection: [],
            documentVisibility: "none",
            consentPurpose: null,
            adapterPolicyRef: null,
            fallback: "deny",
          },
          {
            operation: "read:public",
            mode: "public",
            lookupKeys: [],
            fieldSensitivity: {},
            publicProjection: [],
            documentVisibility: "none",
            consentPurpose: null,
            adapterPolicyRef: null,
            fallback: "deny",
          },
        ],
        resources: [],
        documentPolicy: { uploadMode: "disabled", maxBytes: 0, mimeTypes: [] },
      },
    };
    const result = agentDraftSchema.safeParse(draft);
    expect(result.success).toBe(false);
    if (!result.success) {
      const issues = result.error.issues.filter((i) => i.message === "Operation akses harus unik.");
      expect(issues).toHaveLength(1);
    }
  });
});
