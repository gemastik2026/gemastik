# Tailscale AI-Plane Connectivity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the aggregate runtime's Cloudflare Access and SSH tunnel credentials with private, least-privilege Tailscale connectivity while keeping the `ai-plane-tunnel` service name and all three application-facing endpoints unchanged.

**Architecture:** The AI server gets a separate, host-networked Tailscale Compose project under `~/gemastik-tailscale/`; its userspace daemon applies a non-secret raw-TCP Serve configuration to the three loopback-bound AI services. The aggregate stack replaces both old transport services with one digest-pinned Tailscale egress-proxy container named `ai-plane-tunnel`, using each collaborator's own untagged Tailscale identity in a named volume and forwarding ordinary Docker-network traffic to the shared AI-server FQDN.

**Tech Stack:** Docker Compose, official Tailscale container image, Tailscale raw-TCP Serve and Grants, Bash, Bats, Node.js YAML contract tests, Vitest, `jq`, existing SSH-only operator deployment path.

## Global Constraints

- Preserve the application-facing endpoints exactly: `http://ai-plane-tunnel:19621`, `http://ai-plane-tunnel:3002`, and `http://ai-plane-tunnel:11434`.
- The AI server Tailscale container uses host networking and `tailscaled --tun=userspace-networking`.
- The AI server receives no `/dev/net/tun`, `NET_ADMIN`, privileged mode, or host firewall changes.
- The AI server uses no Funnel configuration and keeps LightRAG and Firecrawl bound to loopback.
- The AI-server Serve mappings are exactly TCP `19621 -> 127.0.0.1:9621`, TCP `3002 -> 127.0.0.1:3002`, and TCP `11434 -> 127.0.0.1:11434`.
- The aggregate `ai-plane-tunnel` sets `TS_AUTH_ONCE=true`, `TS_USERSPACE=false`, and `TS_TAILNET_TARGET_FQDN` to the shared AI-server Tailscale FQDN.
- The aggregate Tailscale container receives only `NET_ADMIN` plus `/dev/net/tun`, publishes no host ports, and advertises no routes, exit-node capability, SSH, Serve, or Funnel service.
- The local node is an untagged, user-owned device authenticated interactively; no repository-owned OAuth credential, auth key, Cloudflare credential, Cloudflare Access state, SSH private key, or known-hosts mount is part of the aggregate flow.
- Pin the official image in both Compose files to the concrete multi-architecture reference `tailscale/tailscale:v1.96.5@sha256:dbeff02d2337344b351afac203427218c4d0a06c43fc10a865184063498472a6`; if implementation deliberately re-resolves a newer release, update both files and the contract evidence with another full immutable reference, never `latest` or `stable`.
- Retain the operator's existing `ssh ai-server` configuration for deployment and emergency administration; it remains outside the aggregate runtime and is not distributed to collaborators.
- Keep LightRAG's existing service token and signing protections mandatory at the application layer.
- Preserve persistent Tailscale state during rollback; deleting state is a separate explicit destructive operation.
- Use `apply_patch` for repository edits, run the smallest relevant failing test before implementation changes, and never print authentication material or state-volume contents.

---

## Repository Map

| Path | Action | Responsibility |
|---|---|---|
| `systems/platform/tailscale/server/compose.yml` | Create | Standalone AI-server Tailscale Compose template copied to `~/gemastik-tailscale/compose.yml`. |
| `systems/platform/tailscale/server/config/serve.json` | Create | Non-secret raw-TCP Serve configuration for the three loopback AI services. |
| `scripts/ai-plane-tailscale` | Create | Operator-only remote synchronizer and lifecycle wrapper. |
| `scripts/tailscale-bootstrap` | Create | Collaborator-local, idempotent browser-login bootstrap. |
| `systems/platform/compose.yml` | Modify | Replace Cloudflare/SSH services with the local Tailscale egress proxy. |
| `.env.example`, `systems/platform/.env.example` | Modify | Replace old transport variables with required `AI_SERVER_TAILSCALE_FQDN`. |
| `systems/platform/tests/tunnel-compose.test.mjs` | Modify | Keep the stable contract filename; assert Tailscale semantics and unchanged URLs. |
| `systems/platform/tests/tailscale-server-compose.test.mjs` | Create | Assert server networking, Serve mappings, state paths, and privilege bounds. |
| `scripts/verify-lightrag-cutover.mjs` | Modify | Reject old transport and require the Tailscale aggregate contract. |
| `scripts/verify-firecrawl-migration`, `scripts/tests/verify-firecrawl-migration.bats` | Modify | Verify Firecrawl over Tailscale and use direct operator SSH only for server evidence. |
| `systems/platform/web/lib/env.ts`, `systems/platform/web/lib/ai/health.ts`, `systems/platform/web/lib/health/service.ts` | Modify | Update transport-facing validation and safe health copy without changing URLs/status contracts. |
| `systems/platform/web/tests/unit/env.test.ts`, `systems/platform/web/tests/unit/health-service.test.ts` | Modify | Lock transport copy and metadata-safe health projection. |
| `README.md`, `systems/platform/README.md`, `docs/operations/monorepo-compose.md`, `docs/operations/lightrag-ai-plane.md`, `docs/operations/firecrawl-admin-scraping.md`, `docs/operations/agent-management-local.md` | Modify | Document owner setup, sharing/Grant, bootstrap, fail-closed behavior, and rollback. |
| `docs/quality/tailscale-ai-plane-connectivity-acceptance.md` | Create | Record deployment, network, security, and rollback evidence. |
| `systems/platform/tunnel/Dockerfile`, `systems/platform/tunnel/entrypoint.sh`, `systems/platform/tunnel/known_hosts` | Delete | Remove the obsolete SSH tunnel image and embedded host keys. |
| `scripts/ai-server-connection`, `scripts/tests/ai-server-connection.bats` | Delete | Remove the obsolete collaborator SSH/Cloudflare bundle generator. |

