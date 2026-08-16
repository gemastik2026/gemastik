# Gov-Agent Proposal Current Screenshots and Usage Documentation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace deprecated proposal screenshots with live current-system captures and document five realistic Gov-Agent usage flows, including PPID submission/approval, MCP onboarding, Web Scraping, AI Skill Creator, and Skill Editor Manual.

**Architecture:** Capture the five flows in isolated Playwright browser sessions against the running platform and PPID services, using one synthetic-but-realistic citizen record and one real PPID ticket. Store captures in a temporary evidence directory with a deterministic manifest. A new OOXML transformer will replace only the document body range from sections V through VI, add/reuse screenshot media and relationships, and preserve all other document content and package entries. Verification will assert live-flow evidence, semantic text, ZIP integrity, media references, and LibreOffice PDF rendering.

**Tech Stack:** Playwright CLI/Chromium, running Docker Compose services, Next.js platform UI, PPID Vite UI, Python 3.13, `zipfile`, `lxml`, Office Open XML, Pandoc, LibreOffice, Poppler (`pdfinfo`, `pdftotext`, `pdftoppm`), and `unittest`.

## Global Constraints

- Use the current live system and normal UI actions; do not use fixtures, mocks, stubbed responses, direct database state injection, or deprecated screenshots.
- Use data fiktif-realistik only: Nabila Rahmawati, synthetic contact/identity values, and one real ticket carried across citizen, PPID, and status screenshots.
- Never expose a password, bearer token, cookie, secret, real NIK, or real citizen data in a screenshot or proposal caption.
- Keep the Knowledge scraping flow and the new Skill flow independent; the Skill must not claim to be generated from the scraped regulation.
- Scrape the official PDF reached from the blue **Download PDF** button on the supplied PPID regulation page; do not manually upload the PDF.
- The new platform institution is `PPID Pelaksana Dinas Perpustakaan dan Kearsipan Kabupaten Bojonegoro` and uses the live PPID MCP endpoint, never a reference adapter or fabricated endpoint.
- Preserve all proposal content outside sections V and VI, including evidence images, diagrams, tables, citations, footer, styles, numbering, and metadata.
- Do not stage or overwrite unrelated working-tree changes.

---

### Task 1: Preflight the live services and prepare the evidence inventory

**Files:**

- Generate (untracked): `/tmp/gov-agent-proposal-live/`
- Read: `compose.yml`, `compose.dev.yml`, `.env`, `systems/platform/.env`, `systems/ppid/.env`
- Read: `systems/platform/web/playwright.live.config.ts`

**Interfaces:**

- Consumes: running platform (`http://127.0.0.1:3000`), PPID (`http://127.0.0.1:5173`), and institution services.
- Produces: a clean evidence directory, a screenshot name map, and confirmed URLs/credentials loaded from existing environment files without printing secrets.

- [ ] **Step 1: Confirm the working tree and running stack without touching user changes**

Run:

```bash
git status --short
docker compose -f compose.yml -f compose.dev.yml --env-file .env ps
curl --max-time 10 -fsS http://127.0.0.1:3000/ >/dev/null
curl --max-time 10 -fsS http://127.0.0.1:5173/ >/dev/null
curl --max-time 10 -fsS http://127.0.0.1:5175/ >/dev/null
curl --max-time 10 -fsS http://127.0.0.1:5176/ >/dev/null
```

Expected: platform, PPID, Dukcapil, and DPMPTSP endpoints respond; existing
modified files remain untouched.

- [ ] **Step 2: Create an explicit temporary evidence directory**

Run:

```bash
proposal_evidence_dir=$(mktemp -d /tmp/gov-agent-proposal-live.XXXXXX)
mkdir -p "$proposal_evidence_dir/citizen" "$proposal_evidence_dir/ppid" \
  "$proposal_evidence_dir/platform" "$proposal_evidence_dir/institution" \
  "$proposal_evidence_dir/source"
printf '%s\n' "$proposal_evidence_dir" > /tmp/gov-agent-proposal-live.path
```

The path file is a local handoff artifact only and must not enter Git. Use the
same directory for every capture in this run.

- [ ] **Step 3: Define the deterministic 19-capture inventory**

Use these exact PNG names so the DOCX transformer can map screenshots without
guessing:

