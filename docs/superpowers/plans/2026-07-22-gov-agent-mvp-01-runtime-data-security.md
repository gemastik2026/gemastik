# Gov-Agent MVP Runtime Data and Security Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menyediakan private, capability-bound runtime persistence untuk warga anonim dengan enkripsi, consent/handoff/case reference minimum, audit metadata tersanitasi, rate limit tanpa raw IP, staged-document cleanup, dan retention yang teruji.

**Architecture:** Browser hanya berbicara ke Next.js server. Server menghasilkan capability acak, menyimpan hash-nya, mengenkripsi payload sensitif dengan AES-256-GCM, lalu mengakses schema `private` melalui RPC `SECURITY DEFINER` yang hanya executable oleh `service_role`. Private tables tidak diekspos dan tidak memiliki policy browser; cleanup dilakukan batch worker dengan Storage API.

**Tech Stack:** Supabase Postgres 17, Supabase Storage, TypeScript 6, Node `crypto`, Supabase JS server client, Vitest, hosted integration tests, dan Supabase CLI 2.109+.

## Global Constraints

- Plan 00 harus selesai sebelum plan ini dimulai.
- Jangan menambahkan schema `private` ke `supabase/config.toml` `api.schemas` atau generated browser-facing types.
- Existing migration memberi `authenticated` schema `USAGE` untuk helper RLS lama; jangan revoke schema-wide. Revoke setiap runtime table/function secara eksplisit dan buktikan dengan test.
- Setiap runtime table memakai `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, object-level revoke, dan tidak memiliki policy browser.
- RPC menggunakan `security definer`, `set search_path = ''`, identifier schema-qualified, explicit argument validation, dan execute hanya untuk `service_role`.
- Service role melewati RLS; narrow RPC dan explicit privilege adalah boundary utama.
- NIK tidak memiliki column, index, cache, event, idempotency metadata, atau log pada platform.
- Case reference tidak menyimpan status, keputusan, timeline, dokumen, atau raw adapter response.
- Generate database types hanya untuk schema `public`; private types ditulis sebagai internal port contract.
- Staged object dihapus melalui Storage API sebelum metadata cleanup dinyatakan complete.
- Gunakan migration baru; jangan edit migration historis.

---

### Task 1: Implement capability, encryption, fingerprint, dan event sanitizer

**Files:**
- Create: `lib/runtime/persistence/types.ts`
- Create: `lib/runtime/persistence/env.ts`
- Create: `lib/runtime/persistence/crypto.ts`
- Create: `lib/runtime/persistence/sanitize.ts`
- Create: `tests/unit/runtime-crypto.test.ts`
- Create: `tests/unit/runtime-event-sanitize.test.ts`

**Interfaces:**

```ts
export type SealedRuntimePayload = {
  ciphertext: Buffer;
  iv: Buffer;
  tag: Buffer;
  keyVersion: number;
};

export function generateSessionCapability(): { token: string; hash: Buffer };
export function hashSessionCapability(token: string): Buffer;
export function sealRuntimePayload(value: unknown, aad: string): SealedRuntimePayload;
export function openRuntimePayload<T>(sealed: SealedRuntimePayload, aad: string, schema: z.ZodType<T>): T;
export function deriveDailyNetworkFingerprint(input: NetworkFingerprintInput, day: string): Buffer;
export function sanitizeRuntimeEvent(input: RuntimeEventInput): SanitizedRuntimeEvent;
```

Environment contract:

- `RUNTIME_ENCRYPTION_KEYS`: JSON object version → base64 32-byte key; highest active version encrypts, older keys decrypt.
- `RUNTIME_CAPABILITY_HMAC_KEY`: base64 32-byte key.
- `RUNTIME_FINGERPRINT_HMAC_KEY`: separate base64 32-byte key.
- `RUNTIME_PUBLIC_HANDLE_HMAC_KEY`: separate base64 32-byte key for short-lived case selection handles; never reuse capability/fingerprint keys.
- `RUNTIME_RETENTION_WORKER_ID`: stable non-secret identifier.

- [ ] **Step 1: Tulis failing crypto/privacy tests**

Cover capability token 32 random bytes base64url, deterministic 32-byte hash without plaintext token, AES round-trip, random IV 12 bytes, tag 16 bytes, ciphertext tamper failure, AAD mismatch failure, wrong key version failure, fingerprint stable within one day/changes next day, sanitizer rejecting forbidden keys recursively, email values, and standalone 16-digit values.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/runtime-crypto.test.ts tests/unit/runtime-event-sanitize.test.ts
```

- [ ] **Step 3: Implement with Node crypto only**

