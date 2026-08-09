# Tailscale AI-Plane Connectivity Design

- Date: 2026-08-09
- Status: Approved in conversation; written-spec review pending
- Scope: AI-server ingress and aggregate Docker egress

## Objective

Replace the aggregate runtime's Cloudflare Access and SSH credential dependency
with private Tailscale connectivity. A collaborator must be able to run the
aggregate Compose stack using their own Tailscale identity, while the AI-plane
LightRAG and Firecrawl services remain bound to loopback on the AI server.
Ollama's existing host binding is not changed by this work.

The setup must avoid system-wide Tailscale installation and host firewall or
network configuration on the AI server. It must also preserve the application
facing endpoints already used inside Compose:

- `http://ai-plane-tunnel:19621` for LightRAG
- `http://ai-plane-tunnel:3002` for Firecrawl
- `http://ai-plane-tunnel:11434` for Ollama

## Current State

The AI server publishes LightRAG on `127.0.0.1:9621` and Firecrawl on
`127.0.0.1:3002`. Ollama is available on port `11434`. The aggregate Compose
stack currently starts `ai-cloudflare-access` and an SSH-based
`ai-plane-tunnel`; that tunnel forwards the three application-facing ports to
the AI server.

This arrangement requires Cloudflare Access state and an AI-server SSH key on
every aggregate operator's machine. Those credentials provide more authority
than is required for application traffic.

## Selected Architecture

### AI server

Run the official, digest-pinned Tailscale image as a standalone Compose project
owned by the existing `faishal` account. Its files live under
`~/gemastik-tailscale/`, separate from AI-plane release slots and Compose
projects.

The server container:

- uses host networking so it can reach existing loopback listeners;
- runs `tailscaled` with `--tun=userspace-networking`;
- persists identity and Serve state beneath `~/gemastik-tailscale/state`;
- receives no `/dev/net/tun`, `NET_ADMIN`, privileged mode, or host firewall
  changes;
- uses no Funnel configuration;
- restarts through Docker's `unless-stopped` policy;
- authenticates interactively through a browser login URL, without persisting
  an auth key in Compose or container environment metadata.

After authentication, private raw-TCP Tailscale Serve listeners map:

| Tailnet port | AI-server target | Purpose |
|---|---|---|
| `19621` | `127.0.0.1:9621` | LightRAG adapter |
| `3002` | `127.0.0.1:3002` | Firecrawl API |
| `11434` | `127.0.0.1:11434` | Ollama API |

The original application listeners are not rebound and no public AI-service
host ports are added. Tailscale may open its own UDP transport socket as part of
normal peer connectivity.
The Tailscale node is shared with the collaborator's Tailscale user. Tailnet
Grants allow that user to reach only TCP ports `19621`, `3002`, and `11434`.
SSH port `22` is deliberately excluded.

### Aggregate Docker runtime

Replace `ai-cloudflare-access` and the SSH implementation of
`ai-plane-tunnel` with one official, digest-pinned Tailscale container that
retains the service name `ai-plane-tunnel`.

The local container:

- joins the existing `gemastik_default` Docker network;
- persists its user-owned Tailscale identity in a named Docker volume;
- sets `TS_AUTH_ONCE=true`;
- sets `TS_USERSPACE=false` and receives only `NET_ADMIN` plus `/dev/net/tun`;
- sets `TS_TAILNET_TARGET_FQDN` to the shared AI-server Tailscale FQDN;
- exposes no host ports and advertises no routes, exit-node capability, SSH,
  Serve, or Funnel service;
- provides a health check that requires both a tailnet IP and successful
  LightRAG TCP reachability.

`TS_TAILNET_TARGET_FQDN` makes this container an egress proxy: ordinary traffic
received from the Compose network is forwarded to the same port on the shared
AI-server node. Because the service name remains `ai-plane-tunnel`, platform
containers and their environment variables do not change.

The local node must be an untagged, user-owned device. A tagged workload cannot
consume a machine shared into another tailnet. Initial authentication therefore
uses an interactive user login helper rather than a repository-owned OAuth
credential or tagged auth key. Each collaborator stores only their own node
state locally.

## Configuration and Repository Changes

Implementation will:

1. Add the server-side standalone Compose and non-secret Serve configuration
   under the remote user's home directory.
