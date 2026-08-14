# Desain Portal Admin-Only Dukcapil dan DPMPTSP

## Ringkasan

Sistem Dukcapil dan DPMPTSP tidak lagi menyediakan kanal web atau API publik
langsung untuk warga. Seluruh interaksi warga dilakukan melalui Platform dan
Gov-Agent, kemudian diteruskan ke MCP server instansi yang memakai Integration
API terautentikasi. Web milik masing-masing instansi hanya menjadi workspace
internal untuk administrator atau petugas.

Pemisahan kanal yang dipakai adalah:

```text
Warga
  -> Platform / Gov-Agent
  -> MCP Dukcapil atau DPMPTSP
  -> Integration API terautentikasi
  -> domain dan database instansi

Petugas
  -> Web admin instansi
  -> Admin API dengan sesi HttpOnly
  -> domain dan database instansi
```

Portal Dukcapil mengadaptasi `asana.design.md`, sedangkan portal DPMPTSP
mengadaptasi `linear.design.md`. Keduanya menggunakan struktur produk admin
yang sama tanpa menghilangkan identitas visual masing-masing.

Dokumen ini menggantikan ketentuan "portal publik minimal" dan implementasi
web warga dalam
`docs/superpowers/specs/2026-08-14-dukcapil-dpmptsp-mvp-design.md`. Batas
kepemilikan instansi, tiga layanan per instansi, kontrak MCP, isolasi data, dan
larangan keputusan otomatis dari desain tersebut tetap berlaku.

## Tujuan

- Menjadikan Gov-Agent dan MCP satu-satunya kanal layanan warga untuk Dukcapil
  dan DPMPTSP.
- Menghapus formulir, pelacakan, katalog, dan endpoint transaksi yang dapat
  diakses langsung oleh publik pada kedua sistem instansi.
- Menyediakan workspace admin yang terlindungi untuk melihat antrean,
  memeriksa pengajuan, dan mencatat keputusan petugas.
- Mengganti token petugas yang diketik di browser dengan login username dan
  password serta sesi server yang aman seperti pola PPID.
- Mempertahankan kompatibilitas alur Gov-Agent -> MCP -> Integration API.
- Memberi Dukcapil dan DPMPTSP identitas visual yang berbeda berdasarkan
  dokumen desain yang disediakan.

## Bukan Tujuan

- Mengubah Platform atau Gov-Agent menjadi workspace petugas.
- Membuat browser admin memanggil MCP atau menyimpan bearer token MCP.
- Menyatukan akun, sesi, database, source code, atau konfigurasi kedua
  instansi.
- Menambah layanan di luar tiga alur MVP setiap instansi.
- Menghubungkan sistem dengan SIAK, OSS, SIMBG, atau layanan produksi lain.
- Menambahkan registrasi mandiri, lupa password melalui email, multi-factor
  authentication, atau manajemen organisasi pada cutover ini.
- Menyalin semua fitur dashboard PPID yang tidak diperlukan oleh domain
  Dukcapil dan DPMPTSP.

## Prinsip Akses dan Kepemilikan

### Kanal warga

Warga berinteraksi dengan Platform/Gov-Agent. Gov-Agent memilih Skill dan MCP
server instansi yang benar. MCP server memakai credential integration milik
instansi untuk membaca katalog, memvalidasi draf, mengirim pengajuan, dan
melacak status. Browser warga tidak diarahkan ke web Dukcapil atau DPMPTSP.

Tidak ada endpoint anonim yang mengembalikan katalog, persyaratan, status,
atau menerima pengajuan. Endpoint health tetap dapat dibaca oleh infrastruktur
karena tidak mengekspos kemampuan layanan atau data operasional.

### Kanal petugas

Petugas membuka web instansinya sendiri. Web hanya berbicara dengan Admin API
instansi menggunakan cookie sesi `HttpOnly`. Browser tidak menerima
integration token, MCP bearer token, officer token, database credential, atau
secret lain.

Keputusan `approved` dan `rejected` tetap hanya dapat dilakukan petugas yang
telah login. Gov-Agent dan MCP tidak memperoleh tool keputusan administratif.

### Isolasi

Dukcapil dan DPMPTSP memiliki tabel user, secret penandatanganan sesi, cookie,
origin allowlist, database, migrasi, dan deployment sendiri. Sesi pada satu
instansi tidak valid pada instansi lain. Tidak ada package business logic atau
auth runtime bersama yang membuat keduanya saling bergantung.

