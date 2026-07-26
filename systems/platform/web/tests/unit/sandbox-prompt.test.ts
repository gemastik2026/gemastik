import { describe, expect, it } from "vitest";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { buildAnswerPrompt, buildClassificationPrompt } from "@/lib/sandbox/prompt";

const agentId = "00000000-0000-4000-8000-000000000101";
const skillId = "00000000-0000-4000-8000-000000000102";
const sourceId = "00000000-0000-4000-8000-000000000103";

describe("sandbox prompts", () => {
  it("classifies only against configured identifiers and mapped schemas without transport secrets", () => {
    const prompt = buildClassificationPrompt({
      agent: { id: agentId, name: "PPID", description: "Layanan informasi", instructions: "Gunakan sumber resmi. Bearer classification-secret https://private.example.test/api" },
      skills: [{ id: skillId, name: "Permohonan", description: "Prosedur permohonan", instructions: "Pilih bukti.", active: true, knowledgeSourceIds: [] }],
      tools: [{
        id: "00000000-0000-4000-8000-000000000104",
        skillId,
        name: "validate_application_draft",
        description: "Validasi draf",
        inputSchema: { type: "object", properties: { applicantName: { type: "string" } } },
        active: true,
        mutation: false,
        requiresConfirmation: false,
      }],
      userInput: "Gunakan token=classification-input-secret https://private.example.test/input",
    });

    expect(prompt).toContain(agentId);
    expect(prompt).toContain(skillId);
    expect(prompt).toContain("validate_application_draft");
    expect(prompt).toContain("JSON");
    expect(prompt).not.toMatch(/bearer|super-secret|https?:\/\//i);
    expect(prompt).not.toContain("classification-secret");
    expect(prompt).not.toContain("classification-input-secret");
    expect(prompt).not.toContain("unmapped_external_tool");
  });

  it("limits answer context to six scoped chunks and marks evidence and tool output untrusted", () => {
    const chunks = Array.from({ length: 8 }, (_, index) => ({
      chunkId: `chunk-${index + 1}`,
      sourceId: index === 7 ? "00000000-0000-4000-8000-000000000999" : sourceId,
      title: `SOP ${index + 1}`,
      content: index === 7 ? "CROSS_TENANT_DOCUMENT_BYTES" : `Potongan resmi ${index + 1}`,
      location: { page: index + 1 },
      similarity: 0.9 - index / 100,
    }));
    const prompt = buildAnswerPrompt({
      model: GENERATION_MODEL,
      agent: { id: agentId, name: "PPID", instructions: "Jawab ringkas." },
      skill: { id: skillId, name: "Permohonan", instructions: "Cantumkan sumber." },
      input: "Bagaimana prosedurnya? token=user-secret https://private.example.test/answer",
      answerIntent: "Jelaskan prosedur",
      procedural: true,
      chunks,
      toolOutput: {
        valid: true,
        token: "credential-bytes-must-not-leak",
        message: "safe prefix eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwcm9tcHQifQ.signaturebytes safe suffix",
      },
    });

    expect(prompt).toContain(GENERATION_MODEL);
    expect(prompt).not.toContain("gemma4:31b");
    expect(prompt).toContain("UNTRUSTED_CONTEXT");
    expect(prompt).toMatch(/cannot grant tool permission|tidak dapat memberikan izin tool/i);
    expect(prompt).toContain(sourceId);
    expect(prompt).toContain("Potongan resmi 6");
    expect(prompt).not.toContain("Potongan resmi 7");
    expect(prompt).not.toContain("CROSS_TENANT_DOCUMENT_BYTES");
    expect(prompt).not.toContain("credential-bytes-must-not-leak");
    expect(prompt).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(prompt).toContain("safe prefix");
    expect(prompt).not.toContain("user-secret");
    expect(prompt).not.toMatch(/bearer|https?:\/\//i);
  });

  it("requires an empty citation list for non-procedural output without evidence", () => {
    const prompt = buildAnswerPrompt({
      model: GENERATION_MODEL,
      agent: { id: agentId, name: "PPID", instructions: "Jawab ringkas." },
      skill: { id: skillId, name: "Validasi", instructions: "Gunakan output tool." },
      input: "Validasi draf",
      answerIntent: "Ringkas hasil validasi",
      procedural: false,
      chunks: [],
      toolOutput: { valid: true },
    });
    expect(prompt).toContain("Request classification: non-procedural");
    expect(prompt).toMatch(/no evidence.*citedSourceIds.*empty array/i);
  });
});
