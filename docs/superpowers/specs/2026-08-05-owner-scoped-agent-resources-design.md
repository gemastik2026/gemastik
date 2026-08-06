# Owner-Scoped Skills, MCP, dan Knowledge untuk Satu Agent Global

**Tanggal:** 2026-08-05  
**Status:** Desain percakapan disetujui; menunggu review dokumen  
**Cakupan:** `systems/platform/web`, skema dan Storage Supabase Platform, worker Knowledge dan Web Scraping

## Ringkasan

Skills, koneksi MCP, dan Knowledge dikelola berdasarkan pemilik administratif.
Admin instansi hanya dapat melihat dan mengubah resource milik instansinya.
Admin Platform dapat melihat dan mengubah resource milik Platform maupun seluruh
instansi, tetapi resource yang dibuat melalui portal Platform selalu menjadi
milik Platform.

Kepemilikan administratif tidak membatasi runtime. Produk tetap memiliki tepat
satu Agent global. Agent tersebut otomatis memakai seluruh Skill published,
tool aktif dari koneksi MCP sehat, dan Knowledge serving milik Platform serta
semua instansi aktif. Tidak ada Agent tambahan, tabel assignment per Agent, ACL
resource, atau pemindahan owner.

Knowledge dan Web Scraping yang saat ini berada dalam singleton Knowledge Space
global dipotong ulang secara destruktif. Seluruh data lama, object Storage, dan
dokumen LightRAG milik domain tersebut dihapus sebelum model owner-scoped
diaktifkan. Data Skills dan MCP tidak dipurge karena keduanya sudah memiliki
owner scope.

## Tujuan

1. Membatasi tampilan dan mutation Skills, MCP, serta Knowledge di portal
   instansi kepada resource yang dimiliki instansi tersebut.
2. Memberi admin Platform visibilitas dan hak pengelolaan lintas seluruh owner.
3. Memastikan semua resource baru dari portal Platform selalu platform-owned.
4. Menjadikan owner immutable sepanjang lifecycle resource dan seluruh child
   record-nya.
5. Mempertahankan satu Agent global yang memakai gabungan seluruh resource yang
   eligible tanpa filter owner pada runtime.
6. Memasukkan Web Scraping ke batas ownership Knowledge yang sama.
7. Menegakkan batas tersebut pada route, Server Action/API, service, RPC,
   database, Storage, cache, dan audit.

## Non-tujuan

- Menambah Agent atau mendukung multi-Agent.
- Menambah assignment Skill, MCP, atau Knowledge per Agent.
- Menambah ACL atau sharing resource antarinstansi.
- Mengizinkan admin Platform membuat resource atas nama instansi.
- Mengizinkan owner resource dipindahkan setelah pembuatan.
- Mempertahankan atau memigrasikan isi Knowledge dan Web Scraping lama.
- Memisahkan tabel atau service implementasi berdasarkan owner.
- Mengubah alur percakapan warga selain perubahan resource yang tersedia bagi
  Agent.
- Menghapus role non-admin dari skema otorisasi. Produk saat ini tidak memiliki
  anggota non-admin, tetapi server tetap menolak actor yang tidak memenuhi
  syarat admin untuk menjaga defense in depth.

## Keputusan Arsitektur

### Ownership administratif terpisah dari eligibility runtime

Sistem mempertahankan tipe owner tertutup:

```ts
type ResourceScope =
  | { kind: "platform" }
  | {
      kind: "institution";
      institutionId: string;
      institutionSlug: string;
    };
```

`ResourceScope` merepresentasikan owner, bukan hak akses actor dan bukan scope
runtime Agent. Tidak ada nilai `all` pada tipe owner.

Konteks actor pengelola dibedakan secara eksplisit:

```ts
type ManagementActorContext =
  | {
      kind: "platform_admin";
      actorId: string;
      createScope: { kind: "platform" };
    }
  | {
      kind: "institution_admin";
      actorId: string;
      scope: Extract<ResourceScope, { kind: "institution" }>;
    };
```

Admin Platform memiliki kemampuan list dan mutation lintas owner, tetapi
`createScope`-nya selalu Platform. Admin instansi memiliki tepat satu scope yang
berasal dari membership dan institusi aktif. Browser tidak dapat memasok role,
scope pembuatan, atau klaim ownership.

