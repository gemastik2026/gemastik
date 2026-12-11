import { describe, expect, it } from "vitest";
import { restrictConnectionTools, type AgentMcpConnection } from "../../src/conversations/agent/agent-mcp";
import {
  serviceOfferPrompt,
  type ActiveService,
  type PendingServiceOffer,
} from "../../src/conversations/agent/service-registry.service";

function connection(): AgentMcpConnection {
  return {
    id: "connection-a",
    name: "Instansi A",
    protocolRevision: null,
    capabilities: {},
    tools: [
      {
        id: "tool-shared",
        connectionId: "connection-a",
        connectionName: "Instansi A",
        name: "layanan.status",
        description: "",
        inputSchema: {},
        capabilityMetadata: {},
        operationClass: "read",
        reviewMetadata: null,
        documentPolicy: {},
        validationTool: null,
        reconcileTool: null,
      },
      {
        id: "tool-a",
        connectionId: "connection-a",
        connectionName: "Instansi A",
        name: "layanan.a",
        description: "",
        inputSchema: {},
        capabilityMetadata: {},
        operationClass: "read",
        reviewMetadata: null,
        documentPolicy: {},
        validationTool: null,
        reconcileTool: null,
      },
      {
        id: "tool-b",
        connectionId: "connection-a",
        connectionName: "Instansi A",
        name: "layanan.b",
        description: "",
        inputSchema: {},
        capabilityMetadata: {},
        operationClass: "transaction",
        reviewMetadata: null,
        documentPolicy: {},
        validationTool: "layanan.validate_b",
        reconcileTool: null,
      },
    ],
    readOnlyTools: [],
    transactionTools: [],
    skills: [],
    secret: {
      id: "connection-a",
      endpoint: "https://example.test/mcp",
      referenceAdapter: false,
      authType: "none",
      encryptedCredential: null,
      credentialIv: null,
      credentialTag: null,
    },
  };
}

describe("service tool grants", () => {
  it("keeps only tools granted to the active revision", () => {
    const restricted = restrictConnectionTools([connection()], [
      { connectionId: "connection-a", toolName: "layanan.status" },
      { connectionId: "connection-a", toolName: "layanan.b" },
    ]);
    expect(restricted).toHaveLength(1);
    expect(restricted[0]?.tools.map((tool) => tool.name)).toEqual([
      "layanan.status",
      "layanan.b",
    ]);
    expect(restricted[0]?.readOnlyTools.map((tool) => tool.name)).toEqual(["layanan.status"]);
    expect(restricted[0]?.transactionTools.map((tool) => tool.name)).toEqual(["layanan.b"]);
  });

  it("drops a connection when no tool is granted", () => {
    expect(restrictConnectionTools([connection()], [])).toEqual([]);
  });
});

describe("service offer prompt", () => {
  it("projects only public offer metadata", () => {
    const active: ActiveService = {
      skillId: "skill-a",
      revisionId: "revision-a",
      connectionId: "connection-a",
      name: "Layanan A",
      institution: "Instansi A",
      revision: 1,
      digest: "digest-a",
      activationVersion: 2,
    };
    const offer: PendingServiceOffer = {
      offerId: "6a3a0ca6-7f36-4c51-95bf-aeca85faba6e",
      skillId: "skill-b",
      revisionId: "revision-b",
      connectionId: "connection-a",
      serviceName: "Layanan B",
      institution: "Instansi A",
      summary: "Ringkasan publik B",
      activationVersion: 2,
      expiresAt: "2026-12-11T12:00:00.000Z",
    };
    expect(serviceOfferPrompt(offer, active)).toEqual({
      kind: "service_offer",
      offerId: offer.offerId,
      serviceId: offer.skillId,
      serviceName: offer.serviceName,
      institution: offer.institution,
      summary: offer.summary,
      switchingFrom: active.name,
      expiresAt: offer.expiresAt,
    });
    expect(JSON.stringify(serviceOfferPrompt(offer, active))).not.toContain("revision-a");
  });
});
