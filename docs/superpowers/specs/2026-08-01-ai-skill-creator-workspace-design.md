# Desain AI Skill Creator Workspace

**Tanggal:** 2026-08-01
**Status:** Disetujui untuk perencanaan
**Cakupan:** `systems/platform/web`, skema Supabase platform, AI gateway, dan evaluator sandbox

## Ringkasan

Skill Studio diubah dari editor dengan generator AI sekali jalan menjadi AI Skill
Creator berbasis percakapan. Admin dapat bekerja bolak-balik dengan AI atau memberi
AI kendali penuh sampai draft dan evaluasi selesai. AI tidak dapat menyimpan atau
mempublikasikan Skill; kedua aksi tetap dilakukan admin.

Workflow Creator bukan rangkaian tahap yang ditanam di kode. Workflow disimpan
sebagai satu Skill sistem platform bernama logis `skill-creator-workflow`, dengan
seluruh perilaku dikonfigurasi hanya melalui `SKILL.md`. Platform menyediakan
kemampuan tetap seperti manipulasi working files, Knowledge, MCP baca-saja,
validasi, evaluasi, dan pelaporan status. `SKILL.md` menentukan urutan, pertanyaan,
pengulangan, evaluasi, dan kondisi selesai.

Sesi Creator bersifat sementara dan terikat pada halaman. Tidak ada pekerjaan
background atau penyimpanan percakapan. AI dapat beriterasi tanpa batas jumlah
putaran sampai menyatakan selesai, membutuhkan jawaban admin, dihentikan admin,
atau mengalami kegagalan teknis.

## Masalah yang Diselesaikan

Implementasi saat ini memiliki beberapa hambatan produk:

- AI dipresentasikan sebagai panel tambahan dan proposal satu kali, bukan ruang
  kerja pembuatan Skill.
- Halaman Skill baru menyuplai server action AI tetapi komponen `SkillStudio`
  sengaja menyembunyikan `AiPanel` selama `skillId` masih kosong. Tes komponen
  mengunci perilaku tersebut.
- Tombol pembuatan draft memakai handler `interview`; intent `generate` tersedia
  pada domain generator tetapi tidak menjadi alur UI yang mandiri.
- Percakapan hanya berada dalam state lokal `AiPanel`, tidak menjadi timeline
  aktivitas yang dapat menampilkan riset, perubahan file, evaluasi, dan iterasi.
- Proposal selalu ditinjau sebagai dialog file terpisah sehingga alur AI terasa
  terputus setelah satu respons.
- Semua Skill platform published saat ini dimuat oleh runtime Gov-Agent. Workflow
  control-plane tidak dapat disimpan sebagai Skill platform biasa tanpa cara
  mengecualikannya dari runtime warga.

## Tujuan

1. Membuat AI tersedia sejak admin membuka halaman **Buat Skill**.
2. Menjadikan percakapan sebagai pusat authoring, bukan tombol generator.
3. Mendukung mode Kolaboratif dan Otopilot dalam workspace yang sama.
4. Membiarkan AI meriset, membuat paket, menyusun kasus uji, mengevaluasi, dan
   mengiterasi working draft.
5. Menjadikan workflow Creator sebuah Skill sistem yang dapat disesuaikan platform
   admin hanya dengan mengedit `SKILL.md`.
6. Menjaga AI dari kemampuan menyimpan atau mempublikasikan Skill.
7. Menjaga editor manual, impor, validasi, dan save tetap tersedia ketika AI gagal.
8. Mempertahankan lifecycle dan semantik runtime Skill yang ada.

## Non-tujuan

- Menjalankan pekerjaan Creator di background.
- Menyimpan atau memulihkan transcript Creator lintas reload.
- Menambahkan `workflow.yaml`, manifest tahapan, atau konfigurasi workflow
  terstruktur lain.
- Menetapkan batas maksimum iterasi, waktu, atau token pada workflow Creator.
- Memberi AI kemampuan save, publish, unpublish, archive, atau hard delete.
- Memberi AI akses ke MCP mutasi atau credential runtime.
- Mengembalikan evaluation workspace lama yang persisten beserta session table-nya.
- Mengubah semantik bahwa save pada Skill published langsung berlaku ke runtime.

## Keputusan Produk

