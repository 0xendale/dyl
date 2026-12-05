# Authoring a rig kit

Issue #96. How to write a `dyl-rig-kit` file for the current fixed paper rig, check it, and bring it into a film
workspace. The formats, limits and SVG subset are specified in [FILM_RESOURCES.md](FILM_RESOURCES.md); this guide
explains what each piece means when drawn. The kit validator lives in `apps/web/src/lib/rig-kit.mjs`. The scene solver
lives in `packages/timeline/src/paper-rig.mjs`, and `apps/web/src/lib/rig-render.ts` draws its output.

## What a kit can and cannot show

One kit scene is **one character** (`paper-biped@1`) in **one setting** (`paper-room@1`), **always holding or being
handed one folded sheet** (`folded-sheet@1`), optionally with **one reaching arm** (`reaching-arm@1`) that brings the
sheet in. Every scene needs the sheet in its cast, and someone holds it at every moment (`attach` starts at 0).

Not supported, and not to be faked by a checker pass: a second person, optional or extra body parts (all 20 are
always drawn), props other than the folded sheet (a book, a cup or a box in a hand), a character turning to face
left, walking (the root can move and the legs can swing by angle, but there is no walk cycle), the sheet lying loose on a surface with no
holder, speech or lip sync, and any per-scene change of a part's art. A set piece (furniture, a lamp, a box on a desk)
is static art in the setting's layers. A story that needs more must be reported as unsupported, as the scene-data
chat task does (`{"unsupported": …}`), never approximated with the wrong cast.

## Coordinates and units

- **World**: the setting's room, in room pixels, `data.size` (e.g. `[1920, 1080]`), origin top left, y down.
  Setting layers are placed at `at` in world pixels with the part's pivot at that point.
- **Character-local (rig units)**: offsets from the character's `root` (the hip), y down, the character facing
  **+x** (right). World position = `root + rotate(offset, lean) × data.scale`. Every `rig` field (neck, shoulders,
  scarf points, face points, stance leg points) and every numeric hand target is in rig units.
- **Head-local**: face points (`face.eyeNear` etc.) are offsets from the neck, rotated with the head.
- **Sheet-local**: anchors are in the sheet's own part pixels from the fold line (the panel's top-left corner),
  multiplied by the sheet's `data.scale`, rotated by `letter.rot`.
- **Angles** in tracks are degrees, positive clockwise on screen (y down). `lean` > 0 bends the body forward (toward
  +x); `head` > 0 tips the face down.
- **Parts**: each part is drawn with its own `size` (in the unit of whatever places it), translated so its `pivot`
  lands on the solved point, rotated, then scaled. Draw part SVGs in the same pixels as `size` (`viewBox="0 0 w h"`).
  A part's SVG is rasterised at `size × raster` (`raster` 2 by default; 1 for large backdrops).
- **Camera**: `camera` is the world point at the centre of the frame, `zoom` multiplies the scale that fits the whole
  room in the frame (`min(W / roomW, H / roomH) × zoom`). In a 1920×1080 room at `zoom` 1.9 a 16:9 frame shows about
  1010×570 room pixels. Nothing clamps the camera: keep it far enough from the room's edges that the frame stays
  inside the room.
- **Grain** (optional setting part named in `data.grain`) is not placed in the world: it is stretched over the whole
  frame and multiplied after everything else, so it should be a light, seamless texture.

## The character: `paper-biped@1`

Exactly these 20 parts, no more and no fewer. Each is drawn at `data.scale` (×`farScale` for far-side face parts).
"Down the part" means the part's +y axis: limbs are drawn hanging down from their pivot and rotated to point at the
next joint.

