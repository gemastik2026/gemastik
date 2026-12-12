# Bukti formulir interaktif Gov-Agent (2026-12-12)

Pilot: Permohonan Informasi PPID. Seluruh data pada bukti ini sintetis.

Hasil terakhir: **8/8 pemeriksaan lulus**. Harness membuat permohonan PPID sintetis dengan nomor `023/PPID/XII/2026` pada percobaan terakhir. Bukti transaksi dan revisi draf tersimpan di `acceptance-formulir.json`.

## Isi

| Berkas                                 | Isi                                                                                                                                                                                                                   |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `acceptance-formulir.json` / `.txt`    | Hasil harness end-to-end: kontrak form, simpan parsial, replay, konflik dua tab, kepemilikan, dokumen KTP, izin baca, ganti KTP, validasi PPID, pembatalan review, transaksi PPID sekali, MCP App, dan sakelar pilot. |
| `test-api-unit.txt`                    | Unit test Platform API, termasuk kontrak `gov.gemastik/form` dan pemetaan schema.                                                                                                                                     |
| `test-api-form-integration.txt`        | Integrasi PostgreSQL untuk draf parsial, 409, idempotensi, dokumen, pembatalan review, dan penutupan draf.                                                                                                            |
| `test-web-form.txt`                    | Test komponen formulir, usulan AI, konflik, izin baca dokumen, MCP App, dan pemeliharaan teks chat saat berpindah tab.                                                                                                |
| `test-ppid-mcp.txt`                    | Regresi MCP PPID setelah metadata formulir ditambahkan.                                                                                                                                                               |
| `migration-and-functions.txt`          | Migrasi `0014`, tabel draf, dan RPC yang terpasang.                                                                                                                                                                   |
| `typecheck.txt`                        | Typecheck Platform API, Platform Web, dan MCP PPID.                                                                                                                                                                   |
| `lint.txt`                             | ESLint berkas yang berubah.                                                                                                                                                                                           |
| `form-app.html`                        | Resource `ui://ppid/permohonan-informasi.html` yang disajikan host MCP Apps.                                                                                                                                          |
| `browser-evidence.txt`                 | Bukti browser desktop/ponsel: formulir tampil, autosave, nilai pulih setelah muat ulang, tab Formulir di ponsel, tanpa error halaman.                                                                                 |
| `form-desktop.png` / `form-mobile.png` | Tangkapan layar formulir PPID pada desktop dan ponsel.                                                                                                                                                                |

Suite Platform Web lengkap ada di `test-web-full.txt`: **822 lulus, 2 dilewati**. Test Web terarah ada di `test-web-form.txt` (59 lulus).

## Perintah

```bash
node scripts/acceptance-formulir-interaktif.mjs
npm run test --workspace @gemastik/platform-api
npm run test --workspace @gemastik/platform-web
npm run test --workspace @gemastik/ppid-mcp-server
npm run typecheck --workspace @gemastik/platform-api
npm run typecheck --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/ppid-mcp-server
```

Integrasi API memerlukan `DATABASE_URL_TEST`; harness end-to-end memerlukan stack platform, PostgreSQL, SeaweedFS, PPID API, dan PPID MCP Server yang sedang berjalan.

## Catatan

- KTP sintetis untuk uji baca berupa berkas teks; KTP untuk transaksi berupa PNG sintetis. Ini hanya membuktikan alur izin, penggantian, digest, dan pengiriman, bukan kualitas OCR.
- Aplikasi contoh MCP memakai bridge host yang mendukung pesan `ui/initialize`, `ui/update-model-context`, `tools/call` terbatas, dan `ui/notifications/host-context-changed`; aplikasi tidak dapat menerapkan perubahan atau memanggil transaksi langsung.
- Uji integrasi `scrape-markdown-draft` yang sudah ada tidak dijalankan pada database pengembangan karena constraint `knowledge_spaces_one_platform` sudah terisi; kegagalan itu tidak terkait perubahan formulir.