2. Add an idempotent local login/bootstrap helper that prints the Tailscale
   browser URL and persists the resulting identity in the Compose volume.
3. Replace the two Cloudflare/SSH services in
   `systems/platform/compose.yml` with the Tailscale egress proxy while retaining
   the `ai-plane-tunnel` service name.
4. Replace Cloudflare and SSH environment examples with a required
   `AI_SERVER_TAILSCALE_FQDN` value.
5. Update tunnel-focused validation, tests, and operations documentation to
   assert Tailscale transport rather than Cloudflare or SSH transport.
6. Retain the operator's existing `ssh ai-server` configuration for deployment
   and emergency administration. It is outside the aggregate runtime and will
   not be distributed to collaborators.

The Tailscale image version and digest are resolved and pinned during
implementation. `latest` is not accepted in committed Compose files.

## Authentication and Access Flow

1. The owner starts the server Tailscale container and follows its one-time
   browser login URL.
2. The owner shares only the resulting AI-server node with the collaborator.
3. The owner applies a Grant for the collaborator's email and the three service
   ports.
4. The collaborator accepts the machine share in their own tailnet.
5. The collaborator runs the local bootstrap helper and logs the local
   `ai-plane-tunnel` node into their own Tailscale account.
6. The aggregate stack connects to its unchanged internal URLs. Tailscale
   authorizes and carries the traffic to the shared AI-server node.

No Cloudflare account credential, Cloudflare Access state, SSH private key, or
AI-server shell access is part of this flow. LightRAG's existing service token
and signing protections remain mandatory at the application layer.

## Failure Handling and Rollback

- If server authentication or Serve configuration fails, stop the standalone
  Tailscale Compose project. The AI-plane containers and existing Cloudflare
  operator path remain untouched.
- If local authentication is absent or expired, `ai-plane-tunnel` remains
  unhealthy and dependent platform services do not start.
- If the collaborator lacks a share or Grant, health checks fail closed; the
  system does not fall back to public or Cloudflare transport.
- Revoking the machine share or Grant immediately removes the collaborator's
  network access without rotating Cloudflare or SSH credentials.
- Repository rollback restores the previous Cloudflare/SSH Compose services.
  Server-side Tailscale can be stopped independently.
- Persistent state is not deleted automatically during rollback. Removing it
  is a separate, explicit destructive operation.

## Verification

### Server

- Confirm the container is running after the SSH session ends and after a
  container restart.
- Confirm `tailscale status` reports the expected user-owned node.
- Confirm Serve has exactly the three raw-TCP mappings and Funnel is disabled.
- Confirm LightRAG and Firecrawl health endpoints remain healthy locally.
- Confirm `ss -ltn` still shows the original application-service bindings and
  no new public AI-service listener.
- Confirm the server's public address does not accept connections on `9621`,
  `3002`, or `11434`. If the pre-existing Ollama listener on `0.0.0.0:11434`
  is publicly reachable, stop and report that host-firewall issue; this design
  does not authorize a system-wide firewall change.

### Local Compose

- Validate the rendered Compose model without Cloudflare Access directories,
  SSH identity mounts, or known-hosts mounts.
- Confirm the Tailscale state volume survives container recreation.
- Confirm the egress proxy becomes healthy only after user authentication and
  remote access authorization.
- From a disposable container on `gemastik_default`, verify LightRAG health,
  Firecrawl reachability, and Ollama API reachability using the unchanged
  `ai-plane-tunnel` hostname and ports.
- Run repository tunnel/Compose tests updated for Tailscale semantics.
- Run aggregate startup and verify platform web, attachment worker, and scraping
  worker dependencies become healthy.

### Security assertions

- Confirm the collaborator cannot reach TCP `22` on the shared node.
- Confirm no Tailscale Funnel is configured.
- Confirm neither committed files nor `docker inspect` output contains an auth
  key after bootstrap completes.
- Confirm the AI-plane service credentials remain required even over the
  private network.

## Non-Goals

- Replacing the operator's Cloudflare-backed SSH administration path.
- Exposing AI-plane services to the public internet.
- Granting collaborators shell, database, MinerU, inference-container, subnet,
  or exit-node access.
- Installing Tailscale packages or system services on either host.
- Changing application business logic or internal service URLs.
