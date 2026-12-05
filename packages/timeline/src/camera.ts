import { RIG } from "./rig";
import type { FilmTimeline, Shot, Target } from "./schema";
import { solveScene, type ActorFrame, type SceneFrame } from "./solve";

// Film time ↔ scene time, and where each shot's camera looks. The camera is computed from the world (where the
// subjects actually are), so eyelines, screen direction and framing follow the action instead of fixed slots.

export type Cut = { readonly shot: Shot; readonly index: number; readonly start: number; readonly duration: number };
export function cutsOf(film: FilmTimeline): { readonly cuts: readonly Cut[]; readonly duration: number } {
  let start = 0;
  const cuts = film.shots.map((shot, index) => {
    const duration = Math.max(0, shot.to - shot.from);
    const c = { shot, index, start, duration };
    start += duration;
    return c;
  });
  return { cuts, duration: start };
}
// The cut showing film time `time` and the scene time it shows.
export function cutAt(film: FilmTimeline, time: number): { readonly cut: Cut; readonly sceneTime: number } {
  const { cuts } = cutsOf(film);
  const cut = cuts.find((c) => time < c.start + c.duration) ?? cuts[cuts.length - 1]!;
  return { cut, sceneTime: cut.shot.from + Math.max(0, Math.min(cut.duration, time - cut.start)) };
}

export type Camera = {
  // centre of the picture in set units, and how tall a slice of the set it shows
  readonly cx: number;
  readonly cy: number;
  readonly height: number;
  // 0 a wide view … 1 a close insert: how shallow the focus is
  readonly focus: number;
  // the over-the-shoulder actor and which side of the picture it fills
  readonly ots: { readonly actor: string; readonly side: -1 | 1 } | null;
};

// an insert holds a hand-sized prop with the hand around it (at 0.07 a hand filled a quarter of the picture)
const HEIGHT = { wide: 0.62, medium: 0.3, close: 0.15, insert: 0.1 } as const;
const FOCUS = { wide: 0, medium: 0.45, close: 0.8, insert: 1 } as const;

type Pt = [number, number];

// Who a shot must keep in frame at a moment: its subject, plus anyone the subject is exchanging something with or
// looking at during the shot (an interaction is shown with both participants); with no subject, everyone on set.
function framedActors(film: FilmTimeline, shot: Shot, frame: SceneFrame): readonly ActorFrame[] {
  const subject = shot.subject && "actor" in shot.subject ? shot.subject.actor : null;
  const scene = film.scenes.find((s) => s.id === shot.scene);
  const span = film.sets.find((s) => s.id === scene?.set)?.span ?? [-Infinity, Infinity];
  const others = frame.actors.filter((a) => a.actor !== shot.ots);
  if (!subject) {
    const onSet = others.filter((a) => a.x >= span[0] - 0.05 && a.x <= span[1] + 0.05);
    return onSet.length ? onSet : others;
  }
  const with_ = new Set([subject]);
  if (shot.framing === "medium" || shot.framing === "wide") {
    for (const e of scene?.events ?? []) {
      const at = "at" in e ? e.at : null;
      if (at === null || at < shot.from - 0.6 || at > shot.to) continue;
      if (e.do === "give" && (e.from === subject || e.to === subject)) with_.add(e.from === subject ? e.to : e.from);
      if (e.do === "look" && e.actor === subject && "actor" in e.target) with_.add(e.target.actor);
    }
  }
  with_.delete(shot.ots ?? "");
  // the subject first: it is who the camera stays on when the others cannot be held in the same picture
  return others.filter((a) => with_.has(a.actor)).sort((a, b) => Number(b.actor === subject) - Number(a.actor === subject));
}

function subjectPoints(film: FilmTimeline, shot: Shot, frame: SceneFrame): { points: Pt[]; facing: number } {
  const subject = shot.subject;
  if (subject && "prop" in subject) {
    const p = frame.props.find((x) => x.prop === subject.prop);
    // a held card sits just above the fingers: frame the card, not the hand
    return { points: p ? [[p.x, p.y - (p.holder ? 0.02 : 0.01)]] : [], facing: 0 };
  }
  if (subject && "point" in subject) return { points: [[subject.point[0], subject.point[1]]], facing: 0 };
  if (subject && "actor" in subject && subject.part === "hand") {
    const a = frame.actors.find((x) => x.actor === subject.actor);
    return { points: a ? [[a.hands.front[0], a.hands.front[1]]] : [], facing: a ? Math.sign(a.facing) : 0 };
  }
  const actors = framedActors(film, shot, frame);
  const points = actors.map((a): Pt => {
    if (shot.framing === "close") return [a.head[0], a.head[1] + 0.012];
    if (shot.framing === "medium") return [a.x, -0.245 + a.pose.y];
    return [a.x, a.pose.y];
  });
  // a close-up of someone reading or looking at something in their hand holds that thing too
  if (shot.framing === "close" && subject && "actor" in subject) {
    const scene = film.scenes.find((s) => s.id === shot.scene);
    for (const e of scene?.events ?? []) {
      if (e.do !== "examine" || e.actor !== subject.actor || e.until < shot.from || e.at > shot.to) continue;
      const p = frame.props.find((x) => x.prop === e.prop);
      if (p?.holder) points.push([p.x, p.y - 0.02]);
    }
  }
  return { points, facing: actors.length === 1 ? Math.sign(actors[0]!.facing) : 0 };
}

