# GovAgent Platform API (NestJS)

NestJS + PostgreSQL + S3-compatible storage backend for GovAgent. The Next.js
UI keeps the same `/api/*` same-origin contract; `next.config.ts` proxies those
paths to this service through `API_INTERNAL_URL`.

## Local run

```sh
# from the repository root
docker compose -f systems/platform/compose.yml --env-file systems/platform/.env up -d platform-db platform-seaweedfs platform-seaweedfs-s3

export DATABASE_URL=postgres://govagent:govagent@localhost:5432/govagent
export STORAGE_ENDPOINT=http://localhost:8333
export STORAGE_ACCESS_KEY=govagent
export STORAGE_SECRET_KEY=govagent-secret

npm run migration:run --workspace @gemastik/platform-api
npm run bootstrap --workspace @gemastik/platform-api
npm run dev --workspace @gemastik/platform-api
```

Useful checks:

```sh
npm run typecheck --workspace @gemastik/platform-api
npm run build --workspace @gemastik/platform-api
npm test --workspace @gemastik/platform-api
DATABASE_URL_TEST=... npm test --workspace @gemastik/platform-api
```

## Processes

| Command                             | Purpose                                             |
| ----------------------------------- | --------------------------------------------------- |
| `dist/main.js`                      | HTTP API (`/api/*`)                                 |
| `dist/workers/attachment-worker.js` | attachment scan/parse jobs                          |
| `dist/workers/knowledge-worker.js`  | knowledge parse/index jobs                          |
| `dist/workers/scraping-worker.js`   | web scrape acquisition jobs                         |
| `dist/database/run-migrations.js`   | explicit migrations (never `synchronize`)           |
| `dist/bootstrap/run-bootstrap.js`   | idempotent seed (admin, institution, agent, spaces) |

All workers share the same configuration and S3 storage adapter as the API.

## Storage

- Every bucket is private (`attachments`, `attachments-staging`, `knowledge`,
  `skill-packages`, `institution-logos`).
- The API signs short-lived URLs with `STORAGE_PUBLIC_ENDPOINT`; workers read
  and write through `STORAGE_ENDPOINT`.
- Authorize ownership before signing. Never expose raw object keys to the
  browser.
- SeaweedFS needs two processes in Compose: `server -filer` and a separate
  `s3 -config=... -filer=...` gateway. The gateway renders
  `seaweedfs/s3.json.template` from `STORAGE_ACCESS_KEY`/`STORAGE_SECRET_KEY`,
  which puts it in authentication-required mode, so anonymous reads return 403.
