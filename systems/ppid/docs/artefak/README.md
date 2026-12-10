# Artefak Desain Portal Layanan PPID

Artefak ini menggambarkan portal PPID yang berfokus pada tiga layanan:

1. Permohonan Informasi;
2. Keberatan Informasi; dan
3. Data Permohonan Informasi selesai untuk transparansi publik.

Masyarakat mengakses seluruh layanan tanpa akun. Admin yang terautentikasi
memproses permohonan dan memberikan tanggapan tertulis atas keberatan. Arsip
publik dibentuk oleh backend dari field aman dan tidak pernah mengembalikan
identitas, kontak, atau dokumen pemohon.

Frontend/Nginx hanya berkomunikasi dengan API NestJS. API NestJS menyimpan
metadata di PostgreSQL PPID mandiri (schema `ppid`) serta dokumen privat di
volume upload. Tidak ada Data API atau layanan database terkelola eksternal;
seluruh akses database melewati TypeORM di dalam proses API.

Tidak ada CMS artikel, chatbot, AI/RAG, vector database, cache sesi, atau
pengambil konten otomatis dalam arsitektur runtime.

Isi folder:

- `architecture/system-architecture.puml`: batas container dan aliran data;
- `use-case/use-case-diagram.puml`: layanan masyarakat dan admin;
- `activity-diagram/portal-ppid.puml`: pilihan alur tiga layanan;
- `sequence-diagram/request-processing.puml`: pemrosesan permohonan;
- `sequence-diagram/objection-and-archive.puml`: keberatan dan arsip aman;
- `class-diagram/class-diagram.puml`: entitas domain;
- `database-design/schema.md`: tabel, relasi, dan aturan privasi;
- `user-story/user-stories.md`: kebutuhan pengguna.
