# Gemastik — Platform Pemerintahan & PPID Monorepo

Monorepo yang menyatukan Platform Layanan Publik berbasis AI (Gov-Agent),
portal layanan PPID, serta workspace admin internal Dukcapil dan DPMPTSP
Kabupaten Bojonegoro dalam satu workspace dengan kontrak integrasi yang
diverifikasi.

## Arsitektur

```text
Platform web
  -> encrypted mcp_connections URL + Bearer credential
  -> HTTPS /mcp owned by PPID
  -> ppid-mcp-server
  -> private /integration/v1/* with a different Bearer credential
  -> ppid-api domain services
  -> PPID database and private uploads
```

- Platform does not operate institution MCP servers.
- PPID publishes and operates its own MCP endpoint.
- Platform needs only the MCP URL and MCP credential.
- The PPID Integration API is private to the PPID plane.
- PPID remains the administrative source of truth.
- PPID MCP unavailability does not mean a record or request does not exist.

Platform dan PPID dapat dijalankan secara terpisah (standalone) atau bersamaan
(aggregate) melalui Compose. Dukcapil dan DPMPTSP mengikuti pola yang sama dan
memiliki API, database, workspace admin, serta MCP server masing-masing. Kanal
warga untuk dua instansi tersebut hanya MCP; web instansi tidak memuat portal
publik.

## Prasyarat

- Node.js 22+ dan npm 10+
- Python 3.13+
- Docker Compose 2.20+

## Quick Start

| Perintah                      | Keterangan                                                      |
| ----------------------------- | --------------------------------------------------------------- |
| `npm run dev`                 | Aggregate development stack                                     |
| `npm run dev:platform`        | Platform only                                                   |
| `npm run dev:ppid`            | PPID only                                                       |
| `npm run dev:dukcapil`        | Dukcapil only                                                   |
| `npm run dev:dpmptsp`         | DPMPTSP only                                                    |
| `npm run up`                  | Aggregate production                                            |
| `npm run up:platform`         | Platform production                                             |
| `npm run up:ai-plane`         | AI Plane production (dengan Firecrawl)                          |
| `npm run up:ppid`             | PPID production                                                 |
| `npm run build`               | Build all images                                                |
| `npm run lint`                | Lint all workspaces                                             |
| `npm run typecheck`           | Typecheck all workspaces                                        |
| `npm run format`              | Tulis ulang format Prettier                                     |
| `npm run format:check`        | Periksa format tanpa menulis                                    |
| `npm run lint:python`         | Lint seluruh berkas Python dengan Ruff                          |
| `npm run format:python`       | Tulis ulang format Python dengan Ruff                           |
| `npm run format:check:python` | Periksa format Python tanpa menulis                             |
| `npm run lint:sql`            | Lint seluruh berkas SQL dengan SQLFluff                         |
| `npm run lint:docker`         | Lint seluruh Dockerfile dengan Hadolint                         |
| `npm run quality`             | Lint/typecheck JS/TS, format, Python, SQL, dan Docker sekaligus |
| `npm test`                    | Run all tests                                                   |
| `npm run test:ppid-setup`      | Install PPID test dependencies                                  |
| `npm run test:ppid-api`       | PPID API tests only                                             |
| `npm run verify`              | Full verification suite                                         |

Jalankan `npm run test:ppid-setup` di lingkungan Bash dengan Python 3 sebelum
menjalankan `npm test`, `npm run verify`, atau tes PPID secara terpisah. Ulangi
setup jika dependensi Python berubah.

## Pemeriksaan Kualitas

`npm run quality` menjalankan seluruh pemeriksaan statis yang wajib lolos:
`lint`, `typecheck`, `format:check`, `lint:python`, `format:check:python`,
`lint:sql`, dan `lint:docker`. `npm run verify` memakai `quality` sebagai
pengganti pemanggilan lint dan typecheck yang terpisah. Lint dijalankan tanpa
cache agar perubahan tipe lintas berkas tetap terdeteksi, dan setiap workspace
memakai `eslint . --max-warnings 0` sehingga warning diperlakukan sebagai
kegagalan.

