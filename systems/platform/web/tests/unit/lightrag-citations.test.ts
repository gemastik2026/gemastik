import { describe, expect, it } from "vitest";
import { projectCitations } from "@/lib/lightrag/citations";

function fakeCitationDb(rows: unknown[]) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    then: (resolve: (value: unknown) => unknown) =>
      Promise.resolve({ data: rows, error: null }).then(resolve),
  };
  return { from: () => chain } as never;
}

const citationRows = (states: string[]) => states.map((state, index) => ({
  document_key: String.fromCharCode(97 + index).repeat(64),
  institution_id: "institution-1",
  agent_id: "agent-1",
  state,
  source: {
    id: `source-${index + 1}`,
    title: `Policy ${index + 1}`,
    kind: "url",
    source_url: `https://example.invalid/policy-${index + 1}`,
    storage_path: null,
    serving_state: "serving",
  },
  revision: {
    id: `revision-${index + 1}`,
    serving_state: state === "serving" ? "serving" : "not_serving",
  },
}));

const citationInput = () => ({
  institutionId: "institution-1",
  agentId: "agent-1",
  references: [
    { referenceId: "1", documentKey: "a".repeat(64) },
    { referenceId: "2", documentKey: "b".repeat(64) },
  ],
});

describe("projectCitations", () => {
  it("rejects the complete answer if any opaque reference is missing or cross-scoped", async () => {
    const db = fakeCitationDb([
      {
        document_key: "a".repeat(64),
        institution_id: "institution-1",
        agent_id: "agent-1",
        state: "serving",
        source: {
          id: "source-1", title: "Policy", kind: "url",
          source_url: "https://example.invalid/policy", storage_path: null,
          serving_state: "serving",
        },
        revision: { id: "revision-1", serving_state: "serving" },
      },
    ]);
    await expect(projectCitations(db, {
      institutionId: "institution-1",
      agentId: "agent-1",
      references: [
        { referenceId: "1", documentKey: "a".repeat(64) },
        { referenceId: "2", documentKey: "b".repeat(64) },
      ],
    })).rejects.toMatchObject({ code: "REFERENCE_SCOPE_MISMATCH" });
  });

  it("accepts serving and pending-delete mappings without exposing opaque keys", async () => {
    const db = fakeCitationDb(citationRows(["serving", "deleting"]));
    const citations = await projectCitations(db, citationInput());
    expect(citations).toHaveLength(2);
    expect(JSON.stringify(citations)).not.toContain("documentKey");
    expect(citations[0]).toMatchObject({ sourceId: "source-1", title: "Policy 1" });
  });
});
