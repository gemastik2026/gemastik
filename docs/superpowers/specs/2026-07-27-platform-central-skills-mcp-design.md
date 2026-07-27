# Desain Skills dan Integrasi MCP Platform Pusat

**Tanggal:** 2026-07-27
**Status:** Disetujui untuk perencanaan
**Cakupan:** `systems/platform/web`, skema dan Storage Supabase Platform
**Prasyarat operasional:** hosted Supabase project diakses dan diverifikasi melalui Supabase CLI

## Ringkasan

Area administrasi pusat `/platform` memperoleh dua tab baru:

- **Skills** untuk mengelola Skill milik platform pusat; dan
- **Integrasi MCP** untuk mengelola koneksi serta tool MCP milik platform pusat.

Keduanya memiliki kemampuan yang setara dengan versi workspace instansi.
Resource pusat bukan milik institution sintetis. Kepemilikannya direpresentasikan
secara eksplisit sebagai scope `platform`, sedangkan resource instansi tetap
memakai scope `institution`.

Runtime Agent tetap global. Semua Skill published dan semua tool aktif dari
koneksi MCP sehat dapat digunakan lintas scope. Sebaliknya, panel Referensi MCP
di Skill Studio bersifat scope-local: editor Skill pusat hanya menampilkan MCP
pusat, sedangkan editor Skill instansi hanya menampilkan MCP instansi tersebut.

## Tujuan

1. Menyediakan koleksi dan Skill Studio lengkap bagi Skill milik platform pusat.
2. Menyediakan pengelolaan koneksi dan tool MCP lengkap bagi platform pusat.
3. Memakai komponen, service, dan kontrak lifecycle yang sama untuk scope pusat
   dan instansi tanpa menduplikasi implementasi produk.
4. Memisahkan kepemilikan administratif dari visibilitas runtime global.
5. Menjaga credential MCP terenkripsi dan tidak pernah dipantulkan ke browser,
   log, audit, maupun pesan error.
6. Menegakkan scope pada Server Action, repository/RPC, constraint database,
   RLS, Storage, dan audit.
7. Menggunakan Supabase CLI untuk menginspeksi, mengubah, dan memverifikasi
   hosted Supabase project yang terhubung.

## Non-tujuan

- Membuat institution tersembunyi atau sintetis untuk mewakili platform pusat.
- Membuat tabel, service, atau komponen Skill/MCP pusat yang terpisah dari versi
  instansi.
- Menambah dashboard ringkasan baru untuk `/platform`.
- Menambah Knowledge milik platform pusat dalam perubahan ini.
- Membatasi pemakaian runtime berdasarkan owner scope.
- Menampilkan MCP milik scope lain di panel Referensi MCP.
- Mengubah route Skill workspace instansi yang masih memakai compatibility path
  Agent sebagai bagian dari pekerjaan ini.
- Menambahkan halaman audit pusat baru. Event pusat tetap dicatat dalam audit
  store dan dapat diberi antarmuka terpisah pada pekerjaan berikutnya.

## Keputusan Arsitektur

### Resource scope first-class

Seluruh service bersama memakai tipe domain tertutup:

```ts
type ResourceScope =
  | { kind: "platform" }
  | { kind: "institution"; institutionId: string; institutionSlug: string };
```

Nilai scope tidak boleh diterima sebagai otoritas dari browser. Route pusat
menyusunnya setelah `requirePlatformAdmin()` berhasil. Route workspace
menyusunnya dari membership yang dikembalikan `requireInstitutionAdmin()`.

Scope menentukan:

- baris yang dapat dibaca atau dimutasi;
- namespace keunikan;
- prefix object Storage;
- konteks audit;
- isi panel Referensi MCP; dan
- path revalidation serta redirect.

Scope tidak menentukan resource yang tersedia bagi runtime Agent.

### Kepemilikan Skill

`skills.owner_scope` yang sudah ada tetap menjadi sumber kebenaran:

- `owner_scope = 'platform'` mewajibkan `institution_id is null`;
- `owner_scope = 'institution'` mewajibkan `institution_id is not null`.

