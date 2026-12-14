# Uji eksploratif multi-MCP lewat browser — 14 Desember 2026

Kode sesi: `1409-X7`. Lingkungan: stack lokal terprovisi di `http://localhost:3000`
(`gemastik-platform-web-1`, `gemastik-platform-api-1`, PostgreSQL, serta server MCP
PPID/Dukcapil/DPMPTSP), ditambah dua server fixture `scripts/mcp-ownership-fixtures.mjs`
(port 9101/9102) dan satu salinan sementara pada port 9103/9104 untuk uji perubahan
endpoint. Pengujian dilakukan dengan Chromium (Playwright) secara interaktif: setiap
langkah memakai klik/ketik/Tab/Enter/Escape/Back/Forward/refresh pada kontrol yang
terlihat, dan keputusan langkah berikutnya diambil dari tampilan aktual (screenshot +
aksesibilitas). Tidak ada penyiapan state lewat API atau SQL; SQL hanya dibaca untuk
diagnosis setelah gejala terlihat di UI.

Versi kode: commit `37e967e` + perbaikan pada working tree. Browser memuat build
terbaru karena web dan API dijalankan bind-mount dengan `next dev` / `nest start --watch`
(API di-restart setelah perubahan agar kompilasi Windows terpakai).

## Inventaris

### Awal (E01)

| Portal | Koneksi | Pemilik | Revisi terbit | Tool/Skill | Kesehatan |
| --- | --- | --- | --- | --- | --- |
| Platform | Antrean | Dukcapil | r1 | 16/16 · 4/4 | Sehat |
| Platform | Dukcapil | Dukcapil | r13 | 16/16 · 4/4 | Sehat |
| Platform | DPMPTSP | DPMPTSP | r10 | 16/16 · 4/4 | Sehat |
| Platform | PPID | PPID | r41 | 12/12 · 4/4 | Sehat |
| Dukcapil | Antrean, Dukcapil | Dukcapil | r1, r13 | idem | Sehat |
| DPMPTSP | DPMPTSP | DPMPTSP | r10 | idem | Sehat |

ID: `Antrean 8d9d6bdc-…`, `Dukcapil d5e124e0-…`, `DPMPTSP 3aaaf4b4-…`, `PPID 33970125-…`.
Bukti: `E01-*`, `E12-final-*`.

### Akhir (E12)

Inventaris kembali persis ke keadaan awal (4 koneksi di platform, 2 di Dukcapil, 1 di
DPMPTSP; revisi dan publikasi tidak berubah). Koneksi uji `QA-1409-X7-A`
(`7a87f47f-49e3-4eb0-a7f7-3c5e818ee55e`) dan `QA-1409-X7-B`
(`9945adc5-ecdb-4a39-9a7b-724b9cda5c86`) sudah dihapus; URL lama menghasilkan
"Halaman tidak ditemukan" tanpa kontrol tool. Bukti: `E12-final-*.png`,
`E12-old-link-*.png`.

Putaran bukti tambahan E07 memakai koneksi sementara `QA-1409-X7-E07`
(`5bad9a71-98b7-4d1d-a8e4-13b62c6bfce1`) dan `QA-1409-X7-HEALTH`; keduanya sudah
dihapus dan daftar akhir Dukcapil kembali dua koneksi awal
(`E07b-final-inventory-after-cleanup.png`, `E07b-final-inventory.png`). Semua proses
fixture sudah dihentikan (port 9101–9104 mati).

## Selisih penghitung fixture

| Langkah | Sebelum | Sesudah | Selisih |
| --- | --- | --- | --- |
| Uji tool A (`{"query":"uji-A"}`) | 0,0 | 1,0 | (1,0) |
| Uji tool B (`{"query":"uji-B"}`) | 1,0 | 1,1 | (0,1) |
| Tool A dinonaktifkan, discovery, uji B | 1,1 | 1,2 | (0,1) hanya B |
| Warga memakai Fixture A | 1,2 | 2,2 | (1,0) |
| Warga memakai Fixture B (A draf) | 2,2 | 2,3 | (0,1) |
| E07: r1 terbit, r2 draf, warga memakai Fixture B (bukti ulang) | 0,1 | 0,2 | (0,1) hanya server B |
| Tarik publikasi A: tawaran lama + sesi aktif | 2,3 | 2,3 | (0,0) |
| Ubah endpoint A (origin 9103): sesi lama | 2,3 / 0,0 | 2,3 / 0,0 | (0,0) di kedua server |
| A terbit ulang, warga memakai A | 2,3 | 3,3 | (1,0) |
| Uji tool A setelah B dihapus (E12) | 5,1 | 6,1 | (1,0) |

