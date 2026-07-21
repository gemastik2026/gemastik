import type { RuntimePorts } from "@/lib/runtime/ports";

export function createMockRuntimePorts(): RuntimePorts {
  let idCounter = 0;

  return {
    loadPublishedAgent: async () => ({
      id: "agent_mock_01",
      name: "Mock Agent",
      versionId: "ver_mock_01",
      skills: [{ id: "skill_mock_01", name: "Mock Skill" }],
      runtimeConfig: {},
    }),

    generateModel: async () => ({
      role: "assistant",
      content: "Mock response from the simulated agent.",
    }),

    retrieveScoped: async () => [],

    resolveAccessPolicy: async () => ({
      operation: "mock",
      mode: "public",
      lookupKeys: [],
      fieldSensitivity: {},
      publicProjection: [],
      documentVisibility: "none",
      consentPurpose: null,
      adapterPolicyRef: null,
      fallback: "deny",
    }),

    callTool: async () => ({
      result: { status: "ok", data: null },
      citations: [],
    }),

    readRuntimeStore: async () => null,

    writeRuntimeStore: async () => {},

    requestConsent: async () => ({
      consentId: "consent_mock_01",
    }),

    requestHandoff: async () => {},

    appendEvent: async () => {},

    now: () => new Date("2025-06-01T12:00:00Z"),

    generateId: () => `mock_${++idCounter}`,
  };
}
