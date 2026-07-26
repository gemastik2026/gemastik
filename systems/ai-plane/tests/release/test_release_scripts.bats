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