Pemeriksaan Python, SQL, dan Docker memindai filesystem, bukan hanya berkas Git
yang sudah di-stage. Berkas baru yang belum di-track tetap ikut diperiksa.
Seluruh perintah dirancang portabel dan dapat dijalankan dari PowerShell
(Windows) maupun shell POSIX (Linux).

### TypeScript, ESLint, dan Prettier

Versi tooling dikunci di `package.json` dan `package-lock.json`:

- TypeScript `6.0.3`
- ESLint `9.39.5`
- typescript-eslint `8.64.0`
- Prettier `3.10.2`

Konfigurasi ESLint bersama berada di `eslint.config.mjs` dan dipakai oleh
delapan workspace. Berkas TypeScript/TSX memakai `strictTypeChecked` dengan
`projectService`; berkas JavaScript/MJS/CJS memakai aturan `recommended`.
Workspace Next.js memakai aturan Next.js/React, sedangkan workspace Vite memakai
aturan React, React Hooks, dan React Refresh.

Prettier memakai double quotes, semicolon, lebar 100 kolom, dan LF. Output build,
cache, lockfile, serta tipe hasil generate dikecualikan melalui `.prettierignore`.

### Pemasangan Ruff 0.14.0

Ruff adalah satu-satunya alat lint dan format Python yang dipakai di repositori
ini. Versi yang dipatok sama dengan versi di AI Plane:

```bash
# Linux/macOS (disarankan)
pipx install ruff==0.14.0

# Alternatif dengan Python
python -m pip install --user ruff==0.14.0
```

Dependensi Ruff juga tercatat di `requirements-dev.txt` setiap API Python dan di
`[project.optional-dependencies]` AI Plane, sehingga lingkungan pengembangan
dapat memasangnya dengan dependensi pengujian. Pastikan direktori script Python
(misalnya
`~/.local/bin` atau `%APPDATA%\Python\Python3xx\Scripts`) ada di `PATH`, lalu
verifikasi:

```bash
ruff --version
# ruff 0.14.0
```

Konfigurasi memakai aturan lint bawaan Ruff dengan `line-length = 100` dan
berada di `ruff.toml` pada root setiap sistem. `systems/ai-plane/ruff.toml` dan
`systems/ppid/ruff.toml` menargetkan `py313`, sedangkan
`systems/dukcapil/ruff.toml` dan `systems/dpmptsp/ruff.toml` menargetkan
`py312`. Ruff menemukan konfigurasi terdekat secara hierarkis, sehingga satu
pemanggilan `ruff check .` dari root tetap memakai target versi Python yang
benar untuk setiap sistem. Cakupannya meliputi source, test, skrip, dan migrasi
Alembic Python.

### Pemasangan SQLFluff 4.6.0

```bash
# Linux/macOS (disarankan)
pipx install sqlfluff==4.6.0

# Alternatif dengan Python
python -m pip install --user sqlfluff==4.6.0
```

Pastikan direktori script Python (misalnya `~/.local/bin` atau
`%APPDATA%\Python\Python3xx\Scripts`) ada di `PATH`, lalu verifikasi:

```bash
sqlfluff --version
# sqlfluff, version 4.6.0
```

Konfigurasi ada di `.sqlfluff`: dialek `postgres`, templater `raw`, aturan
`CV01`, `CV05`, dan `LT12`, serta `large_file_skip_byte_limit = 0` agar berkas
SQL besar tetap diperiksa. `.sqlfluffignore` mengecualikan output build dan
dependency.

### Pemasangan Hadolint 2.16.1

Unduh binary rilis `v2.16.1` dari
<https://github.com/hadolint/hadolint/releases/tag/v2.16.1>, lalu letakkan
`hadolint` (Windows: `hadolint.exe`) di `PATH`.

```bash
# Linux x86_64
curl -fsSL -o hadolint https://github.com/hadolint/hadolint/releases/download/v2.16.1/hadolint-Linux-x86_64
chmod +x hadolint && sudo mv hadolint /usr/local/bin/

# Windows (PowerShell), lalu tambahkan folder tujuan ke PATH
Invoke-WebRequest -Uri https://github.com/hadolint/hadolint/releases/download/v2.16.1/hadolint-Windows-x86_64.exe -OutFile hadolint.exe
```

