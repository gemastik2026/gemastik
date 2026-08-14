# Penyimpanan Berkas Instansi dan Layout Sticky

Tanggal: 2026-08-14  
Scope: portal admin Dukcapil dan DPMPTSP, MCP instansi, serta API privat masing-masing.

## Ringkasan

Berkas yang dipersiapkan Platform dan dikirim melalui tool submit MCP saat ini
hanya diteruskan sebagai metadata. Perubahan ini menambahkan isi berkas sebagai
base64 dengan checksum SHA-256, menyimpannya sebagai objek privat pada volume
API instansi, dan menyediakan download yang hanya dapat dilakukan admin yang
memiliki sesi HttpOnly valid. Kedua portal juga memakai sidebar dan topbar yang
tetap terlihat ketika area kerja digulir.

## Tujuan

- Menyimpan isi setiap dokumen yang berhasil dikirim melalui MCP Dukcapil atau
  DPMPTSP.
- Memastikan file yang tersimpan sama dengan checksum dan ukuran yang dikirim.
- Menyediakan endpoint download yang terikat pada aplikasi, dokumen, dan sesi
  admin instansi.
- Menampilkan tombol download pada metadata berkas di detail pengajuan kedua
  portal.
- Menjaga database tetap menyimpan metadata dan referensi objek, bukan blob
  base64.
- Membuat sidebar dan navbar admin sticky pada desktop tanpa merusak drawer
  sidebar pada mobile.

## Batasan

- Tidak ada endpoint file publik, URL storage publik, atau token file di
  response MCP/status publik.
- Batas ukuran mengikuti policy layanan yang sudah ada: maksimal 5 MiB atau
  10 MiB per file, maksimal 12 dokumen per pengajuan.
- Penyimpanan menggunakan filesystem privat milik masing-masing API:
  `/data/documents` pada production dan path yang dapat dioverride pada test
  atau development.
- Sistem tidak mengubah kepemilikan business logic: Dukcapil dan DPMPTSP
  tetap memiliki implementasi API, MCP, storage, dan portal masing-masing.
- Data aplikasi lama yang hanya memiliki metadata tidak dibuatkan file palsu;
  UI menandainya sebagai tidak tersedia untuk diunduh.

## Desain Teknis

### Alur submit

1. Platform membaca bytes attachment yang sudah dipersiapkan dan membentuk
   entry dokumen dengan `field_key`, `filename`, `mime_type`, `size_bytes`,
   `data` (base64), dan `sha256`.
2. Tool submit MCP memakai schema entry tersebut. Tool validator tetap boleh
   menerima metadata saja agar preflight tidak mengirim ulang isi dokumen.
3. MCP memvalidasi draft, meneruskan payload JSON ke integration API, dan
   menaikkan batas transport JSON agar cukup untuk base64 seluruh dokumen
   sesuai batas policy.
4. API memvalidasi base64, checksum, ukuran hasil decode, nama file, MIME, dan
   policy layanan sebelum membuat aplikasi.
5. API menulis bytes ke file sementara di dalam direktori dokumen aplikasi,
   melakukan flush, lalu rename atomik ke nama internal berbasis UUID. Metadata
   menyimpan `document_id`, `storage_key`, nama asli, MIME, ukuran, dan checksum.
6. Jika transaksi database gagal, file sementara/final yang baru dibuat dibuang.
   Request idempoten yang sudah tersimpan tidak menulis file kedua.

### Download admin

API menambahkan:

```text
GET /api/admin/applications/{ticket_number}/documents/{document_id}
```

Endpoint memakai `get_current_admin`, mencari dokumen hanya melalui aplikasi
yang cocok, mengabaikan path dari browser, memverifikasi path tetap berada di
root storage, lalu mengembalikan `FileResponse` dengan MIME dan nama file asli.
`storage_key` tidak pernah dikirim pada response detail. Response detail hanya
menambah `document_id` dan metadata aman lainnya.

