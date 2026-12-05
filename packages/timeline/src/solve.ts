import { ease as curves } from "./rig-math.mjs";
import { ARM, FURNITURE, LEG, RIG, fromLeaned, ik2, limbEnd, shoulderDrop, skeleton, toLeaned, type Limb, type Vec } from "./rig";
import type { Emotion, EventOf, FilmTimeline, Hand, Prop, Scene, Target, TimelineEvent } from "./schema";
import { REACH_SECONDS, SIT_SECONDS, THROUGH_SECONDS, TURN_SECONDS, planScene, spanAt, weatherAt, type Issue, type ScenePlan, type Walk } from "./state";

// The motion solver: a scene's events → every actor's pose at any time t, as a pure function (no integration, no
// hidden state), so preview, export, tests and metrics see exactly the same motion.
//
// What it guarantees by construction:
// - feet: a planted foot never moves; steps are laid on footholds along each walk and legs reach them with IK;
// - hands: reaches, catches, hand-overs and door handles are solved with IK to the actual target position;
// - holding: a held prop is wherever its holder's hand is, until an event changes the holder;
// - attention: eyes, then head, then torso turn to a look target with increasing delay (overlapping action);
// - continuity: nothing returns to rest at a cut; a cut only changes the camera.

// in a doorway, the depth at which the drawing switches between the profile and the front or back view
export const VIEW_SWITCH_DEPTH = 0.13;
export type MouthShape = 0 | 1 | 2 | 3;
export type FacePose = {
  // -1 furrowed … 1 raised; 0 … 1 lids lowered (sleepy, sad, longing); -1 frown … 1 smile; 0 … 1 jaw open
  readonly brow: number;
  // Positive lifts the ends above the nose. Negative pulls them down into a furrow.
  readonly innerBrow: number;
  readonly lid: number;
  readonly smile: number;
  readonly jaw: number;
};
// Puppet-compatible pose: angles in the actor's own frame, facing +x; drawn at the actor's root.
export type Pose = {
  readonly x: 0;
  readonly y: number;
  readonly lean: number;
  readonly headTilt: number;
  readonly gazeX: number;
  readonly gazeY: number;
  readonly blink: number;
  readonly mouth: MouthShape;
  readonly armBack: Limb;
  readonly armFront: Limb;
  readonly legBack: Limb;
  readonly legFront: Limb;
  readonly face: FacePose;
};
export type ActorFrame = {
  readonly actor: string;
  // root on the ground under the hip, world x; the body faces `facing`, which flips halfway through a turn
  readonly x: number;
  readonly facing: 1 | -1;
  // progress through a turn (0 … 1), 0 when not turning; the feet stay planted
  readonly turn: number;
  // which side of the body faces the camera: the profile, the front (mid-turn, coming out of a doorway) or the back
  // (going into one); a renderer without that view's art draws the profile
  readonly view: "side" | "front" | "back";
  // how far through a doorway: 0 on the stage, 1 out of sight behind the door; and which door (null at depth 0)
  readonly depth: number;
  readonly door: string | null;
  readonly pose: Pose;
  readonly hands: { readonly front: Vec; readonly back: Vec };
  readonly feet: { readonly front: Vec; readonly back: Vec };
  readonly head: Vec;
  readonly emotion: Emotion;
  readonly seat: string | null;
  // turning or shuffling into a seat: feet may pivot (metrics skip these frames)
  readonly adjusting: boolean;
  readonly painted: boolean;
  readonly contacts: readonly Contact[];
};
export type PropFrame = {
  readonly prop: string;
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly holder: { readonly actor: string; readonly hand: Hand } | null;
  readonly flying: boolean;
  // a door's opening, 0 shut … 1 open
  readonly open: number;
};
// A hand that is supposed to touch something right now: what metrics measure the solved hand against.
export type Contact = { readonly actor: string; readonly hand: Hand; readonly target: Vec; readonly why: string };
export type SceneFrame = {
  readonly scene: string;
  readonly t: number;
  readonly actors: readonly ActorFrame[];
  readonly props: readonly PropFrame[];
  readonly contacts: readonly Contact[];
  readonly rain: number;
  readonly wind: number;
};

// ---- small maths ------------------------------------------------------------------------------------------------
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpV = (a: Vec, b: Vec, t: number): Vec => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
const ease = {
  inOutSine: (t: number) => curves.inOutSine(clamp01(t)),
  inOutCubic: (t: number) => curves.inOutCubic(clamp01(t)),
  outCubic: (t: number) => curves.outCubic(clamp01(t)),
  // starts at rest, overshoots a few percent and settles: follow-through without a jump
  settle: (t: number) => { const x = clamp01(t); return curves.inOutCubic(x) + 0.07 * Math.sin(Math.PI * x) ** 2; },
};
const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};
const noise = (seed: number, n: number) => (hash(`${seed}:${n}`) % 10000) / 10000;

// rest pose of the limbs, facing +x
const REST_ARM_BACK: Limb = [-0.14, 0.06], REST_ARM_FRONT: Limb = [0.14, 0.06];
const FOOT_BACK = -0.018, FOOT_FRONT = 0.02; // standing footholds relative to the root
// how far the body advances per step: about 0.5 m for a 1.7 m figure, so a walking pace is 2-3 steps a second
const STEP = 0.075;
const SEAT_HIP_Y = FURNITURE.chair.seatY - 0.003; // hip just above the drawn seat
const CARRY: Vec = [0.07, -0.06]; // a carried prop out in front of the chest (clear of the face, also seated), hip frame
const EXAMINE: Vec = [0.085, -0.105]; // a prop held up at reading distance, just below the eyes and clear of the face, hip frame