## Kontrak API Target

### Endpoint infrastruktur

- `GET /api/health` tetap tersedia untuk probe kesehatan dan hanya
  mengembalikan status layanan.

### Integration API untuk MCP

Seluruh route berikut membutuhkan integration token instansi:

- `GET /integration/v1/services`
- `GET /integration/v1/services/{service_code}/requirements`
- `POST /integration/v1/{service_code}/validate`
- `POST /integration/v1/{service_code}`
- `POST /integration/v1/status`

MCP client diperbarui untuk memakai route katalog dan persyaratan baru. Nama
tool, input/output schema, idempotency, validasi, tiket, dan status yang telah
dipakai Platform tetap kompatibel. Perubahan path internal tidak boleh
mengubah kontrak MCP yang ditemukan Platform.

### Auth API untuk web admin

- `POST /api/auth/login` menerima username dan password, lalu membuat cookie
  sesi.
- `GET /api/auth/me` mengembalikan admin aktif berdasarkan cookie.
- `POST /api/auth/logout` menghapus cookie sesi.

Login gagal selalu mengembalikan pesan generik agar tidak membedakan username
yang ada dan tidak ada. Endpoint mutation memverifikasi `Origin` atau
`Referer` terhadap allowlist instansi.

### Admin API

- `GET /api/admin/dashboard/summary` mengembalikan jumlah total, antrean,
  sedang ditinjau, disetujui, dan ditolak.
- `GET /api/admin/applications` mendukung filter status, service code,
  pencarian tiket, serta pagination terbatas.
- `GET /api/admin/applications/{ticket_number}` mengembalikan detail aman,
  metadata dokumen, dan timeline.
- `POST /api/admin/applications/{ticket_number}/decision` mencatat
  `under_review`, `approved`, atau `rejected` beserta alasan.

Semua route `/api/admin/*` memerlukan sesi admin. Transisi status tetap
divalidasi oleh domain service dan menghasilkan `409 Conflict` untuk transisi
yang sudah usang atau tidak diizinkan.

### Endpoint yang dihapus

- `POST /api/public/applications/{service_code}`
- `POST /api/public/status`
- `GET /api/services`
- `GET /api/services/{service_code}/requirements`
- `GET /api/officer/applications`
- `POST /api/officer/applications/{ticket_number}/decision`

Route lama tidak dialihkan ke kanal baru. Ia mengembalikan `404` agar tidak
ada jalur kompatibilitas yang tanpa sengaja mempertahankan akses publik atau
token browser.

## Autentikasi dan Model Data Admin

Masing-masing database instansi memperoleh tabel user lokal minimal dengan
kolom identifier, username unik, password hash, status aktif, serta waktu
pembuatan dan pembaruan. Password disimpan sebagai bcrypt hash; plaintext
password tidak ditulis ke database atau log.

Akun admin awal dibuat melalui mekanisme bootstrap eksplisit dari environment
instansi, mengikuti pola PPID. Bootstrap bersifat idempotent: akun yang sudah
ada tidak ditimpa diam-diam. Environment minimum setiap instansi mencakup:

- username dan password bootstrap admin;
- secret penandatanganan sesi yang kuat;
- masa berlaku sesi;
- konfigurasi `Secure`, `SameSite`, dan domain cookie; serta
- origin admin yang diizinkan.

Cookie sesi menggunakan `HttpOnly`, `Secure` di production, `SameSite=Lax`
atau kebijakan yang lebih ketat jika deployment memungkinkan, path `/`, dan
masa berlaku terbatas. Token sesi tidak dapat dikirim melalui body, query,
local storage, atau header buatan browser.

Konfigurasi `DUKCAPIL_OFFICER_TOKEN` dan `DPMPTSP_OFFICER_TOKEN` dihentikan
setelah cutover. Integration token dan MCP access token tetap dipertahankan
karena melindungi kanal server-to-server yang berbeda.

## Struktur Web Admin

Kedua aplikasi Vite menggunakan pola route berikut:

- `/` mengarahkan ke `/admin` bila sesi valid, selain itu ke `/admin/login`;
- `/admin/login` menampilkan form login;
- `/admin` menampilkan dashboard ringkas;
- `/admin/applications` menampilkan antrean dan riwayat dengan filter;
- `/admin/applications/:ticketNumber` menampilkan detail, timeline, dan aksi;
- route lain menampilkan halaman tidak ditemukan tanpa konten layanan warga.

