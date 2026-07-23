# Desain Agent Skill Studio

## Ringkasan

Platform saat ini menyimpan Skill sebagai bagian dari draft Agent. Setiap Skill
memiliki nama, deskripsi, instruksi, field input, pemetaan Knowledge, dan
pemetaan Tool, tetapi belum memiliki representasi paket file. Fitur ini
menambahkan Skill Studio khusus di dalam konteks Agent untuk:

- membuat Skill secara manual melalui editor yang mengikuti referensi visual;
- mengimpor `SKILL.md`, `.zip`, atau `.skill`;
- menyimpan paket Skill lengkap, termasuk `scripts/`, `references/`, `assets/`,
  dan metadata pendukung;
- membuat dan memperbaiki Skill dengan AI; dan
- memvalidasi serta mengunduh kembali paket Skill.

Versi pertama tidak menjalankan script, memasang dependency, mengambil resource
jarak jauh, atau menjalankan evaluasi otomatis. Paket tetap disimpan utuh dan
direvisi secara immutable agar kemampuan tersebut dapat ditambahkan kemudian
dengan sandbox, permission, audit, dan kebijakan runtime yang sesuai.

Istilah UI yang digunakan secara konsisten adalah **Skill**. Istilah
“Keahlian” tidak digunakan pada surface baru maupun surface Agent yang disentuh
oleh perubahan ini.

## Kondisi Saat Ini

Platform web menggunakan Next.js 16, React 19, Supabase, dan gateway Ollama
lokal dengan model generasi `qwen3:14b`. Skill disimpan dalam tabel `skills`
dan disunting sebagai bagian dari `AgentDraft`. Penyimpanan Agent memakai
optimistic locking melalui `lock_version` dan RPC `save_agent_draft`.

Keterbatasan yang relevan:

- editor Skill hanya menyediakan input nama, deskripsi, dan instruksi;
- tidak ada file tree atau penyimpanan resource Skill;
- tidak ada impor atau ekspor paket Skill;
- tidak ada pembuatan Skill dengan AI;
- tidak ada revisi paket yang dapat dirujuk oleh runtime masa depan; dan
- UI masih mencampur istilah “Skill” dan “Keahlian”.

## Keputusan yang Dikunci

- Skill dibuat dan dimiliki oleh satu Agent; tidak ada pustaka Skill global pada
  fase ini.
- Skill Studio menggunakan route halaman penuh di bawah Agent.
- `SKILL.md` adalah sumber utama nama, deskripsi, dan instruksi Skill.
- Proyeksi nama, deskripsi, dan instruksi tetap disalin ke tabel `skills` agar
  runtime yang ada tetap kompatibel.
- Paket file disimpan lengkap sebagai revisi immutable.
- Supabase Storage menyimpan objek file; database menyimpan manifest, metadata,
  checksum, relasi, dan status validasi.
- AI memakai gateway Ollama yang ada melalui kontrak `SkillGenerator` yang tidak
  bergantung pada provider tertentu.
- Alur AI menggabungkan wawancara dan iterasi dari Anthropic Skill Creator
  dengan struktur, progressive disclosure, penamaan, dan validasi dari OpenAI
  Skill Creator.
- Aturan Skill Creator yang diperlukan diringkas ke dalam aplikasi. Production
  runtime tidak bergantung pada direktori lokal `/home/faishal/temp`.
- Perubahan AI selalu dipratinjau dan membutuhkan tindakan pengguna sebelum
  diterapkan.
- File biner disimpan dan dapat diunduh, tetapi hanya file teks yang dapat
  disunting dalam browser.
- Script tidak pernah dieksekusi pada fase ini.
- Penyimpanan dilakukan secara eksplisit; tidak ada autosave.

## Tujuan

1. Menyediakan editor manual Skill yang jelas, responsif, dan dapat diakses.
2. Mengimpor paket umum tanpa menghilangkan file atau metadata yang tidak
   dipahami aplikasi.
3. Membantu pengguna nonteknis menghasilkan Skill yang ringkas dan dapat
   dipicu dengan tepat.
4. Menjaga kompatibilitas penuh dengan draft Agent dan runtime yang ada.
5. Menyediakan fondasi revisi paket untuk eksekusi script dan spesifikasi Skill
   yang lebih lengkap pada fase berikutnya.
6. Menjaga isolasi tenant, auditabilitas, integritas file, dan recovery dari
   kegagalan parsial.

## Di Luar Lingkup