// ---- emotions → face and posture --------------------------------------------------------------------------------
type Affect = FacePose & { readonly lean: number; readonly head: number };
const AFFECT: Readonly<Record<Emotion, Affect>> = {
  neutral: { brow: 0, innerBrow: 0, lid: 0, smile: 0, jaw: 0, lean: 0, head: 0 },
  curious: { brow: 0.45, innerBrow: 0.15, lid: -0.1, smile: 0.1, jaw: 0, lean: 0.03, head: -0.06 },
  surprised: { brow: 1, innerBrow: 0.3, lid: -0.35, smile: 0, jaw: 0.6, lean: -0.05, head: -0.08 },
  happy: { brow: 0.3, innerBrow: 0, lid: 0.1, smile: 1, jaw: 0.2, lean: 0.02, head: -0.03 },
  sad: { brow: -0.4, innerBrow: 0.9, lid: 0.45, smile: -0.7, jaw: 0, lean: 0.06, head: 0.16 },
  longing: { brow: -0.2, innerBrow: 0.55, lid: 0.35, smile: -0.15, jaw: 0, lean: 0.03, head: 0.09 },
  tense: { brow: -0.85, innerBrow: -0.9, lid: -0.1, smile: -0.3, jaw: 0, lean: 0.04, head: 0.02 },
  relieved: { brow: 0.2, innerBrow: 0.1, lid: 0.25, smile: 0.5, jaw: 0.1, lean: -0.03, head: -0.04 },
  warm: { brow: 0.15, innerBrow: 0.05, lid: 0.15, smile: 0.7, jaw: 0, lean: 0.02, head: 0.05 },
};

// ---- per-scene preparation (cached) -----------------------------------------------------------------------------
type Step = { readonly leg: "front" | "back"; readonly u0: number; readonly u1: number; readonly from: number; readonly to: number };
// `drops[j]`: how far the hip must sink at the j-th moment both feet are down (stride boundaries)
type WalkPlan = Walk & { readonly dir: 1 | -1; readonly steps: readonly Step[]; readonly drops: readonly number[] };
type HandSeg = {
  readonly t0: number;
  readonly ramp: number;
  readonly kind: "reach" | "carry" | "examine" | "rest" | "follow";
  readonly target?: (t: number) => Vec; // world, for reach/follow
  readonly contact?: { readonly from: number; readonly until: number; readonly why: string };
};
type Look = { readonly t0: number; readonly t1: number; readonly target: (t: number) => Vec };
type Prepared = {
  readonly plan: ScenePlan;
  readonly walks: ReadonlyMap<string, readonly WalkPlan[]>;
  readonly hands: ReadonlyMap<string, readonly HandSeg[]>; // key `${actor}:${hand}`
  readonly looks: ReadonlyMap<string, readonly Look[]>;
  readonly feels: ReadonlyMap<string, readonly (readonly [number, Emotion, number])[]>;
  readonly startles: ReadonlyMap<string, readonly number[]>;
  readonly blinks: ReadonlyMap<string, readonly number[]>;
  readonly says: ReadonlyMap<string, readonly (readonly [number, number])[]>;
  readonly painted: ReadonlyMap<string, boolean>;
  readonly seeds: ReadonlyMap<string, number>;
  readonly kinds: ReadonlyMap<string, string>;
};

const cache = new WeakMap<FilmTimeline, Map<string, Prepared>>();
export function prepare(film: FilmTimeline, sceneId: string): Prepared {
  let byScene = cache.get(film);
  if (!byScene) cache.set(film, (byScene = new Map()));
  const hit = byScene.get(sceneId);
  if (hit) return hit;
  const scene = film.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new Error(`unknown scene "${sceneId}"`);
  const prepared = build(film, scene);
  byScene.set(sceneId, prepared);
  return prepared;
}

