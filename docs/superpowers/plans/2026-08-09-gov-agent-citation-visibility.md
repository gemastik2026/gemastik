# Gov-Agent Citation Visibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Render only the [n] sources used by a Gov-Agent answer, link each marker to its matching source, and preserve complete citation metadata through streaming.

**Architecture:** Keep LightRAG reference IDs with every server-projected citation and carry the complete citation object through the public contract and browser reducer. The message renderer parses numeric markers, turns valid markers into internal anchors, and filters the Sumber section to only those cited markers; trusted page/document/image URLs remain external links.

**Tech Stack:** Next.js 16, React 19, TypeScript, Zod, React Markdown, Vitest, Testing Library.

## Global Constraints

- Show only sources whose numeric markers occur in the answer; never show unused retrieval candidates.
- Keep referenceId aligned with the LightRAG numeric reference ID; legacy citations without it use their one-based array position.
- Use only verified HTTP(S) URLs from trusted Knowledge metadata; never ask the model to author a source URL.
- Keep opaque LightRAG document keys and internal storage paths out of public citations.
- Preserve file and attachment citations without public URLs.
- Use apply_patch for source edits and write each failing test before its production change.

---

### Task 1: Preserve reference identity and project every candidate citation

**Files:**
- Modify: systems/platform/web/lib/gov-agent/contracts.ts
- Modify: systems/platform/web/lib/lightrag/citations.ts
- Test: systems/platform/web/tests/unit/gov-agent-contracts.test.ts
- Test: systems/platform/web/tests/unit/lightrag-citations.test.ts

**Interfaces:**
- Consumes: Reference { referenceId: string; documentKey: string } from lib/lightrag/contracts.ts.
- Produces: Citation { referenceId?: string; sourceId: string; title: string; location: ...; links?: string[]; images?: string[] } and a projectCitations result containing every validated input reference in input order.

- [ ] Step 1: Write the failing public-contract test.

Extend the citation case in tests/unit/gov-agent-contracts.test.ts with referenceId: "4", assert it survives conversationViewSchema.parse, and assert an older citation without referenceId still parses. Add rejection cases for referenceId "0" and "10000".

    expect(view.messages[0].citations[0].referenceId).toBe("4");
    expect(() => conversationViewSchema.parse({
      ...view,
      messages: [{ ...message, citations: [{
        ...message.citations[0],
        referenceId: "0",
      }] }],
    })).toThrow();

- [ ] Step 2: Run the contract test and verify the intended failure.

Run:
    cd systems/platform/web && npx vitest run tests/unit/gov-agent-contracts.test.ts
Expected: FAIL because referenceId is not yet accepted by citationSchema.

- [ ] Step 3: Write the failing projection test.

Add a projectCitations case with four serving web rows and four references whose IDs are "1" through "4". Make the fourth title unrelated to the query and assert all four projected citations remain, with matching IDs. Keep scrape metadata on the first row and assert its links/images remain.

    const rows = citationRows(["serving", "serving", "serving", "serving"]);
    const citations = await projectCitations(dbClient(db), {
      query: "policy 1",
      references: rows.map((row, index) => ({
        referenceId: String(index + 1),
        documentKey: row.document_key,
      })),
    });
    expect(citations.map((citation) => citation.referenceId))
      .toEqual(["1", "2", "3", "4"]);

- [ ] Step 4: Run the projection test and verify the old cap fails.

Run:
    cd systems/platform/web && npx vitest run tests/unit/lightrag-citations.test.ts
Expected: FAIL because projectCitations currently returns only relevant results or three fallback results.

- [ ] Step 5: Implement the minimal contract and projection changes.

In contracts.ts add:
    referenceId: z.string().regex(/^[1-9][0-9]{0,3}$/).optional(),

In citations.ts set referenceId: reference.referenceId on every projected citation. Remove relevance selection and fallback slicing from the return path; return projected.map((item) => item.citation) in input order. Keep all scope checks and trusted URL enrichment unchanged. Remove helpers/constants that become unused after this change.

