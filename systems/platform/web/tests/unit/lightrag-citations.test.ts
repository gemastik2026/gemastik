import { describe, expect, it } from "vitest";
import { projectCitations } from "@/lib/lightrag/citations";

const spaceId = "00000000-0000-4000-8000-000000000001";
const globalAgentId = "00000000-0000-4000-8000-000000000001";

function fakeCitationDb(...resultSets: unknown[][]) {
  let query = 0;
  const selectStatements: string[] = [];
  const chain = {
    select: (columns: string) => {
      selectStatements.push(columns);
      return chain;
    },
    eq: () => chain,
    in: () => chain,
    then: (resolve: (value: unknown) => unknown) =>
      Promise.resolve({ data: resultSets[query++] ?? [], error: null }).then(resolve),
  };
  return {
    query: () => chain,
    selectStatement: () => selectStatements.join("\n"),
  };
}

type CitationDb = ReturnType<typeof fakeCitationDb>;

function dbClient(db: CitationDb) {
  return { from: () => db.query() } as never;
}

const spaceOwner = (overrides: Record<string, unknown> = {}) => ({
  owner_scope: "platform",
  institution_id: null,
  institutions: null,
  ...overrides,
});

const citationRows = (states: string[], owner: Record<string, unknown> = {}) =>
  states.map((state, index) => ({
    document_key: String.fromCharCode(97 + index).repeat(64),
    knowledge_space_id: spaceId,
    agent_id: globalAgentId,
    state,
    source_id: `source-${index + 1}`,
    revision_id: `revision-${index + 1}`,
    content_checksum: `checksum-${index + 1}`,
    knowledge_space: spaceOwner(owner),
    source: {
      id: `source-${index + 1}`,
      knowledge_space_id: spaceId,
      title: `Policy ${index + 1}`,
      kind: "url",
      source_url: `https://example.invalid/policy-${index + 1}`,
      storage_path: null,
      serving_state: "serving",
    },
    revision: {
      id: `revision-${index + 1}`,
      knowledge_space_id: spaceId,
      serving_state: state === "serving" ? "serving" : "not_serving",
      title_snapshot: null,
    },
  }));

const citationInput = (query?: string) => ({
  references: [
    { referenceId: "1", documentKey: "a".repeat(64) },
    { referenceId: "2", documentKey: "b".repeat(64) },
  ],
  ...(query ? { query } : {}),
});