// Per-shot decisions, made once: the move (it holds still unless the subject travels far enough to leave the
// picture, then follows: a move motivated by the action), one vertical framing for the whole shot (so sitting down
// and standing up read as movement on screen) and the height that keeps that movement in frame.
type ShotPlan = { readonly move: NonNullable<Shot["move"]>; readonly cy: number | null; readonly height: number };
const plans = new WeakMap<FilmTimeline, Map<string, ShotPlan>>();
function planShot(film: FilmTimeline, shot: Shot, aspect: number): ShotPlan {
  let byShot = plans.get(film);
  if (!byShot) plans.set(film, (byShot = new Map()));
  const key = `${shot.id}@${aspect.toFixed(4)}`;
  const hit = byShot.get(key);
  if (hit) return hit;
  const times = [0, 0.25, 0.5, 0.75, 1].map((k) => shot.from + (shot.to - shot.from) * k);
  const samples = times.map((t) => subjectPoints(film, shot, solveScene(film, shot.scene, t)).points);
  const centre = (ps: Pt[]) => (ps.length ? ps.reduce((s, p) => s + p[0], 0) / ps.length : 0);
  const base: number = HEIGHT[shot.framing];
  const move = shot.move ?? (Math.abs(centre(samples[4]!) - centre(samples[0]!)) > 0.3 * base * aspect ? "follow" : "static");
  let cy: number | null = null, height = base;
  if (shot.framing !== "wide") {
    const ys = samples.flatMap((ps) => ps.map((p) => p[1]));
    if (ys.length) {
      const lo = Math.min(...ys), hi = Math.max(...ys);
      cy = (lo + hi) / 2;
      // a body that rises or sinks during the shot stays in frame: the picture grows to hold the whole movement
      height = Math.max(base, (hi - lo) / 0.55);
    }
  }
  const plan = { move, cy, height };
  byShot.set(key, plan);
  return plan;
}

export function cameraAt(film: FilmTimeline, shot: Shot, sceneTime: number, aspect: number): Camera {
  const plan = planShot(film, shot, aspect);
  const move = plan.move;
  const sample = (t: number) => subjectPoints(film, shot, solveScene(film, shot.scene, t));
  // a static camera frames the subject where it is when the shot starts; a following one keeps it framed, trailing
  // the subject a little like an operator would, but never so far behind that it leaves the picture
  let { points, facing } = sample(move === "follow" ? sceneTime : shot.from);
  let height = plan.height;
  if (move === "follow") {
    const lagged = [0, 0.1, 0.2, 0.3, 0.4].map((d) => sample(Math.max(shot.from, sceneTime - d)).points);
    const width0 = height * aspect;
    points = points.map((p, i): Pt => {
      const avg = lagged.reduce((s, ps) => s + (ps[i]?.[0] ?? p[0]), 0) / lagged.length;
      return [Math.max(p[0] - 0.22 * width0, Math.min(p[0] + 0.22 * width0, avg)), p[1]];
    });
  }
  const xs = points.map((p) => p[0]);
  const spread = xs.length ? Math.max(...xs) - Math.min(...xs) : 0;
  const cap = shot.framing === "wide" ? 1.1 : shot.framing === "close" ? 0.24 : 0.6;
  const want = (spread * (shot.framing === "wide" ? 1.5 : shot.framing === "close" ? 1.8 : 1.6)) / aspect;
  let cx = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0;
  if (want > height) {
    if (want <= cap) height = want;
    else {
      // too far apart to hold both: stay on the first framed person (the subject) rather than on empty space between
      height = cap;
      cx = xs[0]!;
    }
  }
  const width = height * aspect;
  // lead room: leave space in front of a single subject's face
  cx += facing * width * (shot.framing === "wide" ? 0.08 : 0.14);
  const cy = shot.framing === "wide" ? -height * 0.27 + RIG.hipY * 0.15 : (plan.cy ?? -0.24);
  const p = shot.to > shot.from ? Math.max(0, Math.min(1, (sceneTime - shot.from) / (shot.to - shot.from))) : 0;
  const k = -(Math.cos(Math.PI * p) - 1) / 2;
  if (move === "push-in") height *= 1.12 - 0.22 * k;
  if (move === "pull-out") height *= 0.9 + 0.22 * k;
  let ots: Camera["ots"] = null;
  if (shot.ots) {
    const o = solveScene(film, shot.scene, sceneTime).actors.find((a) => a.actor === shot.ots);
    if (o) ots = { actor: o.actor, side: o.x >= cx ? 1 : -1 };
  }
  return { cx, cy, height, focus: FOCUS[shot.framing], ots };
}