Verifikasi:

```bash
hadolint --version
# Haskell Dockerfile Linter 2.16.1
```

Konfigurasi ada di `.hadolint.yaml` dengan `failure-threshold: style`.
`npm run lint:docker` memakai `scripts/lint-dockerfiles.mjs` untuk menemukan
`Dockerfile`, `*.Dockerfile`, dan `Dockerfile.*` secara portabel di Windows dan
Linux, termasuk berkas yang belum di-stage.

## Workspace Structure

| Workspace | Package | Lokasi |
|---|---|---|---|
| Platform web app | `@gemastik/platform-web` | `systems/platform/web/` |
| PPID MCP server | `@gemastik/ppid-mcp-server` | `systems/ppid/mcp-server/` |
| PPID web portal | `@gemastik/ppid-web` | `systems/ppid/web/` |
| PPID API | (Python) | `systems/ppid/api/` |
| Dukcapil API/MCP/admin workspace | (Python/Node/React) | `systems/dukcapil/` |
| DPMPTSP API/MCP/admin workspace | (Python/Node/React) | `systems/dpmptsp/` |
| AI-plane Firecrawl module | (Docker) | `systems/ai-plane/compose.firecrawl.yml` |

## Service Ownership

| Service                       | Owner                    |        Container port | Public exposure                                              |
| ----------------------------- | ------------------------ | --------------------: | ------------------------------------------------------------ |
| `platform-web`                | Platform                 |                  3000 | Platform ingress                                             |
| `platform-scraping-worker`    | Platform production      | (host/worker profile) | —                                                            |
| `ppid-web`                    | PPID                     |                  8080 | PPID TLS ingress                                             |
| `ppid-api`                    | PPID                     |                  8000 | private network only                                         |
| `ppid-mcp-server`             | PPID                     |                  8001 | PPID ingress `/mcp`; host port only in development           |
| `dukcapil-web`                | Dukcapil admin workspace |                  8080 | admin ingress only                                           |
| `dukcapil-api`                | Dukcapil                 |                  8000 | private network only                                         |
| `dukcapil-mcp-server`         | Dukcapil                 |                  8101 | Dukcapil ingress `/mcp`; host port only in development       |
| `dpmptsp-web`                 | DPMPTSP admin workspace  |                  8080 | admin ingress only                                           |
| `dpmptsp-api`                 | DPMPTSP                  |                  8000 | private network only                                         |
| `dpmptsp-mcp-server`          | DPMPTSP                  |                  8201 | DPMPTSP ingress `/mcp`; host port only in development        |
| Firecrawl module (5 services) | AI Plane                 |  3002 (loopback only) | AI-server loopback; local OpenSSH tunnel (`127.0.0.1:13002`) |

## Migration Ownership

- **Platform NestJS + PostgreSQL** → `systems/platform/api/src/database/migrations/` (TypeORM migrations)
- **PPID Alembic** → `systems/ppid/api/alembic/versions/` (dedicated `ppid` schema, including `alembic_version`)

PPID migration one-shot:

```bash
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.migrate.yml \
  --env-file systems/ppid/.env run ppid-api alembic upgrade head
```

## Security Boundary

Platform holds one encrypted MCP credential per institution. No database
credential, no Integration API token, no upload storage access.

PPID holds every other credential including the Integration API token, database
credentials, encryption keys, and upload storage. The `ppid-mcp-server` receives
only the Integration API token (to call `ppid-api`) and never receives database
credentials.

Dukcapil and DPMPTSP apply the same boundary: their MCP server receives only
their institution Integration API token, while the Platform stores only the
institution MCP bearer credential.

PPID database objects live in the dedicated `ppid` schema of the shared
Supabase project, separate from Platform tables in `public`. The `ppid_app`
runtime role holds privileges only inside the `ppid` schema
(`search_path=ppid`, no GRANTs in `public`), so PPID tables are invisible to
the Supabase Data API and unreachable through Platform credentials.

## Secret Ownership