The server and aggregate halves stay in one plan because they are coupled by the shared FQDN, exact port map, and health contract. The existing local-development `systems/platform/web/scripts/fullstack` SSH Ollama helper remains outside this aggregate-runtime scope; `scripts/ai-plane-release` and the operator's local SSH configuration remain unchanged.

## Interfaces

```text
scripts/ai-plane-tailscale install|status|logs|stop
  AI_SERVER_SSH_CONFIG      optional operator SSH config path
  AI_SERVER_TAILSCALE_ROOT  optional remote root, default ~/gemastik-tailscale

scripts/tailscale-bootstrap
  --compose-file PATH       default compose.yml
  --env-file PATH           default .env
  exit 0                    already authenticated or login URL printed
  exit 64                   missing local configuration or login URL timeout

Serve TCP map
  19621 -> 127.0.0.1:9621
  3002  -> 127.0.0.1:3002
  11434 -> 127.0.0.1:11434
```

---

### Task 1: Add failing Compose and Serve contract tests

**Files:**
- Modify: `systems/platform/tests/tunnel-compose.test.mjs`
- Create: `systems/platform/tests/tailscale-server-compose.test.mjs`

**Interfaces:**
- Consumes: the existing YAML parser and platform Compose file.
- Produces: executable contracts for the local `ai-plane-tunnel` and standalone server template.

- [ ] **Step 1: Replace the Cloudflare assertions in the aggregate contract**

Assert the existing service set and URLs, then add these checks:

```js
const pinned = /^tailscale\/tailscale:v\d+\.\d+\.\d+@sha256:[a-f0-9]{64}$/;
const tunnel = compose.services["ai-plane-tunnel"];
assert.match(tunnel.image, pinned);
assert.deepEqual(tunnel.ports ?? [], []);
assert.deepEqual(tunnel.cap_drop, ["ALL"]);
assert.deepEqual(tunnel.cap_add, ["NET_ADMIN"]);
assert.deepEqual(tunnel.devices, ["/dev/net/tun:/dev/net/tun"]);
assert.deepEqual(tunnel.volumes, ["ai_plane_tailscale_state:/var/lib/tailscale"]);
assert.equal(tunnel.environment.TS_AUTH_ONCE, "true");
assert.equal(tunnel.environment.TS_USERSPACE, "false");
assert.equal(tunnel.environment.TS_TAILNET_TARGET_FQDN,
  "${AI_SERVER_TAILSCALE_FQDN:?AI_SERVER_TAILSCALE_FQDN required}");
assert.equal("TS_AUTHKEY" in tunnel.environment, false);
assert.equal("ai-cloudflare-access" in compose.services, false);
assert.doesNotMatch(JSON.stringify(compose), /cloudflared|known_hosts|\/run\/ai-server/i);
const health = JSON.stringify(tunnel.healthcheck?.test ?? []);
assert.match(health, /tailscale ip/);
assert.match(health, /19621/);
```

- [ ] **Step 2: Add the standalone server contract**

Create `systems/platform/tests/tailscale-server-compose.test.mjs` and assert the server service has `network_mode: "host"`, `restart: "unless-stopped"`, no `ports`, no `cap_add`, no `devices`, no `privileged`, `TS_USERSPACE: "true"`, `TS_AUTH_ONCE: "true"`, `TS_STATE_DIR: "/var/lib/tailscale"`, and `TS_SERVE_CONFIG: "/config/serve.json"`. Assert its image matches the pinned regex and its Compose `name` is `gemastik-tailscale`.

Parse `config/serve.json` and require exactly:

```js
assert.deepEqual(serve, {
  TCP: {
    "19621": { TCPForward: "127.0.0.1:9621" },
    "3002": { TCPForward: "127.0.0.1:3002" },
    "11434": { TCPForward: "127.0.0.1:11434" },
  },
});
assert.equal("AllowFunnel" in serve, false);
```

- [ ] **Step 3: Run the new tests and verify the current transport fails them**

Run:

```bash
node --test systems/platform/tests/tunnel-compose.test.mjs systems/platform/tests/tailscale-server-compose.test.mjs
```

Expected: FAIL because the repository still defines `ai-cloudflare-access`, builds the SSH tunnel from `systems/platform/tunnel`, and has no standalone Tailscale template.

- [ ] **Step 4: Commit the failing contracts**

```bash
git add systems/platform/tests/tunnel-compose.test.mjs systems/platform/tests/tailscale-server-compose.test.mjs
git commit -m "test: define Tailscale AI-plane connectivity contracts"
```

### Task 2: Add the standalone AI-server project and operator synchronizer

**Files:**
- Create: `systems/platform/tailscale/server/compose.yml`
- Create: `systems/platform/tailscale/server/config/serve.json`
- Create: `scripts/ai-plane-tailscale`
- Create: `scripts/tests/ai-plane-tailscale.bats`

