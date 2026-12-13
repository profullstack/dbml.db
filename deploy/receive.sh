#!/bin/sh
# Installed on dev2 as the forced SSH command for this repository's deploy key.
set -eu
umask 077
export PATH="/usr/local/bin:/usr/bin:/bin"

revision=${SSH_ORIGINAL_COMMAND:-${1:-}}
case "$revision" in
  ''|*[!0-9a-f]*) echo "Expected a full Git commit SHA." >&2; exit 2 ;;
esac
if [ "${#revision}" -ne 40 ]; then
  echo "Expected a full Git commit SHA." >&2
  exit 2
fi

deployment_dir="$HOME/.local/state/dbml-db-deploy"
install -d -m 700 "$deployment_dir"
exec 9>"$deployment_dir/deploy.lock"
flock 9

repo="$deployment_dir/source.git"
if [ ! -d "$repo" ]; then
  git init --bare --quiet "$repo"
fi
git --git-dir="$repo" fetch --quiet --no-tags https://github.com/profullstack/dbml.db.git refs/heads/main
tip=$(git --git-dir="$repo" rev-parse FETCH_HEAD)
if [ "$revision" != "$tip" ]; then
  echo "Skipping $revision because main is now $tip."
  exit 75
fi

# Refuse to publish under a different owner or against an empty CLI setup.
app_status=$(c0mpute apps status dbml-db --json)
app_id=$(printf '%s' "$app_status" | jq -er '.record.app_id')
if [ "$app_id" != c5a47367d28d7c160454 ]; then
  echo "Unexpected c0mpute app id: $app_id" >&2
  exit 1
fi

if printf '%s' "$app_status" | jq -e --arg sha "$revision" '.record.env.DBML_RELEASE_SHA == $sha' >/dev/null; then
  echo "$revision is already published. Checking the public rollout can resume without rebuilding."
  exit 0
fi

checkout=$(mktemp -d "$deployment_dir/checkout.XXXXXX")
trap 'git --git-dir="$repo" worktree remove --force "$checkout" >/dev/null 2>&1 || rmdir "$checkout" || :' EXIT
git --git-dir="$repo" worktree add --quiet --detach "$checkout" "$revision"
DBML_RELEASE_SHA=$revision sh "$checkout/deploy/deploy.sh"
