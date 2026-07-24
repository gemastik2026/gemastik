# Desain Evaluasi dan Optimasi Skill Agent dengan AI

## Ringkasan

Agent Skill Studio saat ini telah mendukung pembuatan Skill secara manual dan
dengan AI, impor/ekspor paket, validasi, serta revisi immutable. Perubahan ini
menambahkan siklus evaluasi lengkap seperti pola pada `skills-reference`:

1. menyusun eval set dan assertion dengan AI;
2. menjalankan benchmark dengan dan tanpa Skill atau terhadap revisi terbaik;
3. menilai hasil secara kuantitatif dan kualitatif;
4. menghasilkan serta menguji kandidat perbaikan secara otomatis;
5. mengoptimalkan pemicu melalui frontmatter `description`; dan
6. mempromosikan kandidat terpilih sebagai revisi Skill baru.

Evaluasi dijalankan oleh modul khusus di AI Plane. Script dalam paket Skill
boleh berjalan hanya di sandbox tertutup. Agent evaluasi dapat memakai MCP yang
dipetakan ke Agent, tetapi setiap operasi mutasi memerlukan konfirmasi Admin
Instansi. Seluruh prompt, output, transcript, skor, dan kandidat yang tidak
dipromosikan bersifat sementara. Platform hanya menyimpan revisi Skill yang
dipromosikan dan audit keamanan minimal.

## Kondisi Saat Ini

Platform web menggunakan Next.js, React, Supabase, dan Agent Skill Studio.
Paket Skill disimpan sebagai revisi immutable dengan file di Supabase Storage.
AI Plane saat ini berupa layanan FastAPI yang menyediakan model lokal,
LightRAG, admission control, request signing, nonce protection, dan idempotency
ledger. MCP runtime serta credential MCP tetap dimiliki Platform.

Agent Skill Studio sudah menyediakan:

- editor `SKILL.md` beserta `scripts/`, `references/`, dan `assets/`;
- pembuatan dan perbaikan Skill dengan AI;
- impor, validasi, penyimpanan, revisi, serta ekspor paket;
- optimistic locking; dan
- guard Admin Instansi serta isolasi tenant.

Keterbatasan yang diselesaikan oleh desain ini:

- belum ada eval set terstruktur;
- belum ada eksekusi dengan baseline;
- belum ada AI grader, blind review, atau analisis variance;
- belum ada eksperimen kandidat otomatis;
- belum ada optimasi trigger/description berbasis held-out test; dan
- script paket belum dapat dijalankan secara aman untuk evaluasi.

## Keputusan yang Dikunci

- Fitur mencakup siklus evaluasi dan optimasi lengkap.
- Evaluator berada dalam deployment AI Plane, tetapi terpisah dari
  `lightrag-adapter` agar memiliki failure boundary dan resource quota sendiri.
- Script berjalan di sandbox tertutup tanpa network, secret, host mount,
  device, Docker socket, atau Linux capability.
- Akses keluar selama evaluasi hanya melalui tool MCP yang dipetakan ke Agent.
- Tool baca dapat berjalan langsung sesuai policy Agent.
- Tool mutasi berhenti sampai Admin Instansi menyetujui atau menolaknya.
- Baseline bersifat adaptif:
  - Skill baru dibandingkan dengan Agent tanpa Skill;
  - iterasi berikutnya dibandingkan dengan revisi terbaik sebelumnya.
- AI boleh membuat dan menguji beberapa kandidat secara otomatis di workspace
  sementara.
- Hanya Admin Instansi yang boleh mempromosikan kandidat menjadi revisi aktif.
- Prompt, input, output, transcript, skor, statistik, dan kandidat yang tidak
  dipromosikan tidak disimpan secara permanen.
- Audit permanen hanya mencatat aktor, waktu, aksi, ID revisi, nama tool MCP,
  serta keputusan konfirmasi atau promosi. Audit tidak menyimpan argument,
  hasil, prompt, output, atau skor.
- UI tidak menampilkan peringatan khusus bahwa sesi tidak dapat dilanjutkan
  setelah timeout atau restart AI Plane.
- Tidak ada autosave atau auto-promotion untuk hasil evaluasi.

## Tujuan

1. Memungkinkan Admin Instansi menilai apakah Skill benar-benar meningkatkan
   kualitas Agent dibanding baseline.
2. Menggabungkan human review dengan assertion objektif, evidence, dan analisis
   variance.
