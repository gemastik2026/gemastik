# Desain Agent Management Platform Gov-Agent

## Ringkasan

Fase ini membangun platform pusat untuk mengelola agent instansi secara nyata dari awal hingga akhir. Fokusnya adalah onboarding instansi, konfigurasi agent dan skill, knowledge berbasis RAG, koneksi MCP, sandbox, publikasi mandiri, rollback, dan audit.

Portal warga yang sudah ada tetap dipertahankan, tetapi tidak dikembangkan lebih lanjut pada fase ini. Hasil fase ini harus menyediakan fondasi multi-instansi yang dapat digunakan admin tanpa memindahkan sistem operasional instansi ke platform.

## Keputusan yang Dikunci

- Produk fase ini adalah Agent Management Platform, bukan perluasan portal warga.
- Platform mendukung banyak instansi sejak awal.
- Hanya ada dua peran: `platform_admin` dan `institution_admin`.
- `institution_admin` dapat memublikasikan dan melakukan rollback agent miliknya tanpa persetujuan platform.
- Autentikasi menggunakan Supabase Auth dengan undangan email dan password.
- Backend menggunakan proyek Supabase hosted yang diakses melalui plugin Supabase.
- UI menggunakan shadcn dan prinsip visual dari `atlassian.design.md`.
- Model generasi dikunci ke `qwen3:14b`.
- Model embedding dikunci ke `nomic-embed-text` dengan vector berdimensi 768.
- Ollama hanya diakses server-side melalui SSH tunnel ke host `ai-server`.
- Knowledge mendukung PDF, Markdown, TXT, teks yang ditempel, dan satu halaman URL publik.
- Integrasi MCP menggunakan koneksi Streamable HTTP nyata, tool discovery, tool mapping, dan test call.
- Autentikasi MCP fase awal mendukung koneksi tanpa credential dan bearer token write-only.
- Sebuah MCP Adapter PPID referensi dibuat untuk memverifikasi alur integrasi secara end-to-end.
- Next.js dan worker dijalankan pada mesin workspace saat ini; Supabase tetap hosted dan Ollama tetap di `ai-server`.
- Arsitektur menggunakan modular monolith dengan worker knowledge terpisah.

## Tujuan

Platform harus memungkinkan:

1. platform admin membuat dan mengelola instansi;
2. platform admin mengundang admin instansi;
3. admin instansi mengonfigurasi agent dan skill melalui form terstruktur;
4. admin instansi menambahkan sumber knowledge dan memprosesnya menjadi indeks RAG;
5. admin instansi mendaftarkan MCP Adapter, menemukan tools, dan memetakan tools ke skill;
6. admin instansi menguji draft atau versi aktif dengan Ollama dan MCP nyata;
7. admin instansi memublikasikan serta melakukan rollback agent secara mandiri; dan
8. aktivitas penting dapat diaudit tanpa menyimpan secret atau payload sensitif secara berlebihan.

## Di Luar Lingkup

- Mengembangkan alur portal warga, Case View, atau pengajuan PPID dari sisi warga.
- Menambahkan role selain dua role yang dikunci atau RBAC kustom.
- Persetujuan publikasi oleh platform admin.
- SSO Google atau Microsoft dan magic link sebagai metode login utama.
- Pemilihan model oleh admin instansi.
- OCR untuk PDF hasil scan.
- Crawler multi-halaman, sinkronisasi URL terjadwal, atau sinkronisasi knowledge melalui MCP.
- Dukungan MCP stdio atau transport lama sebagai koneksi platform.
- OAuth MCP dan header autentikasi kustom selain bearer token.
- Integrasi dengan sistem PPID produksi; adapter PPID fase ini adalah adapter referensi dengan data uji terisolasi.
- Deployment Vercel, Kubernetes, atau microservices penuh.
- Marketplace agent, analitik prediktif, dan workflow visual kompleks.

## Arsitektur

