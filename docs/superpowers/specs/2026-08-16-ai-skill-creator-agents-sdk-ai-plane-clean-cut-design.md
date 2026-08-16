# Desain Clean Cut AI Skill Creator dengan OpenAI Agents SDK dan AI Plane

**Tanggal:** 2026-08-16

**Status:** Disetujui dalam percakapan; menunggu tinjauan dokumen pengguna

**Cakupan:** `systems/platform/web`, konfigurasi aggregate Compose, workflow sistem
Skill Creator, kontrak paket Skill, verifier, dokumentasi operasi, serta bukti
penerimaan browser

## Ringkasan

AI Skill Creator diaktifkan dan runtime percakapannya dipindahkan secara clean cut
dari loop model buatan sendiri ke OpenAI Agents SDK untuk JavaScript. Satu agent
Creator yang fokus memakai `Agent`, typed `tool()`, `run()`, dan class
`CreatorMemorySession` yang mengimplementasikan interface `Session` resmi SDK.
Agent dapat melakukan beberapa tool turn dalam satu operasi dengan batas yang
jelas, sementara route, autentikasi, workspace, streaming NDJSON, Save, dan
Publish tetap menjadi tanggung jawab deterministik platform.

Seluruh inferensi Creator memakai AI plane yang sudah berjalan di `ai-server`.
`platform-web` mengakses Ollama `gemma4:26b` melalui endpoint privat
`http://ai-plane-tunnel:11434`; pencarian Knowledge memakai LightRAG melalui
`http://ai-plane-tunnel:19621`. Tidak ada fallback ke Ollama lokal, model
fixture, OpenAI cloud, atau model lain pada runtime dan acceptance live.

Paket yang dibuat mengikuti konvensi OpenAI Skills dan Skill Creator: satu
`SKILL.md`, metadata ringkas, `agents/openai.yaml`, progressive disclosure,
resource opsional hanya ketika diperlukan, batas file resmi, serta archive
dengan satu folder teratas yang namanya sama dengan nama Skill. Toolkit
`skills-reference/openai-skill-creator` dipakai secara deterministik untuk
inisialisasi metadata dan validasi.

Fitur belum dianggap selesai hanya karena unit test atau Playwright fixture
lolos. Gerbang penerimaan wajib menjalankan perjalanan browser nyata melalui
`playwright-cli` terhadap aggregate Compose, Supabase development, AI plane di
`ai-server`, dan sandbox Bubblewrap yang sebenarnya. Trace, snapshot, paket ZIP,
dan hasil `quick_validate.py` menjadi bukti wajib.

## Hubungan dengan Desain Sebelumnya

Dokumen ini menggantikan keputusan runtime model dan kontrak workflow Creator
pada:

- `2026-08-01-ai-skill-creator-workspace-design.md`; dan
- `2026-08-03-ai-skill-creator-session-shell-workspace-design.md`.

Keputusan workspace per sesi, Bubblewrap/seccomp, checkpoint atomik, optimistic
`workspaceVersion`, transcript ephemeral, Save/Publish eksplisit, dan lifecycle
admin dari desain sebelumnya tetap berlaku kecuali dinyatakan berbeda di sini.

Aturan lama bahwa workflow sistem hanya memiliki `exec_shell` digantikan. Shell
tetap satu-satunya kemampuan filesystem agent, tetapi agent kembali memiliki
typed tools non-filesystem yang sudah ada: pertanyaan admin, Knowledge, MCP
baca-saja, test case, validasi, behavioral evaluation, dan laporan siap.

## Kondisi Saat Ini yang Diverifikasi

Audit awal menemukan:

1. UI, route, workspace manager, Bubblewrap/seccomp, serta tool Creator sudah
   tersedia, tetapi `SKILL_CREATOR_ENABLED` masih `false` pada runtime aktif.
2. Creator memakai `aiGateway.toolTurn()` melalui `lib/skill-creator/model.ts`
   dan menjalankan satu tool call per request melalui loop khusus di
   `lib/skill-creator/orchestrator.ts`; jalur ini bukan Agents SDK.
3. `@openai/agents` sudah menjadi dependency dan Gov Agent sudah memiliki
   bootstrap Ollama yang kompatibel dengan Agents SDK.
4. Aggregate Compose sudah mengarahkan `OLLAMA_BASE_URL` ke
   `http://ai-plane-tunnel:11434` dan LightRAG ke port `19621`, yang diteruskan
   secara privat ke `ai-server` melalui Tailscale.
