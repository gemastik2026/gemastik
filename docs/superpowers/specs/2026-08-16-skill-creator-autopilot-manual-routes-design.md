# Desain Skill Creator Otopilot dan Editor Manual Terpisah

**Tanggal:** 2026-08-16

**Status:** Diterapkan; verifikasi unit/component selesai dan verifikasi browser CLI dibatasi oleh autentikasi fixture

**Cakupan:** `systems/platform/web` untuk route Skills platform dan institusi,
workspace Skill Creator, koleksi Skill, kontrak sesi Creator, prompt agent,
pengujian unit/component, dan penerimaan browser dengan `playwright-cli`

## Ringkasan

Editor manual kembali menjadi halaman utama untuk membuat dan membuka Skill.
Skill Creator dipindahkan ke route khusus dan hanya memiliki satu cara kerja:
otopilot. Pilihan Kolaboratif/Otopilot, editor manual dalam drawer Creator, dan
sinkronisasi patch manual dari Creator dihapus.

Halaman koleksi membedakan dua tindakan tanpa memperkenalkan nama fitur kedua:
**Tambah Skill** membuka editor manual, sedangkan **Skill Creator** membuka
pembuatan dengan AI. Skill existing tetap dibuka secara manual melalui **Buka**
dan dapat diedit dengan AI melalui **Buka di Skill Creator**.

Setiap sesi Creator memiliki intent lifecycle yang diturunkan server. Sesi
`create` hanya dapat menghasilkan satu Skill baru. Sesi `edit` hanya dapat
menghasilkan revision untuk Skill existing yang sudah dipatok dan tidak dapat
membuat row Skill baru. Batas ini diberlakukan oleh session target, prompt, dan
save service, bukan hanya oleh label UI.

## Hubungan dengan Desain Sebelumnya

Dokumen ini menggantikan keputusan berikut pada
`2026-08-01-ai-skill-creator-workspace-design.md` dan desain turunannya:

- Creator tidak lagi menyediakan mode Kolaboratif;
- route create/edit utama tidak lagi berubah menjadi Creator ketika feature flag
  aktif;
- Creator tidak lagi menjadi tempat edit file manual; dan
- fallback Creator yang gagal tidak merender editor manual pada route yang sama.

Keputusan yang tetap berlaku meliputi workspace per sesi, transcript ephemeral,
checkpoint atomik, sandbox shell, Knowledge dan MCP baca-saja, validasi,
evaluasi, serta Save/Publish yang hanya dapat dilakukan admin.

## Tujuan

1. Menjadikan Skill Creator selalu otopilot tanpa pilihan mode kolaboratif.
2. Mengembalikan editor manual sebagai halaman penuh dan route utama seperti
   sebelum integrasi conversation-first Creator.
3. Menyediakan route Creator yang eksplisit untuk Skill baru dan existing.
4. Memastikan Creator memahami serta mematuhi perbedaan lifecycle create dan
   edit.
5. Mencegah sesi edit membuat Skill baru atau berpindah ke identitas Skill lain.
6. Mencegah sesi create membuat lebih dari satu package atau Skill.
7. Mempertahankan otorisasi platform/institusi dan lifecycle revision existing.
8. Membuktikan perilaku pengguna melalui browser nyata dengan
   `$playwright-cli`.

## Non-tujuan

- Mengubah model, provider, AI plane, sandbox, atau tool catalog Creator.
- Memberi AI kemampuan Save, Publish, Archive, Duplicate, atau Delete.
- Menyimpan transcript atau sesi Creator lintas reload/restart.
- Membuat mode UI baru bernama "Buat dengan AI"; itu adalah Skill Creator yang
  sama.
- Mempertahankan compatibility query parameter untuk memilih manual/Creator.
- Membawa draft Creator yang belum disimpan ke editor manual melalui browser
  state.
- Mengizinkan manual file editing tersembunyi di dalam drawer Creator.

## Keputusan Produk

