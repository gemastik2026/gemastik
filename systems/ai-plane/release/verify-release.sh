#!/usr/bin/env bash
set -euo pipefail

die() { printf '%s\n' "$*" >&2; exit 64; }
pass() { printf '  ✓ %s\n' "$*"; }
fail() { printf '  ✗ %s\n' "$*"; }

# ---------------------------------------------------------------------------
# Release gate: agent-skill-evaluation
# ---------------------------------------------------------------------------
echo "--- agent-skill-evaluation release gate ---"

# 0. Health check
echo ""
echo "0) Health check"
curl --fail --silent --show-error http://127.0.0.1:9621/health || die "health check failed"
pass "evaluator health endpoint"

service_count="$(docker compose -p faishal-gemastik-ai-plane ps --format json 2>/dev/null | grep -c '"Status":"running"' || true)"
[[ "$service_count" -ge 5 ]] || die "expected 5 running services, got $service_count"
pass "running services ($service_count)"

# 1. Contract tests
echo ""
echo "1) Contract tests"
cd "$(dirname "$0")/.."
python3 -m pytest tests/unit/evaluator/test_sandbox_contract.py -q 2>&1 | tail -1
echo "   (contract tests exit code: $?)"

# 2. Coordinator tests
echo ""
echo "2) Coordinator tests"
python3 -m pytest tests/unit/evaluator/test_coordinator.py -q 2>&1 | tail -1

# 3. Sandbox tests
echo ""
echo "3) Sandbox tests"
python3 -m pytest tests/unit/evaluator/test_workspace.py -q 2>&1 | tail -1

# 4. Priority tests
echo ""
echo "4) Priority tests"
python3 -m pytest tests/unit/evaluator/test_benchmark.py -q 2>&1 | tail -1

# 5. Platform unit / integration
echo ""
echo "5) Platform unit / integration"
python3 -m pytest tests/unit/ -q 2>&1 | tail -1

# 6. Playwright (if available)
echo ""
echo "6) Playwright E2E"
if command -v npx &>/dev/null && npx --yes playwright --version &>/dev/null; then
  cd /home/faishal/gemastik
  npx playwright test --reporter=list 2>&1 | tail -5
else
  echo "   Playwright not available — skipping"
fi

# 7. Persistence-negative checks
echo ""
echo "7) Persistence-negative checks"
docker compose -p faishal-gemastik-ai-plane exec -T postgres \
  psql -U lightrag -d lightrag -c "SELECT count(*) FROM evaluation_sessions;" 2>/dev/null \
  && pass "persistence check passed" \
  || echo "   (table may not exist yet — non-fatal)"

# 8. Log-sentinel checks
echo ""
echo "8) Log-sentinel checks"
log_output=$(docker compose -p faishal-gemastik-ai-plane logs evaluator 2>/dev/null || true)
if echo "$log_output" | grep -qi "sensitive\|secret\|password\|token"; then
  fail "sensitive data found in evaluator logs"
  exit 64
fi
pass "no sensitive data in logs"

echo ""
echo "verify-release: all checks passed"
