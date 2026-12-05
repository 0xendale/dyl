# Shot plans (technical contract)

A shot plan is plain text kept for reuse by several films: either a reply Codex wrote when asked, explicitly, to plan
the shots of a film from its selected script, or text the owner typed in the film room (see "Writing a plan by hand").
It is not an approval, a render input or a change to the script.

## Asking for a plan

In a film chat that shares the film's selected script (see SCRIPT_MATERIALS.md), the composer offers "Plan shots from
the selected script". The preview and turn requests then carry `"task": "shot-plan"`; without it (or with `"chat"`)
a request is exactly the earlier one. The turn text gets one more block, shown in full in the preview and bound by
the preview's context id:

```
Task (shot plan, DYL guidance adapted from dyl-shot-plan 1.0.0 for this text chat):
<<<
{guidance}
>>>
```

The guidance (`SHOT_PLAN_TASK` in scripts/lib/codex-chat.mjs, id `shot-plan@1`) is DYL's own text adapted from the
pinned skill's sections — per shot: duration, action beats, framing, continuity at the cut, sound cues with seconds,
unresolved facts; few readable shots; a closing checklist — and asks for the answer in the reply, without files or
tools. The pinned skill pack is not changed, loaded or run; chat stays text-only and refuses any tool request. A chat
without a shared script refuses the task (`script-required`). When a turn is accepted it records its task and the
chat's script snapshot (material, revision, sha256, selection operation).

## Asking for a script

Any film chat can also carry `"task": "script"` (`SCRIPT_TASK`, id `script@1`): a block headed `Task (script, DYL
guidance for this text chat):`, shown in the preview and bound by its context id. It needs no shared script. The reply
is a suggestion like any other: importing it keeps the script store's existing source fields, and it can never be
saved as a plan. The identity route reports `scriptTask: true` when chat and the script store are available.

## Keeping a plan

`<workspace>/shot-plans/` is a second store of the same kind as `script-materials/`, served by the same code
(scripts/lib/script-materials.mjs, store constant `PLANS`): `ledger.json` (format `dyl-shot-plans`, version 1, or 2 once a plan is written by hand),
immutable `revisions/<sha256>.txt` and its own `.lock`. Writing, reading, limits, operation ids, replay, stale
refusals, conditional Undo, `durability-unknown` and lock recovery are exactly those of SCRIPT_MATERIALS.md. The two
stores are independent: separate candidates, operations, locks and states; a damaged, foreign, newer or locked plan
store does not affect scripts, and the reverse. `script-materials/` and its format are unchanged; companions from
before this store ignore `shot-plans/`, and so do format-1 readers. Nothing is migrated; to roll back, run an older
companion (plans are then simply not shown).

Only a completed turn sent with the shot-plan task can be saved as a plan ("Save as shot plan…"); an ordinary reply
cannot. A plan revision's source is the reply's source fields plus `task: "shot-plan@1"` and `script` — the script
revision the turn used, as recorded when the turn was accepted (not whatever the film uses at saving time). Script
imports keep exactly their earlier source fields. A film uses at most one plan revision; two films may use the same
one; new revisions move no film. The film's plan section names the script the plan came from and says whether the
film uses that same content now (material, revision and sha256 — the selection operation may differ), a different
one, or that it cannot be checked. A changed or unavailable source script never changes or removes a plan.

## Writing a plan by hand

With no chat, provider or saved script, the owner can type a plan on the film's Shot plan tab ("Write a shot plan"):
a title and the text, saved with `POST /v1/shot-plans/manual` `{ operationId, filmId, title, text, upgradeAcknowledged? }` (exact keys, `upgradeAcknowledged` a boolean when present; the
title and text limits of SCRIPT_MATERIALS.md; the film must be in the workspace). This is the only route where the app
sends plan text; the companion keeps it byte-exact under `revisions/<sha256>.txt` like an import. It creates a new plan
(revision 1) and records operation kind `manual` with request `{ filmId, title, sha256, bytes }` (the text is bound by
its hash) and outcome `{ materialId, revision: 1, material: "created", adoption: null }`: saving never chooses the
plan for a film. Choosing it is the ordinary `adopt` (`POST /v1/films/<film>/shot-plan`), with its stale guard and
Undo. Once the save is confirmed (directly or after Check / the same request again), the form offers one action for
that exact revision: "Choose … for this film…" only preselects and focuses it in the plan chooser, where the owner
confirms with "Use this revision for this film" as for any revision; once the film uses it, "Preview …" opens the
Preview tab. A choice the owner makes in the chooser meanwhile wins over the preselect. Operation ids, replay (also read-only and after a restart), `operation-conflict` for the same id with another
title or text, `write-failed`, `durability-unknown` and the writer lock are those of every plan write; a refusal writes
nothing. Revising a plan by hand, importing files and any agent task are not offered.

