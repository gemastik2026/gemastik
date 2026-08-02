# Desain Workspace Shell Per-Sesi untuk AI Skill Creator

**Tanggal:** 2026-08-03

**Status:** Menunggu tinjauan pengguna

**Cakupan:** `systems/platform/web`, image dan Compose platform, workflow sistem
Skill Creator, penghapusan Creator sandbox di `systems/ai-plane`, serta dokumentasi
operasional terkait

## Ringkasan

AI Skill Creator akan bekerja langsung pada filesystem sementara yang khusus bagi
satu sesi. Agent membaca, membuat, mengubah, dan menghapus file melalui shell,
serta dapat menjalankan script Bash, Node.js, dan Python pada workspace yang sama.
Workspace bertahan antar-turn selama halaman Creator aktif dan dibersihkan ketika
sesi dihentikan atau idle selama 30 menit.

Eksekusi tetap berlangsung di dalam container `platform-web`, tetapi setiap
command dibatasi dengan Bubblewrap, seccomp, namespace tanpa network, environment
bersih, filesystem minimum, dan limit resource. Dengan demikian tidak ada service,
container, port, tunnel, atau token Creator sandbox yang terpisah.

Perubahan menggunakan clean cut. Tool file dan sandbox lama langsung dihapus, dan
workflow sistem aktif selalu diganti paksa dengan revision default baru yang hanya
menggunakan `exec_shell`. Revision workflow lama dipertahankan sebagai histori
immutable, tetapi tidak dapat dijalankan oleh Creator baru.

Dokumen ini menggantikan bagian arsitektur sandbox dan manipulasi working snapshot
dalam `2026-08-01-ai-skill-creator-workspace-design.md`. Keputusan lain dari desain
tersebut—conversation-first, mode Kolaboratif/Otopilot, transcript ephemeral,
Knowledge dan MCP baca-saja, evaluasi, serta save/publish hanya oleh admin—tetap
berlaku.

## Tujuan

1. Memberi AI agent filesystem nyata yang khusus bagi setiap sesi Creator.
2. Menjadikan shell satu-satunya antarmuka agent untuk membaca, menulis, dan
   menjalankan file workspace.
3. Mempertahankan workspace antar-turn tanpa database, shared volume, atau
   container executor terpisah.
4. Mencegah command agent membaca credential, source aplikasi, filesystem host,
   atau menggunakan network.
5. Memastikan command gagal atau dibatalkan tidak merusak checkpoint stabil.
6. Menjaga editor manual, validasi, evaluasi, save, dan publish tetap mengikuti
   otorisasi serta lifecycle Skill yang sudah ada.
7. Menghapus seluruh runtime, konfigurasi, dan kontrak Creator sandbox lama dalam
   satu cutover.

## Non-tujuan

- Menyimpan atau memulihkan sesi setelah restart `platform-web`.
- Mendukung banyak replica `platform-web`, sticky routing, atau shared workspace.
- Memberi command akses internet, package registry, database, Storage, Knowledge,
  MCP, Ollama, atau credential platform.
- Memberi AI kemampuan save, publish, unpublish, archive, restore, duplicate,
  delete, atau operasi lifecycle Skill lain.
- Menyediakan terminal interaktif, PTY, background job, daemon, atau proses yang
  bertahan setelah satu pemanggilan tool selesai.
- Mempertahankan compatibility alias atau masa deprecation untuk tool Creator lama.
- Mempertahankan customization aktif pada workflow sistem saat cutover.

## Keputusan Produk dan Arsitektur

