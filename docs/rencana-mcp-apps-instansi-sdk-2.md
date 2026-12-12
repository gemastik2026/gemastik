# Rencana MCP Apps untuk seluruh layanan instansi dengan SDK 2.x

- **Status** · Rencana implementasi, 12 Desember 2026
- **Cakupan** · Gov-Agent, PPID, Dukcapil, dan DPMPTSP
- **Target** · 12 layanan warga, terdiri dari 8 pengajuan, 3 pelacakan status, dan 1 pencarian informasi publik.

## Instruksi untuk satu agen /goal

Buka worktree `C:\Users\faishal\Documents\gemastik-mcp-apps` di Codex. Kirim perintah berikut dalam satu pesan. Gunakan perintah yang sama untuk melanjutkan sesi yang terputus setelah sesi lama berhenti.

```text
/goal Implementasikan tahap 0–6 di docs/rencana-mcp-apps-instansi-sdk-2.md sampai seluruh kriteria selesai terbukti. Kerjakan hanya di C:\Users\faishal\Documents\gemastik-mcp-apps pada branch fitur/mcp-apps-sdk-2. Gunakan MCP SDK 2.x, isolasi lingkungan uji, perbarui checklist dan bukti, lalu commit lokal per tahap. Jangan mengubah worktree lain, push, merge ke main, atau deploy. Laporkan SHA, hasil 12 layanan, dan hambatan tersisa.
```

Satu agen menangani seluruh rencana ini. Agen lain mengerjakan hasil brainstorming berbeda di branch dan worktree masing-masing. Jalankan tahap berurutan sampai verifikasi selesai tanpa menunggu persetujuan rutin antartahap. Baca `AGENTS.md` yang berlaku dan gunakan skill `add-app-to-server`, `create-mcp-app`, serta `convert-web-app` sesuai kebutuhan.

## Tahap 0 · Pastikan pekerjaan dan pengujian terisolasi

### Worktree dan batas perubahan

- [x] Worktree `gemastik-mcp-apps` terdaftar pada branch `fitur/mcp-apps-sdk-2` dengan basis `64a34d5`. Gunakan kembali direktori dan riwayat ini.
- [x] Di awal setiap sesi, jalankan pemeriksaan berikut sebelum menulis berkas. Pastikan semua perintah dan patch berikutnya menggunakan root tersebut, termasuk setelah membuka terminal baru.

```powershell
$root = 'C:\Users\faishal\Documents\gemastik-mcp-apps'
Set-Location -LiteralPath $root -ErrorAction Stop
$top = git rev-parse --show-toplevel
$branch = git branch --show-current
if ($top -ne $root.Replace('\', '/') -or $branch -ne 'fitur/mcp-apps-sdk-2') {
    throw 'Periksa lokasi dan branch worktree MCP Apps.'
}
git worktree list
git status --short --branch
git log -3 --oneline
git diff --name-only 64a34d5...HEAD
```

- [x] Tinjau perubahan lokal, commit terakhir, checklist, dan bukti sebelum melanjutkan. Pertahankan pekerjaan yang belum di-commit. Bila ada penulis lain yang aktif di worktree ini, hentikan penulisan dan laporkan konflik. Jangan mengambil alih cabang, menjalankan `git worktree prune`, atau menghapus worktree lain.
- [x] Batasi perubahan pada MCP Apps, jalur Gov-Agent, API instansi yang diperlukan, dependensi, build, pengujian, dan dokumentasi terkait. Hindari perubahan dashboard admin, penggantian backend platform, dan refaktor lain di luar rencana. Periksa titik temu dengan fitur lain pada manifest, lockfile, migrasi, gateway, dan autentikasi. Catat potensi konflik untuk pengelola integrasi.
- [x] Gunakan Node 22 dan npm 10 lokal untuk proses ini. Jalankan `npm ci` dari root worktree. Pisahkan `node_modules`, hasil build, konfigurasi lokal, dan data uji. Jangan mengubah versi runtime global yang dipakai sesi lain.

### Docker, database, dan AI Plane

