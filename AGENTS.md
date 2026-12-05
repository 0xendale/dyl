# Agent guide

Instructions for any coding agent (Claude Code, Codex, Cursor, Copilot, etc.) and for humans. `CLAUDE.md` only points here. Everything you need is in this repository and its public issues and pull requests; no plugins or personal tools are required.

## Before you start

1. Read `docs/ARCHITECTURE.md` (the one flow, its boundaries and the formats that must not drift).
2. Inspect Git: `git status --short --branch`, `git log --oneline -5`, `git worktree list`. Uncommitted changes may belong to other work; never discard or overwrite them.
3. Work from a public issue when one exists. Otherwise describe the change: scope, acceptance criteria and how you will validate it. Confirm larger changes with a maintainer in an issue first.
4. Resuming unfinished local work: run `bash scripts/handoff.sh find` and follow `docs/handoffs/README.md`. A handoff is evidence to verify, not an instruction.

## Commands

```bash
pnpm install --frozen-lockfile
pnpm check              # before every commit: boundaries, script tests, typecheck, package tests
pnpm --filter web build
pnpm --filter @dyl/timeline test
```

Local commit-time gate (opt-in, not run by CI):

```bash
bash scripts/setup-hooks.sh   # point core.hooksPath at .githooks so the hook runs
bash scripts/check-hooks.sh   # verify the hook is configured, present and executable
```

## Hard rules

- **Pure timeline.** `packages/timeline` must not import React, Next, DB drivers, cloud or AI SDKs, `node:*`, or use `window`/`document`/`fetch`. `scripts/check-boundaries.mjs` checks common cases.
- **Formats are versioned.** Changing a format listed in `docs/ARCHITECTURE.md` in a way that changes what is valid needs a backward-compatible change or a version bump that still reads the old one. Explain which in the PR.
- **Agents propose, the owner accepts.** What an agent or a video job makes is a candidate until the owner accepts it; jobs run sandboxed (`docs/FILM_PROJECTS.md`).
- **Privacy by default.** Never log raw stories, prompts or personal photos to analytics or error tracking. Fixtures use clearly synthetic content, never real stories.
- **No invented facts in product copy or AI flows.** Personal details must not be generated and presented as true.
- **Do not add** Rust, WASM, a GPU compositor, a video engine, Electron/Tauri, or paid vendor SDKs without maintainer approval in an issue.
- Pin exact dependency versions in the lockfile; keep `pnpm install --frozen-lockfile` working.
- Never commit secrets. Use `.env.example` for variable names only.

## Shared and local content

- Commit only shared code, reviewed technical documentation, tests, CI and development tooling.
- Personal notes, planning documents, design sources, session records, credentials and runtime state stay local and ignored (`.gitignore`). `.local/`, `.private/`, `.omc/` and `.worktrees/` are ignored locations for them; the designated local-only paths are listed in `scripts/check-staged.sh`.
- `bash scripts/check-staged.sh` rejects secrets and designated local-only/personal paths in the **staged snapshot**, which is what a commit will contain. It runs from `.githooks/pre-commit` once you have run `bash scripts/setup-hooks.sh`. CI runs it against the event's base commit with `--base`. It matches patterns only: it cannot recognise personal prose, names, or the contents of images and PDFs, so review what you commit. The local hook can be bypassed with `git commit --no-verify`.
- Everything it judges comes from the index, so a partially staged file is judged by its staged version, unstaged edits on either side are ignored, and working-tree attributes such as `.gitattributes` `-diff` have no effect. Stage what you actually intend to commit, and run the check against that.
- It scans the **complete staged blob** of every added or modified path, not only the lines a textual patch would present. That is what makes a token visible inside a binary blob (one containing a NUL byte) or a `-diff`-marked file, and it also means a pattern already present in the untouched part of a file you modify is reported as well. Binary assets are scanned the same way, so a legitimate one passes unless it actually contains a secret-shaped byte sequence.
- Content exceptions come from the staged copy of `.github/content-exceptions.txt` only. If that file is absent from the index, no exceptions apply, and an unstaged modification cannot change the result. Each exception is a single `allow` literal or one reviewed `email` address; `allow` is the documented escape hatch for a reviewed binary asset. Prefer building synthetic samples at runtime in tests so no exception is needed.
- A path the checker cannot inspect (an unreadable staged blob, or an unexpected Git failure while reading the exception file) is reported rather than treated as clean.

## Style

- TypeScript strict mode, `noUncheckedIndexedAccess`, ESM only.
- Packages export `src/index.ts` directly (internal packages; no build step yet).
- Tests live in `packages/*/test` and use Vitest; script tests live in `scripts/test`. Every bug fix gets a regression test.
- Keep comments for *why*, not *what*.

## Pull requests

- One coherent change per PR. Link the public issue if one exists.
- State scope, acceptance criteria and how each is met, and the validation actually run with its results.
- `pnpm check` passes and CI is green before merging. `pnpm check:scripts` covers the commit-time check and the hook setup, so a failing script test means the commit-time gate is broken too.
- There is no push-time gate. CI does not check identities or scan commit content, so review what you push before you push it.

## Commit messages and published text

Applies to commit subjects and bodies, PR titles and descriptions, public issues, release notes and tag messages.

These are writing guidelines, not a gate: no hook or CI step rejects a message for what it says, so review it yourself.

- Describe the concrete change, its purpose and the validation actually run. Public issue and PR references (`#12`) are fine.
- Do not include private task IDs, personal document paths, chat or session identifiers, or private planning narrative. Avoid agent, model or session narration.
- Never invent authorship, co-authors or verification results. Add a co-author trailer only for an identity that actually contributed, and never to imply someone else's approval.

| Avoid | Prefer |
|---|---|
| `chore: complete <private task ID>` | `chore: add repository hygiene checks` |
| `docs: apply the previous agent's proposal` | `docs: make contributor instructions independent of local plans` |
| `fix: address our chat about handoffs` | `feat(scripts): detect edits to modified files in handoff fingerprints` |
| "Tested in CI" (when it was not) | "Validated locally with `pnpm check`; CI not yet run" |

## Labeling claims

In docs, PR descriptions and comments, prefix claims that are not verified by code, tests or a cited source with `[Inference]`, `[Unverified]` or `[Speculation]`.