```text
01-portal-entry.png
02-gov-agent-empty.png
03-knowledge-answer.png
04-request-guidance-offer.png
05-request-guided-fields.png
06-request-summary-confirmation.png
07-ticket-and-status.png
08-ppid-login.png
09-ppid-request-detail.png
10-ppid-approval-dialog.png
11-ppid-approved-result.png
12-platform-login.png
13-platform-institution-create.png
14-platform-mcp-health-discovery.png
15-official-regulation-source.png
16-web-scrape-and-knowledge.png
17-ai-skill-creator.png
18-manual-skill-editor.png
19-final-citizen-status.png
```

Create a small JSON manifest in the temporary directory with the file names,
caption titles, actor, source URL, and flow number. The manifest must include
the real ticket number, institution slug, knowledge source URL, and Skill name
after the relevant flows complete; do not record secrets.

- [ ] **Step 4: Close any stale browser sessions and open named sessions**

Run:

```bash
playwright-cli close-all || true
playwright-cli -s=proposal-citizen open http://127.0.0.1:3000/
playwright-cli -s=proposal-ppid open http://127.0.0.1:5173/admin/login
playwright-cli -s=proposal-platform open http://127.0.0.1:3000/login
playwright-cli -s=proposal-institution open http://127.0.0.1:3000/login
```

Resize every session to `1440 1000` and use Chromium's default device scale so
the captures render consistently on A4.

---

### Task 2: Capture the citizen and PPID end-to-end journey

**Files:**

- Generate: `/tmp/gov-agent-proposal-live.*/citizen/*.png`
- Generate: `/tmp/gov-agent-proposal-live.*/ppid/*.png`
- Read: `systems/platform/web/tests/e2e/gov-agent.spec.ts`
- Read: `systems/ppid/web/src/pages/admin/AdminApplicationDetailPage.tsx`

**Interfaces:**

- Consumes: the live platform/PPID sessions and synthetic identity values.
- Produces: captures 01–11 and 19, one real PPID ticket, and a manifest record linking the ticket to every relevant screenshot.

- [ ] **Step 1: Capture the portal entry and empty Gov-Agent state**

Use the citizen session to navigate to the live portal, wait for the hero and
Gov-Agent entry point, and save `01-portal-entry.png`. Open the dialog, wait for
the initial greeting/quick topics, and save `02-gov-agent-empty.png`.

Verify the page contains no admin navigation and the screenshot has no account
identifier.

- [ ] **Step 2: Run a real Knowledge-backed information question**

Ask a procedural PPID question in Bahasa Indonesia, for example:

```text
Apa syarat dan langkah mengajukan permohonan informasi publik di Kabupaten Bojonegoro?
```

Wait until the live response includes the official-source/citation UI used by
the current Gov-Agent. Save `03-knowledge-answer.png`; reject the capture if
the response is a generic error or has no source evidence.

- [ ] **Step 3: Start the same conversation's information-request flow**

Ask:

```text
Bagaimana cara meminta rekapitulasi layanan informasi publik semester pertama 2026?
```

Capture the procedure explanation and the offer to create a request as
`04-request-guidance-offer.png`. Select the citizen's affirmative response and
continue only through visible agent guidance.

- [ ] **Step 4: Complete the guided fields with synthetic realistic data**

Use Nabila Rahmawati, a synthetic address/contact, the research-purpose text,
the requested information above, and the allowed delivery method. Fill any
required document through the normal attachment UI only when the application
requires it; use a generated synthetic document with no real identity. Save a
state showing field guidance/validation as `05-request-guided-fields.png`.

- [ ] **Step 5: Review and explicitly confirm the submission**

Wait for the complete summary, verify that data masking/confirmation copy is
visible, and save `06-request-summary-confirmation.png`. Click the live
confirmation control exactly once and wait for the PPID MCP result.

- [ ] **Step 6: Record the real ticket and pending status**

Save the returned ticket number and status text in the manifest. Capture the
successful ticket/receipt and the first status view as `07-ticket-and-status.png`.
Do not edit the ticket or timestamp directly in the database.

- [ ] **Step 7: Login to PPID and locate the same ticket**

Use the administrator credentials already present in the PPID environment (read
them without printing them). Submit the login form, capture `08-ppid-login.png`
before submitting or immediately after the login page has loaded, then open the
pending queue and the ticket recorded in Step 6. Save the detail page as
`09-ppid-request-detail.png` and verify the synthetic applicant data is the same.

- [ ] **Step 8: Approve the request in the real PPID UI**

Open **Setujui**, enter a concise administrative response, and save the dialog
as `10-ppid-approval-dialog.png` before confirming. Submit **Konfirmasi
persetujuan**, wait for the updated response, and save `11-ppid-approved-result.png`.