| Area | Keputusan |
|---|---|
| Editor default | Route `/skills/new` dan `/skills/[skillId]` selalu merender editor manual. |
| Route Creator | Creator berada di `/skills/creator/new` dan `/skills/creator/[skillId]`. |
| Mode Creator | Hanya `autopilot`; mode `collaborative` tidak diterima kontrak. |
| Terminologi | Nama fitur selalu **Skill Creator**, bukan fitur terpisah bernama **Buat dengan AI**. |
| Koleksi | **Tambah Skill** untuk manual; **Skill Creator** untuk create dengan AI. |
| Skill existing | **Buka** untuk manual; **Buka di Skill Creator** untuk edit dengan AI. |
| File Creator | Artefak dapat ditinjau read-only; perubahan manual hanya di `SkillStudio`. |
| Lifecycle | Intent create/edit diturunkan dari target sesi oleh server dan immutable. |
| Save create | Membuat tepat satu Skill baru dari package root sesi. |
| Save edit | Membuat revision baru pada `skillId` yang dipatok, tidak pernah row baru. |
| Feature flag | Mengendalikan route/tombol Creator saja; editor manual selalu tersedia. |

## Struktur Route

Struktur berikut diterapkan untuk scope platform:

```text
/platform/skills
├── /new                         editor manual Skill baru
├── /[skillId]                   editor manual Skill existing
└── /creator
    ├── /new                     Skill Creator create, autopilot
    └── /[skillId]               Skill Creator edit, autopilot
```

Struktur yang sama diterapkan untuk scope institusi:

```text
/workspace/[institutionSlug]/skills
├── /new                         editor manual Skill baru
├── /[skillId]                   editor manual Skill existing
└── /creator
    ├── /new                     Skill Creator create, autopilot
    └── /[skillId]               Skill Creator edit, autopilot
```

Route statis `creator` harus tetap tidak tertangkap sebagai dynamic `skillId`.
Route Creator existing mengulang pemeriksaan resource scope yang sama dengan
editor manual existing dan mengembalikan 404 untuk ID asing atau tidak valid.

## Navigasi Koleksi

Header tindakan koleksi menyediakan:

- **Tambah Skill** sebagai tindakan utama menuju `${skillsBasePath}/new`; dan
- **Skill Creator** sebagai tindakan terpisah menuju
  `${skillsBasePath}/creator/new` ketika feature tersedia.

Menu setiap row menyediakan:

- **Buka** menuju `${skillsBasePath}/${skillId}`; dan
- **Buka di Skill Creator** menuju
  `${skillsBasePath}/creator/${skillId}` ketika feature tersedia.

`SkillCollection` menerima availability Creator sebagai data dari server.
Komponen tidak membaca environment variable sendiri. Ketika feature flag mati,
semua link Creator disembunyikan sementara link manual tidak berubah.

## Batas Komponen

### Halaman manual

Empat route manual merender `SkillStudio` secara langsung tanpa conditional
Creator. Semua kemampuan manual existing tetap berada di sini:

- file tree dan editor;
- upload/import package;
- validasi manual;
- referensi MCP;
- owner selection yang relevan;
- Save dan Publish; serta
- preview khusus yang sudah didukung Skill existing.

Loader dan server action existing dapat dipakai ulang. Refactor helper hanya
dilakukan bila mengurangi duplikasi route Creator baru tanpa mengaburkan batas
otorisasi.

### Halaman Skill Creator

Empat route Creator merender `SkillCreatorWorkspace`. Workspace tetap memiliki:

- transcript dan activity stream;
- composer untuk tujuan, koreksi, dan jawaban blocker;
- status proses serta **Hentikan AI**;
- tinjauan artefak, diff, validasi, test case, dan evaluasi secara read-only;
- owner selection untuk create platform bila dibutuhkan; dan
- Save/Publish eksplisit milik admin.

Workspace tidak lagi memiliki:

- selector **Kolaboratif/Otopilot**;
- tombol yang membuka editor manual dalam drawer;
- `SkillEditorSurface` yang dapat mengubah file;
- upload/import manual;
- pending manual patch atau debounce sinkronisasi file; dan
- aksi **Lanjutkan manual** yang memodifikasi checkpoint sesi.

Activity yang sebelumnya menawarkan **Lanjutkan manual** diubah menjadi tindakan
read-only seperti **Lihat artefak** atau **Lihat hasil**. Endpoint PATCH file sesi
yang hanya melayani editor manual Creator dihapus bersama client dan test-nya
bila tidak memiliki consumer lain.

## Mode Otopilot

Kontrak mode tetap memiliki field eksplisit untuk protocol clarity, tetapi
schema hanya menerima literal `autopilot`. Nilai `collaborative` ditolak pada
boundary HTTP. State, reducer action, radio group, dan callback pergantian mode
dihapus dari browser.