- [ ] Step 6: Run both focused tests.

Run:
    cd systems/platform/web && npx vitest run tests/unit/gov-agent-contracts.test.ts tests/unit/lightrag-citations.test.ts
Expected: PASS, including legacy citation cases, URL validation, and the four-reference projection case.

- [ ] Step 7: Commit the server contract and projection change.

    git add systems/platform/web/lib/gov-agent/contracts.ts systems/platform/web/lib/lightrag/citations.ts systems/platform/web/tests/unit/gov-agent-contracts.test.ts systems/platform/web/tests/unit/lightrag-citations.test.ts
    git commit -m "fix: preserve all citation reference ids"

### Task 2: Preserve full citation objects in the browser stream

**Files:**
- Modify: systems/platform/web/components/gov-agent/reducer.ts
- Test: systems/platform/web/tests/unit/gov-agent-reducer.test.ts

**Interfaces:**
- Consumes: Citation from lib/gov-agent/contracts.ts and the existing client dispatch { type: "citation", ...event.citation }.
- Produces: a reducer citation action that stores referenceId, links, and images without widening them to unvalidated values.

- [ ] Step 1: Write the failing reducer test.

Dispatch a citation action containing page, document, and image metadata and assert all fields are present in draftAssistant.citations[0].

    const next = govAgentReducer(
      {
        ...INITIAL_STATE,
        conversation: {
          conversationId: "conv-1",
          version: 0,
          state: "active",
          messages: [],
          prompt: null,
        },
      },
      {
        type: "citation",
        sourceId: "00000000-0000-4000-8000-000000000003",
        referenceId: "4",
        title: "Alur Permohonan",
        location: { type: "url", url: "https://example.go.id/permohonan" },
        links: ["https://example.go.id/formulir.pdf"],
        images: ["https://example.go.id/alur.png"],
      },
    );
    expect(next.draftAssistant?.citations[0]).toMatchObject({
      referenceId: "4",
      links: ["https://example.go.id/formulir.pdf"],
      images: ["https://example.go.id/alur.png"],
    });

- [ ] Step 2: Run the reducer test and verify it fails.

Run:
    cd systems/platform/web && npx vitest run tests/unit/gov-agent-reducer.test.ts
Expected: FAIL because ClientAction does not declare the optional fields and the reducer drops them.

- [ ] Step 3: Implement the typed citation action.

Import Citation in reducer.ts. Replace the hand-written citation action shape with a Citation-based action that is assignable from { type: "citation", ...event.citation }, and append the complete citation object in the reducer case. Do not cast away links, images, or referenceId.

- [ ] Step 4: Run the reducer test.

Run:
    cd systems/platform/web && npx vitest run tests/unit/gov-agent-reducer.test.ts
Expected: PASS.

- [ ] Step 5: Commit the stream preservation change.

    git add systems/platform/web/components/gov-agent/reducer.ts systems/platform/web/tests/unit/gov-agent-reducer.test.ts
    git commit -m "fix: preserve streamed citation metadata"

### Task 3: Render only cited markers and link them to their sources

**Files:**
- Modify: systems/platform/web/components/gov-agent/message.tsx
- Modify: systems/platform/web/app/globals.css
- Test: systems/platform/web/tests/components/gov-agent-v2.test.tsx
- Test: systems/platform/web/tests/gov-agent-ui.test.tsx

**Interfaces:**
- Consumes: ConversationView message citations with optional referenceId, links, and images.
- Produces: a Message that renders valid [n] markers as internal anchors and only renders matching citation rows under data-testid="message-citations".

- [ ] Step 1: Write failing UI tests.

Add a Message case whose content contains [1] and whose citations are numbered 1 and 2. Assert [1] links to #citation-1, the used title is present, and the unused title is absent. Add a legacy case without referenceId and assert the first citation maps to [1]. Update the existing page/document/image citation case so its answer contains [1], and assert the source row has id citation-1 plus safe external-link attributes.

    expect(screen.getByRole("link", { name: "[1]" }))
      .toHaveAttribute("href", "#citation-1");
    expect(screen.getByText("Halaman resmi")).toBeInTheDocument();
    expect(screen.queryByText("Sumber tidak digunakan"))
      .not.toBeInTheDocument();

