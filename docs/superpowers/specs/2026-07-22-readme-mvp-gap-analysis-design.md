# Desain Analisis Gap Implementasi MVP Gov-Agent

## Ringkasan

Dokumen ini menganalisis implementasi saat ini terhadap 16 kriteria penerimaan MVP di `README.md`. Analisis mencakup dua repository:

- `/home/faishal/gemastik` sebagai platform Gov-Agent; dan
- `/home/faishal/ppid` sebagai sistem operasional PPID Kabupaten Bojonegoro.

Tujuan analisis adalah menyusun prioritas implementasi dengan strategi vertical slice. Hasil yang diprioritaskan adalah perjalanan warga yang dapat digunakan dan diuji lintas-repository, bukan penambahan kontrak atau schema yang belum terhubung.

## Keputusan yang Dikunci

- Scope dibatasi pada 16 kriteria penerimaan MVP di `README.md`.
- Prioritas dioptimalkan untuk menghasilkan vertical slice warga secepat mungkin.
- Gov-Agent tidak memiliki Case View terstruktur dan tidak menampilkan data proses sebagai halaman platform.
- Case View dan data proses tetap menjadi tanggung jawab sistem PPID.
- AI agent Gov-Agent boleh mengambil data melalui MCP dan menyampaikannya secara percakapan sesuai proyeksi yang diizinkan adapter.
- Sistem PPID tetap menjadi sumber kebenaran untuk tiket, status, timeline, keputusan, dan dokumen.
- Lookup status menerima salah satu nomor tiket atau NIK.
- NIK diteruskan secara transient dan tidak disimpan dalam transcript, prompt tersimpan, runtime state, trace, audit, URL, atau error.
- Hanya data dan dokumen yang diizinkan oleh allowlist adapter yang dapat disampaikan kepada warga.
- MCP Adapter adalah satu-satunya jalur integrasi Gov-Agent ke sistem PPID.

## Baseline dan Bukti

### Gov-Agent

Pemeriksaan lokal menghasilkan:

- 408 test lulus dan 39 dilewati;
- TypeScript typecheck lulus; dan
- ESLint lulus.

Test yang dilewati terutama membutuhkan Supabase hosted atau layanan eksternal. Karena itu, keberadaan test tidak dianggap sebagai bukti integrasi sampai test tersebut benar-benar dijalankan.

Fondasi yang sudah tersedia meliputi:

- Supabase Auth, tenancy, dan RLS;
- agent dan skill builder;
- knowledge ingestion, retrieval, dan isolasi scope;
- MCP registry, discovery, policy, sanitasi, dan adapter referensi;
- sandbox;
- publication, rollback, audit, dan health; serta
- kontrak awal runtime dan access policy.

Portal warga masih menggunakan respons keyword yang disimulasikan. Citizen runtime, persistence consent/handoff, dan integrasi ke sistem PPID nyata belum tersedia.

Matriks traceability yang ada mencatat delapan AC sebagai `passed` dan delapan sebagai `planned`. Status tersebut terlalu optimistis untuk readiness end-to-end karena beberapa AC `passed` hanya dibuktikan pada tingkat komponen.

### Sistem PPID

Sistem PPID sudah memiliki:

- pengajuan permohonan informasi;
- pengajuan keberatan;
- pembuatan nomor tiket;
- pengecekan status;
- arsip publik yang disanitasi;
- pemrosesan dan keputusan oleh admin; dan
- kontrol akses dokumen.

Implementasi status saat ini masih mensyaratkan pasangan tiket dan NIK. Target lintas-repository mengubah kontrak ini menjadi lookup menggunakan tiket atau NIK.

Test PPID belum dapat dieksekusi pada pemeriksaan ini karena dependensi Python dan frontend belum terpasang. Bukti PPID pada tahap ini berasal dari source code, test code, dan dokumentasi repository. Baseline executable harus dibuat melalui environment terisolasi atau container sebelum perubahan implementasi dimulai.

## Batas Sistem

### Tanggung Jawab Gov-Agent

Gov-Agent menangani:

- percakapan warga;
- routing ke agent instansi;
- pemilihan skill;
- RAG dan sitasi;
- pengumpulan field bertahap;
- review dan konfirmasi tindakan;
- kebijakan pemanggilan MCP;
- penyampaian hasil dalam bahasa warga; dan
- audit metadata minimum.

Gov-Agent tidak menjadi sumber kebenaran administratif dan tidak menyimpan status, keputusan, timeline, atau dokumen proses sebagai model Case View.

### Tanggung Jawab Sistem PPID

Sistem PPID menangani:

- aturan bisnis;
- pembuatan dan penyimpanan permohonan;
- penerbitan nomor tiket;
- lookup berdasarkan tiket atau NIK;
- status, timeline, keputusan, dan dokumen;
- otorisasi serta proyeksi data;
- Case View pada portal PPID; dan
- pemrosesan serta keputusan oleh petugas.

### Batas MCP

MCP Adapter berada pada batas sistem PPID dan menggunakan service/domain layer PPID yang sudah ada. Adapter tidak boleh membuat salinan database operasional baru di platform. Ia memvalidasi input, menerapkan policy instansi, memanggil logika PPID, dan mengembalikan hasil yang telah diproyeksikan.

AC-11 dianggap terpenuhi ketika warga dapat meminta status melalui percakapan dan agent mengambil data terbaru melalui MCP. Halaman Case View pada Gov-Agent tidak diperlukan.

## Metode Penilaian

Setiap acceptance criterion dinilai pada dua tingkat:

1. **Kapabilitas** — kode, schema, atau kontrak dasar tersedia.
2. **Integrasi** — kapabilitas terhubung ke perjalanan warga dan sistem PPID nyata.

Status yang digunakan:

- **Terpenuhi** — implementasi lintas-repository tersedia dan memiliki bukti test yang relevan.
- **Parsial** — fondasi tersedia, tetapi belum terhubung end-to-end atau bukti eksternalnya belum dijalankan.
- **Belum ada** — implementasi utama belum tersedia.
- **Tidak selaras** — kontrak atau perilaku kedua repository berbeda.

## Matriks Gap

| AC | Kriteria ringkas | Status | Bukti tersedia | Gap implementasi |
| --- | --- | --- | --- | --- |
| AC-01 | Routing kalimat bebas ke PPID Agent | Belum ada | Dialog dan keyword responder | Dialog masih simulasi dan tidak memakai published agent runtime |
| AC-02 | PPID Agent memilih skill tepat | Belum ada | Schema agent/skill dan sandbox | Citizen runtime belum melakukan skill selection |
| AC-03 | Jawaban prosedural melalui RAG | Parsial | Retrieval service dan unit test | Retrieval belum terhubung ke percakapan warga |
| AC-04 | Jawaban menunjukkan sumber | Belum ada | Sitasi tersedia pada sandbox/retrieval | Citizen response belum memproyeksikan sitasi |
| AC-05 | Tidak membuat klaim tanpa evidence | Parsial | No-evidence behavior pada retrieval | Belum ditegakkan pada citizen runtime |
| AC-06 | Knowledge lintas-instansi tidak bocor | Parsial | Scoped retrieval dan security integration test | Hosted integration test belum dijalankan pada pemeriksaan ini |
| AC-07 | Data dikumpulkan dan divalidasi bertahap | Belum ada | Runtime command/schema awal | State machine dan UI field warga belum aktif |
| AC-08 | Review dan konfirmasi sebelum pengajuan | Belum ada | MCP confirmation policy | Belum ada alur review/confirmation warga |
| AC-09 | Permohonan dibuat melalui MCP | Tidak selaras | MCP gateway dan adapter referensi | Adapter referensi memakai data uji; PPID nyata belum menyediakan MCP |
| AC-10 | Nomor permohonan berasal dari PPID | Tidak selaras | PPID menerbitkan tiket melalui REST | Belum ada jalur MCP dari Gov-Agent ke service PPID |
| AC-11 | Status diambil melalui MCP | Tidak selaras | Tool status referensi dan REST PPID | Belum terhubung; PPID masih mewajibkan tiket dan NIK |
| AC-12 | Kegagalan tidak ditampilkan sebagai sukses | Parsial | Tipe hasil `unknown`, policy, dan gateway test | Citizen UI belum memproyeksikan failure/unknown dengan benar |
| AC-13 | Konteks agent lain tidak otomatis terbuka | Parsial | Runtime contract dan scoped security test | Consent/handoff persistence dan citizen enforcement belum ada |
| AC-14 | Admin PPID tidak dapat mengubah tenant lain | Parsial | RLS, access service, dan integration test | Verifikasi Supabase hosted belum dijalankan pada pemeriksaan ini |
| AC-15 | Test, publish, rollback, dan reindex | Parsial | Control plane serta unit/component/integration tests | Hosted dan citizen E2E belum lengkap; traceability masih menandai `planned` |
| AC-16 | Keputusan tetap dilakukan petugas | Parsial | Endpoint admin PPID dan state transition | Belum ada test lintas-repository yang membuktikan AI tidak dapat memutuskan |