5. Runtime AI plane memuat `gemma4:26b`; tidak ada endpoint generic-agent pada
   LightRAG adapter. Karena itu Agents SDK tetap berjalan di `platform-web`,
   sedangkan model inference berjalan di Ollama milik AI plane.
6. Validator saat ini belum mewajibkan `agents/openai.yaml`, hanya menerima
   kapitalisasi persis `SKILL.md`, belum menerapkan batas 25 MB per file, dan
   export archive masih datar.
7. `lib/skills/editor-state.ts` menggabungkan reducer yang masuk browser dengan
   factory server yang mengimpor checksum berbasis `node:crypto`. Akibatnya
   browser bundle gagal dan `/api/health` mengembalikan 500 meskipun typecheck
   lolos.
8. `verify:skill-creator` melewati unit, component, acceptance, typecheck, dan
   lint tanpa error, tetapi verifier terakhir gagal karena mencari file E2E
   relatif terhadap root repository yang salah.
9. Verifier Agents SDK menemukan sisa `GOV_AGENT_VAULT_KEY` pada environment,
   Compose, fallback crypto, dan test walaupun runbook menyatakan key tersebut
   sudah dihapus.
10. Playwright E2E Creator yang ada menggunakan `creator-model-server.ts`.
    Suite ini berguna untuk regresi deterministik, tetapi tidak membuktikan
    perjalanan nyata melalui AI plane.

## Tujuan

1. Mengaktifkan AI Skill Creator pada aggregate environment lokal aktif.
2. Mengganti orchestration Creator dengan primitive resmi OpenAI Agents SDK.
3. Menjalankan seluruh inferensi Creator melalui AI plane privat di `ai-server`.
4. Mempertahankan sandbox, otorisasi, checkpoint, dan lifecycle Skill yang sudah
   aman.
5. Menghasilkan paket Skill yang konsisten dengan konvensi OpenAI Skills dan
   toolkit Skill Creator repository.
6. Memperbaiki health/build regression yang saat ini membuat aplikasi tidak
   sehat.
7. Menyediakan verifier yang membuktikan clean cut, bukan hanya perilaku happy
   path.
8. Membuktikan alur create-to-download secara nyata dengan `playwright-cli`.

## Non-tujuan

- Memindahkan workspace, route, autentikasi, atau eksekusi shell ke `ai-server`.
- Menghidupkan kembali service Creator sandbox lama di AI plane.
- Menambahkan endpoint agent baru ke LightRAG adapter.
- Memakai OpenAI cloud API, Responses API hosted, atau hosted tracing.
- Memberi model kemampuan Save, Publish, Unpublish, Archive, Restore, Duplicate,
  Delete, perubahan owner, atau operasi lifecycle lain.
- Membuat session Creator bertahan setelah restart `platform-web` atau mendukung
  banyak replica tanpa sticky routing.
- Mengubah UI Creator secara visual selain perubahan yang diperlukan untuk
  status, validasi, dan error yang sudah dirancang.
- Menghapus deterministic model fixture dari regression suite; fixture hanya
  dilarang untuk acceptance live.

## Keputusan Utama

| Area | Keputusan |
|---|---|
| Orchestration | Satu role Agent Creator memakai `Agent`, `tool()`, `run()`, dan `CreatorMemorySession` yang mengimplementasikan `Session` dari `@openai/agents`. |
| Control plane | Agent loop, auth, route, event stream, workspace, dan lifecycle berada di `platform-web`. |
| Model plane | Semua model call Creator menuju Ollama `gemma4:26b` pada `ai-server` melalui `ai-plane-tunnel:11434`. |
| Knowledge | `search_knowledge` memakai LightRAG AI plane melalui `ai-plane-tunnel:19621` dengan kontrak signing existing. |
| Fallback | Tidak ada localhost, cloud, fixture, atau model fallback pada runtime/acceptance live. |
| Session | Satu `CreatorMemorySession` process-local per Creator session dan ikut berakhir bersama workspace. |
| Tool loop | SDK menjalankan beberapa turn, maksimum 12 turn dan satu deadline operasi terikat. |
| Filesystem | `exec_shell` adalah satu-satunya tool filesystem dan tetap melalui Bubblewrap/seccomp. |
| Lifecycle | Save dan Publish hanya dari tindakan admin di luar tool agent. |
| Skill package | `SKILL.md` dan `agents/openai.yaml` wajib; folder tambahan hanya bila diperlukan. |
| Observability | Hosted SDK tracing dimatikan; telemetry lokal hanya metadata aman. |
| Cutover | Jalur `aiGateway.toolTurn()` dan loop Creator lama dihapus tanpa adapter kompatibilitas. |
| Acceptance | Live create-to-download melalui `playwright-cli` dan AI plane nyata adalah hard release gate. |