Tidak ada satu pun panggilan ke server yang salah. Fixture dijalankan ulang beberapa
kali untuk skenario revisi, sehingga nilai absolut di screenshot berbeda; tabel di atas
memakai selisih pada tiap langkah.

## Hasil per alur

| Alur | Peran dan variasi | Hasil aktual | Bukti sebelum/sesudah | Perbaikan dan uji ulang | Status |
| --- | --- | --- | --- | --- | --- |
| E01 | Admin platform, Dukcapil, DPMPTSP; cari PPID/Dukcapil/Antrean/DPMPTSP, filter pemilik, kosongkan pencarian, cari nama instansi lain dari workspace | Inventaris awal cocok. Workspace hanya menampilkan milik sendiri; pencarian PPID/DPMPTSP di Dukcapil dan sebaliknya nol hasil tanpa bocoran, termasuk katalog skill. Ditemukan: hasil kosong menghilangkan seluruh toolbar sehingga pencarian tidak bisa dikosongkan. | `E01-platform-*`, `E01-workspace-*`, sebelum: `E01-workspace-dukcapil-search-PPID.png` (hanya status kosong) | Toolbar tetap tampil + tombol **Atur ulang filter**; halaman katalog skill juga mempertahankan toolbar. Tes: `mcp-collection-empty.test.tsx`, `skill-catalog-empty.test.tsx`. Sesudah: `E01b-dukcapil-empty-fixed.png`, `E01b-dukcapil-after-reset.png` | Lulus |
| E02 | Admin Dukcapil; simpan kosong, endpoint salah format, endpoint non-loopback, Escape, buat A, edit nama lalu kembalikan | Validasi nama/URL berjalan; Escape tidak membuat baris. Endpoint `http://example.com/...` menghasilkan HTTP 500 dan pesan generik. A dibuat sebagai draf, publikasi nonaktif sebelum discovery, ID/pemilik tetap saat rename. | `E02-dialog-open.png`, `E02-empty-name.png`, `E02-example-com-save.png`, `E02-A-detail.png` | Simpan kini mengembalikan hasil bertipe; pesan "Endpoint MCP harus HTTPS…" tampil inline, tanpa 500. Input dikendalikan (menghapus warning Base UI). Tes: `mcp-actions.test.ts`, `mcp-connection-form.test.tsx`. Sesudah: `E02-after-save-A.png` | Lulus |
| E03 | Admin platform; pilih pemilik eksplisit, konflik nama beda kapital, buat B untuk Dukcapil | Tanpa pemilik ditolak validasi native. Konflik nama memberi pesan yang bisa ditindaklanjuti tanpa duplikat. B memakai ID sama di kedua portal, tidak muncul di DPMPTSP, pemilik tidak bisa diubah. | `E03-platform-*`, `E03-dukcapil-B-detail.png`, `E03-dpmptsp-search-QA.png` | Tidak ada perubahan kode; verifikasi ID `9945adc5…` di kedua portal | Lulus |
| E04 | Admin Dukcapil; periksa kesehatan + discovery A dan B; buka katalog skill; warga bertanya "Saya ingin memeriksa status contoh Fixture A" | Keduanya sehat, revisi 1, 1/1 tool & skill, tetap draf. Tautan skill menuju ID koneksi A. Warga hanya mendapat jawaban teks, tanpa tawaran A, penghitung 0,0. | `E04-A-health.png`, `E04-A-discovery.png`, `E04-skill-detail-fixture-a.png`, `E04-warga-fixture-a-answer.png` | Tidak ada perubahan kode | Lulus |
| E05 | Admin Dukcapil; JSON `{`, `[]`, lalu `{"query":"uji-A"}` dan `uji-B`; nonaktifkan tool A, discovery ulang, uji B, aktifkan lagi | Validasi JSON terbaca dan penghitung tetap. A `(1,0)` server A; B `(0,1)` server B. Tool nonaktif tetap nonaktif setelah discovery dan tidak dapat dipanggil; B tetap berfungsi. Ditemukan: tombol uji tetap aktif dan berlabel "Diizinkan" untuk tool nonaktif, lalu gagal dengan 500. | `E05-A-invalid-json-*.png`, `E05-A-valid-result.png`, `E05-A-tool-disabled.png` | Tombol uji dinonaktifkan untuk tool nonaktif, badge "Nonaktif"; kegagalan pra-dispatch dikembalikan sebagai pesan. Tes: `tool-mapping.test.tsx`, `mcp-tool-table.test.tsx` (aria-label switch). Sesudah: `E05-A-after-rediscovery.png`, `E05-B-after-A-disabled.png` | Lulus |
| E06 | Admin Dukcapil publikasikan A; warga memakai A; minta B yang masih draf; publikasikan B lalu warga memakai B | A terbit r1 di kedua portal, B draf. Kartu tawaran A muncul, aktivasi berhasil, jawaban "Server A", selisih (1,0). B draf tidak pernah ditawarkan/dipanggil. Setelah B terbit, kartu B muncul dan hanya B dipanggil (0,1). Ditemukan: model mencari "cek status" dan menjatuhkan nama "Fixture A/B" sehingga layanan yang diminta tidak ditawarkan. | Sebelum: `E06-warga-offer-A.png` (tanpa kartu), `E06-citizen-B-offer.png`; sesudah: `E06-final-offer-A.png`, `E06-citizen-B-status-result.png` | Pencarian layanan menggabungkan hasil query model dengan layanan yang disebut eksplisit di pesan warga; nama eksplisit diprioritaskan; instruksi prompt diperjelas; kartu tawaran deterministik bila warga menyatakan niat dan model menyebut satu layanan. Tes: `skill-runtime.test.ts` (whole-word match, merge, limit). | Lulus |
| E07 | Dua tab admin pada B; discovery identik (r1→r1, lalu r2→r2), salinan fixture dengan deskripsi berubah (r2…r5); warga memakai r1 saat r2 masih draf; publikasi dari tab lama; publikasi r2 tanpa menarik r1; matikan fixture dan cek alasan kesehatan | Discovery identik tidak menaikkan revisi (`r1→r1` dan `r2→r2`). Ditemukan: saat r1 terbit dan r2 draf hanya ada **Tarik publikasi**; konflik dari tab usang menghasilkan 500; kegagalan fixture menampilkan alasan tidak terbaca; **dan discovery draf menonaktifkan seluruh tool revisi terbit sehingga warga gagal memanggil `fixture.status`**. Setelah perbaikan: kartu tawaran warga memakai ringkasan r1 ("Layanan fixture B", bukan "revisi dua"), panggilan tool berhasil dari server B dengan selisih (0,1), publikasi tetap r1; fixture dimatikan → status Bermasalah, alasan "Server MCP tidak dapat dihubungi atau negosiasi protokol gagal.", revisi terbit r1 tetap; publikasi r2 tanpa menarik r1 berhasil; konflik tab usang ditampilkan inline. | Sebelum: `E07-tab1-r2-draft.png`, `E07-stale-publish-conflict.png` (500), `E07b-retry-answer.png` (gagal "Terjadi kesalahan sistem" pada percobaan sebelum migrasi 0018), `E07-fixture-down-discovery.png` | `PublicationControls` baru; konflik inline + muat ulang; alasan kesehatan memetakan kode; **migrasi `0018-mcp-published-toolset.sql`**: tool revisi yang masih terbit tidak dinonaktifkan saat discovery draf (indeks unik per koneksi+revisi+nama, healing data lama) dan tes integrasi `mcp-ownership.test.ts`. Tes: `mcp-publication-controls.test.tsx`, `mcp-connection-detail-health.test.tsx` (3 tes), integrasi PostgreSQL 2/2 lulus. Sesudah: `E07b-identical-discovery-revision-unchanged.png`, `E07b-admin-r2-draft-r1-live.png`, `E07b-citizen-offer-r1-while-r2-draft.png`, `E07b-citizen-r1-answered.png`, `E07b-health-reason-readable.png`, `E07b-health-reason-readable-browser.png`, `E07b-final-inventory-after-cleanup.png` | Lulus |
| E08 | Admin Dukcapil menarik publikasi A; tawaran lama dan sesi aktif warga; cari A di percakapan baru; B; terbitkan ulang A; ubah endpoint ke origin fixture lain (port 9103) lalu kembalikan | A tetap di daftar admin sebagai Draf. Tawaran lama: "Keputusan ini sudah tidak berlaku…" tanpa panggilan. Sesi aktif: pesan pemulihan jelas dan 0 panggilan. Percakapan baru tidak menawarkan A; B tetap jalan; A terbit ulang bekerja. Perubahan endpoint mencabut publikasi, menutup akses lama, mewajibkan discovery (tombol publikasi nonaktif); pulih setelah discovery + publikasi. | Sebelum: `E08-active-recovery-message.png` (jawaban generik), `E08-endpoint-change-old-session.png`; sesudah: `E08-active-recovery-notice.png`, `E08-endpoint-changed-revoked.png`, `E08-endpoint-discovery-republished.png` | Sesi layanan yang publikasinya ditarik diakhiri eksplisit dan dijawab dengan pesan pemulihan deterministik; endpoint `/mcp-alt` ditolak kebijakan, sehingga variasi memakai origin fixture lain yang sah (tidak melonggarkan aturan). Tes: `skill-runtime.test.ts`, unit API. | Lulus |
| E09 | Admin DPMPTSP membuka URL detail A Dukcapil, path workspace sendiri dengan ID A, mendaftarkan endpoint A, lalu satu profil berganti akun Dukcapil → DPMPTSP dengan Back/Forward/refresh | URL lintas instansi diarahkan ke login dengan "Akses ditolak"; path sendiri dengan ID asing 404 tanpa detail. Endpoint A ditolak "Endpoint sudah terdaftar pada pemilik lain…" tanpa duplikat. Setelah logout/login, Back/Forward/refresh tidak membocorkan A atau kontrolnya. | `E09-dpmptsp-dukcapil-detail-url.png`, `E09-dpmptsp-own-path-foreign-id.png`, `E09-dpmptsp-endpoint-conflict.png`, `E09-after-back.png` | Tidak ada perubahan kode | Lulus |
| E10 | Warga; "Saya ingin mengurus KTP yang hilang", isi formulir sintetis, batalkan tanpa kirim; alur PPID; "Apa syarat izin reklame di DPMPTSP?" dan ikuti tawaran | KTP: kartu muncul, formulir MCP App terbuka, isian sintetis diisi, layanan diakhiri tanpa mengirim (tanpa tiket), penghitung fixture tetap. PPID: klarifikasi dua layanan lalu kartu **Informasi Publik · PPID** dan aktivasi. Reklame: kartu **Izin Reklame · DPMPTSP**; formulir baru kosong (penanda lama tidak terbawa). Fixture A/B tidak dipanggil. | `E10-KTP-form-filled.png`, `E10-KTP-cancelled.png`, `E10-PPID-clarified-offer.png`, `E10-reklame-offer.png`, `E10-dpmptsp-form-clean.png` | Kartu tawaran deterministik untuk niat layanan (termasuk klarifikasi PPID) dan untuk pertanyaan syarat yang tidak punya bukti terbit. Tes: `skill-runtime.test.ts`. | Lulus |
| E11 | Admin Dukcapil pada 390×844 dan 1440×900; pencarian, detail B, dialog uji tool, edit, Tab/Enter/Escape, scroll, nama panjang, klik ganda simpan | Tidak ada overflow horizontal. Dialog uji dapat dibuka dengan Enter dan fokus kembali ke tombol setelah Escape. Nama 120+ karakter membungkus tanpa merusak tata letak. Klik ganda simpan hanya mengirim satu permintaan. Tidak ada error konsol pada alur edit/uji. | `E11-mobile-list.png`, `E11-mobile-B-detail.png`, `E11-mobile-tool-dialog.png`, `E11-mobile-long-name.png`, `E11-desktop-B-detail.png` | Switch tool diberi nama aksesibel; input formulir dikendalikan. Error konsol Base UI pada dialog hapus diperbaiki (`AlertDialogAction` tanpa `render` ganda). | Lulus |
| E12 | Admin Dukcapil; hapus B (batalkan dulu), tarik publikasi, hapus; uji A; hapus A; buka tautan lama; bandingkan inventaris | Pembatalan mempertahankan B. Setelah tarik publikasi + konfirmasi, B hilang. A masih dapat diuji (selisih 1,0). Setelah A dihapus, inventaris kembali ke awal, tautan lama 404 tanpa kontrol tool, penghitung tidak bertambah. | `E12-B-delete-cancel-dialog.png`, `E12-A-remains-after-B-delete.png`, `E12-old-link-*.png`, `E12-final-*.png` | Perbaikan console error dialog hapus diverifikasi dengan koneksi sementara `QA-1409-X7-TEMP` (dibuat lalu dihapus): `E12-delete-flow-console-clean.png` | Lulus |