function build(film: FilmTimeline, scene: Scene): Prepared {
  const plan = planScene(film, scene);
  const at = (e: TimelineEvent) => plan.eventTime.get(e) ?? 0;
  const painted = new Map(film.characters.map((c) => [c.id, Boolean(c.art)]));
  const seeds = new Map(plan.actors.map((a) => [a, hash(`${scene.id}:${a}`)]));
  const kinds = new Map(film.props.map((p) => [p.id, p.kind]));

  // footholds along each walk: n strides then a closing step that brings the feet together
  const walks = new Map<string, WalkPlan[]>();
  for (const a of plan.actors) {
    walks.set(a, (plan.walks.get(a) ?? []).map((w) => {
      const d = w.x1 - w.x0, dir: 1 | -1 = d > 0 ? 1 : -1;
      const n = Math.max(2, Math.ceil(Math.abs(d) / STEP));
      const pos = { front: w.x0 + FOOT_FRONT * dir, back: w.x0 + FOOT_BACK * dir };
      const steps: Step[] = [];
      for (let j = 0; j <= n; j++) {
        const leg = j % 2 === 0 ? "front" : "back";
        const off = leg === "front" ? FOOT_FRONT : FOOT_BACK;
        const to = (j < n ? w.x0 + (d * (j + 1)) / n : w.x1) + off * dir;
        steps.push({ leg, u0: j / (n + 1), u1: (j + 1) / (n + 1), from: pos[leg], to });
        pos[leg] = to;
      }
      // replay the footholds to find, at each boundary, the hip drop that keeps both planted feet in reach
      const at = { front: w.x0 + FOOT_FRONT * dir, back: w.x0 + FOOT_BACK * dir };
      const drops: number[] = [];
      for (let j = 0; j <= n + 1; j++) {
        if (j > 0) at[steps[j - 1]!.leg] = steps[j - 1]!.to;
        const root = lerp(w.x0, w.x1, j / (n + 1));
        drops.push(Math.max(hipDrop(Math.abs(at.front - (root + RIG.legFrontX * dir))), hipDrop(Math.abs(at.back - (root + RIG.legBackX * dir)))));
      }
      return { ...w, dir, steps, drops };
    }));
  }

  const hands = new Map<string, HandSeg[]>();
  const looks = new Map<string, Look[]>();
  const feels = new Map<string, [number, Emotion, number][]>();
  const startles = new Map<string, number[]>();
  const blinks = new Map<string, number[]>();
  const says = new Map<string, [number, number][]>();
  for (const a of plan.actors) {
    for (const h of ["front", "back"]) hands.set(`${a}:${h}`, []);
    looks.set(a, []);
    const c = scene.cast.find((x) => x.actor === a);
    feels.set(a, [[0, c?.emotion ?? "neutral", 1]]);
    startles.set(a, []);
    blinks.set(a, []);
    says.set(a, []);
  }
  const push = <T,>(m: Map<string, T[]>, k: string, v: T) => m.get(k)?.push(v);
  const ctx: Ctx = { film, scene, plan, prepared: null };
  const target = (t: Target) => (time: number) => targetPoint(ctx, t, time);
  const propAt = (prop: string) => (time: number) => propPoint(ctx, prop, time);

  const ordered = [...scene.events].sort((x, y) => at(x) - at(y));
  for (const e of ordered) {
    const t = at(e);
    switch (e.do) {
      case "look":
        push(looks, e.actor, { t0: t, t1: e.until ?? Infinity, target: target(e.target) });
        if (Math.abs(t) > 1e-6) push(blinks, e.actor, t);
        break;
      case "catch":
      case "pick": {
        const hand = e.hand ?? "front";
        // where the prop will be at the moment of contact: a flying prop is intercepted on its path
        const contactPoint = propPoint(ctx, e.prop, t, true);
        push(hands, `${e.actor}:${hand}`, { t0: t - REACH_SECONDS, ramp: REACH_SECONDS, kind: "reach", target: () => contactPoint, contact: { from: t, until: t, why: e.do } });
        // the carry begins just after contact, so the contact instant itself is still the reach (and is measured)
        push(hands, `${e.actor}:${hand}`, { t0: t + 1e-4, ramp: 0.6, kind: "carry" });
        push(looks, e.actor, { t0: t - (e.do === "catch" ? 1.1 : 0.8), t1: t + 0.5, target: propAt(e.prop) });
        break;
      }
      case "give": {
        const mid = (time: number): Vec => {
          const g = actorRoot(ctx, e.from, time), r = actorRoot(ctx, e.to, time);
          return [(g + r) / 2, RIG.hipY - 0.055];
        };
        const exchange = mid(t);
        for (const actor of [e.from, e.to]) push(hands, `${actor}:front`, { t0: t - REACH_SECONDS - 0.1, ramp: REACH_SECONDS + 0.1, kind: "reach", target: () => exchange, contact: { from: t, until: t, why: "give" } });
        push(hands, `${e.from}:front`, { t0: t + 0.15, ramp: 0.55, kind: "rest" });
        push(hands, `${e.to}:front`, { t0: t + 0.05, ramp: 0.6, kind: "carry" });
        push(looks, e.from, { t0: t - 1, t1: t + 0.6, target: target({ actor: e.to, part: "hand" }) });
        push(looks, e.to, { t0: t - 1, t1: t + 0.6, target: propAt(e.prop) });
        break;
      }
      case "place":
        push(hands, `${e.actor}:${handOf(plan, e.prop, e.actor, t)}`, { t0: t - REACH_SECONDS, ramp: REACH_SECONDS, kind: "reach", target: () => e.to, contact: { from: t, until: t, why: "place" } });
        push(hands, `${e.actor}:${handOf(plan, e.prop, e.actor, t)}`, { t0: t + 0.1, ramp: 0.5, kind: "rest" });
        push(looks, e.actor, { t0: t - 0.8, t1: t + 0.3, target: () => e.to });
        break;
      case "examine": {
        const hand = handOf(plan, e.prop, e.actor, t);
        push(hands, `${e.actor}:${hand}`, { t0: t, ramp: 0.5, kind: "examine" });
        push(hands, `${e.actor}:${hand}`, { t0: e.until, ramp: 0.5, kind: "carry" });
        push(looks, e.actor, { t0: t + 0.1, t1: e.until, target: propAt(e.prop) });
        break;
      }
      case "open": {
        const handle = (time: number): Vec => doorHandle(ctx, e.prop, time);
        // the hand stays on the handle for the whole swing (1.2 s), so the door never moves by itself
        push(hands, `${e.actor}:front`, { t0: t - REACH_SECONDS, ramp: REACH_SECONDS, kind: "reach", target: () => handle(t), contact: { from: t, until: t, why: "open" } });
        push(hands, `${e.actor}:front`, { t0: t + 1e-4, ramp: 0.01, kind: "follow", target: handle, contact: { from: t, until: t + 1.2, why: "open" } });
        push(hands, `${e.actor}:front`, { t0: t + 1.25, ramp: 0.5, kind: "rest" });
        push(looks, e.actor, { t0: t - 0.8, t1: t + 0.8, target: handle });
        break;
      }
      case "feel":
        push(feels, e.actor, [t, e.emotion, e.intensity ?? 1]);
        break;
      case "react": {
        const stim = plan.byId.get(e.to);
        const stimTarget = stim ? stimulusTarget(stim) : null;
        push(startles, e.actor, t);
        push(blinks, e.actor, t);
        if (stimTarget) push(looks, e.actor, { t0: t, t1: t + 2.6, target: target(stimTarget) });
        push(feels, e.actor, [t + 0.35, e.emotion ?? "surprised", 1]);
        break;
      }
      case "say":
        push(says, e.actor, [t, e.until]);
        break;
      case "turn":
        push(blinks, e.actor, t);
        break;
      default:
        break;
    }
  }
  for (const [a, segs] of [...hands.entries()]) hands.set(a, segs.sort((x, y) => x.t0 - y.t0));
  // the holder carries a prop it starts the scene with
  for (const p of scene.props) if (p.holder) hands.get(`${p.holder.actor}:${p.holder.hand}`)?.unshift({ t0: -1, ramp: 0.001, kind: "carry" });
  const prepared: Prepared = { plan, walks, hands, looks, feels, startles, blinks, says, painted, seeds, kinds };
  ctx.prepared = prepared;
  return prepared;
}

// What a reaction looks at: the thing that happened.
function stimulusTarget(e: TimelineEvent): Target | null {
  switch (e.do) {
    case "fly": case "catch": case "pick": case "place": case "examine": case "open": case "through": return { prop: e.prop };
    case "give": return { prop: e.prop };
    case "say": case "walk": case "turn": case "look": case "sit": case "stand": case "feel": return { actor: e.actor, part: "head" };
    case "react": return { actor: e.actor, part: "head" };
    case "weather": return { offscreen: "up" };
  }
}
const handOf = (plan: ScenePlan, prop: string, actor: string, t: number): Hand => {
  const s = spanAt(plan.props.get(prop), t - 1e-6);
  return s?.kind === "held" && s.holder.actor === actor ? s.holder.hand : "front";
};