| Secret                                 | Platform               | PPID                      |
| -------------------------------------- | ---------------------- | ------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`             | web                    | —                         |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | web                    | —                         |
| `SUPABASE_SECRET_KEY`                  | web, knowledge-worker  | —                         |
| `APP_URL`                              | web, knowledge-worker  | —                         |
| `POSTGRES_*`                           | —                      | ppid-api only             |
| `SECRET_KEY`                           | —                      | ppid-api                  |
| `PPID_INTEGRATION_TOKEN`               | —                      | ppid-api, ppid-mcp-server |
| `PPID_MCP_ACCESS_TOKEN`                | web (credential value) | ppid-mcp-server           |
| `PPID_MCP_ACCESS_TOKEN_NEXT`           | —                      | ppid-mcp-server           |
| `DATABASE_MIGRATION_URL`               | —                      | ppid-api (one-shot)       |

Database credentials (`POSTGRES_*`, `DATABASE_*`) appear only on `ppid-api`.

## PPID MCP Access Token

Two distinct credentials control PPID MCP access:

| Credential               | Purpose                                    | Owner                                                    |
| ------------------------ | ------------------------------------------ | -------------------------------------------------------- |
| `PPID_MCP_ACCESS_TOKEN`  | Platform-to-PPID MCP authentication        | Platform web stores encrypted; PPID MCP server validates |
| `PPID_INTEGRATION_TOKEN` | PPID MCP server-to-PPID API authentication | PPID MCP server and PPID API share                       |

### Active/Next Overlap Rotation

1. set the new value in `PPID_MCP_ACCESS_TOKEN_NEXT`;
2. redeploy PPID MCP and verify both credentials;
3. update the encrypted Platform connection credential;
4. run health and discovery;
5. promote the new credential to `PPID_MCP_ACCESS_TOKEN`;
6. clear `PPID_MCP_ACCESS_TOKEN_NEXT`; and
7. verify the old credential receives 401.

## Bootstrap

### Aggregate development

```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env exec \
  -e PPID_MVP_FIXTURE_CONFIRMED=true \
  -e PPID_ADAPTER_ENDPOINT=http://ppid-mcp-server:8001/mcp \
  -e PPID_ADAPTER_BEARER_TOKEN \
  platform-web \
  npm run bootstrap:ppid-mvp --workspace @gemastik/platform-web -- \
  ppid /usr/src/app/systems/platform/web/README.md
```

The command updates an existing `PPID Adapter`, invalidates stale discovery/mappings,
checks health, discovers all eight tools at a new revision, rebuilds mappings, runs
required scenarios, and republishes.

### Dukcapil or DPMPTSP bootstrap

The institution bootstrap discovers the nine qualified tools from the selected
institution MCP, verifies the catalog, and only then publishes three
institution-scoped Skills. It never accepts database or Integration API
credentials from the Platform.

```bash
npm run bootstrap:institution-mvp --workspace @gemastik/platform-web -- \
  dukcapil systems/dukcapil/README.md
npm run bootstrap:institution-mvp --workspace @gemastik/platform-web -- \
  dpmptsp systems/dpmptsp/README.md
```

Set `DUKCAPIL_ADAPTER_*` or `DPMPTSP_ADAPTER_*` in the Platform environment;
the bearer token must be at least 32 characters. The service brief path can be
any approved Markdown source owned by the institution.

### Deployed PPID endpoint

```bash
npm run bootstrap:ppid-mvp --workspace @gemastik/platform-web -- \
  ppid https://<host-milik-ppid>/mcp
```

## Failure Behavior

- Platform `/api/health` remains live when PPID stops.
- The PPID connection becomes unhealthy and the citizen-facing response says the
  service is temporarily unavailable.
- Other institutions and agents continue operating.
- After PPID returns, health and discovery recover without restarting Platform.
- Unknown mutations are reconciled and never automatically resubmitted.

## Deployment Modes

### Standalone Platform

```bash
npm run dev:platform
# atau
docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml \
  --env-file systems/platform/.env up --build
```

### Standalone PPID

```bash
npm run dev:ppid
# atau
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.dev.yml \
  --env-file systems/ppid/.env up --build
