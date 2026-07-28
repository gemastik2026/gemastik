#!/usr/bin/env bats

setup() {
  export AI_PLANE_RELEASE_REF="6ef70f0"
  export AI_PLANE_RELEASE_TEST=1
  export TAR_OUTPUT="$BATS_TEST_TMPDIR/ai-plane-6ef70f0.tar"
}

@test "packages commit 6ef70f0 with required manifests and contracts" {
  run ./scripts/ai-plane-release package "$TAR_OUTPUT"
  [ "$status" -eq 0 ]
  [ -f "$TAR_OUTPUT" ]

  run tar -tf "$TAR_OUTPUT"
  [ "$status" -eq 0 ]
  [[ "$output" == *"RELEASE_COMMIT"* ]]
  [[ "$output" == *"RELEASE_MANIFEST.sha256"* ]]
  [[ "$output" == *"systems/ai-plane/compose.yml"* ]]
  [[ "$output" == *"systems/ai-plane/compose.firecrawl.yml"* ]]
  [[ "$output" == *"contracts/lightrag-adapter-v1.openapi.yaml"* ]]

  stage="$(mktemp -d)"
  tar -xf "$TAR_OUTPUT" -C "$stage"
  commit_content="$(cat "$stage/RELEASE_COMMIT")"
  [[ "$commit_content" == *"6ef70f0"* ]]
  rm -rf "$stage"
}