| Area | Keputusan |
|---|---|
| Layout | Conversation-first, satu kolom, artefak dan evaluasi sebagai kartu inline. |
| Mode | Kolaboratif dan Otopilot dapat diganti dalam sesi yang sama. |
| Workflow | Satu Skill sistem platform; konfigurasi hanya melalui `SKILL.md`. |
| Sesi | Ephemeral di halaman; tidak disimpan dan tidak berjalan di background. |
| Riset | Knowledge dan MCP baca-saja diizinkan. |
| Evaluasi | AI membuat kasus uji dan kriteria, menjalankan kandidat dan baseline, lalu mengiterasi. |
| Iterasi | Tidak ada batas jumlah putaran, waktu, atau token yang ditambahkan oleh Creator. |
| Save | Hanya admin. Save pada Skill published langsung berlaku ke Gov-Agent. |
| Publish | Hanya admin. Diperlukan untuk Skill baru atau unpublished agar masuk runtime. |
| UI progress | Status generik dan actual activity events; tidak ada tahap atau pecahan progres tetap. |

## Workflow Perilaku

`SKILL.md` default mengikuti prinsip `$skill-creator` tanpa membuat urutan itu
menjadi state machine wajib. Workflow default mengarahkan AI untuk:

1. memahami intent melalui contoh konkret;
2. mengidentifikasi resource reusable seperti `scripts/`, `references/`, dan
   `assets/`;
3. membangun atau memperbarui working package;
4. memvalidasi struktur dan isi paket;
5. membuat kasus uji serta kriteria keberhasilan;
6. menjalankan kandidat dan baseline;
7. mengiterasi berdasarkan hasil;
8. melaporkan draft siap ditinjau.

Platform admin dapat mengubah, menghapus, menambah, atau mengurutkan ulang perilaku
tersebut melalui body `SKILL.md`. UI tidak mengasumsikan delapan langkah ini.

### Mode Kolaboratif

- AI mengikuti checkpoint dan pertanyaan yang ditentukan `SKILL.md`.
- AI dapat meminta konfirmasi sebelum berpindah dari pemahaman ke draft atau dari
  draft ke evaluasi bila workflow mengaturnya.
- Admin dapat menjawab, mengoreksi, meminta penjelasan, atau mengedit artefak
  secara manual.

### Mode Otopilot

- AI terus menjalankan workflow tanpa meminta approval rutin.
- AI bertanya hanya ketika menyimpulkan ada informasi yang benar-benar
  menghalangi pekerjaan.
- Asumsi yang dibuat AI ditampilkan sebagai activity event.
- AI terus mengevaluasi dan memperbaiki draft sampai workflow menyatakan selesai.

### Pergantian Mode dan Interupsi

- Mode dapat diganti kapan saja.
- Pergantian berlaku pada batas operasi berikutnya agar perubahan file tidak
  terpotong di tengah operasi.
- Composer tetap aktif ketika Otopilot berjalan.
- Instruksi baru admin masuk ke context pada batas operasi berikutnya.
- **Hentikan AI** membatalkan pekerjaan berikutnya dan mempertahankan working
  draft stabil terakhir di browser.

## Skill Workflow Sistem

Workflow disimpan menggunakan lifecycle dan revision package Skill yang sudah ada.
Paketnya hanya membutuhkan:

```text
skill-creator-workflow/
└── SKILL.md
```

Tidak ada file konfigurasi wajib lain. Resource tambahan masih boleh dibuat oleh
admin bila instruksi workflow memerlukannya, tetapi UI dan orchestrator hanya
memerlukan `SKILL.md`.

### Identitas Sistem

Tambahkan metadata internal nullable pada row `skills`:

```text
system_role = skill_creator_workflow
```

Metadata ini bukan bagian konfigurasi workflow dan tidak berasal dari frontmatter.
Tujuannya memberi identitas stabil meskipun admin mengubah `name` di `SKILL.md`.

Aturan:

- hanya satu Skill dengan `system_role = skill_creator_workflow`;
- Skill berada dalam owner scope platform;
- hanya platform admin yang dapat mengedit lifecycle-nya;
- query runtime Gov-Agent wajib mengecualikan semua Skill dengan `system_role`
  non-null;