## Temuan dan perbaikan (akar penyebab)

1. **Toolbar hilang saat hasil pencarian kosong** (MCP koneksi dan katalog skill).
   Halaman mengganti seluruh koleksi dengan status kosong. Diperbaiki dengan merender
   toolbar selalu dan menaruh status kosong di dalam koleksi + tautan atur ulang.
2. **Kesalahan simpan/uji/publikasi sebagai HTTP 500.** Server action melempar error
   domain. Sekarang simpan koneksi, uji tool, dan publikasi mengembalikan hasil bertipe
   (`{ok:false,message}`) dan formulir menampilkan pesan spesifik; peta kode endpoint
   dilengkapi (`MCP_URL_*`, `MCP_DNS*`, `MCP_PRIVATE_ADDRESS`, `MCP_REDIRECT_FORBIDDEN`, …).
3. **Draf revisi baru tidak bisa diterbitkan saat revisi lama masih terbit.** Hanya
   tombol tarik yang tersedia. `PublicationControls` baru menampilkan publikasi revisi
   baru dan penarikan sekaligus; konflik revisi ditangani inline.
4. **Konflik revisi dari tab usang merusak halaman.** Ditangani sebagai hasil bertipe
   dengan pesan "Revisi discovery sudah berubah di tab lain…" dan tombol muat ulang.
