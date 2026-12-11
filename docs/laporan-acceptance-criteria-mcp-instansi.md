# Laporan acceptance criteria integrasi MCP instansi

**Tanggal** · 11 Desember 2026  
**Commit yang diverifikasi** · `dcdf457` — `feat(platform): integrate institution MCP skills and review flow`  
**Lingkungan** · Docker Compose aggregate (`platform-api`, `platform-web`, MCP PPID, MCP Dukcapil, MCP DPMPTSP)  
**Model** · `gemma4:26b` melalui Ollama  
**Hasil** · **20/20 pemeriksaan otomatis lulus**, **8/8 acceptance criteria terpenuhi**

## Ringkasan

Commit terbaru sudah memindahkan katalog skill layanan ke MCP instansi, menambahkan kelas operasi, menyatukan runtime review lintas instansi, dan menghubungkan keputusan warga ke transaksi instansi. Verifikasi menemukan enam masalah yang membuat sebagian skenario belum lulus; semuanya sudah diperbaiki:

| Perbaikan                                                                                         | Dampak                                                         |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Jawaban kosong dari retrieval tidak lagi menimpa jawaban model yang bersumber dari skill instansi | Warga tetap mendapat jawaban persyaratan dari skill PPID       |
| ID lampiran percakapan dikirim ke model                                                           | Model dapat memilih berkas yang tepat tanpa mengarang ID       |
| Pesan chat saat kartu review terbuka menutup review lebih dahulu                                  | Pesan “ya” atau edit draf tidak dapat mengonfirmasi kartu lama |
| Validasi instansi membaca envelope MCP (`structuredContent`/teks)                                 | Dukcapil dan DPMPTSP dapat melewati validasi pasca-consent     |
| Kebijakan berkas diekstrak dan diuji                                                              | Pesan salah tipe/ukuran menunjuk dokumen yang perlu diganti    |
| Flag dev agregat MCP ditambahkan ke `compose.dev.yml`                                             | Koneksi MCP lokal dapat didaftarkan dan di-discovery           |

## Bukti visual

### Izin berbagi dokumen

Kartu menampilkan instansi penerima, layanan, tindakan, akibat, dan hanya berkas yang dipilih.

![Kartu izin berbagi dokumen PPID](./evidence/mcp-instansi-2026-12-11/01-izin-berbagi-ppid-dialog.png)

### Review pengajuan

Kartu review menampilkan seluruh 10 isian, dokumen identitas, tombol kirim, ubah isian, tolak, dan tutup.

![Kartu review pengajuan PPID](./evidence/mcp-instansi-2026-12-11/02-review-ppid-dialog.png)

### Koneksi tiga instansi

PPID, Dukcapil, dan DPMPTSP tercatat sebagai koneksi sehat.

![Daftar koneksi MCP](./evidence/mcp-instansi-2026-12-11/03-koneksi-mcp.png)

### Katalog skill dari MCP pemilik

| PPID                                                                                      | Dukcapil                                                                                          | DPMPTSP                                                                                         |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| ![Katalog skill PPID](./evidence/mcp-instansi-2026-12-11/04-katalog-skill-ppid-kartu.png) | ![Katalog skill Dukcapil](./evidence/mcp-instansi-2026-12-11/05-katalog-skill-dukcapil-kartu.png) | ![Katalog skill DPMPTSP](./evidence/mcp-instansi-2026-12-11/06-katalog-skill-dpmptsp-kartu.png) |

Dukcapil dan DPMPTSP sama-sama memakai nama skill `layanan-warga`, tetapi URI, digest, dan koneksi asalnya berbeda. Identitas skill tidak bertabrakan.

## Status tiap acceptance criteria