- halaman Creator memuat row berdasarkan `system_role`, bukan nama;
- migration menanam workflow default yang valid dan published bila row belum
  tersedia.

### Revisi yang Dipatok

Halaman memuat ID revision aktif workflow saat sesi dimulai. Seluruh turn dalam
sesi memakai revision tersebut meskipun platform admin menyimpan perubahan workflow
di tab lain.

Karena semantik platform saat ini membuat save pada Skill published langsung
mengganti revision aktif, perubahan workflow yang disimpan berlaku bagi sesi baru.
Sesi yang sudah berjalan tetap menggunakan revision yang dipatok.

## Struktur UI

### Header

Header memuat:

- kembali ke koleksi Skill;
- judul `Skill Creator`;
- status publikasi target Skill;
- identitas revision workflow aktif;
- pilihan **Kolaboratif / Otopilot**;
- status sesi generik; dan
- tombol **Hentikan AI** saat request berjalan.

Status sesi yang diperbolehkan:

```text
idle | running | waiting_admin | ready | stopped | error
```

Tidak ada status domain seperti `interview`, `draft`, atau `evaluation`. Aktivitas
aktual menjelaskan apa yang sedang dilakukan.

### Activity Stream

Semua kejadian ditampilkan secara kronologis:

- pesan admin;
- respons atau pertanyaan AI;
- asumsi AI;
- pembacaan Knowledge;
- pemanggilan MCP baca-saja;
- perubahan file;
- hasil validasi;
- kasus uji;
- hasil kandidat dan baseline;
- keputusan iterasi; dan
- ringkasan siap ditinjau.

Event teknis menggunakan kartu ringkas yang dapat diperluas. Contoh:

```text
AI memperbarui paket Skill
3 file dibuat · 1 file diubah
[Lihat hasil]
```

**Lihat hasil** membuka drawer untuk file tree, editor, diff, kasus uji, atau
hasil evaluasi. Drawer tidak mengganti route dan dapat ditutup untuk kembali ke
posisi percakapan yang sama.

### Composer

Composer selalu tersedia dan mendukung:

- instruksi baru;
- koreksi;
- permintaan penjelasan;
- permintaan evaluasi ulang; dan
- lampiran context yang sudah didukung paket.

Composer memakai pola keyboard chat yang aksesibel: Enter mengirim, Shift+Enter
membuat baris baru, dan fokus kembali ke composer setelah respons atau error.

### Aksi Save dan Publish

AI tidak menerima tool save atau publish.

- Bila target belum tersimpan atau unpublished, admin menggunakan **Simpan**
  untuk membuat revision. Skill belum masuk runtime sebelum admin memilih
  **Publikasikan**.
- Bila target sudah published, admin menggunakan **Simpan** untuk membuat revision
  immutable baru. Sesuai semantik existing, revision itu langsung digunakan
  Gov-Agent pada turn berikutnya.
- Tidak ada dialog atau peringatan tambahan sebelum save published.
- Status published tetap ditampilkan sebagai informasi biasa.

## Arsitektur Runtime Creator

### Komponen

```text
SkillCreatorWorkspace (client)
├── Creator reducer: messages, events, files, mode, status
├── Activity stream
├── Composer
├── Artifact/evaluation drawer
└── Existing manual editor/import/save surfaces

POST /api/skill-creator/run (streaming route)
├── authenticate admin and resolve resource scope
├── load pinned workflow revision
├── validate request and working tree
├── run provider-neutral AI tool loop
├── execute authorized Creator tools
└── stream normalized events and final working snapshot
```

Gunakan route handler streaming, bukan Server Action satu respons, agar tool loop
dan aktivitas panjang dapat ditampilkan sambil berjalan. Browser memakai
`AbortController`; menutup halaman atau menekan Hentikan membatalkan request.

### State Sesi

Browser memegang:

- pinned workflow revision ID;
- mode;
- transcript;
- activity events;
- working files;
- validation result;
- evaluation results; dan
- status sesi.

State tidak ditulis ke database, local storage, atau session storage. Existing
temporary upload staging boleh dipakai untuk byte file besar, dengan cleanup yang
sudah tersedia, tetapi tidak boleh digunakan untuk memulihkan transcript.

### Tool Loop

