import { z } from "zod";

// A film as a persistent scene timeline (format "dyl-film-timeline" v1). Characters, props and conditions live on
// a scene's continuous time axis; a shot is only a camera window onto a range of that time. World facts (who holds
// what, where everyone stands, how it rains) are written here once and derived for any moment, never per shot.
//
// Units: x and y are set units, the puppet's own scale (a character is about 0.33 tall, standing on y = 0; y grows
// downwards like the canvas). Times are seconds of scene time.
export const TIMELINE_FORMAT = "dyl-film-timeline" as const;
export const TIMELINE_VERSION = 1 as const;

export const Key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "Use 1-40 characters from [a-z0-9-], starting with a letter or digit");
const Num = z.number().finite();
const Time = z.number().finite().min(0).max(600);
const Unit = z.number().finite().min(0).max(1);
const Point = z.tuple([Num.min(-50).max(50), Num.min(-5).max(5)]);
const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const Facing = z.union([z.literal(1), z.literal(-1)]);

export const EMOTIONS = ["neutral", "curious", "surprised", "happy", "sad", "longing", "tense", "relieved", "warm"] as const;
export const Emotion = z.enum(EMOTIONS);
export type Emotion = z.infer<typeof Emotion>;
export const Hand = z.enum(["front", "back"]);
export type Hand = z.infer<typeof Hand>;

export const Character = z.strictObject({
  id: Key,
  name: z.string().min(1).max(120),
  // a registered art sheet (painted head and costume); without one the character is drawn procedurally
  art: Key.optional(),
  colors: z.strictObject({ coat: Hex, trousers: Hex, skin: Hex, hair: Hex }).partial().optional(),
});
export type Character = z.infer<typeof Character>;

export const PROP_KINDS = ["photo", "letter", "cup", "book", "umbrella", "chair", "table", "door"] as const;
export const Prop = z.strictObject({
  id: Key,
  kind: z.enum(PROP_KINDS),
  // a registered picture shown on the prop (the print of a photograph, a letter's page)
  art: Key.optional(),
  // width and height in set units, where the prop's size matters to the action (a door's opening, to match a doorway
  // painted on the set's plate); a door without one is 0.13 × 0.37
  size: z.tuple([z.number().min(0.05).max(1), z.number().min(0.05).max(1)]).optional(),
});
export type Prop = z.infer<typeof Prop>;

export const LightRig = z.strictObject({
  // where the key light comes from, its warmth (-1 cool … 1 warm) and the overall level
  key: z.enum(["left", "right", "top", "back"]),
  warmth: Num.min(-1).max(1),
  level: Unit,
});
export const FilmSet = z.strictObject({
  id: Key,
  // a registered painted plate; without one the set is drawn procedurally
  plate: Key.optional(),
  interior: z.boolean(),
  // walkable span [left, right] in set units; walking past either edge leaves the frame of the set
  span: z.tuple([Num.min(-20).max(0), Num.min(0).max(20)]),
  light: LightRig,
});
export type FilmSet = z.infer<typeof FilmSet>;

export const Target = z.union([
  z.strictObject({ actor: Key, part: z.enum(["head", "hand"]).optional() }),
  z.strictObject({ prop: Key }),
  z.strictObject({ point: Point }),
  z.strictObject({ offscreen: z.enum(["left", "right", "up"]) }),
]);
export type Target = z.infer<typeof Target>;