| Area | Keputusan |
|---|---|
| Lokasi workspace | Filesystem lokal container `platform-web`. |
| Kepemilikan | Satu workspace untuk satu sesi, admin, resource scope, dan target Skill. |
| Durasi | Page-bound, process-local, idle TTL 30 menit. |
| Akses agent | Satu tool `exec_shell`; semua operasi file agent dilakukan melalui Bash. |
| Runtime | Bash, Node.js, Python 3, dan utilitas filesystem minimum. |
| Isolasi | Bubblewrap + seccomp + namespace tanpa network + environment bersih + resource limits. |
| Konsistensi | Mutex per sesi, optimistic `workspaceVersion`, dan checkpoint atomik per operasi. |
| State browser | Transcript, activity stream, dan snapshot terakhir yang diterima. |
| State server | Registry sesi, path checkpoint, versi, lock, metadata otorisasi, dan waktu aktivitas. |
| Deployment | Satu replica; sesi hilang saat restart. |
| Cutover | Tool lama dan service sandbox dihapus langsung; workflow aktif diganti paksa. |

## Komponen

```text
SkillCreatorWorkspace (browser)
├── transcript dan activity stream
├── file tree/editor dari snapshot server
├── workspaceVersion terakhir
└── sessionId opaque

Creator routes (platform-web)
├── session create/read/stop
├── streaming AI tool loop
├── manual edit synchronization
└── save dari checkpoint stabil

CreatorWorkspaceManager (process-local)
├── registry sesi dan authorization metadata
├── mutex per sesi
├── checkpoint/version manager
├── manifest dan diff builder
└── idle sweeper

CreatorShellExecutor
├── operation workspace clone
├── Bubblewrap/seccomp launcher
├── process/output/resource control
├── result policy scanner
└── atomic checkpoint promotion
```

Setiap unit mempunyai batas yang terpisah. Route tidak memanipulasi direktori
secara langsung; ia memakai `CreatorWorkspaceManager`. Manager tidak mengetahui
model atau NDJSON; ia hanya mengelola sesi dan versi filesystem. Executor tidak
mengetahui admin atau Skill; ia hanya menerima path operation workspace dan
command yang sudah diotorisasi manager.

### Kontrak route

Permukaan HTTP menggunakan kontrak berikut:

- `POST /api/skill-creator/sessions` membuat sesi dari revision target atau
  snapshot browser yang dipakai untuk pemulihan;
- `GET /api/skill-creator/sessions/{sessionId}` mengambil metadata dan snapshot
  checkpoint stabil terbaru;
- `PATCH /api/skill-creator/sessions/{sessionId}/files` menyinkronkan edit manual
  dengan `expectedWorkspaceVersion`;
- `POST /api/skill-creator/sessions/{sessionId}/stop` membatalkan pekerjaan dan
  membersihkan sesi, termasuk untuk cleanup best-effort dari page unload; dan
- `POST /api/skill-creator/run` mempertahankan streaming NDJSON existing, tetapi
  menerima `sessionId` serta `expectedWorkspaceVersion` dan tidak lagi menerima
  working package penuh.

Save action existing juga menerima `sessionId` dan `expectedWorkspaceVersion` agar
paket yang disimpan selalu berasal dari checkpoint server yang telah diverifikasi.

## Pembuatan dan Lifecycle Sesi

### Membuat sesi

Saat halaman Creator dibuka, route session:

1. mengautentikasi admin dan menyelesaikan platform/workspace resource scope;
2. memuat serta mematok revision workflow sistem aktif;
3. menghasilkan `sessionId` acak kriptografis dengan entropy minimal 128 bit;
4. membuat root sesi mode `0700` melalui `mkdtemp` di temporary directory OS;
5. menyalin revision target ke checkpoint pertama untuk Skill existing, atau
   memakai paket awal valid dari initializer Skill existing untuk Skill baru;
6. membuat manifest dan checksum checkpoint versi `1`; dan
7. menyimpan metadata sesi dalam registry memory.

Respons hanya mengirim `sessionId`, metadata target, workflow revision, snapshot
awal, checksum, dan `workspaceVersion`. Path filesystem absolut tidak pernah
dikirim ke browser atau model.

### Metadata registry

Satu entry registry memuat:

- hash identitas admin;
- resource scope dan target Skill/revision;
- pinned workflow revision ID;
- path checkpoint aktif dan `workspaceVersion` monotonik;
- manifest serta root checksum aktif;
- mutex operasi;
- abort handle command aktif;
- waktu dibuat dan waktu aktivitas terakhir; dan
- status `active | stopping | expired`.

Setiap request mengulang autentikasi dan mencocokkan admin, scope, target, serta
status entry. `sessionId` bukan mekanisme otorisasi.

### Cleanup

- Tombol **Hentikan AI** membatalkan command aktif, menunggu process group mati,
  lalu menghapus root sesi.
- Page unload mengirim cleanup best-effort. Kegagalannya tidak menunda navigasi.
- Sweeper process-local berjalan setiap 5 menit dan menghapus sesi yang tidak
  memiliki aktivitas selama 30 menit.
- Direktori yang gagal dihapus ditandai dan dicoba lagi pada sweep berikutnya.
- Startup `platform-web` membersihkan direktori Creator yatim yang lebih tua dari
  30 menit sebelum menerima sesi baru.

Tidak ada session table, local/session storage, shared volume, atau pemulihan
setelah restart. Jika sesi hilang tetapi halaman masih memiliki snapshot, UI dapat
membuat sesi baru dengan snapshot tersebut sebagai paket awal setelah admin
memilih **Mulai sesi baru dari draft terakhir**.

## Kontrak Tool Agent

Tool loop mempertahankan capability berikut:

- `ask_admin`;
- `search_knowledge`;
- `call_read_only_mcp`;
- `define_test_cases`;
- `run_validation`;
- `run_behavioral_evaluation`; dan
- `report_ready`.

`read_working_files`, `apply_working_file_operations`, dan
`run_closed_sandbox_check` dihapus. Penggantinya:

```text
exec_shell({ command: string })
```

Aturan kontrak:

- `command` wajib UTF-8, tidak kosong, tanpa NUL, dan maksimal 32 KiB;
- server selalu menjalankannya sebagai `/usr/bin/bash --noprofile --norc -c`;
- current working directory di dalam sandbox selalu `/workspace`;
- agent tidak dapat memilih executable launcher, environment, directory, network,
  timeout, mount, user, atau resource limit;
- satu pemanggilan memiliki wall timeout tetap 300 detik;
- stdout dan stderr masing-masing dibatasi 1 MiB;
- respons ke model memuat exit status, output yang sudah disanitasi, truncation
  flags, daftar path berubah, dan `workspaceVersion` bila dipromosikan; dan
- event UI hanya memuat ringkasan command, bukan reasoning atau command lengkap.

Agent dapat memakai Bash built-in, `node`, `python3`, dan utilitas minimum untuk
filesystem/text seperti `mkdir`, `cp`, `mv`, `rm`, `find`, `sed`, dan `diff`.
Package manager dan binary jaringan tidak disediakan.

## Isolasi Shell di Dalam `platform-web`

Image production dan development `platform-web` membawa root runtime minimum yang
dibangun secara deterministik. Root tersebut berisi Bubblewrap, Bash, Node.js,
Python 3, library yang dibutuhkan, core utilities yang diizinkan, serta filter
seccomp inner sandbox. Ia tidak berisi source aplikasi atau credential.

Untuk setiap command, executor:

1. membuat operation workspace dari checkpoint stabil;
2. meluncurkan Bubblewrap dengan user, PID, IPC, UTS, dan network namespace baru;
3. memakai root filesystem kosong dan bind read-only hanya untuk runtime minimum;
4. bind read-write operation workspace sebagai `/workspace`;
5. memasang `/tmp` sebagai tmpfs, `/proc` baru yang terbatas, dan device minimum;
6. menghapus inherited environment lalu menetapkan hanya `PATH`, `HOME=/tmp`,
   locale, dan penanda non-interaktif;
