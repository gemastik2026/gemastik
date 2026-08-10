# Agent management: local development and verification

This runbook is for the confirmed, non-production Supabase project and the isolated reference PPID data only. Never point these commands at production.

## Prepare the environment

Copy `.env.example` to `.env.local` and replace placeholders with development credentials only. Keep `.env.local`, Supabase secret keys, MCP encryption keys, and database URLs out of source control and terminal output. Confirm the project reference through the Supabase plugin before applying migrations or enabling hosted tests. RLS and Data API grants are separate controls: every exposed `public` table must have RLS enabled, and browser roles receive only the columns they need.

## Start and stop the local stack

The operator-only local-development scripts use the Supabase hosted URL from
`.env.local` and start the Next.js app, the knowledge worker, the PPID adapter,
and the loopback-only Ollama helper together. This `fullstack` SSH helper is
development behavior outside the aggregate Tailscale migration; it is not
mounted into or distributed with aggregate containers. The scripts do not
start, stop, or inspect a local Supabase instance. They record only their own
process IDs and logs in `.data/runtime/`.

Before starting, confirm `NEXT_PUBLIC_SUPABASE_URL` in `.env.local` is the HTTPS URL of the development Supabase project. The scripts never print or modify hosted credentials.

On Linux or macOS:

```bash
./scripts/fullstack start
./scripts/fullstack status
./scripts/fullstack logs worker
./scripts/fullstack stop
```

On Windows PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\fullstack.ps1 start
powershell -ExecutionPolicy Bypass -File .\scripts\fullstack.ps1 status
powershell -ExecutionPolicy Bypass -File .\scripts\fullstack.ps1 logs worker
powershell -ExecutionPolicy Bypass -File .\scripts\fullstack.ps1 stop
```

Use `restart` after changing a runtime secret or when every local service must be recreated. `logs` without a service prints the latest entries from every application service. The local helper must expose Ollama only at the configured loopback URL.

The TypeScript reference adapter remains a local contract fixture only. MVP
acceptance uses the FastAPI MCP Adapter in `/home/faishal/ppid`. Start or verify
it with `npm run test:ppid-adapter`; never cite the reference fixture as
cross-repository evidence.

Bootstrap the first platform administrator by email; the command deliberately accepts no password argument:

```bash
npm run bootstrap:platform-admin -- admin@example.test
```

The account must already exist in Supabase Auth and should set its password through the normal Auth delivery flow.

## Live Agent workflow

Agent configuration is live: changes to name, description, instructions, and fallback message take effect on the next chat turn without any publish or rollback step. There is no `agent_versions` table or version history for agent config.

- To save agent config: use `save_live_agent_config` RPC with the expected `lock_version`.
- On conflict: reload the current agent state, reapply changes, and retry with updated `lock_version`.
- Agent `lock_version` is incremented on every save. Never backdate it.
- Skills are managed separately through the Skill Studio (see `agent-skill-studio.md`).

## Configure hosted Auth email handoff

The application callback at `/auth/confirm` is server-side and requires `token_hash` plus an OTP `type`. Supabase's default `{{ .ConfirmationURL }}` completes an implicit flow and returns access and refresh tokens in the URL fragment, which browsers never send to the server. Keep hosted Invite and Recovery templates aligned with `supabase/templates/invite.html` and `supabase/templates/recovery.html`.

Do not run `supabase config push` against the hosted project: this repository's local `supabase/config.toml` contains loopback Auth URLs. In the Supabase Dashboard for the confirmed development project, open Authentication → Email Templates → Invite user and set the subject to `Undangan administrator Gov-Agent` and the body to:

```html
<!doctype html>
<html lang="id">
  <body>
    <h2>Undangan administrator instansi</h2>
    <p>Anda diundang untuk membuat akun administrator instansi Gov-Agent.</p>
    <p>
      <a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=invite">
        Buat akun admin
      </a>
    </p>
    <p>Tautan ini bersifat pribadi dan akan kedaluwarsa.</p>
  </body>
</html>
```

Open Authentication → Email Templates → Reset password and set the subject to `Atur ulang password Gov-Agent` and the body to:

```html
<!doctype html>
<html lang="id">
  <body>
    <h2>Atur ulang password</h2>
    <p>Kami menerima permintaan untuk mengatur ulang password akun Gov-Agent Anda.</p>
    <p>
      <a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=recovery">
        Buat password baru
      </a>
    </p>
    <p>Abaikan email ini jika Anda tidak meminta pengaturan ulang password.</p>
  </body>