- [x] Gunakan nama proyek `gemastik-mcp-apps` untuk setiap proses Compose, termasuk skrip turunan. Tetapkan `COMPOSE_PROJECT_NAME` pada sesi PowerShell. Siapkan `.env` lokal dari contoh dengan kredensial uji dan override di `.data/compose.mcp-apps.yml`. Kedua berkas diabaikan Git.
- [x] Ganti `PLATFORM_POSTGRES_VOLUME` dan `PLATFORM_SEAWEEDFS_VOLUME` dengan nama khusus proyek. Override `networks.default.name` menjadi `gemastik-mcp-apps_default` karena [Compose Platform](../systems/platform/compose.yml) menetapkan `gemastik_default` secara eksplisit. Periksa juga semua volume, bind mount, URL database, dan penyimpanan lampiran sebelum migrasi atau seed.
- [x] Pilih port host yang bebas, termasuk untuk web, API, MCP, PostgreSQL, dan SeaweedFS. Ganti pemetaan tetap 8000, 5173, 8100, dan 8200 dengan `ports: !override` pada layanan terkait. Selaraskan origin, CORS, URL klien, dan port pengujian. Periksa konfigurasi efektif secara lokal tanpa menyimpan rahasia ke bukti.

```powershell
$env:COMPOSE_PROJECT_NAME = 'gemastik-mcp-apps'
$composeArgs = @('-p', $env:COMPOSE_PROJECT_NAME, '-f', 'compose.yml',
    '-f', 'compose.dev.yml', '-f', '.data/compose.mcp-apps.yml', '--env-file', '.env')
docker compose @composeArgs config --quiet
if ($LASTEXITCODE -ne 0) { throw 'Konfigurasi Compose belum valid.' }
$config = docker compose @composeArgs config --format json | ConvertFrom-Json
$config.networks.default.name
$config.volumes.PSObject.Properties.Value.name
$config.services.PSObject.Properties.Value.ports | Select-Object published, target
```

- [x] Gunakan argumen Compose yang sama untuk seluruh siklus stack uji. Periksa [skrip penerimaan instansi](../scripts/acceptance-mcp-instansi.mjs) dan [skrip browser PPID](../scripts/acceptance-browser-formulir-ppid.mjs) sebelum menjalankannya. Jadikan URL, port, dan target kontainer seperti `gemastik-ppid-db-1` dapat dikonfigurasi. Pastikan pengujian menulis hanya ke database uji milik proyek ini.
- [x] Gunakan data sintetis. Untuk akses AI Plane bersama, gunakan endpoint yang tersedia atau tunnel dengan port lokal bebas. Jangan mengubah layanan di `ai-server`, menutup tunnel agen lain, atau menghentikan stack dan menghapus volume bersama. Jika satu pengujian terhalang, lanjutkan pekerjaan independen lalu ulangi pengujian tersebut.

### Progres dan pemulihan sesi

Pada akhir tiap tahap, jalankan tes terkait, periksa `git diff --check` serta `git diff --cached --check`, dan buat commit lokal berisi perubahan terkait saja. Centang item yang telah diverifikasi. Catat perintah, hasil, hambatan, dan langkah berikutnya di `docs/evidence/mcp-apps-instansi-sdk-2/progres.md`. Gunakan `git log` untuk mencocokkan tahap dengan SHA. Setelah sesi terputus, lanjutkan dari item pertama yang belum terbukti. Jangan menandai pengujian yang dilewati sebagai lulus.

## Keputusan arsitektur

Migrasikan seluruh integrasi TypeScript MCP ke SDK 2.x terlebih dahulu. Sesudah pilot PPID lulus pengujian di SDK 2.x, gunakan komponen yang sama untuk layanan lain. Portal mandiri dan dashboard admin instansi tetap berjalan seperti sekarang.

Instansi memiliki skill, definisi layanan, tool, UI, validasi, dan catatan resmi. Gov-Agent menemukan layanan melalui koneksi MCP yang disetujui admin, menampilkan UI, dan mengelola sesi warga, draf, izin dokumen, serta konfirmasi pengiriman. Penambahan layanan dengan kontrak yang didukung cukup dilakukan di sisi instansi.

