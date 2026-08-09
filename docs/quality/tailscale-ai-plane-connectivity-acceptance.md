# Tailscale AI-plane connectivity acceptance evidence

This is a redacted acceptance record for the private AI-plane transport. Fill
only the observed result, UTC timestamp, and a path to redacted command output.
Never record browser URLs, authentication keys, service tokens, private keys,
known-host contents, or Tailscale state-directory contents.

The application-facing URLs under test are unchanged:

- `http://ai-plane-tunnel:19621`
- `http://ai-plane-tunnel:3002`
- `http://ai-plane-tunnel:11434`

The intended path is:

```text
platform services -> ai-plane-tunnel (Tailscale egress proxy)
                 -> shared AI-server Tailscale FQDN
                 -> private Serve TCP 19621/3002/11434
                 -> AI-server loopback 9621/3002/11434
```

## Current handoff status

Local implementation and repository verification are complete. The standalone
AI-server project was deployed at `2026-08-09T13:36:54Z`, authenticated, and
restarted successfully at `2026-08-09T13:47:27Z` without removing its state.
After restart, the container was healthy with an untagged identity, a tailnet
IP, and the exact three Serve TCP mappings with no Funnel configuration. The
server listener check observed loopback `9621` and `3002`, no public listener
on those two ports, and Ollama responding on wildcard `*:11434` with no
loopback `11434` listener. The public Ollama bind is a host-firewall review
gate. The local aggregate tunnel was then browser-authenticated, recreated
without removing its named state volume, and reached `healthy` with zero
restarts. Network smoke checks from a sibling Docker container returned HTTP
200 through all three application-facing proxy ports, and the proxy exposed no
TCP 22. The old Cloudflare orphan was stopped without removing its container.
The first production-only root Compose attempt correctly rejected the local
HTTP `CORS_ORIGINS` value while `ENVIRONMENT=production`. The client was then
started with the documented aggregate development override, after which
`ppid-api` became healthy and `/api/health` returned HTTP 200. Production
validation remains strict; no login URL, node identifier, or state contents are
recorded here.

## Evidence matrix