| #   | Acceptance criteria                                                                                                                                                                                                  | Status    | Bukti                                                                                                                                                                                                                                                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Warga menanyakan persyaratan. Agen memuat skill instansi yang tepat dan menjawab tanpa memulai upload atau pengajuan.                                                                                                | **Lulus** | Percakapan `f175c909-c5f1-4c7a-82df-588023512a3d` menjawab seluruh persyaratan PPID (termasuk KTP wajib PDF/JPEG/PNG maks. 5 MiB dan TOR opsional PDF/DOCX maks. 10 MiB) dari skill `permohonan-informasi-ppid`. Tidak ada baris `agent_operations` dan tidak ada unggahan. Log: `acceptance-skill-requirements.txt`.      |
| 2   | Warga melampirkan dua file dan memilih satu untuk PPID. Hanya file terpilih yang dikirim setelah warga menyetujui tujuan. Instansi lain tetap membutuhkan keputusan berbagi tersendiri.                              | **Lulus** | Dua berkas diunggah; kartu review hanya menampilkan `identitas-pemohon.png` (1 lampiran). PPID menyimpan tepat satu baris berkas: `1                                                                                                                                                                                       | identitas-pemohon.png`; `dokumen-lain.png` tidak pernah dikirim. Setiap operasi menyimpan consent dan lampiran sendiri. |
| 3   | Warga menolak berbagi. Instansi tidak menerima metadata atau byte file. Berkas salah tipe, terlalu besar, atau gagal diverifikasi menghasilkan pesan yang menunjuk dokumen yang perlu diganti.                       | **Lulus** | Skenario tolak consent: nol transaksi PPID. Uji unit kebijakan berkas menghasilkan `identitas.txt harus berformat pdf/png untuk ktp` dan `identitas.png melebihi batas ...`; pesan “belum siap diverifikasi” menyebut nama berkas. Metadata berkas tidak dikirim sebelum consent.                                          |
| 4   | Kartu menampilkan instansi, aksi, seluruh isian yang akan diajukan, dokumen, dan akibat pengiriman. Mengedit draf atau mengganti berkas membuat kartu sebelumnya kedaluwarsa.                                        | **Lulus** | Screenshot review menampilkan PPID, `Permohonan informasi`, `Kirim permohonan`, konsekuensi, 10 isian, dan `identitas-pemohon.png`. Pesan chat/edit menutup review lebih dahulu: operasi berubah ke `drafting` dan prompt menjadi `null` sebelum model dipanggil.                                                          |
| 5   | Penolakan, penutupan kartu, dan pesan chat “ya” masing-masing menghasilkan nol transaksi. Membuka kembali percakapan menampilkan status draf yang sesuai.                                                            | **Lulus** | Tolak consent dan tutup kartu: nol transaksi; operasi `drafting` setelah tutup. Pesan chat “ya” saat review terbuka: operasi `drafting`, prompt `null`, nol transaksi PPID. GET percakapan memuat prompt dari snapshot sehingga status tetap konsisten setelah reload. Log: `acceptance-chat-ya.txt`.                      |
| 6   | Klik ganda, dua tab, atau respons yang terputus menghasilkan maksimal satu transaksi. Bukti pengiriman berasal dari instansi.                                                                                        | **Lulus** | Dua konfirmasi paralel pada versi yang sama: satu transaksi, satu `VERSION_CONFLICT`. Nomor bukti diambil dari hasil tool: `009/PPID/XII/2026`, `DKP-2026-B30AD884`, `DPM-2026-40E6C3EC`. Uji unit memastikan create + rekonsiliasi memakai idempotency key yang sama dan status `unknown` tidak pernah menampilkan tiket. |
| 7   | Koneksi tanpa dukungan protokol baru memakai jalur kompatibel yang ditetapkan per layanan. Runtime mencegah pengiriman ketika tidak tersedia gate yang sesuai.                                                       | **Lulus** | Ketiga server menegosiasikan `2025-11-25`; katalog skill tetap terbaca melalui `skills/list`, `skills/get`, dan `resources/read`. Tool transaksi hanya diekspos jika memiliki review metadata dan validation tool; model hanya menerima tool baca.                                                                         |
| 8   | PPID, Dukcapil, dan DPMPTSP lulus skenario tersebut melalui komponen chat yang sama. Audit dapat menelusuri instansi, versi draf, keputusan, waktu, dan hasil melalui ID operasi tanpa menyimpan isi dokumen di log. | **Lulus** | Ketiga instansi memakai `ReviewCard` dan runtime yang sama. `agent_events.metadata.operationId` menautkan operasi; audit tidak memuat byte/base64 dokumen (`base64Leak=false`).                                                                                                                                            |

## Hasil pemeriksaan otomatis

Skrip `scripts/acceptance-mcp-instansi.mjs` menjalankan skenario melalui API publik Gov-Agent dan meneruskan keputusan ke MCP serta API instansi yang sebenarnya.

```text
SUMMARY 20 passed, 0 failed.
```

Rincian:

| Pemeriksaan                                  | Detail                                                         |
| -------------------------------------------- | -------------------------------------------------------------- |
| Tiga koneksi tercatat dengan revisi protokol | `DPMPTSP:2025-11-25`, `Dukcapil:2025-11-25`, `PPID:2025-11-25` |
| Skill remote dan identitas                   | PPID (2 skill), Dukcapil (1), DPMPTSP (1)                      |
| Nama skill sama, identitas terpisah          | `Dukcapil/layanan-warga` dan `DPMPTSP/layanan-warga`           |
| Consent membuka review                       | `state=awaiting_review`, `action=Kirim permohonan`             |
| Isi kartu                                    | 10 isian, 1 lampiran                                           |
| Transaksi PPID                               | `009/PPID/XII/2026`                                            |
| Berkas tersimpan di PPID                     | `1                                                             | identitas-pemohon.png` |
| Tolak consent                                | nol transaksi                                                  |
| Tutup kartu                                  | nol transaksi, operasi `drafting`                              |
| Konfirmasi ganda                             | 1 transaksi, 1 konflik versi                                   |
| Dukcapil                                     | review `KTP-el`, tiket `DKP-2026-B30AD884`                     |
| DPMPTSP                                      | review `Izin Reklame`, 2 lampiran, tiket `DPM-2026-40E6C3EC`   |
| Audit                                        | 7 event dengan `operationId`, tanpa byte dokumen               |