7. menerapkan seccomp serta limit CPU, address space, jumlah process, ukuran file,
   stdout, stderr, dan wall clock; dan
8. membuat process group tersendiri agar abort atau limit membunuh seluruh child.

Ceiling per command:

| Resource | Batas |
|---|---:|
| CPU | 2 logical CPU |
| Memory/address space | 1 GiB |
| Process | 128 |
| Operation workspace | 512 MiB |
| Wall time | 300 detik |
| stdout | 1 MiB |
| stderr | 1 MiB |

Container `platform-web` tidak memasang Docker socket dan tidak memberi command
akses ke root filesystem parent. Dukungan unprivileged user namespace dan seccomp
menjadi prerequisite deployment. Bila prerequisite tidak tersedia, executor fail
closed dan fitur manual tetap berfungsi.

## Checkpoint, Atomicity, dan Sinkronisasi

### Operasi shell

Command tidak berjalan langsung pada checkpoint aktif. Manager membuat operation
directory privat dari checkpoint stabil dan hanya operation directory itu yang
di-bind sebagai `/workspace`.

Hasil dipromosikan bila seluruh kondisi berikut terpenuhi:

1. process selesai dengan exit code `0` dan tidak terkena limit;
2. tidak ada symlink, hardlink keluar root, socket, device, FIFO, atau jenis file
   khusus;
3. semua path relatif, normalized NFC, unik, tanpa NUL atau traversal;
4. jumlah file tidak melebihi 5.000;
5. total paket tidak melebihi 20 MiB dan operation workspace tidak melebihi
   ceiling 512 MiB;
6. `SKILL.md` tetap berupa regular text file di root; dan
7. manifest, checksum file, serta root checksum berhasil dihitung.

Manager kemudian mengganti pointer checkpoint aktif secara atomik, menaikkan
`workspaceVersion`, menyimpan checkpoint baru, dan menghapus checkpoint lama yang
tidak lagi diperlukan. Bila pemeriksaan gagal, operation directory dibuang dan
checkpoint serta versi tidak berubah. Bila root checksum sama dengan checkpoint
awal, operation directory juga dibuang sebagai no-op dan versi tidak dinaikkan.

### Edit manual

Editor manual menyinkronkan operasi terstruktur ke server dengan
`expectedWorkspaceVersion`. Manager memakai clone/scan/promotion yang sama dengan
shell. Edit ditolak dengan conflict bila versi tidak cocok; UI mengambil snapshot
terbaru dan tidak melakukan last-write-wins.

### Validasi, evaluasi, dan save

Validasi dan evaluasi memperoleh snapshot read-only dari checkpoint stabil terbaru.
Save hanya dapat dipicu admin dan membaca checkpoint berdasarkan `sessionId` serta
`expectedWorkspaceVersion`, lalu melewati validator, authorization, immutable
revision creation, dan optimistic locking lifecycle Skill existing. AI tidak
memperoleh tool save atau publish.

## Aliran Satu Turn

1. Browser mengirim prompt, transcript ephemeral, `sessionId`, dan
   `expectedWorkspaceVersion` ke `/api/skill-creator/run`.
2. Route memverifikasi admin/scope/session dan mengambil mutex sesi.
3. Route memuat pinned workflow lalu memulai provider-neutral tool loop.
4. Agent memakai `exec_shell` untuk membaca dan mengubah operation workspace.
5. Setiap promosi menghasilkan `working_files_changed` dengan versi, manifest diff,
   root checksum, dan snapshot yang diperlukan UI.
6. Route mengalirkan activity, validasi, evaluasi, pertanyaan, atau status ready
   melalui NDJSON existing.
7. Browser menerapkan perubahan hanya bila versi event tepat sesudah versi lokal.
   Gap memicu pengambilan snapshot penuh.
8. Mutex dilepas saat turn berhenti pada `ask_admin`, `report_ready`, abort, atau
   kegagalan terminal.

