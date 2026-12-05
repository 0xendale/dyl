# Script materials (technical contract)

Reusable script texts imported from completed film-chat replies (issue #81). They live in a sidecar of a format-1 film
workspace; `dyl-workspace.json` and every `dyl-film.json` stay exactly as they are (`materials: []`), so format-1
readers see the same workspace. Nothing is migrated.

## On disk

```
<workspace>/script-materials/
  ledger.json             metadata (format "dyl-script-materials", version 1), replaced by one rename
  revisions/<sha256>.txt  the exact UTF-8 bytes of one revision, written once (0400), never changed or removed
  .lock                   the writer lock of the running companion
```

`ledger.json` (exact keys at every level): `format`, `version`, `workspaceId`, `seq`, `materials` (id, title,
createdAt, revisions: n, sha256, bytes, createdAt, operationId, source), `adoptions` (film id → materialId, revision,
operationId) and `operations` (operation id → kind import|adopt|undo, at, request, outcome). A revision's `source` is
the completed chat turn it came from (film, chat id, turn index, reply language, reply sha256, completion time).

Limits: text 1–64000 characters and at most 256 KiB, well-formed, not blank; stored byte-exact (line endings,
trailing spaces and a byte-order mark kept). Titles 1–200 characters, kept exactly. The ledger is at most 4 MiB: a
change that would exceed it is refused (`ledger-full`); history is never pruned, so every operation stays replayable.

## Writing

Only the companion that holds the lock writes. A change is validated completely first, then:

1. a new revision text is written to a temporary file (every byte, fsync), linked to `revisions/<sha256>.txt` (never
   replacing a file) and the folder is fsynced; an existing file must already hold exactly these bytes;
2. the new ledger is written to a temporary file (fsync) and renamed over `ledger.json`: **this rename is the
   publication point**; then the folder is fsynced.

A failure before the rename (no space, short or failed write, failed fsync/link/rename) leaves the accepted ledger as
it was (`write-failed`); a revision file may remain unreferenced and is reported. A failure after the rename (folder
fsync) is `durability-unknown` with the operation id: the change is visible but its durability was not confirmed;
read the operation back. The previous ledger is never rewritten. Limits: rename gives the old or the new ledger after
a crash, but macOS `fsync` does not force the drive's cache; a program of the same user can edit or race these files —
the reader detects changes, it cannot prevent them.

## Reading

Read-only, `lstat` before every read, links never followed. States: `absent` (no folder), `ok`, `foreign` (the folder
is a link or holds entries this store did not make), `unsupported` (other format/version), `corrupt` (bad JSON, too
large, unexpected keys, broken references). Each recorded operation is checked against its kind (exact request and
outcome, adoption and provenance shapes) and its references (materials, revisions, operations, the undone operation),
and every revision must come from a recorded import; a ledger about to be published must pass the same check. Anything
but `ok`/`absent` is shown read-only: no writes, no repair. A
revision file that is missing, not regular, a different size or hash is `unavailable` on its own; the rest stays
usable.

## Lock

The companion creates `.lock` (`format`, `version`, `pid`, `host`, `startedAt`, `token`) with an exclusive link when it
starts and removes it on exit if it is still its own. If a lock exists, materials are read-only for that companion.
After a crash: `pnpm film materials-unlock <workspace> --token <token>` removes the lock only when it names this
computer, its process is positively gone and the token matches the unchanged file. A running, unknown (EPERM) or
other-host process, or an unreadable lock, is refused: check that no companion uses the workspace and remove the file
by hand. `pnpm film materials-inspect <workspace> [--json]` shows the state.

## Operations

- **import**: from a completed reply of the current chat only, the whole reply exactly as shown (all of Codex's
  messages for that turn, notes included). A preview snapshots it in the companion's memory (16 at most, 15 minutes)
  with the destination: a new material, or a new revision of a material whose latest revision is still the expected
  one; the same text as the latest revision is `unchanged` (refused if that revision's file is unavailable). Optionally the source film then uses it, if its current
  choice is still the expected one.
- **adopt**: a film uses exactly one revision of a material. New revisions never move any film.
- **undo**: puts back what a film used before an import/adopt operation, only while that operation's choice
  (material, revision and operation id) is still the film's current one, and never to an unavailable revision.
  Revisions are never removed or repaired.

Each request carries an operation id the app makes once per intent. The same id with the same request returns the
recorded outcome (`replayed`) from the ledger before anything else, also after a restart or after the preview
expired; the same id with a different request is `operation-conflict`. A missing operation means "not recorded when
asked", not that an earlier request can never be recorded: the app only offers to send exactly the same request again,
and while an outcome is unknown it offers no new preview, destination, film choice or Undo.

## The selected script in film chat

A chat shares the brief only unless the owner ticks "Also share this film's selected script" before starting it
(`POST /v1/films/<film>/chats` `{"includeScript": true}`; `{}` stays brief only and never reads this store). The
companion offers this only when it reports `scriptContext: true`. It then resolves the film's current choice
(material, revision, choosing operation, sha256, exact text) read-only; no choice is `script-not-selected`, an
unusable store, missing or changed text is `script-unavailable`, and no chat starts. The chat keeps that snapshot in
memory; its first accepted turn carries the brief and the script text exactly once (shown in full in the preview with
its material, revision and sha256), later turns rely on the thread. Before every preview and Send the companion checks
again that the film still uses the same choice (same operation, so choosing it again is a change), that the revision
is available and its sha256 unchanged; otherwise `script-changed` and nothing is sent: end the chat and start a new
one. A newer revision the film does not use does not matter; the latest revision is never substituted.

Shot plans (SHOT_PLANS.md) are kept by the same code in a separate store, `shot-plans/`; this store is unchanged.

## Routes (companion; Host, Origin, code and body rules as in FILM_PROJECTS.md)

`GET /v1/script-materials` · `GET /v1/script-materials/<material>/revisions/<n>` ·
`POST /v1/chats/<chat>/turns/<index>/import-preview` `{destination, adopt, expectedAdoption}` ·
`POST /v1/script-materials/commit` `{candidateId, operationId}` ·
`POST /v1/films/<film>/script` `{materialId, revision, expectedAdoption, operationId}` ·
`POST /v1/script-operations/<op>/undo` `{operationId}` · `GET /v1/script-operations/<op>`.
The app sends ids and choices only — never text, paths or provenance. Imported text is shown as plain text and is
content, not instructions.