5. **Tool nonaktif tetap dapat diuji dan dilabeli "Diizinkan".** Tombol uji dinonaktifkan,
   badge menjadi "Nonaktif", dan kegagalan pra-dispatch dijelaskan.
6. **Switch aktif tool tanpa nama aksesibel.** Ditambahkan `aria-label`.
7. **Alasan kesehatan tidak terbaca saat gagal.** Kode kegagalan dipetakan ke kalimat
   yang dapat dipahami.
8. **Layanan yang disebut warga tidak ditawarkan** karena model memparafrasekan query.
   Hasil pencarian kini menggabungkan layanan yang disebut eksplisit (whole-word),
   memprioritaskannya, dan membuat kartu tawaran deterministik untuk niat layanan.
9. **Sesi layanan yang publikasinya ditarik dijawab dengan pesan knowledge generik.**
   Sesi ditutup eksplisit dan dijawab dengan pesan pemulihan yang menjelaskan sebabnya.
10. **Error konsol Base UI pada dialog hapus** (`AlertDialogAction` merender button di
    dalam button). Diperbaiki; alur hapus diverifikasi bersih.
11. **Discovery revisi draf mengosongkan toolset revisi yang masih terbit.**
    `replace_mcp_discovery_v2` menonaktifkan semua `mcp_tools` koneksi, sedangkan runtime
    memuat `t.is_active and t.discovery_revision = c.published_revision`, sehingga
    warga gagal memanggil tool walaupun layanan r1 masih terbit. Migrasi
    `0018-mcp-published-toolset.sql` mempertahankan tool revisi terbit tetap aktif
    (indeks unik dipindah ke `(connection_id, discovery_revision, name)`), menyembuhkan
    data yang sudah terdampak, dan tes integrasi PostgreSQL mengunci perilakunya.