```

### Aggregate (Platform + PPID)

```bash
npm run dev
# atau
docker compose -f compose.yml -f compose.dev.yml --env-file .env up --build
```

## Environment Setup

```bash
cp .env.example .env
cp systems/platform/.env.example systems/platform/.env
cp systems/ppid/.env.example systems/ppid/.env
cp systems/dukcapil/.env.example systems/dukcapil/.env
cp systems/dpmptsp/.env.example systems/dpmptsp/.env
cp systems/ai-plane/.env.example systems/ai-plane/.env
```

Isi nilai sebenarnya pada setiap file `.env`.

## AI Plane (mandiri)

AI Plane dapat dijalankan secara mandiri tanpa Platform, PPID, Dukcapil, atau
DPMPTSP. Berkas `systems/ai-plane/compose.yml` sudah menyertakan modul Firecrawl,
sehingga satu perintah menjalankan layanan AI Plane dan Firecrawl saja.

### Persiapan host

Prasyarat yang harus disediakan host:

- GPU NVIDIA yang dikonfigurasi sebagai perangkat `1`; layanan `ai-inference`
  memakai `device_ids: ["1"]`.
- Model lokal yang sudah tersedia di bawah `${AI_PLANE_HOME}/data/models/`,
  termasuk snapshot `bge-reranker-v2-m3` dan pipeline MinerU sesuai
  `systems/ai-plane/models.lock.json`.
- Ollama yang berjalan dan dapat dijangkau dari container melalui
  `AI_PLANE_OLLAMA_URL`.

Di host Ollama, siapkan varian MTP yang dikunci AI Plane dengan alias
`gemma4:26b` yang dipakai aplikasi:

```bash
ollama pull gemma4:26b-a4b-it-mtp-q4_K_M
ollama cp gemma4:26b-a4b-it-mtp-q4_K_M gemma4:26b
ollama pull bge-m3
```

Salin env contoh, lalu isi nilai khusus host:

```bash
cp systems/ai-plane/.env.example systems/ai-plane/.env
```

| Variabel                        | Keterangan                                                                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AI_PLANE_HOME`                 | Direktori data absolut di host (mis. `/srv/ai-plane`) yang dapat ditulis oleh `AI_PLANE_UID`/`AI_PLANE_GID`; menyimpan model, index slot, dan data Firecrawl. |
| `AI_PLANE_RELEASE_SHA`          | Commit rilis 40 karakter; dipakai sebagai tag image dan argumen build.                                                                                        |
| `AI_PLANE_UID` / `AI_PLANE_GID` | UID dan GID host yang menjalankan container; isi dengan output `id -u` dan `id -g`.                                                                           |
| `AI_PLANE_INDEX_SLOT`           | Slot index aktif, mis. `default`.                                                                                                                             |
| `AI_PLANE_OLLAMA_URL`           | Endpoint Ollama yang dapat dijangkau container, default `http://host.docker.internal:11434`.                                                                  |
| `AI_PLANE_SERVICE_TOKEN`        | Token layanan minimal 32 karakter acak.                                                                                                                       |
| `AI_PLANE_SIGNING_SECRET`       | Kunci penandatanganan base64 dari 32 byte acak.                                                                                                               |
| `POSTGRES_PASSWORD`             | Kata sandi PostgreSQL LightRAG yang panjang dan acak.                                                                                                         |
| `FIRECRAWL_POSTGRES_PASSWORD`   | Kata sandi PostgreSQL Firecrawl, minimal 32 karakter acak.                                                                                                    |
| `FIRECRAWL_BULL_AUTH_KEY`       | Secret acak 32 karakter yang berbeda dari kata sandi.                                                                                                         |

### Menjalankan dan memverifikasi

```bash
npm run up:ai-plane
```

Perintah tersebut setara dengan:

```bash
docker compose -f systems/ai-plane/compose.yml --env-file systems/ai-plane/.env up -d --build
```

Pastikan hanya layanan AI Plane dan Firecrawl yang dipilih:

```bash
docker compose -f systems/ai-plane/compose.yml --env-file systems/ai-plane/.env config --services
```