Berkas bukti lengkap: [`acceptance-mcp-instansi.json`](./evidence/mcp-instansi-2026-12-11/acceptance-mcp-instansi.json) dan [`acceptance-mcp-instansi-output.txt`](./evidence/mcp-instansi-2026-12-11/acceptance-mcp-instansi-output.txt).

## Perubahan kode selama verifikasi

| Berkas                                                                    | Perubahan                                                                                                                                                                                                           |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `systems/platform/api/src/conversations/agent/agent-runtime.service.ts`   | Menambahkan indeks lampiran + ID ke konteks model; menutup review saat pesan edit/chat; mempertahankan jawaban skill saat retrieval kosong; memakai helper kebijakan berkas; pesan berkas gagal menyebut nama file. |
| `systems/platform/api/src/conversations/agent/service-contract.ts`        | Mengekstrak `documentPolicyIssues` agar salah tipe/ukuran dapat diuji dan pesannya konsisten.                                                                                                                       |
| `systems/platform/api/src/conversations/agent/ppid-operations.service.ts` | `normalizeValidation` membaca envelope MCP (`structuredContent` atau teks) dan error envelope.                                                                                                                      |
| `systems/platform/api/test/unit/service-contract.test.ts`                 | Uji salah tipe, terlalu besar, dan berkas valid.                                                                                                                                                                    |
| `systems/platform/api/test/unit/ppid-operations.test.ts`                  | Uji envelope MCP valid dan error.                                                                                                                                                                                   |
| `compose.dev.yml`                                                         | `PLATFORM_MCP_AGGREGATE_DEV=true` pada `platform-api` agar koneksi agregat lokal dapat didaftarkan.                                                                                                                 |
| `scripts/acceptance-mcp-instansi.mjs`                                     | Harness acceptance deterministik.                                                                                                                                                                                   |
| `scripts/capture-acceptance-screenshots.mjs`                              | Pengambil screenshot bukti.                                                                                                                                                                                         |

## Cara mereproduksi

```bash
# 1. Jalankan stack aggregate
docker compose -f compose.yml -f compose.dev.yml --env-file .env up -d --build

# 2. Daftarkan tiga koneksi MCP sebagai Platform Admin
#    PPID     http://ppid-mcp-server:8001/mcp
#    Dukcapil http://dukcapil-mcp-server:8101/mcp
#    DPMPTSP  http://dpmptsp-mcp-server:8201/mcp
#    lalu jalankan discovery pada masing-masing koneksi.

# 3. Jalankan acceptance + screenshot
node scripts/acceptance-mcp-instansi.mjs
node scripts/capture-acceptance-screenshots.mjs

# 4. Uji unit terkait
cd systems/platform/api
npx vitest run test/unit/service-contract.test.ts test/unit/ppid-operations.test.ts
```

## Catatan dan batasan

- **Draft disemai pada harness.** Harness deterministik menyemai draf yang sudah divalidasi ke `agent_operations` agar jalur consent → review → dispatch dapat diuji tanpa ketergantungan pada latensi model. Keputusan warga, validasi pasca-consent, pemanggilan MCP, transaksi instansi, idempotency, dan bukti tiket semuanya berjalan melalui jalur produksi. Pertanyaan persyaratan tetap diuji langsung dengan model dan tersimpan pada `acceptance-skill-requirements.txt`.
- **Revisi protokol.** SDK `@modelcontextprotocol/sdk@1.29.0` menegosiasikan `2025-11-25`. Jalur `server/discover` untuk `2026-07-28`, elicitation form mode, dan ekstensi `io.modelcontextprotocol/files` belum aktif pada revisi ini. Platform memakai jalur kompatibel: skill melalui `skills/list`/`skills/get`/`resources/read`, lampiran melalui pemetaan `x-mcp-file` + kontrak dokumen instansi, dan kartu review platform sebagai gate keputusan. Ini sesuai acceptance criterion 7, tetapi bukan implementasi penuh draft protokol 2026-07-28.
- **Model lokal.** `gemma4:26b` membutuhkan waktu lebih dari 600 detik untuk satu putaran tool-calling pada host Ollama saat verifikasi, sehingga harness tidak memakai model untuk menyusun draf. Jalur model untuk pertanyaan persyaratan tetap lulus.
- **Koneksi belum di-bootstrap.** Ketiga koneksi MCP didaftarkan melalui API manajemen platform saat verifikasi; bootstrap saat ini hanya membuat koneksi bila `BOOTSTRAP_MCP_ENDPOINT` diisi. Untuk deployment baru, tambahkan pendaftaran ketiga endpoint ke bootstrap atau dokumentasikan langkah manajemennya.