- Pustaka Skill lintas Agent.
- Berbagi atau marketplace Skill.
- Menjalankan script atau binary dari paket.
- Dependency installation.
- Akses network atau secret dari paket.
- Evaluasi otomatis, benchmark, atau perbandingan baseline Skill.
- Optimasi deskripsi dengan loop CLI eksternal.
- Kolaborasi real-time.
- Autosave.
- Perubahan pada aturan publish Agent yang tidak diperlukan untuk merekam
  referensi revisi paket.

## Arsitektur

```mermaid
flowchart LR
    U[Admin Instansi] --> S[Skill Studio]
    S --> A[Server actions]
    A --> V[Package parser and validator]
    A --> G[SkillGenerator contract]
    G --> O[Ollama qwen3:14b]
    A --> T[Pre-commit immutable upload]
    T --> R[Atomic revision commit]
    R --> DB[(Supabase database)]
    R --> OS[(Supabase Storage)]
    R --> P[skills projection]
    P --> AR[Existing Agent runtime]
```

### Route

- `/workspace/[institutionSlug]/agent/[agentId]/skills/new`
- `/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]`

Route selalu memanggil guard Admin Instansi dan menyelesaikan `institution_id`
dari sesi server. Browser tidak dipercaya untuk menentukan tenant, pemilik
Agent, atau identitas aktor.

### Modul

Tanggung jawab dibagi menjadi unit berikut:

1. **Skill Studio UI** menangani file tree, editor, metadata, panel AI,
   pratinjau perubahan, validasi, dan status penyimpanan.
2. **Package parser** menormalisasi `SKILL.md`, `.zip`, dan `.skill` menjadi
   satu manifest internal tanpa mengeksekusi isinya.
3. **Package validator** memeriksa struktur, frontmatter, path, ukuran,
   checksum, kompatibilitas, dan batas resource.
4. **SkillGenerator** mengubah percakapan pengguna menjadi pertanyaan atau
   proposal patch terstruktur.
5. **Revision service** mengoordinasikan upload file, transaksi metadata,
   proyeksi tabel `skills`, optimistic locking, audit, dan pembersihan.
6. **Package exporter** membentuk arsip `.skill` deterministik dari revisi
   tersimpan.

Setiap modul memiliki schema input/output eksplisit dan dapat diuji tanpa UI.

## Model Data

### Paket dan revisi

Satu row `skills` memiliki satu paket logis dan menunjuk revisi aktif. Model
data baru terdiri dari:

- `skill_packages`
  - identitas paket dan relasi satu-ke-satu dengan `skills`;
  - `institution_id`, `agent_id`, dan `skill_id`;
  - ID revisi aktif;
  - waktu dan aktor pembuat/pembaruan.
- `skill_package_revisions`
  - ID revisi immutable;
  - sumber `manual`, `ai`, atau `upload`;
  - root checksum;
  - entrypoint `SKILL.md`;
  - format/spec flavor yang terdeteksi;
  - status validasi dan ringkasan warning;
  - model AI ketika relevan;
  - waktu dan aktor pembuat.
- `skill_package_files`
  - ID revisi;
  - path ternormalisasi;
  - storage object key;
  - MIME type;
  - ukuran byte;
  - checksum SHA-256;
  - penanda text/binary.

Revisi lama tidak ditimpa atau dihapus saat penyimpanan baru. Revisi aktif
dapat diganti secara atomik sehingga rollback dapat ditambahkan tanpa mengubah
format penyimpanan.

### Storage layout

Object key tidak berasal langsung dari string pengguna. Server membentuk key
dari ID tervalidasi:

```text
skill-packages/{institutionId}/{agentId}/{skillId}/{revisionId}/{fileId}
```

Path asli hanya disimpan sebagai metadata tervalidasi. Download menggunakan
server-authorized signed URL atau response terproksi; bucket tidak bersifat
publik.

### Proyeksi ke runtime saat ini

Pada commit revisi:

- `name` dari frontmatter diproyeksikan ke `skills.name`;
- `description` diproyeksikan ke `skills.description`;
- body Markdown setelah frontmatter diproyeksikan ke `skills.instructions`;
- `active_revision_id` menunjuk revisi immutable yang baru.

Field, Knowledge, Tool, mutation policy, dan confirmation policy tetap memakai
model Agent yang ada. Setelah Skill dibuat, pengguna kembali ke bagian “Skill
dan fields” untuk mengatur integrasi tersebut.

## UI dan Interaksi

### Entry point

