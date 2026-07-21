# Desain Implementasi End-to-End MVP Gov-Agent

## Ringkasan

Fase ini menyelesaikan MVP Gov-Agent PPID Kabupaten Bojonegoro berdasarkan 16 kriteria penerimaan di `README.md`. Fondasi Agent Management Platform yang sudah ada dipertahankan dan diperluas dengan runtime warga, akses publik PPID, consent, context handoff, Case View, tiga skill PPID, serta PPID reference MCP Adapter yang menjadi sumber kebenaran administratif untuk data uji.

Implementasi mengikuti model federatif. Platform pusat menyediakan invariant teknis, orkestrasi, isolasi, consent, audit minimum, dan pengalaman warga. Instansi menentukan skill, field, knowledge, access policy, capability, skenario wajib, serta status layanan. MCP Adapter instansi menerapkan autentikasi, otorisasi, aturan bisnis, proyeksi data, dan keputusan operasional terakhir. Petugas tetap menjadi pihak yang memproses serta mengambil keputusan administratif.

## Keputusan yang Dikunci

- Scope adalah MVP lengkap pada 16 kriteria penerimaan `README.md`, bukan pilot atau onboarding instansi kedua.
- MVP PPID memiliki tiga skill referensi: permohonan informasi, keberatan informasi, dan pelacakan status.
- Tiga skill tersebut adalah acceptance fixture repo, bukan aturan publication engine untuk semua instansi.
- Warga tidak perlu membuat akun.
- Access policy dikonfigurasi per instansi dan capability.
- PPID menetapkan daftar, permohonan, keberatan, dan status sebagai data publik melalui proyeksi yang dikendalikan adapter.
- Pencarian PPID dapat menggunakan nomor registrasi atau NIK.
- NIK hanya menjadi parameter pencarian, tidak ditampilkan kembali, dan tidak dicatat di audit atau trace.
- Platform meneruskan NIK secara transient dan tidak menyimpannya; MCP Adapter sebagai source of truth dapat menyimpan association internal sesuai kebijakan instansi agar exact lookup dapat dilakukan, tetapi tidak pernah memproyeksikannya kembali.
- Hanya dokumen yang secara eksplisit diberi `visibility: public` oleh adapter yang dapat ditampilkan.
- MVP memakai PPID reference MCP Adapter dengan data uji terisolasi, bukan sistem PPID produksi.
- Admin instansi dapat publish dan rollback mandiri.
- Readiness platform hanya memeriksa invariant teknis dan kewajiban yang dideklarasikan instansi.
- Runtime warga dan admin sandbox berbagi core orkestrasi domain-agnostic melalui port yang berbeda.
- Data resmi kasus selalu diambil melalui MCP Adapter; platform tidak menjadi sumber kebenaran administratif.
- UI mengikuti prinsip dan token `atlassian.design.md` tanpa menyalin identitas merek Atlassian.

## Kondisi Repo Saat Ini

Fondasi yang sudah tersedia meliputi:

- Supabase Auth untuk pengelola platform dan admin instansi;
- tenancy dan RLS;
- agent/skill builder dan immutable published snapshot;
- knowledge source, worker, vector retrieval, dan RAG terisolasi;
- MCP connection, discovery, mapping, policy, dan credential encryption;
- PPID reference adapter dengan validasi draft, pembuatan permohonan uji, dan status uji;
- grounded admin sandbox;
- publication, rollback, audit, dan system health; serta
- portal warga dan dialog Gov-Agent yang saat ini masih berupa simulasi keyword.

Gap utama adalah runtime warga nyata, model session/consent/handoff/case, akses publik PPID, Case View, keberatan, public document contract, runtime audit, dan pengujian end-to-end terhadap seluruh acceptance criteria.

Baseline lokal juga belum sepenuhnya hijau:

- lint salah mengklasifikasikan helper `useNoEmailInvitationBridge` sebagai React Hook; dan
- retry test pada publish checklist bersifat order/load-sensitive.

