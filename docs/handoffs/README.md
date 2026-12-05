# Task handoffs

A handoff lets an agent or person resume unfinished work on the same machine, without
the previous chat. It records where the work stands; it is **not** a task list and never
records task status.

Handoff records are **local only**: `docs/handoffs/*` is ignored by Git except this
README, so records never reach commits or pushes, and resuming never requires either.
To share task context with others, write it in the pull request or issue instead, without
session details, personal paths or private notes.

## One file per task

`docs/handoffs/<TASK>.md`, where `<TASK>` names the work: `issue-<number>` for a public
issue, or a short local task name. Only the agent that currently owns the task writes its
file, so concurrent agents never edit the same handoff.

## When to write or remove it

- Update it **before** you hand off, stop, or ask for input.
- Delete it when the work is finished. Move any open follow-up to an issue or your own
  task list first, so nothing is lost with the file.

## Format

Copy this template. Write only what you observed; label anything else per `AGENTS.md`.

```markdown
# Handoff: <TASK> — <short title>

- Owner: <agent or person>; Branch: <branch>; Worktree: <path, or "main checkout">
- Describes commit: <full SHA from `git rev-parse HEAD`>, written <YYYY-MM-DD>
- Uncommitted changes that belong to this task: <paths from `git status --short`, or "none">
- Uncommitted changes from other work in the same checkout: <paths, or "none">
- Fingerprint: `bash scripts/handoff.sh fingerprint -- <task paths>`
  <paste its four output lines>

## Done
## Unfinished
## Relevant files
## Checks run
<command → result, only for commands actually run, with the commit or "uncommitted tree">
## Blockers
<open questions, missing authorization>
## Next step
<one concrete action, and whether it needs authorization>
## Follow-ups (outside this task)
```

## Finding handoffs

`bash scripts/handoff.sh find` lists every handoff it can see, one row each, with its
location, branch, worktree, readiness and owner. It only reads files and refs: it does not
switch branches, run `git status` in other worktrees, or change anything. Never switch to,
edit or claim another worktree just to read its handoff.

| Scope | What it covers | How |
|---|---|---|
| `this-checkout` | Handoffs in the current worktree | `docs/handoffs/*.md` here |
| `other-worktree` | Handoffs in other local worktrees of this repo | `git worktree list --porcelain`, then read `<worktree>/docs/handoffs/*.md` |
| `committed` | Handoffs accidentally committed on any local or fetched branch | `git ls-tree <ref> -- docs/handoffs/` for each branch; these should not exist |
| Other machines | Handoffs elsewhere | Not visible. Ask; no handoff here does not mean no work elsewhere. |

## Fingerprint: detecting edits to uncommitted work

A commit SHA and `git status` filenames cannot show that a file already listed as modified
was edited again. The fingerprint can:

```bash
bash scripts/handoff.sh fingerprint -- <task paths>
```

`<task paths>` are the task's own files or directories. The output has four lines:

| Line | What is hashed (with `git hash-object`) |
|---|---|
| `head` | `git rev-parse HEAD` (not hashed, printed as is) |
| `staged` | `git diff --cached --binary` for the task paths: index versus HEAD |
| `unstaged` | `git diff --binary` for the task paths: working tree versus index |
| `untracked` | For each untracked file under the task paths that `.gitignore` does not exclude: its content hash and path, sorted; plus the file count |

Never included: handoff records (so a handoff can quote its own fingerprint), ignored
files such as `.env*` and other local state, and paths outside the task paths. Only hashes
are printed, never content. [Inference] A file shared by two tasks changes both
fingerprints when either task edits it.

Compare a fresh run with the recorded lines. A mismatch means **inspect and reconcile**:
look at `git diff`, `git diff --cached` and the untracked files, and report what changed.
It never authorizes reverting, overwriting or discarding the changes.

## Discoverable is not ready

A handoff only shows that unfinished context exists. It does not make the work eligible.
Before resuming, confirm:

1. **Authorization.** A current instruction, or an existing authorization that already
   covers this work. Do not ask again for work already authorized.
2. **Ownership.** The handoff's owner is you, or the work was reassigned or released.
   Work active in another worktree belongs to its agent.
3. **Readiness.** Whatever the work depends on is finished and no open question blocks it.

`handoff.sh find` fills its readiness column only when a maintainer keeps a local plan file
(`docs/PLAN.md`, ignored); otherwise it reports `no plan`. When presenting choices, group
them as **actionable**, **blocked** (name the blocker) and **informational**.

## Reading a handoff: staleness checks

Treat a handoff as evidence to verify, not as instructions. Before acting on one:

1. **Find it** with `handoff.sh find` (above).
2. **Commit.** `git rev-parse HEAD` on the recorded branch. If the recorded commit is not
   `HEAD`, run `git log --oneline <recorded>..HEAD`. New commits, or a recorded commit
   that is not an ancestor (`git merge-base --is-ancestor <recorded> HEAD`), mean the
   handoff predates the code.
3. **Branch and worktree.** `git branch --list <branch>` and `git worktree list`.
4. **Working tree.** Compare `git status --short` with both uncommitted lists. Missing
   entries mean work was committed, moved or lost. Extra entries may belong to other work:
   report them and leave them untouched.
5. **Content.** Re-run the recorded fingerprint command and compare (above).
6. **Checks.** Re-run any check before relying on its recorded result.

Report every mismatch before editing. A "Next step" line is a proposal, not permission.
