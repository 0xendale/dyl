# Craft sheet for painted short films (9:16, 20–60 s)

Numbers measured from studied short-video work and agent video tools (HyperFrames, claude-shorts, claude-animated-shorts,
ghost-editor, ffmpeg-skill, parallax-doc). They are defaults to break when a shot is better for it. Frames are at 24 fps.

## Story

- About 3 words a second of speech in total: a 30 s film carries roughly 80–100 spoken words, often far fewer.
- The hook is on screen in frame 0 (never black, never a fade up): the most arresting picture, and a line or question
  that makes the end necessary. Hook done by 1–3 s; setup by 4 s; one turn; the peak just before the end.
- One sentence or one action per shot. Never narrate what the picture already shows.
- Hold a 0.3–0.75 s pause before the payoff line. Hold the last line at least 2 s.
- End on an image that leads back into frame 0, so a replay feels like one film (a 0.5 s blend into the opening look).

## Camera (the compositor's grammar)

- Big jumps are hard cuts. Every other move is an eased glide of 18–40 frames (smootherstep, the fastest speed in the
  middle), peak speed about 35 px a frame at 1080 wide.
- Never hold still for 4 frames or more: every hold creeps in at 0.15–0.35 % a frame, 0.6 % on a punch word.
- A push across a whole shot goes from 1.0 to between 1.1 and 1.6. Camera eases are sine in-out.
- Depth: 3–5 layers per shot driven by one camera value times a per-layer factor (far plate 0.2–0.4, mid 0.6–0.8,
  characters 1.0, foreground 1.2–1.5).
- Impact shake: about 3 px, flipping sign every frame, gone within 7 frames. Rolls at most 4–5°. No hand-held float.

## Acting

- A reaction (an expression swap, a blink, a look) lands 0–3 frames before the word it answers.
- Blinks every 0.5–2.3 s, 4 frames each (half, shut, shut, half), plus one on every expression swap.
- The mouth follows the voice loudness, leading it by 0–1 frame. Mouths of listeners stay closed.
- Characters on twos (each pose held 2 frames); the camera stays on ones.

## Cuts and transitions

- Most cuts are hard cuts (in measured top reels, 113 of 119). Median shot about 3 s; 2–6 s in a story.
- Dip cut: darken about 40 % for 3 frames, then cut. Dive: push to 2.5× over 1.45 s with blur rising to 16 px in the
  last 0.7 s; the next shot starts 0.3 s early at 18–20 px blur and sharpens over 0.7 s.
- Object wipe: a soft foreground object 1.5–2× the frame height, blurred 7–9 px, crossing the frame.
- Use a dissolve only where time or place changes.
- `dyl-film video` reports the cut rhythm (`shots`: count, median, longest). Aim for a median of 2–4 s and no shot
  longer than 6 s, except an opening or closing hold.

## Captions (drawn as PNGs with CoreText; this ffmpeg has no drawtext or libass)

- Safe area in 1080×1920: text inside x 120–888 (narrowing to 120–780 below y 840 for the TikTok action rail), and
  between y 288 and 1248. Nothing smaller than 28 px.
- Groups of 2–3 words for tense moments, 3–5 for calm ones. Break at a sentence end, at a pause of 150 ms or more, or at
  the word limit. A group never ends on a glue word (the, of, a, to, and) and never splits a name.
- The first caption appears 0.1–0.3 s in. One group on screen at a time. A group pops in over 5 frames (scale 0.85,
  1.06, 1.0) and leaves with a 0.12 s fade.
- With word times, highlight the spoken word (a warmer colour or a 3–15 % scale pop); one emphasis style per film.
- Bold, 3.2–5 % of the frame height, light text with a dark outline or a scrim sized to the text (30–40 % opacity),
  never a full-width bar.

## Sound

- Level the voice to about −16 LUFS first. Leave 0.2 s of breath between sentences.
- Music under voice at about 0.12–0.14 of its level, ducked with `sidechaincompress` keyed by the voice; it rises
  where nobody speaks.
- Sound effects peak 1 frame after their picture, placed by role below the voice peak: soft UI −14 dB, whoosh −12 dB,
  impact −8 dB. Rotate 2–3 variants of a repeated sound. About one audible effect per 10–20 s, on actions, not on
  every cut.
- A coded score marks a cut with a chord change (walk to the dominant, land on the tonic at the cut), not with volume.
  Bring instruments in one at a time. A level jump at a cut of +3 to +5 dB reads clean; +7 dB startles.
- A hit that should sync with a cut lands within ±3 frames of it.
- Final mix: −14 LUFS integrated, true peak at most −1 dBTP. Use two-pass `loudnorm`, then measure the written file
  again (AAC overshoots) and redo it if the peak is over.

## Finish and export

- Look at a contact sheet and at frames from every shot before you call it done.
- Export H.264 CRF 18, yuv420p, AAC 192k, `-movflags +faststart`, 24 fps.
