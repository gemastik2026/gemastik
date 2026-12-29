set -euo pipefail
range=--all
if [[ ${BASE_SHA:-} == 0000000000000000000000000000000000000000 ]]; then
  if git rev-parse --verify --quiet refs/remotes/origin/staging >/dev/null; then
    BASE_SHA="$(git merge-base refs/remotes/origin/staging HEAD)"
  elif git rev-parse --verify --quiet refs/remotes/origin/main >/dev/null; then
    BASE_SHA="$(git merge-base refs/remotes/origin/main HEAD)"
  else
    echo "::error::Ref staging atau main untuk merge-base gitleaks tidak tersedia" >&2
    exit 1
  fi
fi
if [[ -n ${BASE_SHA:-} ]]; then
  if [[ ! $BASE_SHA =~ ^[0-9a-f]{40}$ ]]; then
    echo "::error::Base gitleaks bukan SHA commit lengkap: $BASE_SHA" >&2
    exit 1
  fi
  if ! git cat-file -e "${BASE_SHA}^{commit}" 2>/dev/null; then
    echo "::error::Commit dasar gitleaks tidak ditemukan: $BASE_SHA" >&2
    exit 1
  fi
  range="$BASE_SHA..HEAD"
fi
if [[ -z "${RUNNER_TEMP:-}" || -z "${GITHUB_WORKSPACE:-}" ]]; then
  echo "::error::RUNNER_TEMP dan GITHUB_WORKSPACE wajib tersedia" >&2
  exit 1
fi
umask 077
work_dir="$(mktemp -d "$RUNNER_TEMP/gitleaks.XXXXXX")"
trap 'rm -rf "$work_dir"' EXIT
cd "$work_dir"
curl -fsSL --proto '=https' --tlsv1.2 --retry 3 https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz -o leaks.tar.gz
echo '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb  leaks.tar.gz' | sha256sum -c -
tar --no-same-owner --no-same-permissions -xzf leaks.tar.gz gitleaks
printf '[extend]\nuseDefault = true\n' > rules.toml
touch empty.ignore
"$work_dir/gitleaks" git --config "$work_dir/rules.toml" --gitleaks-ignore-path "$work_dir/empty.ignore" --ignore-gitleaks-allow --redact=100 --log-opts="--diff-merges=first-parent $range" "$GITHUB_WORKSPACE"