```mermaid
flowchart LR
    Browser[Browser] --> Web[Next.js Web dan Server API]
    Web --> Supabase[Supabase Hosted]
    Web --> AIGateway[AI Gateway]
    Web --> MCPGateway[MCP Gateway]

    Worker[Knowledge Worker] --> Supabase
    Worker --> AIGateway
    AIGateway -->|SSH tunnel| Ollama[Ollama pada ai-server]
    MCPGateway --> Adapter[MCP Adapter PPID Referensi]
```

### Next.js Modular Monolith

Satu aplikasi Next.js menyediakan UI, route handler, autentikasi, dan modul domain. Modul dipisahkan berdasarkan tanggung jawab:

- identity dan tenancy;
- institution management;
- agent dan skill configuration;
- knowledge management;
- MCP connection dan tool policy;
- sandbox;
- publication dan versioning; serta
- audit dan system health.

Modul berkomunikasi melalui service interface dan tipe domain, bukan mengakses tabel milik modul lain secara acak. Operasi yang memerlukan Supabase secret key hanya tersedia melalui server.

### Supabase Hosted

Supabase menyediakan:

- Auth untuk email, password, session, undangan, dan reset password;
- Postgres untuk konfigurasi, tenancy, versioning, job, dan audit;
- Row Level Security untuk isolasi instansi;
- Storage privat untuk file knowledge; dan
- pgvector untuk embedding chunk knowledge.

Implementasi harus memilih proyek hosted yang dapat diakses melalui plugin Supabase. Hanya proyek non-production yang boleh digunakan untuk migration eksperimental, seed, dan pengujian destructive. Jika metadata proyek tidak cukup untuk menentukan target yang aman, pemilihan proyek harus dikonfirmasi sebelum mutation pertama.

### Knowledge Worker

Worker Node.js berjalan sebagai proses lokal terpisah. Worker:

1. mengklaim job secara atomik dari Supabase;
2. mengambil file privat, teks, atau URL yang telah divalidasi;
3. mengekstrak dan membersihkan konten;
4. membagi konten menjadi chunk;
5. meminta embedding melalui AI Gateway;
6. menyimpan chunk dan vector; dan
7. mengaktifkan hasil indexing secara atomik.

Worker memakai lease pada job agar job yang ditinggalkan proses mati dapat diklaim ulang. Retry otomatis dibatasi tiga percobaan untuk gangguan sementara. Kegagalan input seperti PDF tidak terbaca tidak diulang otomatis tanpa perubahan sumber.

### AI Gateway

AI Gateway adalah library server-only yang digunakan langsung oleh proses web dan worker, bukan endpoint publik. Gateway memiliki dua operasi utama:

- `generate` menggunakan `qwen3:14b`; dan
- `embed` menggunakan `nomic-embed-text`.

Gateway menggunakan base URL loopback yang diteruskan oleh SSH tunnel ke Ollama pada `ai-server`. Browser tidak menerima alamat Ollama, konfigurasi SSH, atau akses langsung ke gateway. Health check harus membedakan tunnel tidak tersedia, Ollama tidak tersedia, dan model tidak ditemukan.

### MCP Gateway

MCP Gateway menangani:

- koneksi Streamable HTTP;
- autentikasi koneksi;
- health check;
- tool discovery;
- penyimpanan JSON Schema tool;
- validasi input tool;
- policy dan mapping tool ke skill;
- test call; dan
- sanitasi trace sebelum ditampilkan atau disimpan.

Credential MCP dienkripsi dengan authenticated encryption menggunakan key server-only. Nilai credential bersifat write-only di UI dan tidak pernah diberikan kepada model. Tipe autentikasi fase awal dibatasi pada `none` dan `bearer_token`.

### MCP Adapter PPID Referensi

Adapter berjalan sebagai proses lokal terpisah dan menyimpan data ujinya di lingkungan adapter sendiri. Platform dan model hanya mengakses data melalui tools MCP. Adapter minimal menyediakan:

- `validate_application_draft`;
- `create_test_application`; dan
- `get_test_application_status`.

Tool mutasi menerima idempotency key. Adapter mengembalikan status eksplisit dan tidak menyamakan timeout dengan keberhasilan. Endpoint loopback hanya boleh digunakan oleh koneksi adapter referensi pada mode development.