**Interfaces:**
- Consumes: existing operator-only `ssh ai-server` configuration via `AI_SERVER_SSH_CONFIG`.
- Produces: `~/gemastik-tailscale/compose.yml`, `~/gemastik-tailscale/config/serve.json`, and untouched `~/gemastik-tailscale/state/`.

- [ ] **Step 1: Resolve one official immutable image reference**

Verify the concrete stable Tailscale release selected for this plan and inspect its multi-architecture manifest:

```bash
TAILSCALE_VERSION=v1.96.5
docker buildx imagetools inspect "tailscale/tailscale:${TAILSCALE_VERSION}"
```

Use the verified multi-architecture index reference `tailscale/tailscale:v1.96.5@sha256:dbeff02d2337344b351afac203427218c4d0a06c43fc10a865184063498472a6` in both Compose files. Re-run the inspection immediately before implementation and, if a newer concrete release is selected, replace the reference everywhere with its full 64-character index digest; do not use `latest`, `stable`, or an unpinned tag.

- [ ] **Step 2: Write the server Compose project**

Create `systems/platform/tailscale/server/compose.yml` with `name: gemastik-tailscale` and one `tailscale` service using the resolved image, `network_mode: host`, `restart: unless-stopped`, no host ports/capabilities/devices/privileged mode, and these fields:

```yaml
name: gemastik-tailscale
services:
  tailscale:
    image: "tailscale/tailscale:v1.96.5@sha256:dbeff02d2337344b351afac203427218c4d0a06c43fc10a865184063498472a6"
    network_mode: host
    restart: unless-stopped
    environment:
      TS_AUTH_ONCE: "true"
      TS_USERSPACE: "true"
      TS_STATE_DIR: /var/lib/tailscale
      TS_SERVE_CONFIG: /config/serve.json
      TS_HOSTNAME: gemastik-ai-server
    volumes:
      - ./state:/var/lib/tailscale
      - ./config:/config:ro
    healthcheck:
      test: ["CMD-SHELL", "test -n \"$(tailscale ip -4)\" && tailscale status --json >/dev/null"]
      interval: 30s
      timeout: 5s
      retries: 5
```

Do not set `TS_AUTHKEY`, `TS_EXTRA_ARGS`, `TS_ROUTES`, `--ssh`, exit-node flags, or any Funnel setting. Do not add a host healthcheck port.

- [ ] **Step 3: Write the exact raw-TCP Serve configuration**

Create `systems/platform/tailscale/server/config/serve.json` with only:

```json
{
  "TCP": {
    "19621": { "TCPForward": "127.0.0.1:9621" },
    "3002": { "TCPForward": "127.0.0.1:3002" },
    "11434": { "TCPForward": "127.0.0.1:11434" }
  }
}
```

Do not add `AllowFunnel`, `Web`, `Services`, or a fourth mapping. Mount the containing directory because the Tailscale container watches the Serve file.

- [ ] **Step 4: Implement `scripts/ai-plane-tailscale`**

Implement `install`, `status`, `logs`, and `stop`. Use `SSH_CONFIG="${AI_SERVER_SSH_CONFIG:-$HOME/.ssh/config}"` and `REMOTE_ROOT="${AI_SERVER_TAILSCALE_ROOT:-~/gemastik-tailscale}"`; validate the remote-root string before shell interpolation. `install` must create `config` and `state`, copy only the two tracked files, run remote `docker compose ... config -q`, then `docker compose ... up -d`. `stop` must stop the service without `down -v`, state deletion, or release-directory access.

The copy/start commands must be equivalent to:

```bash
ssh -F "$SSH_CONFIG" ai-server "umask 077; mkdir -p ${REMOTE_ROOT}/config ${REMOTE_ROOT}/state"
scp -F "$SSH_CONFIG" systems/platform/tailscale/server/compose.yml "ai-server:${REMOTE_ROOT}/compose.yml"
scp -F "$SSH_CONFIG" systems/platform/tailscale/server/config/serve.json "ai-server:${REMOTE_ROOT}/config/serve.json"
ssh -F "$SSH_CONFIG" ai-server "docker compose -f ${REMOTE_ROOT}/compose.yml config -q"
ssh -F "$SSH_CONFIG" ai-server "docker compose -f ${REMOTE_ROOT}/compose.yml up -d"
```

- [ ] **Step 5: Test the operator boundary and run the server contracts**

In `scripts/tests/ai-plane-tailscale.bats`, stub `ssh`/`scp`, assert the command log contains the remote Compose/config paths and `up -d`, contains neither `TS_AUTHKEY`, `CLOUDFLARE`, `known_hosts`, nor `identity`, and assert `stop` never emits `down -v`.

Run:

```bash
node --test systems/platform/tests/tailscale-server-compose.test.mjs
bats scripts/tests/ai-plane-tailscale.bats
```

- [ ] **Step 6: Commit the standalone project**

```bash
git add systems/platform/tailscale/server scripts/ai-plane-tailscale scripts/tests/ai-plane-tailscale.bats
git commit -m "feat: add standalone AI-server Tailscale project"
```

### Task 3: Replace aggregate Cloudflare/SSH transport with Tailscale egress

**Files:**
- Modify: `systems/platform/compose.yml`
- Modify: `.env.example`
- Modify: `systems/platform/.env.example`
- Modify: `systems/platform/tests/tunnel-compose.test.mjs`

