# Uji eksploratif multi-MCP putaran 2 — 14–15 Desember 2026

Kode sesi: `1505-R2`. Lingkungan: stack lokal terprovisi `http://localhost:3000`
(`gemastik-platform-web-1`, `gemastik-platform-api-1`, PostgreSQL, SeaweedFS, serta server
MCP PPID/Dukcapil/DPMPTSP), ditambah dua server fixture
`scripts/mcp-ownership-fixtures.mjs` pada port 9101/9102 dengan profil `full`, `reduced`,
`restored`, dan `new-b`. Pengujian dilakukan dengan Chromium (Playwright) secara
interaktif bertahap: login lewat `/login`, klik kontrol yang terlihat, ketik, Tab,
Enter, Escape, Back/Forward, refresh, dan dua tab. Tidak ada penyiapan state lewat API
atau SQL untuk membuat hasil uji lulus; SQL hanya dibaca untuk diagnosis/inventaris.

Versi kode: commit `1a4dbc6` + perubahan working tree (lihat “Berkas yang diubah”).
Migrasi diterapkan pada stack lokal: `McpDraftIsolationAndSessionLifecycle1700000000019`
(`0019-mcp-draft-isolation-and-session-lifecycle.sql`). Build web/API dimuat ulang
setelah perubahan (bind mount dev; API di-restart beberapa kali dan diverifikasi lewat
urain perilaku di browser).

Kode sesi unik: `1505-R2`. Koneksi uji yang dibuat sesi ini:

| Sebutan | Nama | ID | Pemilik | Dibuat oleh |
| --- | --- | --- | --- | --- |
| A | `QA-1505-R2-Melati` | `7103370f-8025-4f11-bced-3a7625038bd9` | Dukcapil | Admin Dukcapil |
| B | `QA-1505-R2-Kenanga` | `79775fec-623a-4afe-bf93-18a2be9aad11` | Dukcapil | Admin platform |
| C | `QA-1505-R2-Kenanga` | `80af84f9-7a81-4057-9c12-f9fa71275d64` | DPMPTSP | Admin DPMPTSP |

B dihapus pada R07; endpoint 9102 dipakai ulang untuk C setelah B dilepas. A dan C
dihapus lewat UI pada R10. Penghitung fixture direset setiap kali proses fixture
di-restart; semua bukti di bawah dicatat sebagai selisih `(a,b)` pada proses yang sama,
dan nilai nol selalu disertai uji positif pada proses tersebut.

## Inventaris awal dan akhir

Inventaris awal (R01, sebelum mutasi sesi ini):

| Portal | Koneksi | ID | Pemilik | Revisi discovery/terbit | Tool aktif | Skill aktif | Kesehatan |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Platform | Antrean | `8d9d6bdc-505d-4ce7-9a65-4d5b038c32b4` | Dukcapil | r1 / r1 | 16/16 | 4/4 | Sehat |
| Platform | Dukcapil | `d5e124e0-6f35-4ee7-b7da-683bc1b84880` | Dukcapil | r13 / r13 | 16/16 | 4/4 | Sehat |
| Platform | DPMPTSP | `3aaaf4b4-300f-4087-a5ad-70d116e65618` | DPMPTSP | r10 / r10 | 16/16 | 4/4 | Sehat |
| Platform | PPID | `33970125-631c-4bea-94b2-06191dbb57a2` | PPID | r41 / r41 | 12/12 | 4/4 | Sehat |
| Dukcapil | Antrean, Dukcapil | idem | Dukcapil | idem | 16/16 | 4/4 | Sehat |
| DPMPTSP | DPMPTSP | idem | DPMPTSP | idem | 16/16 | 4/4 | Sehat |

Inventaris akhir (R10, setelah A/C dihapus lewat UI dan fixture dihentikan): sama persis
dengan inventaris awal — 4 koneksi di platform (Antrean r1, DPMPTSP r10, Dukcapil r13,
PPID r41), 2 di Dukcapil, 1 di DPMPTSP; tidak ada perubahan revisi, publikasi, pemilik,
maupun jumlah tool/skill pada data asli. Bukti: `R10-final-*.png/.txt`,
`R10-isolated-test-mcp-ownership.json`.

## Ringkasan selisih penghitung dan hasil per alur

