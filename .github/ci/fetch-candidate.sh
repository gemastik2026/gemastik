set -euo pipefail
if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "Pemakaian: fetch-candidate.sh <candidate-sha> <destination> [base-sha]" >&2
  exit 1
fi
candidate="$1"
destination="$2"
base="${3:-}"
if [[ ! "$candidate" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::Kandidat bukan SHA commit lengkap: $candidate" >&2
  exit 1
fi
if [[ -n "$base" && ! "$base" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::Base bukan SHA commit lengkap: $base" >&2
  exit 1
fi
if [[ -z "$destination" || -L "$destination" || -e "$destination" ]]; then
  echo "::error::Tujuan kloning tidak valid atau sudah ada: $destination" >&2
  exit 1
fi
remote="$(git remote get-url origin)"
if [[ -z "$remote" ]]; then
  echo "::error::Remote origin tidak ditemukan" >&2
  exit 1
fi
export GIT_TERMINAL_PROMPT=0
git clone --bare --shared -- . "$destination"
git --git-dir="$destination" remote set-url origin "$remote"
if [[ -n "$base" ]]; then
  git --git-dir="$destination" fetch --no-tags -- origin "$base"
fi
git --git-dir="$destination" fetch --no-tags -- origin "$candidate"