Keduanya harus diselesaikan sebelum feature work dimulai. Konfigurasi seed Supabase juga harus diselaraskan karena `supabase/config.toml` mengaktifkan seed yang belum tersedia.

## Scope

### Termasuk

- free-text Concierge routing dan klarifikasi;
- handoff minimum dengan consent;
- runtime published agent yang domain-agnostic;
- tiga skill PPID referensi;
- jawaban prosedural berbasis RAG dengan sitasi;
- progressive field collection dan validasi;
- editable review dan explicit confirmation;
- permohonan informasi melalui MCP;
- keberatan informasi melalui MCP;
- public listing, pencarian nomor registrasi/NIK, dan Case View;
- timeline dan public document;
- access policy generik;
- session, consent, handoff, case reference, dan runtime events;
- readiness federatif, publication mandiri, dan rollback compatibility;
- monitoring, failure handling, accessibility, dan mobile behavior;
- traceability terhadap 16 acceptance criteria; serta
- CI lokal wajib dan gate hosted/credentialed yang eksplisit.

### Di Luar Scope

- integrasi ke sistem PPID produksi;
- pilot dengan warga nyata;
- onboarding instansi kedua sebagai fitur produk;
- workflow visual generik;
- marketplace agent;
- omnichannel;
- analytics prediktif;
- keputusan administratif oleh AI;
- akses langsung AI atau platform ke database internal instansi;
- kebijakan akses tunggal yang dipaksakan kepada seluruh instansi; dan
- dark mode baru untuk pengalaman warga.

## Arsitektur

```mermaid
flowchart TB
    Citizen[Warga] --> Portal[Portal dan Citizen Runtime Adapter]
    Portal --> Core[Shared Runtime Core]
    Sandbox[Admin Sandbox Adapter] --> Core

    Core --> Registry[Published Agent Registry]
    Core --> RAG[Scoped RAG Retrieval]
    Core --> Policy[Access, Consent, dan Tool Policy]
    Core --> MCP[MCP Gateway]
    Core --> RuntimeStore[Private Runtime Store]

    MCP --> PPID[PPID Reference MCP Adapter]
    PPID --> PpidStore[Isolated PPID Test Store]

    Admin[Admin Instansi] --> Workspace[Agent Management Workspace]
    Workspace --> Registry
    Workspace --> RAG
    Workspace --> MCP
```

### Shared Runtime Core

Shared Runtime Core adalah state machine murni yang tidak bergantung pada React, Supabase, PPID, atau aktor admin. Core menerima port untuk:

- memuat published agent snapshot;
- menemukan agent yang tersedia;
- menjalankan model dengan output terstruktur;
- mengambil knowledge;
- mengotorisasi dan memanggil mapped tool;
- menyimpan serta memuat runtime state;
- mencatat consent dan handoff;
- mencatat runtime event; dan
- menghasilkan waktu serta identifier.

State generik:

```text
discovering
→ clarifying
→ handoff_pending
→ collecting
→ reviewing
→ confirmation_pending
→ executing
→ case_created | completed | failed | human_handoff
```

Transisi hanya boleh terjadi melalui command yang tervalidasi. Model dapat mengusulkan agent, skill, field, atau tool, tetapi policy dan state machine menentukan apakah usulan dapat dijalankan.

### Concierge

Concierge:

- memahami kebutuhan awal;
- meminta klarifikasi;
- memilih published agent yang tersedia;
- menjelaskan instansi tujuan;
- menyusun context handoff minimum; dan
- meminta consent sebelum perpindahan konteks.

Concierge tidak memiliki mapped mutation tool dan tidak dapat membuat atau mengubah transaksi instansi.

### Institution Agent Runtime

Institution Agent Runtime memuat versi aktif saja. Ia menjalankan:

- skill selection;
- scoped retrieval;
- progressive field collection;
- declarative validation;
- access policy;
- review dan confirmation;
- mapped MCP capability;
- fallback; dan
- human handoff.

Perilaku tersebut berasal dari published snapshot, bukan conditional khusus PPID di platform.

