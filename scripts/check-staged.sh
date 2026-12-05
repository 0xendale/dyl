#!/usr/bin/env bash
# Staged-content check: keeps secrets and designated local-only/personal paths out of a
# commit. It is the commit-time half of this repository's checks and is meant to be run
# by .githooks/pre-commit.
#
# Everything it judges comes from the INDEX — index versus HEAD, or the empty tree when
# no commit exists yet — so it decides what the commit will contain, not what the working
# tree happens to hold: a partially staged file is judged by its staged version, unstaged
# edits on either side are ignored, and working-tree attributes such as `-diff` have no
# effect. It never modifies the index or the working tree.
#
# Identity allowlists are deliberately gone. This repository does not gate author,
# committer or co-author identities, and commit/PR message rules are guidance in
# AGENTS.md rather than a gate enforced here.
#
# Narrowly scoped content exceptions live in .github/content-exceptions.txt, one
# tab-separated entry per line. Only the STAGED copy of that file is read:
#   allow<TAB>path<TAB>rule<TAB>exact literal>  one approved match of <rule> in <path>
#   email<TAB>Name <email>                      a reviewed address that may appear in content
# Each exception is a single literal, so approving one address is not a blanket. If the
# file is absent from the index, no exceptions apply.
#
# Scanning scope: the complete staged blob of every added or modified path is scanned,
# not only the lines a textual patch would present. That is what makes tokens inside a
# binary blob or a `-diff`-marked file visible, and it also means a pattern already
# present in the part of a modified file that this change does not touch is reported.
# Binary blobs are scanned the same way, so a legitimate asset passes unless it actually
# contains a secret-shaped byte sequence; `allow` is the documented escape hatch for a
# reviewed one.
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
usage: check-staged.sh            check the staged snapshot (what the next commit contains)
       check-staged.sh --base SHA compare the index with an explicit base commit in CI
       check-staged.sh --help     show this text
EOF
  exit 2
}

against=
if [ "$#" -ne 0 ]; then
  [ "$#" -eq 2 ] && [ "$1" = --base ] || usage
  case $(git rev-parse --show-object-format=storage) in
    sha1) oid_length=40 ;;
    sha256) oid_length=64 ;;
    *)
      echo "check-staged: unsupported repository object format" >&2
      exit 2
      ;;
  esac
  if [[ "$2" =~ ^0{${oid_length}}$ ]]; then
    # A first push has no before commit. Scan the entire index regardless of HEAD.
    against=$(git hash-object -t tree /dev/null)
  elif ! [[ "$2" =~ ^[0-9a-f]{${oid_length}}$ ]] \
    || ! against=$(git rev-parse --verify --quiet --end-of-options "$2^{commit}") \
    || [ "$against" != "$2" ]; then
    echo "check-staged: expected an available ${oid_length}-digit base commit OID" >&2
    exit 2
  fi
fi

ALLOW_FILE=.github/content-exceptions.txt
TAB=$(printf '\t')
FAIL=0
fail() { echo "check-staged: $*" >&2; FAIL=1; }

# Content rules: name<TAB>extended regex. Written so that no definition matches itself
# (for example `(Users|home)` rather than a literal home path); a test scans this file.
rules() {
  printf '%s\t%s\n' \
    home-path '/(Users|home)/[A-Za-z0-9._-]+/' \
    private-key '-----BEGIN[ A-Z]*PRIVATE KEY-----' \
    token '(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16}|sk-[A-Za-z0-9_-]{20,})' \
    email '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}' \
    uuid '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
}
# Paths that must stay local. docs/handoffs/README.md and .env.example are shared.
LOCAL_PATHS='^docs/(PLAN|DECISIONS|PUBLICATION|REPO_AUDIT)[.]md$|^docs/(agents|source)/|^docs/handoffs/[^/]+$|(^|/)[.](local|private|omc|worktrees)/|(^|/)(CLAUDE[.]local[.]md|AGENTS[.]override[.]md)$|(^|/)[.]claude/settings[.]local[.]json$|(^|/)[.]env($|[.])'

local_path() {
  case $1 in docs/handoffs/README.md | .env.example | */.env.example) return 1 ;; esac
  printf '%s\n' "$1" | grep -Eq -- "$LOCAL_PATHS"
}

redact() { printf '%s' "${1:0:4}***"; }

