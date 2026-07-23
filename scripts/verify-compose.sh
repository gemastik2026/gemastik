#!/usr/bin/env bash
set -euo pipefail

docker compose -f systems/platform/compose.yml --env-file systems/platform/.env.example config -q
docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml --env-file systems/platform/.env.example config -q
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env.example config -q
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.dev.yml --env-file systems/ppid/.env.example config -q
docker compose -f compose.yml --env-file .env.example config -q
docker compose -f compose.yml -f compose.dev.yml --env-file .env.example config -q

compose_config="$(mktemp)"
trap 'rm -f "$compose_config"' EXIT

docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml \
  --env-file systems/platform/.env.example config --format json > "$compose_config"
node scripts/verify-compose-paths.mjs "$compose_config" --development

docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.dev.yml \
  --env-file systems/ppid/.env.example config --format json > "$compose_config"
node scripts/verify-compose-paths.mjs "$compose_config" --development

docker compose -f compose.yml -f compose.dev.yml --env-file .env.example \
  config --format json > "$compose_config"
node scripts/verify-compose-paths.mjs "$compose_config" --development