### Admin Sandbox Adapter

Sandbox tetap dapat menjalankan draft atau active version dan menampilkan retrieval/tool trace lengkap yang telah disanitasi. Ia memakai shared core untuk klasifikasi, retrieval, policy, dan confirmation semantics, tetapi menggunakan port admin yang mewajibkan membership instansi aktif.

### Citizen Runtime Adapter

Citizen adapter:

- hanya memuat active version;
- menggunakan session capability anonim;
- tidak mengekspos retrieval atau tool trace internal;
- hanya mengembalikan sitasi dan hasil yang aman;
- menerapkan rate limit serta batas input; dan
- tidak menerima actor admin atau draft target dari browser.

### PPID Reference MCP Adapter

Adapter adalah sumber kebenaran untuk nomor registrasi, permohonan, keberatan, status, keputusan, timeline, public document, dan tanda bukti data uji. Platform dan model tidak membaca file repository adapter secara langsung.

Adapter menyediakan capability referensi untuk:

- validasi draft permohonan;
- membuat permohonan;
- validasi eligibility keberatan;
- membuat keberatan;
- mengambil daftar publik secara paginated;
- mencari kasus dengan nomor registrasi atau NIK;
- mengambil detail dan timeline publik;
- membuat upload intent atau menerima staged document reference;
- menyelesaikan penerimaan staged document; dan
- mengambil status untuk reconciliation hasil mutasi yang tidak pasti.

Tool mutasi menerima idempotency key. Tool read tidak mengembalikan NIK. Dokumen hanya masuk proyeksi publik bila metadata adapter menetapkan `visibility: public`.

## Pembagian Kewenangan Federatif

| Tanggung jawab | Platform | Admin instansi | MCP Adapter | Petugas |
| --- | --- | --- | --- | --- |
| Invariant teknis | Menetapkan | Mengikuti | Mengikuti kontrak | — |
| Skill dan field | Menyediakan schema | Menentukan | Memvalidasi saat tindakan | — |
| Knowledge wajib | Memproses dan mengisolasi | Menentukan sumber | Dapat menyuplai sumber | Menjaga akurasi |
| Capability wajib | Memetakan dan membatasi | Menentukan | Menyediakan dan mencabut | — |
| Access policy | Memvalidasi schema | Menentukan policy | Mengotorisasi dan memproyeksikan | — |
| Aturan bisnis | Tidak menentukan | Mengonfigurasi metadata | Menegakkan | Menjalankan proses |
| Keputusan administratif | Tidak | Tidak oleh AI | Tidak | Menetapkan |
| Publication | Memastikan technical readiness | Publish/rollback mandiri | Menyediakan readiness teknis | — |

## Published Configuration

Agent Snapshot v2 menambahkan konfigurasi generik berikut sambil mempertahankan pembacaan snapshot v1:

- intent examples per skill;
- output schema;
- fallback dan human-handoff policy;
- access policy per operation;
- public projection allowlist;
- field sensitivity classification;
- document policy;
- required atau optional resource declaration;
- confirmation policy; dan
- runtime scenario assertions.

Snapshot tidak membawa credential, endpoint secret, document content, vector, case data, atau nilai NIK warga. Nama lookup key `nik` boleh ada sebagai konfigurasi policy.

### Access Policy

Mode generik:

- `public`;
- `case_token`;
- `identity_verification`;
- `authenticated`; dan
- `staff_handoff`.

Policy minimal mendefinisikan:

- operation;
- mode;
- accepted lookup keys;
- field sensitivity;
- public projection;
- document visibility rule;
- consent purpose;
- fallback; dan
- optional adapter policy reference.

Platform memvalidasi bentuk dan keamanan default. Adapter tetap menentukan hasil akhir berdasarkan policy dan keadaan sistem instansi.

Policy yang hilang, tidak dikenali, atau gagal divalidasi menggunakan safe default `staff_handoff`. Platform tidak boleh menebak bahwa data atau capability bersifat publik.

### PPID Access Policy Fixture

PPID fixture menggunakan:

```text
operation: case.lookup
mode: public
lookupKeys: [registration_number, nik]
documentVisibility: adapter_explicit
```

Proyeksi publik:

- nomor registrasi;
- tanggal permohonan;
- nama pemohon;
- informasi yang dimohon;
- kegunaan atau tujuan;
- tanggal pengiriman;
- waktu layanan;
- keputusan;
- keterangan;
- lampiran publik;
- tanda bukti penerimaan; dan
- timeline proses.

NIK tidak termasuk proyeksi.

## Model Data Runtime

Runtime data disimpan pada schema `private` yang tidak diekspos melalui Supabase Data API dan tidak diberikan kepada `anon` atau `authenticated`. Browser tidak mengakses runtime table secara langsung. Server memverifikasi session capability sebelum setiap operasi.

### `citizen_sessions`

Menyimpan:

- session id;
- hash capability;
- current state;
- bahasa;
- active agent, version, dan skill;
- last activity;
- expiry; dan
- encrypted structured context reference.

Capability acak dikirim lewat cookie `HttpOnly`, `Secure`, dan `SameSite=Lax`. Nilai capability tidak disimpan dalam plaintext.

### `conversation_messages`

Pesan disimpan terenkripsi, hanya dapat dibaca server, dan memiliki TTL 24 jam sejak aktivitas terakhir. Pesan bukan audit event dan tidak ikut handoff secara otomatis.

### `consent_records`

Append-only record berisi:

- session pseudonym;
- purpose;
- target institution, agent, version, dan skill;
- daftar field yang disetujui;
- policy version;
- waktu; dan
- result.

### `context_handoffs`

Menyimpan ringkasan kebutuhan, confirmed relevant fields, destination, case reference bila ada, dan consent reference. Full transcript tidak disalin.

### `case_references`

Menyimpan opaque platform reference, institution, agent/version, skill, external case reference, access mode, dan timestamp. Tabel tidak menyimpan status, keputusan, timeline, NIK, atau document content resmi.

### `runtime_events`

Append-only metadata untuk routing, skill selection, retrieval outcome, consent, tool decision, MCP result, fallback, denial, dan handoff. Event tidak menyimpan prompt penuh, NIK, credential, document, transcript, atau raw tool payload.

Management `audit_events` tetap terpisah karena aktor, retensi, dan sensitivity boundary berbeda. UI dapat mengagregasikan keduanya tanpa menggabungkan storage model.

### Retention Policy MVP

- citizen session, message, dan encrypted structured context: 24 jam sejak aktivitas terakhir;
- staged document: dihapus segera setelah acknowledgment adapter, atau paling lambat satu jam setelah upload yang tidak selesai;
- handoff context tanpa kasus: mengikuti session TTL 24 jam;
- handoff context dengan kasus: 30 hari sejak aktivitas kasus terakhir;
- consent record, case reference, dan runtime event: 365 hari; dan
- management audit: mempertahankan perilaku yang sudah ada tanpa menambahkan automatic deletion pada fase ini.

Instansi dapat memilih masa yang lebih pendek melalui konfigurasi. Perpanjangan di atas default MVP memerlukan perubahan platform retention policy yang tercatat dan tidak dapat dilakukan hanya melalui prompt agent.

## Alur Runtime PPID

### Routing dan Handoff

1. Warga mengirim kalimat bebas.
2. Concierge menghasilkan structured agent decision dan confidence.
3. Jika ambigu, Concierge meminta satu klarifikasi pada satu waktu.
4. Jika PPID dipilih, portal menampilkan instansi tujuan dan data yang akan dibagikan.
5. Warga memberikan consent.
6. Platform membuat context handoff minimum.
7. PPID Agent memilih skill dari published configuration.

### Permohonan Informasi