```text
Warga ↔ Chat Gov-Agent + panel MCP App
           ├─ AI → tool yang diizinkan untuk skill aktif
           └─ AppBridge ↔ iframe aplikasi instansi
                        ↓
           Platform API · adaptor MCP terikat sesi
           ├─ draf, revisi, izin, dan operasi pengiriman
           └─ gateway MCP → server MCP instansi → API privat → basis data instansi
```

Alur ini melanjutkan [pilot formulir Gov-Agent](./rencana-perbaikan-formulir-gov-agent.md) dan [perbaikan pengiriman PPID](./rencana-perbaikan-pengiriman-formulir-ppid.md). Rencana ini menetapkan SDK 2.x sebagai acuan untuk pekerjaan berikutnya.

## Matriks layanan dan uji penerimaan

| Instansi | Layanan                | Hasil yang harus dapat dibuktikan di browser                                                                         |
| -------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------- |
| PPID     | Permohonan Informasi   | Isian AI dan manual tersinkron, KTP dan TOR mengikuti syarat, tiket resmi muncul sekali.                             |
| PPID     | Keberatan Informasi    | Nomor permohonan induk dan jenis keberatan tervalidasi, pengajuan tanpa lampiran opsional berhasil.                  |
| PPID     | Informasi Publik       | Pencarian arsip, filter, rincian, dan statistik tampil sesuai data PPID. Hasil kosong menawarkan layanan permohonan. |
| PPID     | Status PPID            | Warga dapat membedakan tiket induk dan keberatan serta membaca respons resmi.                                        |
| Dukcapil | KTP Elektronik         | Pilihan baru, hilang, atau perubahan data tersimpan sesuai kode instansi. NIK dan nomor KK tetap berupa teks.        |
| Dukcapil | Akta Kelahiran         | Data kelahiran dan nama orang tua tampil dalam kelompok yang jelas. Dokumen wajib diperiksa.                         |
| Dukcapil | Pindah Domisili        | Alamat asal, tujuan, dan alasan pindah tersimpan di kolom yang benar.                                                |
| Dukcapil | Status Pengajuan       | Pencarian tiket dan daftar hasil berhalaman mengikuti hak akses warga.                                               |
| DPMPTSP  | Rekomendasi Penelitian | Jenis pemohon, lokasi, dan periode kegiatan tervalidasi. Kesalahan tanggal ditampilkan di kolom terkait.             |
| DPMPTSP  | Izin Reklame           | Lokasi, dimensi, dan durasi mengikuti kontrak instansi.                                                              |
| DPMPTSP  | Izin Tenaga Kesehatan  | Profesi, fasilitas, alamat pelayanan, dan dokumen sesuai definisi layanan.                                           |
| DPMPTSP  | Status Pengajuan       | Warga dapat membuka rincian izin miliknya dan memperbarui status tanpa pengajuan baru.                               |

## Tahap 1 · Migrasi seluruh SDK MCP ke 2.x

Saat rencana ditulis, lima workspace memakai `@modelcontextprotocol/sdk` 1.29.0. Platform Web dan PPID MCP Server juga memakai `ext-apps` 1.7.5. Pertahankan nama tool, URI skill, format tiket, dan kontrak transaksi yang sedang digunakan selama migrasi.

### Paket sasaran

Versi berikut merupakan kandidat dari tag `latest` registry npm saat penyusunan rencana. Semua nama paket dalam tabel memakai awalan `@modelcontextprotocol/`. Periksa kembali peer dependency sebelum instalasi, gunakan `npm install` per workspace, dan kunci hasil yang lulus pengujian dalam satu `package-lock.json` di root.

