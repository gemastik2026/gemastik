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
gate. Collaborator/share, aggregate bootstrap, and end-to-end application
checks remain pending. No login URL, node identifier, or state contents are
recorded here.

## Evidence matrix

| Gate | Command or procedure | Expected result | Observed result | UTC timestamp | Redacted evidence path |
|---|---|---|---|---|---|
| Server restart persistence | `scripts/ai-plane-tailscale install`; restart the standalone `tailscale` service through operator SSH; repeat status and Serve checks | The owner node returns healthy with the same identity after restart | PASS — healthy, untagged identity, tailnet IP, and Serve contract persisted after restart | 2026-08-09T13:47:27Z | operator checks; no raw state recorded |
| Interactive authentication without Compose credentials | Run `scripts/tailscale-bootstrap` on a clean collaborator checkout; complete browser authentication without recording the URL; rerun the helper | The helper reports retained authenticated state; no repository-distributed authentication credential is used | _Pending live acceptance_ | _Pending_ | _Pending_ |
| Exact Serve and no Funnel | `ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale serve status --json'` | Only TCP `19621`, `3002`, and `11434` map to loopback `9621`, `3002`, and `11434`; no Funnel configuration | PASS — exact TCP map and no Funnel entries | 2026-08-09T13:47:27Z | operator checks; redacted |
| Untagged local identity | `ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale status --json'` | The self node is authenticated, user-owned, and untagged | PASS — authenticated FQDN present; tags array empty | 2026-08-09T13:47:27Z | operator checks; redacted |
| Named-volume persistence | Restart/recreate the aggregate `ai-plane-tunnel` service without removing its named state volume | The local identity reconnects without destructive state removal | _Pending live acceptance_ | _Pending_ | _Pending_ |
| No old mounts or host ports | `docker inspect ai-plane-tunnel`; inspect rendered Compose config | No SSH/Cloudflare/known-host mount and no published host port for the egress proxy | _Pending live acceptance_ | _Pending_ | _Pending_ |
| Health gating | Stop or revoke the Tailscale identity/share, then inspect `docker compose ps ai-plane-tunnel` and dependent services | `ai-plane-tunnel` is unhealthy and dependent application services do not use a public fallback | _Pending live acceptance_ | _Pending_ | _Pending_ |
| LightRAG smoke URL | Exercise `http://ai-plane-tunnel:19621` with valid and invalid application credentials | Valid signed/tokenized requests work; missing or invalid application credentials fail safely | _Pending live acceptance_ | _Pending_ | _Pending_ |
| Firecrawl smoke URL | Exercise `http://ai-plane-tunnel:3002` with the existing Firecrawl migration verifier | Fetch, JavaScript marker, blocklist, and tunnel reachability checks pass | _Pending live acceptance_ | _Pending_ | _Pending_ |
| Ollama smoke URL | Exercise `http://ai-plane-tunnel:11434` with the existing application behavior | Ollama responds through the private path; any public reachability is recorded for host-firewall review | Owner loopback `/api/tags` returned HTTP 200; `*:11434` wildcard bind requires host-firewall review; private Serve path pending | 2026-08-09T13:47:27Z | operator checks; no model output recorded |
| Collaborator TCP-22 denial | From a collaborator device after share acceptance: `nc -z -w 3 "$AI_SERVER_TAILSCALE_FQDN" 22` | Non-zero exit; the collaborator reaches only the three approved application ports | _Pending live acceptance_ | _Pending_ | _Pending_ |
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