// Walk progress over a walk's normalised time: speed eases up and down over `WALK_RAMP` seconds at each end and is
// constant between, so steps (evenly spaced in progress) keep a steady cadence instead of bunching mid-walk.
const WALK_RAMP = 0.35;
function walkProgress(w: { readonly from: number; readonly until: number }, tau: number): { u: number; rate: number } {
  const r = Math.min(0.5, WALK_RAMP / Math.max(1e-6, w.until - w.from)), v = 1 / (1 - r);
  const start = (x: number) => v * (x / 2 - (r / (2 * Math.PI)) * Math.sin((Math.PI * x) / r));
  const t = clamp01(tau);
  if (t < r) return { u: start(t), rate: v * Math.sin((Math.PI * t) / (2 * r)) ** 2 };
  if (t > 1 - r) return { u: 1 - start(1 - t), rate: v * Math.sin((Math.PI * (1 - t)) / (2 * r)) ** 2 };
  return { u: v * (r / 2 + t - r), rate: v };
}
// the normalised time at which a walk reaches progress `u` (progress only grows, so bisection finds it)
function walkTimeOf(w: { readonly from: number; readonly until: number }, u: number): number {
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (walkProgress(w, mid).u < u) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

// ---- world queries used while preparing and solving ---------------------------------------------------------------
type Ctx = { film: FilmTimeline; scene: Scene; plan: ScenePlan; prepared: Prepared | null };

function walkAt(walks: readonly Walk[] | undefined, t: number): Walk | undefined {
  return walks?.find((w) => t >= w.from && t < w.until);
}
// root x: walks move it; a seat pulls it onto the seat while sitting down
function actorRoot(ctx: Ctx, actor: string, t: number): number {
  const walks = ctx.plan.walks.get(actor) ?? [];
  const passes = ctx.plan.passes.get(actor) ?? [];
  // someone who comes out of a doorway waits behind it, at the doorway
  let x = passes[0]?.way === "out" ? passes[0].x : (ctx.plan.startX.get(actor) ?? 0);
  let since = -Infinity;
  for (const w of walks) {
    if (t >= w.until) [x, since] = [w.x1, w.until];
    else if (t >= w.from) return lerp(w.x0, w.x1, walkProgress(w, (t - w.from) / (w.until - w.from)).u);
    else break;
  }
  // stepping into a doorway lines up on its centre in the first steps
  for (const p of passes) if (t >= p.from && p.from >= since - 1e-9) x = p.way === "in" ? lerp(p.x0, p.x, ease.inOutSine((t - p.from) / (THROUGH_SECONDS * 0.4))) : p.x;
  for (const s of ctx.plan.seats.get(actor) ?? []) if (t >= s.from && t < s.until) return lerp(x, s.seatX, ease.inOutSine((t - s.from) / SIT_SECONDS));
  return x;
}
function facingSign(ctx: Ctx, actor: string, t: number): 1 | -1 {
  let f = ctx.plan.startFacing.get(actor) ?? 1;
  for (const [t0, nf] of ctx.plan.turns.get(actor) ?? []) if (t >= t0 + TURN_SECONDS / 2) f = nf;
  return f;
}
function targetPoint(ctx: Ctx, target: Target, t: number): Vec {
  if ("point" in target) return target.point;
  if ("offscreen" in target) {
    const span = ctx.film.sets.find((s) => s.id === ctx.scene.set)?.span ?? [-1, 1];
    return target.offscreen === "up" ? [(span[0] + span[1]) / 2, -1.2] : [target.offscreen === "left" ? span[0] - 1.5 : span[1] + 1.5, -0.25];
  }
  if ("prop" in target) return propPoint(ctx, target.prop, t);
  const x = actorRoot(ctx, target.actor, t);
  if (target.part === "hand" && ctx.prepared) {
    const f = solveActor(ctx.prepared, ctx, target.actor, t, false);
    return f.hands.front;
  }
  return [x, RIG.headY];
}
// A door's opening and where its handle is (from the hinge on its left edge, on the ground): its own size, or the default.
export function doorGeometry(prop: Prop | undefined): { readonly width: number; readonly height: number; readonly handle: Vec } {
  const [width, height] = prop?.size ?? [FURNITURE.door.width, FURNITURE.door.height];
  return { width, height, handle: [width - (FURNITURE.door.width - FURNITURE.door.handle[0]), FURNITURE.door.handle[1]] };
}
function doorHandle(ctx: Ctx, door: string, t: number): Vec {
  const at = ctx.scene.props.find((p) => p.prop === door)?.at ?? [0, 0];
  const open = doorOpen(ctx, door, t);
  const { handle } = doorGeometry(ctx.film.props.find((p) => p.id === door));
  // the panel turns about its hinge on the left edge; seen from the side its handle swings towards the hinge
  return [at[0] + handle[0] * (1 - 0.8 * open), handle[1]];
}
function doorOpen(ctx: Ctx, door: string, t: number): number {
  let open = 0;
  for (const e of ctx.scene.events) if (e.do === "open" && e.prop === door && t >= e.at) open = ease.inOutSine((t - e.at) / 1.2);
  return open;
}
// A prop's position: in its holder's hand, along its flight, or at rest. `predict` ignores holders from `t` on, so a
// catch can be planned against where the flight would have been.
function propPoint(ctx: Ctx, prop: string, t: number, predict = false): Vec {
  const spans = ctx.plan.props.get(prop);
  const s = spanAt(spans, predict ? t - 1e-6 : t);
  if (!s) return [0, 0];
  if (s.kind === "rest") return s.at;
  if (s.kind === "flying") return flightAt(s.event, t).p;
  if (!ctx.prepared) return [actorRoot(ctx, s.holder.actor, t), RIG.hipY];
  return solveActor(ctx.prepared, ctx, s.holder.actor, t, false).hands[s.holder.hand];
}
// A light flight: an eased glide with a gentle arc and a flutter that grows with `flutter`.
export function flightAt(e: EventOf<"fly">, t: number): { readonly p: Vec; readonly angle: number; readonly v: Vec } {
  const k = clamp01((t - e.at) / Math.max(0.01, e.until - e.at));
  const f = e.flutter ?? 0.5;
  const pos = (u: number): Vec => {
    const base = lerpV(e.from, e.to, u);
    return [base[0] + f * 0.012 * Math.sin(u * 17), base[1] - 0.06 * Math.sin(Math.PI * u) + f * 0.01 * Math.sin(u * 23 + 1)];
  };
  const p = pos(k), q = pos(Math.min(1, k + 0.01));
  const dt = 0.01 * (e.until - e.at);
  return { p, angle: f * 0.6 * Math.sin(k * 11) + (e.to[0] < e.from[0] ? -0.2 : 0.2), v: [(q[0] - p[0]) / dt, (q[1] - p[1]) / dt] };
}

// how far the hip sits below standing height for a planted foot `dx` ahead or behind it to stay in reach
const hipDrop = (dx: number) => Math.max(0, -Math.sqrt(Math.max(0, (LEG * 0.995) ** 2 - dx * dx)) - RIG.hipY);

// ---- solving one actor --------------------------------------------------------------------------------------------
function legsAndRoot(prep: Prepared, ctx: Ctx, actor: string, t: number, f: 1 | -1, rootX: number): { feet: { front: Vec; back: Vec }; y: number; lean: number; adjusting: boolean; swingPhase: number; speed: number } {
  const seed = prep.seeds.get(actor) ?? 0;
  const breathe = 0.0025 * Math.sin((2 * Math.PI * t) / 3.6 + (seed % 7));
  const w = (prep.walks.get(actor) ?? []).find((x) => t >= x.from && t < x.until);
  if (w) {
    const tau = (t - w.from) / (w.until - w.from);
    const { u, rate } = walkProgress(w, tau);
    const speed = (Math.abs(w.x1 - w.x0) * rate) / (w.until - w.from);
    const feet: { front: Vec; back: Vec } = { front: [0, 0], back: [0, 0] };
    let phase = 0;
    for (const leg of ["front", "back"] as const) {
      // the leg's position: planted at the end of its latest finished step, or swinging through its current one
      let x = w.x0 + (leg === "front" ? FOOT_FRONT : FOOT_BACK) * w.dir, y = 0;
      for (const s of w.steps) {
        if (s.leg !== leg) continue;
        if (u >= s.u1) x = s.to;
        else if (u >= s.u0) {
          const k = (u - s.u0) / (s.u1 - s.u0);
          x = lerp(s.from, s.to, ease.inOutSine(k));
          // the foot peels off smoothly, travels high and plants decisively (heel strike) instead of drifting down
          const up = k < 0.35 ? (k / 0.35) ** 2 * (3 - 2 * (k / 0.35)) : 1 - ((k - 0.35) / 0.65) ** 3;
          y = -0.017 * up;
          phase = k;
          break;
        } else break;
      }
      feet[leg] = [x, y];
    }
    // the hip follows a smooth gait curve: lowest when both feet are down (by exactly the drop that keeps them in
    // reach), rising through single support; the planted foot's own reach is a floor under it
    const j = Math.min(w.steps.length - 1, Math.floor(u * w.steps.length));
    const k = clamp01(u * w.steps.length - j);
    const envelope = Math.cos(Math.PI * k) ** 2 * (k < 0.5 ? w.drops[j]! : w.drops[j + 1]!);
    // every foot must reach its target (the swinging one at its lifted height); the envelope smooths the rest
    const reach = (foot: Vec, legX: number) => foot[1] + hipDrop(Math.abs(foot[0] - (rootX + legX * w.dir))) + 0.0005;
    // log-sum-exp: never below the hardest requirement (so every foot reaches), and smooth where they trade places
    const terms = [envelope, reach(feet.front, RIG.legFrontX), reach(feet.back, RIG.legBackX)];
    const top = Math.max(...terms), soft = 0.003;
    let y = top + soft * Math.log(terms.reduce((sum, v) => sum + Math.exp((v - top) / soft), 0)) + breathe - 0.003 * Math.sin(Math.PI * k) ** 2;
    return { feet, y, lean: 0.17 * speed, adjusting: false, swingPhase: phase, speed };
  }
  // seated, or getting into / out of a seat
  for (const s of prep.plan.seats.get(actor) ?? []) {
    const into = clamp01((t - s.from) / SIT_SECONDS), outOf = s.until === Infinity ? 0 : clamp01((t - s.until) / SIT_SECONDS);
    if (t < s.from || (s.until !== Infinity && t >= s.until + SIT_SECONDS)) continue;
    const k = t < s.until ? ease.inOutSine(into) : 1 - ease.inOutSine(outOf);
    const standFront: Vec = [rootX + FOOT_FRONT * f, 0], standBack: Vec = [rootX + FOOT_BACK * f, 0];
    const seatFront: Vec = [s.seatX + 0.082 * f, 0], seatBack: Vec = [s.seatX + 0.07 * f, 0];
    // two small steps forward into the seated stance (and back out), feet lifted while they move
    const stepK = (a: number, b: number) => clamp01((k - a) / (b - a));
    const kf = stepK(0, 0.45), kb = stepK(0.2, 0.65);
    const feet = {
      front: [lerp(standFront[0], seatFront[0], ease.inOutSine(kf)), -0.012 * Math.sin(Math.PI * kf)] as Vec,
      back: [lerp(standBack[0], seatBack[0], ease.inOutSine(kb)), -0.012 * Math.sin(Math.PI * kb)] as Vec,
    };
    const y = lerp(0, SEAT_HIP_Y - RIG.hipY, ease.inOutCubic(k)) + breathe * 0.6;
    // weight goes forward over the feet to sit down or get up, then settles back
    const lean = 0.32 * Math.sin(Math.PI * clamp01(k * 1.15)) * (k < 1 ? 1 : 0) - 0.02 * k;
    return { feet, y, lean, adjusting: k > 0 && k < 1, swingPhase: 0, speed: 0 };
  }
  const sway = 0.004 * Math.sin((2 * Math.PI * t) / 5.3 + (seed % 11));
  const y = breathe + Math.abs(sway) * 0.2;
  const turn = (prep.plan.turns.get(actor) ?? []).find(([t0]) => t >= t0 && t < t0 + TURN_SECONDS);
  if (turn) {
    // turning on the spot: each foot shifts onto its place in the new stance (the old front foot becomes the back
    // one), the second one lifted, so neither slides across the other
    const k = (t - turn[0]) / TURN_SECONDS, f0 = -turn[1], f1 = turn[1];
    const a: Vec = [rootX + lerp(FOOT_FRONT * f0, FOOT_BACK * f1, ease.inOutSine(clamp01(k * 2))), 0];
    const b: Vec = [rootX + lerp(FOOT_BACK * f0, FOOT_FRONT * f1, ease.inOutSine(clamp01(k * 2 - 1))), -0.008 * Math.sin(Math.PI * clamp01(k * 2 - 1))];
    return { feet: k < 0.5 ? { front: a, back: b } : { front: b, back: a }, y, lean: 0, adjusting: true, swingPhase: 0, speed: 0 };
  }
  return { feet: { front: [rootX + FOOT_FRONT * f, 0], back: [rootX + FOOT_BACK * f, 0] }, y, lean: 0, adjusting: false, swingPhase: 0, speed: 0 };
}

function handSegAt(prep: Prepared, key: string, t: number): { seg: HandSeg; prev: HandSeg | undefined } | null {
  const segs = prep.hands.get(key) ?? [];
  let idx = -1;
  for (let i = 0; i < segs.length; i++) if (segs[i]!.t0 <= t) idx = i;
  if (idx < 0) return null;
  return { seg: segs[idx]!, prev: segs[idx - 1] };
}

function solveActor(prep: Prepared, ctx: Ctx, actor: string, t: number, full = true): ActorFrame {
  const f = facingSign(ctx, actor, t);
  const painted = prep.painted.get(actor) ?? false;
  const seed = prep.seeds.get(actor) ?? 0;
  const seat = (prep.plan.seats.get(actor) ?? []).find((s) => t >= s.from && t < s.until)?.seat ?? null;
  const facing = f;
  let turn = 0;
  for (const [t0] of prep.plan.turns.get(actor) ?? []) if (t >= t0 && t < t0 + TURN_SECONDS) turn = Math.max(1e-6, (t - t0) / TURN_SECONDS);
  const passes = prep.plan.passes.get(actor) ?? [];
  let depth = passes[0]?.way === "out" ? 1 : 0, door = passes[0]?.door ?? null, view: ActorFrame["view"] = turn > 0.25 && turn < 0.75 ? "front" : "side", passing = false;
  for (const p of passes) {
    if (t < p.from) break;
    const k = clamp01((t - p.from) / (p.until - p.from));
    depth = p.way === "in" ? k : 1 - k;
    door = p.door;
    if (t < p.until) {
      passing = true;
      // the back turns to the camera during the first step in (while lining up on the doorway); coming out, the face
      // turns aside during the last step
      view = depth < VIEW_SWITCH_DEPTH ? "side" : p.way === "in" ? "back" : "front";
    }
  }
  const sway = seat ? 0 : 0.004 * Math.sin((2 * Math.PI * t) / 5.3 + (seed % 11));
  const rootX = actorRoot(ctx, actor, t) + (walkAt(ctx.plan.walks.get(actor), t) ? 0 : sway);
  const legs = legsAndRoot(prep, ctx, actor, t, f, rootX - sway);

  // emotion, blended over 0.6 s, and a startle when a reaction lands
  const feels = prep.feels.get(actor) ?? [];
  let cur: Affect = AFFECT.neutral, emotion: Emotion = "neutral";
  for (let i = 0; i < feels.length; i++) {
    const [t0, emo, amt] = feels[i]!;
    if (t0 > t) break;
    const k = ease.inOutSine((t - t0) / 0.6);
    const next = AFFECT[emo];
    cur = Object.fromEntries(Object.keys(next).map((key) => [key, lerp(cur[key as keyof Affect], next[key as keyof Affect] * amt, k)])) as Affect;
    emotion = emo;
  }
  let startle = 0;
  for (const s of prep.startles.get(actor) ?? []) if (t >= s && t < s + 0.7) startle = Math.max(startle, Math.sin((Math.PI * (t - s)) / 0.7));

  let lean = legs.lean + cur.lean - 0.07 * startle;

  // attention: the most recent look that is still running; eyes lead, the head and torso follow later
  // a shallow solve (used to aim someone else's gaze) ignores looks, so two actors looking at each other cannot recurse
  // a shallow solve (used to aim someone else's gaze) ignores looks, so two actors looking at each other cannot recurse
  const allLooks = full ? (prep.looks.get(actor) ?? []) : [];
  const activeAt = (time: number) => {
    let found: Look | undefined;
    for (const l of allLooks) if (time >= l.t0 && time < l.t1) found = l;
    return found;
  };
  const angleOf = (l: Look | undefined, time: number): number => {
    if (!l) return 0;
    const tgt = l.target(time);
    const dx = (tgt[0] - rootX) * f, dy = tgt[1] - (RIG.headY + legs.y);
    // behind the actor: look over the shoulder as far as the neck allows
    return Math.atan2(dy, Math.max(Math.abs(dx) * 0.4, dx));
  };
  // attention at a moment: the active look, blended over 0.3 s from whatever held attention before it started (or
  // back to neutral after the last one ended), so a change of target is a turn of the head, never a snap
  const lookAngle = (delay: number): { a: number; w: number } => {
    const time = t - delay;
    const cur = activeAt(time);
    let since = cur ? cur.t0 : -Infinity;
    if (!cur) for (const l of allLooks) if (l.t1 <= time && l.t1 > since) since = l.t1;
    if (since === -Infinity) return { a: 0, w: 0 };
    const prev = activeAt(since - 1e-3);
    const k = ease.inOutSine((time - since) / 0.3);
    return { a: lerp(angleOf(prev, time), angleOf(cur, time), k), w: lerp(prev ? 1 : 0, cur ? 1 : 0, k) };
  };
  const eyes = lookAngle(0.04), head = lookAngle(0.16), torso = lookAngle(0.34);
  lean += 0.12 * torso.w * Math.max(-0.5, Math.min(0.6, torso.a));

  // hands: reaches and holds solved with IK in the leaned upper-body frame
  const drop = shoulderDrop(painted);
  const sy = RIG.shoulderY - RIG.hipY + drop;
  const hipW: Vec = [rootX, RIG.hipY + legs.y];
  const toHip = (p: Vec): Vec => [(p[0] - hipW[0]) * f, p[1] - hipW[1]];
  const legIK = (foot: Vec, ox: number): Limb => {
    const local = toHip(foot);
    return ik2(ox, 0, local[0], local[1], RIG.thigh, RIG.shin, 1);
  };
  const legFront = legIK(legs.feet.front, RIG.legFrontX);
  const legBack = legIK(legs.feet.back, RIG.legBackX);

  // a reach that cannot be made upright is made by leaning towards it
  const solveHand = (hand: Hand, rest: Limb): { limb: Limb; contact: Contact | null } => {
    const ox = hand === "front" ? RIG.armFrontX : RIG.armBackX;
    const found = handSegAt(prep, `${actor}:${hand}`, t);
    if (!found) return { limb: rest, contact: null };
    const { seg, prev } = found;
    const localTarget = (s: HandSeg | undefined, time: number): Vec | null => {
      if (!s) return null;
      if (s.kind === "rest") return null;
      if (s.kind === "carry") return CARRY;
      if (s.kind === "examine") return EXAMINE;
      return toHip(s.target!(time));
    };
    const k = seg.kind === "reach" ? ease.inOutCubic((t - seg.t0) / seg.ramp) : seg.kind === "carry" ? ease.settle((t - seg.t0) / seg.ramp) : ease.inOutSine((t - seg.t0) / seg.ramp);
    const restEnd = (): Vec => {
      const leaned = limbEnd(ox, sy, rest, RIG.upperArm, RIG.forearm).end;
      return fromLeaned(leaned, lean);
    };
    const from = localTarget(prev, seg.t0) ?? restEnd();
    const to = localTarget(seg, t) ?? restEnd();
    let p = lerpV(from, to, k);
    // arcs: a hand travelling between targets rises a little on the way
    p = [p[0], p[1] - 0.018 * Math.sin(Math.PI * clamp01(k))];
    if (seg.kind === "rest" && k >= 1) return { limb: rest, contact: null };
    let leaned = toLeaned(p, lean);
    const shoulder: Vec = [ox, sy];
    // the lean follows the hand's (continuous) target, so it eases in with a reach and out after it
    if (Math.hypot(leaned[0] - shoulder[0], leaned[1] - shoulder[1]) > ARM * 0.97) {
      let lo = 0, hi = 0.5;
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        const q = toLeaned(p, lean + mid);
        if (Math.hypot(q[0] - shoulder[0], q[1] - shoulder[1]) <= ARM * 0.97) hi = mid;
        else lo = mid;
      }
      lean += hi;
      leaned = toLeaned(p, lean);
    }
    const limb = ik2(ox, sy, leaned[0], leaned[1], RIG.upperArm, RIG.forearm, -1);
    const contact = seg.contact && t >= seg.contact.from - 1e-6 && t <= seg.contact.until + 1e-6 && seg.target ? { actor, hand, target: seg.target(t), why: seg.contact.why } : null;
    return { limb, contact };
  };
  // walking, each arm swings with the opposite leg
  // the swing grows with walking speed, so it starts and stops with the walk instead of switching on
  const walking = Math.min(1, legs.speed / 0.2);
  // arms swing against the legs, following the (eased, smooth) spread of the feet rather than the leg angles, so a
  // heel strike does not kick the hands
  const spread = (legs.feet.front[0] - legs.feet.back[0]) * f - (FOOT_FRONT - FOOT_BACK);
  const restFront: Limb = [REST_ARM_FRONT[0] - walking * 3.6 * spread, REST_ARM_FRONT[1] + 0.05 * startle + 0.12 * walking];
  const restBack: Limb = [REST_ARM_BACK[0] + walking * 3.6 * spread, REST_ARM_BACK[1] + 0.12 * walking];
  const front = solveHand("front", restFront);
  const back = solveHand("back", restBack);

  // world positions of what was drawn (forward kinematics of the final pose)
  const fk = (localHip: Vec): Vec => [hipW[0] + localHip[0] * facing, hipW[1] + localHip[1]];

  // face: blink (periodic, plus on turns and reactions), speech, emotion
  let blink = blinkAt(t, seed);
  for (const b of prep.blinks.get(actor) ?? []) if (t >= b && t < b + 0.16) blink = Math.min(blink, 1 - Math.sin((Math.PI * (t - b)) / 0.16));
  const talking = (prep.says.get(actor) ?? []).some(([a, b]) => t >= a && t < b);
  const mouth: MouthShape = talking ? syllable(t, seed) : startle > 0.4 ? 2 : cur.jaw > 0.4 ? 1 : 0;
  const headTilt = cur.head + 0.55 * head.w * Math.max(-0.6, Math.min(0.6, head.a)) - 0.06 * startle;
  const gaze = eyes.w > 0 ? eyes.a : 0;

  const bones = skeleton({ lean, headTilt, armBack: back.limb, armFront: front.limb, legBack, legFront }, painted);
  const pose: Pose = {
    x: 0,
    y: legs.y,
    lean,
    headTilt,
    gazeX: eyes.w > 0 ? lerp(0.3, Math.cos(gaze), eyes.w) : 0.3,
    gazeY: eyes.w > 0 ? lerp(0, Math.sin(gaze), eyes.w) : 0,
    blink,
    mouth,
    armBack: back.limb,
    armFront: front.limb,
    legBack,
    legFront,
    face: { brow: cur.brow + 0.8 * startle, innerBrow: cur.innerBrow, lid: cur.lid, smile: cur.smile, jaw: cur.jaw },
  };
  return {
    actor,
    x: rootX,
    facing,
    pose,
    hands: { front: fk(bones.armFront.end), back: fk(bones.armBack.end) },
    feet: { front: fk(bones.legFront.end), back: fk(bones.legBack.end) },
    head: fk(fromLeaned([0, RIG.headY - RIG.hipY], lean)),
    emotion,
    seat,
    turn,
    view,
    depth,
    door: depth > 0 ? door : null,
    adjusting: legs.adjusting || turn > 0 || passing,
    painted,
    contacts: [front.contact, back.contact].filter((c): c is Contact => c !== null),
  };
}