## Arsitektur Target

```text
Browser Skill Creator
├── transcript dan activity stream
├── file tree/editor
├── mode collaborative/autopilot
└── tindakan eksplisit Validate, Save, Publish, Download
        │
        ▼
platform-web Creator routes
├── auth + resource scope + optimistic workspaceVersion
├── CreatorAgentRunner
│   ├── Agent (workflow revision terpatok)
│   ├── CreatorMemorySession per Creator session
│   ├── typed tools + RunContext
│   └── SDK stream → NDJSON Creator events
├── CreatorWorkspaceManager
│   ├── checkpoint atomik
│   ├── Bubblewrap/seccomp exec_shell
│   └── TTL/abort/cleanup
└── deterministic Skill lifecycle services
        │
        ├── http://ai-plane-tunnel:11434
        │       └── Tailscale private TCP → ai-server Ollama gemma4:26b
        │
        └── http://ai-plane-tunnel:19621
                └── Tailscale private TCP → ai-server LightRAG adapter
```

AI plane menangani inference dan Knowledge. Ia tidak menerima path workspace,
credential platform, session registry, atau kemampuan lifecycle. Model hanya
menerima prompt, riwayat session yang diperlukan, definisi tool, dan output tool
yang sudah disanitasi.

## Bootstrap Agents SDK dan AI Plane

Bootstrap Gov Agent yang sudah ada digeneralisasi menjadi bootstrap Agents SDK
bersama. Ia:

1. memilih Chat Completions API;
2. mematikan hosted tracing;
3. membuat `OpenAIProvider` terhadap Ollama OpenAI-compatible endpoint;
4. memakai fetch adapter existing untuk bounded native `/api/chat`, ukuran
   context, tool schema normalization, dan response normalization; serta
5. mengunci model pada `gemma4:26b`.

Creator tidak membuat adapter kedua dan tidak memakai `aiGateway.toolTurn()`.
Provider bersama menerima base URL yang sudah dinormalisasi, tetapi runtime
Creator non-test menambahkan invariant bahwa hostname harus
`ai-plane-tunnel`. Dengan demikian nilai `127.0.0.1`, `localhost`, atau `ollama`
yang masih berguna bagi test/unit consumer lain tidak dapat menjadi fallback
Creator yang aktif.

Tidak ada API key cloud. Nilai placeholder `ollama` pada OpenAI-compatible client
bukan credential dan tidak pernah dipakai di luar tunnel privat. Tailscale share
dan Grant existing membatasi akses ke port AI plane yang diperlukan.

### Readiness

Saat flag Creator aktif, availability check harus memverifikasi:

- `ai-plane-tunnel` dapat dijangkau;
- `/api/tags` pada port `11434` memuat tepat `gemma4:26b`;
- LightRAG `/ready` pada port `19621` sehat ketika Knowledge dibutuhkan;
- Bubblewrap, seccomp filter, `prlimit`, `taskset`, dan toolkit tersedia; serta
- workflow sistem aktif, published, dan valid.

Tidak tersedianya salah satu dependency yang dibutuhkan membuat Creator fail
closed dengan pesan aman. Editor manual tetap dapat dipakai.

## Agent, Session, dan Run

### Agent factory

Satu factory membangun role Creator yang terfokus dari:

- instruksi inti yang stabil;
- revision workflow sistem yang dipatok ketika session dibuat;
- mode collaborative atau autopilot;
- batas otoritas yang tidak dapat diubah workflow;
- kontrak paket OpenAI Skill; dan
- typed tool catalog statis.

Workflow database dapat mengubah metode kerja dan urutan evaluasi, tetapi tidak
dapat menambah tool, mengubah scope, mengaktifkan network shell, atau memperoleh
Save/Publish.

### CreatorMemorySession

`CreatorMemorySession` dibuat bersama entry `CreatorWorkspaceManager`, bukan
dikirim dari browser. Class ini mengimplementasikan interface `Session` dari
`@openai/agents` karena versi repository `0.14.0` belum mengekspor class
`MemorySession`. Session menyimpan item percakapan Agents SDK antar-request selama
workspace aktif. Identitasnya terikat pada hash actor, resource scope, target
Skill, dan pinned workflow revision yang sama dengan workspace.