- [ ] **Step 9: Capture the final citizen status after approval**

Return to the citizen session, start a fresh status query with the same ticket,
and save the updated approved status as `19-final-citizen-status.png`. The
manifest must link it to the ticket and mark it as the closing state.

---

### Task 3: Capture platform onboarding, Web Scraping, and independent Skill flows

**Files:**

- Generate: `/tmp/gov-agent-proposal-live.*/platform/*.png`
- Generate: `/tmp/gov-agent-proposal-live.*/institution/*.png`
- Generate: `/tmp/gov-agent-proposal-live.*/source/*.png`
- Read: `systems/platform/web/app/(management)/platform/institutions/page.tsx`
- Read: `systems/platform/web/app/(management)/platform/mcp/page.tsx`
- Read: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/page.tsx`
- Read: `systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/creator/new/page.tsx`
- Read: `systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/new/page.tsx`

**Interfaces:**

- Consumes: the live platform admin/institution sessions, the institution created in this task, the supplied official source URL, and the PPID MCP endpoint.
- Produces: captures 12–18, a saved institution/MCP connection, a published scraped Knowledge Item, and an independent published Skill editable in Skill Studio.

- [ ] **Step 1: Login as platform admin and create the new PPID Pelaksana institution**

Use the platform admin session to submit the real login form and save
`12-platform-login.png` after the dashboard is visible. Open **Instansi → Buat
instansi**, enter:

```text
Nama: PPID Pelaksana Dinas Perpustakaan dan Kearsipan Kabupaten Bojonegoro
Slug: ppid-pelaksana-dinas-perpustakaan
```

Submit through the UI, open the resulting institution detail, and save
`13-platform-institution-create.png`. Reuse the existing record if this exact
slug was already created during a prior interrupted run; do not create a random
test-named duplicate.

- [ ] **Step 2: Register and verify the institution's live MCP connection**

Open **Integrasi MCP → Tambah koneksi**, select the new institution as owner,
enter the live PPID MCP endpoint from the current Compose environment, choose
the configured bearer authentication, and enter the token without logging or
capturing it. Save, open the connection detail, run **Periksa kesehatan**, then
**Jalankan discovery**. Save the healthy/discovered state as
`14-platform-mcp-health-discovery.png`; if health or discovery fails, stop and
repair the live connection before capturing.

- [ ] **Step 3: Capture the official regulation source and resolve its PDF link**

In a source session, open:

```text
https://ppid.bojonegorokab.go.id/regulasi/peraturan-komisi-informasi-no1-tahun-2013-2013-prosedur-penyelesaian-sengketa-informasi-publik
```

Wait for the regulation detail and blue **Download PDF** button. Save the page
as `15-official-regulation-source.png` and record the resolved PDF URL in the
manifest; do not put the PDF URL or any personal data in a secret field.

- [ ] **Step 4: Run Web Scraping against the official PDF and publish Knowledge**

Login as an institution admin in the PPID workspace, open
`Knowledge → Web Scraping`, and configure a Scrape job using the resolved PDF
URL. Start the job, wait for the live worker to finish, review the extracted
document, select **Keep**, and open the resulting Knowledge Item. Save a
composite or sequential capture showing the scrape job and published/serving
Knowledge state as `16-web-scrape-and-knowledge.png`.

The item title must identify the regulation, its source URL must be the official
PDF, and the final Knowledge state must be visible. Do not upload the PDF using
the manual source dialog.

- [ ] **Step 5: Create an independent Skill with AI Skill Creator**

From the same institution workspace, open **Skills → AI Skill Creator** and use
this brief without mentioning the new regulation Knowledge:

```text
Buat Skill bernama Pelacakan Riwayat Permohonan PPID. Skill membantu admin
menjawab pertanyaan status dan riwayat permohonan berdasarkan nomor tiket atau
NIK, hanya memakai tool MCP baca-saja yang tersedia. Jelaskan input wajib,
validasi, privasi, sumber hasil, dan kondisi eskalasi ke petugas.
```

Let the live Creator run its normal activity/evaluation loop. Save the prompt,
activity, and valid draft/published result as `17-ai-skill-creator.png`.

- [ ] **Step 6: Open the same Skill in the Manual Skill Editor**

Open the Skill's **Manual/Editor** route, show `SKILL.md`, the file tree, MCP
references, and validation controls. Make one meaningful wording improvement
that preserves the read-only behavior, run validation, save, and publish. Save
the final editor state as `18-manual-skill-editor.png`. Confirm the Skill body
contains no reference to the scraped regulation title or URL.

---

### Task 4: Build a safe DOCX transformer for sections V and VI

**Files:**

- Create: `scripts/update_gov_agent_proposal_screenshots.py`
- Create: `tests/test_update_gov_agent_proposal_screenshots.py`
- Read: `Proposal_GEMASTIK_XIX_Gov-Agent.docx`
- Read: `docs/superpowers/specs/2026-08-17-gov-agent-proposal-current-screenshots-usage-design.md`

**Interfaces:**

- Consumes: `source.docx`, `screenshots-dir`, and `manifest.json`.
- Produces: `output.docx`, or exit code 0 for `--verify-only` when all semantic/package checks pass.

Required CLI:

```text
python3 scripts/update_gov_agent_proposal_screenshots.py SOURCE [OUTPUT] \
  --screenshots-dir DIR --manifest FILE