Agent boleh memakai `ask_admin` hanya ketika informasi yang benar-benar
memblokir pekerjaan tidak dapat disimpulkan dengan aman. Pertanyaan blocker
tidak mengubah sesi menjadi mode kolaboratif. Setelah admin menjawab, agent
melanjutkan workflow otopilot.

## Intent Create dan Edit

Server menurunkan intent dari target yang sudah diotorisasi:

```text
target.skillId === null      => intent = create
target.skillId !== null      => intent = edit
```

Intent disimpan bersama metadata session dan tidak dapat diubah oleh request run
berikutnya. Browser tidak mengirim flag bebas yang dapat menukar create/edit.

### Sesi create

- Target memiliki `skillId`, `packageId`, dan `baselineRevisionId` bernilai
  `null`.
- Initial snapshot adalah starter package untuk satu Skill baru.
- Prompt menyatakan bahwa operation workspace adalah root satu package baru.
- Agent harus mengganti starter files pada root dan dilarang membuat nested
  Skill directory, package duplikat, atau Skill kedua.
- Save mengambil target immutable session dan memanggil commit dengan
  `skillId: null` tepat satu kali.
- Setelah save sukses, sesi dihentikan/ditutup dan browser menuju editor manual
  `/skills/[newSkillId]`.

### Sesi edit

- Target memiliki `skillId`, `packageId`, dan `baselineRevisionId` existing.
- Snapshot berasal dari revision target yang dipatok.
- Prompt menyatakan bahwa workspace adalah package Skill existing yang sama dan
  hanya boleh direvisi.
- Nama, deskripsi, instruksi, script, reference, asset, dan metadata dapat
  diperbarui, tetapi perubahan tersebut tetap milik row Skill yang sama.
- Save tidak menerima replacement `skillId` dari browser dan selalu memanggil
  commit dengan `skillId` serta `packageId` dari target session.
- Konflik lock/version gagal sebagai conflict dan tidak pernah fallback ke
  create.

## Prompt dan Agent Factory

Instruksi agent saat ini memakai kalimat create seperti "For this new package"
untuk semua target. Factory diubah agar menerima intent server-derived dan
menyusun blok lifecycle terpisah:

- blok create menegaskan satu package baru pada root dan satu hasil Save; dan
- blok edit menegaskan revision package existing, target ID immutable, serta
  larangan membuat Skill/package kedua.

Blok lifecycle berada pada instruksi inti platform, bukan pada workflow Skill
yang dapat diedit admin. Workflow tetap mengatur metode kerja, tetapi tidak dapat
mengubah intent, target, lifecycle Save, atau otoritas agent.

Model juga menerima ringkasan target aman pada context agar dapat menggunakan
bahasa yang tepat. ID internal tidak perlu ditampilkan pada assistant content.

## Save, Publish, dan Navigasi Setelah Save

AI tidak memperoleh tool lifecycle. Tombol Save tetap memanggil server action
yang membaca checkpoint stabil dari `CreatorWorkspaceManager`.

Untuk create:

1. server memverifikasi session intent `create` dan expected lock/version;
2. commit membuat satu row Skill dan revision pertama;
3. session checkpoint tidak dapat disimpan lagi sebagai create kedua; dan
4. browser diarahkan ke route editor manual Skill yang baru.

Untuk edit:

1. server memverifikasi session intent `edit` dan target existing;
2. commit memakai ID target session, bukan input browser;
3. revision baru ditambahkan pada Skill yang sama; dan
4. sukses tidak membuat row baru atau mengubah route target ke ID lain.

Publish tetap mengikuti lifecycle existing dan hanya tersedia setelah ada Skill
tersimpan. Semantik published/unpublished tidak berubah.

## Error Handling

- Feature Creator mati: link Creator disembunyikan dan route Creator
  mengembalikan 404; manual tetap berfungsi.
- Workflow/runtime Creator gagal: route Creator menampilkan error aman dan link
  kembali ke editor manual atau koleksi, tanpa merender editor drawer.
- Target edit tidak ada/asing: 404 sebelum session dibuat.
- Mode selain autopilot: request ditolak sebagai invalid request.
- Intent/target mismatch: session creation atau save ditolak fail closed.
- Revision conflict: tampilkan konflik existing dan jangan membuat Skill baru.
- Session expired: tawarkan memulai ulang Creator pada target lifecycle yang
  sama; recovery edit tetap edit dan recovery create tetap create.
- AI meminta membuat Skill baru saat sesi edit: instruksi inti membatasi agent
  pada perubahan target existing; server save tetap menjamin tidak ada row baru.

