#!/usr/bin/env bash
set -euo pipefail

OLLAMA_TUNNEL_PORT="${OLLAMA_LOCAL_PORT:-11434}"
exec ssh -N \
  -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 \
  -o ServerAliveCountMax=3 \
  -L "127.0.0.1:${OLLAMA_TUNNEL_PORT}:127.0.0.1:11434" \
  ai-server
