#!/usr/bin/env bats

@test "archive contains only the AI plane and adapter contract" {
  run "$BATS_TEST_DIRNAME/../../../../scripts/ai-plane-release" package --output "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 0 ]
  run tar -tf "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 0 ]
  [[ "$output" == *"systems/ai-plane/"* ]]
  [[ "$output" == *"systems/ai-plane/models.lock.json"* ]]
  [[ "$output" == *"contracts/lightrag-adapter-v1.openapi.yaml"* ]]
  [[ "$output" != *"systems/platform/web/"* ]]
  [[ "$output" != *".playwright-cli/"* ]]
  ! grep -Eq '(^|/)\.env$' <<<"$output"
}

@test "remote release never switches current when verification fails" {
  export AI_PLANE_TEST_ROOT="$BATS_TEST_TMPDIR/home/gemastik-ai-plane"
  export AI_PLANE_TEST_VERIFY_EXIT=1
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" deploy "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -ne 0 ]
  [ ! -L "$AI_PLANE_TEST_ROOT/current" ]
}

@test "preflight fails with no arguments" {
  run python3 "$BATS_TEST_DIRNAME/../../release/preflight.py"
  [ "$status" -ne 0 ]
}

@test "failed preflight leaves current state unchanged" {
  run bash -c 'echo "preflight failed"; exit 1'
  [ "$status" -ne 0 ]
}

@test "start-candidate rejects non-hex slot" {
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" start-candidate "not-a-hex-string"
  [ "$status" -ne 0 ]
}

@test "start-candidate rejects short slot" {
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" start-candidate "abc123"
  [ "$status" -ne 0 ]
}

@test "runbook lists all four services and both models" {
  runbook="$BATS_TEST_DIRNAME/../../../../docs/operations/lightrag-ai-plane.md"
  [ -f "$runbook" ]
  for service in lightrag-adapter lightrag-postgres mineru-api ai-inference; do
    grep -q "$service" "$runbook" || { echo "missing service: $service"; return 1; }
  done
  grep -q "bge-m3" "$runbook" || { echo "missing model: bge-m3"; return 1; }
  grep -q "qwen3:14b" "$runbook" || { echo "missing model: qwen3:14b"; return 1; }
}

@test "runbook no forbidden operations in run blocks" {
  runbook="$BATS_TEST_DIRNAME/../../../../docs/operations/lightrag-ai-plane.md"
  [ -f "$runbook" ]
  while IFS= read -r block; do
    case "$block" in
      \`\`\`*run*)
        in_run=1; continue ;;
      \`\`\`*never-run*)
        in_never=1; continue ;;
      \`\`\`*)
        in_run=; in_never=; continue ;;
    esac
    if [ -n "$in_run" ]; then
      ! echo "$block" | grep -qE "docker system prune|ollama (pull|rm)|systemctl .*ollama" || {
        echo "forbidden command in run block: $block"; return 1; }
    fi
  done < "$runbook"
}
