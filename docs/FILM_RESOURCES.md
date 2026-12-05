# Film resources (technical contract)

Issue #93, slice 1. A workspace-local library of approved rig resources (character, setting, prop) and rig scenes,
and which accepted scene revision each shot of a film uses. It lives in a sidecar of a format-1 film workspace;
`dyl-workspace.json`, every `dyl-film.json`, briefs, the skill pack, `script-materials/` and `shot-plans/` are never
written by it. Nothing is migrated. No agent writes here in this slice: content comes only from the app's built-in
sample kit or a kit file the owner picks, in the same format, after an explicit preview and approval.

## On disk

```
<workspace>/film-resources/
  ledger.json            metadata (format "dyl-film-resources", version 1), replaced by one rename
  blobs/<sha256>.json    canonical JSON of one resource or scene revision (0400), written once, never changed or removed
  .lock                  the writer lock of the running companion (format "dyl-film-resources-lock")
```

`ledger.json` (exact keys at every level): `format`, `version`, `workspaceId`, `seq`, `items` (id, kind
`character|setting|prop|scene`, key, title, createdAt, revisions: n, sha256, bytes, createdAt, operationId, source,
pins), `bindings` (film id → shot number → binding) and `operations` (operation id → kind `publish|bind|undo`, at,
request, outcome). Keys (`[a-z0-9][a-z0-9-]{0,39}`) are unique in the library; a kit entry with an existing key is a
new revision of that item (or `unchanged` when its content is the latest revision's), and a key used by another kind
is refused (`key-conflict`).

- **source** of a revision: `{kind: "kit-import", kit: "sample-paper-room@1", kitSha256}` (the app's file
  `resources/rig-kits/sample-paper-room-v1.json`, never edited once released) or `{kind: "upload", kitSha256}` (a kit
  the owner chose; the hash is of the kit's canonical JSON). Chat replies are not a source in this slice.
- **pins** of a scene revision: one `{role, itemId, revision, sha256}` per cast role (`character`, `setting`, `sheet`,
  optional `arm`), resolved at approval from the scene's `{key, sha256}` cast references to the exact revision with
  that content, in the same kit or among available library revisions. A newer revision of a resource never moves a
  scene; resources have no pins.
- **binding** (shot → choice): a scene `{itemId, revision, sha256, plan, script, operationId}` or the drawn default
  `{default: true, plan, operationId}`. Every choice, including the drawn default and one restored by Undo, carries
  the id of the operation that made it, so no two choices are ever equal: a shot with no entry was never chosen, and
  "the same content again" is still a different choice (no A→B→A confusion for stale requests or Undo).
- A scene binding: `plan` is the shot-plan revision
  the film used when the choice was made (`materialId`, `revision`, `sha256`); `script` is the script revision that plan
  was made from (from the plan store's own provenance, never from the browser). A binding applies only while the film
  uses exactly that plan revision; otherwise it is shown as made for another plan and not used.

Limits (`LIMITS` in apps/web/src/lib/rig-kit.mjs and scripts/lib/film-resources.mjs): kit and request body 256 KiB,
resource 256 KiB, scene 64 KiB, ledger 4 MiB (`ledger-full`, history never pruned), 8 resources and 8 scenes per kit,
64 parts per resource, part side 1–2048 and raster scale 1 or 2, at most 6 million decoded pixels per resource, 64 keys
per track, 8 attach entries, 8 anchors, 16 layers, 4 stances, coordinates ±100000, scene duration 1.5–15 s, shots
1–60, 8 previews held for 15 minutes.

## Formats

All versioned (`format`, `version: 1`) with exact keys; anything else is refused, never rewritten.

- `dyl-rig-resource`: `{format, version, kind, key, title, rig, parts, data}`. `parts` maps ids to
  `{svg, size, pivot, raster?, shadow?: false}`; SVG is embedded text, never a path. Rigs: `paper-biped@1`
  (character; exactly the 20 named parts of the reviewed kit, rig lengths, face layout, 1–4 stances), `paper-room@1`
  (setting; size, paper colour, optional grain part, back/front layers), `folded-sheet@1` (prop; parts
  `panel/flapOut/flapIn`, scale, 1–8 grip anchors, one may follow the flap), `reaching-arm@1` (prop; parts `arm/thumb`,
  scale). A character is only ever this one controlled rig; a flat picture is not a character and is not accepted.
- `dyl-rig-scene`: `{format, version, key, title, cast, duration, stance, attach, tracks, steps, contact?,
  reviewFrames?}`. Tracks come from a closed list (camera, zoom, root, lean, head, gaze, brow, browTilt, legs, scarf,
  both hands and their angles, courier position/angle, letter angle/opening); keys are `[t, value, ease?]` with strictly
  increasing times inside the duration and eases from a closed list. Steps (hand shapes, eyes, mouth) use closed value
  lists. `attach` says who holds the sheet from when (first at 0; the courier needs an arm in the cast).
- `dyl-rig-kit`: `{format, version, title, resources, scenes}` — the unit of preview and approval.

How to author and check a kit for this rig (part roles, coordinates, drawing order, limits, `pnpm kit:check`):
[RIG_KIT_AUTHORING.md](RIG_KIT_AUTHORING.md).

Every scene is also checked against its resolved cast frame by frame at 30 fps: every placement must be finite and
inside the bounds, every anchor and stance must exist, and a declared `contact` must keep the grip within 0.5 px of its
anchor for the whole hold.

### SVG subset

Values: every allowed attribute has its own grammar (`VALUES` in rig-kit.mjs); anything that does not parse is
refused. Numbers are finite decimals (no units except `%` where a length allows it); coordinates and lengths within
±100000 (percentages ±1000%); opacities 0–1; `offset` 0–1 or 0–100%; `viewBox` four numbers with positive size;
`points` an even list of at most 4000 numbers; `stroke-dasharray` `none` or at most 16 numbers; keywords from closed
lists (line caps/joins, fill rules, units, spread methods, filter types, blend modes, composite operators,
`preserveAspectRatio`). Path data is tokenized completely (commands and bounded numbers, starting with a moveto).
Transforms are a list of at most 16 known functions with their exact argument counts, `scale` within ±100 and skew
within ±89°. Filters: the region of a `<filter>` at most −200%..100% offset and 400% size (or ±4096 user units),
`baseFrequency` one or two numbers 0–2, `numOctaves` 1–4, `stdDeviation` 0–50, colour-matrix `values` at most 20
numbers within ±360, `in`/`in2` a source or a result id.


A bounded tokenizer (`svgProblems`), not a sanitizer: content outside the subset is refused. At most 64 KiB, 2000
elements, depth 16, 32 attributes per element, 16 KiB per value, 8 filter primitives. One `<svg>` root with the SVG
namespace, numeric `width`/`height` and a `viewBox`. Elements: `svg g defs path rect circle ellipse line polyline
polygon linearGradient radialGradient stop pattern clipPath filter feTurbulence feColorMatrix feGaussianBlur feOffset
feBlend feComposite feFlood feMerge feMergeNode`. Attributes from a fixed geometry/paint list; no `style`, `class`,
`href`/`xlink:*`, event handlers or other namespaces. `fill`/`stroke` are a colour or `url(#id)`; `filter`/`clip-path`
are `url(#id)` or `none`; every `url(#id)` must name an id in the same document; other values may not contain
parentheses, colons, slashes or quotes. No `&` anywhere (so no entities), no DOCTYPE, processing instruction, CDATA or
text; comments only without `--`. `numOctaves` ≤ 4, `stdDeviation` ≤ 50. In the browser parts are additionally only
decoded as images from object URLs (revoked after decoding, 5 s decode limit), never inserted as markup.

## Writing, reading, lock

Exactly as SCRIPT_MATERIALS.md, with this store's own ledger: validated first; new blobs are written to a temporary
file, fsynced, linked under their hash (an existing file must hold exactly those bytes); then the ledger is written,
fsynced and renamed (the publication point), and the folder fsynced. A failure before the rename is `write-failed`
with the accepted ledger untouched (an unreferenced blob may remain and is reused); after it, `durability-unknown`
with the operation id. One kit is one ledger change: a partly approved kit cannot appear.

Reading never writes and never follows links. States `absent`, `ok`, `foreign` (a link or unknown entries),
`unsupported`, `corrupt` (bad JSON, unexpected keys, broken references, an operation that does not match its kind);
anything but `ok`/`absent` is read-only and never repaired. A blob that is missing or differs in size or hash makes
that revision `unavailable`; it is never used, and a scene whose cast is unavailable cannot be chosen or drawn. The
companion takes `.lock` at start like the other stores (creating the empty folder when absent); a second companion is
read-only. `pnpm film materials-inspect|materials-unlock <workspace> --store film-resources` inspects or recovers it.

## Operations

- **publish** (`POST /v1/film-resources/kit-preview` `{}` or `/upload-preview` `{kit}`, then
  `POST /v1/film-resources/commit` `{candidateId, operationId}`): the preview validates the kit completely, resolves
  every scene's cast and returns the kit content with each entry's effect, hash and size; nothing is written. Approval
  checks again (a library that moved on since is `stale`, a cast that became unavailable is `pin-unavailable`).
- **bind** (`POST /v1/films/<film>/shot-scenes` `{shotNumber, scene: {itemId, revision} | null, plan, expected,
  operationId}`): `expected` is the operation id of the shot's current choice (null only when it was never chosen). With a scene, the film must use
  exactly `plan` now (`plan-changed`), the plan revision and the script it was made from must be available with those
  hashes (`plan-unavailable`, `script-unavailable`) and the scene and all its pins must be available
  (`pin-unavailable`). `scene: null` explicitly sets the shot back to the drawn default. Other shots are untouched.
- **undo** (`POST /v1/resource-operations/<op>/undo` `{operationId}`): only while that bind's choice (by operation
  id) is still the shot's current one (`undo-conflict`), records the bind's previous choice again as a new choice made
  by the undo (the drawn default when the bind was the shot's first choice), never to an unavailable revision.

Operation ids, replay (`replayed`), `operation-conflict`, `GET /v1/resource-operations/<op>` and lost answers behave as
in SCRIPT_MATERIALS.md. In the app each write (approval, scene choice, Undo) keeps its exact request and operation id
until its outcome is known; while it is unknown no other write is offered, Check reads that operation id and Send
again repeats the exact request (replayed if it was recorded); a named refusal ends it. A damaged ledger of any shape
reads as `corrupt`, never as an error of the reader. `GET /v1/film-resources` lists items, revisions (with availability, source and pins) and
bindings; `GET /v1/film-resources/<item>/revisions/<n>` returns one revision's content, re-checked against its hash
and format. The identity route reports `resources: true` whenever the store is served, independent of chat. Same Host,
Origin, connection-code and body rules as every other companion route; there is no route that reads a path.

## Scene data from the agent chat (slice 2)

A fixed task, `scene-data@1` (`SCENE_DATA_TASK` in scripts/lib/codex-chat.mjs), asks the film chat for ONE shot's
motion as a `dyl-rig-scene` JSON object for the reviewed paper rig. It is text only: no tools, no SVG, no code; the
chat's no-tools profile and provider handling are unchanged, and a message without the task is exactly the earlier
one. A scene-data turn has its own system instructions (`SCENE_DATA_INSTRUCTIONS`: scene data, not a script; one
```json block; the brief, script, plan and earlier messages are story material), used as Claude Code's per-turn
system prompt and shown exactly in the preview (bound by the context id). Codex and Antigravity keep the general
instructions their conversation started with (and the preview says so); the task block states the same precedence for
every provider. A scene-data turn's view records its shot number, so a retry is prepared for that shot. Ordinary
turns keep the general instructions byte for byte. Instructions cannot guarantee a model's answer; the checks below
decide. The identity route reports `sceneTask: true` when chat, the script and plan stores and this store are served.

- **Context.** Preview and turn requests carry `"task": "scene-data"` and `"shotNumber": "1".."60"` (only together).
  The companion builds the context from the stores at Preview and again at Send (`sceneContext`): the selected shot;
  the plan the film uses (identity, selecting operation id and its exact text); the script the film uses (identity
  and selecting operation id; the chat must share that script, as for planning); every approved, available
  resource's latest revision (key, sha256, rig and rig facts: stances, arm lengths, anchors, room size and layers; no
  art); and the operation id of the shot's current choice. The shot must exist in that plan as the app itself splits a plan into
  shots (apps/web/src/lib/plan-shots.mjs, shared with the parser), otherwise `shot-not-in-plan` before anything is
  sent; a scene `bind` checks the same. It is shown in full in the preview and bound by the
  context id, so re-selecting the same plan or script (a new operation), a newer resource revision or any change of
  the shot's choice refuses Send (`context-changed`). The browser sends ids and choices only.
- **Chosen cast (#98).** A companion that reports `sceneCast: true` also takes `"cast": {"character", "setting",
  "sheet", optional "arm": {"itemId", "revision"}}` with the task (exact keys; a UUID and an integer revision only;
  anything else is `bad-request`). The companion resolves each reference to the exact approved revision, checks its
  kind and rig for the role (`cast-invalid`) and its content (`pin-unavailable`/`revision-unavailable`), and shares
  only those revisions, role by role, with a still example built from them; a newer revision nobody chose changes
  nothing. The turn records the references and its view shows them (`cast`), so a retry uses the recorded shot and
  cast; candidates must use each role's chosen revision. The choice is not stored: only accepting a scene pins it, in
  that scene revision as before (no new ledger field, operation or file). The app derives a default read-only from
  the shot's accepted scene, else from the film's most recently recorded scene binding (ledger operation order,
  `recentScene` in the summary; a scene restored by Undo is recorded by that undo, so it counts as the most recent),
  else none; the summary also gives each resource revision's `rig`. A failed library read is shown as such with a
  retry that keeps the current choice and draft; nothing is derived from a library that was not read. The app offers
  shot motion only with `sceneCast`, so it never falls back to the whole library; a request without `cast` (an older
  app) gets the whole-library context above.
- **Candidates.** `POST /v1/chats/<chat>/turns/<i>/scene-preview` `{}` looks the reply up in the chat host: only a
  completed turn sent with this task, with the context snapshot recorded when the turn was accepted. The reply must
  hold exactly one ```json block (or be one JSON object); the scene must pass `sceneProblems`, name only resources of
  that recorded manifest (exact key and sha256) that are still available, and pass every frame with the cast
  (`castProblems`); its key may not belong to a resource of another kind. Refusals (`scene-invalid` with up to 10
  problems, `key-conflict`, `pin-unavailable`, `source-unavailable`) write nothing. A reply without a ```json block is refused as prose
  (nothing is saved; the app explains and can prepare, never send, a new request for the same shot). One block with
  CRLF line ends or an upper-case label is the same block; two blocks, or anything else, are refused. The context also
  lists only the approved resources and an exact minimal still example built from them, and asks for
  `{"unsupported": "<what is missing>"}` (in the same newline-fenced ```json block) when the shot needs people, places or objects the kit does not have; that
  answer is refused as `scene-unsupported` with its text, so a story the reviewed one-character kit cannot show is
  reported, never substituted. A valid candidate is held in
  memory (as kit previews) and returned with its effect, the shot's current choice, its pins and numeric diagnostics
  (`motionDiagnostics`: contact gap, target misses, hand travel, joints in a 16:9 view). The assistant sees none of
  this unless the owner shares it; it never sees frames.
- **Accept.** `POST /v1/film-resources/scene-accept` `{candidateId, operationId}` records one `accept` operation: the
  scene revision (new item, new revision or unchanged by key and content) and the shot's choice, in one ledger change.
  It is refused while the film's plan or script selection (by operation id) differs from the turn's (`plan-changed`,
  `script-changed`), the shot's current choice is not the one the turn saw (`stale`), or a pinned resource is
  unavailable (`pin-unavailable`). The scene revision's source is `{kind: "chat-reply", filmId, chatId, turnIndex,
  responseLanguage, replySha256, completedAt, task: "scene-data@1"}`, valid only on scene revisions; approved resources
  keep their kit-import/upload sources. Replay, lost answers (Check/Send again), restart and Undo (an `accept` is an
  Undo target like a `bind`) follow the operations above. In the app, an acceptance whose outcome is unknown keeps its exact
  request (candidate and operation ids) and fences ending the chat and opening another candidate until Check or a
  resend settles it. "Ask the agent for this shot's motion" ticks script sharing before Start (the owner may untick
  it); a chat that shares only the brief cannot take the task and says how to start one that can.

## Preview and export

The film's Resources tab shows the library and the draft of a kit (entries, effects, hashes, and every scene drawn
from the draft's own content) with Approve and Discard. On the Preview tab, a shot with an applicable binding is drawn
by `drawRigFrame` (apps/web/src/lib/rig-render.ts) from exactly its pinned revisions, re-validated in the browser,
and lasts the scene's duration; `drawShotFrame`'s optional `rig` and the exporter's optional `rigs` give preview and
MP4 export the same frames. Shots without a binding keep the procedural drawing, picture/clip attachments, narration,
mix and output history unchanged. A binding whose content cannot be drawn shows the shot as unavailable and export
waits; the drawn default is never substituted for an accepted scene. While the library has not been read yet, or
cannot be read (unreachable, `corrupt`, `foreign`, `unsupported`), the film's choices are unknown: preview draws a
held card and export is disabled until a read succeeds (Check again). Each refresh re-checks the availability of every
bound revision and its cast, so a frame loaded earlier is not used once its content is reported unavailable. Library
changes made on the Resources tab refresh the Preview tab in place, keeping its local edits and attachments. Older
companions (no `resources` capability) keep the earlier behaviour. Output manifests are unchanged in this slice
(they do not yet record scene pins).

Rollback: run an older companion; it ignores `film-resources/` (as format-1 readers do), and shots are then drawn as
before.
