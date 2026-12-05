#!/usr/bin/env bash
# Dry run: prints a `gh label create` command for each wanted label missing from
# OWNER/REPO. It never creates or edits labels itself. Reads "name|description" lines
# on stdin. Prints nothing and exits nonzero if the repository or its labels cannot be read.
set -euo pipefail

fail() { echo "provision-labels: $*; no commands printed" >&2; exit 1; }

[ $# -eq 1 ] && [[ $1 == */* ]] || { echo "usage: provision-labels.sh OWNER/REPO < labels.txt" >&2; exit 2; }
repo=$1
wanted=$(cat)

actual=$(gh api "repos/$repo" --jq .full_name) || fail "cannot read repository $repo"
[ "$actual" = "$repo" ] || fail "GitHub reports $actual for $repo (renamed or wrong target)"
# --paginate fetches every page, so no label is missed by a fixed limit.
existing=$(gh api --paginate "repos/$repo/labels?per_page=100" --jq '.[].name') ||
  fail "cannot list labels for $repo"

while IFS='|' read -r name description; do
  [ -n "$name" ] || continue
  # A here-string, not a pipe: with pipefail, grep -q exiting early could fail the check.
  if ! grep -qxF -- "$name" <<<"$existing"; then
    printf 'gh label create %q --repo %q --description %q\n' "$name" "$repo" "$description"
  fi
done <<<"$wanted"
