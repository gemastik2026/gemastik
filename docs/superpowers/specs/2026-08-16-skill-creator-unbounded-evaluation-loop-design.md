# Desain Loop Evaluasi Skill Creator Tanpa Batas

**Tanggal:** 2026-08-16

**Status:** Disetujui secara konseptual; menunggu tinjauan dokumen pengguna

**Cakupan:** `systems/platform/web` untuk agent Skill Creator, evaluator
perilaku, state sesi, kontrak stream, tampilan hasil akhir, serta pengujian
unit, komponen, dan end-to-end.

## Ringkasan

Skill Creator harus menguji Skill buatannya melalui agent penguji terisolasi,
memperbaiki kandidat berdasarkan bukti kegagalan, dan mengulangi siklus tersebut
tanpa batas jumlah revisi sampai seluruh kasus uji lulus. Satu operasi jaringan
tetap memiliki batas turn dan timeout agar layanan responsif, tetapi berakhirnya
satu operasi tidak menghentikan siklus logis. Browser melanjutkan operasi
berikutnya secara otomatis dengan checkpoint server terbaru.

Hasil internal tool tidak boleh tampil sebagai pesan untuk admin. Setelah semua
gerbang kualitas lulus, antarmuka menampilkan ringkasan berbahasa awam: nama
Skill, perubahan utama, jumlah skenario yang lulus, status validasi, dan catatan
yang masih relevan. JSON internal, checksum, revision ID, serta detail evaluator
hanya tersedia pada tampilan detail teknis.

## Masalah Saat Ini

Audit implementasi menemukan dua penyebab langsung:

1. `report_ready` menghentikan Agents SDK dengan hasil tool berbentuk string
   JSON. `runCreatorAgent` kemudian menganggap `finalOutput` tersebut sebagai
   teks assistant dan mengirimkannya sebagai `assistant_message`. Akibatnya
   admin melihat objek internal seperti `kind`, `status`, `events`, dan
   `validation`.
2. Infrastruktur behavioral evaluation sudah menjalankan konfigurasi kandidat
   dan baseline pada instance Gov Agent ephemeral, tetapi instruksi inti agent
   menyuruh Creator langsung menjalankan `quick_validate`, `run_validation`,
   dan `report_ready`. Server juga baru menolak `report_ready` ketika ada tool
   error; test case dan hasil evaluasi yang lulus belum menjadi gerbang wajib.

## Tujuan

1. Menampilkan hasil akhir yang dapat dipahami admin nonteknis.
2. Menjalankan setiap kasus uji melalui agent penguji dengan conversation baru
   dan konteks minimum yang relevan.
3. Memaksa Creator memperbaiki dan menguji ulang Skill selama masih ada kasus
   yang gagal.
4. Tidak menetapkan batas jumlah siklus revisi otomatis.
5. Memastikan hasil validasi atau evaluasi lama tidak dapat dipakai setelah
   kandidat atau definisi test berubah.
6. Mempertahankan tombol **Hentikan AI**, batas otoritas, sandbox, scope, serta
   lifecycle Save/Publish yang sudah ada.

## Non-tujuan

- Memberi Creator akses Save, Publish, Archive, Delete, atau lifecycle lain.
- Menyimpan transcript, test, atau hasil evaluasi ke database setelah sesi
  Creator berakhir.
- Menghapus batas timeout, resource, atau turn dari satu request.
- Memaksa kandidat selalu lebih baik pada kasus yang baseline-nya sudah lulus;
  kandidat cukup memenuhi seluruh kriteria tanpa regression.
- Menampilkan reasoning, raw prompt, raw tool output, atau rahasia evaluator.

## Pendekatan yang Dipilih

### Hard gate dengan agent penguji terisolasi

Pendekatan ini memakai evaluator ephemeral yang sudah ada dan memperkuatnya
dengan state kualitas server serta gerbang terminal deterministik.

Pendekatan prompt-only ditolak karena model masih dapat melewati test atau
menyatakan selesai terlalu dini. Orkestrator dua-agent yang sepenuhnya baru juga
ditunda karena evaluator existing sudah menyediakan instance agent terisolasi,
konfigurasi kandidat/baseline, dan rubric judge yang diperlukan.

## Arsitektur

```text
Instruksi admin
      |
      v
Skill Creator (author)
      |
      +--> ubah kandidat pada workspace terisolasi
      +--> validasi struktur paket
      +--> tetapkan kasus uji dari tujuan admin
      |
      v
Evaluator
      |
      +--> agent penguji kandidat, conversation baru
      +--> agent penguji baseline, conversation baru
      +--> rubric judge terpisah bila kriterianya berbentuk rubric
      |
      v
Semua kandidat lulus?
      | tidak                    | ya
      v                          v
Bukti kegagalan ----------> report_ready
      |                          |
      +--> Creator memperbaiki   +--> kartu hasil ramah admin
           lalu menguji ulang
```

Agent penguji menerima prompt kasus uji dan konfigurasi agent yang sedang
dinilai. Ia tidak menerima diagnosis Creator, dugaan perbaikan, expected answer
tersembunyi, atau reasoning dari iterasi sebelumnya. Setiap sisi evaluasi memakai
conversation ID baru agar hasil satu kasus tidak mencemari kasus berikutnya.