Frontend menggunakan `fetch` dengan credentials, membuat Blob URL sementara,
dan memicu download dengan nama file asli. Error autentikasi meneruskan event
sesi yang sudah dipakai portal; error download ditampilkan di kartu berkas.

### Layout sticky

- Desktop `.sidebar`: `position: sticky`, `top: 0`, tinggi viewport, dan
  overflow-y internal agar navigasi tidak hilang pada halaman panjang.
- Desktop `.admin-topbar`: `position: sticky`, `top: 0`, background solid, dan
  z-index di atas konten.
- Pada breakpoint mobile, aturan `position: fixed` dan transform drawer yang
  sudah ada tetap berlaku; topbar tetap sticky di area workspace.

## Komponen dan File

Perubahan dipertahankan terpisah pada dua sistem:

- `systems/dukcapil/mcp-server/src/institution/server.ts` dan `client.ts`:
  schema dokumen berisi data/checksum dan batas request.
- `systems/dpmptsp/mcp-server/src/institution/server.ts` dan `client.ts`:
  schema dokumen berisi data/checksum dan batas request.
- `systems/dukcapil/mcp-server/src/core/http.ts` dan
  `systems/dpmptsp/mcp-server/src/core/http.ts`: JSON body limit MCP.
- `systems/dukcapil/api/app/config.py` dan `systems/dpmptsp/api/app/config.py`:
  konfigurasi root storage.
- `systems/dukcapil/api/app/schemas.py` dan
  `systems/dpmptsp/api/app/schemas.py`: input dokumen dengan data/checksum.
- `systems/dukcapil/api/app/main.py` dan `systems/dpmptsp/api/app/main.py`:
  validasi, penyimpanan atomik, metadata detail, serta endpoint download.
- `systems/dukcapil/web/src/api.ts` dan `systems/dpmptsp/web/src/api.ts`:
  tipe dokumen dan helper download.
- `systems/dukcapil/web/src/App.tsx` dan `systems/dpmptsp/web/src/App.tsx`:
  tombol download dan state error/busy.
- `systems/dukcapil/web/src/styles.css` dan `systems/dpmptsp/web/src/styles.css`:
  sticky sidebar/topbar dan styling tombol berkas.
- Test MCP, API, dan web masing-masing sistem untuk kontrak baru, checksum,
  isolasi admin, download, dan rendering tombol.

## Keamanan dan Error

- Base64 yang malformed, checksum tidak cocok, ukuran tidak cocok, ukuran
  melewati policy, atau MIME/filename tidak valid menghasilkan `422` sebelum
  aplikasi dibuat.
- File tidak pernah ditulis dengan nama dari user; nama storage internal
  dibentuk dari UUID dan path aplikasi.
- Download tanpa sesi admin, tiket tidak cocok, document ID tidak cocok, atau
  file tidak ada menghasilkan `401`, `404`, atau `410` sesuai kondisi tanpa
  membocorkan path filesystem.
- Isi bytes dan base64 tidak dimasukkan ke log, response detail, response
  status, atau error message.
- Dokumen yang gagal ditulis tidak boleh menghasilkan aplikasi yang mengklaim
  berhasil tersimpan.

## Pengujian dan Verifikasi

- Test API terlebih dahulu dibuat gagal untuk submit dengan base64, persistensi
  bytes, checksum mismatch, idempotensi, akses download admin, dan penolakan
  akses anonim.
- Test MCP dibuat gagal untuk memastikan submit schema meneruskan `data` dan
  `sha256`, sedangkan validator tetap menerima metadata.
- Test web dibuat gagal untuk tombol `Unduh ...` dan pemanggilan download
  helper pada kedua portal.
- Jalankan test terarah, lint, typecheck, build web, lalu test browser pada
  kedua portal untuk memastikan sidebar/topbar tetap terlihat saat scroll dan
  download benar-benar memicu file.
