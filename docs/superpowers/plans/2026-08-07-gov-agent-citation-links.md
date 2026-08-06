# Gov-Agent Citation Links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make PPID Gov-Agent answers show verified Knowledge page, document, and image URLs and verify the full flow in the browser.

**Architecture:** Extend the server-side citation projection with bounded HTTP(S) URL metadata from the exact scraped revision, carry that metadata through the existing stream/persistence contract, and render it in the assistant message. Publish the existing PPID Knowledge sources through the management UI so the live agent can retrieve them.

**Tech Stack:** Next.js/React, TypeScript, Zod, Supabase queries, Vitest, Playwright CLI.

## Global Constraints

- Use only URLs returned by the trusted Knowledge source or its exact scraped revision; never ask the model to invent source URLs.
- Keep opaque LightRAG document keys and internal storage paths out of public citations.
- Use `apply_patch` for local file edits.
- Preserve existing file and attachment citations without requiring URLs.
- Validate every browser-facing URL as HTTP(S), deduplicate it, and bound its count.

---

### Task 1: Lock the citation data contract with failing tests

**Files:**
- Modify: `systems/platform/web/tests/unit/gov-agent-contracts.test.ts`
- Modify: `systems/platform/web/tests/unit/lightrag-citations.test.ts`

**Interfaces:**
- Consumes: existing `citationSchema`, `projectCitations`, and scrape revision fixture shape.
- Produces: failing expectations for `links` and `images` on web citations.

- [ ] **Step 1: Add a contract test for optional URL arrays**

Add a test case that parses an assistant citation containing `links: ["https://example.invalid/form.pdf"]` and `images: ["https://example.invalid/flow.png"]`, and rejects a non-HTTP URL.

- [ ] **Step 2: Add a projection test for a web citation**

Extend the citation database fixture with a serving `web` source, a promoted scrape revision containing page links and images, and assert the projected citation has:

```ts
{
  location: { type: "url", url: "https://example.invalid/policy" },
  links: ["https://example.invalid/form.pdf"],
  images: ["https://example.invalid/flow.png"],
}
```

- [ ] **Step 3: Run the focused tests and verify they fail**

Run:

```bash
cd systems/platform/web && npx vitest run tests/unit/gov-agent-contracts.test.ts tests/unit/lightrag-citations.test.ts
```

Expected: FAIL because the current citation schema rejects the new fields and `web` citations are projected as files.

### Task 2: Implement trusted page/document/image citation projection

**Files:**
- Modify: `systems/platform/web/lib/lightrag/citations.ts`
- Modify: `systems/platform/web/lib/gov-agent/contracts.ts`
- Modify: `systems/platform/web/lib/skill-creator/knowledge.ts`
- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts`
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/lib/gov-agent/attachments/runtime.ts` only if shared citation typing requires it

**Interfaces:**
- Consumes: `knowledge_sources.source_url`, `knowledge_source_revisions.id`, and `web_scrape_item_revisions.promoted_revision_id`, `links`, and `images`.
- Produces: `Citation { sourceId, title, location, links?, images? }` throughout retrieval, stream events, persistence, and response validation.

- [ ] **Step 1: Add bounded HTTP(S) URL helpers and citation fields**

Define one shared citation URL shape in the public contract with optional arrays capped at a small finite maximum. Reject non-HTTP(S) values at the schema boundary. Update the internal citation types used by the agent factory and turn runner to carry the same optional fields.

- [ ] **Step 2: Enrich projected web citations from the exact scrape revision**

After the existing mapping/scope checks, query `web_scrape_item_revisions` by the mapped Knowledge Space, source IDs, and promoted revision IDs. Build a lookup keyed by `knowledge_source_id:promoted_revision_id`, copy only validated unique URL strings, and project both `url` and `web` sources to `{ type: "url", url: source_url }`. If optional enrichment has no row, retain the page URL citation without related arrays.

- [ ] **Step 3: Sanitize optional URLs in creator knowledge output**

Apply the existing redaction policy to `links` and `images` before returning creator knowledge results, so new public fields cannot bypass the existing safe-output tests.

- [ ] **Step 4: Run the focused tests and verify they pass**

Run the Task 1 command. Expected: all focused citation and contract tests pass.

### Task 3: Render source links in the assistant message