AI menerima body `SKILL.md` workflow sebagai instruction context dan tool berikut:

- `ask_admin`;
- `read_working_files`;
- `apply_working_file_operations`;
- `search_knowledge`;
- `call_read_only_mcp`;
- `define_test_cases`;
- `run_validation`;
- `run_behavioral_evaluation`;
- `run_closed_sandbox_check`; dan
- `report_ready`.

Tool names bersifat kontrak internal. `SKILL.md` bebas menentukan kapan dan berapa
kali tool digunakan.

Loop tidak memiliki counter iterasi, deadline workflow, atau token budget buatan
Creator. Loop berhenti hanya pada:

- `ask_admin`;
- `report_ready`;
- abort dari admin/page;
- provider atau tool failure yang tidak dapat dilanjutkan.

Batas context, ukuran file, timeout jaringan bawaan provider, dan resource limit
infrastruktur tetap berlaku sebagai realitas operasional, tetapi tidak dipakai
sebagai kondisi selesai workflow.

## Capability dan Batas Keamanan

`SKILL.md` mengatur perilaku, bukan otorisasi. Server selalu menegakkan:

- AI tidak dapat save, publish, unpublish, archive, restore, atau delete;
- Knowledge hanya dapat dibaca sesuai scope admin;
- hanya MCP tool yang diklasifikasikan baca-saja yang dapat dipanggil;
- mutation, ambiguous mutation, atau tool tanpa klasifikasi aman ditolak;
- credential tidak pernah masuk ke model context atau event stream;
- path absolut, traversal, NUL, symlink, duplicate normalized path, dan binary
  editing ditolak;
- `SKILL.md` tidak dapat dihapus dari working package;
- uploaded content dan tool output diperlakukan sebagai data tidak terpercaya;
- script paket tidak dieksekusi pada web process;
- sandbox check berjalan tanpa credential, tanpa network, tanpa mount workspace
  host, dan tanpa MCP mutasi;
- save tetap melewati validator dan optimistic locking existing.

Instruksi workflow yang meminta capability terlarang menghasilkan event penolakan
yang dapat dilihat admin dan tidak memperluas izin AI.

## Knowledge dan MCP

Creator menggunakan resource dari scope halaman target:

- Creator platform memakai Knowledge dan MCP platform yang dapat diakses platform
  admin;
- Creator workspace memakai resource workspace yang dapat diakses admin workspace,
  ditambah resource platform yang memang tersedia pada scope tersebut;
- hanya source aktif/siap dan connection sehat yang ditawarkan;
- MCP reference metadata dapat dipakai AI untuk memilih tool;
- tool mutasi tidak pernah diteruskan ke tool loop.

Kegagalan satu source tidak otomatis menghentikan Creator. Error dikirim ke AI dan
activity stream; workflow menentukan apakah riset lain cukup atau harus meminta
admin.

## Evaluasi Ephemeral

Evaluasi Creator adalah tool dalam sesi, bukan pengembalian evaluation workspace
lama.

### Kasus Uji

AI dapat membuat prompt realistis dan kriteria keberhasilan. Admin dapat mengubah
atau menggantinya lewat percakapan atau drawer. Workflow menentukan jumlah,
variasi, dan metode penilaian.

### Baseline

- Untuk Skill baru, baseline adalah konfigurasi Agent tanpa kandidat Skill.
- Untuk Skill existing, baseline adalah revision yang tersimpan ketika sesi
  dimulai.
- Kandidat selalu menggunakan working files terbaru di sesi.

Kandidat dan baseline dijalankan terisolasi agar kandidat tidak mengubah hasil
baseline. Output, assertion result, dan perbandingan dikirim sebagai event.

### Iterasi

AI dapat mengubah file dan menjalankan ulang evaluasi sebanyak yang diperlukan.
Tidak ada batas putaran. Test failure adalah input workflow, bukan error teknis.

### Sandbox

Resource script hanya boleh diperiksa atau dijalankan melalui sandbox tertutup.
Sandbox tidak memperoleh credential, network, database, Storage, Knowledge, MCP,
atau filesystem host. Bila sandbox tidak tersedia, Creator melaporkan bahwa script
belum diuji dan workflow memutuskan langkah berikutnya.

## Event Stream

