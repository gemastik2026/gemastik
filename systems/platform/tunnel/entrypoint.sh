#!/bin/sh
set -eu
for path in /run/ai-server/identity /run/ai-server/known_hosts; do
  test -r "$path" || { echo "missing connection material" >&2; exit 78; }
done
case "${AI_SERVER_SSH_USER:-}" in
  ""|*[!a-zA-Z0-9_-]*) echo "invalid SSH user" >&2; exit 78 ;;
esac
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