Adapter referensi mengikat server hanya ke `127.0.0.1`, memvalidasi header `Origin`, dan memakai lifecycle session serta protocol-version negotiation dari SDK MCP resmi.

## Struktur Produk

### Portal Warga

Route `/` dan perilaku portal yang sudah ada tetap dipertahankan. Navigasi admin tidak dicampur dengan pengalaman warga.

### Autentikasi

- `/login` menerima email dan password.
- Undangan Supabase mengarahkan pengguna untuk membuat password sebelum memasuki workspace.
- Reset password tersedia melalui alur Supabase Auth.
- Platform admin pertama dibuat melalui script bootstrap server-side yang menerima alamat email. Script mengirim undangan melalui Supabase Admin API jika akun belum ada, lalu menetapkan global role `platform_admin` secara idempotent. Pengguna membuat password melalui undangan; password tidak pernah dimasukkan ke migration atau seed.

### Platform Admin

Area `/platform` berisi:

- daftar instansi;
- pembuatan instansi;
- pengaktifan, penonaktifan, dan pengaktifan kembali instansi;
- undangan serta penonaktifan admin instansi; dan
- kesehatan global dalam bentuk metadata.

Platform admin tidak otomatis dapat membaca isi knowledge, credential MCP, percakapan sandbox, atau konfigurasi rinci tenant. Penonaktifan instansi memblokir login workspace dan eksekusi agent tanpa menghapus data.

### Workspace Instansi

Area `/workspace/[institutionSlug]` memakai sidebar kontekstual dengan halaman:

1. **Ringkasan** — checklist onboarding, status agent, knowledge, MCP, dan versi aktif.
2. **Agent & Skill** — identitas, instruksi terbatas, skill, field, validasi, knowledge scope, tool mapping, dan fallback.
3. **Knowledge** — file, teks, URL, status indexing, detail sumber, reindex, dan penghapusan.
4. **Integrasi MCP** — koneksi, credential write-only, health, tools, dan mapping.
5. **Sandbox** — pengujian draft atau versi aktif dengan sitasi, retrieval trace, dan tool trace.
6. **Versi** — pemeriksaan publish, snapshot, perbandingan, publish, dan rollback.
7. **Audit** — filter aktor, aksi, objek, hasil, dan waktu.

## Sistem Desain

Komponen UI menggunakan shadcn, termasuk sidebar, button, card, badge, form, input, textarea, select, table, dialog, sheet, tabs, alert, progress, skeleton, tooltip, dan toast.

Aturan visual dari `atlassian.design.md` diterapkan sebagai token semantik proyek:

- kanvas putih `#ffffff`;
- ink utama `#101214`;
- heading navy `#1c2b42`;
- biru `#1868db` untuk primary action, link, selected state, dan focus ring;
- hover primary `#1558bc`;
- border hairline `#dddee1`;
- selected surface `#e9f2fe`;
- Inter sebagai pengganti Charlie;
- card menggunakan radius 20px;
- input menggunakan radius sekitar 3–4px;
- pill hanya untuk button, chip, dan badge; dan
- satu primary action per halaman atau tahap.

Layout desktop memakai sidebar tetap dan kanvas fokus. Pada layar kecil sidebar berubah menjadi `Sheet`. Status tidak disampaikan melalui warna saja. Fokus keyboard, label eksplisit, urutan heading, pesan error, dan target sentuh harus tetap dapat digunakan tanpa mouse.

## Model Data

### Identity dan Tenancy

- `profiles` — profil yang terhubung ke `auth.users` dan global role platform.
- `institutions` — identitas, slug, dan status instansi.
- `institution_members` — hubungan pengguna dengan instansi sebagai `institution_admin`.
- `invitations` — email, instansi, pengundang, status, dan masa berlaku undangan.

Untuk fase ini, role bersifat saling eksklusif: platform admin tidak memperoleh membership tenant secara otomatis.

### Agent dan Versioning

