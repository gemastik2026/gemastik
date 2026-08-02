import { describe, expect, it } from "vitest";
import { projectCitations } from "@/lib/lightrag/citations";

function fakeCitationDb(...resultSets: unknown[][]) {
  let query = 0;
  const chain = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    then: (resolve: (value: unknown) => unknown) =>
      Promise.resolve({ data: resultSets[query++] ?? [], error: null }).then(resolve),
  };
  return { from: () => chain } as never;
}

const citationRows = (states: string[]) => states.map((state, index) => ({
  document_key: String.fromCharCode(97 + index).repeat(64),
  institution_id: "institution-1",
  agent_id: "agent-1",
  state,
  source_id: `source-${index + 1}`,
  revision_id: `revision-${index + 1}`,
  content_checksum: `checksum-${index + 1}`,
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
    title_snapshot: null,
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
        source_id: "source-1",
        revision_id: "revision-1",
        content_checksum: "checksum-1",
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

  it("accepts only a pending, processing, or deleted adapter replica of a serving revision", async () => {
    const serving = citationRows(["serving"])[0]!;
    const staleReplica = {
      ...serving,
      document_key: "b".repeat(64),
      state: "deleted",
      revision: { ...serving.revision, serving_state: "serving" },
    };
    const db = fakeCitationDb([serving, staleReplica], [serving]);

    await expect(projectCitations(db, citationInput())).resolves.toHaveLength(2);
  });

  it("projects the serving revision title, not the pending latest source title, until cutover", async () => {
    const row = citationRows(["serving"])[0]!;
    const beforeCutover = {
      ...row,
      source: { ...row.source, title: "New pending title" },
      revision: { ...row.revision, title_snapshot: "Old serving title" },
    };
    const beforeDb = fakeCitationDb([beforeCutover]);
    const before = await projectCitations(beforeDb, {
      institutionId: "institution-1",
      agentId: "agent-1",
      references: [{ referenceId: "1", documentKey: "a".repeat(64) }],
    });
    expect(before[0].title).toBe("Old serving title");

    const afterCutover = {
      ...beforeCutover,
      revision: { ...beforeCutover.revision, title_snapshot: "New serving title" },
    };
    const afterDb = fakeCitationDb([afterCutover]);
    const after = await projectCitations(afterDb, {
      institutionId: "institution-1",
      agentId: "agent-1",
      references: [{ referenceId: "1", documentKey: "a".repeat(64) }],
    });
    expect(after[0].title).toBe("New serving title");
  });

  it("serving web mappings keep the file retrieval scope", async () => {
    const row = citationRows(["serving"])[0]!;
    const webRow = { ...row, source: { ...row.source, kind: "web" as const } };
    const db = fakeCitationDb([webRow]);
    const citations = await projectCitations(db, {
      institutionId: "institution-1",
      agentId: "agent-1",
      references: [{ referenceId: "1", documentKey: "a".repeat(64) }],
    });
    expect(citations[0]).toMatchObject({ location: { type: "file" }, title: "Policy 1" });
  });
});