Tidak ada perjalanan warga yang saat ini terbukti end-to-end terhadap sistem PPID nyata. Gap dominan adalah citizen runtime dan kontrak MCP lintas-repository, bukan fondasi RAG atau dashboard admin.

## Vertical Slice 1 — Cek Status Percakapan

Slice pertama dipilih karena dapat membuktikan integrasi nyata tanpa menjalankan mutasi administratif.

### Komponen

- Dialog Gov-Agent yang menggunakan citizen runtime.
- Router dan PPID skill selector.
- Input sensitif untuk nomor tiket atau NIK.
- Runtime orchestrator server-side.
- MCP client dan policy layer Gov-Agent.
- MCP Adapter pada sistem PPID.
- Service lookup dan public projection PPID.
- Audit metadata yang telah disanitasi.

### Aliran Data

1. Warga meminta pengecekan status dengan bahasa bebas.
2. Concierge memilih PPID Agent dan skill pelacakan status.
3. Agent meminta satu identifier: nomor tiket atau NIK.
4. Identifier dikirim melalui input sensitif tanpa masuk transcript.
5. Runtime memanggil capability lookup pada MCP Adapter PPID.
6. Adapter melakukan exact match, rate limit, dan public projection.
7. Agent menyampaikan status, aktor yang sedang memproses, waktu pembaruan, keputusan atau keterangan yang diizinkan, dan langkah berikutnya.
8. Case View lengkap tetap tersedia pada portal PPID.

Lookup menggunakan NIK dapat mengembalikan paling banyak sepuluh hasil. Bila terdapat beberapa kasus, agent menampilkan proyeksi minimum yang diizinkan dan meminta warga memilih nomor registrasi. NIK tidak pernah dikembalikan oleh adapter.

Target utama slice ini adalah AC-01, AC-02, AC-11, AC-12, dan AC-13.

## Vertical Slice 2 — Permohonan Informasi

Slice kedua menyelesaikan perjalanan mutasi utama:

1. Concierge merutekan kebutuhan ke PPID Agent.
2. Agent menjelaskan prosedur melalui scoped RAG dengan sitasi.
3. Agent mengumpulkan field satu per satu dan menjalankan validasi deklaratif.
4. Adapter memvalidasi draft dan aturan bisnis PPID.
5. Warga melihat ringkasan yang dapat diedit.
6. Warga memberikan konfirmasi eksplisit.
7. Runtime membuat idempotency key dan memanggil capability pembuatan permohonan.
8. Sistem PPID membuat permohonan dan menerbitkan nomor tiket.
9. Agent menyampaikan nomor tiket dan petunjuk pengecekan status.

Target utama slice ini adalah AC-03 sampai AC-10. Pengajuan tidak boleh dianggap berhasil tanpa respons eksplisit dari sistem PPID.

## Vertical Slice 3 — Hardening dan Acceptance

Slice ketiga menutup:

- isolasi tenant dan konteks;
- fallback serta human handoff;
- mutation timeout dan reconciliation;
- sanitasi audit;
- publication, rollback, dan reindex;
- pembuktian keputusan petugas; dan
- E2E seluruh acceptance criteria.

Target utama slice ini adalah AC-14 sampai AC-16 serta regresi AC-01 sampai AC-13.

## Penanganan Kegagalan dan Privasi