3. Membantu admin memperbaiki Skill dan trigger tanpa langsung mengubah revisi
   aktif.
4. Menjalankan script paket tanpa memberi akses langsung ke host, network, atau
   secret.
5. Memungkinkan evaluasi realistis menggunakan MCP Agent dengan perlindungan
   eksplisit untuk efek samping.
6. Menjaga evaluasi tetap tenant-scoped, auditable, dan tidak meninggalkan data
   sensitif setelah sesi berakhir.
7. Menghindari degradasi query dan ingestion produksi akibat beban benchmark.

## Di Luar Lingkup

- Riwayat benchmark permanen.
- Resume sesi setelah state sementara tidak tersedia.
- Evaluasi terjadwal atau tanpa Admin Instansi aktif.
- Capability grants untuk network, secret, host resource, atau device.
- Promosi kandidat secara otomatis berdasarkan skor.
- Runtime atau binary di luar allowlist image evaluator.
- Marketplace Skill, berbagi eval suite, dan kolaborasi real-time.
- Penyimpanan reasoning internal model.
- Penyimpanan argument atau hasil MCP dalam audit permanen.

## Arsitektur

```mermaid
flowchart LR
    A[Admin Instansi] --> W[Platform Web]
    W -->|signed session request| E[AI Plane Skill Evaluator]
    E --> Q[Evaluation admission queue]
    Q --> C[Session coordinator]
    C --> G[Candidate generator and optimizer]
    C --> R[Production Agent evaluation endpoint]
    R --> M[Platform MCP Runtime]
    M -->|mutation confirmation event| W
    R -->|script call| S[Closed script sandbox]
    C --> D[AI grader and analyzer]
    C --> T[(Memory and tmpfs)]
    W -->|manual promotion| P[Immutable Skill revision service]
    P --> DB[(Supabase database and Storage)]
    W --> AU[(Minimal platform audit)]
```

### Failure boundary

Deployment AI Plane menambahkan proses atau service `skill-evaluator`. Evaluator
tidak dimasukkan ke proses `lightrag-adapter`. Keduanya boleh memakai endpoint
model lokal yang sama, tetapi evaluator memiliki:

- semaphore dan admission queue terpisah;
- batas CPU, memori, PID, dan concurrency;
- health/readiness state sendiri;
- workspace `tmpfs` sendiri; dan
- shutdown serta cleanup lifecycle sendiri.

Query produksi selalu mendapat prioritas terhadap evaluasi. Kegagalan evaluator
tidak boleh mengubah readiness query/knowledge selama dependency bersama masih
sehat.

Admission lintas proses memakai lease coordinator bersama di Postgres AI Plane.
Query dapat memperoleh lease prioritas, sedangkan evaluator hanya memperoleh
lease model baru bila tidak ada query aktif atau menunggu. Query yang datang
tidak menghentikan model call evaluasi yang sudah berjalan, tetapi mencegah
evaluator memulai model call berikutnya sampai antrean query kosong. Default
deployment hanya mengizinkan satu sesi evaluasi aktif dan maksimal dua run
independen di dalam sesi tersebut.

### Komponen Platform

#### Skill Evaluation UI

Tab **Evaluasi** di Skill Studio menangani:

- penyusunan dan persetujuan eval set;
- progres benchmark;
- konfirmasi mutasi MCP;
- review output dan evidence;
- feedback admin;
- perbandingan kandidat;
- optimasi description; dan
- promosi kandidat.

#### Evaluation control service

Service server-side Platform:

- memverifikasi sesi dan peran Admin Instansi;
- menyelesaikan `institution_id`, Agent, revisi Skill, dan konfigurasi MCP dari
  server;
- membuat request evaluasi bertanda tangan;
- memproksi event stream tanpa menyimpan payload;
- meneruskan keputusan konfirmasi; dan
- mengoordinasikan promosi melalui revision service yang sudah ada.

#### Production Agent evaluation endpoint

Endpoint internal menjalankan satu turn melalui workflow Agent produksi yang
sama, dengan perbedaan terbatas:

- menerima manifest Skill sementara yang telah divalidasi;
- dapat menjalankan konfigurasi `without_skill`;
- mengekspos tool script yang diteruskan ke sandbox AI Plane; dan
- mengembalikan status `confirmation_required` sebelum mutasi MCP.

Endpoint ini tidak dapat dipanggil browser dan tidak menyimpan percakapan.

#### MCP confirmation bridge

