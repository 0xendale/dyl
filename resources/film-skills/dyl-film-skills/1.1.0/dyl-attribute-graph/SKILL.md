---
name: dyl-attribute-graph
description: List what each shot of a Draw Your Life film uses — setting, mood, pose, props and sound — in the words the web app's renderer recognises, and show which pipeline step each one feeds. Use when asked for a film's attribute diagram, or to check that a shot plan states what the drawn preview should show.
---

# Attribute graph for a Draw Your Life film

Work only inside the current film directory (the folder holding `dyl-film.json`). Read `shots/plan.md`. Do not edit
`dyl-film.json`, `AGENTS.md`, `CLAUDE.md`, the plan, or anything under the skill pack; this skill gives no
permission to read or write elsewhere, to use the network, or to run programs.

## What to produce

Write `shots/attributes.md` (replace it if it exists, after reading it). First a table, one row per shot:

| Shot | Setting | Mood | Pose | Props | Sound | Stated or inferred |

Use only these values, which are the ones the drawn preview can show:

- **Setting**: interior, porch, water, street, workspace, nature.
- **Mood**: night, rain, dawn, warm, cool, neutral.
- **Pose**: hands (close-up of hands), sitting, walking, talking, standing.
- **Props**: window, door, letter, cup, lamp, table, book, umbrella, boat, chime, phone, tree, kite, mirror.
- **Sound**: rain, wind, waves, footsteps, chime, heartbeat, knock, birds, room (room tone), or silence.

For every value, say whether the plan **states** it (quote the words) or it is **inferred**. When the plan names
something outside these lists, write it under "Not drawn" for that shot instead of forcing it into a value.

Then the graph, as one list per pipeline step, each attribute with the shots that use it:

- **Script → Scenes**: settings and moods.
- **Scenes → Shots**: poses, props and sound.
- **Shots → Preview & export**: the film's style and palette are chosen in the app (ink and wash, cel cartoon,
  cinematic glow; a palette override or each shot's mood). Do not choose them here; note only what the brief asks.

## Rules

- Use only what the plan and brief say; never invent a place, object or fact about a real person.
- When a shot's attribute matters to the story but is not stated, list it under **Unresolved** with the question
  to ask, instead of guessing.
- Suggest plan wording only as a list for the user; do not change `shots/plan.md` yourself.