### Skills

`skills.owner_scope` dan `skills.institution_id` tetap menjadi sumber kebenaran:

- `owner_scope = 'platform'` mewajibkan `institution_id is null`;
- `owner_scope = 'institution'` mewajibkan `institution_id is not null`.

Package, revision, file, upload reservation, dan cleanup job mewarisi owner
Skill induk melalui foreign key dan validasi lifecycle yang sudah ada. Owner
tidak dapat diubah. Duplikasi selalu dianggap sebagai pembuatan baru: duplikasi
oleh admin Platform menghasilkan Skill milik Platform, termasuk ketika
sumbernya adalah Skill instansi.

### MCP

`mcp_connections.owner_scope` dan `mcp_connections.institution_id` tetap menjadi
sumber kebenaran dengan invariant yang sama seperti Skills. `mcp_tools`
mewarisi owner dari koneksi induknya dan tidak dapat dipindah ke koneksi dengan
owner lain melalui mutation lifecycle.

Qualified runtime name tetap menggunakan namespace owner:

```text
platform/{tool-name}
{institution-slug}/{tool-name}
```

Credential tetap terenkripsi. Endpoint boleh ditampilkan sesuai pola UI yang
sudah ada, tetapi credential, ciphertext, IV, tag, dan hasil dekripsi tidak
pernah dikirim ke browser, audit, log, atau pesan error.

### Knowledge Space per owner

Singleton `knowledge_spaces(id = 'global')` diganti setelah purge menjadi root
owner-scoped:

```text
knowledge_spaces
  id              uuid primary key
  owner_scope     "platform" | "institution"
  institution_id  uuid nullable references institutions(id) on delete restrict
  created_at      timestamptz
```

Constraint database mewajibkan:

- satu dan hanya satu row Platform dengan `institution_id is null`;
- paling banyak satu row per instansi dengan `institution_id is not null`;
- kombinasi `owner_scope` dan nullability `institution_id` selalu valid.

Space Platform dibuat oleh migrasi. Space instansi dibuat secara transaksional
saat dibutuhkan dan tidak menerima ID owner dari browser. Setiap tabel produksi
Knowledge dan Web Scraping tetap memiliki `knowledge_space_id`, tetapi tidak
menduplikasi `owner_scope` atau `institution_id` pada child record. Owner selalu
diturunkan dengan join ke `knowledge_spaces`.

Keluarga data yang wajib berada dalam space yang sama mencakup:

- source, revision, chunk, parse draft, upload batch, ingestion/indexing job,
  publication job, indexed-document record, dan LightRAG mapping;
- Web Scraping job, run/attempt, item, revision, map selection, idempotency
  record, result artifact, configuration, schedule, dan hasil promosi yang ada
  pada skema saat cutover.

Foreign key object dan RPC lifecycle memastikan child tidak dapat menunjuk
parent dari Knowledge Space lain. Knowledge hasil promosi Web Scraping selalu
dibuat dalam space yang sama dengan job sumbernya.

## Otorisasi dan Data Flow

### Portal instansi

1. Route memanggil `requireInstitutionAdmin(institutionSlug)`.
2. Server membentuk `ManagementActorContext` dari actor, membership aktif, dan
   institusi aktif yang sudah diverifikasi.
3. Collection, count, search, filter, pagination, selector, detail, dan mutation
   selalu dibatasi ke owner instansi tersebut.
4. ID milik owner lain diperlakukan sebagai tidak ditemukan. Respons tidak
   membocorkan nama, jenis, status, atau keberadaan resource.
5. Server dan RPC memvalidasi ulang owner aktual sebelum mutation.

### Portal Platform

1. Route memanggil `requirePlatformAdmin()` dan memverifikasi role global aktif.
2. Collection dapat menggabungkan semua owner.
3. Detail dan mutation memuat resource berdasarkan ID, memperoleh owner aktual
   dari database, lalu menggunakan scope tersebut untuk seluruh operasi child.
4. Create dan duplicate selalu memakai `createScope = platform`; request browser
   tidak memiliki field owner yang dapat mengubahnya.
5. Mutation resource instansi mencatat bahwa actor Platform melakukan aksi
   lintas owner.