| ID | Peran dan langkah | Draf / terbit | Hasil aktual dan selisih panggilan | Bukti sebelum / sesudah | Perbaikan dan tes | Status |
| --- | --- | --- | --- | --- | --- | --- |
| R01 | Admin Dukcapil, Admin platform, warga (3 profil); buat A, buat B atas Dukcapil, kesehatan + discovery, uji tool, publikasi A tanpa persetujuan platform, warga pakai A, dua profil warga (sesi aktif + tawaran tertunda), warga bersih minta Kenanga saat B draf | A r1 terbit; B r1 draf | A dibuat `7103370f…`, B dibuat `79775fec…`; A 2 skill/1 tool, B 1 skill/1 tool; discovery identik A tetap r1; uji tool A `(1,0)` `0,0→1,0`, B `(0,1)` `1,0→1,1`; A terbit tanpa persetujuan platform; warga aktif memanggil A `(1,0)` `1,1→2,1`; tawaran tertunda tersimpan; warga bersih tidak ditawari B, tetapi variasi “di Kenanga” saat B draf sempat menawarkan A (temuan, lihat temuan #6). Setelah perbaikan, kualifier tidak tersedia ditolak jelas. | `R01-initial-*`, `R01-dukcapil-add-A-filled.png`, `R01-A-*`, `R01-B-*`, `R01-warga1-result-A.png`, `R01-warga2-pending-offer.png`, `R01-warga3-B-draft-not-offered.png`, `R05-unavailable-qualifier.png` | Perbaikan pemilihan layanan senama/kualifier di `skill-runtime.ts`; tes unit `skill-runtime.test.ts` | Lulus |
| R02 | Admin Dukcapil (profil `reduced`): discovery A tanpa publikasi, refresh, periksa detail/katalog admin; warga baru, sesi aktif, dan tawaran tertunda memakai Bukti Melati; sesudah perbaikan diuji ulang dengan A r3 terbit + r4 draf reduced | A r1/r3 terbit; r2/r4 draf | **Sebelum perbaikan:** discovery draf menonaktifkan skill Bukti Melati milik revisi terbit: detail `Nonaktif`, sesi aktif diberi pesan salah “publikasinya ditarik” `(0,0)`, tawaran tertunda jadi tidak tersedia `(0,0)`, percakapan baru tidak menawarkan Bukti Melati. **Sesudah:** detail r4 draf hanya Status Loket Uji; terbit tetap r3; tawaran tertunda R02, sesi aktif, dan percakapan baru masing-masing memanggil A `(1,0)` `0,0→1,0→2,0→3,0`; katalog admin menampilkan draf terbaru tanpa menghapus layanan terbit. | Sebelum: `R02-A-after-reduced-discovery.png`, `R02-warga1-active-before-fix.png`, `R02-warga2-pending-before-fix.png`, `R02-warga4-new-before-fix.png`; sesudah: `R02-afterfix-A-r3-live-r4-draft.png`, `R02-afterfix-warga6-pending-result.png`, `R02-afterfix-warga7-active-result.png`, `R02-afterfix-warga8-new-result.png` | Migrasi `0019`: discovery tidak lagi menonaktifkan baris skill; runtime/detail/katalog memakai `mcp_skill_revisions` pada revisi terbit/draf yang tepat. Tes integrasi `mcp-ownership.test.ts` (skill terbit tetap terlihat saat draf mengurangi skill) | Lulus |
| R03 | Admin Dukcapil + B: publikasi B, uji tool B; matikan sakelar **Aktif** tool A saat dua revisi; uji tool A, sesi warga A, discovery ulang, refresh; uji B; aktifkan kembali A; uji lagi warga A | A r1 terbit/r2 draf (lalu r3/r4); B r1 terbit | **Sebelum perbaikan:** matikan di baris draf membuat Uji admin nonaktif, tetapi panggilan warga A tetap berhasil `(1,0)` `0,1→1,1` (tool revisi terbit belum mati). **Sesudah:** sakelar mati dan tetap mati sesudah discovery+refresh; Uji B tetap `(0,1)` `3,0→3,1`; warga A ditolak jelas tanpa panggilan `(0,0)` `3,1→3,1` dan tanpa dialihkan ke B; aktifkan kembali memulihkan A `(1,0)` `3,1→4,1` tanpa tarik/terbit ulang; B tetap; uji ulang penolakan `(0,0)` `4,13→4,13`, pemulihan `(1,0)` `4,13→5,13`. | Sebelum: `R03-warga5-call-after-disable-before-fix.png`; sesudah: `R03-afterfix-A-disabled-after-discovery.png`, `R03-afterfix-B-still-works.png`, `R03-refusal-disabled-understandable.png`, `R03-refusal-recovered.png`, `R03-afterfix-A-reenabled-recovered.png` | Migrasi `0019`: `set_mcp_tool_active` menerapkan `admin_disabled` ke semua revisi per koneksi+nama dan mengatur `is_active` revisi terbit+draf; runtime menolak deterministik saat tool aktif habis. Tes integrasi `mcp-ownership.test.ts` (switch lintas revisi) | Lulus |
| R04 | Admin platform (tab lama) + Admin Dukcapil; A r1 terbit r2 draf; publikasi r2 dari Dukcapil, lalu **Tarik publikasi** dari tab lama; variasi nomor discovery berbeda r4/r5 dan r5/r6; muat ulang; tarik publikasi sah; cek warga; terbitkan lagi | A r1 terbit→r2 terbit; r3/r4; r4/r5; r5/r6; r6 tarik→draf→terbit lagi | **Sebelum perbaikan:** tab lama (menampilkan r1 terbit) berhasil menarik r2 yang baru diterbitkan tanpa konflik; A menjadi draf. **Sesudah:** tab lama mendapat alert “Revisi publikasi sudah berubah di tab lain. Muat ulang data sebelum melanjutkan.”; r2/r4/r6 tetap terbit; klik **Muat ulang data** memperbarui data ke revisi terbaru dan menghilangkan alert; variasi r5 vs r6 juga konflik, r6 tetap terbit dan Bukti Melati (deskripsi restored) tersedia; tarik publikasi sah r6 berhasil; sesi lama warga diberi penjelasan tanpa panggilan `(0,0)` dan percakapan baru tidak ditawari layanan; publikasi ulang r6 membuat warga baru berhasil memanggil A `(1,0)` `0,0→1,0`. | Sebelum: `R04-old-platform-stale-withdraw-before-fix.png`, `R04-dukcapil-after-stale-withdraw-before-fix.png`; sesudah: `R04-afterfix-stale-withdraw-conflict.png`, `R04c-stale-conflict.png`, `R04c-platform-reloaded-r6.png`, `R04d-A-withdrawn-draft.png`, `R04d-warga8-old-session-after-withdraw.png`, `R04d-warga10-withdrawn-no-offer.png`, `R04d-warga11-republished-works.png`, `R09-mobile-conflict-*` | Migrasi `0019`: penarikan memvalidasi `expectedPublishedRevision` terhadap revisi terbit saat ini; API/aksi/UI meneruskan revisi terbit yang dilihat admin dan menampilkan konflik inline; SQL/HTTP/kontrak API diperbarui. Tes integrasi `mcp-ownership.test.ts` (stale withdraw), tes komponen `mcp-publication-controls.test.tsx` (konflik + muat ulang menghapus alert) | Lulus |
| R05 | Warga bersih per baris: “Status Loket Uji di Kenanga”, “… di Melati”, “Status Loket Uji.” (ambigu), “Bukan Melati, saya pilih Kenanga.”, “Saya belum mau menjalankan layanan. Apa bedanya Melati dan Kenanga?”; percakapan baru; variasi revisi C/kenanga dinaikkan ke r8 melebihi A r7 lalu minta Melati | A r6/r7 terbit; B r1 terbit; sesudah B dihapus, C (Kenanga DPMPTSP) r1→r8 | **Sebelum perbaikan:** “di Kenanga” memilih A karena sortir revisi tertinggi (panggilan `(1,0)` ke A, padahal diminta B); “Status Loket Uji.” langsung menawarkan A; pertanyaan beda menghasilkan error generik. **Sesudah:** Kenanga→kartu “Dukcapil · Status Loket Uji / Koneksi: QA-1505-R2-Kenanga” dan panggilan hanya B `(0,1)` `1,0→1,1`; Melati→kartu A `Koneksi: …Melati` dan hanya A `(1,0)` `1,1→2,1`; ambigu→klarifikasi menyebut kedua koneksi tanpa kartu/panggilan `(0,0)` `2,1→2,1`; “Bukan Melati…”→hanya B `(0,1)` `2,1→2,2`; pertanyaan beda→pesan keterbatasan sumber yang jelas, tanpa tool/transaksi dan tanpa tawaran `(0,0)` `4,13→4,13`; dengan C r8 > A r7, “di Melati” tetap memilih A. | Sebelum: `R05-row1-kenanga-1.png`, `R05-row3-ambiguous-1.png`, `R05-row5-difference-1.png`; sesudah: `R05fix-row1-kenanga-1.png`, `R05fix-row2-melati-1.png`, `R05fix-row3-ambiguous-1.png`, `R05fix-row4-followup-2.png`, `R05-row5-retest.png`, `R05-rev-C2-new-b-8.png`, `R05-high-revision-melati-v2.png`, `R05-unavailable-qualifier.png` | Pencarian memuat `connectionName` dan memberi bobot instansi/koneksi; resolusi deterministik memakai koneksi/instansi, klarifikasi saat ambigu, duplikat identik legacy dipilih kanonis; kartu menampilkan label Koneksi; error retrieval dicatat sebagai keterbatasan tanpa menggagalkan turn. Tes: `skill-runtime.test.ts` (resolusi, klarifikasi, ranking, duplikat legacy), `service-registry.test.ts` (connectionName), `mcp-offer-card-connection.test.tsx` | Lulus |
| R06 | Admin DPMPTSP: cari A/B di daftar+katalog, buka URL Dukcapil dan path DPMPTSP+ID A; dua tab satu profil Dukcapil→keluar→login DPMPTSP lalu klik **Tarik publikasi** di tab lama; ulangi arah publikasi dengan A draf; Back/Forward/refresh; independen via platform + audit; integrasi terisolasi aktor berwenang lintas instansi | A r6/r7 terbit; A draf saat uji arah sebaliknya | Browser: pencarian DPMPTSP untuk QA/Dukcapil 0 hasil; katalog skill asing 0; URL lintas workspace diarahkan ke login “Akses ditolak”; path sendiri+ID asing 404 tanpa detail; klik tarik/publikasi dari tab usang diarahkan ke `/login?error=workspace-blocked` dan tidak mengubah publikasi (A tetap r6/terbit atau tetap draf); jumlah audit sukses tidak bertambah; Back/Forward/refresh tetap di halaman blokir tanpa bocor; dipulihkan dari portal sah. Integrasi: aktor platform (berwenang mengelola kedua instansi) dengan konteks B atas objek A ditolak 404 sebelum RPC baik publish maupun withdraw; context A yang cocok berhasil dan menambah tepat satu audit. Catatan: skema memberlakukan satu keanggotaan aktif per pengguna, sehingga kasus dua keanggotaan aktif diuji dengan peran platform yang berwenang pada kedua instansi di tes integrasi terisolasi, terpisah dari bukti browser. | `R06-dpmptsp-search-QA-1505.png`, `R06-dpmptsp-search-Dukcapil.png`, `R06-dpmptsp-skills-search.png`, `R06-dpmptsp-open-dukcapil-url-A.png`, `R06-dpmptsp-own-path-foreign-A.png`, `R06-stale-withdraw-blocked.png`, `R06-reverse-stale-publish-blocked.png`, `R06-reverse-platform-still-draft.png`, `R06-reverse-A-restored-r6.png` | `McpService.setPublication` memanggil `managedConnection(institutionId, connectionId)` sebelum RPC; tes unit `mcp-catalog.test.ts`; tes integrasi PostgreSQL baru `test/integration/mcp-publication-context.test.ts` | Lulus |
| R07 | Admin Dukcapil (B) + Admin DPMPTSP (C): catat ID B, tarik publikasi, hapus dengan dialog konfirmasi; buat C dari DPMPTSP memakai endpoint B yang bebas, discovery+publikasi; cek daftar/tautan lama/konflik endpoint A; warga minta “Status Loket Uji DPMPTSP”, “Status Loket Uji Dukcapil”, frasa ambigu, dan batalkan pilihan | B r1 terbit→draf→dihapus; C r1–r8 terbit; A r6/r7 terbit | B dihapus setelah konfirmasi nama; daftar Dukcapil hanya data asli + A, DPMPTSP data asli + C; tautan lama B 404 di ketiga portal; C r1 sehat 1/1 tool & 1 skill; pendaftaran endpoint A dari DPMPTSP ditolak inline “Endpoint sudah terdaftar pada pemilik lain…” tanpa menambah koneksi; warga DPMPTSP mendapat kartu DPMPTSP/Koneksi Kenanga dan hanya C dipanggil `(0,1)` `2,2→2,3`; warga Dukcapil mendapat kartu Dukcapil/Koneksi Melati dan hanya A dipanggil `(1,0)` `2,3→3,3`; ambigu tidak menawarkan/memanggil `(0,0)`; Tolak menutup tawaran tanpa panggilan/active service `(0,0)`. | `R07-B-withdrawn.png`, `R07-B-delete-dialog.png`, `R07-dukcapil-list-after-delete-B.png`, `R07-old-B-link-after-delete.png`, `R07-dpmptsp-list-C-draft.png`, `R07-C-after-discovery.png`, `R07-C-published.png`, `R07-dpmptsp-endpoint-A-conflict.png`, `R07cit-*` | Tidak ada perubahan tambahan di luar perbaikan routing/kartu R05 dan verifikasi aturan kepemilikan endpoint; tes regresi terkait di `skill-runtime.test.ts` dan `mcp-ownership.test.ts` | Lulus |
| R08 | Warga: aktifkan Bukti Melati, **Akhiri layanan** sendiri, langsung minta C lewat “Cek”, “Periksa”, “Lanjut”, “Gunakan”; bandingkan percakapan baru dan dua pesan lanjutan; aktifkan A lagi lalu admin tarik publikasi, coba sesi lama + tawaran lama, alihkan ke C; terbitkan ulang A dan uji percakapan baru | A r6/r7; C r1/r6/r8 | **Voluntary end:** setelah **Akhiri layanan**, permintaan C menawarkan C tanpa pesan pencabutan; keempat variasi “Cek/Periksa/Lanjut/Gunakan” menawarkan C; mengikuti tawaran memanggil hanya C `(0,1)` per pesan pada empat kali `(3,3→3,4)`, `(3,4→3,6)`, `(3,6→3,8)`, `(3,8→3,10)`; tidak ada kenaikan A. **Revoked:** setelah tarik publikasi A, sesi lama dijelaskan jelas dan `(0,0)` `(3,10→3,10)`; tawaran tertunda lama ditolak jelas dan `(0,0)`; percakapan segera dapat dialihkan ke C (sebelum perbaikan sempat tertahan oleh pesan pencabutan berulang; sesudah perbaikan direct C offer/accept/call `(0,1)`), tanpa data privat A; A terbit ulang, percakapan baru A `(1,0)` `(3,11→4,11)`; tawaran kedaluwarsa tidak ditunggu 15 menit nyata (tidak diubah waktu/data sesi), tidak ada klaim pengujian kedaluwarsa. | `R08a-after-voluntary-end.png`, `R08a-offer-C-after-voluntary-end.png`, `R08-r08periksa-*`, `R08-r08lanjut-*`, `R08-r08gunakan-*`, `R08c-old-session-withdrawn-explanation.png`, `R08c-redirected-to-C.png`, `R08-first-direct-C-result.png`, `R08d-pending-offer-unavailable-after-withdraw.png`, `R08d-redirected-C.png`, `R08e-new-conversation-A-recovered.png`, `R08-redirect-r08c-offer-C.png` | Migrasi `0019`: kolom `end_reason` (`voluntary`/`revoked`), `end_agent_service_with_reason`, withdrawal menandai `revoked`, `lastEndedService` hanya untuk revoked; runtime mengizinkan pengalihan ke layanan lain yang disebut eksplisit. Tes unit `service-registry.test.ts` dan integrasi `mcp-ownership.test.ts` | Lulus |
| R09 | Admin Dukcapil 390×844 & desktop; buka detail A, scroll, keyboard Tab/Enter/Escape, klik ganda Simpan, konflik tab di 390 px, muat ulang; warga telusuri KTP hilang → akhiri layanan → informasi publik PPID → izin reklame DPMPTSP tanpa mengirim | A r7/r8 terbit; C r8 terbit; layanan asli PPID/DPMPTSP/Dukcapil | Tidak ada overflow horizontal di daftar/detail/dialog (390 px & 1440 px); Tab dari schema mencapai tombol Uji, Enter membuka dialog, Escape menutup dan fokus kembali ke tombol Uji; klik ganda **Simpan koneksi** hanya menghasilkan 1 POST dan 1 toast; konflik tab di 390 px menampilkan alert tanpa overflow, **Muat ulang data** menghapus alert dan menampilkan r8; perjalanan KTP menawarkan KTP Elektronik (duplikat identik Antrean/Dukcapil dipilih kanonis) form dokumen kosong tanpa kirim, diakhiri; PPID klarifikasi lalu menawarkan Informasi Publik (form tanpa berkas terunggah) diakhiri; reklame menawarkan Izin Reklame DPMPTSP form bersih tanpa data lama, diakhiri tanpa kirim; penghitung fixture tetap `(0,0)`; jumlah operasi submitted tidak berubah (`148→148`) dan tidak ada tiket nyata dibuat. | `R09-mobile-nav-open.png`, `R09-mobile-list.png`, `R09-mobile-detail-A.png`, `R09-mobile-tool-dialog.png`, `R09-mobile-after-double-click-save.png`, `R09-desktop-detail-A.png`, `R09-mobile-conflict-old-tab.png`, `R09-mobile-conflict-alert.png`, `R09-mobile-conflict-after-reload.png`, `R09b-mobile-conflict-after-reload.png`, `R09-journey-KTP-*`, `R09-journey-PPID-*`, `R09-journey-reklame-*`, `R09-mobile-conflict-dukcapil-published.png` | Perbaikan `resolveRequestedService` untuk duplikat legacy; perbaikan `PublicationControls` membersihkan error saat muat ulang; tanpa masalah UI lain | Lulus |
| R10 | Admin Dukcapil/DPMPTSP hapus A & C lewat UI (batalkan dulu, tarik publikasi, cocokkan nama/ID, konfirmasi); buka tautan lama; hentikan fixture; jalankan `npm run test:mcp-ownership` & `npm run test:acceptance-12` di direktori keluaran terpisah; bandingkan inventaris; tinjau `git status`/`diff` | Semua koneksi sesi dihapus | A dan C ditarik lalu dihapus setelah verifikasi nama di dialog; pembatalan dialog mempertahankan A; tautan lama 404 di Dukcapil/DPMPTSP/platform (atau redirect login bila lintas peran); inventaris kembali persis ke 4 koneksi awal; fixture dihentikan, port 9101/9102 bebas; `npm run test:mcp-ownership` 29/29 lulus; `npm run test:acceptance-12` 14/14 lulus (bukti di `.data/r2-acceptance-run` sebelum disalin lalu direktori sementara dihapus); tidak ada salinan fixture/runtime produksi atau solusi sementara. | `R10-QA-1505-R2-Melati-delete-dialog.png`, `R10-QA-1505-R2-Melati-delete-cancelled.png`, `R10-QA-1505-R2-Melati-deleted.png`, `R10-old-link-platform-A.png`, `R10-QA-1505-R2-Kenanga-deleted.png`, `R10-old-link-platform-C.png`, `R10-final-*.png/.txt`, `R10-isolated-test-mcp-ownership.*`, `R10-isolated-acceptance-12.*`, `R10-original-service-after-fixture-stop.png` | Pembersihan data uji dan verifikasi akhir; tidak ada perubahan kode tambahan; verifikasi layanan warga asli setelah fixture berhenti lulus | Lulus |

## Temuan, akar penyebab, dan perbaikan

1. **Skill hilang saat draf berubah (R02).** `replace_mcp_discovery_v2` menonaktifkan semua
   `mcp_skills` koneksi lalu hanya skill yang ikut draf diperbarui; runtime, detail, dan
   katalog memakai flag `is_active` baris identitas, sehingga skill yang dihapus hanya dari
   draf ikut hilang dari revisi terbit. Diperbaiki dengan migrasi `0019` (tidak menonaktifkan
   baris skill saat discovery; healing data lama; detail/katalog admin menyaring revisi
   discovery/katalog tepat; runtime tetap membaca `mcp_skill_revisions` pada revisi terbit).
2. **Tool yang dimatikan masih aktif di revisi terbit (R03).** `set_mcp_tool_active` hanya
   memperbarui baris tool pada revisi discovery terbaru, sedangkan runtime memakai baris
   revisi terbit. Diperbaiki di `0019`: sakelar **Aktif** diterapkan per koneksi+nama tool ke
   semua revisi (admin_disabled) dan mengaktifkan/menonaktifkan baris revisi terbit serta
   draf; runtime juga memberi penolakan yang dapat dipahami saat tidak ada tool aktif.
3. **Tab lama berhasil menarik publikasi baru (R04).** Aksi withdraw mengirim
   `discoveryRevision` (sama di kedua tab) dan SQL tidak memeriksa revisi terbit yang
   dilihat admin. Diperbaiki: withdraw memvalidasi `expectedPublishedRevision` terhadap
   `published_revision` saat ini; UI/aksi/API mengirim revisi terbit yang ditampilkan;
   konflik inline dengan tombol muat ulang, dan state error dibersihkan saat muat ulang.
4. **Hak admin / konteks workspace (R06).** `setPublication` tidak memeriksa apakah
   `institutionId` konteks cocok dengan pemilik objek sebelum RPC; aktor berwenang lintas
   instansi dapat memakai konteks B untuk memutasi objek A. Diperbaiki dengan
   `managedConnection(institutionId, connectionId)` sebelum mutasi. Bukti browser: tab
   usang lintas akun ditolak; bukti integrasi terisolasi: aktor platform (berwenang di
   kedua instansi) konteks B atas objek A ditolak 404 sebelum mutasi untuk publish dan
   withdraw, context A sah tetap bekerja.
5. **Pemilihan layanan senama (R05/R07).** Resolusi lama memilih kandidat dengan nomor
   revisi tertinggi saat beberapa koneksi menawarkan nama sama, dan kartu tidak
   menampilkan nama koneksi. Diperbaiki: hasil pencarian membawa `connectionName` dan
   bobot instansi/koneksi; `resolveRequestedService` memilih berdasarkan koneksi/instansi,
   mengklarifikasi saat ambigu, menolak kualifier yang belum tersedia, dan memilih
   kanonis hanya untuk duplikat identik legacy; kartu menampilkan “Koneksi: …” dan
   skema prompt/API/web diperbarui; model diinstruksikan tidak memilih berdasarkan
   revisi. Sudah diuji pula dengan revisi C (Kenanga DPMPTSP) r8 > A r7 dan “di Melati”
   tetap memilih A.
6. **Kualifier layanan belum tersedia (variasi R01).** Saat hanya A terbit dan warga
   meminta “Status Loket Uji di Kenanga”, sebelumnya sistem menawarkan A. Sekarang
   kualifier yang tidak cocok menghasilkan pesan belum tersedia tanpa tawaran/panggilan
   (diverifikasi `R05-unavailable-qualifier.png`, `(0,0)`).
7. **Pesan setelah sesi berakhir (R08).** `lastEndedService` tidak membedakan pengakhiran
   sukarela dari pencabutan; setelah pencabutan, pesan penghentian juga menahan
   pengalihan ke layanan lain yang diminta jelas. Diperbaiki: kolom `end_reason`
   (`voluntary`/`revoked`), fungsi `end_agent_service_with_reason`, withdrawal menandai
   `revoked`, `lastEndedService` hanya mengembalikan sesi revoked, dan runtime
   mengizinkan tawaran layanan baru yang disebut warga saat pesan pemulihan. Diverifikasi
   untuk pengakhiran sukarela (C langsung ditawarkan tanpa pesan pencabutan) dan
   pencabutan (penjelasan, `(0,0)`, lalu C bisa segera digunakan).
8. **Kegagalan dependensi retrieval pengetahuan (R05 baris 5).** Prefetch pengetahuan
   yang gagal karena dependensi tidak tersedia sebelumnya menggagalkan seluruh turn
   dengan error generik. Diperbaiki agar mengembalikan pesan keterbatasan yang jelas,
   tanpa tawaran tool/transaksi; diverifikasi `(0,0)`. Ini bukan perubahan cakupan
   routing MCP; basis pengetahuan lingkungan tetap 0 sumber.
9. **Kartu/prompt kontrak.** Field `connectionName` ditambahkan secara kompatibel
   (opsional di skema prompt) ke `contracts.ts` API/web, `service-registry.service.ts`,
   dan `review-card.tsx`; tes komponen baru memastikan label koneksi tampil.

## Hasil tes dan kualitas

| Perintah | Hasil |
| --- | --- |
| `npm run lint --workspace @gemastik/platform-api` | Lulus setelah perbaikan lint non-null assertion/kondisional |
| `npm run typecheck --workspace @gemastik/platform-api` dan `@gemastik/platform-web` | Lulus |
| `npm run test --workspace @gemastik/platform-web` | 119 berkas lulus, 1 dilewati, 841 tes lulus, 2 dilewati |
| `npm run test --workspace @gemastik/platform-api` | 23 berkas lulus, 7 dilewati, 143 tes lulus, 27 dilewati |
| Tes unit target (`skill-runtime`, `service-registry`, `mcp-catalog`) | 33/33 lulus |
| `DATABASE_URL_TEST=… npm run test --workspace @gemastik/platform-api -- --run test/integration/mcp-ownership.test.ts test/integration/mcp-publication-context.test.ts test/integration/schema.test.ts` | 11/11 lulus pada PostgreSQL lokal bermigrasi `0019` |
| Pemasangan bersih: database baru + `npm run migration:run --workspace @gemastik/platform-api` | 19 migrasi diterapkan; 11/11 tes integrasi lulus pada database bersih lalu database uji dihapus |
| `npm run test:mcp-ownership` (direktori keluaran terpisah `.data/r2-acceptance-run`) | 29/29 lulus |
| `npm run test:acceptance-12` (direktori keluaran terpisah) | 14/14 lulus |
| `npm run verify` | Lulus: layout, ppid cutover, dockerfiles, seluruh quality (lint, typecheck, format:check, Ruff, SQLFluff, lint Dockerfile), seluruh tes workspace, build seluruh image Docker, dan `verify:compose` |
| Verifikasi layanan asli setelah fixture dihentikan | Percakapan warga baru tetap menawarkan dan mengaktifkan KTP Elektronik Dukcapil (`R10-original-service-after-fixture-stop.png`); tidak ada fixture berjalan |

## Bukti dan cara membaca

- Semua PNG/TXT di folder ini adalah tangkapan layar/teks halaman dari browser kecuali
  berkas berawalan `R10-isolated-*` (output tes transport/integrasi E2E).
- Bukti sebelum perbaikan memakai akhiran `before-fix`/nomor revisi lama; bukti sesudah
  memakai `afterfix`/`R05fix`/`R08-redirect`/`R09b`.
- Penghitung fixture: lihat `R01-*`, `R02-afterfix-*`, `R03-afterfix-*`, `R04d-*`,
  `R05fix-*`, `R07cit-*`, `R08-*`; setiap restart dijelaskan di log dan nilai diferensial
  dihitung pada proses yang sama.
- Laporan ini tidak memuat kredensial, cookie, token, maupun data pribadi nyata; data
  warga yang diuji hanya fiktif dan tidak ada permohonan nyata yang dikirim.

## Keterbatasan dan sisa data

- Percakapan warga, tawaran, pesan, dan audit yang dibuat selama sesi tetap tersimpan
  (tidak ada UI penghapusan percakapan, sama seperti putaran sebelumnya); semua koneksi
  uji A/B/C sudah dihapus lewat UI. Tidak ada fixture yang berjalan dan port 9101/9102
  bebas.
- Basis pengetahuan lokal tetap 0 sumber dan adapter retrieval mengembalikan
  `DEPENDENCY_UNAVAILABLE`; pesan keterbatasan kini ditampilkan jelas tanpa kegagalan
  turn. Pertanyaan syarat/fakta tidak diklaim memiliki sitasi.
- Uji tawaran kedaluwarsa dengan waktu tunggu 15 menit nyata tidak dijalankan; perubahan
  jam mesin/data sesi dilarang. Perilaku expired sudah tercakup oleh kode/SQL yang ada
  dan tidak ada klaim lulus untuk penantian nyata tersebut.
- Akses bersama dua keanggotaan aktif tidak dapat dibuat melalui UI/skema karena ada
  indeks unik satu keanggotaan aktif per pengguna; kasus hak lintas instansi dibuktikan
  terpisah lewat tes integrasi PostgreSQL terisolasi dengan peran platform yang
  berwenang di kedua instansi (lihat R06).

## Berkas yang diubah

- API: `src/conversations/agent/agent-runtime.service.ts`,
  `src/conversations/agent/skill-runtime.ts`,
  `src/conversations/agent/service-registry.service.ts`,
  `src/conversations/contracts.ts`, `src/mcp/mcp.controller.ts`, `src/mcp/mcp.service.ts`,
  `src/database/sql/0019-mcp-draft-isolation-and-session-lifecycle.sql` (baru),
  `src/database/migrations/migrations.ts`, serta tes
  `test/integration/mcp-ownership.test.ts`,
  `test/integration/mcp-publication-context.test.ts` (baru),
  `test/unit/skill-runtime.test.ts`, `test/unit/mcp-catalog.test.ts`,
  `test/unit/service-registry.test.ts`.
- Web: halaman detail/aksi MCP platform & workspace, `components/gov-agent/review-card.tsx`,
  `components/mcp/publication-controls.tsx`, `lib/gov-agent/contracts.ts`,
  `lib/mcp/action-service.ts`, serta tes
  `tests/components/mcp-offer-card-connection.test.tsx` (baru),
  `tests/components/mcp-publication-controls.test.tsx`.
- Bukti putaran ini: folder `docs/evidence/mcp-exploratory-r2-2026-12-14-1505-R2/`.
  Perubahan pengguna awal (`scripts/mcp-ownership-fixtures.mjs` dukungan `--explore` dan
  `AGENTS.md`) dipertahankan; hanya format whitespace `AGENTS.md` yang dirapikan Prettier.

## Verifikasi akhir

`npm run verify` dijalankan ulang setelah seluruh perbaikan dan pengujian browser selesai
dan lulus sampai `verify:compose` (exit 0):

- `verify:layout`, `verify:ppid-mcp-cutover`, `verify:dockerfiles`: lulus.
- `lint` semua workspace: lulus (`eslint --max-warnings 0`).
- `typecheck` semua workspace: lulus.
- `format:check` (Prettier): lulus; `lint:python` + `format:check:python` (Ruff): lulus;
  `lint:sql` (SQLFluff, termasuk migrasi 0019): lulus; `lint:docker`: lulus.
- `npm test` semua workspace: lulus — `mcp-apps` 9, `platform-web` 841 lulus/2 dilewati,
  `platform-api` 143 lulus/27 dilewati, `ppid-api` 35, `ppid-mcp-server` 138 lulus/3
  dilewati, `ppid-web` 73, `dukcapil-api` 27, `dukcapil-mcp-server` 18, `dpmptsp-api`
  28, `dpmptsp-mcp-server` 16.
- `npm run build` (semua image Docker): lulus seluruhnya, termasuk `platform-api` dan
  `platform-web`; `verify:compose`: lulus.
- Tes integrasi PostgreSQL tambahan dijalankan terpisah dengan `DATABASE_URL_TEST`:
  `mcp-ownership.test.ts` (4 tes), `mcp-publication-context.test.ts` (1 tes), dan
  `schema.test.ts` (6 tes) — 11/11 lulus pada database lokal dan 11/11 lulus pada
  database bersih hasil 19 migrasi.
- Uji E2E transport di direktori keluaran terpisah: `test:mcp-ownership` 29/29 lulus,
  `test:acceptance-12` 14/14 lulus. Setelah itu A/B/C sudah tidak ada di database,
  koneksi asli kembali 4, fixture berhenti, port 9101/9102 bebas, dan percakapan warga
  baru tetap dapat memakai layanan asli Dukcapil.