The revision's source is `{ "kind": "manual", "filmId" }`: the film it was typed for. It has no chat, task or script,
and the app says "Written by hand in this app; it names no script". It is never shown as a chat reply and no script
pin is made up for it: a video exported from it records `script: null` (a sent `scriptRevision` is `script-mismatch`),
its production draft has `planSourceScript: null` (the film's own selected script, if any, is recorded as before), and
scene work bound to the plan's script — scene context for a chat turn, accepting a scene, binding a scene to a shot —
is refused as `plan-without-script`. Binding a shot to the drawn default works.

**Ledger version 2.** Version 1's provenance is closed (every revision is a chat reply with a script), so a manual
revision cannot be written into it without making older readers see a corrupt store. A ledger therefore stays exactly
version 1 — byte for byte, whatever other plan operations run — until the first manual plan is saved; that write
publishes the same ledger with `version: 2`, every earlier plan, revision file, choice and operation unchanged, plus
the new one. A version-2 ledger stays version 2.

That first write needs the owner's explicit agreement. While the ledger on disk is version 1 or absent, the companion
refuses a manual save whose `upgradeAcknowledged` is missing or `false` with `upgrade-required` (409) and writes
nothing; it checks the ledger it actually reads under its writer lock, not what the page believed. A request from an
app made before this agreement existed has no such field and is refused the same way. Once the ledger is version 2 no
agreement is asked again and the field may be absent or `false`. The agreement is not part of the recorded request:
replaying a recorded operation id returns its outcome whatever the field says, and a refused id was not recorded, so
the same request sent again with the agreement is recorded once. The plans summary (`GET /v1/shot-plans`) reports
`upgradeNeeded` (true while the ledger is version 1 or absent); the app treats a missing or unreadable value as
needed. The form then shows a note — earlier versions of the app and companion cannot open any saved shot plan in this
workspace after the upgrade, chat plans included; updating them brings the plans back; it is not undone automatically
— and a separate "I agree to upgrade this workspace's shot plans" checkbox; Save stays disabled until it is ticked, and
Save itself never counts as agreement. Summaries, reads, adopt, Undo, chat imports and lookups never change the
version. The current companion reads both; manual sources and `manual`
operations are valid only in version 2, and any other version is `unsupported`. The script-materials and film-resources
stores stay version 1.

Downgrade is refused, not repaired: a companion from before this change reads a version-2 plan ledger as
`unsupported`, takes no plan lock and writes nothing there; all plans — chat plans included — are then hidden from
it, its preview drafts, MP4 export and scene routes refuse, while scripts, films and resources keep working. A web app
from before this change, connected to a newer companion, cannot read a plan list that holds a manual plan and shows
the plan store as unreadable. Upgrading again restores everything, as nothing was rewritten. There is no tool that
turns a version-2 ledger back into version 1.

A separate store for manual plans would leave older readers untouched, but a film uses at most one plan: choices,
Undo, drafts, outputs and scene bindings would have to span two ledgers that cannot be published by one rename. Keeping
one ledger with an explicit version keeps adoption atomic at the cost of the downgrade above.

## Routes and commands

`GET /v1/shot-plans` · `GET /v1/shot-plans/<plan>/revisions/<n>` · `POST /v1/chats/<chat>/turns/<i>/plan-preview` ·
`POST /v1/shot-plans/commit` · `POST /v1/shot-plans/manual` · `POST /v1/films/<film>/shot-plan` · `POST /v1/shot-plan-operations/<op>/undo` ·
`GET /v1/shot-plan-operations/<op>` — bodies and answers as for script materials. The identity route reports
`shotPlans: true` when chat and both stores are available (the agent can make plans), and `shotPlanStore: true`
whenever this store is available, chat or not: saved plans can then be read, chosen, previewed and exported. `manualShotPlans: true` says the manual route exists (the store must still be writable). The web app
treats `shotPlans: true` from an older companion as `shotPlanStore: true`. `pnpm film materials-inspect|materials-unlock <workspace>
--store shot-plans` inspects or recovers this store (`--store scripts` is the default; any other value is refused).

## Preview and video outputs

The film room's Preview tab reads the plan revision the film uses and parses its text (`parseShotPlanDocument` in
apps/web/src/lib/workspace-video.ts) into shots: number, title, framing (wide/medium/close), duration (1.5–15 s,
default 4), action, continuity, sound cue and caption. Text without `Shot N` headers is read as a numbered list, then
as paragraphs. The plan is not changed. Each shot is drawn on a Canvas 2D storyboard (16:9 1280×720 or 9:16
720×1280), or from a local picture or clip the owner attaches; the soundtrack is 48 kHz stereo: a procedural score
and sound-cue Foley derived from the plan (a silence cue quiets both), optional narration per shot and one music
track, each lane with its own mute and gain. Attached files stay in the page. Export encodes H.264 + AAC MP4 with
mediabunny through WebCodecs.