Hasil yang diharapkan: `ai-inference`, `lightrag-adapter`, `lightrag-postgres`,
`mineru-api`, `firecrawl-api`, `firecrawl-playwright`, `firecrawl-postgres`,
`firecrawl-rabbitmq`, dan `firecrawl-redis`. Layanan Platform, PPID, Dukcapil,
dan DPMPTSP tidak ikut dijalankan.

Setelah stack berjalan, periksa kesehatan layanan dengan env file yang sama:

```bash
docker compose -f systems/ai-plane/compose.yml --env-file systems/ai-plane/.env ps
```

`lightrag-adapter` hanya membuka port loopback `127.0.0.1:9621` dan
`firecrawl-api` hanya `127.0.0.1:3002`; layanan lain tidak mengekspos port host.

## Private AI-plane connectivity

Compose services reach the AI server through one local OpenSSH session. Start
the tunnel in its own terminal before Compose and keep that session running:

```bash
npm run ai:tunnel
```

The command uses the existing `ai-server` SSH alias (including its Cloudflare
`ProxyCommand`) and binds only to loopback:

| Host tunnel       | AI-server loopback | Service   |
| ----------------- | ------------------ | --------- |
| `127.0.0.1:19621` | `127.0.0.1:9621`   | LightRAG  |
| `127.0.0.1:13002` | `127.0.0.1:3002`   | Firecrawl |
| `127.0.0.1:21434` | `127.0.0.1:11434`  | Ollama    |

Containers consume the tunnel through `host.docker.internal` with those local
ports. Processes that run directly on the host use `127.0.0.1` with the same
ports.

```text
platform containers -> host.docker.internal:19621/13002/21434
                    -> local OpenSSH forward
                    -> AI-server loopback 9621/3002/11434
```

The SSH command uses `BatchMode`, `ExitOnForwardFailure`, and keepalive
options. It runs in the foreground; if the session drops or a forwarded port is
already in use, the command exits and must be restarted before AI-backed
features become reachable again.

On a fresh checkout, copy the example environment and start the tunnel before
the stack:

```bash
cd /path/to/gemastik
cp .env.example .env
npm run ai:tunnel

# In another terminal, local development:
docker compose -f compose.yml -f compose.dev.yml --env-file .env up -d --build --wait

# Open http://localhost:3000 (use localhost, not 127.0.0.1).
curl -fsS http://localhost:3000/api/health
curl -fsS http://localhost:8000/api/health
curl -fsS http://localhost:8001/readyz
```

For a production deployment, use the production Compose file only with the
production HTTPS/origin configuration:

```bash
docker compose -f compose.yml --env-file .env up -d --build --wait
```

There is no public or credential fallback. If the tunnel is stopped, AI-backed
features degrade safely until `npm run ai:tunnel` is running again.

## Documentation

- [Monorepo Compose Operations](docs/operations/monorepo-compose.md)
- [PPID Integration Guide](docs/operations/ppid-integration.md)
- [LightRAG AI Plane Operations](docs/operations/lightrag-ai-plane.md)
- [Firecrawl Admin Scraping](docs/operations/firecrawl-admin-scraping.md)
- [Firecrawl Acceptance Evidence](docs/quality/firecrawl-admin-scraping-acceptance.md)
- [PPID System](systems/ppid/README.md)
- [Platform System](systems/platform/README.md)

### Firecrawl Architecture

- **Platform production** owns `platform-scraping-worker` — the control-plane side that enqueues, leases, and monitors scrape runs. Platform does **not** run Firecrawl itself.
- **AI plane** owns and operates the five-service Firecrawl module (`systems/ai-plane/compose.firecrawl.yml`): API server, Playwright service, Redis, RabbitMQ, and Postgres. Only the AI-server loopback port 3002 is published.
- **Aggregate/standalone development** uses the local OpenSSH tunnel (`npm run ai:tunnel`) to reach the AI-server Firecrawl instance.
- **Gov-Agent and existing active knowledge** remain available during Firecrawl outages. The control plane detects Firecrawl unavailability, retries with bounded backoff, and never loses run state stored in PostgreSQL.

## Contracts

- `contracts/ppid-integration-v1.json` — PPID Integration API contract (moved to `systems/ppid/contracts/`)
- `contracts/ppid-mcp-v2.json` — PPID MCP Tool contract