</html>
```

Before handling an invitation whose access or refresh token has been disclosed, select the affected user in Authentication → Users and revoke all of that user's sessions. Never paste the disclosed tokens into a ticket, test, source file, screenshot, or shell command. The current platform UI cannot revoke a delivered pending application invitation, so do not claim that the affected address can simply be invited again. Confirm that the half-completed Auth user has no membership or owned data, then request separate explicit approval before deleting that Auth user or changing the pending invitation row. Use a fresh disposable address for the acceptance test below.

For acceptance, use a fresh disposable development invitee. Open the new email without copying its secret URL into logs. The link must reach `/update-password` with `invitation` equal to the created invitation's UUID, without `error=invalid-link`, and without an `#access_token` fragment. Set a password of at least 12 characters, confirm the invitation becomes accepted, sign in with the new password, and confirm the user reaches only the assigned institution workspace. Repeat the handoff through Lupa password and confirm it reaches `/update-password` without an invitation UUID. Record only the result, timestamp, environment, and fixture identifier; never record the link or tokens.

References: [Supabase Email Templates](https://supabase.com/docs/guides/auth/auth-email-templates), [Supabase implicit flow](https://supabase.com/docs/guides/auth/sessions/implicit-flow), and [Supabase redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls).

## Verification matrix

Run safe local checks first:

```bash
npm run typecheck
npm run lint
npm test
npm test -- tests/contract/ppid-adapter.test.ts
npm run build
```

After independently confirming the development target and loading credentials, run hosted and process-dependent checks:

```bash
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration
RUN_OLLAMA_CONTRACT=true npm test -- tests/contract/ollama.test.ts
RUN_KNOWLEDGE_WORKER_CONTRACT=true SUPABASE_TEST_TARGET_CONFIRMED=true npm test -- tests/contract/knowledge-worker.test.ts
RUN_PLATFORM_E2E=true RUN_PLATFORM_E2E_CLEANUP=true SUPABASE_AUTH_TEST_NO_EMAIL=true SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:e2e
```

The integration and Playwright configs load `.env.local` without printing it. The migration catalog and E2E cleanup additionally need a development `SUPABASE_DB_URL`, `SUPABASE_TEST_PROJECT_REF`, and `psql`; do not put the database URL in shell history. The no-email Auth bridge calls Supabase's hosted invite-link generator, never exposes the generated link, and is accepted only when all explicit development E2E gates are enabled; normal runtime invitations still use `inviteUserByEmail`. E2E creates only UUID-tagged fixtures and deletes only those IDs. It retains Playwright screenshots, traces, and videos only on failure. Run Supabase security and performance advisors after migrations and before release. Investigate every RLS, function, view, privilege, or missing-index finding; do not dismiss it solely because a service client can access the row.

If a local operator has Supabase plugin SQL access but no development database password, `RUN_PLATFORM_E2E_OPERATOR_CLEANUP=true` may replace `RUN_PLATFORM_E2E_CLEANUP=true` for that run. This mode still requires the exact `SUPABASE_TEST_PROJECT_REF`, removes fixture Storage, and emits a `PLATFORM_E2E_OPERATOR_CLEANUP_REQUIRED` record containing only the generated tag and row IDs. The operator must delete exactly those development fixtures through the plugin immediately after each run and verify that the audit immutability trigger is enabled. Never use this mode in CI or against production.

## Failure classification

- `local-ollama/model`: confirm the operator-only development SSH endpoint and loopback bind, then check `/api/tags`. A missing `gemma4:26b` for platform Gov Agent/Skill Creator, a missing `gemma4:e2b-it-bf16` for the independent LightRAG query/keyword roles, a missing `bge-m3`, a non-1024 embedding, or remote HTTP exposure is an environment/model failure.
- `worker/retry`: inspect the knowledge job status, lease owner/expiry, attempt count, and sanitized error. Restart the worker only after an expired lease; three attempts are terminal until an explicit reindex.
- `url-policy`: ingestion rejects credentials in URLs, non-HTTP(S), redirects to private/reserved/link-local addresses, and DNS rebinding. Use a stable public HTTPS test URL; never weaken the policy for a fixture.
- `MCP unknown`: confirm the adapter is loopback, its Origin allowlist includes the app, the Streamable HTTP session/protocol headers match, and tool discovery returns the expected tools. Timeout or ambiguous mutation results remain `unknown`; retry only with the same idempotency key. Unhealthy MCP connections are excluded from the runtime snapshot.
- `edit-conflict`: reload the current state and compare lock versions. The agent uses optimistic locking via `lock_version`. Preserve the other writer's changes and intentionally reapply edits; do not overwrite with a stale lock version.
- `live-config`: agent config is live immediately. There is no publish/rollback step. Verify changes by starting a new chat turn.

## Secret rotation

Rotate a Supabase secret in the dashboard, update the development secret store, restart server/worker processes, verify hosted contracts, and revoke the old key. For `MCP_CREDENTIAL_KEY_BASE64`, stop MCP writes, decrypt credentials with the old key in an audited one-off server process, re-encrypt with a newly generated 32-byte key, update the secret store, restart, verify discovery/tool tests, and securely discard the old key. Never commit either value or print plaintext credentials during rotation.