1. Agent menjelaskan prosedur melalui scoped RAG dengan sitasi.
2. Agent mengumpulkan field satu per satu dan menjelaskan tujuan field sensitif.
3. Platform menjalankan validasi deklaratif.
4. Adapter memvalidasi draft dan aturan bisnis.
5. Portal menampilkan ringkasan yang dapat diedit.
6. Warga memberikan confirmation eksplisit.
7. Runtime membuat idempotency key dan memanggil create capability.
8. Adapter mengembalikan hasil eksplisit dan nomor registrasi.
9. Platform menyimpan case reference minimum.
10. Portal menampilkan nomor registrasi dan Case View dari adapter.

### Keberatan Informasi

1. Agent meminta nomor permohonan, alasan, kronologi, dan dokumen pendukung.
2. Adapter memeriksa kasus dan eligibility keberatan.
3. Dokumen masuk langsung ke lingkungan adapter melalui adapter-issued upload intent. Encrypted platform staging hanya boleh digunakan bila capability adapter secara eksplisit mengizinkannya; staged file wajib dihapus setelah acknowledgment dan memiliki TTL maksimum satu jam.
4. Portal menampilkan editable review.
5. Warga memberikan confirmation eksplisit.
6. Adapter membuat keberatan secara idempotent dan mengembalikan nomor resmi.
7. Petugas tetap menentukan hasil administratif.

### Daftar Publik, Pencarian, dan Case View

1. Warga dapat meminta daftar permohonan atau keberatan yang paginated.
2. Warga dapat mencari menggunakan nomor registrasi atau NIK.
3. NIK diteruskan secara transient ke adapter dan tidak disimpan di log.
   Bila pola NIK dikirim melalui composer percakapan, runtime tidak mempersist pesan itu dan mengarahkan warga ke input lookup sensitif yang mengirim nilainya langsung ke adapter.
4. Adapter mengembalikan public projection.
5. Warga memilih hasil dan membuka Case View.
6. Setiap refresh status mengambil data terbaru melalui adapter.

Public listing menggunakan cursor pagination dengan maksimum 50 item per halaman. Lookup NIK hanya menerima exact normalized value dan membatasi jumlah hasil per response. Citizen runtime menerapkan rate limit berbasis session capability dan network fingerprint berupa HMAC harian dari metadata request; alamat IP mentah tidak disimpan setelah request selesai. Fingerprint kedaluwarsa dalam 24 jam dan rate-limit event tidak memuat lookup value.

Case View menampilkan status, aktor, tindakan berikutnya, detail publik, timeline, serta dokumen yang ditandai publik. Status live tidak berasal dari RAG. RAG hanya digunakan untuk penjelasan prosedural yang membutuhkan sumber knowledge resmi.

## Readiness Federatif

Readiness dibagi menjadi technical hard blocker, institution-declared requirement, adapter enforcement, dan advisory warning.

### Technical Hard Blocker

- snapshot lolos schema dan compatibility check;
- seluruh reference berada pada tenant yang sama;
- tidak ada secret pada snapshot;
- resource yang ditandai wajib oleh instansi dapat di-resolve;
- required knowledge aktif, ready, dan memiliki active revision;
- required tool aktif, terpetakan, dan menggunakan discovery terbaru;
- required connection sehat;
- mutation memiliki confirmation policy;
- access policy dan public projection valid;
- required scenario instansi lulus pada draft terbaru; dan
- optimistic lock masih cocok.

Platform tidak memeriksa jumlah atau nama skill, isi SOP, required business field, status domain, atau kelayakan administratif.

### Advisory Warning

- optional resource tidak tersedia;
- optional scenario belum dijalankan;
- retrieval coverage rendah;
- health check mulai stale; dan
- fallback atau incident contact yang tidak ditandai wajib belum lengkap.

Warning tidak memblokir publish. Admin harus mengakui warning dan acknowledgment dicatat dalam audit.

### Publication

Server menjalankan ulang checks setelah confirmation. Snapshot immutable, version number, active pointer, readiness digest, dan audit event dibuat dalam satu transaksi. Concurrent atau stale publish ditolak.

### Rollback