12. **Alasan kesehatan untuk kegagalan negosiasi MCP.** Kode `ERA_NEGOTIATION_FAILED`
    dipetakan ke "Server MCP tidak dapat dihubungi atau negosiasi protokol gagal." dan
    diverifikasi ulang lewat browser dengan koneksi ke endpoint mati.

## Berkas yang diubah

- API: `src/conversations/agent/agent-runtime.service.ts` (pencarian nama eksplisit,
  fallback tawaran, pesan pemulihan sesi), `service-registry.service.ts`
  (`lastEndedService`), `skill-runtime.ts` (`messageNamesService`,
  `mergeNamedServices`), `src/database/sql/0018-mcp-published-toolset.sql` (baru),
  `src/database/migrations/migrations.ts`, `test/unit/skill-runtime.test.ts`,
  `test/integration/mcp-ownership.test.ts`.
- Web: halaman daftar/detail MCP workspace & platform, halaman katalog skill,
  `components/mcp/{mcp-collection,connection-form,test-tool-dialog,tool-table,connection-detail-sections}.tsx`,
  `components/mcp/publication-controls.tsx` (baru), `lib/mcp/action-service.ts`.
- Tes baru: `mcp-collection-empty`, `skill-catalog-empty`, `mcp-publication-controls`,
  `mcp-tool-table`, `mcp-connection-detail-health`; tes diperbarui:
  `mcp-connection-form`, `tool-mapping`, `mcp-actions`, `skill-runtime`.