Credential MCP tetap berada di Platform. Evaluator hanya mengirim permintaan
tool melalui callback terbatas. Operasi mutasi menghasilkan event konfirmasi
dan tidak dieksekusi sebelum keputusan admin diterima.

### Komponen AI Plane

#### Session coordinator

Coordinator memiliki state machine sementara:

```text
created
  -> preparing
  -> running
  -> waiting_confirmation
  -> running
  -> reviewing
  -> improving
  -> ready_for_promotion
  -> completed

created/running/waiting_confirmation/reviewing/improving
  -> cancelling
  -> cancelled

setiap state aktif
  -> failed | expired
```

State `waiting_confirmation` berlaku untuk run yang sedang menunggu keputusan.
Run lain yang independen dapat diteruskan selama tidak melanggar concurrency
limit sesi.

#### Candidate generator and optimizer

Komponen ini:

- membuat eval set dan assertion;
- menyusun maksimal tiga kandidat per putaran perbaikan;
- menjalankan maksimal dua putaran otomatis per tindakan admin;
- membuat trigger eval set;
- mengoptimalkan description maksimal lima iterasi; dan
- menghasilkan patch terstruktur beserta alasan perubahan.

#### Executor

Executor mengorkestrasi konfigurasi baseline dan kandidat melalui production
Agent evaluation endpoint. Default benchmark menjalankan tiga pengulangan per
konfigurasi. Admin dapat memilih satu sampai lima pengulangan.

#### Grader and analyzer

Grader tidak memiliki MCP atau sandbox tool. Ia menerima prompt, expected
output, assertion, dan artefak hasil yang diperlukan. Output wajib mengikuti
schema grading yang berisi assertion, status pass/fail, dan evidence.

Analyzer menghitung serta menjelaskan:

- pass rate;
- mean, minimum, maksimum, dan standard deviation;
- waktu, token, error, dan tool usage;
- delta terhadap baseline;
- assertion yang tidak diskriminatif;
- test case dengan variance tinggi; dan
- trade-off kualitas terhadap waktu dan token.

#### Peran model

- Executor selalu memakai model dan konfigurasi Agent produksi yang sedang
  dievaluasi.
- Trigger evaluation memakai model Agent produksi karena keputusan pemicu harus
  mencerminkan perilaku Agent sebenarnya.
- Eval-set generator, candidate generator, grader, analyzer, dan description
  optimizer memakai model reasoning AI Plane `gemma4:31b` dengan system prompt
  serta schema berbeda untuk setiap peran.
- Grader menerima konteks baru tanpa transcript generator atau label
  baseline/kandidat.

## Alur Pengguna

### 1. Susun skenario

Admin membuka tab **Evaluasi** pada Skill Studio. Admin dapat:

- menulis contoh tugas;
- menambahkan input file sementara; atau
- meminta AI membuat test case dari isi Skill.

Setiap test case memiliki:

- ID sementara;
- nama deskriptif;
- prompt;
- expected output;
- input file opsional; dan
- daftar assertion objektif.

AI juga membuat edge case dan near-miss yang relevan. Admin dapat mengubah,
menambah, menghapus, atau mengurutkan test case. Benchmark hanya dapat dimulai
setelah admin menyetujui eval set.

### 2. Jalankan benchmark

Untuk Skill baru, executor menjalankan:

- `with_skill`; dan
- `without_skill`.

Untuk iterasi berikutnya, executor menjalankan:

- kandidat; dan
- revisi terbaik sebelumnya.

Setiap konfigurasi memakai Agent, model, Knowledge, MCP mapping, dan runtime
policy yang sama. Satu-satunya perbedaan yang disengaja adalah revisi Skill.
Random seed digunakan jika provider mendukungnya; run tetap diulang karena
model dan tool dapat menghasilkan variance.

### 3. Konfirmasi MCP

Tool MCP baca berjalan sesuai policy Agent. Saat Agent meminta tool mutasi:

1. Platform mengklasifikasikan tool sebagai mutasi dari registry MCP.
2. Run berhenti dan evaluator mengirim event `confirmation_required`.
3. UI menampilkan nama tool dan ringkasan argument sementara.
4. Admin menyetujui atau menolak.
5. Keputusan ditulis ke audit minimal tanpa argument.
6. Jika disetujui, Platform menjalankan tool tepat satu kali memakai
   idempotency key.
7. Jika ditolak atau timeout, Agent menerima hasil penolakan eksplisit.

Operasi mutasi tidak pernah diulang otomatis.