Use `randomBytes`, `createHmac`, `createCipheriv("aes-256-gcm")`, and `timingSafeEqual` where comparing hashes in process. Never log parsed env/key material.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/unit/runtime-crypto.test.ts tests/unit/runtime-event-sanitize.test.ts
npm run typecheck
```

- [ ] **Step 5: Commit**

```bash
git add lib/runtime/persistence/types.ts lib/runtime/persistence/env.ts lib/runtime/persistence/crypto.ts lib/runtime/persistence/sanitize.ts tests/unit/runtime-crypto.test.ts tests/unit/runtime-event-sanitize.test.ts
git commit -m "feat(runtime): add encrypted persistence primitives"
```

### Task 2: Buat private session dan message store

**Files:**
- Create: `supabase/migrations/20260722092000_runtime_private_store.sql`
- Create: `tests/integration/runtime-data-security.test.ts`
- Modify: `tests/unit/schema-contract.test.ts`

**Interfaces:**

Migration membuat enum generic `private.runtime_state` sesuai Plan 00 dan tables:

```text
private.citizen_sessions
  id uuid PK; session_pseudonym uuid UNIQUE; capability_hash bytea UNIQUE (32 bytes)
  state private.runtime_state; language text; revision bigint
  nullable institution_id/active_agent_id/active_version_id/active_skill_id
  optional AES quartet context_ciphertext/context_iv/context_tag/context_key_version
  last_activity_at/expires_at/created_at

private.conversation_messages
  id bigint identity PK; session_id FK ON DELETE CASCADE; role citizen|agent|system
  ciphertext/iv/tag/key_version; created_at
```

Session constraints:

- encryption quartet all-null atau all-present;
- IV 12 bytes, tag 16 bytes;
- expiry tidak lebih dari `last_activity_at + interval '24 hours'`;
- all active agent/version/skill foreign keys use same institution composite references;
- message tidak memiliki plaintext/content JSON.

RPC service-role-only:

```sql
public.create_citizen_session(bytea, text, timestamptz)
  returns table(session_id uuid, session_pseudonym uuid, revision bigint, expires_at timestamptz)

public.load_citizen_session(bytea)
  returns table(/* state + encrypted context fields */)

public.save_citizen_session(
  bytea, bigint, text, text, uuid, uuid, uuid, uuid,
  bytea, bytea, bytea, smallint, timestamptz
) returns bigint

public.append_conversation_message(
  bytea, text, bytea, bytea, bytea, smallint
) returns bigint
```

- [ ] **Step 1: Tulis RED migration/security assertions**

Assert table/schema names, no plaintext content columns, every FK index, expiry/encryption constraints, RLS+force RLS, object revoke, `security definer set search_path = ''`, execute grant only service role, and `private` absent from API schemas.

- [ ] **Step 2: Run unit RED**

```bash
npm test -- tests/unit/schema-contract.test.ts
```

- [ ] **Step 3: Create forward migration**

Set explicit privileges for each table/function:

```sql
alter table private.citizen_sessions enable row level security;
alter table private.citizen_sessions force row level security;
revoke all on table private.citizen_sessions from public, anon, authenticated, service_role;
revoke all on function public.create_citizen_session(bytea, text, timestamptz) from public, anon, authenticated;
grant execute on function public.create_citizen_session(bytea, text, timestamptz) to service_role;
```

Repeat untuk setiap object/signature. Do not grant table access to service role; only function owner operates on private tables.

- [ ] **Step 4: Reset/lint local database**

```bash
npx supabase db reset --local
npx supabase db lint --local --schema public,private --level error --fail-on error
```

Expected: PASS; Plan 00 sudah menghapus broken seed reference.

- [ ] **Step 5: Run hosted/local integration**

Test Data API cannot select private tables; anon/authenticated cannot execute RPC; service-role create/load works; wrong/expired capability returns no row; CAS revision conflict is definite; invalid cross-tenant active IDs fail.

```bash
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/runtime-data-security.test.ts
```

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20260722092000_runtime_private_store.sql tests/integration/runtime-data-security.test.ts tests/unit/schema-contract.test.ts
git commit -m "feat(runtime): add private capability-bound session store"
```

### Task 3: Tambahkan consent, handoff, case reference, event, dan rate limit

**Files:**
- Create: `supabase/migrations/20260722093000_runtime_records.sql`
- Create: `lib/runtime/persistence/supabase-store.ts`
- Create: `tests/unit/runtime-store.test.ts`
- Modify: `tests/integration/runtime-data-security.test.ts`

**Interfaces:**

Tables:

