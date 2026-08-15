# Dukcapil + DPMPTSP MVP Acceptance

Tanggal: 2026-08-14  
Scope: dua instansi baru di platform Gov-Agent Gemastik, seluruh data demo sintetis.

## Hasil fungsional

- Dukcapil dan DPMPTSP berjalan sebagai sistem terpisah: API FastAPI, portal warga/petugas, database/schema, dan MCP server masing-masing.
- Masing-masing instansi mempublikasikan tepat tiga workflow:
  - Dukcapil: akta kelahiran, e-KTP, dan pindah datang.
  - DPMPTSP: rekomendasi penelitian/KKN, izin reklame, dan izin tenaga kesehatan.
- Discovery menghasilkan 9 tool per instansi (18 qualified tools total) dan 3 live Skill per instansi.
- Setiap mutasi memiliki validator read-only, preflight ulang di API, idempotency key, audit event, dan status `submitted`/`duplicate`/`unknown`.
- Status publik dapat dicari memakai nomor tiket atau NIK yang tersimpan; hasil NIK berbentuk riwayat terpaginasikan (terbaru lebih dulu), tanpa kode verifikasi dan tanpa mengulang NIK.
- Workflow tenaga kesehatan menyatakan handoff OSS/nasional secara eksplisit dan tidak membuat status sukses palsu.
- Kegagalan salah satu instansi diisolasi; route PPID dan instansi lain tetap dapat digunakan.

## Verifikasi otomatis

Perintah berikut dijalankan dari root repository:

| Pemeriksaan | Hasil |
| --- | --- |
| `npm test` | PASS — Platform 2.829 test (4 todo), PPID MCP 152, PPID web 1, Dukcapil MCP 4, Dukcapil web 3, DPMPTSP MCP 4, DPMPTSP web 2, PPID API 112 passed + 4 skipped |
| `npm run lint` | PASS — tanpa error; warning yang tersisa berasal dari baseline repository |
| `npm run typecheck` | PASS — seluruh workspace |
| `npm run verify:layout` | PASS |
| `npm run verify:dockerfiles` | PASS — 10 Dockerfile |
| `npm run verify:compose` | PASS — stack root dan stack standalone kedua instansi |
| `npm run build` | PASS — seluruh 10 image Docker berhasil dibangun |
| `pytest -q systems/dukcapil/api/tests/test_schema_isolation.py systems/dpmptsp/api/tests/test_schema_isolation.py` | PASS — 2 |
| `npm run test --workspace @gemastik/platform-web -- multi-institution-agent.test.ts` | PASS — 3 |

Acceptance mencakup kontrak tool, isolasi schema, alur portal publik, preflight mutasi, discovery bootstrap, graceful degradation lintas instansi, dan reproducible production image build. Percobaan build pertama sempat terkena `ECONNRESET` registry npm; percobaan ulang dengan cache Docker berhasil penuh.