const Base = { id: Key.optional() };
const At = Time;
export const Event = z.discriminatedUnion("do", [
  // locomotion: walk the ground to x at a walking pace (or `speed` units/s); the duration follows from the distance
  z.strictObject({ ...Base, do: z.literal("walk"), actor: Key, at: At, to: Num.min(-30).max(30), speed: Num.min(0.05).max(1).optional() }),
  z.strictObject({ ...Base, do: z.literal("turn"), actor: Key, at: At, facing: Facing }),
  z.strictObject({ ...Base, do: z.literal("look"), actor: Key, at: At, until: At.optional(), target: Target }),
  // a free object travelling through the air (blown, thrown, falling) from one point to another
  z.strictObject({ ...Base, do: z.literal("fly"), prop: Key, at: At, until: At, from: Point, to: Point, flutter: Unit.optional() }),
  // hand reaches the prop and closes on it at `at`; the reach starts before so that contact lands on time
  z.strictObject({ ...Base, do: z.literal("catch"), actor: Key, prop: Key, at: At, hand: Hand.optional() }),
  z.strictObject({ ...Base, do: z.literal("pick"), actor: Key, prop: Key, at: At, hand: Hand.optional() }),
  z.strictObject({ ...Base, do: z.literal("give"), from: Key, to: Key, prop: Key, at: At }),
  z.strictObject({ ...Base, do: z.literal("place"), actor: Key, prop: Key, at: At, to: Point }),
  // bring a held prop up in front of the face and look at it
  z.strictObject({ ...Base, do: z.literal("examine"), actor: Key, prop: Key, at: At, until: At }),
  z.strictObject({ ...Base, do: z.literal("sit"), actor: Key, at: At, seat: Key }),
  z.strictObject({ ...Base, do: z.literal("stand"), actor: Key, at: At }),
  z.strictObject({ ...Base, do: z.literal("open"), actor: Key, prop: Key, at: At }),
  // step through an open door: "in" leaves the stage into the doorway and out of sight, "out" comes from it onto the
  // stage at the door; an actor whose first `through` is "out" is unseen behind the door until then
  z.strictObject({ ...Base, do: z.literal("through"), actor: Key, prop: Key, at: At, way: z.enum(["in", "out"]) }),
  z.strictObject({ ...Base, do: z.literal("feel"), actor: Key, at: At, emotion: Emotion, intensity: Unit.optional() }),
  // perception → reaction: the actor notices the stimulus event `to` after `delay` seconds, looks, and feels
  z.strictObject({ ...Base, do: z.literal("react"), actor: Key, to: Key, delay: Num.min(0.1).max(3).optional(), emotion: Emotion.optional() }),
  z.strictObject({ ...Base, do: z.literal("say"), actor: Key, at: At, until: At, line: z.string().max(400).optional() }),
  z.strictObject({ ...Base, do: z.literal("weather"), at: At, rain: Unit.optional(), wind: Unit.optional(), over: Num.min(0).max(30).optional() }),
]);
export type TimelineEvent = z.infer<typeof Event>;
export type EventOf<D extends TimelineEvent["do"]> = Extract<TimelineEvent, { do: D }>;

export const Scene = z.strictObject({
  id: Key,
  set: Key,
  duration: Num.min(0.5).max(300),
  cast: z.array(z.strictObject({ actor: Key, x: Num.min(-30).max(30), facing: Facing, seat: Key.optional(), emotion: Emotion.optional() })).max(6),
  props: z.array(z.strictObject({
    prop: Key,
    at: Point.optional(),
    holder: z.strictObject({ actor: Key, hand: Hand }).optional(),
  })).max(16),
  conditions: z.strictObject({ rain: Unit, wind: Unit }).partial().optional(),
  events: z.array(Event).max(400),
});
export type Scene = z.infer<typeof Scene>;

export const FRAMINGS = ["wide", "medium", "close", "insert"] as const;
export const Shot = z.strictObject({
  id: Key,
  scene: Key,
  from: Time,
  to: Time,
  framing: z.enum(FRAMINGS),
  // what the camera keeps in frame; default: every actor on set
  subject: Target.optional(),
  // a second actor seen over the shoulder, near the lens and out of focus
  ots: Key.optional(),
  move: z.enum(["static", "follow", "push-in", "pull-out"]).optional(),
  title: z.string().max(120).optional(),
  caption: z.string().max(240).optional(),
});
export type Shot = z.infer<typeof Shot>;

export const FilmTimeline = z.strictObject({
  format: z.literal(TIMELINE_FORMAT),
  version: z.literal(TIMELINE_VERSION),
  title: z.string().max(200),
  characters: z.array(Character).max(12),
  props: z.array(Prop).max(32),
  sets: z.array(FilmSet).min(1).max(16),
  scenes: z.array(Scene).min(1).max(32),
  // film order; each shot shows [from, to] of its scene's time
  shots: z.array(Shot).min(1).max(120),
});
export type FilmTimeline = z.infer<typeof FilmTimeline>;
