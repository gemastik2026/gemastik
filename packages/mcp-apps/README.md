# MCP Apps

[Gemastik](../../README.md) · [Panduan kontribusi](../../CONTRIBUTING.md)

Paket `@gemastik/mcp-apps` menyediakan tampilan dan kontrak bersama untuk
[PPID](../../systems/ppid/README.md), [Dukcapil](../../systems/dukcapil/README.md),
dan [DPMPTSP](../../systems/dpmptsp/README.md). Paket ini dimuat oleh server MCP
masing-masing instansi dan tidak membutuhkan server terpisah.

## Komponen

| Sumber                     | Kegunaan                                     |
| -------------------------- | -------------------------------------------- |
| [Kontrak](src/contract.ts) | Bentuk data yang dipakai aplikasi            |
| [Server](src/server.ts)    | Registrasi resource dan tool MCP             |
| [UI](src/ui.ts)            | Akses ke tampilan yang sudah dikemas         |
| [Browser](src/browser/)    | Implementasi formulir, status, dan pencarian |

## Build dan pengujian

Setelah memasang dependensi, jalankan dari root repositori. Jalankan
`build:ui` ketika mengubah tampilan. [Skrip build](scripts/build-ui.mjs)
membuat ulang `src/ui-generated.ts` dari tiga entry HTML. Jangan menyunting
berkas hasil generasi secara manual.

```sh
npm run build:ui --workspace @gemastik/mcp-apps
npm run build --workspace @gemastik/mcp-apps
npm run typecheck --workspace @gemastik/mcp-apps
npm test --workspace @gemastik/mcp-apps
```

Periksa diff hasil generasi, lalu uji server instansi yang memakai tampilan tersebut.
Untuk perubahan kontrak, jalankan juga [tes lintas layanan](../../CONTRIBUTING.md#pengujian-lintas-layanan).