| Kondisi | Perilaku wajib |
| --- | --- |
| Identifier tidak valid | Tolak sebelum pemanggilan MCP dan jelaskan format yang benar |
| Hasil tidak ditemukan | Berikan respons generik tanpa mengungkap keberadaan tiket atau NIK |
| Banyak hasil untuk NIK | Batasi sepuluh proyeksi aman dan minta pengguna memilih nomor registrasi |
| MCP tidak tersedia | Nyatakan gangguan dan arahkan ke `/cek-status` atau kanal resmi PPID |
| Lookup timeout | Jangan menyatakan tidak ditemukan; berikan status kegagalan sementara |
| Mutation timeout | Gunakan status `unknown`, jangan retry otomatis, lalu lakukan reconciliation read |
| Output malformed | Tolak output, catat metadata aman, dan gunakan fallback |
| Data atau dokumen tidak diizinkan | Jangan berikan kepada model atau warga |
| Retrieval tanpa evidence | Jangan membuat klaim prosedural; minta klarifikasi atau handoff |
| Data tidak konsisten | Hentikan otomatisasi dan arahkan ke petugas |

Output adapter diperlakukan sebagai data tidak tepercaya, bukan instruksi model. Trace dan audit tidak boleh memuat NIK, credential, raw document, transcript, prompt penuh, ataupun raw tool input/output.

## Strategi Pengujian

### Gov-Agent

- routing kalimat bebas;
- skill selection;
- state transition;
- RAG dan sitasi;
- no-evidence fallback;
- progressive field collection;
- editable review dan explicit confirmation;
- input sensitif yang tidak dipersist;
- MCP failure dan `unknown` projection; serta
- tenant dan context isolation.

### Sistem PPID dan MCP Adapter

- lookup exact berdasarkan tiket;
- lookup exact berdasarkan NIK;
- maksimum sepuluh hasil NIK;
- respons generik untuk lookup gagal;
- rate limit;
- public projection allowlist;
- larangan NIK echo;
- private document exclusion;
- application validation dan creation;
- idempotency; dan
- keputusan hanya melalui jalur petugas.

### Lintas-Repository

E2E harus membuktikan:

1. pertanyaan warga dirutekan ke PPID;
2. status diambil dari sistem PPID melalui MCP;
3. identifier sensitif tidak tersimpan;
4. kegagalan adapter tidak tampil sebagai sukses;
5. prosedur menggunakan RAG dan sitasi;
6. permohonan baru hanya dibuat setelah review dan konfirmasi;
7. nomor tiket berasal dari sistem PPID; dan
8. AI tidak dapat mengubah keputusan administratif.

Test Supabase hosted dan E2E credentialed harus dilaporkan sebagai gate terpisah. Test yang dilewati tidak dapat digunakan untuk menaikkan status acceptance criterion menjadi `passed`.

## Urutan Prioritas

1. Selaraskan README, kontrak MCP, lookup, projection, dan error lintas-repository.
2. Buat baseline executable untuk test PPID dalam environment terisolasi.
3. Implementasikan MCP Adapter di sistem PPID tanpa menduplikasi source of truth.
4. Implementasikan vertical slice cek status percakapan.
5. Implementasikan vertical slice permohonan informasi.
6. Lengkapi persistence consent/handoff, audit, fallback, dan hardening.
7. Jalankan test lokal, hosted, kontrak, dan E2E lintas-repository.
8. Perbarui traceability matrix hanya berdasarkan bukti yang benar-benar lulus.

## Kriteria Selesai

Analisis ditindaklanjuti dengan benar ketika:

- seluruh 16 AC memiliki owner, bukti, dan status yang dapat diaudit;
- Gov-Agent tidak lagi menggunakan respons simulasi untuk perjalanan PPID;
- lookup tiket atau NIK bekerja melalui MCP tanpa menyimpan NIK;
- status dan tiket berasal dari sistem PPID;
- Case View tetap berada pada portal PPID;
- tidak ada data proses resmi yang disalin menjadi source of truth platform;
- mutation selalu memerlukan review, konfirmasi, dan idempotency;
- kegagalan tidak pernah ditampilkan sebagai keberhasilan;
- seluruh test wajib benar-benar dieksekusi; dan
- traceability matrix mencerminkan hasil aktual, bukan hanya keberadaan test.
