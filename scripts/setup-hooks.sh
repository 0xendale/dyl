#!/usr/bin/env bash
# Installs the repository's local commit-time hooks. Idempotent.
#
# It writes the repository-local `core.hooksPath` only; global Git configuration is never
# touched. If core.hooksPath already points somewhere else, that setting is left alone
# and this script says so, rather than silently replacing unrelated hook configuration.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

expected=".githooks"
hook=".githooks/pre-commit"

[ -f "$hook" ] || { echo "setup-hooks: expected hook $hook is missing" >&2; exit 1; }

current=$(git config --get core.hooksPath || true)
if [ -z "$current" ]; then
  git config core.hooksPath "$expected"
  echo "setup-hooks: set core.hooksPath=$expected"
elif [ "$current" = "$expected" ]; then
  echo "setup-hooks: core.hooksPath is already $expected"
else
  echo "setup-hooks: core.hooksPath is '$current', not '$expected'." >&2
  echo "setup-hooks: leaving your setting alone." >&2
  echo "setup-hooks: to enable these hooks, run:" >&2
  echo "  git config core.hooksPath $expected" >&2
  exit 1
fi

# Make the hook executable without changing unrelated files' modes.
[ -x "$hook" ] || { chmod +x "$hook" && echo "setup-hooks: made $hook executable"; }
bash scripts/check-hooks.sh