Pergantian mode dan instruksi baru admin tetap berlaku pada batas operasi. Tidak
ada dua command yang berjalan bersamaan untuk satu sesi.

## Error Handling dan Pemulihan

| Kondisi | Perilaku |
|---|---|
| Command exit non-zero | Operation dibuang; checkpoint stabil dipertahankan; output aman dikirim ke agent. |
| Timeout/resource/seccomp | Seluruh process group dibunuh; operation dibuang; kode limit terstruktur dikirim. |
| Hasil filesystem invalid | Promotion ditolak; operation dibuang; path/kategori aman dilaporkan tanpa isi file. |
| Executor/prerequisite gagal | Activity gagal; manual editor, validation, dan save tetap tersedia. |
| Workspace version conflict | Request ditolak sebelum operasi; UI mengambil snapshot terbaru. |
| Abort atau stop | Process group dibunuh; operation dibuang; sesi kemudian dibersihkan untuk stop eksplisit. |
| Sesi expired/restart | Server menjawab `CREATOR_SESSION_GONE`; UI menawarkan sesi baru dari snapshot browser. |
| Cleanup gagal | Entry ditandai untuk retry oleh sweeper tanpa mengekspos path. |
| Validation gagal | Checkpoint tetap tersedia dan issue ditautkan ke file terkait. |

Kode error baru memakai prefix `CREATOR_WORKSPACE_*` atau `CREATOR_SHELL_*`, termasuk
minimal `CREATOR_SESSION_GONE`, `CREATOR_WORKSPACE_CONFLICT`,
`CREATOR_WORKSPACE_POLICY_DENIED`, `CREATOR_SHELL_UNAVAILABLE`,
`CREATOR_SHELL_TIMEOUT`, `CREATOR_SHELL_RESOURCE_LIMIT`, dan
`CREATOR_SHELL_OUTPUT_LIMIT`.

Retry selalu dimulai dari checkpoint stabil. Kegagalan teknis tidak pernah
mempromosikan perubahan parsial.

## Logging dan Data Sensitif

Log operasional boleh memuat:

- correlation ID;
- hash session ID;
- capability dan safe error code;
- durasi dan exit status;
- jumlah/ukuran file serta jumlah path berubah; dan
- workspace version serta checksum.

Log tidak boleh memuat command lengkap, transcript, isi file, path absolut,
credential, environment, stdout, atau stderr. Event dan tool output tetap melewati
sanitizer Creator existing. Output command diperlakukan sebagai data tidak
terpercaya dan tidak dirender sebagai HTML.

## Clean Cut dan Migrasi Workflow

Satu rilis mengerjakan seluruh cutover berikut:

1. hapus service dan network `creator-sandbox` dari Compose AI plane;
2. hapus port `9631`, tunnel forwarding, token, health check, image khusus,
   FastAPI sandbox, HTTP client, fixture, dan konfigurasi environment terkait;
3. hapus ketiga tool lama dari kontrak, prompt, orchestrator, event copy, test, dan
   dokumentasi;
4. tambahkan `exec_shell` dan workspace session contract;
5. ubah image `platform-web` agar membawa executor runtime minimum; dan
6. jalankan migration workflow sistem dalam transaksi.

Migration selalu membuat package revision immutable baru berisi workflow default
berbasis `exec_shell`, memvalidasi checksum, mempublikasikannya, dan menjadikannya
revision aktif untuk `system_role = 'skill_creator_workflow'`. Isi workflow aktif
sebelumnya tidak diperiksa dan customization tidak dipertahankan. Revision lama
tetap tersimpan sebagai histori.

Tidak ada compatibility alias atau dual-path. Setelah rilis, source production,
test, Compose, environment example, runbook, dan workflow aktif tidak boleh memuat
nama tool atau dependency sandbox lama.

Deployment restart mengakhiri seluruh sesi lama. Release note dan runbook wajib
memperingatkan bahwa workflow customization aktif diganti paksa.