- [ ] Step 2: Run the UI tests and verify the intended failures.

Run:
    cd systems/platform/web && npx vitest run tests/components/gov-agent-v2.test.tsx tests/gov-agent-ui.test.tsx
Expected: FAIL because the current renderer neither linkifies inline markers nor filters the citation array.

- [ ] Step 3: Implement citation marker extraction and filtering.

In message.tsx add pure helpers equivalent to:
    function citationReferenceId(citation: Citation, index: number): string {
      return citation.referenceId ?? String(index + 1);
    }

    function citedReferenceIds(content: string): Set<string> {
      return new Set([...content.matchAll(/\[(\d{1,4})\]/g)]
        .map((match) => match[1]!));
    }

Use the stripped answer content to select citations whose effective reference ID is in the set. Render the citation block only when the selected list is non-empty. Give each selected row id citation-{referenceId} and render its title as an anchor to the official page URL when available.

- [ ] Step 4: Implement safe inline marker links.

Transform only known numeric markers in the Markdown input into internal Markdown links before passing it to ReactMarkdown; leave unknown markers unchanged. Use the known reference-ID set so arbitrary [n] text cannot link to a non-existent source. Apply the transform after stripModelReferences so the model's duplicate References section is not rendered.

- [ ] Step 5: Preserve related URL rendering for cited sources only.

Continue rendering validated links and images for each selected citation, with target="_blank" and rel="noreferrer". Do not render groups for filtered-out citations. Keep the error branch unchanged.

- [ ] Step 6: Add compact styles.

Update globals.css only as needed for the internal marker link, source-row anchor offset, and existing citation layout. Keep source links readable on narrow screens with overflow-wrap: anywhere.

- [ ] Step 7: Run the UI tests.

Run:
    cd systems/platform/web && npx vitest run tests/components/gov-agent-v2.test.tsx tests/gov-agent-ui.test.tsx
Expected: PASS, including filtering, internal markers, external URLs, and legacy citations.

- [ ] Step 8: Commit the selective citation renderer.

    git add systems/platform/web/components/gov-agent/message.tsx systems/platform/web/app/globals.css systems/platform/web/tests/components/gov-agent-v2.test.tsx systems/platform/web/tests/gov-agent-ui.test.tsx
    git commit -m "fix: show only cited sources in gov agent"

### Task 4: Full verification and handoff

**Files:**
- Inspect only: files changed in Tasks 1–3.

- [ ] Step 1: Run the focused citation suite.

    cd systems/platform/web && npx vitest run tests/unit/gov-agent-contracts.test.ts tests/unit/lightrag-citations.test.ts tests/unit/gov-agent-reducer.test.ts tests/components/gov-agent-v2.test.tsx tests/gov-agent-ui.test.tsx
Expected: PASS.

- [ ] Step 2: Run platform typecheck and lint.

    npm run typecheck --workspace @gemastik/platform-web
    npm run lint --workspace @gemastik/platform-web
Expected: both exit 0 with no TypeScript or ESLint errors.

- [ ] Step 3: Inspect the diff and status.

    git diff --check
    git status --short --branch
    git diff HEAD~3..HEAD --stat
Confirm only the citation specification, plan, contract/projection, reducer, UI, CSS, and related tests changed; confirm no credentials or opaque document keys were added to public output.

- [ ] Step 4: Run the full platform unit suite.

    cd systems/platform/web && npm test
Expected: PASS. If an unrelated pre-existing failure occurs, record its exact test and output instead of weakening citation assertions.

- [ ] Step 5: Report evidence.

Report the focused tests, typecheck, lint, full suite result, and final commit IDs. Do not add a code change solely to satisfy a test.