Service role tetap hanya menjadi transport internal. Ia tidak menggantikan
otorisasi actor. RPC mutation menerima identitas actor dan konteks server yang
terpercaya, lalu memverifikasi live role sebelum mengubah data.

## Route dan Pengalaman Pengelolaan

### Portal Platform

Route yang sudah ada dipertahankan:

```text
/platform/skills
/platform/skills/new
/platform/skills/{skillId}
/platform/mcp
/platform/mcp/{connectionId}
/platform/knowledge
/platform/knowledge/{sourceId}
/platform/knowledge/{sourceId}/review
/platform/knowledge/batches/{batchId}
/platform/knowledge/web-scraping
/platform/knowledge/web-scraping/new
/platform/knowledge/web-scraping/results
/platform/knowledge/web-scraping/jobs/{jobId}
/platform/knowledge/web-scraping/runs
/platform/knowledge/web-scraping/runs/{runId}
```

Collection Platform menampilkan gabungan resource dengan:

- label owner pada setiap row atau card;
- filter owner `Semua`, `Platform`, atau satu instansi aktif/nonaktif;
- pencarian, status, pagination, dan count yang konsisten dengan filter owner;
- create action yang selalu membuat resource Platform.

Detail resource menampilkan owner sebagai read-only. Resource instansi tetap
dibuka dalam route family Platform yang sesuai; admin Platform tidak perlu masuk ke
workspace instansi. Link, redirect, breadcrumb, dan revalidation tetap berada
dalam portal tempat operasi dimulai.

Lifecycle yang sudah ada tetap tersedia sesuai jenis resource: create, edit,
publish/unpublish, archive/restore, duplicate, dan delete untuk Skills; health,
discovery, tool activation, credential rotation, dan delete untuk MCP; serta
intake, parse review, edit, retry, publish/unpublish, replacement, scraping,
promotion, dan delete untuk Knowledge/Web Scraping.

### Portal instansi

Route workspace yang ada dipertahankan. Collection tidak menampilkan filter
owner karena seluruh hasil pasti milik instansi tersebut. Resource Platform dan
instansi lain tidak muncul dalam list, selector, pencarian, count, pagination,
filtered-empty state, maupun detail langsung.

### Selector dan Skill Studio

Selector serta panel referensi memakai izin actor yang sama dengan collection:

- admin instansi hanya melihat MCP dan Knowledge instansinya;
- admin Platform dapat melihat seluruh resource, dengan label owner yang jelas.

Hak untuk melihat resource dalam studio tidak mengubah owner Skill yang sedang
diedit dan tidak menciptakan assignment runtime baru.

## Runtime Satu Agent Global

Sistem tetap memiliki tepat satu Agent, yaitu Agent global yang sudah ada.
Tidak ada tabel assignment baru. Loader runtime mengagregasi:

- semua Skill `published`, tidak diarsipkan, dan tidak berperan sebagai system
  workflow internal;
- semua tool MCP `active` dari koneksi `healthy`;
- semua LightRAG mapping Knowledge dalam state `serving`.

Resource Platform selalu eligible berdasarkan lifecycle-nya. Resource instansi
hanya eligible ketika institusi owner aktif. Menonaktifkan instansi tidak
menghapus data, tetapi mengeluarkan seluruh Skill, MCP, dan Knowledge miliknya
dari hasil loader runtime. Mengaktifkan kembali instansi membuat resource yang
masih memenuhi lifecycle kembali eligible.

Permintaan warga tidak memilih scope instansi dan tidak memfilter resource
berdasarkan workspace admin. Agent menggunakan gabungan resource eligible.
Kegagalan satu koneksi MCP hanya memengaruhi tool pada koneksi tersebut dan
tidak menonaktifkan Skill, Knowledge, atau koneksi owner lain.

Citation projection tetap menerima semua mapping serving, tetapi memvalidasi
bahwa source, revision, mapping, Knowledge Space, dan institusi owner masih
eligible. Metadata owner dapat dipakai untuk audit dan diagnosis internal,
tanpa mengubah format citation warga kecuali label sumber yang sudah ada.

## Storage

Bucket tetap private. Prefix baru mengikuti owner resource:

```text
Skill:
platform/{skillId}/{revisionId}/{fileChecksum}
{institutionId}/{skillId}/{revisionId}/{fileChecksum}

Knowledge:
platform/{sourceId}/{immutableArtifactPath}
{institutionId}/{sourceId}/{immutableArtifactPath}

Web Scraping:
platform/{jobId}/{immutableArtifactPath}
{institutionId}/{jobId}/{immutableArtifactPath}
```

Suffix tetap mengikuti konvensi revision/artifact immutable yang sudah ada.
Signed URL hanya dibuat setelah service memverifikasi hak actor terhadap owner
resource. Tidak ada fallback yang membaca prefix `global` setelah cutover.

## Audit dan Cache

Audit event mutation menyimpan:

- actor ID dan actor kind;
- owner scope serta institution ID resource bila ada;
- portal asal (`platform` atau `workspace`);
- penanda aksi lintas owner ketika admin Platform mengubah resource instansi;
- object ID, lifecycle action, hasil, dan metadata aman yang sudah berlaku.

Credential, signed URL, isi dokumen, raw MCP payload, dan external error mentah
tetap dilarang dalam audit metadata.

Invalidasi cache bersifat resource-aware. Mutation dari portal Platform
menginvalidasi halaman Platform dan workspace owner terkait. Mutation dari
workspace menginvalidasi workspace tersebut serta collection/detail Platform.
Cache runtime Agent diinvalidasi ketika perubahan dapat mengubah eligibility.

## Error Handling dan Recovery

- Akses lintas owner oleh admin instansi menghasilkan not-found dan tidak
  melakukan mutation.
- Owner mismatch pada parent/child atau upaya mengganti owner ditolak secara
  atomik.
- Optimistic-lock conflict mempertahankan revision terbaru dan meminta actor
  memuat ulang atau merekonsiliasi perubahan.
- Audit append yang wajib gagal secara fail-closed bersama mutation terkait.
- Storage upload yang gagal dibersihkan bila aman; cleanup yang belum selesai
  menjadi job idempotent yang dapat dicoba ulang.
- Worker parsing, indexing, publication, dan scraping mempertahankan lease,
  retry terbatas, failure code stabil, dan ringkasan error tersanitasi.
- Agent tidak menganggap Knowledge tersedia sebelum mapping mencapai `serving`.
- Tool tidak tersedia sebelum connection `healthy` dan tool `active`.
- Remote mutation MCP dengan hasil ambigu tidak diulang otomatis.

## Destructive Knowledge Cutover

Cutover dilakukan dalam maintenance window dan tidak memiliki jalur membaca
data global lama.

1. Aktifkan maintenance mode untuk Knowledge/Web Scraping, tolak mutation baru,
   dan hentikan worker terkait.
2. Jalankan preflight konektivitas database, Storage, dan LightRAG; pastikan
   worker tidak memiliki lease aktif; catat count resource yang akan dihapus.
3. Hapus seluruh dokumen Knowledge lama dari workspace LightRAG serta job parse
   jarak jauh yang masih ada. `NOT_FOUND` adalah sukses idempotent; kegagalan
   lain memblokir cutover.
4. Hapus seluruh object dari prefix/bucket Knowledge dan Web Scraping lama,
   kemudian verifikasi owned object count nol.
5. Purge seluruh row Knowledge dan Web Scraping lama dalam urutan dependency-
   safe. Purge juga audit event lama yang object domain-nya Knowledge atau Web
   Scraping melalui prosedur cutover terkontrol yang melepas lalu memasang
   kembali audit immutability guard; role aplikasi normal tidak memperoleh hak
   menghapus audit.
6. Ganti singleton `knowledge_spaces(global)` dengan model owner-scoped, buat
   Platform space, lalu pasang ulang FK, constraint, index, RLS, RPC, dan grant.
7. Regenerasi database types dan deploy aplikasi serta worker yang hanya
   memahami model owner-scoped.
8. Verifikasi tidak ada row, object Storage, dokumen LightRAG, RPC, query,
   prefix, atau fallback produksi yang masih memakai Knowledge Space `global`.
9. Mulai worker dan buka kembali mutation.
10. Jalankan smoke test create-to-serving-to-retrieval-to-delete untuk satu
    resource Platform dan satu resource instansi.

