# Implementasi MCP Apps SDK 2 — ringkasan teknis

## Paket dan versi

| Workspace | Paket MCP |
| --- | --- |
| Platform API | `client` 2.5.0, `server` 2.5.0, `core` 2.5.0, `node` 2.1.2 |
| Platform Web | `client` 2.5.0, `core` 2.5.0, `ext-apps` 2.0.4 |
| PPID / Dukcapil / DPMPTSP MCP | `server` 2.5.0, `core` 2.5.0, `node` 2.1.2, `ext-apps` 2.0.4, `@gemastik/mcp-apps` |
| `packages/mcp-apps` | `server` 2.5.0, `ext-apps` 2.0.4, React 19, Vite 8, `vite-plugin-singlefile` 2.3.0 |

SDK v1 hanya tersisa sebagai dependensi transitif `@openai/agents-core` dan `shadcn`; tidak ada impor atau dependensi langsung `@modelcontextprotocol/sdk` di sumber, tes, atau skrip.

## Perubahan semantik SDK 2.x yang diterapkan

- Handler tool menerima `ctx.mcpReq.signal` (bukan `{ signal }`).
- `NodeStreamableHTTPServerTransport` dari `@modelcontextprotocol/node` menggantikan transport HTTP v1.
- `registerTool` memakai schema Zod objek penuh (`.shape` mentah dihapus) sehingga overload non-deprecated dipakai.
- `outputSchema` selalu `z.object(...)`.
- Custom method `skills/list` dan `skills/get` memakai signature 3 argumen `setRequestHandler(method, { params, result }, handler)`.
- Klien gateway memakai `versionNegotiation: { mode: "auto" }` agar negosiasi 2026-07-28 dipakai saat server mendukungnya, dengan fallback legacy.
- `client.callTool` hanya menerima dua argumen; opsi timeout/signal berada di argumen kedua.
- `ProtocolError`/`ProtocolErrorCode` menggantikan `McpError`/`ErrorCode`.
- Kontrak dan pengujian memakai Ajv 2020-12 karena SDK 2.x menerbitkan `$schema` draft 2020-12.

## Aplikasi bersama

- `packages/mcp-apps/src/contract.ts` membangun:
  - `payload` schema eksplisit dari `fields` (tipe, pola, enum, wajib/opsional),
  - `gov.gemastik/form` dari `fields`/`documents`,
  - `gov.gemastik/documentPolicy`,
  - `gov.gemastik/mcpApp` (view, skill, opener, resource, operasi, app tools).
- `packages/mcp-apps/src/server.ts` mendaftarkan opener read-only dan resource `ui://` bermime `text/html;profile=mcp-app` melalui `registerAppTool`/`registerAppResource`.
- `packages/mcp-apps/src/browser/form.ts` menangani kolom, pilihan, dokumen, error validasi, fokus error pertama, dan sinkronisasi revisi.
- `packages/mcp-apps/src/browser/read.tsx` menyediakan tampilan React untuk pencarian dan status, termasuk keadaan kosong, akses ditolak, dan layanan tidak tersedia.
- `scripts/build-ui.mjs` menjalankan Vite + `vite-plugin-singlefile` untuk tiga HTML mandiri dan menulis `src/ui-generated.ts` (artefak build yang di-commit agar image tidak membutuhkan Vite saat runtime).

## Layanan

- PPID: `ppid.open_information_form`, `ppid.open_objection_form`, `ppid.open_public_information`, `ppid.open_status`.
- Dukcapil: `dukcapil.open_<service>` dan `dukcapil.open_status` untuk tiga layanan.
- DPMPTSP: `dpmptsp.open_<service>` dan `dpmptsp.open_status` untuk tiga layanan.
- Delapan submit tool membawa metadata form/dokumen/review/validasi/rekonsiliasi.
- Tujuh pengajuan non-pilot memakai tool rekonsiliasi baru; Dukcapil dan DPMPTSP menambahkan endpoint API `POST /integration/v1/:serviceCode/reconcile`.

## Host

- `McpAppSessionService` memvalidasi cookie warga, percakapan, layanan aktif, revisi/digest skill, koneksi, dan tool yang diberikan.
- `ReadAppMcpController` menyediakan `read_app_state` (visibility `app`) dan resource `ui://` pada koneksi adaptor yang sama.
- `ReadAppFrame` memakai AppBridge + iframe `sandbox="allow-scripts"` dengan CSP tertutup.
- `conversationView.mcpApp` memungkinkan UI menampilkan tab Status/Informasi tanpa bergantung pada sakelar formulir.