Sebelum rollback, platform memeriksa kompatibilitas teknis snapshot lama dengan current knowledge, tool discovery, connection, dan access-policy schema. Rollback tidak menilai ulang SOP atau aturan bisnis. Snapshot dengan dependency wajib yang sudah hilang tidak dapat diaktifkan.

### Kill Switch

- platform dapat menonaktifkan agent atau koneksi karena insiden keamanan/teknis;
- instansi dapat menonaktifkan agent dan capability miliknya; dan
- adapter dapat mencabut capability.

Penonaktifan tidak menghapus version, consent, case reference, atau audit.

## Audit dan Privacy

Management audit mencatat configuration change, publish, rollback, readiness, warning acknowledgment, discovery, knowledge lifecycle, dan kill switch.

Runtime events mencatat:

- active agent version;
- routing dan selected skill;
- consent dan handoff reference;
- retrieval success/no-evidence tanpa chunk content;
- mapped capability;
- policy decision;
- MCP result: success, failure, action_required, atau unknown;
- fallback dan human handoff; dan
- latency serta correlation id.

Sanitasi wajib menghapus NIK, email, token, credential, raw document, transcript, prompt, tool input/output sensitif, dan internal error detail. Audit append-only dan tenant-scoped.

## Failure Handling

| Kondisi | Perilaku |
| --- | --- |
| Intent ambigu | Minta klarifikasi; jangan handoff otomatis. |
| RAG kosong atau konflik | Jangan membuat klaim prosedural; minta klarifikasi atau human handoff. |
| Adapter tidak tersedia | Tampilkan gangguan serta kanal resmi alternatif. |
| Mutation timeout | Tandai `unknown`; jangan retry otomatis. |
| Hasil mutation tidak pasti | Jalankan reconciliation read capability dengan idempotency/correlation reference. |
| Field tidak valid | Kembali ke field terkait tanpa menghapus field lain. |
| Dokumen ditolak | Tampilkan format/size policy aman dari adapter. |
| Capability berubah | Blokir penggunaan sampai discovery, mapping, dan test diperbarui. |
| Tool di luar mapping | Tolak sebelum jaringan dan catat runtime event. |
| Data tidak konsisten | Hentikan otomatisasi dan handoff petugas. |
| Public document tanpa flag | Jangan tampilkan atau proxy dokumen tersebut. |
| Session kedaluwarsa | Hapus context sementara dan mulai session baru. |

## Desain Antarmuka Mengikuti `atlassian.design.md`

Atlassian reference digunakan sebagai prinsip visual dan token semantik, bukan sebagai identitas merek.

### Token

- canvas: `#ffffff`;
- ink: `#101214`;
- supporting text: `#505258` dan `#63666b`;
- heading/dark emphasis: `#1c2b42`;
- primary, link, selected border, dan focus: `#1868db`;
- hover/pressed primary: `#1558bc`;
- hairline: `#dddee1`;
- strong input border: `#b7b9be`;
- selected surface: `#e9f2fe`;
- danger: `#ae2e24`;
- warning: `#c75300`; dan
- success menggunakan semantic green dengan teks/ikon yang tetap terbaca.

Warna tidak menjadi satu-satunya pembeda status. Setiap status memiliki label, ikon, dan teks tindakan.

### Typography

Charlie tidak digunakan karena proprietary. Inter menjadi font utama:

- heading: Inter 500;
- body dan label: Inter 400;
- emphasis: Inter 500; dan
- hierarchy dibentuk terutama melalui ukuran serta spacing, bukan bold berlebihan.

### Shape dan Elevation

- button, chip, dan badge interaktif dapat memakai pill radius;
- content card memakai radius `20px`;
- form field memakai radius `3–4px`;
- avatar memakai circle;
- card memakai hairline border dan surface contrast;
- shadow hanya untuk overlay yang benar-benar memerlukan elevation; dan
- content card tidak boleh berbentuk pill.

### Layout

- centered content frame maksimal sekitar `1168px`;
- major section rhythm `64px`;
- card padding `32px` desktop dan `20–24px` mobile;
- sibling gap `24px`;
- micro gap `8px`;
- satu primary action pada setiap stage; dan
- secondary action memakai white surface dengan strong hairline.

