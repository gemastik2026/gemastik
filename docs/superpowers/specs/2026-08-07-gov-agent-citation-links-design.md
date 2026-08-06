# Gov-Agent Citation Links Design

**Date:** 2026-08-07

**Status:** Approved for implementation

## Goal

Ensure answers from Gov-Agent visibly cite the official Knowledge source and expose verified page, document, and image URLs from the scraped source. For the PPID `/permohonan` source, the answer must be able to link to both the page and `Alur-Informasi-PPID-1536x1152.png`.

## Current failure

The browser reproduction for `jelaskan alur permohonan informasi` returned only token and done stream events, and the persisted assistant message contained an empty citation list. The PPID sources were indexed in the management UI but remained unpublished (`serving_state=not_serving`), so the live agent had no serving Knowledge mapping. Independently, the citation projection treated `web` sources like files and the assistant message component ignored its `citations` prop.

## Design

### 1. Verified citation metadata

`projectCitations` remains the trust boundary for public citation metadata. It will:

- project both `url` and `web` sources to a canonical HTTP(S) page URL;
- look up the exact promoted `web_scrape_item_revisions` row for the serving source revision;
- copy only validated, deduplicated HTTP(S) values from its `links` and `images` arrays into optional citation fields;
- keep the page citation available if optional scrape metadata is absent.

Opaque LightRAG document keys remain private and are never sent to the browser.

### 2. Public contract

The citation contract gains optional `links` and `images` arrays. They are bounded, strict HTTP(S) URLs. `links` is presented as related documents/links; `images` is presented as image links. Existing file and attachment citations remain valid and simply have no link fields.

### 3. Chat rendering

The assistant message renders a compact `Sumber` block after the Markdown answer when citations exist:

- the source title links to the canonical page URL;
- related `links` are shown under `Dokumen/tautan terkait`;
- `images` are shown under `Gambar`;
- invalid or absent URLs are omitted, without exposing internal identifiers.

The block uses normal anchors with a new tab and `rel="noreferrer"`; it does not ask the model to author URLs and therefore cannot hallucinate a source link.

### 4. Knowledge publication

The already-scraped PPID sources will be published through the authenticated management UI. This activates the serving revisions and mappings used by the agent; it is an operational prerequisite, not a replacement for the code fix.

## Testing and verification

- Unit test citation projection for `web` page URLs plus document/image URLs and exact revision matching.
- Unit test the public contract for optional URL arrays.
- UI regression test that renders a citation block with page, document, and image anchors.
- Run targeted Vitest tests and the platform typecheck/lint checks.
- Use Playwright CLI to publish the PPID sources, ask the exact user question, inspect the NDJSON stream and conversation API for citation metadata, and assert the rendered anchors point to the official page and image URL.

## Scope boundaries

This change exposes URLs as links; it does not inline remote images into chat, rewrite scraped content, or make the model generate citation Markdown. Existing source publication and Firecrawl scraping workflows remain the source of truth for metadata.
