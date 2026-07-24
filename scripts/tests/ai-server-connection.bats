#!/usr/bin/env bats

setup() {
  export TEST_ROOT="$BATS_TEST_TMPDIR/root"
  mkdir -p "$TEST_ROOT/home/.ssh" "$TEST_ROOT/bin"
  local real_ssh_keygen
  real_ssh_keygen="$(command -v ssh-keygen)"
  "$real_ssh_keygen" -q -t ed25519 -N '' -C ai-test \
    -f "$TEST_ROOT/home/.ssh/ai_server"
  printf 'ssh-ai.ebruar.my.id %s\n' \
    "$(awk '{print $1 " " $2}' "$TEST_ROOT/home/.ssh/ai_server.pub")" \
    > "$TEST_ROOT/known_hosts"
  printf 'gemastik-ai-connection %s\n' \
    "$(cat "$TEST_ROOT/home/.ssh/ai_server.pub")" \
    > "$TEST_ROOT/allowed_signers"
  cat > "$TEST_ROOT/bin/gpg" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ " $* " != *" --batch "* ]]
[[ " $* " != *" --passphrase "* ]]
if [[ " $* " == *" --symmetric "* ]]; then
  [[ " $* " == *" --cipher-algo AES256 "* ]]
  while (($#)); do
    if [[ "$1" == "--output" ]]; then shift; output="$1"; fi
    shift
  done
  test -n "${output:-}"
  cat > "$output"
  exit
fi
if [[ " $* " == *" --decrypt "* ]]; then
  input="${!#}"
  cat "$input"
  exit
fi
exit 64
EOF
  chmod 755 "$TEST_ROOT/bin/gpg"
  export HOME="$TEST_ROOT/home"
  export PATH="$TEST_ROOT/bin:$PATH"
}

@test "export requires an interactive passphrase and leaves no staged identity" {
  run "$BATS_TEST_DIRNAME/../ai-server-connection" export \
    --hostname ssh-ai.ebruar.my.id --user faishal \
    --identity "$HOME/.ssh/ai_server" \
    --known-hosts "$TEST_ROOT/known_hosts" \
    --signing-key "$HOME/.ssh/ai_server" \
    --output "$TEST_ROOT/connection.tar.gpg"
  [ "$status" -eq 0 ]
  [ -f "$TEST_ROOT/connection.tar.gpg" ]
  ! find "$TEST_ROOT" -path '*/identity' -not -path '*/home/*' -print -quit | grep -q .
}

@test "verify rejects a changed Cloudflare digest or manifest member" {
  "$BATS_TEST_DIRNAME/../ai-server-connection" export \
    --hostname ssh-ai.ebruar.my.id --user faishal \
    --identity "$HOME/.ssh/ai_server" \
    --known-hosts "$TEST_ROOT/known_hosts" \
    --signing-key "$HOME/.ssh/ai_server" \
    --output "$TEST_ROOT/valid.tar.gpg"
  mkdir "$TEST_ROOT/tampered"
  tar -xf "$TEST_ROOT/valid.tar.gpg" -C "$TEST_ROOT/tampered"
  sed -i 's/6d91c121/00000000/' "$TEST_ROOT/tampered/cloudflare-image.json"
  tar -cf "$TEST_ROOT/tampered.tar.gpg" -C "$TEST_ROOT/tampered" \
    identity identity.pub known_hosts ssh_config.template cloudflare-image.json \
    cloudflared-ssh-proxy.sh manifest.sha256 manifest.sig README.md
  run "$BATS_TEST_DIRNAME/../ai-server-connection" verify \
    --bundle "$TEST_ROOT/tampered.tar.gpg" \
    --allowed-signers "$TEST_ROOT/allowed_signers"
  [ "$status" -ne 0 ]
}