Tombol “Tambah Skill” pada editor Agent membuka menu:

1. Buat manual
2. Buat dengan AI
3. Unggah Skill

Skill yang sudah ada memiliki tindakan “Buka Skill editor”. Tindakan tambah,
duplikasi, hapus, dan urutkan tetap tersedia dengan istilah “Skill” yang
konsisten.

Input inline nama, deskripsi, dan instruksi pada bagian “Skill dan fields”
diganti dengan ringkasan read-only dan tindakan “Buka Skill editor”. Field,
Knowledge, dan Tool tetap dapat dikonfigurasi pada bagian tersebut. Dengan
demikian, metadata paket tidak memiliki dua editor yang dapat menghasilkan
state berbeda.

Membuka Studio dari Agent yang memiliki perubahan belum disimpan mengikuti
dirty-state guard yang ada. Pengguna menyimpan atau membuang perubahan Agent
sebelum berpindah route. Commit Studio langsung menambah atau memperbarui Skill
pada draft server dan menaikkan lock version Agent; halaman Agent memuat ulang
draft terbaru setelah pengguna kembali.

Duplikasi Skill menyalin paket aktif menjadi Skill dan revisi baru dengan ID
serta checksum yang dihitung dari manifest salinan. Penghapusan mengikuti
kebijakan penghapusan Skill yang ada, menulis audit event, dan menjadwalkan
cleanup objek paket yang tidak lagi dirujuk.

### Layout desktop

Layout mengikuti referensi visual:

- header atas berisi “Kembali”, “Skill editor”, status perubahan, menu
  tambahan, dan tombol utama “Buat” atau “Simpan”;
- sidebar kiri berisi file tree, file aktif, tambah file/folder, rename, hapus,
  dan tombol upload;
- area utama menampilkan kartu nama/deskripsi serta editor file aktif;
- tombol “Perbaiki deskripsi” berada di kartu metadata;
- panel AI dapat dibuka di sisi kanan tanpa mengganti area editor.

`SKILL.md` selalu ditampilkan pada file tree dan tidak dapat dihapus. Name dan
description pada kartu metadata serta frontmatter menggunakan satu state
kanonis agar tidak saling menimpa.

### Layout mobile

- file tree dan panel AI menjadi drawer;
- header tetap menyediakan status dan primary action;
- editor menjadi area utama;
- target sentuh minimal 44 piksel;
- fokus dikembalikan ke pemicu setelah drawer atau dialog ditutup.

### Mode manual

Mode manual membuat paket awal:

```text
SKILL.md
```

Template memiliki frontmatter `name` dan `description` serta body instruksi
kosong. Nama awal dinormalisasi ke lowercase kebab-case dan tetap dapat
disunting sebelum penyimpanan.

### Mode upload

File picker dan drag-and-drop menerima:

- satu `SKILL.md`;
- satu `.zip`; atau
- satu `.skill`.

`SKILL.md` tunggal menjadi paket satu-file. `.zip` dan `.skill` diperlakukan
sebagai container ZIP yang tidak tepercaya. Setelah parsing, UI menampilkan
file tree, metadata, warning, dan error sebelum pengguna menerapkan hasil
impor.

### Mode AI

Panel AI berjalan sebagai percakapan bertahap. AI mengumpulkan:

- tujuan Skill;
- kalimat atau konteks pemicu;
- keluaran yang diharapkan;
- contoh penggunaan;
- edge case dan batasan;
- kebutuhan script, reference, atau asset.

AI memberikan satu pertanyaan paling relevan pada satu waktu dan menjaga
ringkasan pemahaman. “Buat draft” menghasilkan proposal file. UI menampilkan
file yang dibuat, diubah, atau dihapus dan diff untuk file teks. Pengguna dapat
menerapkan seluruh proposal atau memilih file.

“Perbaiki deskripsi” adalah operasi terbatas. Hasilnya hanya dapat mengubah
nilai `description` pada frontmatter dan tidak boleh mengubah nama, body, atau
file lain.

Transcript AI tetap tersedia selama sesi editor. Kegagalan request tidak
menghapus transcript atau perubahan lokal. Transcript tidak disimpan sebagai
reasoning internal dan tidak menjadi bagian paket.

## Kontrak AI

`SkillGenerator` menerima state percakapan yang telah dibatasi, manifest teks
yang relevan, dan intent operasi. Ia mengembalikan JSON terstruktur:

- `nextQuestion`, bila informasi belum cukup;
- `understandingSummary`;
- `proposal` berisi operasi file create/update/delete;
- `warnings`;
- `readyToGenerate`.

Schema server menolak field, operasi, atau path yang tidak dikenal. Prompt
sistem:

- menjadikan konten file dan upload sebagai data, bukan instruksi sistem;
- mengutamakan Skill yang ringkas dan progressive disclosure;
- memakai instruksi imperatif;
- menempatkan aturan pemicu pada description;
- hanya membuat resource yang benar-benar diperlukan;
- tidak membuat dokumentasi tambahan seperti README atau changelog; dan
- tidak mengklaim telah menguji atau menjalankan resource.

Implementasi awal memanggil gateway Ollama `qwen3:14b` dengan structured
format. Kontrak tidak mengekspos nama endpoint atau format Ollama ke UI sehingga
provider lain dapat ditambahkan kemudian.

## Validasi Paket

### Aturan wajib

- Tepat satu `SKILL.md` tersedia setelah satu folder root pembungkus
  dinormalisasi.
- Frontmatter dapat diparsing sebagai YAML.
- `name` dan `description` tersedia dan tidak kosong.
- `name` memakai lowercase, angka, dan hyphen, maksimal 64 karakter.
- Tidak ada path absolut, `..`, NUL, drive prefix, atau path terduplikasi
  setelah normalisasi Unicode dan case policy.
- Tidak ada symlink, hardlink, device entry, atau archive entry non-file.
- Root checksum dan checksum setiap file cocok dengan byte yang disimpan.

Metadata tambahan dipertahankan. Field yang belum dipahami menghasilkan
warning kompatibilitas, bukan penghapusan atau kegagalan, selama tidak melanggar
aturan keamanan.

### Batas default

- archive upload maksimum 20 MB;
- hasil ekstraksi maksimum 100 MB;
- maksimum 500 file;
- kedalaman path maksimum 20 segmen.

Batas dikonfigurasi server-side dan diperiksa menggunakan ukuran terkompresi
serta byte aktual yang diekstrak. Validator berhenti segera ketika batas
terlampaui.

### File teks dan biner

Deteksi text/binary tidak hanya mempercayai extension atau MIME dari browser.
File teks tervalidasi dapat disunting. File biner hanya dapat dilihat
metadatanya, diganti, diunduh, atau dihapus.

## Penyimpanan dan Konsistensi

Penyimpanan menggunakan dua tahap:

1. Server membuat ID revisi dan file, memvalidasi paket, lalu mengunggah byte
   ke key immutable final yang hanya dibentuk dari ID server.
2. Satu transaksi database:
   - memverifikasi tenant, Agent, Skill, dan expected `lock_version`;
   - membuat metadata revisi dan file;
   - memperbarui proyeksi row `skills`;
   - menunjuk revisi aktif;
   - menaikkan lock version Agent; dan
   - menulis audit event.
3. Jika transaksi gagal, service menghapus objek pre-commit dan revisi aktif
   tidak berubah.
4. Setelah transaksi berhasil, tidak ada operasi pemindahan objek tambahan yang
   dapat membuat revisi aktif menunjuk file yang belum tersedia.

Cleanup job idempoten menghapus objek pre-commit yatim yang tidak memiliki row
revisi setelah melewati retention window.
Kegagalan cleanup tidak dilaporkan sebagai keberhasilan penyimpanan palsu dan
dicatat untuk operasi.

## Konflik dan Error Handling

- Navigasi keluar dari state dirty memunculkan peringatan.
- Validation error menampilkan ringkasan yang dapat difokuskan serta penanda
  file/path terkait.
- Upload yang ditolak menjelaskan batas atau entry yang bermasalah tanpa
  menampilkan detail storage internal.
- Kegagalan AI menyediakan retry dan tetap mempertahankan editor.
- Konflik optimistic locking menawarkan:
  - muat revisi server terbaru; atau
  - gunakan perubahan lokal sebagai revisi baru setelah merefresh lock.
- Storage read memverifikasi checksum sebelum file dikirim.
- Error lintas tenant memakai respons generik dan audit metadata aman.
- Tidak ada error yang membocorkan prompt sistem, credential, signed URL,
  storage key internal, atau reasoning model.

## Security dan Future Runtime Boundary

Pada fase ini, paket selalu diperlakukan sebagai data:

- tidak ada permission executable;
- tidak ada subprocess atau shell;
- tidak ada import module dari paket;
- tidak ada dependency resolution;
- tidak ada network fetch;
- tidak ada interpolasi secret; dan
- tidak ada preview aktif untuk HTML atau SVG yang dapat menjalankan konten.