export function blinkAt(t: number, seed: number): number {
  let b = 0.6 + noise(seed, -1) * 1.5;
  for (let k = 0; k < 400 && b <= t; k++) {
    if (t < b + 0.14) return 1 - Math.sin((Math.PI * (t - b)) / 0.14);
    b += 2.8 + noise(seed, k) * 1.8;
  }
  return 1;
}
const syllable = (t: number, seed: number): MouthShape => {
  const r = noise(seed, Math.floor(t * 9));
  return r < 0.18 ? 0 : r < 0.48 ? 1 : r < 0.78 ? 2 : 3;
};

// ---- the scene at time t ------------------------------------------------------------------------------------------
export function solveScene(film: FilmTimeline, sceneId: string, t: number): SceneFrame {
  const prep = prepare(film, sceneId);
  const scene = prep.plan.scene;
  const ctx: Ctx = { film, scene, plan: prep.plan, prepared: prep };
  const actors = prep.plan.actors.map((a) => solveActor(prep, ctx, a, t));
  const byActor = new Map(actors.map((a) => [a.actor, a]));
  const contacts: Contact[] = actors.flatMap((a) => a.contacts);
  const props: PropFrame[] = scene.props.map((p) => {
    const kind = prep.kinds.get(p.prop) ?? "photo";
    const s = spanAt(prep.plan.props.get(p.prop), t);
    const open = kind === "door" ? doorOpen(ctx, p.prop, t) : 0;
    if (s?.kind === "held") {
      const holder = byActor.get(s.holder.actor);
      const hand = holder?.hands[s.holder.hand] ?? [0, 0];
      return { prop: p.prop, kind, x: hand[0], y: hand[1], angle: 0, holder: s.holder, flying: false, open };
    }
    if (s?.kind === "flying") {
      const fl = flightAt(s.event, t);
      return { prop: p.prop, kind, x: fl.p[0], y: fl.p[1], angle: fl.angle, holder: null, flying: true, open };
    }
    const at = s?.kind === "rest" ? s.at : (p.at ?? [0, 0]);
    return { prop: p.prop, kind, x: at[0], y: at[1], angle: 0, holder: null, flying: false, open };
  });
  const { rain, wind } = weatherAt(scene, t);
  return { scene: sceneId, t, actors, props, contacts, rain, wind };
}

