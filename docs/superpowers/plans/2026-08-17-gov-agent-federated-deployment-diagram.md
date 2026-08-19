# Gov-Agent Federated Deployment Diagram Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Gambar 3 in the proposal with a readable PlantUML deployment diagram that presents Gov-Agent as a scalable federation for generic institutions.

**Architecture:** The diagram will show a citizen browser in Access Layer, a central Gov-Agent Platform Layer containing deployable runtime nodes and platform data services, and repeated generic institution deployments (`Instansi A`, `Instansi B`, `Instansi ke-n`) connected through MCP Institution Adapters. The DOCX transformer will replace the target image, preserve its width while updating drawing height to the PNG aspect ratio, and update the exact Gambar 3 caption.

**Tech Stack:** PlantUML source, Kroki HTTP renderer, Python 3 with `lxml` and `zipfile` for OOXML package editing, pytest, LibreOffice PDF export, Poppler inspection tools.

## Global Constraints

- Do not name a specific institution in the diagram or caption.
- Keep Access Layer, Gov-Agent Platform Layer, and Institution Layer visible.
- Show scalability through generic `Instansi A`, `Instansi B`, and `Instansi ke-n` deployments.
- Keep institutional data, rules, decisions, and status inside each institution boundary.
- Replace only the media and caption associated with Gambar 3 in the DOCX.
- Render through public Kroki and report that the PlantUML source was uploaded.

---

### Task 1: Make DOCX caption replacement test-first

**Files:**
- Modify: `tests/test_replace_proposal_architecture_diagram.py`
- Modify: `scripts/replace_proposal_architecture_diagram.py`

- [ ] **Step 1: Extend the fixture test with the approved generic caption.**

Change the fixture's old caption to the current proposal caption and assert that after the script runs the paragraph text is exactly:

```text
Gambar 3. Deployment arsitektur tiga lapis Gov-Agent sebagai platform terfederasi untuk integrasi berbagai instansi Kabupaten Bojonegoro.
```

- [ ] **Step 2: Run the focused test and verify it fails for the missing caption update.**

Run:

```bash
pytest -q tests/test_replace_proposal_architecture_diagram.py
```

Expected: the existing media replacement and aspect-ratio assertions pass, while the new caption assertion fails because the script currently preserves the old caption.

- [ ] **Step 3: Implement exact caption replacement in the transformer.**

Add source and target caption constants, return the caption paragraph from `locate_target`, and replace only its text run while preserving paragraph properties and the first run's formatting. Continue to reject a missing or duplicate source caption.

- [ ] **Step 4: Run the focused test and verify it passes.**

Run:

```bash
pytest -q tests/test_replace_proposal_architecture_diagram.py
```

Expected: `1 passed`.

### Task 2: Author and render the generic deployment diagram

**Files:**
- Modify: `docs/diagrams/gambar-3-arsitektur-gov-agent.puml`
- Create or replace: `docs/diagrams/gambar-3-arsitektur-gov-agent.png`

- [ ] **Step 1: Replace the logical component syntax with deployment nodes.**

Use `node`, `artifact`, `database`, and `cloud`/`frame` only where useful. Include:

```text
Access Layer: Perangkat Warga + Web Browser
Platform Layer: Web/API Runtime, Agent Orchestrator, Local Inference Runtime,
Knowledge Services, Governance Services, MCP Federation Gateway
Institution Layer: Instansi A, Instansi B, Instansi ke-n
```

Connect browser-to-platform with HTTPS, platform-to-adapter with MCP/typed tools, and adapter-to-institution-system with secure internal API. Use an ellipsis node or label between generic institution nodes to make the scalable pattern explicit.

- [ ] **Step 2: Render through Kroki and validate bytes.**

Run:

```bash
http=$(curl -sS -w "%{http_code}" -o docs/diagrams/gambar-3-arsitektur-gov-agent.png \
  -X POST https://kroki.io/plantuml/png \
  -H "Content-Type: text/plain" \
  --data-binary @docs/diagrams/gambar-3-arsitektur-gov-agent.puml)
test "$http" = 200
file docs/diagrams/gambar-3-arsitektur-gov-agent.png
```

Expected: HTTP 200 and `PNG image data`.

- [ ] **Step 3: Inspect the PNG visually.**

Confirm that the three layers, generic institution repetition, protocol labels, and boundary ownership are legible without clipped text or overlapping nodes. If the graph is crowded, shorten labels or adjust direction before embedding it.

### Task 3: Update and verify the proposal DOCX

**Files:**
- Modify: `Proposal_GEMASTIK_XIX_Gov-Agent.docx`

- [ ] **Step 1: Replace the target media and caption.**

Run:

```bash
python3 scripts/replace_proposal_architecture_diagram.py \
  Proposal_GEMASTIK_XIX_Gov-Agent.docx \
  docs/diagrams/gambar-3-arsitektur-gov-agent.png
```

- [ ] **Step 2: Verify package structure and exact target content.**

Run `unzip -t` and a Python OOXML check that the generic caption occurs exactly once, its preceding paragraph embeds the new PNG, and `wp:extent` plus `a:xfrm/a:ext` preserve the PNG aspect ratio.

- [ ] **Step 3: Render the DOCX with LibreOffice and inspect the page.**

Convert to PDF in a temporary output directory, locate the page containing `Gambar 3. Deployment arsitektur tiga lapis Gov-Agent`, rasterize that page with `pdftoppm`, and visually verify that the figure sits directly above its caption and remains readable at A4 width.

- [ ] **Step 4: Run regression checks.**

Run:

```bash
pytest -q tests/test_replace_proposal_architecture_diagram.py
```

Expected: `1 passed` with no test failures.