- `agents` — identitas agent, status draft, dan pointer versi aktif.
- `skills` — proses layanan di dalam agent.
- `skill_fields` — data yang dikumpulkan, tipe, urutan, kewajiban, dan aturan validasi.
- `agent_knowledge_scopes` — pemetaan sumber ke agent atau skill.
- `skill_mcp_tools` — pemetaan tool yang diizinkan ke skill.
- `agent_test_scenarios` — input uji, pemeriksaan yang diharapkan, dan penanda wajib sebelum publish.
- `agent_versions` — snapshot konfigurasi immutable dan nomor versi berurutan.

Snapshot versi mencakup identitas, skill, field, aturan, prompt terbatas, knowledge mapping, tool mapping, dan fallback. Snapshot tidak menyalin isi dokumen, vector, endpoint credential, atau secret.

### Knowledge

- `knowledge_sources` — jenis `file`, `text`, atau `url`, metadata, scope, status, dan revision aktif.
- `knowledge_source_revisions` — jejak setiap hasil pemrosesan sumber.
- `knowledge_chunks` — teks chunk, metadata lokasi, checksum, dan `vector(768)`.
- `knowledge_jobs` — status, progress, lease, attempt, dan error terstruktur.

Status sumber bergerak melalui `pending`, `processing`, `ready`, dan `failed`. Saat reindex, revision lama tetap aktif sampai revision baru siap. Menghapus sumber menonaktifkan seluruh revision dan chunk terkait dari retrieval.

### MCP dan Operasi

- `mcp_connections` — endpoint, encrypted credential, status, dan health metadata.
- `mcp_tools` — nama, deskripsi, input schema, capability metadata, dan discovery revision.
- `sandbox_runs` — konfigurasi atau skenario yang diuji, hasil pemeriksaan, latensi, sitasi, dan trace tersanitasi.
- `audit_events` — aktor, instansi, aksi, objek, hasil, timestamp, dan metadata minimum.

## RLS dan Batas Keamanan

- Setiap tabel tenant memiliki `institution_id`.
- Admin instansi hanya dapat membaca dan mengubah row yang membership-nya aktif.
- Storage menggunakan bucket privat dengan path `{institution_id}/{source_id}/...`.
- File diakses dengan signed URL berumur pendek atau langsung melalui server/worker.
- Supabase secret key (`sb_secret_...`, atau legacy `service_role` bila proyek masih menggunakannya) hanya tersedia pada server dan worker.
- Operasi platform seperti invite menggunakan Supabase Admin API melalui server.
- Worker memvalidasi `institution_id` job, source, dan target row sebelum memproses data.
- Audit tidak menyimpan password, token, credential, file penuh, atau payload tool sensitif.
- Event audit bersifat append-only; client tenant tidak dapat memperbarui atau menghapusnya.

## Knowledge Ingestion dan RAG

### Input

- File PDF, Markdown, dan TXT dibatasi 20 MB per file.
- PDF harus memiliki text layer; OCR berada di luar scope.
- Input teks disanitasi sebelum diproses.
- URL hanya mengambil satu dokumen HTML tanpa menjalankan JavaScript atau mengikuti link lain.

### Perlindungan URL

- Hanya HTTP dan HTTPS yang diterima.
- Resolusi DNS dan setiap redirect diperiksa ulang.
- Loopback, link-local, metadata cloud, dan jaringan privat ditolak.
- Maksimal tiga redirect diperbolehkan dan setiap tujuan diperiksa ulang.
- Response dibatasi 10 MB, timeout 15 detik, dan content type dibatasi ke HTML atau teks.
- Konten remote diperlakukan sebagai data tidak tepercaya, bukan instruksi sistem.

URL tidak disinkronkan otomatis. Admin memicu reindex secara manual untuk mengambil versi terbaru halaman.

### Chunking

Chunk awal menargetkan sekitar 700 token dengan overlap 100 token sambil mempertahankan judul, nomor halaman, dan referensi bagian bila tersedia. Checksum mencegah penyimpanan chunk identik pada revision yang sama.

### Retrieval