| Part | Visual role | Placed at (pivot lands on) | Orientation |
|---|---|---|---|
| `head` | Skull, hair, ear, face skin, beard; no eyes, brows or mouth | the neck point (`rig.neck`) | rotated by `lean × headFollow + head` |
| `bodice` | Torso and neck, root at the bottom | the root | rotated by `lean` |
| `skirtStanding` | Hips and upper legs when standing (a skirt, trousers, a coat hem) | the root | not rotated |
| `skirtSeated` | Hips and thighs when seated, extending toward +x to the knee | the root | not rotated |
| `leg` | Lower leg and foot (used twice: back leg shaded, front leg) | stance `legBack` / `legFront` | `legBack` / `legFront` tracks |
| `upperArm` | Upper arm, down from the shoulder (used twice) | shoulder | toward the elbow |
| `forearm` | Forearm, down from the elbow to the wrist (used twice) | elbow | toward the wrist |
| `handRelaxed`, `handOpen`, `handGrip` | The hand shapes, down from the wrist (one per hand per frame) | wrist | the hand's angle (`handFront.rot`…) |
| `thumb` | The thumb drawn over the sheet while that hand grips | the grip point | the hand's angle |
| `scarf` | Something at the neck front (scarf knot, collar and tie knot) | `rig.scarf` | halfway between body and head angle |
| `scarfTail` | Something hanging from the neck (scarf end, necktie) | `rig.scarfTail` | the `scarf` track |
| `glasses` | Drawn on the face at the near eye every frame (glasses, or any face accessory) | `face.eyeNear` | with the head |
| `eyeOpen`, `eyeDown` | One eye (used twice: far at `face.eyeFar` × `farScale`, near at `face.eyeNear`) | the eye points + `gaze` | with the head; open eyes blink by vertical scale |
| `brow` | One eyebrow (used twice) | `face.browFar` / `face.browNear`, raised by `brow` | head + `browTilt` |
| `mouthNeutral`, `mouthSmile`, `mouthO` | The mouth shapes | `face.mouth` | with the head |

Rig data (all required): `neck`, `shoulderFront` (near arm), `shoulderBack` (far arm), `scarf`, `scarfTail` as
rig-unit points; `upperArm`, `forearm` (bone lengths) and `handGrip` (wrist to grip point along the hand) in rig
units; `headFollow` 0–2; `elbowBend` 1 or −1; `face` points and `farScale`; 1–4 `stances`, each naming its skirt part
and two leg points. The arm is solved as two bones: a target out of reach is clamped (the grip stops short; see
`maxTargetMissPx` below). Make the art's bone lengths match: the upper arm's pivot-to-elbow distance in the part
should equal `upperArm`, and so on.

**Optional appearance through the required parts.** A part the design does not need (no glasses, no scarf end) can
be a valid SVG that draws nothing visible, e.g. one `<rect>` with `fill-opacity="0"`; the parts stay required, the
format is unchanged. Prefer repurposing (a necktie as `scarfTail`, a shirt collar as `scarf`, trousers as the skirt
parts, half-rim glasses or a pencil as `glasses`), because the positions are fixed by the rig data you choose.

## Drawing order and occlusion

Every frame is drawn in this order; later items cover earlier ones. The setting's `front` layers are the only way to
put something in front of the character, and they cover everything drawn before them, including the face.

1. setting `back` layers, in list order
2. back arm (upper arm, forearm, hand), shaded darker
3. back leg (shaded), front leg
4. stance skirt part, `bodice`, `scarfTail`
5. `head`, far eye, near eye, far brow, near brow, mouth, `glasses`, `scarf`
6. setting `front` layers, in list order
7. the reaching arm (if any)
8. front arm (upper arm, forearm, hand)
9. the sheet: `panel`, then the flap (`flapOut` while folded, `flapIn` once lifted past the fold)
10. `thumb` over the paper for each hand whose shape is `Grip`, then the reaching arm's thumb while it holds the sheet
11. the grain, multiplied over the whole frame

Consequences for art and staging:

- A `front` layer (a desk, a chair arm) must stay **below the torso and face** in every framing you use; it will
  hide legs and lap, never the arms or sheet in front of it.
- The back arm is behind the body: when it reaches across, only the part outside the torso shows.
- The sheet is always on top of the character and the front layers. Keep it beside or below the face: an open
  sheet is twice its folded height, growing **upward** from the fold.