Auth provider memeriksa `/api/auth/me` saat aplikasi dimuat. Protected route
menahan render data admin selama pemeriksaan sesi. Respons `401` dari Admin API
menghapus state user dan mengarahkan kembali ke login dengan aman.

### Komponen bersama secara konseptual

Masing-masing web tetap memiliki implementasi lokal, tetapi menggunakan
batas komponen yang sama:

- `AuthProvider` untuk status sesi, login, dan logout;
- `ProtectedRoute` untuk pembatas route admin;
- `AdminShell` untuk sidebar/topbar, identitas instansi, dan menu akun;
- `DashboardPage` untuk ringkasan antrean;
- `ApplicationsPage` untuk filter, tabel, loading, empty, dan error state;
- `ApplicationDetailPage` untuk data pengajuan, metadata berkas, timeline,
  dan keputusan;
- komponen kecil untuk status badge, dialog keputusan, dan error state.

Komponen tidak menerima token rahasia sebagai prop. API client selalu
menggunakan cookie melalui request same-origin.

## Desain Visual Dukcapil — Adaptasi Asana

Dukcapil memakai bahasa visual `asana.design.md` sebagai aplikasi admin
light-mode, bukan menyalin halaman marketingnya secara literal.

- Canvas putih dengan hairline `#e7e7e7` menjadi dasar dashboard.
- Indigo `#222875` dipakai untuk sidebar, panel ringkasan utama, atau satu
  surface bertegangan tinggi; bukan sebagai warna setiap tombol.
- Primary action memakai near-black `#0d0d0d` dengan teks putih dan radius
  pill.
- Secondary action memakai canvas putih, hairline, dan radius pill.
- Pale sky `#cbefff` dipakai untuk callout informasional yang penting.
- Coral tint hanya dipakai pada chip atau label kontekstual di dalam surface,
  bukan sebagai warna CTA atau latar halaman.
- Card menggunakan hairline tanpa drop shadow. Radius card berada pada
  rentang 10-16px; aksi interaktif memakai pill.
- Display menggunakan stack Ghost/Helvetica yang tersedia, sedangkan body
  memakai TWK Lausanne/Helvetica dengan fallback sistem. Implementasi tidak
  bergantung pada font proprietary atau request font eksternal agar deployment
  tetap deterministik.
- Kepadatan dashboard lebih rapat daripada marketing Asana: headline
  responsif sekitar 28-40px, body 14-16px, dan spacing 14/16/24/32px.

Login menggunakan komposisi dua panel pada desktop: form putih yang tenang dan
panel indigo sebagai identitas Dukcapil. Pada mobile hanya form utama yang
diprioritaskan. Dashboard memakai sidebar indigo, header putih, kartu statistik
ber-hairline, dan tabel antrean yang ringan.

## Desain Visual DPMPTSP — Adaptasi Linear

DPMPTSP memakai bahasa visual `linear.design.md` sebagai aplikasi admin
dark-only.

- Canvas memakai near-black `#010102`, bukan pure black.
- Hierarki surface mengikuti `#0f1011`, `#141516`, `#18191a`, dan `#191a1b`.
- Hairline memakai `#23252a` dengan varian lebih kuat hanya untuk fokus atau
  surface aktif.
- Lavender `#5e6ad2` adalah satu-satunya aksen brand dan hanya dipakai pada
  primary action, focus ring, active navigation, dan penanda terpilih.
- Card tidak memakai drop shadow; kedalaman berasal dari surface ladder dan
  border.
- Primary action berbentuk rounded rectangle 8px, bukan pill. Status badge
  boleh pill karena bersifat metadata.
- Display memakai stack Linear Display/SF Pro Display/Inter dan body memakai
  Linear Text/Inter dengan fallback sistem. Mono digunakan untuk nomor tiket.
- Heading memakai negative tracking secara terkendali; dashboard memakai skala
  28-40px, bukan display marketing 56-80px.

Login menggunakan form gelap pada surface-1 dengan panel identitas minimal.
Dashboard memakai sidebar canvas, panel surface-1, tabel padat, dan lavender
secara hemat. Warna semantic merah atau hijau hanya digunakan ketika status,
validasi, atau hasil aksi memang memerlukannya; warna tersebut tidak menjadi
dekorasi atau aksen brand kedua.

## Konten dan Interaksi Admin

Dashboard menampilkan angka operasional yang benar-benar tersedia dari API,
bukan statistik demo hard-coded. Antrean awal tidak boleh berisi row sintetis
sebelum autentikasi atau sebelum request berhasil.