`agent_id` tetap menunjuk single global Agent sebagai compatibility reference.
Kolom tersebut bukan pemilik dan bukan tenant boundary.

Package, revision, file, upload reservation, cleanup job, lifecycle RPC, serta
query collection harus menerima bentuk kepemilikan platform yang tidak memiliki
`institution_id`. Relasi package tetap berakar pada ID object yang stabil.
Repository tidak boleh membangun scope dari nullable `institution_id` saja;
scope Skill induk harus divalidasi secara eksplisit.

### Kepemilikan MCP

`mcp_connections` mendapat `owner_scope` dengan bentuk yang sama:

- `platform` dengan `institution_id is null`;
- `institution` dengan `institution_id is not null`.

`mcp_tools` mewarisi scope dari connection induknya dan tidak dapat dipindah ke
scope lain. Foreign key serta RPC discovery menggunakan `connection_id` sebagai
relasi utama dan memvalidasi scope connection.

Nama koneksi unik di dalam scope pemilik. Tool runtime menggunakan qualified
name:

- MCP pusat: `platform/{tool-name}`;
- MCP instansi: `{institution-slug}/{tool-name}`.

Qualified name aktif harus unik. Collision ditolak sebelum tool tersedia bagi
runtime.

### Satu implementasi bersama

Koleksi Skill, Skill Studio, koleksi MCP, detail koneksi, dan daftar tool tetap
menjadi komponen bersama. Perbedaan pusat dan instansi diberikan melalui:

- `ResourceScope`;
- base path;
- callback Server Action yang sudah terikat scope;
- label konteks; dan
- hasil query yang sudah terfilter.

Tidak ada percabangan berbasis pathname jauh di dalam editor atau komponen
presentasional.

## Navigasi dan Route

Sidebar Platform Admin menjadi:

1. **Instansi** — `/platform`
2. **Skills** — `/platform/skills`
3. **Integrasi MCP** — `/platform/mcp`
4. **Kesehatan** — `/platform/health`

Route pusat:

```text
/platform/skills
/platform/skills/new
/platform/skills/{skillId}
/platform/mcp
/platform/mcp/{connectionId}
```

Breadcrumb memakai konteks pusat, misalnya `Skills / Detail` dan
`Integrasi MCP / Detail`. Route `/platform` tetap menampilkan daftar instansi.

Seluruh route pusat hanya dapat diakses oleh actor dengan
`global_role = platform_admin`. ID milik scope lain diperlakukan sebagai tidak
ditemukan, bukan dimutasi dan bukan ditampilkan sebagai detail otorisasi.

## Pengalaman Skills Platform

### Koleksi

Halaman `/platform/skills` menyediakan:

- pencarian;
- filter `published`, `unpublished`, dan `archived`;
- status validasi dan publikasi;
- waktu perubahan;
- buat dan buka/edit;
- publish/unpublish;
- duplikasi;
- arsip/pulihkan; dan
- hard delete.

Empty state mengarahkan Platform Admin membuat Skill pusat pertama.

### Skill Studio

Skill Studio pusat setara dengan Skill Studio instansi:

- package berakar pada `SKILL.md`;
- file tree dan editor teks;
- impor dan ekspor;
- validasi;
- AI co-authoring dengan proposal perubahan yang dapat diterima atau ditolak;
- preview perubahan;
- penyimpanan revision immutable;
- optimistic locking; dan
- panel Referensi MCP.

Skill baru dimulai sebagai `unpublished`. Menyimpan Skill published menghasilkan
revision aktif baru tanpa memerlukan publish ulang. Arsip melakukan unpublish
secara atomik. Restore menghasilkan Skill `unpublished`. Hard delete menghapus
histori package dan membuat cleanup job Storage yang dapat dicoba ulang.

Object Skill pusat memakai prefix:

```text
platform/{skillId}/{revisionId}/{fileChecksum}
```

Object Skill instansi tetap memakai namespace instansinya.

### Panel Referensi MCP