## Rollback

Rollback cepat adalah menetapkan `SKILL_CREATOR_ENABLED=false` dan redeploy sehingga
editor manual tetap tersedia. Rollback penuh ke implementasi lama membutuhkan:

1. deployment ulang source dan image Creator sandbox versi lama;
2. pemulihan konfigurasi token, port, tunnel, dan network lama; serta
3. pengaktifan kembali revision workflow lama yang menggunakan kontrak tool lama.

Revision histori membuat langkah ketiga mungkin, tetapi workspace ephemeral yang
hilang tidak dapat dipulihkan.

## Strategi Pengujian

### Unit

- session ID, ownership, scope, registry state, mutex, dan version conflict;
- initial materialization untuk Skill baru dan existing;
- TTL, sweeper, startup orphan cleanup, stop, dan cleanup retry;
- command contract dan sanitized result;
- manifest/diff/checksum serta atomic promotion/rollback;
- policy untuk traversal, Unicode duplicate, symlink, hardlink, special file,
  jumlah file, dan ukuran; dan
- forced workflow revision migration.

### Executor dan security

- membaca/menulis/menjalankan Bash, Node.js, dan Python 3;
- tidak dapat membaca environment parent, source aplikasi, credential, root
  container, atau `/proc` parent;
- DNS, TCP, UDP, dan Unix socket keluar workspace tidak dapat digunakan;
- fork bomb, memory allocation, CPU loop, file growth, timeout, stdout, dan stderr
  dihentikan pada batas;
- child/grandchild mati saat abort;
- command gagal dan hasil policy-invalid tidak mengubah checkpoint; dan
- executor fail closed bila Bubblewrap, namespace, atau seccomp tidak tersedia.

### Integration

- create, run, sync edit manual, snapshot recovery, save, stop, dan expire session;
- auth serta resource scope diverifikasi pada setiap route;
- satu sesi tidak dapat membaca workspace sesi lain;
- validasi/evaluasi membaca checkpoint stabil terbaru;
- optimistic locking terhadap edit AI, edit manual, dan lifecycle Skill; dan
- provider/tool failure tidak merusak fitur manual.

### E2E dan acceptance

- Skill baru dan existing dapat dibuat lewat shell sampai siap ditinjau;
- activity stream, file tree, editor, conflict, retry, dan recovery dari snapshot;
- mode Kolaboratif/Otopilot serta stop saat command berjalan;
- Compose tidak memiliki sandbox service/network/port/token/tunnel;
- repository tidak memiliki production reference ke tool dan endpoint lama;
- image `platform-web` memiliki runtime minimum dan lulus isolation smoke test; dan
- satu command nyata tidak dapat mencapai credential atau network platform.

## Kriteria Penerimaan

1. Agent dapat membuat, membaca, mengubah, menghapus, dan menjalankan file melalui
   `exec_shell` pada workspace yang sama sepanjang sesi.
2. Workspace bertahan antar-turn, menggunakan versioning, dan dibersihkan setelah
   stop atau idle 30 menit.
3. Command gagal, abort, atau hasil invalid tidak mengubah checkpoint stabil.
4. Command tidak dapat mengakses credential, source aplikasi, filesystem parent,
   workspace sesi lain, atau network.
5. Bash, Node.js, dan Python 3 berjalan dengan limit yang ditetapkan.
6. Save/publish tetap hanya dapat dilakukan admin dan memakai lifecycle existing.
7. Tidak ada container, service, image, port, network, tunnel, token, HTTP client,
   tool alias, atau fallback Creator sandbox lama.
8. Workflow sistem aktif selalu menjadi default baru berbasis `exec_shell`, dan
   revision sebelumnya hanya menjadi histori.
9. Editor manual, validasi, dan save tetap berfungsi bila executor tidak tersedia.
10. Seluruh unit, integration, security, E2E, acceptance, dan repository cleanup
    checks lulus.