// ---- sound events caused by motion --------------------------------------------------------------------------------
export type SoundEvent = { readonly t: number; readonly kind: "footstep" | "grasp" | "release" | "door" | "sit" | "stand" | "rustle"; readonly x: number; readonly actor?: string };
export function soundEvents(film: FilmTimeline, sceneId: string): SoundEvent[] {
  const prep = prepare(film, sceneId);
  const scene = prep.plan.scene;
  const ctx: Ctx = { film, scene, plan: prep.plan, prepared: prep };
  const out: SoundEvent[] = [];
  for (const [actor, walks] of prep.walks) {
    for (const w of walks) {
      // each step lands when its swing ends: invert the walk's progress to find the time
      for (const s of w.steps) {
        const tau = walkTimeOf(w, s.u1);
        out.push({ t: w.from + tau * (w.until - w.from), kind: "footstep", x: s.to, actor });
      }
    }
    // steps through a doorway (left unattributed: they are not a walk's cadence)
    for (const p of prep.plan.passes.get(actor) ?? []) for (const k of [0.2, 0.45, 0.7]) out.push({ t: p.from + k * THROUGH_SECONDS, kind: "footstep", x: p.x });
    for (const s of prep.plan.seats.get(actor) ?? []) {
      out.push({ t: s.from + SIT_SECONDS * 0.8, kind: "sit", x: s.seatX, actor });
      if (s.until !== Infinity) out.push({ t: s.until + SIT_SECONDS * 0.3, kind: "stand", x: s.seatX, actor });
    }
  }
  for (const e of scene.events) {
    const t = prep.plan.eventTime.get(e) ?? 0;
    // where the sound happens: the acting body at that moment, not where it started the scene
    const who = "actor" in e ? e.actor : e.do === "give" ? e.to : null;
    const x = who ? actorRoot(ctx, who, t) : e.do === "fly" ? e.from[0] : 0;
    if (e.do === "catch" || e.do === "pick") out.push({ t, kind: "grasp", x, actor: e.actor });
    else if (e.do === "give") out.push({ t, kind: "grasp", x, actor: e.to });
    else if (e.do === "place") out.push({ t, kind: "release", x, actor: e.actor });
    else if (e.do === "open") out.push({ t: t + 0.05, kind: "door", x, actor: e.actor });
    else if (e.do === "examine") out.push({ t: t + 0.25, kind: "rustle", x, actor: e.actor });
    else if (e.do === "fly") out.push({ t, kind: "rustle", x: e.from[0] });
  }
  return out.sort((a, b) => a.t - b.t);
}

