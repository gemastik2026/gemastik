#!/usr/bin/env bash
set -euo pipefail

docker compose -f systems/platform/compose.yml --env-file systems/platform/.env.example config -q
docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml --env-file systems/platform/.env.example config -q
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env.example config -q
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.dev.yml --env-file systems/ppid/.env.example config -q
docker compose -f compose.yml --env-file .env.example config -q
docker compose -f compose.yml -f compose.dev.yml --env-file .env.example config -q
docker compose -f systems/ai-plane/compose.yml \
  --env-file systems/ai-plane/.env.example config -q

cleanup=""
trap 'rm -f $cleanup' EXIT

compose_config="$(mktemp)"
cleanup="$compose_config"

docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml \
  --env-file systems/platform/.env.example config --format json > "$compose_config"
node scripts/verify-compose-paths.mjs "$compose_config" --development

docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.dev.yml \
  --env-file systems/ppid/.env.example config --format json > "$compose_config"
node scripts/verify-compose-paths.mjs "$compose_config" --development

docker compose -f compose.yml -f compose.dev.yml --env-file .env.example \
  config --format json > "$compose_config"
node scripts/verify-compose-paths.mjs "$compose_config" --development --aggregate

platform_config="$(mktemp)"
ppid_config="$(mktemp)"
aggregate_config="$(mktemp)"
cleanup="$platform_config $ppid_config $aggregate_config $compose_config"

docker compose -f systems/platform/compose.yml --env-file systems/platform/.env.example config --format json > "$platform_config"
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env.example config --format json > "$ppid_config"
docker compose -f compose.yml --env-file .env.example config --format json > "$aggregate_config"
node scripts/verify-ppid-mcp-cutover.mjs --compose "$platform_config" "$ppid_config" "$aggregate_config"
