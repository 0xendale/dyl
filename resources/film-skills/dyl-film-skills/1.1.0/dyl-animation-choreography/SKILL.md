---
name: dyl-animation-choreography
description: Add a Choreography line to each shot of a Draw Your Life shot plan — the timing of its anticipation, action, contact and settle beats and one gesture — so the drawn 2D preview animates the beat the plan describes. Use when asked to choreograph, time or block the motion of planned shots.
---

# Animation choreography for a Draw Your Life film

Work only inside the current film directory (the folder holding `dyl-film.json`). Read `brief.md` and
`shots/plan.md`. Do not edit `dyl-film.json`, `AGENTS.md`, `CLAUDE.md` or anything under the skill pack; this skill
gives no permission to read or write elsewhere, to use the network, or to run programs.

## What to produce

In `shots/plan.md`, add or replace one line per shot, directly after its **Action** line, and change nothing else:

```
Choreography: anticipation 0.4s · action 1.2s · contact 0.6s, waves · settle 0.8s
```

In a Vietnamese plan the same line may read:

```
Biên đạo: chuẩn bị 0.4 giây · hành động 1.2 giây · chạm 0.6 giây, vẫy tay · lắng 0.8 giây
```

1. **Four beats**, in seconds with one decimal: *anticipation* (the wind-up before the move), *action* (the main
   move from the Action line), *contact* (the moment it lands: a hand reaches the cup, eyes meet), *settle* (the
   body comes to rest). Their sum must not exceed the shot's duration; a beat left out shares the remaining time.
2. **One gesture** for the contact beat, from: wave, point, nod, reach, turn, look up. Omit it when the action has none.
3. Keep the pose of the Action line (standing, walking, sitting, talking, hands); choreography times it, it does not
   change what happens.

## Rules

- Mouths move only while a shot's caption is spoken or its attached narration plays. Do not write dialogue,
  lip-sync or sound that the plan does not have.
- Match continuity at the cut: the settle pose of one shot should lead into the next shot's anticipation.
- Never invent actions or facts about real people; when the plan does not say how something happens, leave the
  line out for that shot and list the question under **Unresolved**.
- After editing, list the shots you changed and the total time of their beats against each shot's duration.