Registry wajib memberi setiap tool effect class `read` atau `mutation`. Tool
yang tidak memiliki klasifikasi, gagal ditemukan, atau memiliki klasifikasi
yang tidak dikenal diperlakukan sebagai `mutation`.

### 4. Review

UI menyediakan:

- output berdampingan;
- blind comparison opsional;
- status assertion dan evidence;
- ringkasan statistik;
- observasi analyzer; dan
- feedback admin per test case.

Dalam blind review, label baseline dan kandidat tidak diberikan kepada grader
atau reviewer sampai keputusan kualitas dibuat.

### 5. Perbaikan otomatis

Admin memilih **Cari perbaikan**. AI memakai eval set, grading, analyzer, dan
feedback sementara untuk membuat maksimal tiga kandidat. Kandidat:

- hanya hidup di workspace sesi;
- divalidasi seperti paket upload;
- tidak mengubah revisi aktif; dan
- diuji dengan eval set yang sama.

Satu tindakan dapat menjalankan maksimal dua putaran. Proses berhenti lebih awal
jika tidak ada kandidat valid, tidak ada perbaikan yang bermakna, atau admin
membatalkan.

Ranking mengutamakan:

1. kualitas assertion dan human preference;
2. konsistensi atau variance lebih rendah;
3. error lebih sedikit;
4. waktu lebih singkat; lalu
5. token lebih sedikit.

Kandidat tidak boleh dinyatakan lebih baik hanya karena satu metrik agregat.

### 6. Optimasi trigger

AI membuat 20 query trigger yang realistis:

- sekitar separuh `should_trigger`; dan
- sekitar separuh near-miss `should_not_trigger`.

Admin harus menyetujui eval set trigger. Optimizer:

- memakai split train/test deterministik 60/40;
- menjalankan setiap query tiga kali;
- mengubah hanya nilai `description` pada frontmatter;
- menjalankan maksimal lima iterasi; dan
- memilih description berdasarkan held-out test score.

UI menampilkan nilai sebelum/sesudah, skor train/test, dan diff description.
Hasil optimasi digabungkan ke kandidat hanya setelah admin memilihnya.

### 7. Promosi

Admin memilih satu kandidat dan menekan **Promosikan sebagai revisi baru**.
Platform:

1. mengambil manifest kandidat melalui channel bertanda tangan;
2. memvalidasi ulang path, checksum, frontmatter, ukuran, dan package policy;
3. membuat revisi immutable melalui revision service;
4. mempertahankan revisi lama;
5. menulis audit minimal; dan
6. memerintahkan evaluator membersihkan sesi.

Promosi tidak mengubah Agent terpublikasi secara otomatis. Aturan draft dan
publication Agent yang sudah ada tetap berlaku.

## State dan Persistence

### State sementara

AI Plane menyimpan di memori dan `tmpfs`:

- eval set dan input file;
- manifest baseline dan kandidat;
- output dan transcript;
- grading dan benchmark;
- feedback admin;
- event ring buffer untuk reconnect;
- pending confirmation;
- patch kandidat; dan
- hasil optimasi trigger.

Default idle timeout sesi adalah 30 menit tanpa command, event consumption, atau
konfirmasi; absolute timeout adalah 8 jam. Pending confirmation memiliki timeout
15 menit dan dihitung sebagai aktivitas hanya ketika keputusan diterima. Cleanup
terjadi saat selesai, batal, timeout, error, atau startup setelah proses
sebelumnya berhenti. UI tidak menampilkan pesan khusus mengenai sifat
non-resumable atau restart AI Plane.

### State permanen

Tidak ada tabel eval, benchmark, transcript, output, atau kandidat. State
permanen hanya:

- revisi Skill yang dipromosikan; dan
- audit minimal.

Audit minimal boleh menyimpan:

- `institution_id`;
- actor ID;
- timestamp;
- action;
- session correlation ID;
- Agent ID;
- ID revisi asal dan hasil bila relevan;
- nama MCP server dan tool untuk keputusan konfirmasi; dan
- keputusan approve/reject.

Audit tidak boleh menyimpan prompt, input file, output, transcript, score,
assertion, argument tool, hasil tool, token content, atau reasoning.

## Kontrak API

Semua endpoint internal memakai service authentication, body signature,
timestamp, nonce, correlation ID, workspace key, dan idempotency key untuk
mutasi.

### Platform ke AI Plane

Kontrak konseptual:

```text
POST   /v1/workspaces/{workspace}/skill-evaluations
POST   /v1/workspaces/{workspace}/skill-evaluations/{session}/inputs
POST   /v1/workspaces/{workspace}/skill-evaluations/{session}/commands
GET    /v1/workspaces/{workspace}/skill-evaluations/{session}/events
POST   /v1/workspaces/{workspace}/skill-evaluations/{session}/confirmations/{id}
DELETE /v1/workspaces/{workspace}/skill-evaluations/{session}
```

`commands` menerima intent terbatas seperti:

- `generate_eval_set`;
- `run_benchmark`;
- `generate_candidates`;
- `optimize_description`; dan
- `cancel`.

State machine menolak command yang tidak valid untuk state saat ini.

Event stream memakai event ID monotonik dalam sesi agar UI dapat reconnect
selama ring buffer masih tersedia. Event payload menggunakan union schema
tertutup, termasuk:

- `session_state`;
- `eval_set_proposed`;
- `run_progress`;
- `confirmation_required`;
- `run_completed`;
- `benchmark_ready`;
- `candidate_ready`;
- `optimization_progress`;
- `promotion_ready`; dan
- `error`.

### AI Plane ke Platform

Saat sesi dibuat, Platform menerbitkan callback token singkat yang terikat pada:

- session ID;
- institution ID;
- Agent ID;
- workspace key;
- audience endpoint internal; dan
- expiry.

Token hanya mengizinkan:

```text
POST /internal/skill-evaluations/{session}/turns
POST /internal/skill-evaluations/{session}/mcp-calls
```

Callback token disimpan evaluator, tidak di dalam workspace sandbox, dan tidak
pernah diberikan kepada model atau script.

Endpoint `turns` mengembalikan union tertutup: assistant selesai, permintaan MCP,
atau permintaan script. Evaluator menjalankan permintaan script secara lokal dan
mengirim hasilnya sebagai tool result pada request `turns` berikutnya. Permintaan
MCP hanya boleh dikirim ke endpoint `mcp-calls`.

## Sandbox Script

Sandbox menjalankan proses sebagai UID non-root dengan:

- user, mount, PID, IPC, UTS, dan network namespace terisolasi;
- root filesystem read-only;
- skill package read-only;
- output directory di `tmpfs`;
- environment allowlist tanpa secret;
- seccomp deny-by-default yang disesuaikan untuk runtime allowlist;
- seluruh Linux capability dihapus;
- batas CPU, memori, PID, ukuran file, stdout/stderr, dan wall-clock;
- executable serta interpreter yang telah ditetapkan image evaluator; dan
- termination seluruh process tree saat run berakhir.

Sandbox tidak memiliki:

- network interface;
- DNS;
- host filesystem mount;
- Docker/container runtime socket;
- device passthrough;
- database credential;
- model endpoint credential;
- Platform callback token; atau
- MCP credential.

Permintaan MCP hanya dapat dibuat oleh Agent melalui MCP confirmation bridge,
bukan melalui koneksi langsung dari script.

Batas default sekaligus maksimum per pemanggilan script adalah:

- 2 vCPU;
- memori 1 GiB;
- 128 PID;
- workspace `tmpfs` 512 MiB;
- wall-clock 300 detik;
- stdout 1 MiB; dan
- stderr 1 MiB.

Satu input file dibatasi 20 MiB dan total input sementara satu sesi dibatasi
100 MiB. Output yang melewati batas dihentikan dengan error terstruktur, bukan
dipotong diam-diam.

## Keamanan AI dan Package

- Isi Skill, input file, output script, output MCP, dan transcript diperlakukan
  sebagai data tidak tepercaya.
- System policy, tool registry, baseline selection, confirmation policy, dan
  grader rubric dibangun di luar prompt yang dapat diubah paket.
- Output generator, grader, analyzer, dan optimizer wajib lolos schema
  terstruktur.
- Manifest kandidat melewati package validator sebelum dijalankan dan
  divalidasi ulang saat promosi.
- Grader tidak memiliki tool atau akses ke secret.
- Label konfigurasi disembunyikan selama blind grading.
- Cross-tenant ID dari browser tidak pernah dipercaya.
- Callback token scoped dan tidak dapat digunakan untuk Agent atau tenant lain.
- Safe logging menggunakan allowlist field; payload tidak boleh diserialisasi
  ke log.

## Error Handling