## Pengujian Otomatis

### Unit dan kontrak

- schema menerima `autopilot` dan menolak `collaborative`;
- session menurunkan intent create/edit dari target yang valid;
- intent tidak dapat diganti pada run berikutnya;
- prompt create memuat batas satu package baru dan tidak memuat instruksi edit;
- prompt edit memuat target existing dan larangan create, tanpa instruksi new
  package yang salah;
- save create memakai `skillId: null` dan tidak dapat diulang menjadi row kedua;
- save edit selalu memakai ID/package target session;
- conflict edit tidak pernah memanggil jalur create.

### Component dan route

- route manual selalu merender `SkillStudio` walaupun Creator aktif;
- route Creator hanya merender workspace autopilot;
- koleksi menampilkan link manual dan Creator yang benar saat flag aktif;
- koleksi menyembunyikan link Creator saat flag mati;
- Creator header tidak memiliki mode radio atau tombol editor manual;
- artifact view Creator tidak menyediakan textbox/file mutation;
- platform dan institusi memiliki parity create/edit;
- target existing yang tidak valid menghasilkan `notFound()`.

### Playwright regression suite

Playwright test existing tetap digunakan untuk regresi deterministik. Test route
baru diperbarui agar memeriksa URL, role/name controls, create/save redirect,
serta edit pada ID yang sama. Test tidak memakai `networkidle` atau sleep tetap.

## Penerimaan End-to-End dengan `$playwright-cli`

Penerimaan browser wajib mengikuti rencana
[`skill-creator-autopilot-manual-routes.plan.md`](../../../systems/platform/web/tests/e2e/specs/skill-creator-autopilot-manual-routes.plan.md).
Pengujian dijalankan melalui seed/fixture Playwright repository, lalu sesi debug
di-attach menggunakan `playwright-cli`; aplikasi tidak dibuka langsung di luar
setup test.

Urutan eksekusi:

1. pastikan Playwright dan seed/fixture repository tersedia;
2. jalankan seed dengan `PLAYWRIGHT_HTML_OPEN=never ... --debug=cli`;
3. attach ke session `tw-*` menggunakan `playwright-cli`;
4. gunakan snapshot dan locator berbasis role untuk menjalani setiap skenario;
5. periksa console dan request bila perilaku menyimpang;
6. tutup CLI serta proses debug setelah setiap skenario; dan
7. jalankan test E2E hasil akhir tanpa debug sebagai gerbang regresi.

Acceptance mencakup platform dan institusi, namun setiap skenario independen dan
memulai state baru dari seed. Bukti minimal mencatat URL, snapshot aksesibel,
jumlah/identitas Skill sebelum-sesudah Save, dan hasil console. Final acceptance
Creator menggunakan runtime aplikasi dan AI plane yang dikonfigurasi, bukan
route interception untuk memalsukan lifecycle create/edit.

## Kriteria Penerimaan

1. **Tambah Skill** selalu membuka editor manual penuh.
2. **Skill Creator** membuka Creator new yang hanya memiliki mode autopilot.
3. **Buka** pada row selalu membuka editor manual existing.
4. **Buka di Skill Creator** membuka Creator edit untuk ID row yang sama.
5. Tidak ada selector Kolaboratif/Otopilot di UI Creator.
6. Tidak ada editor file manual atau upload package di UI Creator.
7. Create Creator menghasilkan tepat satu Skill dan berakhir di editor manual ID
   baru.
8. Edit Creator hanya menambah revision pada Skill target dan tidak menambah row.
9. Request collaborative ditolak server.
10. Platform dan institusi menerapkan perilaku yang sama sesuai scope.
11. Editor manual tetap tersedia ketika Creator mati atau gagal.
12. Unit, component, route, E2E regression, typecheck, lint terkait, verifier
    Skill Creator, dan penerimaan `$playwright-cli` lulus.

## Rollout dan Rollback

Perubahan dilakukan sebagai clean cut tanpa alias query parameter. Feature flag
existing tetap menjadi kill switch untuk Creator. Karena route manual tidak lagi
bergantung pada flag, mematikan Creator hanya menghilangkan link/route AI dan
tidak memerlukan fallback UI khusus.

Rollback kode mengembalikan route Creator lama bila diperlukan, tetapi tidak ada
migration database dalam desain ini. Session bersifat ephemeral sehingga tidak
memerlukan migrasi data atau cleanup persisted state.