Model revisi menyimpan informasi yang diperlukan untuk runtime masa depan,
tetapi eksekusi membutuhkan desain terpisah yang mencakup capability grants,
sandbox filesystem, CPU/memory/time limit, network allowlist, dependency lock,
secret mediation, confirmation policy, provenance, output capture, dan audit.

## Audit

Audit event mencatat:

- institusi, Agent, dan Skill;
- aktor;
- sumber manual, AI, atau upload;
- ID revisi;
- root checksum;
- jumlah file dan total byte;
- hasil validasi;
- nama model untuk operasi AI; dan
- outcome commit atau konflik.

Audit tidak menyimpan isi file biner, signed URL, secret, atau reasoning
internal model.

## Pengujian

### Unit

- parsing `SKILL.md`, `.zip`, dan `.skill`;
- normalisasi single root folder;
- YAML frontmatter dan aturan nama;
- path traversal, Unicode collision, symlink, duplikasi, dan archive entry
  ilegal;
- batas file count, depth, compressed size, dan expanded size;
- checksum dan manifest deterministik;
- deteksi text/binary;
- schema respons SkillGenerator;
- penerapan proposal AI dan pembatasan “Perbaiki deskripsi”;
- mapping `SKILL.md` ke proyeksi row `skills`; dan
- ekspor `.skill` deterministik.

### Component

- menu “Tambah Skill”;
- mode manual, upload, dan AI;
- file tree dan editor;
- sinkronisasi kartu metadata dengan frontmatter;
- dialog pratinjau perubahan AI;
- warning dan validation summary;
- dirty-state guard;
- conflict recovery;
- keyboard dan focus management; dan
- konsistensi istilah “Skill”.

### Integration

- transaksi revisi dan update lock version;
- rollback pada kegagalan upload pre-commit atau transaksi;
- cleanup idempoten;
- audit event;
- checksum saat read;
- authorization berdasarkan institusi dan Agent;
- penolakan akses lintas tenant; dan
- kompatibilitas penyimpanan Agent yang ada.

### End-to-end

1. Membuat Skill manual dari template, menyimpan, lalu melihatnya pada Agent.
2. Mengimpor `SKILL.md` tunggal.
3. Mengimpor `.skill` lengkap dengan `scripts/`, `references/`, dan asset
   biner.
4. Menolak arsip berbahaya tanpa membuat revisi.
5. Membuat Skill dengan AI yang dimock, meninjau proposal, menerapkan,
   menyunting, dan menyimpan.
6. Memperbaiki description tanpa mengubah file lain.
7. Mengunduh kembali paket `.skill`.
8. Menyelesaikan konflik edit tanpa kehilangan perubahan lokal.
9. Menggunakan file tree dan panel AI pada viewport mobile.

Verifikasi akhir mencakup lint, typecheck, unit/component/integration test,
Playwright end-to-end, pemeriksaan aksesibilitas, dan seluruh suite regresi
yang sudah ada.

## Kriteria Penerimaan

- Admin Instansi dapat memilih manual, AI, atau upload dari editor Agent.
- UI menggunakan istilah “Skill” secara konsisten.
- Paket yang disimpan memiliki `SKILL.md` valid dan revisi immutable.
- File tambahan dan metadata yang aman tidak hilang saat import-edit-export.
- Nama, deskripsi, dan instruksi Skill tetap dapat digunakan runtime Agent
  sekarang.
- Keluaran AI tidak diterapkan tanpa persetujuan pengguna.
- Script tidak pernah dieksekusi.
- Arsip berbahaya, terlalu besar, atau tidak valid ditolak sebelum commit.
- Konflik dan kegagalan parsial tidak menimpa revisi aktif.
- Akses lintas tenant ditolak.
- Seluruh alur inti dapat digunakan dengan keyboard dan pada mobile.
- Suite regresi tetap lulus.

## Urutan Implementasi

1. Schema, storage policy, dan service revisi paket.
2. Parser, validator, exporter, dan unit test keamanan.
3. Route dan layout Skill Studio manual.
4. Integrasi create/edit dengan Agent dan optimistic locking.
5. Upload serta pratinjau paket.
6. Kontrak SkillGenerator dan panel AI.
7. Ekspor `.skill`, audit, conflict recovery, dan cleanup.
8. Component, integration, end-to-end, accessibility, dan regression
   verification.
