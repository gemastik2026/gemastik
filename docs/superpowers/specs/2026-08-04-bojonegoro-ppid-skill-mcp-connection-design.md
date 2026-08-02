# Skill PPID Bojonegoro dan Koneksi MCP

**Tanggal:** 2026-08-04  
**Status:** Disetujui untuk implementasi

## Tujuan

Membuat global agent Bojonegoro mampu membantu warga mengakses layanan PPID
melalui MCP PPID yang terhubung dan sehat. Skill harus memakai tool hasil
discovery MCP nyata, memberi jawaban berbasis hasil resmi PPID, dan menjaga
konfirmasi eksplisit sebelum operasi tulis.

## Cakupan

Publish tiga skill terfokus pada global agent:

1. **Permohonan Informasi Publik** — mencari informasi yang sudah terbuka dan
   menyiapkan atau mengirim permohonan baru.
2. **Pelacakan Status Permohonan** — memeriksa status berdasarkan nomor tiket.
3. **Pengajuan Keberatan** — memverifikasi permohonan dan menyiapkan atau
   mengirim keberatan kepada Atasan PPID.

Operasi statistik layanan dapat dipakai untuk pertanyaan agregat yang layak
ditampilkan kepada warga. Pembuatan skill payung baru dan perubahan arsitektur
global agent tidak termasuk cakupan.

## Arsitektur

Gunakan `systems/platform/web/scripts/bootstrap-ppid-mvp.ts` sebagai batas
provisioning. Bootstrap harus:

1. menyinkronkan koneksi bernama `PPID Adapter` ke endpoint
   `http://ppid-mcp-server:8001/mcp` pada lingkungan Compose saat ini;
2. mengautentikasi menggunakan token dari environment, tanpa menulis token ke
   source, log, transcript, atau respons warga;
3. memastikan health koneksi sehat dan discovery menghasilkan tepat tujuh tool;
4. mengambil ID tool hasil discovery, bukan membuat ID atau schema palsu;
5. membuat atau memperbarui package skill melalui Skill lifecycle;
6. mem-publish tiga skill untuk `GLOBAL_AGENT_ID`; dan
7. memverifikasi postcondition melalui `loadLiveGovAgent`.

Setiap package memiliki `SKILL.md` yang ringkas serta dua referensi:
`references/alur-layanan.md` dan `references/data-dan-tool.md`. Detail yang
tidak diperlukan pada setiap turn tetap berada di referensi untuk mengikuti
progressive disclosure. Jangan menambah README atau dokumentasi paket yang
tidak dipakai runtime.

## Pemetaan MCP

| Skill | Operasi baca | Operasi tulis |
| --- | --- | --- |
| Permohonan Informasi Publik | `ppid.search_public_information`, `ppid.validate_information_request` | `ppid.create_information_request` |
| Pelacakan Status Permohonan | `ppid.lookup_status`, `ppid.reconcile_information_request` | — |
| Pengajuan Keberatan | `ppid.lookup_status` | `ppid.create_objection` |

`ppid.get_service_statistics` dipakai hanya untuk permintaan statistik agregat
yang boleh disampaikan kepada warga. Semua nama dan ID runtime harus berasal
dari discovery koneksi sehat.

## Alur warga

### Permohonan informasi

Jawab dari pencarian informasi publik jika informasi sudah tersedia. Jika warga
memerlukan pengajuan baru, kumpulkan field secara bertahap, validasi draft,
tampilkan ringkasan, lalu minta persetujuan dan konfirmasi eksplisit sebelum
memanggil operasi tulis. KTP wajib dipenuhi sesuai policy MCP; lampiran lain
dipakai hanya jika policy mengizinkan.

### Pelacakan status

Utamakan nomor tiket. Panggil lookup dan jelaskan hanya status yang dikembalikan
PPID. Rekonsiliasi boleh dipakai sebagai operasi baca untuk mengonfirmasi hasil,
tetapi jangan menyimpulkan bahwa permohonan tidak ada hanya karena MCP sedang
tidak tersedia.

### Pengajuan keberatan

Verifikasi nomor permohonan dengan lookup, kumpulkan identitas dan dasar
keberatan, tampilkan ringkasan, lalu minta persetujuan dan konfirmasi eksplisit
sebelum mengirim keberatan.

## Keamanan dan error handling

- Jangan mengarang nomor tiket, status, hasil pencarian, atau keberhasilan
  pendaftaran.
- Jangan mengulang NIK dalam respons; minta dan teruskan hanya ketika field
  tool memerlukannya.
- Jangan memanggil operasi tulis sebelum review dan konfirmasi eksplisit.
- Jika health, auth, rate limit, atau kontrak MCP gagal, hentikan alur dan
  tampilkan pesan layanan sementara serta handoff/kontak PPID yang tersedia.
- Jika hasil mutasi tidak pasti, jangan retry otomatis. Rekonsiliasi dengan
  idempotency key atau serahkan ke petugas.
- Jangan menampilkan detail credential, error internal, raw tool payload, atau
  data lampiran kepada warga.

## Verifikasi

1. Unit-test builder untuk tiga nama skill, tujuh tool, field wajib, package
   references, dan confirmation gate operasi tulis.
2. Jalankan validator skill-creator pada setiap `SKILL.md` dan pemeriksaan
   package lifecycle platform.
3. Jalankan sync nyata terhadap endpoint PPID; publish tidak boleh terjadi jika
   health atau discovery gagal.
4. Verifikasi `loadLiveGovAgent` melihat tiga skill aktif dan tujuh tool PPID
   yang tersedia.
5. Forward-test alur baca dan simulasi persiapan tanpa memanggil operasi tulis:
   pencarian informasi publik, status dengan nomor tiket fiktif, dan persiapan
   keberatan.
6. Laporkan hanya connection ID, discovery revision, nama skill, dan hasil
   verifikasi; redaksi token, URL credential, NIK, serta isi data pribadi.

## Batasan implementasi

Provisioning boleh memperbarui record koneksi dan package skill yang memang
berada dalam scope Bojonegoro. Ia tidak boleh membuat permohonan warga sungguhan
sebagai bagian dari test atau demo. Perubahan kerja pengguna yang sudah ada di
worktree tidak disentuh.
