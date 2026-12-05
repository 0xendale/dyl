// "The Photograph": a 60-second sample film authored as a scene timeline. Synthetic content. It uses the bundled
// painted sets and cast. Everything that happens is data here:
// no drawing code knows this film.
import { FilmTimeline, TIMELINE_FORMAT } from "@dyl/timeline";

export const PHOTOGRAPH_FILM: FilmTimeline = FilmTimeline.parse({
  format: TIMELINE_FORMAT,
  version: 1,
  title: "The Photograph",
  characters: [
    { id: "traveler", name: "The traveler", art: "traveler" },
    { id: "friend", name: "The friend", art: "friend", colors: { coat: "#5b4a6e", trousers: "#2f2a33", hair: "#2a1d16" } },
  ],
  props: [
    { id: "photo", kind: "photo", art: "window-room" },
    { id: "chair-a", kind: "chair" },
    { id: "chair-b", kind: "chair" },
    { id: "table", kind: "table" },
  ],
  sets: [
    { id: "street", plate: "riverside-street", interior: false, span: [-1.1, 1.1], light: { key: "left", warmth: 0.6, level: 0.7 } },
    { id: "room", plate: "window-room", interior: true, span: [-1, 1], light: { key: "back", warmth: -0.25, level: 0.6 } },
  ],
  scenes: [
    {
      id: "street",
      set: "street",
      duration: 27,
      cast: [{ actor: "traveler", x: -1.0, facing: 1, emotion: "longing" }],
      props: [{ prop: "photo", at: [1.3, -0.45] }],
      conditions: { rain: 0.8, wind: 0.4 },
      events: [
        { do: "walk", actor: "traveler", at: 0.5, to: -0.1 },
        { do: "look", actor: "traveler", at: 5.3, until: 8.6, target: { point: [0.06, 0] } },
        { id: "gust", do: "fly", prop: "photo", at: 8.8, until: 13.2, from: [1.3, -0.45], to: [-0.7, 0], flutter: 0.8 },
        { do: "react", actor: "traveler", to: "gust", delay: 0.45, emotion: "curious" },
        { id: "catch", do: "catch", actor: "traveler", prop: "photo", at: 11.75 },
        { do: "examine", actor: "traveler", prop: "photo", at: 12.7, until: 18.0 },
        { do: "feel", actor: "traveler", at: 13.2, emotion: "surprised", intensity: 0.7 },
        { do: "feel", actor: "traveler", at: 15.4, emotion: "warm" },
        { do: "walk", actor: "traveler", at: 19.0, to: 1.45 },
      ],
    },
    {
      id: "home",
      set: "room",
      duration: 34,
      cast: [
        { actor: "traveler", x: -1.3, facing: 1, emotion: "warm" },
        { actor: "friend", x: 0.38, facing: -1, seat: "chair-b", emotion: "sad" },
      ],
      props: [
        { prop: "photo", holder: { actor: "traveler", hand: "front" } },
        { prop: "chair-a", at: [-0.02, 0] },
        { prop: "chair-b", at: [0.38, 0] },
        { prop: "table", at: [0.18, 0] },
      ],
      conditions: { rain: 0.5 },
      events: [
        { id: "enter", do: "walk", actor: "traveler", at: 0.5, to: -0.2 },
        { do: "react", actor: "friend", to: "enter", delay: 0.6, emotion: "surprised" },
        { do: "feel", actor: "friend", at: 4.2, emotion: "curious" },
        { do: "stand", actor: "friend", at: 6.0 },
        { do: "walk", actor: "friend", at: 7.0, to: 0.12 },
        { do: "give", from: "traveler", to: "friend", prop: "photo", at: 10.2 },
        { do: "examine", actor: "friend", prop: "photo", at: 11.0, until: 12.8 },
        { do: "look", actor: "friend", at: 12.8, until: 14.4, target: { point: [0.02, -0.23] } },
        { do: "look", actor: "traveler", at: 13.0, until: 16.0, target: { actor: "friend", part: "head" } },
        { do: "look", actor: "friend", at: 14.4, until: 16.0, target: { actor: "traveler", part: "head" } },
        { do: "feel", actor: "friend", at: 11.6, emotion: "longing", intensity: 0.95 },
        { do: "feel", actor: "friend", at: 14.6, emotion: "relieved" },
        { do: "feel", actor: "traveler", at: 14.0, emotion: "warm", intensity: 0.8 },
        { do: "turn", actor: "friend", at: 15.7, facing: 1 },
        { do: "place", actor: "friend", prop: "photo", at: 16.4, to: [0.2, -0.112] },
        { do: "walk", actor: "traveler", at: 17.0, to: -0.02 },
        { do: "walk", actor: "friend", at: 17.2, to: 0.38 },
        { do: "turn", actor: "friend", at: 19.0, facing: -1 },
        { do: "sit", actor: "traveler", at: 18.6, seat: "chair-a" },
        { do: "sit", actor: "friend", at: 19.4, seat: "chair-b" },
        { do: "look", actor: "traveler", at: 21.0, target: { actor: "friend", part: "head" } },
        { do: "look", actor: "friend", at: 21.4, target: { actor: "traveler", part: "head" } },
        { do: "feel", actor: "friend", at: 22.0, emotion: "warm" },
        { do: "feel", actor: "traveler", at: 22.4, emotion: "warm" },
      ],
    },
  ],
  shots: [
    { id: "s1", scene: "street", from: 0, to: 5, framing: "wide", move: "follow", title: "Rain on the riverside street" },
    { id: "s2", scene: "street", from: 5, to: 8.5, framing: "medium", subject: { actor: "traveler" }, title: "He stops and looks down" },
    { id: "s3", scene: "street", from: 8.5, to: 10.4, framing: "wide", subject: { prop: "photo" }, title: "A photograph blows along the street" },
    { id: "s4", scene: "street", from: 10.4, to: 11.4, framing: "close", subject: { actor: "traveler" }, title: "He sees it" },
    { id: "s5", scene: "street", from: 11.4, to: 12.6, framing: "medium", subject: { actor: "traveler" }, title: "He catches it" },
    { id: "s6", scene: "street", from: 12.6, to: 14.4, framing: "insert", subject: { prop: "photo" }, title: "The photograph of home" },
    { id: "s7", scene: "street", from: 14.4, to: 18.2, framing: "close", subject: { actor: "traveler" }, title: "He recognises the room" },
    { id: "s8", scene: "street", from: 18.2, to: 20.5, framing: "medium", subject: { actor: "traveler" }, title: "He turns for home" },
    { id: "s9", scene: "street", from: 20.5, to: 26.5, framing: "wide", move: "follow", subject: { actor: "traveler" }, title: "He walks on" },
    { id: "s10", scene: "home", from: 0, to: 4.5, framing: "wide", move: "follow", title: "He comes home" },
    { id: "s11", scene: "home", from: 4.5, to: 9.5, framing: "medium", subject: { actor: "friend" }, title: "The friend looks up and comes over" },
    { id: "s13", scene: "home", from: 9.5, to: 11.45, framing: "wide", title: "He gives the photograph" },
    { id: "s14", scene: "home", from: 11.45, to: 13.15, framing: "insert", subject: { prop: "photo" }, title: "The room in the photograph" },
    { id: "friend-reaction", scene: "home", from: 13.15, to: 14.9, framing: "close", subject: { actor: "friend" }, title: "Recognition" },
    { id: "traveler-reaction", scene: "home", from: 14.9, to: 16.0, framing: "close", subject: { actor: "traveler" }, title: "He sees his friend soften" },
    { id: "s15", scene: "home", from: 16, to: 19.5, framing: "wide", subject: { actor: "friend" }, title: "They sit down" },
    { id: "s16", scene: "home", from: 19.5, to: 27, framing: "wide", title: "Together at the table" },
    { id: "s17", scene: "home", from: 27, to: 30, framing: "close", subject: { actor: "traveler" }, title: "He is home" },
    { id: "s18", scene: "home", from: 30, to: 33.5, framing: "wide", title: "Rain on the window" },
  ],
});

// The editable plan text for the sample: the timeline as a fenced block, which the film studio reads as the film.
export const PHOTO_STUDY = `# The Photograph (sample)

A traveler catches a photograph blown along a rainy street, recognises the room in it and brings it home.

\`\`\`dyl-film-timeline
${JSON.stringify(PHOTOGRAPH_FILM, null, 2)}
\`\`\`
`;