Route mengirim NDJSON atau SSE dengan envelope berversi. Minimal event:

```text
session_started
assistant_message
admin_question
assumption
activity_started
activity_completed
activity_failed
working_files_changed
validation_result
test_cases_defined
evaluation_result
ready
stopped
error
```

Event file berisi operasi terstruktur dan snapshot checksum, bukan reasoning model.
Model reasoning internal tidak disimpan atau ditampilkan.

Browser hanya menerapkan `working_files_changed` setelah satu operasi lengkap
berhasil. Event parsial tidak mengubah working tree.

## Error Handling dan Pemulihan

- Failure provider, Knowledge, MCP, evaluator, atau sandbox muncul sebagai
  activity card dengan **Coba lagi**, **Lanjutkan manual**, dan bila relevan
  **Mulai ulang dari draft tersimpan**.
- Retry memakai transcript dan working snapshot yang masih ada di browser.
- Hentikan mempertahankan snapshot stabil terakhir.
- Reload menghapus transcript, event, evaluasi, dan perubahan yang belum disimpan.
- Validation failure tidak menghapus draft dan menautkan issue ke file terkait.
- Evaluation failure dikembalikan ke AI untuk iterasi.
- Missing, unpublished, archived, atau invalid workflow menonaktifkan AI Creator;
  editor manual, impor, validasi, dan save tetap tersedia.
- Conflict save tetap memakai recovery existing: muat versi server atau terapkan
  ulang perubahan lokal.
- Upaya tool terlarang menghasilkan safe error tanpa menjalankan operasi.

## Responsiveness dan Accessibility

- Desktop dan mobile tetap memakai satu kolom utama.
- Drawer artefak menjadi full-screen sheet pada mobile.
- Activity cards memakai heading dan button semantik; kartu bukan satu-satunya
  target klik.
- Status berjalan diumumkan melalui `aria-live=polite`; error memakai alert.
- Stop, retry, mode, drawer, file selection, dan composer dapat dioperasikan penuh
  dengan keyboard.
- Fokus berpindah ke pertanyaan blocking, error summary, atau drawer heading saat
  elemen tersebut dibuka.
- Animasi status menghormati `prefers-reduced-motion`.

## Perubahan Data

Tambahkan column nullable pada `public.skills`:

```sql
system_role text null
```

Constraint dan index:

- nilai yang didukung pada fase ini hanya `skill_creator_workflow`;
- partial unique index memastikan satu row per `system_role`;
- `system_role is not null` hanya valid untuk `owner_scope = 'platform'` dan
  `institution_id is null`;
- runtime query menambahkan filter `system_role is null`;
- query koleksi platform tetap menampilkan workflow dengan badge **System
  workflow**.

Tidak ada tabel Creator session, transcript, iteration, atau evaluation baru.

## Kompatibilitas Lifecycle

Semantik Skill existing tetap dipertahankan:

- new Skill dimulai unpublished;
- save membuat immutable revision dan memperbarui `package_revision_id`;
- jika Skill published, save langsung mengubah revision yang dipakai runtime;
- publish/unpublish tetap visibility gate;
- archive, restore, duplicate, dan hard delete tetap memakai service existing;
- optimistic locking tetap diwajibkan.

AI tidak dapat memanggil lifecycle tersebut. Admin action existing tetap menjadi
batas perubahan database dan runtime.

## Strategi Implementasi

Implementasi dibagi dalam unit terisolasi:

1. data migration, workflow bootstrap, dan runtime exclusion;
2. workflow loader yang mematok revision;
3. typed event dan capability contracts;
4. streaming tool-loop orchestrator;
5. Knowledge/MCP read-only adapters;
6. ephemeral evaluator dan closed sandbox adapter;
7. Creator reducer dan conversation-first UI;
8. artifact/evaluation drawer;
9. integrasi create/edit platform dan workspace;
10. penghapusan entry point AI panel one-off setelah cutover;
11. runbook dan acceptance verification.

Existing editor, upload, proposal normalization, validator, revision service,
optimistic conflict recovery, dan lifecycle service digunakan kembali sejauh
kontraknya masih sesuai.

## Verifikasi

### Unit dan Contract

