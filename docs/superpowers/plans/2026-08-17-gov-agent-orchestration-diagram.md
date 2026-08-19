# Gov-Agent Orchestration Diagram Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the media used by Gambar 4 in `Proposal_GEMASTIK_XIX_Gov-Agent.docx` with a readable Indonesian PlantUML activity diagram presenting Gov-Agent as federated public-service intelligence infrastructure.

**Architecture:** Keep the DOCX package structure intact and replace only the image bytes referenced by the existing Gambar 4 relationship. Store the editable PlantUML source and its rendered PNG under `docs/diagrams/`; render through the public Kroki PlantUML endpoint, then validate the PNG and the final DOCX package.

**Tech Stack:** PlantUML, Kroki HTTP API, Bash/curl, PNG, OOXML ZIP package, LibreOffice, `file`, `unzip`.

## Global Constraints

- Diagram tidak menyebut nama instansi tertentu.
- Semua label diagram menggunakan bahasa Indonesia.
- Semua jalur—informasi, pelacakan status, dan pengajuan layanan—dikendalikan oleh Service Skill.
- Caption Gambar 4 dan posisi gambar dipertahankan.
- Hanya media target yang diganti; perubahan lokal lain pada workspace tetap tidak disentuh.
- Public Kroki is used for rendering; the `.puml` source is uploaded to `kroki.io`.

---

### Task 1: Create the PlantUML source

**Files:**
- Create: `docs/diagrams/gambar-4-orkestrasi-gov-agent.puml`

**Interfaces:**
- Produces: PlantUML source that renders as a top-to-bottom activity diagram with general Service Skill orchestration and no fixed service-category branches.

- [ ] **Step 1: Create the diagram directory and source file**

Use `apply_patch` to add an activity diagram with this exact semantic structure:

```plantuml
@startuml
skinparam defaultFontSize 14
skinparam ArrowColor #3B5B7A

start
:Warga menyampaikan kebutuhan\nmelalui Antarmuka Percakapan;
:Gov-Agent memahami maksud,\nkonteks, dan tujuan;
:Orkestrator memilih satu atau beberapa\nService Skill dari ekosistem terfederasi;
:Service Skill mengorkestrasi sumber pengetahuan,\ntool institusi, workflow, validasi, konfirmasi,\ndan operasi terotorisasi;

if (Dapat ditangani sesuai kebijakan?) then (ya)
  :Jalankan alur pelayanan publik\nsesuai konteks permintaan;
  :Kembalikan jawaban atau hasil\nkepada warga;
else (tidak)
  :Eskalasi kepada petugas atau\nlayanan pendamping;
endif

:Catat tindakan untuk audit\ndan umpan balik;
stop
@enduml
```

- [ ] **Step 2: Check source markers and required labels**

Run:

```bash
rg -n '^@startuml|^@enduml|Service Skill|Pelacakan status|Pengajuan layanan|Eskalasi kepada petugas' docs/diagrams/gambar-4-orkestrasi-gov-agent.puml
```

Expected: both PlantUML markers and the general Service Skill/orchestration concepts are present; no fixed service-category branch or institution name appears.

### Task 2: Render and visually validate the diagram

**Files:**
- Read: `docs/diagrams/gambar-4-orkestrasi-gov-agent.puml`
- Create: `docs/diagrams/gambar-4-orkestrasi-gov-agent.png`

**Interfaces:**
- Consumes: PlantUML source from Task 1.
- Produces: Valid PNG suitable for insertion into the existing figure slot.

- [ ] **Step 1: Render through Kroki and capture HTTP status**

Run:

```bash
http=$(curl -s -w "%{http_code}" -o docs/diagrams/gambar-4-orkestrasi-gov-agent.png \
  -X POST https://kroki.io/plantuml/png \
  -H "Content-Type: text/plain" \
  --data-binary @docs/diagrams/gambar-4-orkestrasi-gov-agent.puml)
echo "HTTP $http"
```

Expected: `HTTP 200`.

- [ ] **Step 2: Validate the output bytes**

Run:

```bash
test "$http" = 200
test -s docs/diagrams/gambar-4-orkestrasi-gov-agent.png
file docs/diagrams/gambar-4-orkestrasi-gov-agent.png
```

Expected: the file is non-empty and `file` reports `PNG image data`.

- [ ] **Step 3: Inspect readability**

