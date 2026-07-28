# Gov-Agent Figure 1 Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Figure 1 with a publication-ready monochrome architecture diagram and regenerate the manuscript's PNG and EPS from that source.

**Architecture:** Create one hand-positioned native draw.io XML diagram so its portrait composition, complete component inventory, and grayscale edge conventions remain editable. Render its PNG via draw.io; render SVG from the same source and convert that SVG to EPS.

**Tech Stack:** draw.io Desktop CLI, mxGraph XML, ImageMagick, Ghostscript, `xmllint`, `pdflatex`.

**Spec:** `docs/superpowers/specs/2026-07-30-gov-agent-figure-1-design.md`

## Global Constraints

- Use only black, white, and neutral grayscale; no color-dependent meaning.
- Preserve the three layers and every Method-section component named in the spec.
- Use concise English labels and never imply direct model-to-database access.
- Keep the editable source, PNG, and EPS visually identical.
- Do not alter the manuscript caption or Figure 2.

---

## File Structure

- Modify: `Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/figure 1.drawio` — editable, authoritative architecture source.
- Modify: `Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/gov_agent_architecture.png` — raster rendered by LaTeX.
- Modify: `Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/fig_1.eps` — EPS submission artifact generated from the same source.
- Verify: `Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/Gov-Agent_Methods_AIP_ICOMCOS.tex` — existing Figure 1 reference stays valid.

### Task 1: Build and structurally validate the monochrome draw.io source

**Files:**

- Modify: `Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/figure 1.drawio`
- Test: native XML structural checks against the same file

**Consumes:** approved design specification.

**Produces:** a well-formed portrait `mxfile` with valid root cells, all required nodes, and valid edges.

- [ ] **Step 1: Set the component and relationship inventory**

Include exactly once: `Access layer`, `Platform layer`, `Institution layer`, `Citizen`, `Web conversational interface`, `Agent orchestrator`, `Local inference engine`, `LightRAG engine`, `Official knowledge base`, `Scrape and ingestion`, `Service Skill registry`, `Audit log and conversation state`, `Validation and confirmation gate`, `MCP client and institution adapter`, and `Existing PPID system`.

Include these relationships:

```text
Citizen <-> Web conversational interface <-> Agent orchestrator
Agent orchestrator <-> Local inference engine
Agent orchestrator <-> LightRAG engine <-> Official knowledge base
Scrape and ingestion --> Official knowledge base
Agent orchestrator <-> Service Skill registry
Agent orchestrator --> Audit log and conversation state
Agent orchestrator --> Validation and confirmation gate
Validation and confirmation gate <-> MCP client and institution adapter <-> Existing PPID system
```

- [ ] **Step 2: Replace the incomplete XML with a hand-positioned source**

Use a portrait canvas near `900 × 1120` units. Add layer containers, then component cards, then connectors. Use white node fills (`#FFFFFF`), light-gray container fills (`#F2F2F2`), dark-gray outlines and text, solid primary-flow arrows, and dashed configuration/ingestion arrows. Do not use shadows, gradients, icons, or a non-grayscale color code. Each edge must include:

```xml
<mxGeometry relative="1" as="geometry" />
```

Write edges before vertices so connector lines appear behind component cards. Use explicit waypoints where a line would otherwise cross a card.

- [ ] **Step 3: Run the structural gate**

Run:

```bash
TARGET='Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/figure 1.drawio'
xmllint --noout "$TARGET"
awk 'match($0, /id="[^"]+"/) { id=substr($0, RSTART+4, RLENGTH-5); if (seen[id]++) { print "duplicate id: " id; exit 1 } }' "$TARGET"
rg -F 'id="0"' "$TARGET"
rg -F 'id="1" parent="0"' "$TARGET"
rg -F -e 'Access layer' -e 'Platform layer' -e 'Institution layer' -e 'Agent orchestrator' -e 'MCP client and institution adapter' "$TARGET"
```

Expected: every command exits zero. If `xmllint` is unavailable, use a draw.io PNG export as the parse gate.

- [ ] **Step 4: Commit the source**

```bash
git add -- 'Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/figure 1.drawio'
git commit -m 'figures: redraw Gov-Agent architecture source'
```

### Task 2: Render, synchronize, and inspect the PNG and EPS

**Files:**

- Modify: `Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/gov_agent_architecture.png`
- Modify: `Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/fig_1.eps`
- Verify: `Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/Gov-Agent_Methods_AIP_ICOMCOS.tex`

**Consumes:** validated final draw.io source.

**Produces:** current PNG/EPS output that matches the source and remains readable in the PDF.

- [ ] **Step 1: Export both visual derivations**

Run:

```bash
DIR='Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source'
drawio -x -f png -b 20 -s 2 -o "$DIR/gov_agent_architecture.png" "$DIR/figure 1.drawio"
drawio -x -f svg -b 20 -o /tmp/gov-agent-architecture.svg "$DIR/figure 1.drawio"
convert -density 300 /tmp/gov-agent-architecture.svg "$DIR/fig_1.eps"
gs -q -dNOPAUSE -dBATCH -sDEVICE=nullpage "$DIR/fig_1.eps"
```

Expected: all commands exit zero, PNG is at least 1500 pixels wide, and Ghostscript accepts the EPS.

- [ ] **Step 2: Inspect visual and grayscale properties**

Run:

```bash
DIR='Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source'
identify "$DIR/gov_agent_architecture.png" "$DIR/fig_1.eps"
convert "$DIR/gov_agent_architecture.png" -colorspace Gray -format '%k\n' info:
```

Open the PNG at full size and roughly one-paper-column width. Confirm legible labels, no connector-card overlap, distinct solid/dashed/bidirectional flows, and no hue.

- [ ] **Step 3: Build and inspect the manuscript**

Run:

```bash
cd Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source
pdflatex -interaction=nonstopmode -halt-on-error Gov-Agent_Methods_AIP_ICOMCOS.tex
pdflatex -interaction=nonstopmode -halt-on-error Gov-Agent_Methods_AIP_ICOMCOS.tex
```

Expected: both runs exit zero. Inspect the resulting PDF to confirm Figure 1 is readable, unclipped, and retains the existing caption.

- [ ] **Step 4: Commit synchronized exports**

```bash
git add -- \
  'Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/gov_agent_architecture.png' \
  'Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/fig_1.eps'
git commit -m 'figures: sync monochrome Gov-Agent exports'
```