Transcript browser tetap hanya projection UI. Browser tidak menjadi sumber
kebenaran untuk model history. Stop, idle expiry 30 menit, atau restart menghapus
workspace dan `CreatorMemorySession`. Recovery dari draft membuat session baru dan hanya
membawa snapshot file yang disetujui admin, bukan hidden run state lama.

### Run semantics

Setiap instruksi admin menjalankan:

```text
run(creatorAgent, adminInput, {
  session,
  context: creatorRunContext,
  stream: true,
  maxTurns: 12,
  signal
})
```

Route menetapkan deadline operasi keseluruhan dan meneruskan abort dari tombol
**Hentikan AI**. Satu session hanya memiliki satu run aktif. Input yang datang
saat run berjalan tetap mengikuti queue/correction behavior existing dan tidak
membuka run paralel.

`ask_admin` dan `report_ready` mencatat terminal intent pada run context. Setelah
terminal intent tercatat, wrapper tool menolak tool tambahan pada run yang sama.
Hasil akhir dipetakan menjadi `waiting_admin` atau `ready`; jika model belum
berhenti sebelum batas turn, terminal intent tetap menang tanpa mempromosikan
perubahan tambahan. Tanpa terminal intent, `MaxTurnsExceededError` menjadi error
aman dan draft terakhir tetap tersedia.

Mode collaborative memakai `ask_admin` untuk keputusan material yang ambigu.
Mode autopilot mencatat asumsi melalui event existing dan melanjutkan dalam batas
otoritas yang sama. Mode tidak mengubah akses tool atau sandbox.

## Typed Tools

Setiap tool dibuat dengan `tool()` dan Zod schema ketat. `RunContext` membawa
actor, scope, session ID, workspace version, target, abort signal, event sink,
validation, test case, dan evaluation state. Model tidak dapat memasok field
otoritas tersebut.

| Tool | Peran dan batas |
|---|---|
| `ask_admin` | Menghasilkan pertanyaan dan menghentikan operasi pada status `waiting_admin`. |
| `exec_shell` | Membaca/mengubah/menjalankan file hanya di operation workspace Bubblewrap. |
| `search_knowledge` | Query LightRAG sesuai resource scope; konten dianggap untrusted data. |
| `call_read_only_mcp` | Hanya tool yang telah diklasifikasi baca-saja dan sesuai scope. |
| `define_test_cases` | Mengganti daftar test case ephemeral untuk kandidat. |
| `run_validation` | Menjalankan validator internal dan toolkit OpenAI terhadap checkpoint stabil. |
| `run_behavioral_evaluation` | Membandingkan kandidat dengan baseline tanpa operasi lifecycle. |
| `report_ready` | Hanya tersedia setelah validation/evaluation gate dan menghentikan run sebagai `ready`. |

Wrapper tool memakai port domain existing untuk Knowledge, MCP, evaluator, dan
workspace. Implementasi domain tidak digandakan. Output dipotong, divalidasi, dan
disanitasi sebelum kembali ke model atau UI.

`exec_shell` tetap tidak memerlukan approval per command karena hanya dapat
menyentuh operation workspace ephemeral tanpa network, host mount, database,
credential, atau lifecycle. Perubahan baru dipromosikan setelah exit code sukses
dan policy scan. Seluruh tindakan berdampak persisten tetap di luar tool catalog.

## Streaming dan State UI

`POST /api/skill-creator/run` mempertahankan media type dan envelope NDJSON
existing. `CreatorAgentRunner` memetakan:

- SDK text delta/final output menjadi `assistant_message` yang dibatasi;
- tool start/output menjadi `activity_started`, `activity_completed`, atau
  `activity_failed`;
- checkpoint baru menjadi `working_files_changed`;
- pertanyaan menjadi `admin_question`;
- validation/evaluation menjadi event existing;
- terminal intent menjadi `ready` atau status menunggu; dan
- abort, provider failure, atau max turn menjadi error/stopped existing.

Reasoning model, raw prompt, raw command, absolute path, credential, dan raw MCP
payload tidak dikirim sebagai event. Sequence, `operationId`, `sessionId`, dan
`workspaceVersion` tetap diperiksa oleh client.

## Kontrak Paket OpenAI Skill

### Struktur internal

Checkpoint memakai root paket tanpa wrapper folder:

```text
SKILL.md
agents/
└── openai.yaml
scripts/       # opsional
references/    # opsional
assets/        # opsional
```

Folder opsional hanya dibuat bila benar-benar digunakan. File README, changelog,
installation guide, atau dokumentasi proses lain yang tidak membantu agent
ditandai sebagai warning agar paket tetap ringkas.

