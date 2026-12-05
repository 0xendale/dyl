#!/usr/bin/env bash
# Read-only verification of the local commit-time hook setup: that core.hooksPath points
# at the repository's .githooks directory and that the hook is present and executable.
# Exits non-zero when any of those is wrong, so it can be run as a check.
#
# The hook itself is local and opt-in, so a failing result here means "not set up", not
# "the repository is unsafe".
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

expected=".githooks"
hook=".githooks/pre-commit"
fail=0

actual=$(git config --get core.hooksPath || true)
if [ "$actual" = "$expected" ]; then
  echo "check-hooks: core.hooksPath=$actual"
else
  echo "check-hooks: core.hooksPath is '${actual:-unset}', expected $expected" >&2
  echo "check-hooks: fix with: bash scripts/setup-hooks.sh" >&2
  fail=1
fi

if [ -f "$hook" ]; then
  echo "check-hooks: $hook is present"
else
  echo "check-hooks: $hook is missing" >&2
  fail=1
fi

if [ -x "$hook" ]; then
  echo "check-hooks: $hook is executable"
else
  echo "check-hooks: $hook is not executable" >&2
  echo "check-hooks: fix with: chmod +x $hook" >&2
  fail=1
fi

[ "$fail" -eq 0 ] || exit 1
echo "check-hooks: commit-time hook setup is correct"