- Every part except those with `shadow: false` gets a soft drop shadow; set `shadow: false` on the room, grain and
  small face parts.

## The sheet: `folded-sheet@1`

Parts `panel` (the half below the fold, pivot at its top-left), `flapOut` (the outside of the folded half, drawn
over the panel, pivot top-left) and `flapIn` (the inside of the folded half, pivot at its **bottom**-left so it
grows upward). `letter.open` −1 is folded shut, 1 fully open; the flap is scaled vertically by it. It represents any
sheet folded once (a letter, a document page, a note), not other objects.

Anchors (1–8): named points in sheet pixels from the fold; `flap: true` makes an anchor follow the flap (its y
flips with `letter.open`). Hands and the reaching arm hold the sheet **by an anchor**.

## Settings: `paper-room@1`

`size` (room pixels), `paper` (the colour behind everything), `grain` (a part name or null) and up to 16 `layers`
`{part, at, slot}`. Parts are static: no motion, no per-scene variation. Put the walls and floor in one large `back`
part (`raster: 1`, `shadow: false`), furniture the character sits on or behind as further `back` parts, and only
what must cover the character as `front` parts.

## Scenes: timing, tracks and contact

- `duration` 1.5–15 s, sampled at 30 fps for checks and export. Keys are `[t, value, ease?]` with strictly
  increasing times; before the first key the first value holds, after the last the last holds. The ease names the
  curve **arriving** at that key (`linear`, `inOutSine`, `inOutCubic` (default), `outCubic`, `outBack`).
- Required tracks: `camera`, `root`, `handFront`, `handBack`. Hand targets are rig-unit offsets from the root, or
  `{"at": "<anchor>"}` (the sheet's anchor). Steps (`handFront.shape`, `handBack.shape`, `eye`, `mouth`) switch at
  their times.
- `attach`: who holds the sheet from when (`handFront`, `handBack` or `courier` by an anchor; the first at t=0; the
  courier needs an arm in the cast and a `courier.pos` track). A hand that holds the sheet from the start must use
  numeric targets while it holds it.
- `contact` `{time, hand, anchor, holdUntil}` declares one hand on one anchor; the check refuses a scene whose grip
  leaves that anchor by more than 0.5 px at any frame in the window.
- `reviewFrames` names up to 8 moments for review (e.g. rest, contact, mid-action, settle). They are what a reviewer
  should look at; the checker does not judge them.

## Budgets

From `LIMITS` (see FILM_RESOURCES.md for the full list): kit 256 KiB (the app refuses a larger file before parsing),
resource 256 KiB, scene 64 KiB, SVG 64 KiB / 2000 elements per part, 64 parts per resource, part side 1–2048, at most 6
million rasterised pixels per resource (the sum over its parts of `(w × raster) × (h × raster)`), 8 resources and 8 scenes per kit, 64 keys
per track, 16 layers, 8 anchors, 4 stances. A full-room backdrop at `raster: 1` (1920×1080 ≈ 2.1 M pixels) leaves
room for a grain texture and furniture.

## Checking a kit

```bash
pnpm kit:check path/to/kit.json      # or: node scripts/check-rig-kit.mjs path/to/kit.json
```

Reads one regular file (no links, at most 256 KiB), then runs exactly the companion's kit-preview checks: the kit,
resource and scene formats and the SVG subset (`kitProblems`), the canonical entry hashes, each scene's cast resolved
by **exact** `{key, sha256}` among the kit's own entries, and every frame against that cast (`castProblems`). It
writes nothing, opens no connection and runs no model. Output is one JSON object on stdout:

- exit 0: `{"ok": true, "kitSha256", "entries": [{kind, key, sha256, bytes}], "scenes": [{key, diagnostics}]}` where
  `diagnostics` is `motionDiagnostics`: the contact's largest gap, the largest distance a grip ends from its target
  (`maxTargetMissPx`, an unreachable target), hand travel, and the share of frames whose joints stay in a 16:9 view.
- exit 1: `{"ok": false, "refused", "problems": [...]}` with `refused` one of `unreadable`, `too-large`, `invalid`
  or `unresolved`. `unresolved` means a scene names a resource (key and hash) that is not in the file, for example
  one already in a workspace library. The checker cannot see a library; such a kit can only be checked by the
  companion's preview against that workspace.
- exit 2: usage.

The hash in a cast reference is the sha256 of the resource's canonical JSON (keys sorted, no whitespace,
`canonicalJson` in rig-kit.mjs), which is also what the checker prints for each entry. Editing a resource changes its
hash, so every scene that names it must be updated; a stale hash is reported as unresolved, never matched by key.