**Interfaces:**
- Consumes: the server's three Serve ports and required `AI_SERVER_TAILSCALE_FQDN`.
- Produces: `ai-plane-tunnel` on `gemastik_default`, with named state volume `ai_plane_tailscale_state` and unchanged application URLs.

- [ ] **Step 1: Replace the old platform services**

Delete `ai-cloudflare-access` and the SSH `build: tunnel` service. Define one `ai-plane-tunnel` service using the exact same concrete image reference as the server project:

```yaml
ai-plane-tunnel:
  image: "tailscale/tailscale:v1.96.5@sha256:dbeff02d2337344b351afac203427218c4d0a06c43fc10a865184063498472a6"
  restart: unless-stopped
  environment:
    TS_AUTH_ONCE: "true"
    TS_USERSPACE: "false"
    TS_STATE_DIR: /var/lib/tailscale
    TS_TAILNET_TARGET_FQDN: ${AI_SERVER_TAILSCALE_FQDN:?AI_SERVER_TAILSCALE_FQDN required}
    TS_ACCEPT_DNS: "true"
    TS_HOSTNAME: ${TS_LOCAL_HOSTNAME:-gemastik-platform-tunnel}
  cap_drop: ["ALL"]
  cap_add: ["NET_ADMIN"]
  devices:
    - /dev/net/tun:/dev/net/tun
  security_opt: ["no-new-privileges:true"]
  volumes:
    - ai_plane_tailscale_state:/var/lib/tailscale
  networks: [default]
  healthcheck:
    test: ["CMD-SHELL", "test -n \"$(tailscale ip -4)\" && wget -q -O /dev/null http://127.0.0.1:19621/health"]
    interval: 10s
    timeout: 5s
    retries: 12

volumes:
  ai_plane_tailscale_state:
    name: ${AI_PLANE_TAILSCALE_STATE_VOLUME:-gemastik_ai_plane_tailscale_state}
```

Use the exact same concrete image reference as the standalone server. Do not add `TS_AUTHKEY`, `TS_ROUTES`, `TS_EXTRA_ARGS`, `--ssh`, exit-node flags, Serve/Funnel config, `ports`, or host bind mounts. Keep every existing `depends_on: ai-plane-tunnel: { condition: service_healthy }` unchanged.

- [ ] **Step 2: Replace the environment examples**

Remove `AI_SERVER_CLOUDFLARE_ACCESS_DIR`, `AI_SERVER_IDENTITY_FILE`, `AI_SERVER_KNOWN_HOSTS_FILE`, `AI_SERVER_SSH_USER`, and aggregate `AI_SERVER_HOSTNAME` transport values from both examples. Add:

```dotenv
# Shared AI-server Tailscale FQDN; the owner obtains this after server login.
AI_SERVER_TAILSCALE_FQDN=replace-with-shared-ai-server.ts.net
```

Leave `LIGHTRAG_ADAPTER_URL`, `FIRECRAWL_BASE_URL`, `OLLAMA_BASE_URL`, all LightRAG secrets, `PLATFORM_UID`, and `PLATFORM_GID` unchanged.

- [ ] **Step 3: Render and run the aggregate contract**

Run:

```bash
docker compose -f systems/platform/compose.yml --env-file systems/platform/.env.example config -q
docker compose -f compose.yml --env-file .env.example config -q
node --test systems/platform/tests/tunnel-compose.test.mjs
```

Expected: PASS; no Cloudflare service, SSH mount, or Tailscale host port is rendered, and the service remains on external `gemastik_default`.

- [ ] **Step 4: Commit the aggregate cutover**

```bash
git add systems/platform/compose.yml .env.example systems/platform/.env.example systems/platform/tests/tunnel-compose.test.mjs
git commit -m "feat: replace aggregate AI tunnel with Tailscale egress"
```

### Task 4: Add collaborator bootstrap and remove obsolete credential distribution

**Files:**
- Create: `scripts/tailscale-bootstrap`
- Create: `scripts/tests/tailscale-bootstrap.bats`
- Delete: `systems/platform/tunnel/Dockerfile`
- Delete: `systems/platform/tunnel/entrypoint.sh`
- Delete: `systems/platform/tunnel/known_hosts`
- Delete: `scripts/ai-server-connection`
- Delete: `scripts/tests/ai-server-connection.bats`

**Interfaces:**
- Consumes: a Compose file, `AI_SERVER_TAILSCALE_FQDN`, and the named state volume.
- Produces: a browser login URL on first run, an idempotent authenticated result on later runs, and no auth-key/Cloudflare/SSH credential flow.

- [ ] **Step 1: Write failing bootstrap tests**

Create Bats cases for first-run URL discovery, already-authenticated state, missing env file, and URL timeout. The first-run case must assert only `up -d ai-plane-tunnel` is issued and output contains no `TS_AUTHKEY`, `tskey-`, `CLOUDFLARE`, `known_hosts`, or `identity`.