**Files:**
- Modify: `systems/platform/web/components/gov-agent/message.tsx`
- Modify: `systems/platform/web/app/globals.css`
- Modify: `systems/platform/web/tests/gov-agent-ui.test.tsx`

**Interfaces:**
- Consumes: `ConversationView.messages[].citations` with page, `links`, and `images` URLs.
- Produces: accessible `Sumber`, `Dokumen/tautan terkait`, and `Gambar` anchor groups.

- [ ] **Step 1: Add a failing UI regression test**

Render the `Message` component through the existing Gov-Agent UI harness with a committed assistant citation and assert the page, document, and image URLs appear as anchors with `target="_blank"` and `rel="noreferrer"`.

- [ ] **Step 2: Implement the citation block**

Add a small citation section after the Markdown content. Render the title as the page link when `location.type=url`, render bounded related links and image links, and omit empty/non-HTTP values. Keep error messages unchanged.

- [ ] **Step 3: Add compact citation styles**

Add styles for the source label, citation rows, and link groups without changing existing message layout or Markdown styles.

- [ ] **Step 4: Run the UI regression test**

Run:

```bash
cd systems/platform/web && npx vitest run tests/gov-agent-ui.test.tsx
```

Expected: all UI tests pass, including the new citation anchor assertions.

### Task 4: Publish the PPID Knowledge sources and verify the live agent

**Files:**
- No source edits; authenticated management state changes through Playwright CLI.

**Interfaces:**
- Consumes: the ten existing PPID Knowledge sources in workspace `ppid`.
- Produces: published/serving source revisions and a browser-visible answer with page and image links.

- [ ] **Step 1: Publish each existing PPID source through the management UI**

Using the persistent `firecrawl-e2e` Playwright session, visit each source detail page and click `Publish` when the source is unpublished. Confirm the UI reports the source as `Published` and a serving revision exists.

- [ ] **Step 2: Verify the source metadata and scrape image URL**

Use the management UI and read-only SQL to verify the PPID source has `serving_state=serving`, an active revision, and the scraped image URL `https://ppid.bojonegorokab.go.id/images/Alur-Informasi-PPID-1536x1152.png`.

- [ ] **Step 3: Reproduce the exact question with Playwright CLI**

Open `http://localhost:3000`, send `jelaskan alur permohonan informasi`, wait for completion, inspect the NDJSON response and conversation endpoint, and assert at least one citation event plus page/image URLs.

- [ ] **Step 4: Assert the rendered anchors**

Use a Playwright snapshot/evaluation to assert the assistant message contains anchors for `https://ppid.bojonegorokab.go.id/permohonan` and `https://ppid.bojonegorokab.go.id/images/Alur-Informasi-PPID-1536x1152.png`, and check console errors are absent for the interaction.

### Task 5: Final verification and commit

**Files:**
- Modify only files proven necessary by the preceding tasks.

- [ ] **Step 1: Run the focused test suite**

Run the citation, Gov-Agent UI, and agent factory tests together and record the exit code and pass count.

- [ ] **Step 2: Run typecheck and lint**

Run the existing platform commands from `systems/platform/web/package.json`; confirm no type errors and no lint errors.

- [ ] **Step 3: Inspect the diff and repository status**

Run `git diff --check`, review the changed files, and confirm no credentials or internal URLs were added.

- [ ] **Step 4: Commit the implementation**

```bash
git add docs/superpowers/specs/2026-08-07-gov-agent-citation-links-design.md docs/superpowers/plans/2026-08-07-gov-agent-citation-links.md systems/platform/web/lib/lightrag/citations.ts systems/platform/web/lib/gov-agent/contracts.ts systems/platform/web/lib/skill-creator/knowledge.ts systems/platform/web/lib/gov-agent/agent-factory.ts systems/platform/web/lib/gov-agent/turn-runner.ts systems/platform/web/components/gov-agent/message.tsx systems/platform/web/app/globals.css systems/platform/web/tests/unit/gov-agent-contracts.test.ts systems/platform/web/tests/unit/lightrag-citations.test.ts systems/platform/web/tests/gov-agent-ui.test.tsx
git commit -m "fix: show verified knowledge citation links"
```

- [ ] **Step 5: Re-run the critical browser assertion after the commit**

Use the active dev server and Playwright CLI once more to verify the committed code still renders both the page and image links.
