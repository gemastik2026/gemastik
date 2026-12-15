# Artefak Desain Portal Layanan PPID

[PPID](../../README.md) · [Skenario BDD](../bdd/README.md)

Artefak ini menggambarkan portal PPID yang mencakup tiga layanan berikut.

1. Permohonan Informasi,
2. Keberatan Informasi, dan
3. Data Permohonan Informasi selesai untuk transparansi publik.

Masyarakat mengakses seluruh layanan tanpa akun. Admin yang terautentikasi
memproses permohonan dan memberikan tanggapan tertulis atas keberatan. Arsip
publik dibentuk oleh backend dari field aman dan tidak pernah mengembalikan
identitas, kontak, atau dokumen pemohon.

Frontend/Nginx hanya berkomunikasi dengan API NestJS. API NestJS menyimpan
metadata di PostgreSQL PPID mandiri (schema `ppid`) serta dokumen privat di
volume upload. Akses database menggunakan TypeORM di dalam API.

## Daftar artefak

- [batas container dan aliran data](architecture/system-architecture.puml)
- [layanan masyarakat dan admin](use-case/use-case-diagram.puml)
- [pilihan alur tiga layanan](activity-diagram/portal-ppid.puml)
- [pemrosesan permohonan](sequence-diagram/request-processing.puml)
- [keberatan dan arsip aman](sequence-diagram/objection-and-archive.puml)
- [entitas domain](class-diagram/class-diagram.puml)
- [tabel, relasi, dan aturan privasi](database-design/schema.md)
- [kebutuhan pengguna](user-story/user-stories.md)
