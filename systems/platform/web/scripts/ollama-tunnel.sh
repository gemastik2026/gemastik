#!/usr/bin/env bash
set -euo pipefail

OLLAMA_TUNNEL_PORT="${OLLAMA_LOCAL_PORT:-21434}"
LIGHTRAG_TUNNEL_PORT="${LIGHTRAG_LOCAL_PORT:-19621}"
FIRECRAWL_TUNNEL_PORT="${FIRECRAWL_LOCAL_PORT:-13002}"
exec ssh -N -T \
  -o BatchMode=yes \
  -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 \
  -o ServerAliveCountMax=3 \
  -L "127.0.0.1:${OLLAMA_TUNNEL_PORT}:127.0.0.1:11434" \
  -L "127.0.0.1:${LIGHTRAG_TUNNEL_PORT}:127.0.0.1:9621" \
  -L "127.0.0.1:${FIRECRAWL_TUNNEL_PORT}:127.0.0.1:3002" \
  ai-server