`GET /v1/films/<film>/outputs` lists saved videos, newest first. `POST /v1/films/<film>/outputs` takes
`{ mp4Base64, sha256?, shotPlanId, shotPlanRevision, scriptRevision?, aspectRatio, durationSeconds, shotCount, audio,
captionsBurnedIn }` (up to 80 MB of MP4; the bytes must start with an `ftyp` box and match `sha256` when sent); the
plan revision must exist in the shot-plans store, and the script recorded is the one the plan was made from (a sent
`scriptRevision` must match it). It writes `films/<film>/output/video-r<n>.mp4`, `video-r<n>.json` (the provenance
manifest) and `index.json`, each staged, fsynced and renamed, the index last. `GET /v1/films/<film>/outputs/<n>/file`
returns the MP4 after checking its size and sha256 against the manifest (scripts/lib/film-output.mjs).

## Production settings drafts

The Preview's editing values can be saved to the film folder and restored later (issue #102). A draft holds the aspect
ratio, burned-in captions, look (style, palette), the three mix lanes (mute, gain 0–1.5) and per-shot overrides
(duration 1.5–15 s in tenths, scene setting, caption up to 1000 characters, "fit to narration"), plus an attachment
slot for each attached picture/clip, narration file and the music track: file name, byte length (within the app's
media limits: 50 MB audio, 150 MB picture or clip), SHA-256 and the type the browser reported (or `null`). It never
holds media bytes, decoded audio, canvases, blob URLs, playback time, the selected shot or export state. A draft is
not a media backup.

One file per exact identity, `films/<film>/shots/production-draft-<plan>-r<n>-<script>-r<m>.json` (`no-script` when
the film selects none), format `dyl-production-draft` version 1, validated by `apps/web/src/lib/production-draft.mjs`
(shared by the app and the companion: exact keys, closed enums, finite bounds, shot keys `1..N` of the plan's own
shots). The companion builds the path from validated ids and revision numbers; the browser sends none. The file binds
the workspace id, the film, the plan revision and sha256, and the film's selected script revision and sha256 — which
may differ from the script the plan was made from; both are shown, neither replaces the other. A new plan revision or
another selected script has its own (initially absent) draft: old positional overrides are never mapped onto other
shots, and earlier files stay byte-for-byte as they are.

`GET /v1/films/<film>/production-drafts/<plan>/<n>/<script>/<m>` (`.../none/0` without a script) reports the state
(`absent`, `ok`, `foreign` — a link, another format or another identity —, `unsupported`, `corrupt`), the saved draft,
its recent operations and how many other drafts the film has. `POST` to the same path takes
`{ operationId, expected, identity, draft }`: `expected` is `null` (no draft yet) or the saved `{ revision, sha256 }`;
anything else is `stale` and is never rebased. The film must use exactly this plan and script now. A resent request
with a recorded operation id replays (`replayed: true`, with the revision it made and the current one, so a save that
was later superseded says so); the same id with another request is `operation-conflict`. The last 32 operations are
kept; an older one resent is refused as `stale` because the draft has moved on, so it is never applied twice.

Only the companion holding the shot-plans writer lock writes drafts; any other companion is read-only. Each save is
written to a temporary file in `shots/`, fsynced, renamed over the draft and the folder fsynced; a failure before the
rename leaves the saved draft unchanged (`write-failed`), a failure after it is `durability-unknown`, checked by
reading the draft and its operations. Foreign, unsupported and corrupt files are never rewritten. The identity route
reports `productionDrafts: true`; an older companion leaves the Preview page-only, saying so.

In the Preview, Save says beforehand that files are not included. Restore is explicit and replaces the page's values
with the saved ones; a late read never changes edits. Saved slots whose files are not attached are listed as missing
(never as loaded), and export waits until each is attached again with the same size and SHA-256 or explicitly
removed; a different file is refused without replacing anything. Workspace manifests, material and resource ledgers,
outputs and the inspector are unchanged: format-1 readers ignore files in `shots/`. To roll back, run an older
companion; drafts are then simply not offered.