Panel hanya membantu authoring dan bukan batas kemampuan runtime:

- Editor Skill pusat hanya mengambil MCP pusat.
- Editor Skill instansi hanya mengambil MCP milik instansi aktif tersebut.
- Kegagalan memuat panel tidak memblokir edit, validasi, atau save.
- Panel tidak mengubah koneksi, credential, discovery, status tool, atau mapping.

Tidak ada mapping Skill-ke-tool. Instruksi Skill memilih qualified tool yang
sesuai pada runtime.

## Pengalaman Integrasi MCP Platform

Halaman `/platform/mcp` setara dengan halaman Integrasi MCP workspace:

- daftar koneksi dan status kesehatan;
- buat dan edit koneksi;
- simpan credential terenkripsi;
- health check;
- discovery atau discovery ulang;
- tampilkan tool serta input schema;
- aktif/nonaktifkan tool; dan
- hapus koneksi dengan konfirmasi dampak.

Form edit tidak pernah menampilkan credential tersimpan. Credential kosong
berarti mempertahankan nilai lama; penggantian hanya terjadi ketika pengguna
memberikan credential baru.

Kegagalan health atau discovery:

- tidak menghapus konfigurasi terakhir;
- tidak mengaktifkan hasil parsial;
- menampilkan status dan aksi coba lagi; dan
- mencatat hasil yang sudah disanitasi.

## Alur Data

### Mutasi Skill pusat

1. Route memverifikasi Platform Admin.
2. Server menyusun `{ kind: "platform" }`.
3. Input editor divalidasi tanpa menerima owner scope dari client.
4. File di-stage pada namespace Storage pusat.
5. RPC scope-aware memvalidasi actor, Skill, package, revision, dan
   `lock_version`.
6. Revision immutable dibuat dan pointer aktif diperbarui secara atomik.
7. Audit event pusat ditulis dengan `institution_id = null`.
8. Path koleksi dan detail pusat direvalidasi.

### Mutasi MCP pusat

1. Route memverifikasi Platform Admin.
2. Server menyusun scope platform.
3. Credential dienkripsi sebelum persistence.
4. Health dan discovery berjalan server-side.
5. Tool discovery disimpan dalam connection pusat.
6. Aktivasi memvalidasi qualified name serta collision.
7. Audit event tidak menyimpan credential atau header autentikasi.

### Runtime global

Pada setiap snapshot/turn yang relevan:

- registry Skill memuat metadata seluruh Skill `published` yang tidak diarsipkan,
  tanpa memfilter owner scope;
- Agent memilih satu Skill dan baru memuat instruksi Skill tersebut;
- katalog tool memuat seluruh tool aktif dari seluruh connection sehat;
- qualified name membedakan MCP pusat dan MCP setiap instansi; dan
- mutation confirmation, schema validation, idempotency, serta ambiguous-result
  handling tetap berlaku.

Publish Skill pusat tersedia pada turn Agent berikutnya. MCP pusat yang aktif
dan sehat dapat dipakai oleh Skill pusat maupun Skill instansi. MCP instansi
juga tetap dapat dipakai oleh Skill pusat dan Skill instansi lain sesuai
arsitektur global yang telah disetujui.

## Otorisasi, RLS, dan Audit

### Defense in depth

Boundary administrasi ditegakkan oleh:

1. verifikasi actor pada Server Action;
2. `ResourceScope` terpercaya yang dibuat server;
3. predicate scope pada repository/RPC;
4. constraint bentuk ownership;
5. RLS dan pembatasan privilege function; serta
6. validasi scope pada relasi induk sebelum mutasi anak.

Policy tidak boleh hanya memakai `TO authenticated`. Policy harus memverifikasi
Platform Admin untuk row platform dan membership/role yang sesuai untuk row
institution. Jika privileged function benar-benar membutuhkan
`SECURITY DEFINER`, function harus:

- tidak mengandalkan RLS sebagai satu-satunya otorisasi;
- memverifikasi `auth.uid()` dan scope di body;
- memakai `search_path` aman;
- mencabut `EXECUTE` dari `PUBLIC`; dan
- memberikan `EXECUTE` hanya kepada role yang diperlukan.

View pada exposed schema harus memakai `security_invoker = true` atau tidak
diekspos. Seluruh tabel exposed tetap mengaktifkan RLS.

### Audit

`audit_events.institution_id` tetap nullable untuk event pusat. Metadata audit
pusat menyertakan `owner_scope = platform`, actor, action, object type, object
ID, hasil, dan metadata recovery yang relevan.

Audit tidak menyimpan:

- credential;
- bearer token;
- header autentikasi;
- isi secret field; atau
- pesan upstream mentah yang mungkin mengandung secret.

## Penanganan Konflik dan Recovery

- Konflik `lock_version` menawarkan muat versi terbaru dan penerapan ulang
  perubahan lokal.
- Kegagalan AI tidak memblokir editor manual, impor, validasi, atau save.
- Kegagalan impor/validasi tidak mengganti working package tanpa konfirmasi.
- Kegagalan panel MCP tidak memblokir penyimpanan Skill.
- Koneksi tidak sehat dan tool nonaktif tidak masuk katalog runtime.
- Hasil mutation MCP yang ambigu tidak dicoba ulang otomatis dan tetap memakai
  idempotency key untuk rekonsiliasi.
- Hard delete membutuhkan konfirmasi eksplisit dan menghasilkan cleanup job.
- Cleanup Storage yang gagal tetap pending dan dapat dicoba ulang.
- Akses ID lintas scope menghasilkan not-found atau scope error yang
  disanitasi, tanpa membocorkan keberadaan resource.

## Kewajiban Supabase CLI dan Hosted Project

Hosted Supabase project yang terhubung adalah sumber kebenaran schema. Pekerjaan
ini tidak boleh dianggap selesai hanya karena migration lokal dan generated
types terlihat benar.

Semua inspeksi, perubahan schema, dan verifikasi hosted project dilakukan
melalui Supabase CLI dari `systems/platform/web`. Dashboard SQL Editor tidak
digunakan untuk pekerjaan ini.

### Persiapan wajib

1. Jalankan `supabase --version`.
2. Temukan syntax command aktual melalui `supabase --help` dan help subcommand;
   jangan menebak berdasarkan ingatan.
3. Pastikan CLI telah login dan repository terhubung ke project yang dimaksud.
4. Baca project ref dari konfigurasi/link CLI. Jangan menebak, membuat, atau
   mengganti project ref.
5. Bandingkan migration history lokal dan linked hosted project.

Nama flag di bawah merupakan intent workflow. Implementasi harus mengonfirmasi
syntax tepatnya melalui `--help` pada versi CLI yang terpasang.

### Inspeksi hosted sebelum perubahan

Gunakan CLI untuk membaca kondisi aktual hosted project, termasuk:

- kolom, enum, constraint, foreign key, dan index;
- signature serta definisi function/RPC;
- grants dan RLS policies;
- `mcp_connections`, `mcp_tools`, `skills`, seluruh tabel package Skill,
  cleanup job, dan `audit_events`;
- Storage bucket serta policies `skill-packages`; dan
- migration history.

Temuan hosted yang berbeda dari repository harus dihentikan dan direkonsiliasi
sebelum migration baru dibuat.

### Pembuatan dan penerapan migration

1. Buat file dengan `supabase migration new
   platform_central_skills_mcp_scope`; jangan membuat nama timestamp manual.
2. Tulis migration idempotent terhadap state yang sudah diinspeksi dan gunakan
   pola expand/cutover/cleanup bila perubahan tidak aman dilakukan sekaligus.
3. Tinjau SQL untuk ownership constraints, RLS, grants, function privilege,
   Storage policy, index, dan dampak data existing.
4. Jalankan dry-run linked database menggunakan command yang tersedia pada
   versi CLI terpasang.
5. Terapkan migration ke linked hosted project melalui Supabase CLI.
6. Jangan memakai Dashboard SQL Editor atau perubahan manual yang tidak tercatat
   dalam migration history.