```bash
@test "prints the interactive login URL" {
  export TAILSCALE_FAKE_AUTHENTICATED=false
  export TAILSCALE_FAKE_LOGIN_URL='https://login.tailscale.com/a/test-login'
  run "$BATS_TEST_DIRNAME/../tailscale-bootstrap" --compose-file compose.yml --env-file "$BATS_TEST_TMPDIR/.env"
  [ "$status" -eq 0 ]
  [[ "$output" == *"https://login.tailscale.com/a/test-login"* ]]
  ! grep -Eqi 'TS_AUTHKEY|tskey-|CLOUDFLARE|known_hosts|identity' "$output" "$TAILSCALE_BOOTSTRAP_LOG"
  grep -q 'up -d ai-plane-tunnel' "$TAILSCALE_BOOTSTRAP_LOG"
}

@test "does not remove the state volume when already authenticated" {
  export TAILSCALE_FAKE_AUTHENTICATED=true
  run "$BATS_TEST_DIRNAME/../tailscale-bootstrap" --compose-file compose.yml --env-file "$BATS_TEST_TMPDIR/.env"
  [ "$status" -eq 0 ]
  [[ "$output" == *"already authenticated"* ]]
  ! grep -q 'down -v\|volume rm' "$TAILSCALE_BOOTSTRAP_LOG"
}
```

- [ ] **Step 2: Run the bootstrap tests and confirm the helper is absent**

Run `bats scripts/tests/tailscale-bootstrap.bats`; expected result is FAIL before the helper is implemented.

- [ ] **Step 3: Implement the idempotent helper**

Implement `scripts/tailscale-bootstrap` with `set -euo pipefail`, defaults `compose.yml`/`.env`, exit-64 configuration errors, and this flow:

```bash
docker compose -f "$compose_file" --env-file "$env_file" up -d ai-plane-tunnel
if docker compose -f "$compose_file" --env-file "$env_file" exec -T ai-plane-tunnel tailscale ip -4 >/dev/null 2>&1; then
  echo "ai-plane-tunnel already authenticated; state volume retained"
  exit 0
fi
for _ in $(seq 1 30); do
  logs="$(docker compose -f "$compose_file" --env-file "$env_file" logs --no-color --tail=100 ai-plane-tunnel 2>/dev/null || true)"
  login_url="$(printf '%s\n' "$logs" | sed -nE 's#.*(https://login\.tailscale\.com/[A-Za-z0-9/_-]+).*#\1#p' | tail -n 1)"
  if [ -n "$login_url" ]; then
    printf 'Open this Tailscale browser URL once, then rerun this command: %s\n' "$login_url"
    exit 0
  fi
  sleep 1
done
printf '%s\n' 'Tailscale login URL was not emitted; inspect ai-plane-tunnel logs.' >&2
exit 64
```

Do not call `docker compose config`, invoke `tailscale up --auth-key`, or print the full environment. The official container's interactive login owns the browser URL; the named volume owns the identity.

- [ ] **Step 4: Remove obsolete aggregate credential artifacts**

Delete the old tunnel files and collaborator connection-bundle helper. Verify:

```bash
rg -n -i 'cloudflared|ai-cloudflare-access|/run/ai-server|known_hosts|AI_SERVER_IDENTITY_FILE|AI_SERVER_SSH_USER' systems/platform/compose.yml systems/platform/tunnel scripts .env.example systems/platform/.env.example
```

Expected: no matches. Do not remove the local-development SSH helper or operator release path named in the Repository Map.

- [ ] **Step 5: Run tests and commit**

```bash
bats scripts/tests/tailscale-bootstrap.bats
node --test systems/platform/tests/tunnel-compose.test.mjs systems/platform/tests/tailscale-server-compose.test.mjs
git add scripts/tailscale-bootstrap scripts/tests/tailscale-bootstrap.bats
git rm systems/platform/tunnel/Dockerfile systems/platform/tunnel/entrypoint.sh systems/platform/tunnel/known_hosts scripts/ai-server-connection scripts/tests/ai-server-connection.bats
git commit -m "feat: add per-user Tailscale bootstrap"
```

### Task 5: Update static validators and transport-facing runtime copy

**Files:**
- Modify: `scripts/verify-lightrag-cutover.mjs`
- Modify: `systems/platform/web/lib/env.ts`
- Modify: `systems/platform/web/lib/ai/health.ts`
- Modify: `systems/platform/web/lib/health/service.ts`
- Modify: `systems/platform/web/tests/unit/env.test.ts`
- Modify: `systems/platform/web/tests/unit/health-service.test.ts`
- Modify: `systems/platform/web/tests/unit/llamaindex-cutover.test.ts` only if the verifier fixture needs the new contract

**Interfaces:**
- Consumes: unchanged internal hostnames and ports; `ai-plane-tunnel` remains the only allowed runtime host.
- Produces: Tailscale-specific static verification and safe copy; no new application/network behavior.

- [ ] **Step 1: Replace the old static verifier requirement**

In `checkComposePlatform()` require a digest-pinned `tailscale/tailscale` image, `TS_TAILNET_TARGET_FQDN`, `TS_USERSPACE`, `NET_ADMIN`, `/dev/net/tun`, and `ai_plane_tailscale_state`. Reject `ai-cloudflare-access`, `cloudflared`, `AI_SERVER_SSH_USER`, `AI_SERVER_IDENTITY_FILE`, `AI_SERVER_KNOWN_HOSTS_FILE`, and `/run/ai-server`.

Use checks equivalent to:

```js
if (!/tailscale\/tailscale:v\d+\.\d+\.\d+@sha256:[a-f0-9]{64}/.test(platform)) {
  errorMessages.push("Platform compose must use a digest-pinned official Tailscale image");
}
for (const forbidden of ["ai-cloudflare-access", "cloudflared", "AI_SERVER_SSH_USER", "AI_SERVER_IDENTITY_FILE", "AI_SERVER_KNOWN_HOSTS_FILE", "/run/ai-server"]) {
  if (platform.includes(forbidden)) errorMessages.push(`Forbidden aggregate transport artifact: ${forbidden}`);
}
for (const required of ["TS_TAILNET_TARGET_FQDN", "TS_USERSPACE", "NET_ADMIN", "/dev/net/tun", "ai_plane_tailscale_state"]) {
  if (!platform.includes(required)) errorMessages.push(`Platform compose missing Tailscale contract: ${required}`);
}
```

- [ ] **Step 2: Update transport copy without changing status or URL contracts**

Keep the predicates in `systems/platform/web/lib/env.ts` unchanged and change only the messages to:

```ts
"LIGHTRAG_ADAPTER_URL must use the internal Tailscale egress proxy"
"FIRECRAWL_BASE_URL must use the private Tailscale AI-plane egress proxy"
```

In `systems/platform/web/lib/ai/health.ts`, change the unavailable message to `Tailscale AI-plane Ollama tidak tersedia di ${url.hostname}:${port}` while retaining `status: "tunnel_unavailable"`. In `systems/platform/web/lib/health/service.ts`, project that status as `Tailscale AI tidak tersedia.` without endpoint, credential, or exception details.

- [ ] **Step 3: Add focused Vitest assertions**

Update `env.test.ts` to keep accepting `http://ai-plane-tunnel:19621` and `http://ai-plane-tunnel:3002`, reject public hosts, and assert the new error wording. Extend `health-service.test.ts`'s safe projection coverage with:

```ts
const serialized = JSON.stringify(await service(actor));
expect(serialized).toContain("Tailscale AI");
expect(serialized).not.toMatch(/endpoint|credential|token|content|prompt|input|response/i);
```

- [ ] **Step 4: Run targeted verification and commit**

```bash
node scripts/verify-lightrag-cutover.mjs
npm test --workspace @gemastik/platform-web -- tests/unit/env.test.ts tests/unit/health-service.test.ts tests/unit/llamaindex-cutover.test.ts
git add scripts/verify-lightrag-cutover.mjs systems/platform/web/lib/env.ts systems/platform/web/lib/ai/health.ts systems/platform/web/lib/health/service.ts systems/platform/web/tests/unit/env.test.ts systems/platform/web/tests/unit/health-service.test.ts systems/platform/web/tests/unit/llamaindex-cutover.test.ts
git commit -m "refactor: describe AI transport as Tailscale egress"
```

Expected: `LIGHTRAG_CUTOVER_OK` and all selected Vitest tests pass.

### Task 6: Update runtime verification and security checks

**Files:**
- Modify: `scripts/verify-firecrawl-migration`
- Modify: `scripts/tests/verify-firecrawl-migration.bats`

**Interfaces:**
- Consumes: `AI_SERVER_SSH_CONFIG`, `AI_SERVER_PUBLIC_ADDRESS`, and `AI_SERVER_TAILSCALE_FQDN`.
- Produces: server Serve/status evidence, loopback/public-binding checks, and Firecrawl smoke through `http://ai-plane-tunnel:3002`; no SSH execution inside `ai-plane-tunnel`.

- [ ] **Step 1: Add failing Tailscale evidence fixtures to Bats**

Extend the existing SSH stub with JSON for `tailscale status --json` and `tailscale serve status --json`. The Serve fixture must contain exactly:

```json
{"TCP":{"19621":{"TCPForward":"127.0.0.1:9621"},"3002":{"TCPForward":"127.0.0.1:3002"},"11434":{"TCPForward":"127.0.0.1:11434"}}}
```

Remove the old stub branches for `docker compose exec -T ai-plane-tunnel ssh`; add assertions for `TAILSCALE_NODE_AUTHENTICATED`, `SERVE_PORTS_EXACT`, and `NO_FUNNEL_CONFIG`.

- [ ] **Step 2: Query server state through owner SSH only**

Replace tunnel-internal SSH evidence collection with:

```bash
ssh -F "$SSH_CONFIG" ai-server "docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale status --json" > "$EVIDENCE_DIR/tailscale-status.json"
ssh -F "$SSH_CONFIG" ai-server "docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale serve status --json" > "$EVIDENCE_DIR/tailscale-serve.json"
```

Use `jq -e` to require the three TCP keys/targets, no `AllowFunnel`, and an authenticated untagged self node. Never save state contents or login material.

- [ ] **Step 3: Add binding and public exposure gates**

Require operator `ss -ltn` output to show `127.0.0.1:9621` and `127.0.0.1:3002`, reject wide binds for those ports, and require public `9621`/`3002` probes to fail. Probe `11434` as the pre-existing Ollama exception; if reachable publicly, emit `PUBLIC_OLLAMA_BIND_REQUIRES_HOST_FIREWALL_REVIEW`, fail verification, and do not change the firewall.

- [ ] **Step 4: Preserve application smoke and inspect metadata**

Keep Firecrawl fetch, JavaScript marker, blocklist, and `ai-plane-tunnel:3002` tests. Add a `docker inspect ai-plane-tunnel` environment check that rejects `TS_AUTHKEY`, `TS_CLIENT_SECRET`, `TS_ID_TOKEN`, Cloudflare, SSH identity, and known-hosts values. Keep LightRAG token/signature checks mandatory.