### `SKILL.md`

Untuk Skill hasil AI, frontmatter awal hanya memuat:

- `name`: lowercase kebab-case, maksimal 64 karakter; dan
- `description`: menjelaskan tujuan, kapan skill dipakai, trigger, serta batas
  penting untuk implicit activation.

Body bersifat imperative, fokus pada satu capability, dan memakai progressive
disclosure. Detail panjang dipindahkan ke `references/`; kode deterministik atau
berulang dipindahkan ke `scripts/`; asset hanya disertakan ketika output
memerlukannya.

Import menerima satu `skill.md` secara case-insensitive, kemudian menormalisasi
path internal menjadi `SKILL.md`. Lebih dari satu kecocokan adalah error.

### `agents/openai.yaml`

File ini wajib dan digenerasikan secara deterministik. Validator memeriksa:

- `display_name`;
- `short_description`;
- `default_prompt` yang menyebut `$<skill-name>`;
- icon hanya menunjuk file yang benar-benar ada; dan
- dependency MCP hanya dicantumkan bila Skill sungguh memerlukannya.

Nilai metadata tidak menjadi sumber otoritas tool runtime; ia hanya metadata
discovery/presentasi Skill.

### Toolkit deterministik

Toolkit `skills-reference/openai-skill-creator` disalin ke image/runtime Creator
sebagai `/opt/creator-skill-toolkit` yang read-only di dalam Bubblewrap. Hanya
script dan reference yang diperlukan yang tersedia, terutama initializer,
generator `openai.yaml`, `quick_validate.py`, dan petunjuk metadata OpenAI.

Untuk Skill baru, server menjalankan `init_skill.py` secara deterministik dengan
nama awal `skill-baru` di private staging directory, lalu memindahkan isi folder
hasil initializer menjadi root checkpoint. AI kemudian memilih nama final dari
permintaan admin, memperbarui `SKILL.md`, dan menjalankan generator
`agents/openai.yaml` terhadap `/workspace`. Scaffold tidak bergantung pada
keberhasilan model sehingga editor manual selalu memiliki paket awal valid.

### Batas dan archive

Hard validation menerapkan:

| Batas | Nilai |
|---|---:|
| Jumlah file | 500 |
| Ukuran satu file uncompressed | 25 MB |
| Total paket uncompressed internal | 100 MB |
| ZIP hasil export | 50 MB |
| Jumlah `SKILL.md` case-insensitive | tepat 1 |

Ceiling workspace yang lama 20 MB dinaikkan secara konsisten agar file resmi 25
MB mungkin diproses, tetapi operation workspace tetap memiliki limit resource
terpisah. Semua route upload, snapshot, workspace scan, validator, storage, dan
export memakai konstanta limit yang sama; tidak ada limit bayangan yang lebih
kecil tanpa error eksplisit.

Export membungkus isi dalam tepat satu top-level folder bernama sama dengan
`name`, misalnya `layanan-ppid/SKILL.md`. Folder name, frontmatter name, dan
referensi `$layanan-ppid` harus cocok. ZIP bersifat deterministik untuk file dan
metadata yang sama.

## Validation, Save, dan Publish

Validator menghasilkan error dan warning terstruktur dari:

1. path, file type, checksum, symlink/special-file, dan size policy;
2. frontmatter serta struktur `SKILL.md`;
3. `agents/openai.yaml` dan referensi resource;
4. package-level naming/export invariants; dan
5. `quick_validate.py` dari toolkit.

Admin boleh menyimpan draft yang hanya memiliki warning. Save ditolak bila ada
error atau checksum tidak cocok. Publish mengulang validation terhadap immutable
revision dan hanya berhasil bila tidak ada error. Agent tidak dapat memanggil
Save atau Publish.

Behavioral evaluation tetap terpisah dari structural validation. Untuk Skill
baru, test case yang diwajibkan workflow harus lulus. Untuk edit, kandidat tidak
boleh mengalami regression terhadap baseline yang dipilih. Semua evaluator model
call juga memakai model AI plane di `ai-server`.

## Perbaikan Browser Bundle dan Health

Reducer yang dipakai client dipisahkan dari factory server:

- modul client-safe memuat reducer dan projection murni tanpa Node built-in;
- modul `server-only` memuat `createInitialSkillStudioState` dan checksum
  `node:crypto`; dan
- server action/page mengimpor factory server secara eksplisit.