`git diff --stat`: 23 berkas berubah, plus `0018-mcp-published-toolset.sql` dan 6 berkas
tes/komponen baru.

## Hasil tes dan kualitas

| Perintah | Hasil |
| --- | --- |
| `npx vitest run` (platform web, host) | 119 berkas: 816 lulus, 3 gagal, 2 dilewati di dalam container. Ketiga kegagalan adalah tes kontrak yang membaca `compose.yml`/`README.md` di luar folder yang di-mount container; keempat berkas terkait lulus 38/38 saat dijalankan di host dengan repo lengkap. |
| `npx vitest run tests/components tests/unit/mcp-actions.test.ts` | 44 berkas, 232 tes lulus |
| `npx vitest run` (platform API) | 23 berkas lulus, 135 tes lulus, 23 integrasi dilewati (butuh PostgreSQL khusus) |
| `DATABASE_URL_TEST=$DATABASE_URL npx vitest run test/integration/mcp-ownership.test.ts` | 2/2 lulus terhadap PostgreSQL hasil migrasi `0018` (termasuk kasus toolset r1 tetap aktif saat r2 draf) |
| `npx eslint . --max-warnings 0` (web dan api) | Lulus |
| `npx tsc --noEmit` (web dan api) | Lulus |

## Keterbatasan dan sisa data

- Basis pengetahuan lingkungan ini tidak memiliki sumber terbit (0 sumber), sehingga
  pertanyaan syarat tidak dapat dijawab dengan sitasi. Perilaku yang diverifikasi:
  platform menawarkan layanan yang relevan alih-alih mengarang jawaban.
- Formulir MCP App tidak memiliki tombol "Batal" khusus; pembatalan dilakukan lewat
  **Akhiri layanan** dan tidak mengirim data. Ini bukan kegagalan isolasi, tetapi calon
  perbaikan UX.
- Percakapan warga, tawaran, dan audit yang dibuat selama pengujian tetap tersimpan
  (tidak ada UI penghapusan percakapan). Semua koneksi uji sudah dihapus; tidak ada
  proses fixture yang dibiarkan berjalan (port 9101–9104 sudah mati).
- Salinan fixture sementara dan skrip diagnosis dihapus dari repo; hanya bukti dan tes
  regresi yang disimpan.

## Cara mereproduksi

```bash
node scripts/mcp-ownership-fixtures.mjs        # dua server fixture + /__counts
# buka http://localhost:3000/login sebagai admin Dukcapil/DPMPTSP/platform
# jalankan alur E01–E12 pada dokumen docs/uji-eksploratif-multi-mcp.md
```