# --- content exceptions ---------------------------------------------------------------
# Read only from the staged snapshot. An absent file means no exceptions, and a
# working-tree copy is deliberately ignored: it is not what the commit would contain.
ALLOW=""
load_exceptions() {
  local text rc
  git rev-parse --verify -q ":$ALLOW_FILE" >/dev/null 2>&1 && rc=0 || rc=$?
  if [ "$rc" -eq 0 ]; then
    # In the index: read the staged blob. A failure here is unexpected, not absence.
    if ! text=$(git cat-file blob ":$ALLOW_FILE" 2>&1); then
      fail "$ALLOW_FILE: cannot read the staged exceptions: $text"
      text=""
    fi
  elif [ "$rc" -eq 1 ]; then
    # Absent from the index (never staged, or staged as a deletion): no exceptions. A
    # working-tree copy is ignored on purpose, because it is not what the commit holds.
    text=""
  else
    # Anything other than "absent" is an unexpected Git failure, reported so an
    # unreadable exception file is never mistaken for "no exceptions".
    fail "$ALLOW_FILE: cannot inspect the staged exceptions (git exit $rc)"
    text=""
  fi
  ALLOW=$text
  local line kind n
  while IFS= read -r line; do
    case $line in "" | "#"*) continue ;; esac
    kind=${line%%"$TAB"*}
    n=$(printf '%s' "$line" | awk -F'\t' '{print NF}')
    case "$kind:$n" in
      allow:4 | email:2) ;;
      *) fail "$ALLOW_FILE: malformed entry: $(redact "$line")" ;;
    esac
  done <<<"$ALLOW"
}
allowed_literal() { printf '%s\n' "$ALLOW" | grep -Fxq -- "allow$TAB$1$TAB$2$TAB$3"; }
# An approved email entry keeps the "Name <email>" shape it had when these were identity
# entries, so the same addresses stay allowed and no wider set of addresses is.
allowed_email() {
  printf '%s\n' "$ALLOW" | awk -F'\t' '$1 == "email" { print $2 }' |
    sed -n 's/.*<\(.*\)>$/\1/p' | grep -Fxq -- "$1"
}
reserved_email() { # RFC 2606/6761 example and reserved names cannot be real mailboxes
  local domain
  domain=$(printf '%s' "${1#*@}" | tr 'A-Z' 'a-z')
  printf '%s\n' "$domain" | grep -Eq '(^|[.])example[.](com|net|org)$|[.](invalid|test|example|localhost)$'
}
email_ok() { reserved_email "$1" || allowed_email "$1"; }

# --- scanning a staged blob -----------------------------------------------------------
# $1 = label, $2 = path, $3 = file holding the staged blob's bytes.
# Matches are reported from subshells, so collect a marker instead of calling fail().
scan_blob() {
  local label=$1 path=$2 blob=$3 name re m out
  out=$(while IFS="$TAB" read -r name re; do
    # -a keeps grep working on binary bytes; -o prints each match on its own line.
    { grep -a -o -E -- "$re" "$blob" 2>/dev/null || true; } | while IFS= read -r m; do
      [ -n "$m" ] || continue
      [ "$name" = email ] && email_ok "$m" && continue
      allowed_literal "$path" "$name" "$m" && continue
      echo "check-staged: $label: $path: $name match $(redact "$m")" >&2
      echo fail
    done
  done < <(rules))
  case $out in *fail*) FAIL=1 ;; esac
}

# --- the staged snapshot --------------------------------------------------------------
# Compare the index with HEAD, or with the empty tree when no commit exists yet. Both
# forms of `git diff --cached` report the paths the commit would change, independently of
# how much of each blob a textual patch would present.
if [ -z "$against" ]; then
  if git rev-parse --verify -q HEAD >/dev/null 2>&1; then
    against=HEAD
  else
    against=$(git hash-object -t tree /dev/null)
  fi
fi

load_exceptions

# Designated local-only / personal paths must not be staged at all.
while IFS="$TAB" read -r status path; do
  case $status in D*) continue ;; esac
  local_path "$path" && fail "staged: local-only path $path"
done < <(git diff --cached --name-status --no-renames --no-ext-diff --no-color "$against")

# Every added or modified path is judged from its staged blob, so a token is seen even
# when Git presents the blob as binary (a NUL byte) or `.gitattributes` marks the path
# `-diff`. Deletions have no blob to read.
blobtmp=$(mktemp)
while IFS= read -r -d '' path; do
  if ! git cat-file blob ":$path" >"$blobtmp" 2>/dev/null; then
    # A blob that cannot be read is never treated as clean.
    fail "staged: cannot read the staged blob for $path"
    continue
  fi
  if [ "$path" = "$ALLOW_FILE" ]; then
    # Approved literal values are read by load_exceptions. Still scan comments and
    # exception paths and rule names, which are outside those literal values.
    awk -F '\t' '$1 == "allow" && NF == 4 { print $2, $3; next }
      $1 == "email" && NF == 2 { sub(/ <[^<>]+>$/, "", $2); print $2; next }
      { print }' "$blobtmp" >"$blobtmp.rules"
    mv "$blobtmp.rules" "$blobtmp"
  fi
  scan_blob "staged" "$path" "$blobtmp"
done < <(git diff --cached --diff-filter=ACMRT --name-only -z --no-renames \
  --no-ext-diff --no-color "$against")
rm -f "$blobtmp"

# A tracked file that .gitignore intends to keep out is a mistake worth failing on.
tracked_ignored=$(git ls-files -ci --exclude-standard)
[ -z "$tracked_ignored" ] ||
  fail "staged: tracked files match .gitignore: $(printf '%s ' $tracked_ignored)"

[ "$FAIL" -eq 0 ] || exit 1
