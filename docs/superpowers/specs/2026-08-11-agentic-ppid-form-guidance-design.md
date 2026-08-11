# Panduan Form PPID Dinamis untuk Agentic Agent

## Konteks

Gov Agent sudah menerima metadata skill, field, validator MCP, dan document
policy dari konfigurasi live. Prompt saat ini menampilkan katalog field dalam
bentuk ringkas, tetapi belum cukup tegas mengarahkan agent untuk menampilkan
form lengkap ketika warga meminta bantuan membuat permohonan informasi atau
keberatan informasi. Informasi batas ukuran berkas juga belum dirender secara
jelas.

Perubahan ini harus mempertahankan sifat agentic. Tidak boleh ada UI form
khusus, router intent deterministik, alur percakapan yang dipaksa oleh kode,
atau daftar field/rules PPID yang di-hardcode di platform.

## Tujuan

- Agent dapat mengenali dari konteks percakapan ketika warga meminta bantuan
  menyiapkan suatu layanan pengajuan.
- Agent menampilkan form lengkap untuk skill yang dipilihnya sebelum mulai
  mengumpulkan nilai, dalam respons percakapan biasa.
- Setiap baris form menjelaskan label, `fieldKey`, tipe field, status
  wajib/opsional, dan seluruh rules yang tersedia dari metadata live.
- Agent menjelaskan persyaratan dokumen berdasarkan document policy MCP aktif,
  termasuk status wajib/opsional, jumlah berkas, format yang mudah dipahami,
  dan batas ukuran.
- Untuk policy permohonan informasi yang aktif saat ini, KTP tampil sebagai
  dokumen wajib dan ToR sebagai dokumen opsional; nilai format serta ukuran
  tetap berasal dari policy, bukan konstanta prompt.
- Alur pengumpulan data, validasi parsial, pemilihan tool, dan pengajuan tetap
  diputuskan agent berdasarkan makna percakapan, metadata skill, dan hasil MCP.

## Non-goals

- Tidak membuat komponen UI atau event stream baru untuk form.
- Tidak menambahkan intent classifier, operation router, atau state machine
  baru yang memaksa urutan percakapan.
- Tidak menambahkan alias, normalizer, field, pilihan, rules, MIME, atau batas
  ukuran PPID langsung ke prompt compiler.
- Tidak mengubah schema bisnis MCP/API, validator, document policy, atau
  kontrak submit.
- Tidak menampilkan KTP/ToR pada keberatan apabila skill/policy aktif tidak
  mendefinisikannya sebagai dokumen pengajuan.

## Keputusan desain

### 1. Prompt compiler tetap menjadi satu-satunya perubahan runtime

`compileGovAgentInstructions` akan memperkaya instruksi umum agent. Instruksi
tersebut tidak memeriksa string intent di kode dan tidak memilih operasi
tertentu secara deterministik. Agent diminta menggunakan penalaran kontekstual
untuk memilih skill yang paling sesuai, lalu menyajikan katalog skill tersebut
sebagai form percakapan ketika warga meminta bantuan pengajuan.

Katalog form dibuat dari `live.skills[].fields` yang sudah tersedia pada agent.
Field diurutkan berdasarkan `sortOrder` dan disajikan sebagai tabel Markdown
atau format terstruktur lain yang mudah dibaca warga. Baris setiap field
memuat:

- label dan `fieldKey`;
- tipe field (`text`, `textarea`, `email`, `phone`, `date`, `number`,
  `select`, atau `boolean`);
- wajib/opsional;
- `minLength`, `maxLength`, `pattern`, dan/atau pilihan `options` jika
  metadata menyediakannya.

Jika metadata tidak menyediakan suatu rule, agent tidak boleh mengarang rule
pengganti. Agent tetap boleh menjelaskan makna tipe secara natural tanpa
mengubah nilai kanonis yang dikirim ke MCP.

### 2. Persyaratan dokumen dirender dari policy aktif

Instruksi dokumen tetap generik dan bekerja untuk semua operasi. Compiler
mengumpulkan policy dari `live.documentPolicies` serta policy yang melekat pada
tool mutation, menghapus duplikasi berdasarkan operasi dan `fieldKey`, lalu
merender metadata berikut:

- label dan `fieldKey` policy;
- wajib/opsional;
- jumlah minimum dan maksimum berkas;
- MIME yang diterjemahkan ke nama format/ekstensi yang mudah dipahami;
- `maxBytesPerFile` dan, bila berbeda atau tersedia, `maxTotalBytes` dalam
  satuan yang mudah dibaca.

Formatter ukuran hanya melakukan konversi angka bytes menjadi satuan seperti
`MiB`; formatter tidak mengetahui bahwa suatu field bernama KTP atau ToR.
Dengan demikian policy aktif yang mendefinisikan KTP wajib dengan batas 5 MiB
dan ToR opsional dengan batas 10 MiB akan diinformasikan agent secara tepat,
sementara perubahan policy otomatis tercermin pada prompt berikutnya.

Jika tidak ada document policy untuk skill/operasi yang dipilih, agent tidak
menyebut persyaratan dokumen yang tidak tersedia. Ini menjaga alur keberatan
tetap sesuai policy saat ini.

### 3. Form adalah panduan percakapan, bukan kontrak validasi baru

Setelah menampilkan form, agent tetap bebas untuk:

- mengumpulkan beberapa field sekaligus atau menanyakannya satu per satu;
- meminta klarifikasi ketika makna jawaban ambigu;
- memvalidasi draft parsial melalui validator MCP setiap ada field baru atau
  perubahan;
