# Gov-Agent Citation Visibility Design

**Date:** 2026-08-09

**Status:** Approved by user for specification review

## Goal

Make each inline citation in a Gov-Agent answer traceable to a matching item in
the `Sumber` section, while showing only the sources actually cited in the
answer. A citation marker such as `[1]` must link to source 1; sources returned
by retrieval but not referenced in the answer must remain hidden.

## Current problem

The chat already receives structured citations and renders a source block, but
the current behavior has three gaps:

- citation projection can discard references through relevance/fallback
  selection, so a marker such as `[4]` may have no public citation object;
- the browser reducer stores only the citation title, source ID, and location,
  dropping related document and image URLs during streaming;
- the message renderer displays the whole citation array instead of filtering
  it against the `[n]` markers in the answer, so unused retrieval sources appear
  in `Sumber`.

## Design

### 1. Stable citation identity

The public citation contract gains an optional numeric `referenceId` matching
the LightRAG reference ID. It is optional for backwards compatibility with
persisted messages and attachment citations that predate the field. New
Knowledge citations always carry it. The UI falls back to the citation's
one-based array position for legacy records.

The server-side projection remains the trust boundary. It maps every valid
LightRAG reference, preserves its reference ID, and does not expose opaque
document keys. Existing HTTP(S) validation, deduplication, and bounds for page,
document, and image URLs remain in force.

### 2. Complete transport, selective display

All projected candidates are retained through the server result and stream so
the client can resolve any marker emitted by the answer. The browser reducer
stores the complete citation object, including `referenceId`, `links`, and
`images`.

The `Message` component extracts numeric markers from the rendered answer after
removing the model's duplicate `References` heading. It builds a lookup by
`referenceId` (or the legacy positional fallback) and renders only citations
whose IDs occur in the answer. The order in `Sumber` follows first appearance
in the citation array, while each item receives a stable `citation-{id}` anchor.

Valid markers become same-page links to their source item. An unmatched marker
is left as safe text and never receives an invented URL or title. If no valid
marker is present, the `Sumber` block is omitted even if retrieval metadata was
received.

### 3. Source presentation

Each displayed source contains its title. For URL-backed sources, the title
opens the verified page URL in a new tab with `rel="noreferrer"`. Related
document and image URLs are shown only under their cited source and use the
same HTTP(S)-validated external-link behavior. File and attachment citations
without a public URL remain visible as plain titles.

The inline marker link is internal and points to the source row, so users can
move from a claim to its provenance without opening a second page first.

### 4. Compatibility and safety

- Existing messages without `referenceId`, `links`, or `images` continue to
  validate and render.
- URLs continue to come only from trusted Knowledge metadata and are filtered
  at the server contract boundary and again defensively in the client.
- Opaque LightRAG document keys and internal storage paths remain private.
- The change does not ask the model to generate URLs or rewrite retrieved
  content.

## Data flow

```text
LightRAG references + answer tokens
        |
        v
server projection (all refs, stable referenceId, verified URLs)
        |
        v
stream/persistence contract
        |
        v
browser reducer (preserves complete citation objects)
        |
        v
Message: parse [n] -> filter cited sources -> render linked markers + Sumber
```

## Testing

- Contract tests accept `referenceId` and preserve backwards compatibility.
- Citation projection tests prove all references remain available and retain
  their reference IDs, including a reference beyond the previous three-item
  fallback.
- Reducer tests prove `links` and `images` survive a streamed citation event.
- UI tests prove a used marker links to its source, an unused citation is not
  rendered, and page/document/image anchors keep their safe target attributes.
- Existing citation, contract, and Gov-Agent component tests remain green.

## Scope boundaries

This change is limited to citation identity, transport preservation, and
selective source rendering. It does not change Knowledge retrieval ranking,
source publication, scraping, or the content of the answer itself.