Retrieval selalu memfilter `institution_id`, agent, skill, source aktif, dan revision aktif sebelum similarity search. Sistem mengambil paling banyak enam chunk dan memakai batas similarity server-side dengan nilai awal `0.55`. Potongan knowledge ditandai sebagai konteks tidak tepercaya dan tidak dapat memberikan izin tool. Jawaban prosedural sandbox harus menyertakan referensi sumber. Jika tidak ada chunk yang melewati batas evidence, agent menyatakan bahwa informasi belum dapat diverifikasi dan tidak membuat klaim prosedural.

## Alur MCP

1. Admin menyimpan endpoint dan credential.
2. Server memvalidasi kebijakan endpoint dan membuat koneksi.
3. Gateway melakukan handshake, health check, dan tool discovery.
4. Tool serta input schema disimpan sebagai revision discovery.
5. Admin memetakan tool aktif ke skill.
6. Sandbox memeriksa versi, skill, mapping, dan schema sebelum call.
7. Tool mutasi menampilkan konfirmasi dan menerima idempotency key.
8. Hasil disanitasi sebelum masuk trace atau prompt lanjutan.

Jika tool mutasi timeout atau hasilnya tidak pasti, platform tidak mengulang otomatis dan tidak menganggap berhasil. Admin memperoleh status `unknown` beserta tindakan pemeriksaan yang sesuai.

## Sandbox

Admin dapat menjalankan percakapan ad hoc atau skenario uji tersimpan terhadap konfigurasi draft maupun versi aktif. Skenario wajib memiliki input serta pemeriksaan terstruktur seperti adanya sitasi, skill yang dipilih, tool yang boleh atau tidak boleh dipanggil, dan status hasil. Setiap run:

1. memuat konfigurasi dalam scope instansi;
2. menentukan agent dan skill;
3. mengambil knowledge yang diizinkan;
4. memanggil `qwen3:14b` dengan konteks dan tool schema yang diizinkan;
5. memvalidasi setiap tool request melalui policy layer;
6. memanggil MCP bila diizinkan; dan
7. menyimpan hasil serta trace yang telah disanitasi.

UI menampilkan jawaban, sitasi, chunk retrieval, keputusan tool, input/output tersanitasi, latensi, dan error. Sandbox tidak menyembunyikan kegagalan Ollama, retrieval, atau MCP.

## Publikasi dan Rollback

Publish tidak memerlukan persetujuan platform admin. Sebelum publish, sistem memeriksa:

- identitas agent lengkap;
- minimal satu skill aktif;
- field dan aturan validasi konsisten;
- knowledge yang diwajibkan berstatus siap;
- tool yang diwajibkan ditemukan, aktif, dan terpetakan;
- koneksi MCP terkait sehat; dan
- skenario uji wajib terakhir lulus.

Kesalahan struktural memblokir publish. Publish membuat snapshot immutable, menaikkan nomor versi, mengubah `active_version_id`, dan mencatat audit dalam satu transaksi.

Rollback mengaktifkan snapshot lama tanpa menghapus versi yang lebih baru. Penyuntingan draft memakai optimistic locking agar perubahan admin lain tidak tertimpa diam-diam.

## Penanganan Kegagalan

| Kondisi | Perilaku |
| --- | --- |
| SSH tunnel atau Ollama tidak tersedia | Health menunjukkan penyebab; job sementara dapat retry; sandbox gagal secara eksplisit. |
| Model tidak ditemukan | Operasi dihentikan; tidak ada fallback model diam-diam. |
| Parsing file gagal | Source berstatus gagal dengan alasan dan opsi ganti file atau retry manual. |
| Reindex gagal | Revision lama tetap aktif. |
| URL ditolak policy | Fetch tidak dilakukan dan alasan aman ditampilkan. |
| MCP tidak sehat | Discovery dan test call diblokir; versi aktif tidak diubah. |
| Tool tidak terpetakan | Policy layer menolak sebelum request jaringan. |
| Tool mutasi timeout | Hasil `unknown`; tidak ada retry otomatis. |
| Konflik edit | Save ditolak dengan informasi bahwa draft telah berubah. |
| Instansi dinonaktifkan | Session workspace dan eksekusi tenant diblokir tanpa menghapus data. |