| Gate | Command or procedure | Expected result | Observed result | UTC timestamp | Redacted evidence path |
|---|---|---|---|---|---|
| Server restart persistence | `scripts/ai-plane-tailscale install`; restart the standalone `tailscale` service through operator SSH; repeat status and Serve checks | The owner node returns healthy with the same identity after restart | PASS — healthy, untagged identity, tailnet IP, and Serve contract persisted after restart | 2026-08-09T13:47:27Z | operator checks; no raw state recorded |
| Exact Serve and no Funnel | `ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale serve status --json'` | Only TCP `19621`, `3002`, and `11434` map to loopback `9621`, `3002`, and `11434`; no Funnel configuration | PASS — exact TCP map and no Funnel entries | 2026-08-09T13:47:27Z | operator checks; redacted |
| Untagged local identity | `ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale status --json'` | The self node is authenticated, user-owned, and untagged | PASS — authenticated FQDN present; tags array empty | 2026-08-09T13:47:27Z | operator checks; redacted |
| Interactive authentication without Compose credentials | Run `scripts/tailscale-bootstrap` on a clean collaborator checkout; complete browser authentication without recording the URL; rerun the helper | The helper reports retained authenticated state; no repository-distributed authentication credential is used | PASS — browser authentication completed and the named state was retained; no Compose credential was used | 2026-08-09T14:05:05Z | local bootstrap/status checks; redacted |
| Named-volume persistence | Restart/recreate the aggregate `ai-plane-tunnel` service without removing its named state volume | The local identity reconnects without destructive state removal | PASS — forced recreate returned the same authenticated identity and `healthy` status with zero restarts; the volume was retained | 2026-08-09T14:05:05Z | local Compose/inspect checks; no raw state recorded |
| No old mounts or host ports | `docker inspect ai-plane-tunnel`; inspect rendered Compose config | No SSH/Cloudflare/known-host mount and no published host port for the egress proxy | PASS — no published ports; only `/dev/net/tun`, `CAP_NET_ADMIN`, and `/var/lib/tailscale` state mount observed | 2026-08-09T14:05:05Z | local inspect/config checks; redacted |
| PPID API local startup mode | Run the aggregate development override with the local HTTP CORS origins | `ppid-api` starts without weakening production validation and `/api/health` returns 200 | PASS — effective `ENVIRONMENT=development`, `COOKIE_SECURE=false`; container healthy with zero restarts and `/api/health` HTTP 200 | 2026-08-09T14:14:49Z | local Compose/config/health checks; redacted |
| Health gating | Stop or revoke the Tailscale identity/share, then inspect `docker compose ps ai-plane-tunnel` and dependent services | `ai-plane-tunnel` is unhealthy and dependent application services do not use a public fallback | _Pending live acceptance_ | _Pending_ | _Pending_ |
| LightRAG smoke URL | Exercise `http://ai-plane-tunnel:19621` with valid and invalid application credentials | Valid signed/tokenized requests work; missing or invalid application credentials fail safely | PASS (network smoke) — sibling Docker container reached the proxy and returned HTTP 200 from `/health`; credential enforcement remains pending | 2026-08-09T14:05:05Z | local curl smoke; no response body recorded |
| Firecrawl smoke URL | Exercise `http://ai-plane-tunnel:3002` with the existing Firecrawl migration verifier | Fetch, JavaScript marker, blocklist, and tunnel reachability checks pass | PASS (network smoke) — sibling Docker container reached the proxy and returned HTTP 200; full migration verifier remains pending | 2026-08-09T14:05:05Z | local curl smoke; no response body recorded |
| Ollama smoke URL | Exercise `http://ai-plane-tunnel:11434` with the existing application behavior | Ollama responds through the private path; any public reachability is recorded for host-firewall review | PASS (network smoke) — sibling Docker container reached `/api/tags` through the proxy with HTTP 200; server `*:11434` wildcard bind still requires host-firewall review | 2026-08-09T14:05:05Z | local curl smoke plus operator listener check; no model output recorded |
| Collaborator TCP-22 denial | From a collaborator device after share acceptance: `nc -z -w 3 "$AI_SERVER_TAILSCALE_FQDN" 22` | Non-zero exit; the collaborator reaches only the three approved application ports | _Pending owner share/Grant acceptance; local proxy smoke confirmed TCP 22 is not available_ | _Pending_ | local TCP smoke; owner share evidence pending |
| Public 9621/3002 denial | From an external/public vantage point, probe the AI-server public address on ports `9621` and `3002` | Both probes fail; no public LightRAG or Firecrawl listener is exposed | _Pending live acceptance_ | _Pending_ | _Pending_ |
| Grant least privilege | Review the owner Grant for the collaborator's actual email | No wildcard, port `22`, tag, subnet route, exit-node, SSH, or Funnel capability | _Pending live acceptance_ | _Pending_ | _Pending_ |
| Application credential enforcement | Run the LightRAG token/signature checks and inspect only safe status output | Application-layer protections remain mandatory; evidence contains no credential values | _Pending live acceptance_ | _Pending_ | _Pending_ |
| State-preserving rollback | Stop the standalone Tailscale project; restore a known-good repository Compose revision; leave the aggregate named volume intact | Rollback changes transport code only, does not delete identity state, and reconnects without silently broadening access | _Pending live acceptance_ | _Pending_ | _Pending_ |

## Evidence rules

- Store only redacted status/Serve JSON, health status, listener metadata, and
  command exit/output summaries.
- Redact node identifiers, browser login URLs, authentication material, state
  paths beyond their existence, application tokens, and scraped content.
- Do not run a volume-removing command as part of acceptance or rollback.
- A public Ollama listener is a failed gate requiring explicit host-firewall
  review; this repository does not change the firewall automatically.