Daftar pengajuan menampilkan paling sedikit nomor tiket, layanan, pemohon yang
dimasking sesuai kebijakan, status, dan waktu pembaruan. Filter status dan
layanan dapat dikombinasikan. Search hanya mencari nomor tiket atau field aman
yang telah ditentukan server; browser tidak membuat pencarian bebas atas
payload sensitif.

Detail pengajuan menampilkan payload yang diperlukan petugas, metadata dokumen
tanpa URL publik, serta timeline append-only. Aksi keputusan memakai dialog
terstruktur, bukan `window.prompt`. Alasan wajib diisi. Tombol yang tidak sesuai
dengan state saat ini tidak ditampilkan atau dinonaktifkan berdasarkan respons
server, tetapi server tetap menjadi sumber kebenaran.

Tidak ada copy seperti "layanan warga", "mulai pengajuan", "lacak pengajuan",
atau link kembali ke beranda publik. Identitas halaman secara eksplisit
menyebut "Workspace Admin" atau "Ruang Kerja Petugas".

## Error Handling dan State

- Saat `/api/auth/me` masih berjalan, protected route menampilkan loading state
  netral dan tidak merender data antrean lama.
- Login `401` menampilkan pesan generik; field password dibersihkan setelah
  kegagalan.
- Sesi kedaluwarsa menghapus state lokal dan mengarahkan ke login tanpa loop.
- Kegagalan load dashboard atau daftar menampilkan error state dengan retry.
- Empty state membedakan "belum ada pengajuan" dari kegagalan jaringan.
- Mutation keputusan menonaktifkan tombol selama request dan hanya
  memperbarui UI setelah server berhasil.
- `409` menampilkan bahwa status telah berubah dan memuat ulang detail terbaru.
- `422` menampilkan alasan validasi dekat field catatan.
- Error tak dikenal tidak menampilkan stack trace, token, payload sensitif,
  atau detail database.
- Ketidaktersediaan satu instansi tidak mengubah status instansi lain dan
  tidak membuat Platform menganggap tiket tidak ada.

## Keamanan dan Privasi

- CORS wildcard dihentikan. Admin origin dikonfigurasi eksplisit per instansi.
- Semua mutation berbasis cookie memerlukan origin tepercaya.
- Password hash, session secret, integration token, dan MCP access token tidak
  masuk ke bundle web atau log.
- Rate limit diterapkan pada login; respons gagal tidak membocorkan keberadaan
  user.
- List endpoint hanya mengembalikan projection yang dimasking. Detail lengkap
  memerlukan sesi admin aktif.
- Nomor tiket tetap non-sekuensial dan idempotency tetap divalidasi pada
  submission melalui MCP.
- Dokumen tetap privat; daftar hanya menerima metadata aman dan detail tidak
  membuat URL publik permanen.
- Semua keputusan mencatat actor admin dan alasan pada event audit.
- API mengabaikan actor, role, atau status otorisasi yang dikirim browser.

## Responsivitas dan Aksesibilitas

- Layout mendukung desktop lebar, tablet, dan mobile mulai 320px tanpa
  horizontal overflow pada shell.
- Sidebar berubah menjadi drawer atau navigasi ringkas di layar kecil.
- Tabel menyediakan representasi kartu atau scroll region berlabel pada layar
  sempit tanpa menyembunyikan aksi penting.
- Semua form memiliki label eksplisit, error yang terhubung melalui ARIA, dan
  focus ring yang terlihat.
- Dialog keputusan mengelola focus trap dan mengembalikan fokus ke pemicu saat
  ditutup.
- Warna status tidak menjadi satu-satunya pembeda; selalu ada label teks.
- Kontras teks, control, dan focus state memenuhi WCAG AA.
- Animasi menghormati `prefers-reduced-motion`.

## Strategi Cutover

Cutover dilakukan per instansi dengan urutan aman:

1. Tambahkan tabel admin, hashing password, konfigurasi sesi, dan Auth API.
2. Tambahkan Admin API terautentikasi dan pertahankan sementara officer route
   hanya selama test migrasi internal.
3. Tambahkan Integration API untuk katalog/persyaratan dan pindahkan MCP client
   ke route tersebut.
4. Buktikan seluruh test MCP dan perjalanan Gov-Agent masih lulus.
5. Ganti web lama dengan login serta workspace admin-only.
6. Hapus public route, public API, officer token route, kode client publik,
   environment lama, dan test yang sudah tidak relevan.
