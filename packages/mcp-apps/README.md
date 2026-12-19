# MCP Apps

[Gemastik](../../README.md) · [Panduan kontribusi](../../CONTRIBUTING.md)

Paket `@gemastik/mcp-apps` menyediakan tampilan dan kontrak bersama untuk
[PPID](../../systems/ppid/README.md), [Dukcapil](../../systems/dukcapil/README.md),
dan [DPMPTSP](../../systems/dpmptsp/README.md). Paket ini dimuat oleh server MCP
masing-masing instansi dan tidak membutuhkan server terpisah.

## Komponen

| Sumber                     | Kegunaan                             |
| -------------------------- | ------------------------------------ |
| [Kontrak](src/contract.ts) | Bentuk data yang dipakai aplikasi    |
| [Server](src/server.ts)    | Registrasi resource dan tool MCP     |
| [UI](src/ui.ts)            | Akses ke tampilan yang sudah dikemas |
| [Browser](src/browser/)    | Implementasi formulir dan status     |

## Build dan pengujian

Setelah memasang dependensi, jalankan dari root repositori. Jalankan
`build:ui` ketika mengubah tampilan. [Skrip build](scripts/build-ui.mjs)
membuat ulang `src/ui-generated.ts` dari dua entry HTML (formulir dan status).
Jangan menyunting berkas hasil generasi secara manual.

```sh
npm run build:ui --workspace @gemastik/mcp-apps
npm run build --workspace @gemastik/mcp-apps
npm run typecheck --workspace @gemastik/mcp-apps
npm test --workspace @gemastik/mcp-apps
```

Periksa diff hasil generasi, lalu uji server instansi yang memakai tampilan tersebut.
Untuk perubahan kontrak, jalankan juga [tes lintas layanan](../../CONTRIBUTING.md#pengujian-lintas-layanan).

## Catatan desain

Metadata `gov.gemastik/form`, `gov.gemastik/mcpApp`, `gov.gemastik/formUiResource`,
dan `gov.gemastik/documentPolicy` adalah kontrak lokal berversi. Metadata ini
melengkapi `_meta.ui.resourceUri` dan `_meta.ui.visibility` standar agar host
Gov-Agent dapat memetakan skill ke tool pembuka, jenis tampilan, serta operasi
yang boleh diminta model.

`@modelcontextprotocol/ext-apps` 2.x hanya tersedia sebagai ESM, sedangkan server
NestJS dibangun sebagai CommonJS. `createRequire` di `src/server.ts` menjaga paket
tetap dapat dimuat dari keluaran CommonJS tanpa menariknya ke bundel iframe.

Tampilan browser mendengarkan `toolinput` dan `toolresult` melalui
`addEventListener` serta menyediakan `onteardown` untuk membersihkan state dan
root React saat host melepas koneksi. Formulir mempertahankan draf yang belum
tersimpan sampai tool `flush_form_fields` berhasil.