### Citizen Conversation

- agent dan instansi aktif selalu terlihat;
- progress state ditampilkan dengan bahasa warga;
- satu pertanyaan utama dan satu primary action per tahap;
- citation tampil dekat klaim prosedural;
- confirmation memiliki ringkasan terstruktur, tombol edit, dan satu primary submit;
- error tampil inline serta diumumkan melalui live region; dan
- composer tetap dapat digunakan pada mobile tanpa horizontal overflow.

### Case View dan Timeline

Case View menggunakan white card, `20px` radius, hairline border, dan hierarchy melalui heading serta spacing. Timeline mengikuti referensi pengguna:

- vertical sequence;
- status icon berbentuk circle;
- label kejadian;
- waktu WIB;
- optional description;
- public document link; dan
- current/complete state dibedakan dengan ikon, label, serta warna.

Nomor registrasi dan next action mendapat visual priority. Keputusan atau gangguan tidak hanya dibedakan melalui merah/hijau.

### Accessibility dan Responsive Behavior

- minimum touch target `44px`;
- focus indicator memakai `#1868db` dengan contrast yang jelas;
- semua field memiliki visible label dan error association;
- dialog memiliki focus trap, Escape behavior, dan focus restoration;
- heading order konsisten;
- status diumumkan melalui text dan live region;
- loading tidak menghapus context sebelumnya;
- motion menghormati `prefers-reduced-motion`; dan
- desktop serta mobile harus lulus automated axe checks dan keyboard journey.

## Pengujian

### Unit

- runtime state transition;
- classification/result schema;
- access policy;
- public projection;
- session capability hashing;
- consent construction;
- handoff minimization;
- field validation;
- readiness dan warning;
- idempotency serta reconciliation;
- sanitasi NIK/secret; dan
- snapshot v1/v2 compatibility.

### Component

- routing clarification;
- agent handoff consent;
- progressive field form;
- editable review;
- confirmation;
- RAG citation;
- public list/filter;
- Case View dan timeline;
- attachment state;
- failure/unknown state;
- focus management;
- keyboard flow; dan
- mobile overflow.

### Contract

- PPID adapter handshake dan discovery;
- application validation/create/idempotency;
- objection validation/create/idempotency;
- public list pagination;
- lookup by registration/NIK tanpa NIK echo;
- public document classification;
- timeline/detail;
- mutation timeout/unknown/reconciliation;
- Ollama structured output;
- knowledge worker; dan
- sandbox/citizen shared-runtime parity.

### Hosted Integration

- migration contract;
- private runtime table exposure;
- capability verification;
- consent append-only;
- runtime event immutability;
- tenant isolation;
- cross-agent knowledge isolation;
- publication transaction;
- rollback compatibility; dan
- retention cleanup.

### End-to-End

Playwright desktop dan mobile membuktikan:

1. free-text diarahkan ke PPID Agent;
2. PPID Agent memilih skill tepat;
3. prosedur menggunakan RAG PPID;
4. jawaban menunjukkan sumber;
5. no-evidence tidak menghasilkan klaim;
6. knowledge tenant lain tidak bocor;
7. field dikumpulkan dan divalidasi bertahap;
8. review dan confirmation terjadi sebelum submit;
9. submit memakai MCP;
10. nomor berasal dari adapter;
11. status diambil melalui MCP;
12. adapter failure tidak tampil sukses;
13. context agent lain tidak otomatis dibuka;
14. admin PPID tidak dapat mengubah agent lain;
15. test/publish/rollback/reindex berfungsi; dan
16. AI tidak mengambil keputusan administratif.

E2E tambahan mencakup keberatan, public listing, lookup NIK, public document, timeline, warning acknowledgment, kill switch, accessibility, dan mobile behavior.

## Urutan Implementasi

### Fase 0 — Baseline

1. Perbaiki lint helper invitation.
2. Stabilkan retry publication test dan jalankan focused test berulang.
3. Selaraskan Supabase seed configuration.
4. Jalankan local verification dua kali berturut-turut.