7. Jalankan verifikasi bahwa route lama mengembalikan `404` dan tidak ada
   secret masuk ke bundle.

Tidak ada periode ketika browser publik diarahkan ke Integration API. Tidak
ada fallback dari MCP ke public route lama.

## Strategi Pengujian

### API

- Login benar membuat cookie HttpOnly; login salah tidak membuat cookie.
- `/api/auth/me`, logout, expiry, user nonaktif, dan origin rejection diuji.
- Semua `/api/admin/*` menolak request tanpa sesi.
- Integration catalog, requirements, validation, submission, dan status
  menolak token salah serta lulus dengan token MCP yang benar.
- Public route dan officer-token route lama menghasilkan `404`.
- Transisi status valid, invalid, stale, dan audit actor diuji.
- Projection list dimasking dan detail hanya dapat dibaca admin.
- Database Dukcapil tidak memperoleh tabel DPMPTSP dan sebaliknya.

### Web

- Root tanpa sesi mengarahkan ke login; sesi valid mengarahkan ke dashboard.
- Tidak ada katalog warga, formulir submission, tracking form, atau navigation
  publik pada DOM dan route table.
- Token tidak diminta, disimpan, atau dikirim oleh komponen web.
- Dashboard menangani loading, empty, success, `401`, dan retry.
- Filter, detail, dialog alasan, keputusan, logout, dan responsive navigation
  diuji dengan Testing Library.
- Snapshot atau screenshot visual memverifikasi token Asana pada Dukcapil dan
  token Linear pada DPMPTSP di desktop serta mobile.

### MCP dan end-to-end

- Test MCP membuktikan katalog dan persyaratan memakai integration header.
- Nama tool serta schema yang ditemukan Platform tidak berubah.
- Satu pengajuan Dukcapil dan satu pengajuan DPMPTSP berhasil melalui perjalanan
  browser Gov-Agent nyata sampai memperoleh tiket.
- Petugas login ke portal yang benar, memproses tiket, lalu Gov-Agent membaca
  status terbaru melalui MCP.
- Mematikan satu MCP tidak memutus PPID atau instansi lain.

## Dokumentasi dan Operasional

README, Compose, contoh environment, dan verifikasi repository diperbarui agar
tidak lagi menyebut portal warga Dukcapil/DPMPTSP atau officer token browser.
Dokumentasi menjelaskan dua kanal yang tersisa: Integration API untuk MCP dan
Admin API untuk web internal.

Credential contoh selalu berupa placeholder. Bootstrap admin, rotasi session
secret, origin production, cookie secure, dan recovery akun dicatat sebagai
runbook operasional. Log harus membedakan kegagalan auth admin, kegagalan MCP,
dan kegagalan domain tanpa mencatat secret atau payload sensitif.

## Kriteria Penerimaan

1. Dukcapil dan DPMPTSP tidak memiliki halaman, navigation, form, atau route
   layanan warga.
2. Seluruh public API dan officer-token API lama mengembalikan `404`.
3. Katalog, persyaratan, validasi, submission, dan status hanya dapat diakses
   melalui Integration API terautentikasi yang dipakai MCP.
4. Gov-Agent tetap dapat menyelesaikan pengajuan dan pelacakan tiga layanan
   pada masing-masing instansi tanpa perubahan kontrak tool publiknya.
5. Root web tanpa sesi selalu menuju login admin; data operasional tidak pernah
   dirender sebelum autentikasi berhasil.
6. Admin login memakai username/password, bcrypt, cookie HttpOnly, expiry, dan
   pemeriksaan trusted origin.
7. Semua Admin API menolak request anonim dan tidak menggunakan officer token
   dari browser.
8. Dukcapil mengikuti visual Asana: canvas terang, indigo sebagai panel,
   near-black pill CTA, hairline, dan coral terbatas pada chip.
9. DPMPTSP mengikuti visual Linear: dark canvas, surface ladder, lavender
   tunggal, negative tracking, dan tanpa drop shadow.
10. Dashboard, daftar, detail, timeline, dan keputusan petugas berfungsi pada
    desktop dan mobile dengan state loading, empty, error, serta retry.
11. Tidak ada credential, data warga nyata, atau URL dokumen publik dalam
    source, bundle, seed, screenshot, test, atau log.
12. Test API, web, MCP, integrasi Gov-Agent, build, typecheck, lint, dan
    verifikasi Compose terkait lulus untuk kedua instansi.
