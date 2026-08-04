#!/bin/sh
set -eu
for path in /run/ai-server/identity /run/ai-server/known_hosts; do
  test -r "$path" || { echo "missing connection material" >&2; exit 78; }
done
case "${AI_SERVER_SSH_USER:-}" in
  ""|*[!a-zA-Z0-9_-]*) echo "invalid SSH user" >&2; exit 78 ;;
esac

# The AI-plane adapter is attached to Docker-internal networks on the remote
# host. Some Docker versions retain the declared host port in HostConfig while
# omitting the actual listener, so resolve the live adapter address through
# the same SSH endpoint and forward directly to the container. The override
# remains useful for operators with a stable remote target.
lightRagTarget="${AI_SERVER_LIGHTRAG_TARGET:-}"
if [ -z "$lightRagTarget" ]; then
  lightRagTarget="$(ssh \
    -p 2222 \
    -i /run/ai-server/identity \
    -o IdentitiesOnly=yes \
    -o UserKnownHostsFile=/run/ai-server/known_hosts \
    -o StrictHostKeyChecking=yes \
    -o "HostKeyAlias=${AI_SERVER_HOSTNAME:-ssh-ai.ebruar.my.id}" \
    -o BatchMode=yes \
    "${AI_SERVER_SSH_USER}@ai-cloudflare-access" \
    "docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' \$(docker ps -q --filter label=com.docker.compose.service=lightrag-adapter | head -n1)" \
  | awk 'NR == 1 { print $1 }')"
fi
case "$lightRagTarget" in
  ""|*[!0-9.]*|*.*.*.*.*) echo "invalid AI-plane LightRAG target" >&2; exit 78 ;;
esac

# Replace the static adapter target supplied by Compose while preserving the
# remaining operator-supplied SSH options/forwards. These values contain no
# spaces in the supported Compose configuration, so POSIX sh word splitting is
# sufficient here.
forwardArgs=""
for arg in "$@"; do
  case "$arg" in
    0.0.0.0:19621:127.0.0.1:9621) arg="0.0.0.0:19621:${lightRagTarget}:9621" ;;
  esac
  if [ -n "$forwardArgs" ]; then forwardArgs="$forwardArgs "; fi
  forwardArgs="${forwardArgs}${arg}"
done
set -- $forwardArgs

exec ssh \
  -NT \
  -p 2222 \
  -i /run/ai-server/identity \
  -o IdentitiesOnly=yes \
  -o UserKnownHostsFile=/run/ai-server/known_hosts \
  -o StrictHostKeyChecking=yes \
  -o "HostKeyAlias=${AI_SERVER_HOSTNAME:-ssh-ai.ebruar.my.id}" \
  -o BatchMode=yes \
  -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=15 \
  -o ServerAliveCountMax=3 \
  "$@" \
  "${AI_SERVER_SSH_USER}@ai-cloudflare-access"