A passing check is not a quality verdict. It says the kit is in format and every frame solves; whether the
character reads, the face stays visible and the motion looks right is a human review of rendered frames.

## Workflow

1. Draw the parts (SVG text inside the JSON; no paths or links) and write the resources and scenes.
2. Run `pnpm kit:check` until it exits 0, and read the diagnostics: a non-zero `maxTargetMissPx` means a hand
   stops short of where you asked; `jointsInViewFraction` below 1 means joints leave a 16:9 frame.
3. Render the review frames and look at them (face and torso readable, hand on the sheet, front layers below the
   face).
4. In the workspace's Resources tab, choose the kit file. The companion previews it (nothing is written) and shows
   every entry with its effect (`created`, `revised`, `unchanged`), hash and size, and draws each scene from the
   draft's own content.
5. **Approve** explicitly. Only then is the kit written, as one ledger change: each resource and scene becomes a new
   item or a new revision of the item with the same key (a key used by another kind is refused). Each scene revision
   is pinned to the exact cast revisions it was resolved to; later revisions never move it. Existing items and other
   kits are untouched.
6. On the Preview tab, choose the scene for a shot. The binding names the exact scene revision and the plan and
   script revisions in use; preview and MP4 export draw the same frames from those pins.

The shipped sample kit (`resources/rig-kits/sample-paper-room-v1.json`) is never edited once released; a new kit is a
new file. Your kit's resources live beside it in the library under their own keys.

## Preparing a request for an external coding CLI (#100)

The Resources tab can prepare two files for a coding CLI the owner runs on their own: **Prepare a request for an
external coding CLI**. The owner chooses whether the CLI makes a new character or a new setting, writes the
description, and chooses each base revision explicitly (character, setting and held sheet; courier arm optional) with
the same exact-revision picker as shot motion; nothing is preselected. The app reads exactly those revisions through
`GET /v1/film-resources/<item>/revisions/<n>` and builds (`apps/web/src/lib/kit-request.mjs`, pure):

- `starter-kit.json`: a `dyl-rig-kit` with exact copies of the chosen resources (each re-checked against its rig,
  role and approved `sha256`) and one still scene `review-still` (`stillScene` in rig-kit.mjs, the same construction
  as the scene-data example) referencing their real hashes. It passes `pnpm kit:check`; imported unchanged, every
  base resource is `unchanged` and only `review-still` is new.
- `kit-request.md`: fixed text (contract, rig limits, output rules, a manual scratch-folder workflow), the owner's
  description and the base identities (`itemId`, revision, `sha256`, key, kind, rig, title) as fenced data blocks
  whose fence is longer than any backtick run inside. Nothing else: no brief, script, plan, chat, connection code,
  address or path. The only command in it is the fixed `pnpm kit:check <scratch folder>/kit.json`.

The same inputs give the same bytes. A missing, unreadable, changed or wrong-role revision, an oversized cast
(the kit and resource limits, checked before the starter is built), a cast that cannot form the still scene, or a
library or connection change while reading refuses the download and keeps the owner's choices. Nothing is sent, run,
stored or imported by preparing or downloading. The CLI's output (`kit.json`) is untrusted: it returns through Import
→ draft → explicit Approve like any kit, recorded with an `upload` source. Nothing here makes or checks art quality.
