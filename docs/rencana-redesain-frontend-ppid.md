# Rencana redesain frontend internal PPID Bojonegoro

**Keputusan desain** — Gunakan konsep B, **Ruang Kerja**, dengan sidebar yang dapat diciutkan menjadi deretan ikon. Pertahankan identitas [portal PPID Kabupaten Bojonegoro](https://ppid.bojonegorokab.go.id/) melalui lambang daerah, tipografi Inter, judul biru, dan navigasi aktif berlatar biru muda. Utamakan ruang untuk membaca permohonan dan menindaklanjuti keberatan.

**Lingkup** — Frontend `systems/ppid/web`, mencakup login, beranda, kedua daftar layanan, riwayat, dan halaman detail. Pertahankan autentikasi, izin, rute, kontrak API, dan alur keputusan yang ada. Semua jalur `src/` dan `tests/` di bawah mengacu pada direktori frontend tersebut.

## Instruksi untuk agen `/goal`

Buka sesi agen di `C:\Users\faishal\Documents\gemastik-ppid-web`. Gunakan perintah ini untuk menjalankan seluruh rencana dalam satu sesi implementasi.

```text
/goal Implementasikan seluruh rencana docs/rencana-redesain-frontend-ppid.md di worktree C:\Users\faishal\Documents\gemastik-ppid-web pada branch fitur/redesain-frontend-ppid. Selesaikan konsep B dengan sidebar yang bisa diciutkan, uji seluruh kriteria penerimaan, lalu laporkan hasil dan bukti verifikasi. Batasi perubahan kode dan tes ke systems/ppid/web. Biarkan hasil di branch tersebut tanpa merge, push, atau deploy.
```

### Isolasi dari pekerjaan agen lain

Worktree ini sudah dibuat dari `main` pada commit `64a34d5`. Gunakan kembali worktree yang sama saat melanjutkan sesi. Jalankan pemeriksaan berikut di PowerShell sebelum mengedit atau memasang dependensi.

```powershell
$ppidRoot = 'C:\Users\faishal\Documents\gemastik-ppid-web'
Set-Location -LiteralPath $ppidRoot -ErrorAction Stop
$root = git rev-parse --show-toplevel
$branch = git branch --show-current
if ($root -ne $ppidRoot.Replace('\', '/') -or $branch -ne 'fitur/redesain-frontend-ppid') {
    throw 'Periksa lokasi worktree dan branch PPID sebelum melanjutkan.'
}
git worktree list
git status --short --branch
git rev-parse HEAD
```

- Jalankan semua perintah dan penyuntingan berikutnya dengan direktori kerja `$ppidRoot`, termasuk jika alat membuka shell baru. Simpan catatan status awal. Salinan plan di `docs/` dapat muncul sebagai file belum dilacak. Gunakan sebagai acuan dan laporkan progres di sesi agen.
- Satu agen implementasi menangani worktree ini. Pertahankan perubahan yang sudah ada. Jika ada agen lain yang sedang menyunting file yang sama, koordinasikan kepemilikan file sebelum menimpanya. Kerjakan bagian independen yang masih tersedia.
- Batasi perubahan terlacak ke `systems/ppid/web/`. Biarkan `main`, worktree lain, lockfile root, layanan API, konfigurasi bersama, dan `ppid.design.md` tetap utuh. Hindari staging global, reset, clean, stash, rebase, dan penghapusan worktree. Jika membuat commit lokal, pilih file hasil pekerjaan ini secara eksplisit dan periksa diff yang akan di-commit.
- Gunakan dependensi lokal worktree. Bila belum terpasang, jalankan `npm ci --workspace @gemastik/ppid-web --include-workspace-root --legacy-peer-deps --include=optional` dari akar worktree dengan Node.js 22 dan npm 10 sesuai `package.json`. Jangan tautkan `node_modules` atau salin `.env` dari checkout lain.

### Lingkungan uji terpisah

Jalankan `npm run dev --workspace @gemastik/ppid-web -- --host 127.0.0.1 --port 5178 --strictPort`. Jika port terpakai, pilih port kosong dan catat alamat yang dipakai. Hentikan hanya proses yang dimulai sesi ini. Tidak perlu menjalankan Docker Compose bersama atau mengubah layanan di `ai-server`.

Vite meneruskan `/api` ke `localhost:8000` secara bawaan. Gunakan konteks browser terpisah dan pasang intersepsi untuk seluruh `/api/**` sebelum membuka halaman. Simulasikan sesi, daftar berpaginasi, ringkasan, detail, keputusan, dan tanggapan dengan data fiktif. Tolak permintaan API yang belum dimodelkan agar tidak diteruskan ke layanan agen lain. Simpan bukti visual di `test-results/ppid-redesign/` dalam worktree ini. Hindari data pemohon asli.

## Tampilan yang dituju

| Bagian       | Rancangan                                                                                                                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header       | Bilah putih selebar layar. Di kiri ada tombol sidebar, lambang Bojonegoro, nama **PPID Kabupaten Bojonegoro**, dan keterangan **Sistem internal**. Di kanan ada menu akun dan **Keluar Sesi**. |
| Sidebar      | Navigasi vertikal putih di bawah header. Tiga tautan langsung dengan ikon Lucide dan penanda menu aktif. Jumlah antrean muncul di samping nama layanan.                                        |
| Konten       | Judul biru rata kiri dan satu baris ringkasan. Letakkan tab, pencarian, daftar, dan paginasi dalam satu panel putih. Hindari banner besar di halaman kerja.                                    |
| Layar sempit | Ringkas header hingga tombol menu, identitas PPID, dan avatar tetap terlihat. Sajikan setiap tiket sebagai kartu saat ruang tabel tidak cukup.                                                 |

Gunakan [pedoman desain PPID](../ppid.design.md) dan token di `src/index.css`. Pertahankan biru utama `#0369A1`, latar `#F8F9FA`, panel `#FFFFFF`, dan garis `#E5E7EB`. Gunakan judul 24–30 px, isi 14–16 px, sudut kontrol 4 px, dan panel 8 px. Bedakan status dengan teks dan warna. Bilah pembanding A/B dan angka simulasi dalam prototipe tidak masuk aplikasi.

## Perilaku sidebar

| Kondisi                            | Perilaku yang diharapkan                                                                                                                                                                                                |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop, lebar layar ≥ 768 px      | Saat pertama dibuka, tampilkan ikon, label, dan jumlah antrean. Usulan lebar awal 224 px.                                                                                                                               |
| Desktop, diciutkan                 | Sisakan kolom ikon selebar 64 px. Konten melebar mengisi ruang tersisa. Ketiga ikon tetap bisa dipilih langsung. Tampilkan nama menu dan jumlah antrean melalui tooltip saat ikon disorot atau mendapat fokus keyboard. |
| Ponsel, lebar layar < 768 px       | Buka panel geser dari kiri melalui tombol header. Awalnya tertutup. Tampilkan label lengkap dan tombol tutup. Tutup setelah memilih menu, menekan Escape, atau mengetuk area luar.                                      |
| Muat ulang dan perpindahan halaman | Pertahankan pilihan desktop melalui cookie `sidebar_state` selama tujuh hari. Buka-tutup panel ponsel secara terpisah. Saat melewati batas lebar layar, tutup panel ponsel dan pulihkan pilihan desktop.                |

- Gunakan `SidebarProvider`, `SidebarTrigger`, `useSidebar`, dan `<Sidebar collapsible="icon">` dari `src/components/ui/sidebar.tsx`. Pertahankan pintasan Ctrl+B atau Cmd+B. Atur lebar melalui variabel CSS pada provider.
- Tempatkan tombol di header agar selalu terjangkau. Beri nama aksesibel sesuai tindakan, misalnya **Ciutkan sidebar** atau **Perluas sidebar**, serta `aria-expanded` sesuai keadaan. Pastikan ikon punya nama aksesibel walaupun label visual disembunyikan.
- Pertahankan fokus pada tombol saat desktop diciutkan. Saat panel ponsel dibatalkan, kembalikan fokus ke pemicu. Saat pengguna memilih halaman, arahkan fokus ke judul tujuan. Tampilkan fokus yang jelas dan hormati preferensi pengurangan animasi.
- Menyusutkan sidebar tidak boleh mengubah URL, posisi gulir, pencarian, halaman tabel, atau isi formulir yang sedang diketik.

## Navigasi dan isi halaman

| Menu       | Tujuan saat dipilih         | Halaman terkait                                                         |
| ---------- | --------------------------- | ----------------------------------------------------------------------- |
| Beranda    | `/admin`                    | Ringkasan antrean, statistik, aktivitas 30 hari, dan permohonan terbaru |
| Permohonan | `/admin/permohonan/antrian` | `/admin/permohonan/riwayat` dan `/admin/permohonan/:id`                 |
| Keberatan  | `/admin/keberatan/antrian`  | `/admin/keberatan/riwayat` dan `/admin/keberatan/:id`                   |

Gunakan ejaan **Antrean** di layar dan pertahankan `antrian` pada URL agar tautan lama tetap berlaku. Sorot modul aktif juga saat membuka riwayat atau detail. Gunakan tautan **Antrean** dan **Riwayat** bergaya tab dengan rute sebagai sumber status aktif. Tombol kembali browser harus mengembalikan pengguna ke pencarian dan halaman daftar sebelumnya.

- **Beranda** — Dahulukan jumlah permohonan dan keberatan yang menunggu. Jadikan keduanya tautan ke antrean terkait. Pertahankan grafik, tabel aksesibel, dan informasi terkini.
- **Antrean** — Semua entri berstatus `pending`. Tampilkan keterangan menunggu satu kali di ringkasan. Beri ruang untuk nomor tiket, pemohon, topik, tanggal masuk, dan aksi **Detail**. Untuk keberatan, tampilkan nomor registrasi beserta nomor permohonan asal.
- **Riwayat** — Tampilkan status per entri. Permohonan memakai **Disetujui** atau **Ditolak**. Keberatan memakai **Ditanggapi**. Bedakan jumlah hasil pencarian dari jumlah keseluruhan.
- **Detail** — Tampilkan informasi pemohon, rincian, dan lampiran bersama panel keputusan atau tanggapan. Susun dua kolom saat cukup lebar dan satu kolom pada layar sempit. Pertahankan validasi, konfirmasi, pesan keberhasilan, dan kondisi setelah diproses.
- **Login** — Pakai identitas header dan gaya formulir yang sama pada halaman mandiri tanpa sidebar. Pertahankan alur masuk dan pengalihan sesi.

## Tahapan implementasi

1. **Bangun kerangka konsep B.** Ubah `src/layouts/LayoutSidebar.tsx` agar satu provider membungkus header dan baris sidebar–konten. Pindahkan identitas dan menu akun dari `src/components/app-sidebar.tsx` ke header. Sesuaikan posisi dan tinggi sidebar desktop yang saat ini memakai `fixed inset-y-0` dan `h-svh` agar tidak menutupi header. Gunakan satu variabel tinggi header untuk posisi sidebar dan tinggi area kerja.
2. **Sederhanakan navigasi.** Ubah `src/lib/sidebarData.ts` menjadi tiga tautan langsung. Lepas logika buka-tutup grup di `app-sidebar.tsx`. Terapkan mode ikon, tooltip, penanda aktif, dan penutupan panel ponsel. Uji dulu pada halaman Permohonan dengan sidebar terbuka dan diciutkan.
3. **Hubungkan jumlah antrean.** Bagikan hasil `GET /api/admin/dashboard/summary` antara layout dan `AdminDashboardPage.tsx`. Gunakan `pending` dan `objections_pending` untuk badge. Muat sekali saat masuk ke area admin, segarkan setelah keputusan atau tanggapan berhasil, dan kosongkan saat keluar. Ketika ringkasan gagal dimuat, sembunyikan badge dan biarkan navigasi berfungsi. Tampilkan angka nol hanya jika API mengembalikan nol.
4. **Terapkan pola daftar bersama.** Sesuaikan `src/components/admin/page-header.tsx`, `collection-shell.tsx`, dan `status-badge.tsx` bersama `AdminApplicationsPage.tsx` dan `AdminObjectionsPage.tsx` di `src/pages/admin/`. Pertahankan parameter `search` dan `page`, paginasi server, kondisi memuat, kosong, gagal, dan coba lagi. Gunakan lebar area konten untuk menentukan kapan beralih ke kartu.
5. **Selaraskan halaman lain.** Terapkan pola yang sama pada `AdminDashboardPage.tsx`, `AdminApplicationDetailPage.tsx`, `AdminObjectionDetailPage.tsx`, dan `src/pages/loginPage.tsx`. Periksa kembali formulir panjang, lampiran, dan akses menu akun di kedua mode sidebar.

**Urutan data dalam prototipe** — Kedua layanan API saat ini mengurutkan `created_at` secara menurun. Pertahankan urutan terbaru dahulu pada tahap frontend. Opsi **Terlama dahulu** dapat ditambahkan saat API mendukung pengurutan sebelum paginasi. Mengurutkan satu halaman di browser bisa menyembunyikan tiket tertua di halaman lain.

## Kriteria penerimaan

- [ ] Pada lebar 1280 dan 1440 px, tombol dan pintasan mengubah sidebar antara mode lengkap dan ikon. Header, konten, dan menu akun tetap dapat digunakan. Pilihan bertahan setelah muat ulang.
- [ ] Pada 767 dan 768 px, perubahan mode tidak meninggalkan panel, latar penutup, atau ruang kosong. Pada 360 dan 390 px, daftar dan formulir dapat digunakan tanpa gulir horizontal halaman.
- [ ] Seluruh menu dan tab bisa dijangkau dengan keyboard, memiliki nama yang terbaca pembaca layar, serta menandai halaman aktif. Tooltip ikon muncul saat fokus.
- [ ] Dari hasil pencarian halaman kedua, buka detail, ciutkan sidebar, lalu kembali. Kata kunci, nomor halaman, dan tab sebelumnya tetap benar.
- [ ] Dengan data uji, setujui dan tolak permohonan yang berbeda serta tanggapi satu keberatan. Periksa perubahan jumlah antrean, isi riwayat, dan status detail. Kegagalan memuat ringkasan tidak memblokir daftar.
- [ ] Uji login, keluar sesi, rute langsung, dan pengalihan lama. Pastikan data sesi sebelumnya tidak tampil setelah masuk kembali.
- [ ] Tambahkan tes interaksi untuk layout asli di `tests/`. Tes `route-redirects.test.tsx` saat ini mengganti layout dengan mock. Pertahankan cakupan `admin-components.test.tsx` dan `design-audit-contract.test.ts`.

Jalankan pemeriksaan berikut dari akar worktree PPID setelah implementasi.

```sh
npm run lint --workspace @gemastik/ppid-web
npm run typecheck --workspace @gemastik/ppid-web
npm run test --workspace @gemastik/ppid-web
npm run build --workspace @gemastik/ppid-web
git diff --check 64a34d5
git diff --name-status 64a34d5
git status --short --branch
```

## Kapan goal selesai

Selesaikan kelima tahap, jalankan empat pemeriksaan npm, dan verifikasi kriteria penerimaan di browser. Perbaiki kegagalan dalam lingkup pekerjaan ini lalu ulangi pemeriksaan terkait. Periksa juga file baru yang belum dilacak karena tidak muncul di `git diff`. Biarkan worktree tersedia untuk ditinjau.

Dalam laporan akhir, sertakan lokasi worktree, branch, commit awal dan HEAD akhir, perubahan per halaman, hasil setiap pemeriksaan, serta lokasi tangkapan layar desktop terbuka, desktop diciutkan, dan panel ponsel. Bedakan hasil uji dengan API simulasi dari hasil integrasi nyata. Jika ada kriteria yang belum terverifikasi, sebutkan kendala dan pekerjaan tersisa. Integrasi ke `main` dilakukan terpisah setelah peninjauan.