| Paket                                                                            | Kandidat 2.x | Pemakaian                                              |
| -------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------ |
| [client](https://www.npmjs.com/package/@modelcontextprotocol/client/v/2.5.0)     | 2.5.0        | Gateway, klien adaptor, dan pengujian                  |
| [server](https://www.npmjs.com/package/@modelcontextprotocol/server/v/2.5.0)     | 2.5.0        | Adaptor Platform API dan tiga server instansi          |
| [core](https://www.npmjs.com/package/@modelcontextprotocol/core/v/2.5.0)         | 2.5.0        | Tipe, schema protokol, dan error yang diimpor langsung |
| [node](https://www.npmjs.com/package/@modelcontextprotocol/node/v/2.1.2)         | 2.1.2        | Transport HTTP server Node.js                          |
| [express](https://www.npmjs.com/package/@modelcontextprotocol/express/v/2.0.2)   | 2.0.2        | Integrasi Express jika dibutuhkan oleh entry point     |
| [ext-apps](https://www.npmjs.com/package/@modelcontextprotocol/ext-apps/v/2.0.4) | 2.0.4        | App, AppBridge, registrasi tool dan resource UI        |

- [x] Rekam hasil awal pilot PPID dan discovery ketiga instansi dengan data sintetis. Gunakan Node 22 dan npm 10 sesuai [manifest root](../package.json). Simpan hasil pembanding sebelum mengubah dependensi.
- [x] Migrasikan [gateway Platform API](../systems/platform/api/src/mcp/mcp.gateway.ts), [adaptor formulir](../systems/platform/api/src/conversations/form-mcp.controller.ts), [gateway Platform Web](../systems/platform/web/lib/mcp/gateway.ts), dan [frame aplikasi](../systems/platform/web/components/gov-agent/mcp-app-frame.tsx). Perbarui impor, tipe error, transport, penanganan sesi, dan mock.
- [x] Migrasikan server [PPID](../systems/ppid/mcp-server/src/ppid/server.ts), [Dukcapil](../systems/dukcapil/mcp-server/src/institution/server.ts), dan [DPMPTSP](../systems/dpmptsp/mcp-server/src/institution/server.ts). Pertahankan routing dan guard NestJS. Gunakan `NodeStreamableHTTPServerTransport`, schema Zod objek lengkap, dan konteks pembatalan permintaan SDK 2.x. Uji pemuatan modul pada hasil kompilasi dan image Docker.
- [x] Perbarui fixture, pengujian, dan skrip root, termasuk `acceptance-mcp-adapter-http.mjs` dan `acceptance-reconciliation-ppid.mjs`. Hapus impor dan dependensi langsung SDK v1. Periksa pohon dependensi dengan `npm ls` dan uji instalasi bersih tanpa mengabaikan konflik peer dependency MCP.
- [x] Jalankan discovery, baca resource, panggil tool, tutup sesi, putuskan koneksi saat operasi berlangsung, dan uji pemulihan. Bandingkan hasil pilot dari pembukaan formulir hingga tiket dan pelacakan status.

**Syarat lanjut** · Lima workspace dan skrip berjalan dengan SDK 2.x. Pengujian lintas proses PPID lulus, kedua server lain dapat diakses, dan tidak ada perubahan semantik transaksi akibat migrasi SDK.

## Tahap 2 · Komponen bersama dan kontrak aplikasi

- [x] Tambahkan workspace `packages/mcp-apps` beserta konfigurasi build, lint, typecheck, test, dan Docker. Pisahkan ekspor browser, kontrak, dan registrasi server agar kode Node.js tidak ikut masuk ke iframe.
- [x] Ekstrak perilaku [aplikasi PPID](../systems/ppid/mcp-server/src/ppid/form-app.ts) menjadi komponen bersama untuk kolom, pilihan, dokumen, validasi, fokus, dan sinkronisasi revisi. Sediakan formulir berbasis schema serta jalur React khusus untuk pencarian dan status. Gunakan Vite dan `vite-plugin-singlefile` untuk menghasilkan HTML mandiri per tampilan.
- [x] Setiap instansi menerbitkan tool pembuka tanpa efek transaksi melalui `registerAppTool` dan resource melalui `registerAppResource`. Hubungkan `_meta.ui.resourceUri` ke URI `ui://` dengan MIME `text/html;profile=mcp-app`. Sediakan `content` berupa ringkasan aman dan `structuredContent` sesuai `outputSchema`.
- [x] Sepakati metadata lokal berversi yang memetakan skill ke tool pembuka, jenis tampilan, dan operasi yang diizinkan. Pisahkan metadata tersebut dari standar MCP Apps. Pertahankan `gov.gemastik/form`, kebijakan dokumen, dan referensi tool validasi, pengiriman, serta rekonsiliasi. Perbarui [kontrak PPID](../contracts/ppid-mcp-v2.json) dan pengujiannya saat menambahkan tool.
- [x] Uji satu layanan contoh dari koneksi baru. Setelah persetujuan admin, Gov-Agent harus dapat menemukan dan membuka layanan tanpa percabangan berdasarkan nama instansi.

**Syarat lanjut** · PPID memakai komponen bersama dengan pengalaman yang setara. Membuka aplikasi tidak pernah memanggil tool pengiriman.

## Tahap 3 · Delapan layanan pengajuan

- [x] Lengkapi Keberatan Informasi PPID dengan resource dan tool pembuka. Gunakan metadata formulir yang sudah tersedia.
- [x] Untuk enam layanan Dukcapil dan DPMPTSP, hasilkan schema `payload` eksplisit dan metadata formulir dari konfigurasi `fields` serta `documents` yang sama. Saat ini `z.record` tidak menyediakan daftar properti yang dibutuhkan [pembaca kontrak](../systems/platform/api/src/conversations/agent/form-contract.ts). Pertahankan bentuk `payload_documents`, path relatif, kode opsi, tipe, pola, serta kolom wajib. Validasi draf parsial tetap dapat melaporkan isian yang kurang.
- [x] Gunakan satu draf berversi untuk AI dan warga. Terapkan `aiWritable`, `readOnly`, dan `secret` di server. Minta izin sebelum AI membaca dokumen. Sembunyikan nilai sensitif tersimpan dari model, ringkasan, dan log. Jika revisi bertabrakan, pertahankan ketikan warga.
- [x] Selesaikan penyimpanan lokal sebelum **Kirim**. Host memeriksa tindakan warga dan izin berkas, lalu Platform API memvalidasi revisi, mengunci operasi, dan mengirim dengan satu kunci idempotensi. Tampilkan masalah di kolom terkait dan fokuskan kesalahan pertama. AI dan iframe tidak memiliki akses langsung ke operasi pengiriman.
- [x] Tambahkan rekonsiliasi berdasarkan kunci idempotensi untuk tujuh pengajuan di luar pilot, dari API instansi sampai metadata MCP. Untuk hasil belum pasti, bekukan draf dan periksa operasi semula. Pulihkan satu tiket dan satu pesan konfirmasi setelah instansi mengonfirmasi transaksi. Uji klik ganda dan respons hilang sesudah pencatatan.

**Syarat lanjut** · Seluruh delapan pengajuan lulus skenario valid, invalid, koreksi, konflik revisi, dan pemulihan tanpa transaksi ganda.

## Tahap 4 · Host untuk pencarian dan pelacakan

- [x] Perluas adaptor dan frame dari konteks wajib `draftId` menjadi sesi aplikasi yang terikat pada warga, percakapan, koneksi, skill, revisi, dan aktivasi. Hanya aplikasi pengajuan yang memerlukan draf. Batalkan panggilan dan tolak hasil sesi lama saat berpindah layanan.
- [x] Sajikan resource dan tool khusus UI pada koneksi adaptor yang sama. Batasi `tools/call` ke tool yang ditemukan, berizin untuk aplikasi aktif, dan diperiksa ulang di server. Gunakan `visibility: ["app"]` untuk helper khusus UI. Kredensial instansi tetap di server.
- [x] Gunakan AppBridge dengan sandbox lintas origin dan CSP tertutup secara default. Daftarkan handler sebelum `connect()`. Kirim input dan hasil melalui siklus hidup SDK, lalu bersihkan listener dan sesi saat aplikasi ditutup.
- [x] Tampilkan chat dan panel berdampingan di desktop. Di layar sempit gunakan tab Chat dan tab sesuai fungsi aplikasi. Pertahankan isian saat berpindah tab. Jika UI gagal, lanjutkan lewat chat dan pulihkan draf tersimpan ketika UI tersedia lagi.
- [x] Pisahkan pengaktifan MCP Apps dari sakelar formulir untuk layanan baca. Uji layanan status dengan formulir dimatikan.

## Tahap 5 · Empat aplikasi baca

- [x] Gunakan komponen status bersama dengan pemetaan hasil per instansi. Dukung tiket dari percakapan setelah warga menyetujui perpindahan layanan. Periksa hak akses di server untuk setiap pencarian. Tampilkan hanya tahapan dan tanggal yang diberikan instansi.
- [x] Hubungkan Informasi Publik ke `ppid.search_public_information` dan `ppid.get_service_statistics`. Sediakan pratinjau hanya untuk dokumen publik yang tersedia melalui kontrak resmi. Bedakan hasil kosong, akses ditolak, dan layanan tidak tersedia.
- [x] Uji pencarian, pemuatan ulang, navigasi hasil, dan perpindahan dari pengajuan ke status. Pastikan tidak ada draf pengajuan atau transaksi baru yang dibuat oleh empat aplikasi baca.

## Tahap 6 · Verifikasi dan simulasi peluncuran lokal

- [x] Dari worktree MCP Apps, pastikan nama proyek Compose, port, dan database uji terisolasi. Jalankan `npm run verify` dan `npm run test:ppid-cross-plane`. Perluas pengujian lintas proses ke Dukcapil dan DPMPTSP. Pastikan build mandiri tiap instansi dan Compose gabungan menyertakan seluruh resource HTML.
- [x] Jalankan 12 baris matriks di desktop dan layar sempit dengan data sintetis. Uji navigasi keyboard, kegagalan resource, koneksi terputus, isolasi dua sesi, penolakan tool di luar izin, dan ketiadaan data sensitif pada log maupun konteks model.
- [x] Simpan hasil per layanan, versi paket, commit, tangkapan layar, dan bukti transaksi di `docs/evidence/mcp-apps-instansi-sdk-2/`. Catat kegagalan dan hasil uji ulang.
- [x] Simulasikan aktivasi bertahap di lingkungan uji mulai dari pilot PPID, Keberatan Informasi, satu layanan per instansi lain, sisa pengajuan, lalu aplikasi baca. Jika terjadi regresi, matikan UI layanan terkait, pertahankan chat, dan lanjutkan rekonsiliasi operasi aktif. Untuk regresi transport, pulihkan image dan lockfile rilis terakhir yang teruji.

**Kriteria selesai** · 12 dari 12 layanan lulus matriks. Delapan pengajuan menghasilkan tiket resmi tepat sekali per operasi. Empat layanan baca tidak membuat transaksi. Instansi baru dengan kontrak yang sama dapat ditambahkan tanpa perubahan kode Gov-Agent.

## Serah terima untuk integrasi

- [x] Tinjau `git diff --stat main...HEAD` dan `git diff --name-only HEAD...main` dari worktree ini. Laporkan berkas yang berubah di kedua sisi sejak basis bersama, terutama `package.json`, `package-lock.json`, Compose, dan migrasi. Jangan menggabungkan cabang pekerjaan lain ke dalam sesi ini.
- [x] Laporkan lokasi worktree, branch, SHA basis dan hasil, commit yang diuji, matriks 12 layanan pada dua ukuran layar, perintah verifikasi, lokasi bukti, serta risiko yang tersisa. Pastikan `git status --short` bersih dari perubahan tugas yang belum disimpan. Pertahankan worktree untuk peninjauan.
- Jika ada hambatan nyata setelah upaya pemulihan, catat item yang belum lulus, penyebab, dan cara mengulang uji. Nyatakan goal belum selesai selama bukti wajib belum lengkap.

Setelah penyerahan, pengelola integrasi menggabungkan hasil pada cabang integrasi terpisah, menyatukan perubahan manifest sebelum memperbarui lockfile dengan npm 10, dan mengulang verifikasi pada hasil gabungan. Penggabungan ke `main`, peluncuran produksi, dan pelepasan worktree dilakukan terpisah dari goal ini.

## Referensi teknis

Gunakan [TypeScript SDK MCP](https://github.com/modelcontextprotocol/typescript-sdk) untuk migrasi paket, [dokumentasi MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) untuk protokol UI, serta [SDK dan contoh resmi MCP Apps](https://github.com/modelcontextprotocol/ext-apps) untuk implementasi host dan server. Cocokkan contoh dengan versi 2.x yang terkunci saat implementasi.