- [ ] **Step 5: Record the collaborator port-22 denial**

Document a manual probe from a collaborator device after share acceptance:

```bash
nc -z -w 3 "$AI_SERVER_TAILSCALE_FQDN" 22
```

Expected: non-zero. The same device must reach only TCP `19621`, `3002`, and `11434`; the Grant must not use `*`, `22`, a tag, subnet route, exit-node permission, SSH, or Funnel.

- [ ] **Step 6: Run Bats and commit**

```bash
bats scripts/tests/verify-firecrawl-migration.bats
git add scripts/verify-firecrawl-migration scripts/tests/verify-firecrawl-migration.bats
git commit -m "test: verify AI-plane traffic over Tailscale"
```

### Task 7: Rewrite operations documentation and add acceptance evidence

**Files:**
- Modify: `README.md`
- Modify: `systems/platform/README.md`
- Modify: `docs/operations/monorepo-compose.md`
- Modify: `docs/operations/lightrag-ai-plane.md`
- Modify: `docs/operations/firecrawl-admin-scraping.md`
- Modify: `docs/operations/agent-management-local.md`
- Create: `docs/quality/tailscale-ai-plane-connectivity-acceptance.md`
- Modify: `systems/platform/web/tests/project-contract.test.ts` if documentation tokens change

**Interfaces:**
- Consumes: `scripts/ai-plane-tailscale`, `scripts/tailscale-bootstrap`, the unchanged internal URLs, and operator-only `ssh ai-server`.
- Produces: one owner/collaborator runbook with share/Grant, fail-closed recovery, rollback, and evidence rules.

- [ ] **Step 1: Rewrite architecture and ownership language**

Replace aggregate “private SSH tunnel”/Cloudflare descriptions with “private Tailscale egress proxy” and preserve the service URLs. Use this diagram in the relevant architecture docs:

```text
platform services -> ai-plane-tunnel (Tailscale egress proxy)
                 -> shared AI-server Tailscale FQDN
                 -> private Serve TCP 19621/3002/11434
                 -> AI-server loopback 9621/3002/11434
```

State that operator `ssh ai-server` remains only for owner deployment/emergency administration and is not mounted into aggregate containers or distributed to collaborators.

- [ ] **Step 2: Document owner setup**

Add:

```bash
scripts/ai-plane-tailscale install
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml logs -f tailscale'
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale status'
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale serve status --json'
```

Explain: share only this node, Grant the collaborator's actual email only TCP `19621`, `3002`, and `11434`, exclude `22`, and add no tag/subnet/exit-node/SSH/Funnel capability.

- [ ] **Step 3: Document collaborator setup and fail-closed behavior**

Add:

```bash
cp .env.example .env
# Set AI_SERVER_TAILSCALE_FQDN to the shared node's .ts.net FQDN.
scripts/tailscale-bootstrap --compose-file compose.yml --env-file .env
# Complete the printed browser login and accept the machine share.
scripts/tailscale-bootstrap --compose-file compose.yml --env-file .env
docker compose -f compose.yml --env-file .env up -d --wait
```

Explain that absent authentication, a revoked share, or a missing Grant leaves `ai-plane-tunnel` unhealthy with no public/Cloudflare fallback. Restart/recreate may reuse the state volume; rollback must not delete it.

- [ ] **Step 4: Update Firecrawl/aggregate operations**

Replace `docker compose exec ai-plane-tunnel ssh ...` with direct owner `ssh ai-server` for server administration and `curl`/disposable-container checks through `http://ai-plane-tunnel:3002` for application traffic. Use:

```bash
docker compose -f compose.yml --env-file .env restart ai-plane-tunnel
docker compose -f compose.yml --env-file .env ps ai-plane-tunnel
```

Retain local Firecrawl E2E commands. Mark the local `fullstack` Ollama SSH helper as operator-only development behavior outside this aggregate migration.

- [ ] **Step 5: Create `docs/quality/tailscale-ai-plane-connectivity-acceptance.md`**

Add rows for server restart persistence, interactive auth without Compose auth keys, exact Serve/no Funnel, untagged local identity, named-volume persistence, no old mounts/host ports, health gating, all three unchanged smoke URLs, collaborator TCP-22 denial, public 9621/3002 denial, Ollama 11434 review, application credential enforcement, and state-preserving rollback. Record command, expected/observed result, timestamp, and evidence path; never record browser URLs, keys, state contents, or service tokens.

- [ ] **Step 6: Run documentation checks and commit**

```bash
npm test --workspace @gemastik/platform-web -- tests/project-contract.test.ts
rg -n -i 'ai-cloudflare-access|cloudflared|AI_SERVER_CLOUDFLARE|AI_SERVER_IDENTITY_FILE|AI_SERVER_KNOWN_HOSTS_FILE' README.md systems/platform docs/operations .env.example systems/platform/.env.example
git add README.md systems/platform/README.md docs/operations docs/quality/tailscale-ai-plane-connectivity-acceptance.md systems/platform/web/tests/project-contract.test.ts
git commit -m "docs: document Tailscale AI-plane connectivity"
```

Expected: project-contract passes and the `rg` command returns no aggregate-runtime matches; any remaining SSH mention must be explicitly operator-only/local-development.

### Task 8: Run full verification, live acceptance, and handoff