## State Kualitas Sesi

Workspace Manager menyimpan quality ledger process-local untuk setiap sesi:

- test case aktif dan fingerprint-nya;
- hasil validasi beserta root checksum kandidat;
- hasil evaluasi beserta root checksum dan fingerprint test set; dan
- kegagalan tool yang belum dipulihkan.

Ledger bersifat ephemeral dan ikut dihapus ketika sesi dihentikan, kedaluwarsa,
atau halaman ditutup. Browser menerima projection untuk tampilan, tetapi
`report_ready` memakai ledger server sebagai sumber kebenaran. Dengan demikian,
payload browser tidak dapat membuat kandidat terlihat lulus tanpa evaluasi
server yang sesuai.

Perubahan berikut membatalkan evidence lama:

- checkpoint file baru membatalkan validasi dan seluruh hasil evaluasi;
- perubahan daftar atau kriteria test membatalkan seluruh hasil evaluasi; dan
- kegagalan tool tetap aktif sampai capability yang sama berhasil dipanggil
  kembali.

## Gerbang `report_ready`

Server hanya menerima `report_ready` ketika seluruh kondisi berikut benar:

1. tidak ada tool error yang belum dipulihkan;
2. validasi paket berstatus `valid` untuk root checksum kandidat saat ini;
3. sedikitnya satu kasus uji aktif;
4. hasil evaluasi mencakup setiap kasus uji aktif;
5. fingerprint test dan root checksum setiap hasil cocok dengan state terbaru;
6. seluruh sisi kandidat selesai tanpa error teknis dan `candidatePassed=true`;
7. untuk sesi edit, tidak ada kasus yang lulus pada baseline tetapi gagal pada
   kandidat.

Nilai `comparison.improved` tidak wajib `true` ketika baseline sudah memenuhi
kriteria. Hal tersebut mencegah loop mustahil untuk perilaku yang memang sudah
benar sebelum revisi.

Jika gerbang gagal, tool mengembalikan alasan terstruktur kepada Creator dan
tidak membuat terminal intent. Creator harus memperbaiki kandidat atau
menjalankan evidence yang kurang, kemudian mengulangi evaluasi.

## Loop Tanpa Batas

Tidak ada `maxIterations`, attempt counter terminal, atau fallback "siap dengan
kegagalan". Siklus logis hanya berhenti ketika:

- seluruh gerbang kualitas lulus;
- admin menekan **Hentikan AI** atau meninggalkan sesi;
- sesi kedaluwarsa; atau
- terjadi kegagalan infrastruktur yang tidak menghasilkan evidence evaluasi,
  misalnya provider atau evaluator tidak tersedia.

Batas `maxTurns` dan deadline tetap berlaku per operasi. Kontrak request
membedakan tiga alasan run: handshake awal, instruksi admin, dan kelanjutan
otomatis. Hanya handshake awal yang berhenti tanpa tindakan. Ketika operasi
mencapai batas turn setelah menghasilkan progress, runner menutup checkpoint
dengan `continue=true`; browser kemudian memulai kelanjutan otomatis tanpa
menambahkan pesan admin palsu ke transcript.

Kegagalan test merupakan bagian dari loop dan tidak ditampilkan sebagai error
sistem. Kegagalan provider, evaluator, workspace, atau kontrak tetap menghentikan
auto-loop dan menampilkan recovery action existing. Penghentian akibat gangguan
sistem bukan batas jumlah revisi.

## Urutan Kerja Agent

Instruksi inti agent diubah dari jalur langsung menuju `report_ready` menjadi:

1. pahami tujuan konkret admin dan gunakan asumsi aman bila tidak material;
2. buat atau revisi kandidat;
3. jalankan validator toolkit dan `run_validation`;
4. tetapkan kasus uji realistis dengan kriteria eksplisit bila belum tersedia;
5. jalankan seluruh behavioral evaluation;
6. baca evidence dari setiap kegagalan kandidat;
7. revisi kandidat, yang otomatis membatalkan evidence lama;
8. ulangi validasi dan seluruh evaluasi;
9. panggil `report_ready` hanya setelah semua gerbang lulus.

Agent tidak boleh menghapus atau melonggarkan test hanya karena kandidat gagal.
Test boleh berubah bila tujuan admin berubah atau test terbukti tidak
merepresentasikan tujuan tersebut. Perubahan demikian harus tercatat sebagai
aktivitas dan menyebabkan seluruh evaluation set dijalankan ulang.

## Tampilan Admin

### Hasil akhir

`finalOutput` dari tool terminal tidak pernah diproyeksikan sebagai
`assistant_message`. Event `ready` menjadi satu-satunya sumber tampilan hasil
akhir dan membawa projection ramah admin:

```text
Skill siap ditinjau
math-homework-sma sudah diperbarui sesuai permintaan.
Pengujian: 4 dari 4 skenario berhasil.
Validasi paket: Lolos.
Catatan: Tidak ada.

[Lihat hasil] [Lihat detail teknis]
```