- `private.consent_records`: session pseudonym, destination IDs, purpose, approved field **names**, policy version, accepted/declined, created/expiry max 365 days; append-only.
- `private.context_handoffs`: pseudonym, destination IDs, consent FK, encrypted minimum summary/relevant fields, optional case reference, activity/expiry; no transcript.
- `private.case_references`: platform UUID, pseudonym, destination IDs, encrypted external reference, generic access mode, optional case capability hash, activity/expiry max 365 days.
- `private.runtime_events`: nullable tenant/routing reference IDs, generic event/outcome/capability/correlation/latency/small metadata, expiry max 365 days; append-only. `institution_id` boleh null hanya untuk pre-handoff `routing.*` event dan pada kondisi itu agent/version/skill/case/consent/handoff references wajib null. Setelah destination dipilih, tenant wajib terisi.
- `private.runtime_rate_limits`: fingerprint hash, operation, window start/count/expiry; no IP/lookup value; expiry max 24 hours.

Required indexes: all expiry columns; `(institution_id, created_at desc)` for consent/case/events; `(session_pseudonym, created_at desc)` for consent/handoff/events; `(operation, window_started_at, fingerprint_hash)` for rate limit; exact referencing-side indexes for every FK.

RPC:

```text
record_runtime_consent(...) -> uuid
create_context_handoff(...) -> uuid
create_case_reference(...) -> uuid
load_case_reference(...) -> encrypted external reference + routing IDs
load_public_case_reference(platform_reference uuid) -> encrypted external reference + routing IDs only when access_mode = 'public' and not expired
append_runtime_event(...) -> bigint
consume_runtime_rate_limit(nullable capability_hash, fingerprint_hash, operation, window_seconds, request_limit)
  -> allowed, remaining, retry_after_seconds
```

Null capability is valid only for operation `session.create`; all other operations verify non-expired session. Every write locks/rechecks the capability-bound session. Destination version must be the active published version for the same tenant.

TypeScript port:

```ts
export interface RuntimeStore {
  createSession(input: { language: string; expiresAt?: Date }): Promise<RuntimeSessionHandle>;
  loadSession(capability: string): Promise<RuntimeSession | null>;
  saveSession(capability: string, expectedRevision: number, state: PersistedRuntimeState): Promise<number>;
  appendMessage(capability: string, message: PersistedConversationMessage): Promise<string>;
  recordConsent(capability: string, consent: RuntimeConsentInput): Promise<string>;
  createHandoff(capability: string, handoff: ContextHandoffInput): Promise<string>;
  createCaseReference(capability: string, input: CaseReferenceInput): Promise<string>;
  loadCaseReference(capability: string, platformReference: string, caseCapability?: string): Promise<CaseReferenceRoute | null>;
  loadPublicCaseReference(platformReference: string): Promise<CaseReferenceRoute | null>;
  appendEvent(capability: string, event: SanitizedRuntimeEvent): Promise<string>;
  consumeRateLimit(input: RuntimeRateLimitInput): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }>;
}
```

- [ ] **Step 1: Tulis failing store tests**

Mock RPC arguments exactly. Cover capability hash instead of token, encryption before RPC, decryption/schema validation after RPC, expected revision, sanitizer before append, no official case data in `createCaseReference`, public reference load allowed only for `access_mode: public`, non-public reference requiring session/case proof, and no raw network address in rate limit call.

- [ ] **Step 2: Tulis failing integration tests**

Cover consent/event append-only, rejected update/delete, cross-tenant destination, inactive/non-current version, handoff without transcript, case reference minimal columns, sessionless public-case load, sessionless non-public denial, expired reference denial, recursive forbidden metadata key, email/16-digit pattern rejection, rate N allowed then N+1 denied, and pre-session rate limit.

- [ ] **Step 3: Run RED**

```bash
npm test -- tests/unit/runtime-store.test.ts tests/unit/runtime-event-sanitize.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/runtime-data-security.test.ts
```

- [ ] **Step 4: Implement SQL dan store adapter**

DB metadata validator recursively walks JSON and denies keys matching `nik|email|token|credential|prompt|transcript|document|payload|tool_input|tool_output|lookup_value|error_detail` plus strings matching email or standalone 16 digits.

- [ ] **Step 5: Run GREEN**