Use the image viewer on the PNG and confirm: labels are not clipped, the three activity branches are distinct, arrows/decision nodes do not overlap, text contrasts with the background, and the activity diagram remains readable in the DOCX figure slot. If any check fails, make the smallest label/layout edit in the `.puml`, rerender, and repeat the HTTP/byte checks.

### Task 3: Replace the existing Gambar 4 media in the DOCX

**Files:**
- Modify: `Proposal_GEMASTIK_XIX_Gov-Agent.docx`
- Read: `word/document.xml` and `word/_rels/document.xml.rels` inside the DOCX package
- Read: `docs/diagrams/gambar-4-orkestrasi-gov-agent.png`

**Interfaces:**
- Consumes: Valid PNG from Task 2 and the existing DOCX package.
- Produces: DOCX with the existing image relationship for Gambar 4 pointing to the replacement PNG bytes, while preserving caption and all other package members.

- [ ] **Step 1: Identify the target relationship before editing**

Run:

```bash
repo_dir=$(pwd)
work_dir=$(mktemp -d /tmp/gov-agent-docx.XXXXXX)
unzip -q Proposal_GEMASTIK_XIX_Gov-Agent.docx -d "$work_dir"
rg -n -o '.{0,220}Gambar 4\\. Orkestrasi interaksi informasi.{0,220}' "$work_dir/word/document.xml"
rg -n 'image10|rId[0-9]+' "$work_dir/word/_rels/document.xml.rels" | head -40
```

Expected: Gambar 4 remains immediately after the target drawing, and the target drawing uses the existing `image10.png` relationship.

- [ ] **Step 2: Replace only the target media bytes**

Copy the valid PNG over the extracted `word/media/image10.png`, then repackage the extracted directory to a temporary DOCX. Do not regenerate `document.xml`, relationships, styles, or captions.

```bash
cp docs/diagrams/gambar-4-orkestrasi-gov-agent.png "$work_dir/word/media/image10.png"
(cd "$work_dir" && zip -q -r "$repo_dir/Proposal_GEMASTIK_XIX_Gov-Agent.docx.replaced" .)
mv Proposal_GEMASTIK_XIX_Gov-Agent.docx.replaced Proposal_GEMASTIK_XIX_Gov-Agent.docx
```

- [ ] **Step 3: Confirm target replacement and caption preservation**

Run:

```bash
unzip -p Proposal_GEMASTIK_XIX_Gov-Agent.docx word/document.xml | rg -o 'Gambar 4\. Orkestrasi interaksi informasi, pelacakan status, dan pengajuan layanan pada Gov-Agent\.'
unzip -p Proposal_GEMASTIK_XIX_Gov-Agent.docx word/media/image10.png > /tmp/gambar-4-final.png
cmp docs/diagrams/gambar-4-orkestrasi-gov-agent.png /tmp/gambar-4-final.png
```

Expected: caption appears exactly once and `cmp` succeeds.

### Task 4: Verify the final DOCX and artifacts

**Files:**
- Read: `Proposal_GEMASTIK_XIX_Gov-Agent.docx`
- Read: `docs/diagrams/gambar-4-orkestrasi-gov-agent.puml`
- Read: `docs/diagrams/gambar-4-orkestrasi-gov-agent.png`

- [ ] **Step 1: Validate ZIP integrity and inspect rendered document**

Run:

```bash
unzip -t Proposal_GEMASTIK_XIX_Gov-Agent.docx
rm -rf /tmp/gov-agent-docx-preview
mkdir -p /tmp/gov-agent-docx-preview
libreoffice --headless --convert-to pdf --outdir /tmp/gov-agent-docx-preview Proposal_GEMASTIK_XIX_Gov-Agent.docx
pdfinfo /tmp/gov-agent-docx-preview/Proposal_GEMASTIK_XIX_Gov-Agent.pdf | rg 'Pages|Page size'
```

Expected: ZIP test passes, LibreOffice converts without error, and the PDF has a non-zero page count.

- [ ] **Step 2: Confirm no unrelated tracked files were staged or overwritten**

Run:

```bash
git status --short
git diff --stat -- Proposal_GEMASTIK_XIX_Gov-Agent.docx docs/diagrams
```

Expected: only the requested DOCX and new diagram artifacts are attributable to this task; existing unrelated workspace changes remain untouched.

- [ ] **Step 3: Report the completed artifacts**

Report the absolute paths to the `.puml`, PNG, and modified DOCX, note the Kroki public rendering backend, and state that the source was uploaded to `kroki.io`.