### Verifikasi hosted setelah perubahan

Gunakan query melalui Supabase CLI terhadap linked hosted database. Bila
`supabase db query` tidak tersedia pada versi CLI, upgrade CLI ke versi yang
didukung sebelum melanjutkan; jangan mengganti workflow dengan Dashboard SQL
Editor.

Verifikasi paling sedikit:

- bentuk row platform dan institution diterima;
- bentuk ownership campuran/invalid ditolak;
- query dan RPC platform tidak dapat memutasi row institution;
- query dan RPC institution tidak dapat memutasi row platform atau institution
  lain;
- lifecycle Skill pusat lengkap berhasil;
- lifecycle MCP pusat lengkap berhasil;
- qualified tool name dan collision guard bekerja;
- RLS serta grants sesuai actor;
- credential tidak dapat dibaca kembali oleh client role;
- audit pusat menerima `institution_id = null`;
- cleanup job pusat dapat diproses; dan
- runtime query tetap mengambil semua scope.

Setelah itu:

1. jalankan database advisors melalui CLI dan selesaikan temuan
   security/performance yang relevan;
2. regenerasi TypeScript database types dari linked hosted project;
3. pastikan generated types sesuai migration;
4. periksa kembali migration list lokal dan linked; dan
5. simpan bukti command serta hasil verifikasi tanpa secret.

## Strategi Pengujian

### Unit

- konstruksi dan narrowing `ResourceScope`;
- pembuatan qualified tool name;
- collision handling;
- filter panel Referensi MCP;
- credential redaction;
- Storage prefix;
- error mapping dan optimistic-lock recovery.

### Migration dan database integration

- ownership shape constraints;
- uniqueness per scope;
- foreign key package/connection/tool;
- lifecycle RPC untuk kedua scope;
- RLS positif dan negatif;
- function grants;
- nullable audit institution untuk event pusat;
- Storage access dan cleanup.

### Application integration

- CRUD, revisi, publikasi, duplikasi, arsip, restore, dan hard delete Skill
  pusat;
- CRUD, health, discovery, aktivasi tool, rotasi credential, dan delete MCP
  pusat;
- penolakan ID lintas scope;
- panel referensi scope-local;
- runtime registry lintas scope.

### E2E

- navigasi Platform Admin;
- empty state dan pembuatan Skill pusat;
- edit, validasi, save, dan publish Skill pusat;
- pembuatan, health, discovery, dan aktivasi MCP pusat;
- pemakaian MCP pusat oleh Skill instansi;
- pemakaian MCP instansi oleh Skill pusat;
- panel pusat tidak menampilkan MCP instansi;
- panel instansi tidak menampilkan MCP pusat; dan
- regresi lifecycle Skill/MCP workspace instansi.

## Kriteria Penerimaan

- Sidebar `/platform` memiliki tab **Skills** dan **Integrasi MCP**.
- Kedua area memiliki kemampuan setara dengan versi workspace.
- Resource pusat disimpan dengan owner scope platform dan tanpa institution
  sintetis.
- Platform Admin tidak dapat mengubah resource instansi melalui route pusat.
- Skill pusat published tersedia pada turn Agent berikutnya.
- MCP pusat aktif dari koneksi sehat tersedia bagi runtime global.
- MCP instansi tetap tersedia bagi runtime global.
- Panel Referensi MCP hanya menampilkan MCP milik scope editor.
- Qualified tool name membedakan platform dan setiap instansi tanpa collision.
- Credential tidak muncul di browser, log, audit, atau error.
- Hosted Supabase project telah diinspeksi, dimigrasikan, dan diverifikasi
  melalui Supabase CLI.
- Migration history lokal dan hosted cocok.
- Database advisors tidak memiliki temuan baru yang belum ditangani dalam
  cakupan perubahan.
- Generated TypeScript types berasal dari hosted schema terbaru.
- Lint, typecheck, unit/integration/E2E test terkait, dan production build lulus.
