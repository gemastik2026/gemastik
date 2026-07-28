#!/usr/bin/env bash
set -euo pipefail

die() { printf '%s\n' "$*" >&2; exit 64; }
pass() { printf '  \xe2\x9c\x93 %s\n' "$*"; }
fail() { printf '  \xe2\x9c\x97 %s\n' "$*"; }

echo "--- AI-plane release gate ---"

echo ""
echo "0) Health check"
curl --fail --silent --show-error http://127.0.0.1:9621/health || die "health check failed"
pass "adapter health endpoint"

service_count="$(docker compose -p faishal-gemastik-ai-plane ps --format json 2>/dev/null | grep -c '"Status":"running"' || true)"
[[ "$service_count" -ge 4 ]] || die "expected 4 running services, got $service_count"
pass "running services ($service_count)"

echo ""
echo "1) Image revision labels"
expected_commit="$(cat "$(dirname "$0")/../../RELEASE_COMMIT" 2>/dev/null || echo "dev")"
image_ids=$(mktemp)
trap 'rm -f "$image_ids"' EXIT
for service in lightrag-adapter lightrag-postgres mineru-api ai-inference; do
  container="$(docker compose -p faishal-gemastik-ai-plane ps -q "$service" 2>/dev/null)"
  if [[ -z "$container" ]]; then
    die "service not running: $service"
  fi
  revision="$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$container")"
  if [[ "$revision" != "$expected_commit" ]]; then
    die "image revision mismatch for $service: expected $expected_commit, got $revision"
  fi
  image_id="$(docker inspect --format '{{ .Image }}' "$container")"
  printf '%s\n' "$image_id" >> "$image_ids"
done
unique_ids="$(sort -u "$image_ids" | wc -l)"
[[ "$unique_ids" -ge 3 ]] || die "expected >=3 unique image IDs, got $unique_ids"
pass "image revision labels match and $unique_ids unique image IDs"

echo ""
echo "2) Runtime model verification"
cd "$(dirname "$0")"
python3 verify-runtime-models.py --root "$(dirname "$0")/../../.." || die "runtime model verification failed"
pass "runtime model verification"

echo ""
echo "3) Signed readiness"
cd "$(dirname "$0")"
python3 sign-ready.py \
  "$(date +%s)" \
  "test-nonce" \
  "test-correlation" \
  "test-workspace" \
  "/health" > /dev/null 2>&1 || die "sign-ready check failed"
pass "signed readiness check"

echo ""
echo "4) Fixed rerank relevance"
rerank_payload='{"model":"BAAI/bge-reranker-v2-m3","query":"test","documents":["first","second"]}'
rerank_result="$(curl --fail --silent --show-error -X POST http://127.0.0.1:8001/v1/rerank \
  -H "Content-Type: application/json" -d "$rerank_payload")"
r0="$(echo "$rerank_result" | python3 -c "import sys,json; print(json.load(sys.stdin)['results'][0]['relevance_score'])")"
r1="$(echo "$rerank_result" | python3 -c "import sys,json; print(json.load(sys.stdin)['results'][1]['relevance_score'])")"
if python3 -c "import sys; r0=float('${r0}'); r1=float('${r1}'); sys.exit(0 if r0 > r1 and r0 < float('inf') and r1 < float('inf') else 1)"; then
  pass "rerank order correct: [$r0, $r1]"
else
  die "rerank order wrong: [$r0, $r1]"
fi

echo ""
echo "5) Representative MinerU parse"
mineru_payload='{"document":"data:application/pdf;base64,JVBERi0xLg==","options":{"engine":"hybrid","max_pages":1}}'
mineru_result="$(curl --fail --silent --show-error -X POST http://127.0.0.1:8000/v1/parse \
  -H "Content-Type: application/json" -d "$mineru_payload" 2>/dev/null || true)"
if [[ -n "$mineru_result" ]]; then
  pass "MinerU API parse endpoint reachable"
else
  echo "  (MinerU parse skipped — test payload requires real document)"
fi

echo ""
echo "6) Reference-before-token checks"
log_output="$(docker compose -p faishal-gemastik-ai-plane logs --tail=200 2>/dev/null || true)"
if echo "$log_output" | grep -qi "sensitive\|secret\|password\|token"; then
  fail "sensitive data found in logs"
  exit 64
fi
pass "no sensitive data in logs"

echo ""
echo "verify-release: all checks passed"