- Kapasitas penuh menghasilkan error retryable tanpa sesi parsial.
- Kegagalan satu kandidat tidak membatalkan kandidat independen lainnya.
- Panggilan model dan MCP baca dapat memakai bounded retry untuk kegagalan
  retryable.
- MCP mutasi tidak pernah diulang otomatis.
- Run yang telah melakukan mutasi tidak diulang otomatis karena efek eksternal
  mungkin sudah terjadi.
- Konfirmasi yang timeout diperlakukan sebagai penolakan.
- Sandbox crash hanya dapat diulang bila run belum melakukan mutasi.
- Cancel bersifat idempotent dan menghentikan seluruh process tree.
- Cleanup bersifat idempotent pada semua terminal state.
- Error UI memakai pesan aman dan correlation ID tanpa membocorkan payload.

## Observability

Metric agregat operasional boleh mencatat:

- jumlah sesi aktif;
- antrean dan saturation;
- jumlah run menurut status;
- durasi tahap dalam bucket;
- jumlah sandbox timeout/crash;
- jumlah confirmation menunggu; dan
- cleanup failure count.

Metric tidak boleh diberi label prompt, nama Skill, ID pengguna, argument tool,
output, atau konten lain yang berpotensi sensitif.

Log hanya memuat:

- correlation ID;
- kode state dan error;
- durasi;
- counter resource; dan
- identifier opaque yang diperlukan untuk diagnosis.

## Pengujian

### Unit

- Transisi state sesi dan run.
- Baseline adaptif.
- Perhitungan pass rate, mean, min, max, standard deviation, serta delta.
- Ranking kandidat dan stop condition.
- Train/test split deterministik.
- Batas kandidat, putaran, iterasi, dan pengulangan.
- Event ring buffer dan reconnect cursor.
- Cleanup serta safe-log serialization.

### Contract

- Signature, nonce, timestamp, workspace binding, dan idempotency.
- Callback token scope, audience, dan expiry.
- Request serta event union schema.
- Command ditolak pada state yang tidak valid.
- Manifest dan checksum promotion.
- Mutasi MCP exactly-once.

### Sandbox dan security

- Path traversal dan symlink escape.
- Fork bomb, output flood, filesystem fill, dan timeout.
- Network, DNS, secret, host mount, device, serta process escape.
- Prompt injection dari Skill, input, script output, dan MCP output.
- Cross-tenant session access.
- Callback token tidak tersedia bagi script atau model.
- Mutasi tidak dijalankan sebelum approval dan tidak diulang otomatis.

### Integration

- Fake model/Ollama server.
- Fake MCP read serta mutation-confirmation.
- Production Agent evaluation endpoint.
- Eksekusi script pada runtime allowlist.
- Cleanup pada selesai, cancel, timeout, crash, dan restart evaluator.
- Kandidat gagal tanpa membatalkan kandidat lain.
- Admission evaluator tidak mengurangi prioritas query produksi.

### End-to-end

1. Admin membuat Skill dengan AI.
2. AI membuat eval set dan admin menyetujuinya.
3. Benchmark adaptif berjalan.
4. Mutasi MCP berhenti untuk konfirmasi.
5. Admin mereview output, assertion, evidence, dan statistik.
6. AI membuat serta menguji kandidat.
7. AI mengoptimalkan description.
8. Admin mempromosikan kandidat.
9. Revisi immutable baru tersimpan.
10. Database dan Storage tidak berisi artefak benchmark.
11. Audit permanen hanya berisi field minimal yang diizinkan.

## Kriteria Penerimaan

Fitur selesai ketika Admin Instansi dapat:

- membuat atau membuka Skill di Skill Studio;
- menyusun eval set dengan AI;
- menjalankan benchmark adaptif menggunakan workflow Agent produksi;
- menjalankan script dalam sandbox tertutup;
- memakai MCP Agent tanpa mutasi yang tidak disetujui;
- mereview hasil kuantitatif dan kualitatif;
- menghasilkan serta membandingkan kandidat otomatis;
- mengoptimalkan trigger dengan held-out test; dan
- mempromosikan kandidat sebagai revisi immutable baru.

Seluruh alur harus:

- menjaga isolasi tenant;
- tidak memberi script akses langsung ke network atau secret;
- tidak mengulang mutasi MCP otomatis;
- tidak mengganggu prioritas query produksi;
- tidak menyimpan artefak evaluasi selain audit minimal; dan
- tidak mengaktifkan revisi Agent terpublikasi tanpa lifecycle publication yang
  sudah berlaku.