python3 scripts/update_gov_agent_proposal_screenshots.py SOURCE --verify-only \
  [--screenshots-dir DIR] [--manifest FILE]
```

Required Python interfaces:

```python
def transform_document(source: Path, output: Path, screenshots_dir: Path, manifest: Path) -> None: ...
def verify_document(path: Path, screenshots_dir: Path | None = None) -> None: ...
```

- [ ] **Step 1: Write failing tests for section-range replacement and media safety**

Add tests that copy the current working DOCX to a temporary path and assert:

```python
assert count_heading(body, "V. Screenshot Prototipe Aplikasi") == 1
assert count_heading(body, "VI. Dokumentasi Penggunaan") == 1
assert count_heading(body, "VII. Target Pengguna") == 1
assert "Alur 1" not in body
```

Add package assertions that all pre-existing ZIP entries remain byte-identical
except the intentionally changed `word/document.xml`,
`word/_rels/document.xml.rels`, `[Content_Types].xml`, and replaced/added
proposal screenshot media entries. Assert that the candidate contains a valid
relationship for every 19 screenshot files.
Run:

```bash
python3 -m unittest tests/test_update_gov_agent_proposal_screenshots.py -v
```

Expected: FAIL because the new transformer and required flow text do not exist.

- [ ] **Step 2: Implement OOXML helpers and anchor preflight**

Use `lxml.etree` with the WordprocessingML, relationships, DrawingML, and
Picture namespaces. Implement helpers with these exact responsibilities:

```python
def normalized_text(node: etree._Element) -> str: ...
def locate_unique_heading(body: etree._Element, text: str) -> etree._Element: ...
def make_text_paragraph(text: str, style: str | None = None) -> etree._Element: ...
def make_caption(text: str) -> etree._Element: ...
def make_image_paragraph(rel_id: str, width_inches: float = 6.15) -> etree._Element: ...
def add_image_relationship(rels_root: etree._Element, target: str) -> str: ...
```

`locate_unique_heading` must fail on zero or multiple matches. The transformer
must locate the body children between the unique V and VII headings, remove only
that interval, and leave the VII heading itself as the first untouched node
after the replacement.

- [ ] **Step 3: Implement screenshot media insertion and relationship reuse**

Read the 19 PNGs in the exact inventory order. For each image, append a new
`word/media/proposal-XX-<slug>.png` entry to the candidate ZIP and add one
`Relationship` in `word/_rels/document.xml.rels`. Reuse the same relationship ID
when a gallery image appears again in the documentation. Keep the existing
`[Content_Types].xml` PNG default; assert it is present before writing.

The inline drawing must preserve the image aspect ratio, use a maximum width of
6.15 inches, and carry an `a:blip` pointing to the relationship ID.

- [ ] **Step 4: Generate the current gallery and five documented flows**

Insert the gallery headings/captions from the design spec, followed by the
19 images and concise captions. Then insert `VI. Dokumentasi Penggunaan` with:

- an explicit note that data is fiktif-realistik on the live prototype;
- Alur 1 information retrieval;
- Alur 2 guided submission and later status check;
- Alur 3 PPID login and approval;
- Alur 4 platform institution/MCP onboarding;
- Alur 5A official PDF Web Scraping; and
- Alur 5B independent AI Skill Creator plus Manual Editor.

Every flow paragraph must state the actor, action, result, and the screenshot
caption it explains. The Skill text must explicitly say it is independent from
the scraped regulation.

- [ ] **Step 5: Implement semantic/package verification and make the new tests pass**

`verify_document` must assert the following markers:

```text
fiktif-realistik
Download PDF
Knowledge → Web Scraping
Pelacakan Riwayat Permohonan PPID
AI Skill Creator
Skill Editor Manual
PPID Pelaksana Dinas Perpustakaan dan Kearsipan Kabupaten Bojonegoro
```

It must reject old empty Section V/VI output, reject `reference adapter`, reject
mock/fixture wording in the proposal body, and assert that `VII. Target Pengguna`
and `DAFTAR PUSTAKA` still occur after the new documentation. Run the unit test
again; expected result is PASS.

---

### Task 5: Produce the final DOCX and verify the rendered proposal

**Files:**

- Modify: `Proposal_GEMASTIK_XIX_Gov-Agent.docx`
- Read: `/tmp/gov-agent-proposal-live.*/manifest.json`
- Read: `scripts/update_gov_agent_proposal_screenshots.py`
- Test: `tests/test_update_gov_agent_proposal_screenshots.py`

**Interfaces:**

- Consumes: verified live evidence and transformer from Task 4.
- Produces: final proposal DOCX, a rendered PDF for inspection, and repeatable verification output.

- [ ] **Step 1: Generate a candidate without overwriting the working document**

Run:

```bash
proposal_evidence_dir=$(cat /tmp/gov-agent-proposal-live.path)
python3 scripts/update_gov_agent_proposal_screenshots.py \
  Proposal_GEMASTIK_XIX_Gov-Agent.docx \
  /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.current-screenshots.docx \
  --screenshots-dir "$proposal_evidence_dir" \
  --manifest "$proposal_evidence_dir/manifest.json"