// Problems only the solver can see: targets a body cannot reach even when leaning.
export function motionIssues(film: FilmTimeline): Issue[] {
  const issues: Issue[] = [];
  film.scenes.forEach((scene, si) => {
    let prep: Prepared;
    try {
      prep = prepare(film, scene.id);
    } catch {
      return;
    }
    // A hand does one thing at a time: a later action that takes the hand before a contact ends silently drops it.
    for (const [key, segs] of prep.hands) {
      for (const seg of segs) {
        if (!seg.contact) continue;
        for (const tc of [Math.max(seg.contact.from, seg.t0), seg.contact.until]) {
          if (handSegAt(prep, key, tc)?.seg === seg) continue;
          const [actor, hand] = key.split(":");
          issues.push({ path: `scenes.${si}`, code: "hand-busy", message: `${actor}'s ${hand} hand is still busy with another action when it should ${seg.contact.why} at ${tc.toFixed(2)} s; leave at least ${REACH_SECONDS.toFixed(1)} s between actions of one hand, or use the other hand` });
          break;
        }
      }
    }
    for (const t of [...new Set(scene.events.map((e) => prep.plan.eventTime.get(e) ?? 0))]) {
      const frame = solveScene(film, scene.id, t);
      for (const c of frame.contacts) {
        const a = frame.actors.find((x) => x.actor === c.actor);
        if (!a) continue;
        const gap = Math.hypot(a.hands[c.hand][0] - c.target[0], a.hands[c.hand][1] - c.target[1]);
        if (gap > 0.01) issues.push({ path: `scenes.${si}`, code: "out-of-reach", message: `${c.actor}'s ${c.hand} hand misses its ${c.why} target at ${t.toFixed(2)} s by ${gap.toFixed(3)} (reach is about ${ARM.toFixed(2)} from the shoulder); move the actor or the target closer` });
      }
    }
  });
  return issues;
}