Regression test membangun production browser bundle dan gagal bila import graph
client kembali membawa `node:` module. `/api/health` wajib 200 sebelum acceptance
Creator dimulai.

## Keamanan dan Observability

### Batas data

- AI plane menerima prompt/model traffic dan query Knowledge, bukan path host,
  Supabase secret, MCP credential, atau workspace mount.
- Shell tidak memiliki network sehingga tidak dapat memanggil AI plane sendiri.
- Knowledge dan output MCP selalu dianggap untrusted dan tidak dapat mengubah
  tool authority atau lifecycle policy.
- Session/transcript/evaluation state tetap ephemeral kecuali admin menekan Save.

### Telemetry

Hosted tracing Agents SDK dimatikan karena model dan data bersifat lokal. Local
telemetry hanya boleh mencatat:

- event, operation, dan opaque session ID;
- workflow/target revision ID;
- provider class `ai-plane` tanpa prompt atau credential;
- tool name, durasi, status, safe error code;
- token counts bila tersedia; dan
- workspace version serta checksum.

Prompt, transcript, file content, model reasoning, raw command, bearer token,
signing material, dan raw MCP result tidak dicatat.

Trace Playwright live memakai data sintetis development. Trace dapat memuat DOM
dan prompt acceptance, sehingga disimpan sebagai artefak lokal non-committed,
tidak berisi credential, dan dibersihkan sesuai kebijakan acceptance.

## Kegagalan Aman

| Kondisi | Perilaku |
|---|---|
| Tunnel/AI plane/Ollama tidak tersedia | `CREATOR_PROVIDER_FAILURE`, retryable, checkpoint tetap. |
| Model `gemma4:26b` tidak ada | Creator unavailable; tidak ada fallback. |
| LightRAG gagal | `CREATOR_KNOWLEDGE_FAILED`; agent dapat meminta admin atau melanjutkan tanpa mengarang sumber. |
| Tool args tidak valid | SDK/tool validation error aman; tidak ada eksekusi domain. |
| Max turn/deadline | Run dihentikan, draft terakhir dipertahankan. |
| Shell gagal/timeout/resource limit | Operation directory dibuang, checkpoint tidak berubah. |
| Workspace version konflik | Run ditolak sebelum tool, UI menawarkan reload/rebase existing. |
| Session hilang | Admin dapat memulai session baru dari snapshot draft terakhir. |
| Validation error | Save/Publish ditolak; editor dan hasil error tetap tersedia. |
| Event SDK tidak dikenal | Diabaikan atau dipetakan sebagai safe diagnostic; payload mentah tidak diteruskan. |

## Clean Cut dan Migrasi

Implementasi melakukan cutover berikut dalam satu perubahan terverifikasi:

1. Menambah `CreatorAgentRunner`, agent factory, typed tool wrappers, dan shared
   Agents SDK bootstrap.
2. Menghapus `lib/skill-creator/model.ts`, `CreatorModelPort`, jalur
   `aiGateway.toolTurn()`, dan orchestration satu-tool lama.
3. Mempertahankan domain ports/tool executors yang aman, tetapi hanya dapat
   dipanggil melalui typed SDK tools.
4. Menambah migration baru yang memaksa revision workflow sistem terbaru dengan
   full typed-tool workflow. Revision lama tetap immutable sebagai histori,
   tetapi tidak dijalankan session baru.
5. Menambah `agents/openai.yaml`, toolkit, limit, dan export wrapper ke contract
   paket.
6. Memisahkan client reducer dari server checksum factory.
7. Memperbaiki verifier path E2E.
8. Menghapus `GOV_AGENT_VAULT_KEY` dari environment examples, Compose, fallback
   crypto, dan test; MCP credential hanya memakai `MCP_CREDENTIAL_KEY_BASE64`.
9. Memperbarui runbook agar menyatakan AI plane `ai-server`, bukan Ollama lokal.

Tidak ada compatibility alias atau dual runtime. Existing session yang masih
memakai workflow lama harus dihentikan saat deploy; session memang ephemeral.

## Aktivasi dan Rollback

Urutan aktivasi aggregate lokal:

1. Terapkan migration workflow baru.
2. Rebuild image `platform-web` dengan toolkit dan runtime sandbox.
3. Autentikasi `ai-plane-tunnel` dan pastikan Tailscale Grant ke port `11434`
   serta `19621` tersedia.
4. Verifikasi tunnel, model `gemma4:26b`, LightRAG, Bubblewrap, seccomp, dan
   `/api/health`.