```bash
npm test -- tests/unit/runtime-store.test.ts tests/unit/runtime-event-sanitize.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/runtime-data-security.test.ts
npm run typecheck
```

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20260722093000_runtime_records.sql lib/runtime/persistence/supabase-store.ts tests/unit/runtime-store.test.ts tests/integration/runtime-data-security.test.ts
git commit -m "feat(runtime): persist consent handoff case and event metadata"
```

### Task 4: Implement staged document dan retention cleanup

**Files:**
- Create: `supabase/migrations/20260722094000_runtime_retention.sql`
- Create: `scripts/runtime-retention-worker.ts`
- Create: `tests/unit/runtime-retention-worker.test.ts`
- Modify: `tests/integration/runtime-data-security.test.ts`
- Create: `docs/operations/gov-agent-runtime-retention.md`

**Interfaces:**

`private.staged_documents`:

- UUID PK, pseudonym/destination IDs, opaque Storage path, MIME, byte size;
- state `pending|uploaded|acknowledged|cleanup_claimed`;
- lease owner/expiry, created/expiry max one hour;
- no file bytes, lookup identifier, or content.

Private bucket `runtime-staged-documents` has no anon/authenticated policies.

RPC:

```text
register_staged_document(...) -> uuid
acknowledge_staged_document(...) -> boolean
claim_expired_staged_documents(worker_id text, batch_size integer, lease_seconds integer) -> rows
complete_staged_document_cleanup(worker_id text, document_id uuid) -> boolean
cleanup_runtime_records(batch_size integer) -> jsonb counts
```

Cleanup policy:

- session/message/context 24h;
- handoff linked case max 30d;
- consent/case/event max 365d;
- rate limit max 24h;
- staged document immediate after adapter acknowledgment atau max 1h.

- [ ] **Step 1: Tulis worker RED tests**

Cover small-batch claim, lease ownership, Storage removal before metadata completion, Storage failure retains retryable metadata, acknowledgment triggers immediate claim, expired object cleanup, and idempotent rerun.

- [ ] **Step 2: Tulis retention integration RED tests**

Use test-only timestamps through SQL fixtures/clock-safe helpers; prove all TTL ceilings, ordinary delete blocked by append-only trigger, authorized cleanup allowed only inside transaction-local guard, and batch does not lock entire table.

- [ ] **Step 3: Run RED**

```bash
npm test -- tests/unit/runtime-retention-worker.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/runtime-data-security.test.ts
```

- [ ] **Step 4: Implement forward migration dan worker**

Use `FOR UPDATE SKIP LOCKED`, bounded `batch_size`, short transactions, and deterministic lock order. Worker deletes object through Storage API, then calls completion RPC. Do not delete `storage.objects` directly with SQL.

- [ ] **Step 5: Add runbook**

Document required env, one-shot invocation, expected JSON counts, retry/lease recovery, manual verification, incident stop, and how to confirm no expired blob remains.

- [ ] **Step 6: Run GREEN**

```bash
npm test -- tests/unit/runtime-retention-worker.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/runtime-data-security.test.ts
npx supabase db lint --local --schema public,private --level error --fail-on error
```

- [ ] **Step 7: Commit**

```bash
git add supabase/migrations/20260722094000_runtime_retention.sql scripts/runtime-retention-worker.ts tests/unit/runtime-retention-worker.test.ts tests/integration/runtime-data-security.test.ts docs/operations/gov-agent-runtime-retention.md
git commit -m "feat(runtime): enforce retention and staged cleanup"
```

### Task 5: Coordinator join untuk env, scripts, dan generated types

**Execution boundary:** Koordinator saja setelah seluruh migration Plan 00/01/05 stabil.

**Files:**
- Modify: `lib/supabase/database.types.ts`
- Modify: `package.json`
- Modify: `package-lock.json` only if script tooling changes; no new dependency expected
- Modify: `.env.example`
- Modify: `tests/integration/migration-contract.test.ts`
- Modify: `tests/integration/security-boundaries.test.ts`

- [ ] **Step 1: Add worker script**

```json
"worker:runtime-retention": "tsx --env-file-if-exists=.env.local scripts/runtime-retention-worker.ts"
```

- [ ] **Step 2: Document env without values**

Add encryption keyring, capability HMAC key, fingerprint HMAC key, public-handle HMAC key, and worker ID descriptions. Never add generated secrets.

- [ ] **Step 3: Regenerate public types only**

```bash
npx supabase gen types typescript --local --schema public > /tmp/gov-agent-database.types.ts
```

Inspect diff, then replace `lib/supabase/database.types.ts` through the repository-approved generation workflow. Do not generate `private` schema types.

- [ ] **Step 4: Run local advisors and gate**

```bash
npx supabase db reset --local
npx supabase db lint --local --schema public,private --level error --fail-on error
npx supabase db advisors --local --type all --level warn --fail-on error
npm run typecheck
npm run lint
npm test
npm run build
```

- [ ] **Step 5: Apply/verify confirmed hosted development target**

```bash
npx supabase db push --linked --dry-run
npx supabase db push --linked
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration
npx supabase db advisors --linked --type all --level warn --fail-on error
```

Do not run hosted mutations until project metadata confirms non-production target.

- [ ] **Step 6: Commit**

```bash
git add lib/supabase/database.types.ts package.json package-lock.json .env.example tests/integration/migration-contract.test.ts tests/integration/security-boundaries.test.ts
git commit -m "test(runtime): verify hosted privacy and retention boundaries"
```