### Fase 1 — Kontrak Bersama

1. Definisikan Snapshot v2.
2. Definisikan runtime state dan command/result.
3. Definisikan access policy, privacy classification, dan consent.
4. Definisikan PPID adapter contract.
5. Definisikan runtime persistence dan event contract.
6. Buat traceability matrix acceptance criteria.

### Fase 2 — Parallel Foundation

Tiga track dapat berjalan paralel setelah kontrak dikunci:

- Track A: migration, private runtime storage, capability, consent, RLS, dan retention;
- Track B: PPID adapter, repository, tools, public projection, objection, dan documents;
- Track C: shared runtime core, state machine, sandbox adapter, dan citizen adapter.

Citizen UI dimulai saat salah satu slot tersedia dengan contract fixtures, tanpa mengubah core contract secara sepihak.

Koordinator menjadi satu-satunya pemilik perubahan pada agent shared schema, generated database types, package manifest, dan integration join files.

### Fase 3 — Vertical Slices

1. Routing dan RAG citation.
2. Permohonan sampai nomor registrasi.
3. Public list, lookup, dan Case View.
4. Keberatan dan attachment.
5. Failure recovery dan human handoff.

### Fase 4 — Control Plane dan Operasi

1. Readiness federatif.
2. Warning acknowledgment.
3. Rollback compatibility.
4. Kill switch.
5. Runtime event explorer.
6. Monitoring dan runbook.

### Fase 5 — Verification

```text
typecheck + lint + unit + build
→ hosted Supabase integration
→ Ollama / worker / PPID adapter contracts
→ sandbox dan citizen runtime contracts
→ Playwright desktop/mobile
→ Supabase security/performance advisors
```

Local gate bersifat wajib pada setiap perubahan. Hosted dan credentialed gate dijalankan manual atau terjadwal dan tidak dianggap lulus bila hanya di-skip.

## Parallel Work Boundaries

| Track | Area eksklusif utama | Bergantung pada |
| --- | --- | --- |
| Baseline | lint/test/config yang telah teridentifikasi | Tidak ada |
| Data & Security | `supabase/`, runtime persistence | Kontrak runtime |
| PPID Adapter | `adapters/ppid/`, adapter contract tests | Kontrak adapter |
| Runtime Core | `lib/runtime/`, adaptasi `lib/sandbox/` | Snapshot dan runtime contract |
| Citizen UI | citizen routes/components/styles | Runtime public interface |
| Quality | fixtures, CI, acceptance suites | Output tiap vertical slice |

Track tidak boleh mengedit migration, generated types, shared schema, atau package manifest secara bersamaan. Setiap merge melewati focused tests; integration join melewati full local gate.

## Kriteria Selesai

Fase selesai ketika:

- seluruh 16 acceptance criteria memiliki test dan lulus;
- tiga skill PPID fixture berfungsi end-to-end tanpa menjadi platform hardcode;
- data resmi selalu berasal dari reference adapter;
- access policy dapat berbeda antarinstansi;
- NIK tidak muncul pada projection, log, trace, atau audit;
- hanya dokumen berflag publik yang tampil;
- mutation selalu memerlukan confirmation dan idempotency;
- timeout atau ambiguous result tidak tampil sukses;
- publication mandiri tetap dibatasi technical readiness federatif;
- rollback tidak mengaktifkan snapshot yang tidak kompatibel;
- UI mengikuti `atlassian.design.md`, mobile, keyboard, dan accessibility requirements;
- baseline lokal, hosted integration, contracts, E2E, serta advisors lulus; dan
- petugas tetap menjadi pengambil keputusan administratif.

## Referensi

- `README.md`
- `atlassian.design.md`
- `docs/superpowers/specs/2026-07-19-agent-management-platform-design.md`
- `docs/operations/agent-management-local.md`
- `lib/sandbox/orchestrator.ts`
- `lib/publication/checks.ts`
- `lib/publication/service.ts`
- `adapters/ppid/`