- menggunakan hasil validator untuk menentukan data yang masih kurang atau
  perlu diperbaiki;
- menyiapkan lampiran dan memanggil submit tool hanya ketika data serta policy
  sudah siap.

Instruksi form tidak boleh memaksa agent menanyakan field dalam urutan tertentu
atau memanggil tool tertentu hanya karena form telah ditampilkan. Aturan
keamanan dan validasi yang sudah ada tetap berlaku: agent tidak boleh mengaku
valid, siap, terkirim, atau memiliki tiket tanpa hasil tool yang membuktikan.

### 4. Agent tetap memilih respons berdasarkan konteks

Instruksi membedakan secara semantik antara:

- pertanyaan umum tentang layanan;
- permintaan untuk membantu mengisi atau membuat pengajuan;
- pengajuan yang datanya sudah sedang dikumpulkan;
- permintaan status atau pertanyaan isi dokumen.

Pembedaan ini disampaikan sebagai panduan kepada model, bukan sebagai fungsi
deterministik di platform. Jika warga hanya meminta penjelasan prosedur, agent
tidak perlu memaksakan tabel pengajuan. Jika warga meminta bantuan membuat
pengajuan, agent menyajikan form skill yang relevan dan melanjutkan secara
agentic.

## Alur data

```text
live agent config
  -> skill fields + validation metadata
  -> document policy metadata
  -> compiled system prompt
  -> agent memahami permintaan warga secara kontekstual
  -> agent menampilkan form lengkap dalam chat bila relevan
  -> agent mengumpulkan/mengklarifikasi nilai
  -> validator MCP menerima draft parsial/terbaru
  -> agent memperbaiki atau melanjutkan berdasarkan hasil validator
  -> attachment policy + submit gate yang sudah ada
```

Tidak ada cabang baru pada route, stream, persistence, atau gate state.

## Komponen yang berubah

- `systems/platform/web/lib/gov-agent/agent-instructions.ts`
  - menambahkan instruksi agentic untuk menampilkan form lengkap;
  - memperkaya rendering field dengan tipe dan rules per baris;
  - memformat batas ukuran dokumen dari metadata policy;
  - menjaga semua nama field, operasi, format, dan ukuran tetap bersumber dari
    konfigurasi live.
- `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`
  - menguji katalog form dinamis untuk beberapa tipe field dan rules;
  - menguji instruksi form berlaku umum tanpa hardcode nama operasi/field;
  - menguji format MIME dan ukuran dokumen dari policy aktif;
  - menguji policy tanpa dokumen tidak menghasilkan klaim KTP/ToR.

Tidak ada perubahan pada komponen frontend, kontrak stream, MCP server, API
PPID, database, atau bootstrap data sebagai bagian dari desain ini.

## Error handling dan batas keamanan

- Metadata field yang kosong hanya menghasilkan informasi yang tersedia; agent
  tidak mengarang rules.
- Document policy yang tidak ada tidak menghasilkan persyaratan dokumen.
- Hasil validator MCP tetap menjadi sumber kebenaran untuk validitas draft.
- Form tidak dianggap sebagai consent, review, persiapan lampiran, atau submit.
- Nilai pribadi warga tetap hanya dipakai sesuai alur runtime yang sudah ada;
  compiler tidak menyalin nilai warga ke instruksi statis atau log baru.
- Tidak ada nilai NIK atau isi dokumen yang ditambahkan ke telemetry, snapshot,
  atau assertion test.

## Strategi pengujian

### Unit test prompt compiler

- Form berisi field dengan tipe `text`, `textarea`, `email`, `phone`, dan
  `select` beserta status wajib/opsional.
- Rules `minLength`, `maxLength`, `pattern`, dan `options` muncul pada baris
  yang tepat.
- Field menggunakan urutan `sortOrder` dari metadata.
- Instruksi mengarahkan agent untuk menampilkan form ketika konteksnya
  pengajuan, tetapi tidak menambahkan operation router atau daftar alias
  hardcode.
- Document policy menampilkan status required, format, jumlah berkas, dan
  ukuran maksimum yang dihitung dari bytes.
- Dua document policy dengan label/field berbeda tetap dirender tanpa logika
  khusus KTP/ToR.
- Skill tanpa document policy tidak memunculkan persyaratan dokumen.

### Verifikasi regresi

- Unit test agent instruction yang sudah ada tetap lulus, termasuk validator,
  attachment routing, citation, dan tool execution discipline.
- Lint, typecheck, dan test workspace platform dijalankan sesuai baseline.
- Tidak ada perubahan snapshot atau kontrak event yang diperlukan.

## Kriteria selesai

- Warga yang meminta bantuan membuat permohonan atau keberatan menerima form
  lengkap dari skill aktif dalam respons agent biasa.
- Setiap baris form menyebutkan tipe dan rules yang tersedia.
- Persyaratan dokumen yang aktif menyebutkan wajib/opsional, format, dan batas
  ukuran tanpa konstanta PPID di compiler.
- Keberatan tidak menerima KTP/ToR kecuali policy live memang mendefinisikan
  dokumen tersebut.
- Agent tetap melakukan reasoning, klarifikasi, validasi MCP, dan pemilihan
  tool secara agentic.
- Tidak ada UI khusus, alur deterministik baru, hardcode field/rules, atau
  perubahan kontrak bisnis.