Bahasa UI tidak memakai istilah `kind`, `events`, `candidatePassed`, checksum,
revision ID, atau nama error internal. Ringkasan model disanitasi dan dibatasi,
sedangkan jumlah test dan status validasi dihitung dari quality ledger, bukan
dari klaim model.

### Selama loop

Activity stream memakai label singkat:

- **Menyusun skenario pengujian**;
- **Menguji Skill — 3 dari 4 berhasil**;
- **Memperbaiki hasil yang belum sesuai**; dan
- **Menguji ulang Skill**.

Response lengkap, perbandingan baseline, criterion evidence, dan kode error
tetap tersedia melalui drawer detail teknis untuk debugging tanpa membebani
admin nonteknis.

## Kontrak dan Komponen yang Berubah

- `contracts.ts`: alasan run, freshness metadata evaluasi, dan ready projection.
- `workspace-manager.ts` serta kontrak sesi: quality ledger ephemeral.
- `tools.ts`: invalidasi evidence, pencatatan hasil evaluator, dan hard gate
  `report_ready`.
- `agent-factory.ts`: instruksi loop author-test-revise dan larangan mengakali
  test.
- `runner.ts`: membedakan output assistant dari hasil terminal tool serta
  meneruskan operasi yang masih memerlukan siklus berikutnya.
- `stream-client.ts`: mengirim run reason kelanjutan dan mempertahankan loop
  lintas operasi.
- reducer dan activity card: membersihkan evidence yang kedaluwarsa dan
  merender status ramah admin.
- workflow system migration baru: membuat revision immutable baru yang selaras
  dengan tool contract aktif; revision lama tetap dapat diaudit.

## Error Handling

- Test gagal: lanjutkan revisi; bukan terminal error.
- Validasi gagal: perbaiki kandidat dan validasi ulang.
- Evaluator gagal secara teknis: jangan menandai test gagal secara semantik;
  hentikan auto-loop dan tampilkan retry aman.
- Provider mencapai batas turn setelah progress: checkpoint lalu lanjutkan
  operasi berikutnya.
- Provider mencapai batas turn tanpa progress: hentikan sebagai error retryable
  agar browser tidak membuat busy loop tanpa evidence.
- Admin menghentikan AI: abort operasi aktif, hapus sesi server sesuai lifecycle
  existing, dan pertahankan draft stabil terakhir untuk recovery.
- Hasil terminal tool berbentuk JSON: konsumsi hanya sebagai state internal dan
  jangan kirim sebagai pesan assistant.

## Strategi Pengujian

Implementasi mengikuti test-first.

### Unit

- runner tidak mengubah JSON `report_ready` menjadi `assistant_message`;
- terminal assistant text biasa tetap diproyeksikan dengan benar;
- `report_ready` ditolak untuk validasi kosong, invalid, atau stale;
- `report_ready` ditolak tanpa test, hasil kurang, fingerprint stale, kandidat
  gagal, atau regression;
- `report_ready` diterima ketika semua evidence terbaru lulus;
- perubahan workspace dan test set membatalkan evidence terkait;
- hasil baseline lulus + kandidat lulus tidak diwajibkan `improved=true`;
- auto continuation dibedakan dari handshake;
- max-turn dengan progress melanjutkan, sedangkan tanpa progress berhenti aman.

### Komponen

- JSON internal tidak pernah muncul di transcript;
- kartu ready menampilkan nama Skill, total test lulus, validasi, dan catatan;
- status evaluasi memakai bahasa awam;
- detail teknis tetap dapat dibuka;
- tombol **Hentikan AI** bekerja selama loop;
- hasil evaluasi lama hilang dari state setelah file atau test berubah.

### Integrasi

- agent tidak dapat memanggil `report_ready` sebelum quality ledger lengkap;
- evaluator memakai conversation ID terpisah untuk kandidat dan baseline;
- loop gagal-lalu-lulus mempertahankan workspace version berurutan;
- quality ledger tidak bertahan setelah session stop/expiry;
- create dan edit memakai scope serta target immutable yang benar.

### End-to-end

Skenario live membuat Skill dengan satu kriteria yang sengaja gagal pada draft
pertama. Bukti browser harus menunjukkan urutan edit, validasi, evaluasi gagal,
perbaikan, evaluasi ulang, seluruh test lulus, lalu kartu ready ramah admin.
Acceptance juga memastikan response NDJSON tidak menampilkan serialized
`report_ready` dan tidak ada Save/Publish otomatis.

## Kriteria Penerimaan

Pekerjaan dianggap selesai hanya jika:

1. tidak ada JSON internal terminal pada transcript admin;
2. setiap Skill memiliki sedikitnya satu behavioral test yang dijalankan oleh
   agent penguji terisolasi;
3. server menolak readiness berdasarkan evidence yang kosong, gagal, atau stale;
4. kandidat yang gagal diperbaiki dan dievaluasi ulang tanpa batas attempt;
5. loop lintas operasi tetap dapat dihentikan admin;
6. hasil akhir hanya muncul setelah seluruh kandidat lulus dan paket valid;
7. unit, component, integration terkait, typecheck, lint, verifier Creator, dan
   live browser acceptance lulus.