```

Expected: exit 0 and a candidate separate from the user document.

- [ ] **Step 2: Verify the candidate package and semantic markers**

Run:

```bash
unzip -t /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.current-screenshots.docx
python3 scripts/update_gov_agent_proposal_screenshots.py \
  /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.current-screenshots.docx --verify-only
pandoc /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.current-screenshots.docx \
  -t gfm --wrap=none -o /tmp/gov-agent-proposal-current.md
rg -n "Alur 1|Alur 2|Alur 3|Alur 4|Alur 5A|Alur 5B|Web Scraping|AI Skill Creator|Skill Editor Manual" \
  /tmp/gov-agent-proposal-current.md
```

Expected: ZIP and verifier pass; all flow markers are present; no empty screenshot
or documentation section remains.

- [ ] **Step 3: Render to PDF and inspect every changed page**

Run:

```bash
proposal_render_dir=$(mktemp -d /tmp/gov-agent-proposal-render.XXXXXX)
libreoffice --headless --convert-to pdf --outdir "$proposal_render_dir" \
  /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.current-screenshots.docx
pdfinfo "$proposal_render_dir/Proposal_GEMASTIK_XIX_Gov-Agent.current-screenshots.pdf"
pdftotext -layout \
  "$proposal_render_dir/Proposal_GEMASTIK_XIX_Gov-Agent.current-screenshots.pdf" \
  "$proposal_render_dir/proposal.txt"
```

Use `pdftoppm` to render pages containing the gallery, each documented flow,
Target Pengguna, and Daftar Pustaka. Inspect that screenshots are sharp enough,
captions remain with images, no page is blank, tables are not clipped, and no
secret or real personal data is visible.

- [ ] **Step 4: Replace the proposal atomically after inspection**

Use a Python `os.replace` call only after Steps 1–3 pass:

```bash
python3 -c "import os; os.replace('/tmp/Proposal_GEMASTIK_XIX_Gov-Agent.current-screenshots.docx', 'Proposal_GEMASTIK_XIX_Gov-Agent.docx')"
```

This changes only the proposal target; it does not reset or clean any other
working-tree file.

- [ ] **Step 5: Run final verification and inspect Git scope**

Run:

```bash
unzip -t Proposal_GEMASTIK_XIX_Gov-Agent.docx
python3 scripts/update_gov_agent_proposal_screenshots.py \
  Proposal_GEMASTIK_XIX_Gov-Agent.docx --verify-only
python3 -m unittest tests/test_update_gov_agent_proposal_screenshots.py -v
git diff --check
git status --short
```

Expected: final DOCX is valid and semantically complete, tests pass, and Git
shows only the intended proposal/script/test/plan files alongside pre-existing
unrelated user changes. Report any live records created for the demonstration
so they can be archived later if the user requests cleanup.
