---
name: dyl-createvideo-handoff
description: Prepare a Draw Your Life film's shot plan for rendering with a renderer that is actually available, and check a candidate video against the plan. Use when asked to hand a planned film to a video renderer or to check a rendered file.
---

# Video hand-off for a Draw Your Life film

Work only inside the current film directory (the folder holding `dyl-film.json`). This skill does not provide a
renderer and grants no permission to install software, use the network, or read or write outside the film
directory. Do not edit `dyl-film.json`, `AGENTS.md`, `CLAUDE.md` or the skill pack.

## 1 · Find out what can render

Ask the user which renderer to use, or inspect tools the user points to. Record in `output/renderer.md` exactly
what was found: name, version if shown, supported size, frame rate, codecs and audio. If nothing suitable is
available, say so and stop; never claim a render happened.

## 2 · Prepare the input

From `shots/plan.md`, write `output/render-input.json` in a form the chosen renderer documents: shot order,
durations, framing notes and sound cues. Keep the user's text exactly as written. Leave out what the renderer cannot
use and list it in `output/render-input-notes.md`.

## 3 · Check a candidate

When a rendered file exists in `output/`, check it against the plan without changing it: duration within one frame
per shot, picture size, presence of audio when the plan has sound, and that each shot's main action is visible at
its time. Write the findings to `output/check.md`, with what was inspected (frames, durations, audio) and what was
not. A file that fails a check stays as it is; do not overwrite or delete earlier outputs.
