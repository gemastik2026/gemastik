import { describe, expect, it } from "vitest";
import {
  assembleKnowledgeAnswer,
  hasValidKnowledgeMarker,
  PublicTextFilter,
  type KnowledgeToolResult,
} from "../../src/conversations/agent/knowledge-answer";

const sourceId = "00000000-0000-4000-8000-000000000001";
const results: KnowledgeToolResult[] = [
  {
    status: "answered",
    sections: [
      {
        id: "K1.1",
        heading: "Persyaratan",
        claims: [
          {
            id: "K1.1.1",
            text: "Bawa KTP asli.",
            evidenceIds: ["e1"],
            citations: [
              {
                sourceId,
                title: "Syarat KTP",
                location: { type: "url", url: "https://example.go.id/ktp" },
              },
            ],
          },
        ],
      },
    ],
    unanswered: [],
  },
];

describe("knowledge answer assembly", () => {
  it("keeps a deterministic answer when a validated marker is present", () => {
    const answer = assembleKnowledgeAnswer("Silakan baca [[K1.1.1]] untuk detail.", results);
    expect(answer.text).toContain("Bawa KTP asli.");
    expect(answer.text).toContain("[1]");
    expect(answer.citations).toHaveLength(1);
    expect(answer.citations[0]?.referenceId).toBe("1");
  });

  it("detects valid markers across partial text and rejects unknown ids", () => {
    expect(hasValidKnowledgeMarker("[[K1.1.1]]", results)).toBe(true);
    expect(hasValidKnowledgeMarker("[[K9.9.9]]", results)).toBe(false);
    expect(hasValidKnowledgeMarker("[[K1.", results)).toBe(false);
  });

  it("removes raw UUIDs and keeps partial UUIDs buffered in the public filter", () => {
    const answer = assembleKnowledgeAnswer(`Bawa KTP ${sourceId} asli. [[K1.1.1]]`, results);
    expect(answer.text).not.toContain(sourceId);

    const filter = new PublicTextFilter();
    const first = filter.push(`Nomor ${sourceId}`);
    expect(first).not.toContain(sourceId);
    expect(first).not.toContain("00000000-0000");
    const tail = filter.flush();
    expect(`${first}${tail}`).not.toContain(sourceId);
  });
});
