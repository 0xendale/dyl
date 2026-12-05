#!/usr/bin/env bash
# Read-only helpers for task handoffs (docs/handoffs/README.md).
# Uses only git and POSIX tools; no network access and no writes.
set -euo pipefail

usage() {
  echo "usage: handoff.sh find" >&2
  echo "       handoff.sh fingerprint -- <task pathspec>..." >&2
  exit 2
}

# Prints one PLAN classification per task ID, from the current checkout's PLAN:
#   <ID>\t<blocked: reason | informational: reason | candidate>
# "candidate" only means PLAN does not block it; ownership and authorization still apply.
plan_classes() {
  awk -F'|' '
    /^## / { conditional = ($0 ~ /only with/) }
    /^\| *M[0-9]+-[0-9]+ *\|/ {
      id = $2; gsub(/ /, "", id)
      st = $(NF - 1); gsub(/^ +| +$/, "", st)
      deps = (NF >= 6) ? $4 : ""
      status[id] = st; dep[id] = deps; cond[id] = conditional; order[++n] = id
    }
    END {
      for (i = 1; i <= n; i++) {
        id = order[i]; st = status[id]; d = dep[id]; why = ""
        if (st == "done") { print id "\tinformational: done in PLAN"; continue }
        if (st ~ /^blocked/) why = st
        if (cond[id]) why = why (why ? "; " : "") "conditional milestone (owner must record that its entry condition is met)"
        while (match(d, /M[0-9]+-[0-9]+/)) {
          x = substr(d, RSTART, RLENGTH); d = substr(d, RSTART + RLENGTH)
          if (status[x] != "done") why = why (why ? "; " : "") "depends on " x " (" (x in status ? status[x] : "missing") ")"
        }
        print id "\t" (why ? "blocked: " why : "candidate: " st)
      }
    }' "$1"
}

classify() { # $1 = task name from the handoff file name
  local line
  # The plan file is an optional, maintainer-local document (ignored by Git).
  if [ -z "$plan" ]; then printf 'no plan'; return; fi
  line=$(printf '%s\n' "$plan" | awk -F'\t' -v id="$1" '$1 == id { print $2 }')
  printf '%s' "${line:-informational: no PLAN row in this checkout}"
}

owner_of() { # first "- Owner:" line of a handoff, without the label
  sed -n 's/^- Owner: *//p' "$1" | head -n 1 | cut -d';' -f1
}

emit() { # location branch worktree file
  local name=${4##*/}; name=${name%.md}
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" "$(classify "$name")" "${5:-}"
}

find_handoffs() {
  local here wt="" branch="" line
  here=$(pwd -P)
  plan=""
  [ -f docs/PLAN.md ] && plan=$(plan_classes docs/PLAN.md)
  printf 'location\tbranch\tworktree\thandoff\tPLAN readiness\towner\n'

  scan_worktree() {
    local dir f where
    [ -n "$wt" ] || return 0
    if ! dir=$(cd "$wt" 2>/dev/null && pwd -P); then
      printf 'other-worktree\t%s\t%s\t-\tunreachable worktree\t\n' "$branch" "$wt"; return 0
    fi
    where=other-worktree; [ "$dir" = "$here" ] && where=this-checkout
    for f in "$dir"/docs/handoffs/*.md; do
      if [ -f "$f" ] && [ "${f##*/}" != README.md ]; then
        emit "$where" "$branch" "$dir" "docs/handoffs/${f##*/}" "$(owner_of "$f")"
      fi
    done
  }

  # Local worktrees, including uncommitted handoffs. Only reads files: no checkout, no git status.
  while IFS= read -r line; do
    case $line in
      "worktree "*) wt=${line#worktree }; branch="(detached)" ;;
      "branch "*) branch=${line#branch refs/heads/} ;;
      "") scan_worktree; wt="" ;;
    esac
  done < <(git worktree list --porcelain; echo)

  # Committed handoffs on any local or fetched branch.
  git for-each-ref --format='%(refname:short)' refs/heads refs/remotes |
    while IFS= read -r ref; do
      case $ref in */HEAD) continue ;; esac
      git ls-tree --name-only "$ref" -- docs/handoffs/ | while IFS= read -r f; do
        if [ "${f##*/}" != README.md ]; then emit committed "$ref" - "$f"; fi
      done
    done
  echo "note: uncommitted handoffs on other machines are not visible here; ask the owner." >&2
}

fingerprint() {
  [ $# -gt 0 ] || usage
  local spec=("$@") f n
  # Handoff records are never hashed, so writing one does not change its own fingerprint.
  for f in docs/handoffs/*.md; do
    if [ -f "$f" ] && [ "$f" != docs/handoffs/README.md ]; then spec+=(":(exclude)$f"); fi
  done
  echo "head $(git rev-parse HEAD)"
  echo "staged $(git diff --cached --binary --no-ext-diff --no-color -- "${spec[@]}" | git hash-object --stdin)"
  echo "unstaged $(git diff --binary --no-ext-diff --no-color -- "${spec[@]}" | git hash-object --stdin)"
  # Untracked files not ignored by .gitignore: content hash plus path, never the content itself.
  n=$(git ls-files --others --exclude-standard -- "${spec[@]}" | wc -l | tr -d ' ')
  echo "untracked $(git ls-files -z --others --exclude-standard -- "${spec[@]}" |
    while IFS= read -r -d '' f; do printf '%s %s\n' "$(git hash-object -- "$f")" "$f"; done |
    LC_ALL=C sort | git hash-object --stdin) ($n files)"
}

cd "$(git rev-parse --show-toplevel)"
case ${1:-} in
  find) [ $# -eq 1 ] || usage; find_handoffs ;;
  fingerprint) [ "${2:-}" = "--" ] || usage; shift 2; fingerprint "$@" ;;
  *) usage ;;
esac