- workflow loader hanya menerima system role yang benar dan revision valid;
- request selalu memakai pinned revision;
- runtime resolver mengecualikan system Skill;
- tool registry tidak mengekspos lifecycle atau MCP mutasi;
- stream parser menolak event invalid dan tidak menerapkan partial file operation;
- reducer mendukung seluruh status generik;
- tool loop dapat melewati lebih dari tiga iterasi dan berhenti pada
  `report_ready`, `ask_admin`, abort, atau technical failure;
- candidate dan baseline dibangun dari snapshot berbeda;
- sandbox adapter tidak menerima credential/network configuration.

### Component

- Skill Creator tampil pada create route sebelum ada `skillId`;
- transcript, activity card, artifact card, dan evaluation card tampil berurutan;
- drawer dapat dibuka/ditutup tanpa kehilangan posisi percakapan;
- mode dapat diganti ketika idle maupun running;
- composer tetap aktif selama Otopilot;
- Stop mempertahankan working snapshot terakhir;
- AI failure tidak menonaktifkan manual editor atau save;
- published status tampil tanpa dialog/peringatan save tambahan;
- keyboard dan screen-reader announcements bekerja.

### Integration dan Security

- hanya platform admin dapat mengubah system workflow;
- institution admin dapat memakai workflow published tetapi tidak mengubahnya;
- system workflow tidak pernah muncul dalam live Gov-Agent snapshot;
- platform/workspace Knowledge mengikuti scope;
- MCP read-only berhasil dan MCP mutasi ditolak;
- save menggunakan optimistic locking dan immutable revisions;
- save published langsung terlihat pada turn Gov-Agent berikutnya;
- path traversal, binary edit, prompt injection file, credential leakage, dan
  unauthorized scope ditolak.

### End-to-End

- create Skill baru dalam mode Kolaboratif sampai save dan publish;
- create Skill baru dalam Otopilot sampai evaluasi siap;
- edit Skill published, save, lalu verifikasi perilaku live berubah;
- Otopilot menjalankan lebih dari tiga putaran evaluasi;
- admin menyela Otopilot dengan instruksi baru;
- admin menghentikan proses dan melanjutkan manual;
- provider, Knowledge, MCP, evaluator, dan sandbox failure dapat dipulihkan;
- workflow diedit ketika sesi lain berjalan: sesi lama tetap pinned, sesi baru
  memakai revision terbaru;
- reload membuang session state yang belum disimpan;
- desktop, mobile, axe, keyboard, dan reduced-motion checks lulus.

## Rollout

1. Tambahkan `system_role`, constraint, index, dan runtime exclusion.
2. Bootstrap `skill-creator-workflow` default sebagai platform Skill published.
3. Tambahkan workflow loader dan capability contracts tanpa mengubah UI.
4. Tambahkan streaming route dan evaluator sandbox di balik feature flag.
5. Bangun conversation-first workspace dan jalankan paralel dengan AI panel lama
   pada development.
6. Cut over create/edit routes ke workspace baru.
7. Hapus AI panel one-off dan tes yang mengunci AI tersembunyi pada create route.
8. Verifikasi platform dan workspace, lalu aktifkan feature flag.

Rollback UI mengembalikan route ke editor manual/AI panel lama. Migration
`system_role` aman dibiarkan karena nullable dan runtime exclusion tetap mencegah
workflow control-plane bocor ke Gov-Agent.

## Kriteria Penerimaan

Desain dianggap terimplementasi ketika:

1. admin dapat membuat Skill dari percakapan sejak route baru;
2. admin dapat memilih Kolaboratif atau Otopilot dan mengganti mode;
3. workflow Creator dapat diubah dengan mengedit satu `SKILL.md` system Skill;
4. Otopilot dapat beriterasi tanpa batas buatan Creator;
5. Knowledge dan MCP baca-saja bekerja, sedangkan mutasi ditolak;
6. AI dapat membuat serta menjalankan evaluasi kandidat/baseline;
7. seluruh aktivitas tampil dalam single-column stream dengan detail drawer;
8. Stop dan kegagalan mempertahankan working draft stabil terakhir;
9. AI tidak dapat save atau publish;
10. admin save pada Skill published langsung mengubah Gov-Agent;
11. system workflow tidak pernah tersedia bagi runtime warga; dan
12. editor manual tetap berfungsi tanpa AI.