**Files:**
- Verify: all files changed by Tasks 1–7
- Update: `docs/quality/tailscale-ai-plane-connectivity-acceptance.md`

**Interfaces:**
- Consumes: the committed Compose projects, owner SSH path, collaborator Tailscale share/Grant, and the existing application smoke checks.
- Produces: reproducible local test output, live connectivity evidence without secrets, and a state-preserving rollback result.

- [ ] **Step 1: Run repository and focused verification before deployment**

Run the new contracts, Bats suites, static validators, and the repository's existing verification gates:

```bash
node --test systems/platform/tests/*.test.mjs
bats scripts/tests/*.bats
node scripts/verify-lightrag-cutover.mjs
npm run verify
```

Expected: all tests pass; Compose renders with the exact digest, no obsolete Cloudflare/SSH aggregate artifacts remain, and all application-facing URLs are still the three `ai-plane-tunnel` URLs.

- [ ] **Step 2: Deploy the owner-side project and record non-secret evidence**

Run `scripts/ai-plane-tailscale install`, then collect only status/Serve JSON, container health, and listener metadata using the commands documented in `docs/quality/tailscale-ai-plane-connectivity-acceptance.md`. Restart the server Tailscale Compose service and repeat the checks to prove the `~/gemastik-tailscale/state/` identity survives restart. Confirm the node is untagged, has no Funnel configuration, and exposes the exact three raw-TCP mappings.

- [ ] **Step 3: Bootstrap one collaborator identity and verify least privilege**

Run `scripts/tailscale-bootstrap` on a clean collaborator checkout, complete browser login and the owner-approved machine share, then rerun the helper and confirm it reports the retained authenticated state. Verify the named volume persists across aggregate restarts, the local node is user-owned/untagged, TCP `19621`, `3002`, and `11434` reach the intended services, and TCP `22` fails. Confirm missing auth/share/Grant leaves the aggregate unhealthy and does not trigger a public or Cloudflare fallback.

- [ ] **Step 4: Run application and exposure smoke tests**

Run the existing Firecrawl migration verifier and LightRAG cutover verifier. Exercise all three unchanged internal URLs, including LightRAG token/signature enforcement and Ollama's existing application behavior. From an external/public vantage point, confirm `9621` and `3002` are closed; treat any public `11434` reachability as the documented Ollama firewall-review failure and make no automatic firewall change.

- [ ] **Step 5: Exercise rollback without deleting identity state**

If server authentication or Serve configuration fails, stop only the standalone Tailscale project and leave the aggregate and existing operator path untouched. For repository rollback, use the previous known-good Compose revision to restore the prior Cloudflare/SSH services while leaving `ai_plane_tailscale_state` intact; stop the standalone Tailscale project independently. Confirm no `down -v`, volume removal, state-directory deletion, or credential regeneration occurs. Restore the Tailscale Compose revision, rerun the health/bootstrap checks, and record whether the same authenticated identity reconnects without a new browser login.

- [ ] **Step 6: Complete acceptance record and final repository review**

Fill the acceptance document with command, expected result, observed result, timestamp, and redacted evidence path for every required gate. Check that it contains no browser URL, auth key, service token, state contents, private key, or known-host contents. Run:

```bash
rg -n -i 'tskey-|login\.tailscale\.com|TS_AUTHKEY|client_secret|service\.token|BEGIN (OPENSSH|RSA) PRIVATE KEY|known_hosts' docs/quality README.md systems/platform docs/operations scripts .env.example systems/platform/.env.example
git diff --check
npm run verify
git status --short --branch
```

Expected: the secret-pattern scan has no tracked-secret matches, `git diff --check` is clean, the full verification gate passes, and the working tree contains only the intended implementation/plan changes.

## Definition of Done

- The standalone host-networked server project and local Tailscale egress proxy both use the same immutable official image reference.
- The server's raw-TCP Serve map is exactly `19621 -> 127.0.0.1:9621`, `3002 -> 127.0.0.1:3002`, and `11434 -> 127.0.0.1:11434`, with no Funnel.
- `ai-plane-tunnel` remains the only application-facing transport service, with all three internal URLs and health-gated dependencies unchanged.
- The owner deploys/administers through `ssh ai-server`; collaborators authenticate their own untagged Tailscale node interactively, without repository-distributed SSH/Cloudflare/auth-key credentials.
- Grants and live probes prove exact collaborator port access, TCP-22 denial, no public LightRAG/Firecrawl exposure, and explicit Ollama review.
- Static contracts, runtime verifiers, unit tests, documentation checks, full repository verification, and the redacted acceptance record pass.
- Rollback preserves the named Tailscale state volume and reconnects without silently broadening access.

## External References

- [Tailscale Docker parameters](https://tailscale.com/docs/features/containers/docker/docker-params) — `TS_AUTH_ONCE`, state directories, userspace mode, target FQDN, and Serve configuration parameters.
- [Tailscale userspace networking](https://tailscale.com/docs/concepts/userspace-networking) — server-side userspace networking constraints.
- [Tailscale Serve CLI](https://tailscale.com/docs/reference/tailscale-cli/serve) — raw TCP forwarding semantics and `TCPForward` configuration.
- [Tailscale machine sharing](https://tailscale.com/kb/1084/sharing) — owner/share workflow for collaborator access.
- [Tailscale Grants syntax](https://tailscale.com/docs/reference/syntax/grants) — exact port-only access rules and explicit denial of broader capabilities.