Jika satu tahap gagal, layanan pengelolaan dan worker tetap berhenti sampai
tahap tersebut berhasil dan verifikasi clean-state lulus. Skills dan MCP tidak
termasuk purge.

## Testing dan Acceptance

### Database dan migration

- Constraint Skills dan MCP menerima hanya pasangan owner scope/institution ID
  yang valid.
- `knowledge_spaces` memiliki tepat satu Platform space dan paling banyak satu
  space untuk setiap instansi.
- Seluruh tabel Knowledge/Web Scraping produksi memiliki `knowledge_space_id`
  dan tidak mempertahankan singleton-global atau tenant compatibility fallback.
- Foreign key dan RPC menolak relasi child lintas Knowledge Space atau tool
  lintas koneksi.
- Owner tidak dapat diubah setelah resource dibuat.
- Direct authenticated access ke credential, internal queue, mapping, lease,
  dan artifact metadata tetap ditolak.

### Service dan component

- Admin PPID hanya menerima resource PPID pada collection, count, search,
  filter, pagination, selector, dan detail.
- ID resource owner lain menghasilkan not-found pada setiap read dan mutation
  workspace.
- Admin Platform melihat seluruh owner dan dapat mengubah resource Platform
  maupun instansi.
- Create dan duplicate dari portal Platform selalu menghasilkan owner Platform.
- Label dan filter owner konsisten pada Skills, MCP, Knowledge, dan Web
  Scraping.
- Link, redirect, dan breadcrumb tetap berada dalam portal asal.
- Cache mutation terlihat dari portal owner dan portal Platform pada render
  berikutnya.

### Runtime

- Loader satu Agent menggabungkan Skill, MCP, dan Knowledge eligible dari
  Platform serta beberapa instansi aktif.
- Tidak ada assignment atau loader per Agent baru.
- Instansi nonaktif dikeluarkan dari ketiga sumber runtime tanpa menghapus data.
- Reaktivasi mengembalikan resource yang masih memenuhi lifecycle.
- Koneksi MCP tidak sehat hanya mengeluarkan tool koneksi tersebut.
- Citation menolak mapping stale, non-serving, atau milik instansi nonaktif.

### Security

- Browser-supplied owner, institution ID, Knowledge Space ID, atau actor role
  tidak dapat mengubah scope operasi.
- Platform mutation lintas owner dicatat dalam audit.
- Credential MCP, signed URL, isi dokumen, dan error eksternal mentah tidak
  bocor melalui UI, API, audit, atau log.
- Disabled user, membership/institution nonaktif, dan actor tanpa role yang
  disyaratkan tidak dapat mengelola resource.

### End-to-end

1. Buktikan Knowledge lama kosong pada database, Storage, dan LightRAG setelah
   cutover.
2. Buat resource PPID melalui workspace; buktikan hanya PPID dan admin Platform
   yang dapat melihat serta mengubahnya.
3. Buat resource Platform; buktikan resource tidak muncul pada pengelolaan
   instansi tetapi dapat digunakan Agent setelah eligible.
4. Dari portal Platform, edit resource PPID dan verifikasi perubahan terlihat
   di workspace PPID serta audit menandai aksi lintas owner.
5. Publish Skill Platform dan PPID, aktifkan tool dari koneksi sehat keduanya,
   serta publish Knowledge keduanya; buktikan satu Agent memuat semuanya.
6. Nonaktifkan PPID dan buktikan resource PPID hilang dari runtime sementara
   data tetap tersedia bagi admin Platform; aktifkan kembali dan verifikasi
   recovery.
7. Jalankan lifecycle Web Scraping hingga promosi dan buktikan owner tidak
   berubah pada job, artifact, Knowledge source, dan serving mapping.

## Dokumentasi Operasional

Dokumentasi Skills, MCP, Knowledge, Web Scraping, LightRAG, deployment, dan
acceptance harus menjelaskan pemisahan ownership administratif dari runtime
global. Runbook cutover harus menyebutkan secara eksplisit bahwa seluruh
Knowledge/Web Scraping lama dihapus tanpa backup aplikasi dan aktivasi model
baru diblokir sampai database, Storage, LightRAG, dan code-scan sama-sama
bersih.