describe("projectCitations", () => {
  it("rejects the complete answer if any opaque reference is missing or cross-scoped", async () => {
    const db = fakeCitationDb([
      {
        document_key: "a".repeat(64),
        knowledge_space_id: spaceId,
        agent_id: globalAgentId,
        state: "serving",
        source_id: "source-1",
        revision_id: "revision-1",
        content_checksum: "checksum-1",
        knowledge_space: spaceOwner(),
        source: {
          id: "source-1",
          knowledge_space_id: spaceId,
          title: "Policy",
          kind: "url",
          source_url: "https://example.invalid/policy",
          storage_path: null,
          serving_state: "serving",
        },
        revision: { id: "revision-1", knowledge_space_id: spaceId, serving_state: "serving" },
      },
    ]);
    await expect(projectCitations(dbClient(db), citationInput())).rejects.toMatchObject({
      code: "REFERENCE_SCOPE_MISMATCH",
    });
  });

  it("accepts serving and pending-delete mappings without exposing opaque keys", async () => {
    const db = fakeCitationDb(citationRows(["serving", "deleting"]));
    const citations = await projectCitations(dbClient(db), citationInput());
    expect(citations).toHaveLength(2);
    expect(JSON.stringify(citations)).not.toContain("documentKey");
    expect(citations[0]).toMatchObject({ sourceId: "source-1", title: "Policy 1" });
  });

  it("accepts only a pending, processing, or deleted adapter replica of a serving revision", async () => {
    const serving = citationRows(["serving"])[0];
    const staleReplica = {
      ...serving,
      document_key: "b".repeat(64),
      state: "deleted",
      revision: { ...serving.revision, serving_state: "serving" },
    };
    const db = fakeCitationDb([serving, staleReplica], [serving]);

    await expect(projectCitations(dbClient(db), citationInput())).resolves.toHaveLength(2);
  });

  it("rejects a cross-Space mapping where the source lives in another Space", async () => {
    const row = citationRows(["serving"])[0];
    const crossSpace = {
      ...row,
      source: { ...row.source, knowledge_space_id: "00000000-0000-4000-8000-0000000000ff" },
    };
    const db = fakeCitationDb([crossSpace]);
    await expect(
      projectCitations(dbClient(db), {
        references: [{ referenceId: "1", documentKey: "a".repeat(64) }],
      }),
    ).rejects.toMatchObject({ code: "REFERENCE_SCOPE_MISMATCH" });
  });

  it("rejects a legacy global mapping after the owner-scoped cutover", async () => {
    const row = citationRows(["serving"])[0];
    const legacy = {
      ...row,
      knowledge_space_id: "global",
      knowledge_space: null,
      source: { ...row.source, knowledge_space_id: "global" },
      revision: { ...row.revision, knowledge_space_id: "global" },
    };
    const db = fakeCitationDb([legacy]);
    await expect(
      projectCitations(dbClient(db), {
        references: [{ referenceId: "1", documentKey: "a".repeat(64) }],
      }),
    ).rejects.toMatchObject({ code: "REFERENCE_SCOPE_MISMATCH" });
  });

  it("projects the serving revision title, not the pending latest source title", async () => {
    const row = citationRows(["serving"])[0];
    const beforeCutover = {
      ...row,
      source: { ...row.source, title: "New pending title" },
      revision: { ...row.revision, title_snapshot: "Old serving title" },
    };
    const beforeDb = fakeCitationDb([beforeCutover]);
    const before = await projectCitations(dbClient(beforeDb), {
      references: [{ referenceId: "1", documentKey: "a".repeat(64) }],
    });
    expect(before[0].title).toBe("Old serving title");

    const afterCutover = {
      ...beforeCutover,
      revision: { ...beforeCutover.revision, title_snapshot: "New serving title" },
    };
    const afterDb = fakeCitationDb([afterCutover]);
    const after = await projectCitations(dbClient(afterDb), {
      references: [{ referenceId: "1", documentKey: "a".repeat(64) }],
    });
    expect(after[0].title).toBe("New serving title");
  });

  it("serving web mappings expose the canonical page URL", async () => {
    const row = citationRows(["serving"])[0];
    const webRow = { ...row, source: { ...row.source, kind: "web" as const } };
    const db = fakeCitationDb([webRow]);
    const citations = await projectCitations(dbClient(db), {
      references: [{ referenceId: "1", documentKey: "a".repeat(64) }],
    });
    expect(citations[0]).toMatchObject({
      location: { type: "url", url: "https://example.invalid/policy-1" },
      title: "Policy 1",
    });
  });

  it("projects document and image URLs from the exact promoted scrape revision", async () => {
    const row = citationRows(["serving"])[0];
    const webRow = { ...row, source: { ...row.source, kind: "web" as const } };
    const db = fakeCitationDb(
      [webRow],
      [
        {
          knowledge_space_id: spaceId,
          knowledge_source_id: "source-1",
          promoted_revision_id: "revision-1",
          state: "indexed",
          links: ["https://example.invalid/formulir.pdf", "javascript:alert(1)"],
          images: [
            "https://fonts.gstatic.com/s/i/productlogos/translate/v14/24px.svg",
            "https://example.invalid/alur.png",
            "https://example.invalid/alur.png",
          ],
        },
      ],
    );
    const citations = await projectCitations(dbClient(db), {
      references: [{ referenceId: "1", documentKey: "a".repeat(64) }],
    });

    expect(citations[0]).toMatchObject({
      sourceId: "source-1",
      location: { type: "url", url: "https://example.invalid/policy-1" },
      links: ["https://example.invalid/formulir.pdf"],
      images: ["https://example.invalid/alur.png"],
    });
  });

  it("keeps every reference and its stable reference ID available for marker filtering", async () => {
    const rows = citationRows(["serving", "serving", "serving", "serving"]);
    const db = fakeCitationDb(
      rows.map((row) => ({
        ...row,
        source: { ...row.source, kind: "web" as const },
      })),
      [
        {
          knowledge_space_id: spaceId,
          knowledge_source_id: "source-1",
          promoted_revision_id: "revision-1",
          state: "indexed",
          links: ["https://example.invalid/formulir.pdf"],
          images: ["https://example.invalid/alur.png"],
        },
      ],
    );
    const citations = await projectCitations(dbClient(db), {
      query: "policy 1",
      references: rows.map((row, index) => ({
        referenceId: String(index + 1),
        documentKey: row.document_key,
      })),
    });

    expect(citations.map((citation) => citation.referenceId)).toEqual(["1", "2", "3", "4"]);
    expect(citations[0]).toMatchObject({
      links: ["https://example.invalid/formulir.pdf"],
      images: ["https://example.invalid/alur.png"],
    });
  });

  it("projects every source citation so the answer can select used markers", async () => {
    const db = fakeCitationDb(citationRows(["serving", "serving"]));
    const citations = await projectCitations(dbClient(db), citationInput("policy 2"));

    expect(citations).toHaveLength(2);
    expect(citations[1]).toMatchObject({
      sourceId: "source-2",
      title: "Policy 2",
    });
  });

  it("accepts serving citations owned by an active institution", async () => {
    const row = citationRows(["serving"], {
      owner_scope: "institution",
      institution_id: "00000000-0000-4000-8000-000000000031",
      institutions: { status: "active" },
    })[0];
    const db = fakeCitationDb([row]);
    const citations = await projectCitations(dbClient(db), {
      references: [{ referenceId: "1", documentKey: "a".repeat(64) }],
    });
    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({ sourceId: "source-1" });
  });

  it("rejects a serving citation whose owning institution is inactive", async () => {
    const row = citationRows(["serving"], {
      owner_scope: "institution",
      institution_id: "00000000-0000-4000-8000-000000000032",
      institutions: { status: "inactive" },
    })[0];
    const db = fakeCitationDb([row]);
    await expect(
      projectCitations(dbClient(db), {
        references: [{ referenceId: "1", documentKey: "a".repeat(64) }],
      }),
    ).rejects.toMatchObject({ code: "REFERENCE_SCOPE_MISMATCH" });
  });

  it("rejects a pending replica owned by an inactive institution even when a serving replica exists", async () => {
    const pending = {
      ...citationRows(["pending"], {
        owner_scope: "institution",
        institution_id: "00000000-0000-4000-8000-000000000032",
        institutions: { status: "inactive" },
      })[0],
      revision: { ...citationRows(["serving"])[0].revision, serving_state: "serving" },
    };
    const db = fakeCitationDb([pending]);
    await expect(
      projectCitations(dbClient(db), {
        references: [{ referenceId: "1", documentKey: "a".repeat(64) }],
      }),
    ).rejects.toMatchObject({ code: "REFERENCE_SCOPE_MISMATCH" });
  });

  it("queries the mapping Space owner and institution status", async () => {
    const row = citationRows(["serving"])[0];
    const db = fakeCitationDb([row]);
    await projectCitations(dbClient(db), {
      references: [{ referenceId: "1", documentKey: "a".repeat(64) }],
    });
    expect(db.selectStatement()).toContain("knowledge_space");
    expect(db.selectStatement()).toContain("owner_scope");
    expect(db.selectStatement()).toContain("institutions");
  });
});