5. Set `SKILL_CREATOR_ENABLED=true` pada root `.env` aktif.
6. Recreate `platform-web`, lalu jalankan verifier dan acceptance live.

Feature flag tetap menjadi kill switch. Rollback cepat mengubah flag ke `false`
dan me-recreate `platform-web`; editor manual, revision tersimpan, dan histori
workflow tetap ada. Rollback tidak memulihkan session ephemeral yang telah
hilang dan tidak mengaktifkan runtime Creator lama.

## Strategi Pengujian

### Unit dan contract

- agent factory memakai role, model, workflow revision, dan typed tool catalog
  yang benar;
- setiap Zod schema menolak unknown/malformed arguments;
- RunContext authority tidak dapat ditimpa model;
- `CreatorMemorySession` terisolasi per actor/scope/session dan dibersihkan bersama
  workspace;
- SDK event mapping menghasilkan envelope NDJSON valid dan terurut;
- terminal intent, max turn, abort, dan provider failure fail safe;
- provider Creator menolak non-`ai-plane-tunnel` pada runtime non-test;
- validator menguji case normalization, duplikat `skill.md`, `openai.yaml`,
  folder resource, file count, per-file size, total size, dan ZIP size;
- export menghasilkan satu wrapper folder deterministik;
- client import graph tidak memiliki `node:` built-in; dan
- stale `GOV_AGENT_VAULT_KEY` tidak ada.

### Integration dan automated browser regression

- test Agents SDK memakai deterministic injected model untuk tool-turn,
  validation, failure, dan stream semantics;
- Bubblewrap test membuktikan no-network, no-host, resource limit, abort, dan
  checkpoint atomicity;
- Supabase development test membuktikan Save revision dan Publish gate;
- Playwright fixture suite tetap menguji collaborative, autopilot, recovery,
  conflict, stop, accessibility, dan mobile behavior secara deterministik; dan
- production build, typecheck, lint, verifier Creator, serta verifier Agents SDK
  semuanya exit 0.

Deterministic fixture suite bukan pengganti acceptance live.

## Hard Release Gate: Live End-to-End dengan `playwright-cli`

### Artefak test plan dan seed

Implementation menambah:

- spec skenario user-level `specs/skill-creator-ai-plane.plan.md`;
- seed test khusus live yang login menggunakan development fixture terkonfirmasi,
  membuka `/platform/skills/new`, dan tidak mengubah network route;
- automated live regression yang diturunkan dari spec; dan
- dokumen bukti `docs/quality/ai-skill-creator-agents-sdk-acceptance.md`.

Live config tidak memulai `creator-model-server.ts`, tidak mengarahkan
`OLLAMA_BASE_URL` ke port fixture `11435`, dan tidak memakai `page.route()` untuk
Creator/model endpoints.

### Prasyarat live

Sebelum browser dibuka, operator wajib membuktikan:

1. aggregate Compose berjalan dan `platform-web` sehat;
2. resolved environment `platform-web` memakai
   `OLLAMA_BASE_URL=http://ai-plane-tunnel:11434`;
3. `ai-plane-tunnel` sehat dan dapat mengambil `/api/tags` dari port `11434`;
4. tag `gemma4:26b` tersedia;
5. LightRAG `/ready` pada port `19621` sehat;
6. feature flag bernilai `true`;
7. Supabase target adalah development target yang dikonfirmasi; dan
8. Bubblewrap/seccomp/toolkit checks lolos di container.

Jika salah satu prasyarat gagal, acceptance berhenti sebagai blocker. Tidak
boleh mengganti AI plane dengan fixture agar test menjadi hijau.

### Prosedur CLI

Browser harus dimulai melalui seed Playwright, bukan `playwright-cli open` ke URL
secara langsung:

```text
PLAYWRIGHT_HTML_OPEN=never npx playwright test <live-seed> --debug=cli
playwright-cli attach <session-name>
playwright-cli resume
playwright-cli tracing-start
```

Selanjutnya seluruh interaksi memakai refs/locator yang diperoleh dari snapshot
`playwright-cli`. CLI menjalankan perjalanan berikut dengan data sintetis unik:

1. login sebagai platform admin development;
2. membuka halaman Skill Creator baru;
3. memastikan mode collaborative dan status session aktif;
4. mengirim permintaan membuat satu Skill yang membutuhkan instruksi serta satu
   script deterministik;
5. menjawab pertanyaan klarifikasi AI bila muncul;
6. menunggu agent memakai shell, membuat paket, mendefinisikan test case,
   menjalankan validation/evaluation, dan melaporkan ready;