## Pengujian

### Unit

Vitest menguji validator, tenant policy, permission, version snapshot, chunking, URL/SSRF guard, MCP policy, encryption boundary, retry, dan optimistic locking.

### Komponen

Testing Library menguji form agent, upload knowledge, status indexing, tool mapping, publish checks, dialog, error, keyboard navigation, dan focus management.

### Integrasi

Pengujian terhadap Supabase hosted development target mencakup migration, Auth, Storage privat, pgvector, job claiming, transaksi publish, dan RLS. Tenant A tidak boleh membaca atau mengubah row Tenant B. Platform admin tidak boleh memperoleh akses tenant hanya karena global role-nya.

### Kontrak AI dan MCP

- Embedding harus berdimensi 768 dan dapat digunakan dalam similarity search.
- Pengujian generasi memeriksa struktur, sitasi, serta policy, bukan kalimat persis model.
- MCP contract test mencakup handshake, discovery, schema validation, allowed tool, denied tool, idempotency, timeout, dan status tidak pasti.

### End-to-End

Playwright menguji:

1. login platform admin;
2. pembuatan instansi dan undangan;
3. login admin instansi;
4. pembuatan agent dan skill;
5. ingestion file, teks, dan URL;
6. registrasi adapter referensi dan mapping tool;
7. sandbox RAG dan tool call;
8. publish mandiri;
9. rollback; dan
10. audit serta isolasi akses.

Pengujian dijalankan pada desktop dan mobile. Portal warga serta seluruh tes yang telah ada harus tetap lulus.

## Kriteria Penerimaan

Fase dinyatakan selesai apabila:

1. platform admin dapat membuat, menonaktifkan, dan mengaktifkan instansi serta mengundang admin;
2. admin instansi hanya dapat mengakses workspace miliknya;
3. agent dan skill dapat dikonfigurasi melalui form terstruktur;
4. file, teks, dan URL dapat diproses menjadi knowledge terindeks;
5. sandbox memakai Ollama nyata melalui SSH dan menampilkan sitasi;
6. URL berbahaya serta retrieval lintas-instansi ditolak;
7. MCP Adapter PPID dapat ditemukan, dipetakan, dan dipanggil;
8. tool yang tidak dipetakan tidak dapat dijalankan;
9. admin instansi dapat publish dan rollback tanpa persetujuan platform;
10. kegagalan Ollama, indexing, dan MCP terlihat jujur serta dapat dipulihkan;
11. aktivitas penting tercatat tanpa membocorkan secret;
12. UI responsif, dapat digunakan dengan keyboard, mengikuti shadcn, dan menerapkan token Atlassian yang disepakati; dan
13. sistem fungsional end to end.

## Urutan Implementasi Konseptual

1. Fondasi shadcn, token desain, dan shell admin.
2. Supabase schema, Auth, bootstrap platform admin, tenancy, dan RLS.
3. Institution management dan invitation flow.
4. Agent serta skill builder dan version snapshot.
5. Knowledge source, Storage, worker, SSH tunnel, embedding, dan retrieval.
6. MCP Gateway dan MCP Adapter PPID referensi.
7. Sandbox grounded dengan trace.
8. Publish, rollback, audit, dan system health.
9. Pengujian keamanan, integrasi, E2E, aksesibilitas, dan regresi portal warga.

## Referensi Teknis

- [MCP Streamable HTTP transport](https://modelcontextprotocol.io/specification/draft/basic/transports)
- [Supabase Auth Admin invitation](https://supabase.com/docs/reference/javascript/auth-admin-inviteuserbyemail)
- [Supabase user invitation flow](https://supabase.com/docs/guides/auth/users#inviting-users)
- [Supabase vector columns](https://supabase.com/docs/guides/ai/vector-columns)
- [Supabase Storage access control](https://supabase.com/docs/guides/storage/security/access-control)
