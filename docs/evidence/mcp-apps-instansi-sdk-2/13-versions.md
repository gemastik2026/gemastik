# Versi dan commit bukti MCP Apps SDK 2

- Branch: `fitur/mcp-apps-sdk-2`
- Basis: `64a34d5cb0263d38a5de03abfa1eef82e7e3ecd0`
- Commit kode yang diuji: `b369b2499d5931d214e4a16554c8fe10ebe3c85c`
- Commit dokumentasi/bukti: `7249fdbea9292b33718e97a46dc0704ad7b8e0b5`
- Node: `v22.24.0` (portabel `.data/tooling`)
- npm: `10.9.9`

## Paket MCP langsung
```
| +-- @modelcontextprotocol/client@2.5.0
| | `-- @modelcontextprotocol/core@2.5.0 deduped
| +-- @modelcontextprotocol/core@2.5.0
| +-- @modelcontextprotocol/ext-apps@2.0.4
| | +-- @modelcontextprotocol/client@2.5.0 deduped
| | +-- @modelcontextprotocol/core@2.5.0 deduped
| | `-- @modelcontextprotocol/server@2.5.0 deduped
| +-- @modelcontextprotocol/node@2.1.2
| `-- @modelcontextprotocol/server@2.5.0
|   `-- @modelcontextprotocol/core@2.5.0 deduped
| +-- @modelcontextprotocol/client@2.5.0 deduped
| +-- @modelcontextprotocol/core@2.5.0 deduped
| +-- @modelcontextprotocol/ext-apps@2.0.4 deduped
| +-- @modelcontextprotocol/node@2.1.2 deduped
| `-- @modelcontextprotocol/server@2.5.0 deduped
| `-- @modelcontextprotocol/ext-apps@2.0.4 deduped
  +-- @modelcontextprotocol/client@2.5.0 deduped
  +-- @modelcontextprotocol/core@2.5.0 deduped
  +-- @modelcontextprotocol/ext-apps@2.0.4 deduped
  +-- @modelcontextprotocol/node@2.1.2 deduped
  `-- @modelcontextprotocol/server@2.5.0 deduped
```

## Image uji
```
gemastik-mcp-apps-platform-web:latest 99a6cb864c59
gemastik-mcp-apps-ppid-mcp-server:latest ba34b06e6012
gemastik-mcp-apps-dpmptsp-api:latest 3fd13cf92e0b
gemastik-mcp-apps-dukcapil-api:latest 8e1cc0b5286f
gemastik-mcp-apps-dpmptsp-mcp-server:latest 6b89acb56f1f
gemastik-mcp-apps-dukcapil-mcp-server:latest 75e6260b6a09
gemastik-mcp-apps-ppid-api:latest 9598faec52cd
gemastik-mcp-apps-platform-api:latest cb1587aa2561
```

## Ringkasan bukti
- Matrix 12 layanan: 29/29 checks, 24 tangkapan layar desktop/sempit (`matrix/matrix.json`).
- Siklus SDK 2.x: 28/28 (`07-sdk2-lifecycle.json`).
- Koneksi baru: 6/6 (`08-new-connection.json`).
- Navigasi baca: 11/11 (`09-read-navigation.json`).
- Resilensi/isolasi: 8/8 (`10-resilience.json`).
- Perpindahan status: 3/3 (`11-status-handoff.json`).
- Penerimaan platform: 24/24 (`platform-acceptance.json`).
- Penerimaan 12 layanan: 14/14 (`acceptance-12-layanan.json`).
- Cross-plane: PPID 3 tes lulus, Dukcapil/DPMPTSP 3/3 (`13-instansi-cross-plane.json`).
- `npm run verify` selesai tanpa error; `verify:compose` exit 0.
