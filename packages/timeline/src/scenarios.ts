import { FilmTimeline } from "./schema";

// Eight synthetic scenarios, each a small valid film exercising a distinct motion or story beat.
// Content is invented: no real people, places or stories.

export const SCENARIOS: readonly { key: string; title: string; film: FilmTimeline }[] = [

  // ── 1. Walk, stop, turn and walk back ────────────────────────────────────────────────────────
  {
    key: "walk-and-return",
    title: "Walk and Return",
    film: FilmTimeline.parse({
      format: "dyl-film-timeline", version: 1,
      title: "Walk and Return",
      characters: [{ id: "mio", name: "Mio" }],
      props: [],
      sets: [{ id: "s1", interior: true, span: [-2, 2], light: { key: "left", warmth: 0, level: 0.8 } }],
      scenes: [{
        id: "sc1", set: "s1", duration: 8,
        cast: [{ actor: "mio", x: 0, facing: 1 }],
        props: [],
        events: [
          // walk right; dur = 0.44/0.22 + 0.35 = 2.35 s, ends at 2.35
          { do: "walk", actor: "mio", at: 0, to: 0.44 },
          // stop, then turn back
          { do: "turn", actor: "mio", at: 3.0, facing: -1 },
          // walk left; busyUntil 2.35 < 3.3 ✓; dur = 0.44/0.22 + 0.35 = 2.35 s, ends at 5.65
          { do: "walk", actor: "mio", at: 3.3, to: 0 },
        ],
      }],
      shots: [
        { id: "sh1", scene: "sc1", from: 0, to: 4, framing: "wide" },
        { id: "sh2", scene: "sc1", from: 4, to: 8, framing: "medium" },
      ],
    }),
  },

  // ── 2. Catch a flying prop, then examine it ───────────────────────────────────────────────────
  {
    key: "flying-catch",
    title: "The Flying Catch",
    film: FilmTimeline.parse({
      format: "dyl-film-timeline", version: 1,
      title: "The Flying Catch",
      characters: [{ id: "yuki", name: "Yuki" }],
      props: [{ id: "scroll", kind: "letter" }],
      sets: [{ id: "s2", interior: true, span: [-3, 3], light: { key: "right", warmth: 0.3, level: 0.9 } }],
      scenes: [{
        id: "sc2", set: "s2", duration: 9,
        cast: [{ actor: "yuki", x: 0.1, facing: 1 }],
        props: [{ prop: "scroll", at: [-2.0, 0.0] }],
        events: [
          // scroll sails from left to Yuki's hip; flutter:0 gives exact landing at `to`
          { id: "fly1", do: "fly", prop: "scroll", at: 1.0, until: 3.0, from: [-2.0, 0.0], to: [0.08, -0.155], flutter: 0 },
          // catch right at landing time (until); prop was flying → catch is valid
          { do: "catch", actor: "yuki", prop: "scroll", at: 3.0, hand: "front" },
          { do: "examine", actor: "yuki", prop: "scroll", at: 3.8, until: 6.5 },
        ],
      }],
      shots: [
        { id: "sh1", scene: "sc2", from: 0, to: 4.5, framing: "wide", subject: { prop: "scroll" } },
        { id: "sh2", scene: "sc2", from: 4.5, to: 9, framing: "medium" },
      ],
    }),
  },

  // ── 3. Hand a prop with a cut in the middle of the hand-off ──────────────────────────────────
  {
    key: "hand-off-cut",
    title: "Hand-off Cut",
    film: FilmTimeline.parse({
      format: "dyl-film-timeline", version: 1,
      title: "Hand-off Cut",
      characters: [{ id: "ada", name: "Ada" }, { id: "ben", name: "Ben" }],
      props: [{ id: "token", kind: "book" }],
      sets: [{ id: "s3", interior: true, span: [-2, 2], light: { key: "top", warmth: 0, level: 0.85 } }],
      scenes: [{
        id: "sc3", set: "s3", duration: 9,
        // Ada and Ben stand 0.2 apart; well within the ~0.25 give range
        cast: [{ actor: "ada", x: -0.1, facing: 1 }, { actor: "ben", x: 0.1, facing: -1 }],
        props: [{ prop: "token", holder: { actor: "ada", hand: "front" } }],
        events: [
          { do: "give", from: "ada", to: "ben", prop: "token", at: 4.0 },
        ],
      }],
      shots: [
        // Shot A ends at scene time 4.3; shot B begins there – the cut lands mid animation
        { id: "sh1", scene: "sc3", from: 0, to: 4.3, framing: "medium", subject: { actor: "ada" } },
        { id: "sh2", scene: "sc3", from: 4.3, to: 7.5, framing: "medium", subject: { actor: "ben" } },
      ],
    }),
  },

  // ── 4. Walk to a chair, sit, then stand up ────────────────────────────────────────────────────
  {
    key: "sit-and-stand",
    title: "Sit and Stand",
    film: FilmTimeline.parse({
      format: "dyl-film-timeline", version: 1,
      title: "Sit and Stand",
      characters: [{ id: "pip", name: "Pip" }],
      props: [{ id: "chair1", kind: "chair" }],
      sets: [{ id: "s4", interior: true, span: [-2, 2], light: { key: "left", warmth: 0.2, level: 0.75 } }],
      scenes: [{
        id: "sc4", set: "s4", duration: 11,
        cast: [{ actor: "pip", x: -0.5, facing: 1 }],
        props: [{ prop: "chair1", at: [0.0, 0.0] }],
        events: [
          // walk to chair; dur = 0.5/0.22 + 0.35 ≈ 2.62 s, ends at 2.62
          { do: "walk", actor: "pip", at: 0, to: 0.0 },
          // sit at t=3.0: busyUntil 2.62 < 3.0 ✓; |0.0 - 0.0| = 0 < 0.09 ✓
          { do: "sit", actor: "pip", at: 3.0, seat: "chair1" },
          { do: "stand", actor: "pip", at: 7.0 },
        ],
      }],
      shots: [
        { id: "sh1", scene: "sc4", from: 0, to: 5.5, framing: "wide" },
        { id: "sh2", scene: "sc4", from: 5.5, to: 11, framing: "medium" },
      ],
    }),
  },

  // ── 5. Open a door and walk through it ───────────────────────────────────────────────────────
  {
    key: "open-door",
    title: "Open the Door",
    film: FilmTimeline.parse({
      format: "dyl-film-timeline", version: 1,
      title: "Open the Door",
      characters: [{ id: "max", name: "Max" }],
      props: [{ id: "door1", kind: "door" }],
      sets: [{ id: "s5", interior: true, span: [-2, 2], light: { key: "back", warmth: -0.2, level: 0.6 } }],
      scenes: [{
        id: "sc5", set: "s5", duration: 7,
        cast: [{ actor: "max", x: 0.0, facing: 1 }],
        props: [{ prop: "door1", at: [0.0, 0.0] }],
        events: [
          // door handle at [0.11, -0.15]; shoulder at [0.028, -0.252]; dist ≈ 0.131;
          // the lean adjustment (up to 0.5) brings it within ARM = 0.12 ✓
          { do: "open", actor: "max", prop: "door1", at: 1.0 },
          // step through; dur = 0.5/0.22 + 0.35 ≈ 2.62 s, ends at 5.12
          { do: "walk", actor: "max", at: 2.5, to: 0.5 },
        ],
      }],
      shots: [
        { id: "sh1", scene: "sc5", from: 0, to: 3.5, framing: "wide" },
        { id: "sh2", scene: "sc5", from: 3.5, to: 7, framing: "medium" },
      ],
    }),
  },

  // ── 6. React to an off-screen sound ──────────────────────────────────────────────────────────
  {
    key: "offscreen-react",
    title: "Off-Screen Voice",
    film: FilmTimeline.parse({
      format: "dyl-film-timeline", version: 1,
      title: "Off-Screen Voice",
      characters: [{ id: "lea", name: "Lea" }, { id: "voice", name: "Voice" }],
      props: [],
      sets: [{ id: "s6", interior: true, span: [-2, 2], light: { key: "right", warmth: 0.1, level: 0.8 } }],
      scenes: [{
        id: "sc6", set: "s6", duration: 8,
        cast: [
          { actor: "lea", x: 0.0, facing: 1 },
          // voice is off-set (x < span[0] = -2); no far-off-set check on cast positions
          { actor: "voice", x: -3.5, facing: 1 },
        ],
        props: [],
        events: [
          { id: "shout1", do: "say", actor: "voice", at: 2.0, until: 3.0 },
          // reaction fires at 2.0 + 0.25 = 2.25 s; lea looks toward voice and feels surprised
          { do: "react", actor: "lea", to: "shout1", emotion: "surprised" },
        ],
      }],
      shots: [
        { id: "sh1", scene: "sc6", from: 0, to: 4, framing: "medium", subject: { actor: "lea" } },
        { id: "sh2", scene: "sc6", from: 4, to: 8, framing: "close", subject: { actor: "lea" } },
      ],
    }),
  },

  // ── 7. Carry a prop across three shots including a time outside every shot ───────────────────
  {
    key: "prop-carrier",
    title: "The Prop Carrier",
    film: FilmTimeline.parse({
      format: "dyl-film-timeline", version: 1,
      title: "The Prop Carrier",
      characters: [{ id: "rio", name: "Rio" }],
      props: [{ id: "bag", kind: "book" }],
      sets: [{ id: "s7", interior: false, span: [-1, 1], light: { key: "top", warmth: 0.4, level: 1.0 } }],
      scenes: [{
        id: "sc7", set: "s7", duration: 12,
        cast: [{ actor: "rio", x: 0.5, facing: 1 }],
        props: [{ prop: "bag", holder: { actor: "rio", hand: "front" } }],
        events: [
          // exit set: 0.6/0.22 + 0.35 ≈ 3.08 s, ends at 3.08; x=1.1 < span[1]+0.4=1.4 → no far-off-set
          { do: "walk", actor: "rio", at: 0, to: 1.1 },
          // return: busyUntil 3.08 < 4.0 ✓; turning adds 0.24; 1.1/0.22+0.35+0.24 ≈ 5.59 s, ends at 9.59
          { do: "walk", actor: "rio", at: 4.0, to: 0.0 },
        ],
      }],
      shots: [
        // A: rio on set walking out
        { id: "sh1", scene: "sc7", from: 0, to: 2.5, framing: "medium" },
        // gap: scene t 2.5–3.3; rio is at x=1.1 (off span [-1,1]), no shot covers this time
        // B: different framing while rio is off-set
        { id: "sh2", scene: "sc7", from: 3.3, to: 5.5, framing: "wide" },
        // C: rio walks back into set
        { id: "sh3", scene: "sc7", from: 6.5, to: 10.5, framing: "medium" },
      ],
    }),
  },

  // ── 8. Rain starting mid-scene while two characters talk – shot / reverse-shot ───────────────
  {
    key: "rain-reversal",
    title: "Rain Reversal",
    film: FilmTimeline.parse({
      format: "dyl-film-timeline", version: 1,
      title: "Rain Reversal",
      characters: [{ id: "ana", name: "Ana" }, { id: "tom", name: "Tom" }],
      props: [],
      sets: [{ id: "s8", interior: false, span: [-2, 2], light: { key: "top", warmth: -0.1, level: 0.9 } }],
      scenes: [{
        id: "sc8", set: "s8", duration: 11,
        cast: [{ actor: "ana", x: -0.3, facing: 1 }, { actor: "tom", x: 0.3, facing: -1 }],
        props: [],
        events: [
          { do: "say", actor: "ana", at: 1.0, until: 2.5 },
          { do: "say", actor: "tom", at: 3.0, until: 4.5 },
          // rain begins mid-scene and ramps up over 2 s
          { do: "weather", at: 4.0, rain: 0.7, over: 2.0 },
          { do: "say", actor: "ana", at: 5.5, until: 7.0 },
        ],
      }],
      shots: [
        // shot/reverse-shot: subject alternates, ots is the other actor
        { id: "sh1", scene: "sc8", from: 0, to: 2.5, framing: "medium", subject: { actor: "ana" }, ots: "tom" },
        { id: "sh2", scene: "sc8", from: 2.5, to: 5.5, framing: "medium", subject: { actor: "tom" }, ots: "ana" },
        { id: "sh3", scene: "sc8", from: 5.5, to: 10.0, framing: "medium", subject: { actor: "ana" }, ots: "tom" },
      ],
    }),
  },

] as const;