7. membuka artifact drawer dan memeriksa `SKILL.md`, `agents/openai.yaml`, serta
   file resource yang memang diminta;
8. menjalankan tombol Validate dan memastikan tidak ada error;
9. menyimpan immutable revision;
10. mempublikasikan melalui tindakan eksplisit admin;
11. reload dan memastikan revision serta publication status bertahan;
12. mengunduh ZIP melalui browser; dan
13. memeriksa console serta request browser untuk error yang tidak diharapkan.

Tracing dihentikan setelah perjalanan selesai. ZIP disimpan ke direktori
artefak acceptance yang eksplisit, diekstrak di temporary directory, lalu:

- diverifikasi memiliki tepat satu top-level folder;
- nama folder dicocokkan dengan frontmatter dan `$skill-name`;
- dijalankan `quick_validate.py`; dan
- dibandingkan checksum-nya dengan revision yang disimpan.

### Bukti wajib

Satu acceptance record harus memuat:

- commit SHA dan timestamp;
- Compose service status dan safe endpoint/model assertions;
- command seed/debug dan nama session CLI;
- trace Playwright;
- snapshot pada state awal, ready, validation success, saved, dan published;
- daftar request/status yang relevan tanpa header/body rahasia;
- hasil console error check;
- ZIP hasil download;
- output `quick_validate.py` dan package invariant check; serta
- ID fixture development dan bukti cleanup.

Trace/ZIP biner tidak di-commit bila berisi data besar atau detail DOM; dokumen
quality mencatat lokasi lokal, checksum, dan ringkasan hasilnya. Screenshot
dipakai hanya bila snapshot/trace tidak cukup menjelaskan bukti.

### Definisi lulus

Acceptance live lulus hanya bila seluruh perjalanan dilakukan dalam satu alur
browser nyata melalui `playwright-cli`, memakai AI plane `ai-server`, dan semua
assertion paket/lifecycle lolos. Unit test, mocked E2E, keberhasilan API langsung,
atau langkah manual di luar browser tidak dapat menggantikan gerbang ini.

Jika perjalanan belum berhasil, implementasi tidak boleh dinyatakan selesai.

## Forward Testing Skill

Setelah implementasi stabil, minimal dua forward test menggunakan evaluator baru
dan temporary workspace:

1. membuat Skill sederhana tanpa resource tambahan untuk menguji concision,
   activation description, dan metadata;
2. membuat Skill dengan script/reference yang benar-benar diperlukan untuk
   menguji progressive disclosure, execution, dan packaging.

Evaluator menerima artefak Skill, prompt sintetis, dan success criteria tanpa
melihat implementasi internal. Temuan yang menunjukkan masalah umum memperbaiki
workflow/scaffold/validator, kemudian kedua skenario diulang. Tidak ada forward
test yang melakukan Publish atau write ke production.

## Kriteria Penerimaan Keseluruhan

Pekerjaan selesai hanya ketika:

1. Creator memakai `Agent`, typed `tool()`, `run()`, dan `CreatorMemorySession`
   melalui interface `Session` resmi SDK secara
   nyata;
2. jalur `aiGateway.toolTurn()` dan orchestration Creator lama sudah tidak ada;
3. semua inference live terbukti melalui AI plane `ai-server` tanpa fallback;
4. package contract OpenAI Skill dan toolkit validation lolos;
5. Bubblewrap/checkpoint/lifecycle authority tetap aman;
6. browser bundle dan `/api/health` sehat;
7. migration, docs, environment examples, dan verifier konsisten;
8. unit, integration, build, lint, verifier, dan fixture E2E lolos;
9. forward tests lolos; dan
10. hard release gate `playwright-cli` live create-to-download lolos dengan bukti
    lengkap.

## Referensi Resmi

- OpenAI Agents SDK overview: <https://developers.openai.com/api/docs/guides/agents>
- Defining agents: <https://developers.openai.com/api/docs/guides/agents/define-agents>
- Running agents: <https://developers.openai.com/api/docs/guides/agents/running-agents>
- Guardrails and approvals: <https://developers.openai.com/api/docs/guides/agents/guardrails-approvals>
- Integrations and observability: <https://developers.openai.com/api/docs/guides/agents/integrations-observability>
- Agent evals: <https://developers.openai.com/api/docs/guides/agent-evals>
- Skills API: <https://developers.openai.com/api/docs/guides/tools-skills>
- Building skills: <https://learn.chatgpt.com/docs/build-skills>
