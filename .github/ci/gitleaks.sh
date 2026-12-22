set -euo pipefail
range=--all
if [[ ${BASE_SHA:-} == 0000000000000000000000000000000000000000 ]]; then
  BASE_SHA="$(git merge-base refs/remotes/origin/main HEAD)"
fi
if [[ -n ${BASE_SHA:-} ]]; then
  [[ $BASE_SHA =~ ^[0-9a-f]{40}$ ]]
  range="$BASE_SHA..HEAD"
fi
cd "$RUNNER_TEMP"
curl -fsSL --retry 3 https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz -o leaks.tar.gz
echo '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb  leaks.tar.gz' | sha256sum -c -
tar -xzf leaks.tar.gz gitleaks
printf '[extend]\nuseDefault = true\n' > rules.toml
touch empty.ignore
"$RUNNER_TEMP/gitleaks" git --config "$RUNNER_TEMP/rules.toml" --gitleaks-ignore-path "$RUNNER_TEMP/empty.ignore" --ignore-gitleaks-allow --redact=100 --log-opts="--diff-merges=first-parent $range" "$GITHUB_WORKSPACE"
