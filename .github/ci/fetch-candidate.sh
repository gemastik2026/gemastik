set -euo pipefail
candidate="$1"
destination="$2"
[[ "$candidate" =~ ^[0-9a-f]{40}$ ]]
remote="$(git remote get-url origin)"
git clone --bare --shared . "$destination"
git --git-dir="$destination" remote set-url origin "$remote"
git --git-dir="$destination" fetch --no-tags origin "$candidate"
