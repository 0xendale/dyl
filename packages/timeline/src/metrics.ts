import type { FilmTimeline } from "./schema";
import { cameraAt, cutsOf } from "./camera";
import { soundEvents, solveScene, type ActorFrame, type SceneFrame } from "./solve";
import { validateTimeline, type Issue } from "./state";

// Deterministic quality measurements of a solved film. They read only the solver's output (the forward kinematics of
// the poses that will be drawn), never its intentions, so a regression in the solver shows up here.
export type FilmMetrics = {
  readonly frames: number;
  // how far a planted foot moves in world space (set units); a character is about 0.33 tall
  readonly footSlide: { readonly maxPerPlant: number; readonly total: number };
  // the same, during turns and while getting into or out of a seat, where feet are allowed to pivot (reported apart)
  readonly adjustSlide: { readonly maxPerPlant: number };
  // how far a hand is from what it should be touching, at the moments it should touch it
  readonly contactGap: { readonly max: number; readonly samples: number };
  // that gap on screen, in pixels at the given frame size, for contacts inside a shot
  readonly contactGapPx: { readonly max: number; readonly samples: number };
  // joint jump across cuts that continue the same scene time (the same instant seen from both shots). The solver
  // depends on scene time only, so this is an invariant check: it fails if motion ever depends on the shot.
  readonly cutJump: { readonly max: number; readonly cuts: number };
  // continuous cuts where two people swap sides of the picture (a broken screen direction)
  readonly screenOrderBreaks: number;
  // largest second difference of the head or a hand between frames (set units per frame²): harsh starts and stops
  readonly jerk: { readonly max: number; readonly at: number };
  readonly facingFlipsAtCuts: number;
  // seconds between each footstep sound and the frame its foot lands
  readonly footstepSync: { readonly maxOffset: number; readonly steps: number };
  // walking rhythm from the footstep times: the fastest rate (steps per second) between two steps of one walk, and
  // within each walk the longest interval over the shortest, not counting its first and last steps (starting and
  // stopping are allowed to be slower). An even walk has a spread near 1.
  readonly cadence: { readonly peak: number; readonly spread: number };
  readonly issues: readonly Issue[];
};

const PLANTED = -0.0005;
// a foot has landed once it is this close to the ground (tighter than PLANTED, so a landing is timed to the frame)
const LANDED = -0.001;
const joints = (a: ActorFrame) => [a.head, a.hands.front, a.hands.back, a.feet.front, a.feet.back];
const dist = (p: readonly [number, number], q: readonly [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1]);

export function measureFilm(film: FilmTimeline, fps = 30, frameSize: { readonly width: number; readonly height: number } = { width: 720, height: 1280 }): FilmMetrics {
  const issues = validateTimeline(film);
  let jerkMax = 0, jerkAt = 0;
  let adjustMax = 0, pxMax = 0, pxSamples = 0;
  const aspect = frameSize.width / frameSize.height;
  const { cuts: filmCuts } = cutsOf(film);
  let frames = 0, maxPerPlant = 0, total = 0, gapMax = 0, gapSamples = 0, stepMax = 0, steps = 0;
  for (const scene of film.scenes) {
    const n = Math.round(scene.duration * fps);
    const solved: SceneFrame[] = [];
    for (let i = 0; i <= n; i++) solved.push(solveScene(film, scene.id, i / fps));
    frames += solved.length;
    const plant = new Map<string, number>();
    const adjustPlant = new Map<string, number>();
    const landings = new Map<string, number[]>();
    const placed = new Map<string, [number, number][]>();
    for (let i = 1; i < solved.length; i++) {
      const prev = solved[i - 1]!, cur = solved[i]!;
      cur.actors.forEach((a, k) => {
        const p = prev.actors[k]!;
        // a turn swaps which leg is in front while both feet stay where they are: compare feet by position, not label
        const swapped = Math.abs(a.feet.front[0] - p.feet.back[0]) + Math.abs(a.feet.back[0] - p.feet.front[0]) < Math.abs(a.feet.front[0] - p.feet.front[0]) + Math.abs(a.feet.back[0] - p.feet.back[0]);
        const before = swapped ? { front: p.feet.back, back: p.feet.front } : p.feet;
        for (const leg of ["front", "back"] as const) {
          const key = `${a.actor}:${leg}`;
          // only feet on the stage line are planted: in a doorway the body is drawn stepping towards or away from the camera
          const down = a.feet[leg][1] >= PLANTED && before[leg][1] >= PLANTED && a.depth === 0 && p.depth === 0;
          if (before[leg][1] < LANDED && a.feet[leg][1] >= LANDED) {
            (landings.get(a.actor) ?? landings.set(a.actor, []).get(a.actor)!).push(cur.t);
            (placed.get(`${a.actor}@`) ?? placed.set(`${a.actor}@`, []).get(`${a.actor}@`)!).push([cur.t, a.feet[leg][0]]);
          }
          if (down && !a.adjusting && !p.adjusting) {
            const d = Math.abs(a.feet[leg][0] - before[leg][0]);
            total += d;
            const acc = (plant.get(key) ?? 0) + d;
            plant.set(key, acc);
            maxPerPlant = Math.max(maxPerPlant, acc);
          } else plant.set(key, 0);
          if (down && (a.adjusting || p.adjusting)) {
            const acc = (adjustPlant.get(key) ?? 0) + Math.abs(a.feet[leg][0] - before[leg][0]);
            adjustPlant.set(key, acc);
            adjustMax = Math.max(adjustMax, acc);
          } else adjustPlant.set(key, 0);
        }
      });
    }
    for (let i = 1; i + 1 < solved.length; i++) {
      solved[i]!.actors.forEach((a, k) => {
        const p = solved[i - 1]!.actors[k]!, q = solved[i + 1]!.actors[k]!;
        if (a.adjusting || p.adjusting || q.adjusting) return;
        // head and hands only: a foot's landing is meant to be an impact
        joints(a).slice(0, 3).forEach((j, m) => {
          const pj = joints(p)[m]!, qj = joints(q)[m]!;
          const second = Math.hypot(qj[0] - 2 * j[0] + pj[0], qj[1] - 2 * j[1] + pj[1]);
          if (second > jerkMax) {
            jerkMax = second;
            jerkAt = solved[i]!.t;
          }
        });
      });
    }
    const onScreen = (t: number) => filmCuts.find((c) => c.shot.scene === scene.id && t >= c.shot.from - 1e-9 && t <= c.shot.to + 1e-9);
    const measureContacts = (f: SceneFrame) => {
      for (const c of f.contacts) {
        const a = f.actors.find((x) => x.actor === c.actor);
        if (!a) continue;
        const gap = dist(a.hands[c.hand], c.target);
        gapMax = Math.max(gapMax, gap);
        gapSamples++;
        const cut = onScreen(f.t);
        if (cut) {
          pxMax = Math.max(pxMax, (gap * frameSize.height) / cameraAt(film, cut.shot, f.t, aspect).height);
          pxSamples++;
        }
      }
    };
    for (const f of solved) measureContacts(f);
    // contact moments between frames (a catch at 2.37 s) are measured exactly too
    for (const e of scene.events) {
      if (e.do !== "catch" && e.do !== "pick" && e.do !== "give") continue;
      measureContacts(solveScene(film, scene.id, e.at));
    }
    for (const s of soundEvents(film, scene.id)) {
      if (s.kind !== "footstep" || !s.actor) continue;
      const lands = landings.get(s.actor) ?? [];
      if (!lands.length) continue;
      // a foot already within 2 mm-equivalent of the ground when its sound plays is in sync, however slowly it settles
      const at = solveScene(film, scene.id, s.t).actors.find((a) => a.actor === s.actor);
      const foot = at ? [at.feet.front, at.feet.back].sort((p, q) => Math.abs(p[0] - s.x) - Math.abs(q[0] - s.x))[0]! : null;
      const down = foot !== null && Math.abs(foot[0] - s.x) < 0.003 && foot[1] >= -0.0004;
      // otherwise: the nearest landing of a foot at this footstep's place
      const here = (placed.get(`${s.actor}@`) ?? []).filter(([, x]) => Math.abs(x - s.x) < 0.01).map(([t]) => t);
      const off = down ? 0 : here.length ? Math.min(...here.map((l) => Math.abs(l - s.t))) : Infinity;
      stepMax = Math.max(stepMax, off);
      steps++;
    }
  }

  let cutMax = 0, cuts = 0, flips = 0, orderBreaks = 0;
  for (let i = 1; i < film.shots.length; i++) {
    const a = film.shots[i - 1]!, b = film.shots[i]!;
    if (a.scene !== b.scene || Math.abs(b.from - a.to) > 1 / fps) continue;
    cuts++;
    // the last instant of one shot and the first of the next, when they continue the same scene time
    const end = solveScene(film, a.scene, a.to), start = solveScene(film, b.scene, b.from);
    end.actors.forEach((x, k) => {
      const y = start.actors[k]!;
      const jump = Math.max(...joints(x).map((j, m) => dist(j, joints(y)[m]!)));
      cutMax = Math.max(cutMax, Math.max(0, jump - Math.abs(b.from - a.to) * 2));
      if (Math.sign(x.facing) !== Math.sign(y.facing) && Math.abs(x.facing) > 0.5 && Math.abs(y.facing) > 0.5) flips++;
    });
    // left-to-right order on screen of the people seen on both sides of the cut (the over-the-shoulder figure is
    // drawn on its own side of the picture, so its side counts too)
    const sides = (shot: typeof a, f: SceneFrame) => {
      const cam = cameraAt(film, shot, f.t, aspect);
      const half = (cam.height * aspect) / 2;
      return new Map(f.actors.filter((p) => p.actor === cam.ots?.actor || Math.abs(p.x - cam.cx) <= half).map((p) => [p.actor, p.actor === cam.ots?.actor ? cam.ots.side * 1e3 : p.x - cam.cx]));
    };
    const sa = sides(a, end), sb = sides(b, start);
    const both = [...sa.keys()].filter((k) => sb.has(k));
    for (let i1 = 0; i1 < both.length; i1++) for (let i2 = i1 + 1; i2 < both.length; i2++) {
      const p1 = both[i1]!, p2 = both[i2]!;
      if (Math.sign(sa.get(p1)! - sa.get(p2)!) !== Math.sign(sb.get(p1)! - sb.get(p2)!)) orderBreaks++;
    }
  }
  return {
    frames,
    footSlide: { maxPerPlant, total },
    contactGap: { max: gapMax, samples: gapSamples },
    adjustSlide: { maxPerPlant: adjustMax },
    contactGapPx: { max: pxMax, samples: pxSamples },
    cutJump: { max: cutMax, cuts },
    screenOrderBreaks: orderBreaks,
    jerk: { max: jerkMax, at: jerkAt },
    facingFlipsAtCuts: flips,
    footstepSync: { maxOffset: stepMax, steps },
    cadence: cadenceOf(film),
    issues,
  };
}

// Footsteps grouped into walks (one actor's steps with no pause longer than a second between them).
function cadenceOf(film: FilmTimeline): { peak: number; spread: number } {
  let peak = 0, spread = 1;
  for (const scene of film.scenes) {
    const byActor = new Map<string, number[]>();
    for (const s of soundEvents(film, scene.id)) if (s.kind === "footstep" && s.actor) byActor.set(s.actor, [...(byActor.get(s.actor) ?? []), s.t]);
    for (const times of byActor.values()) {
      times.sort((a, b) => a - b);
      let walk: number[] = [];
      const close = () => {
        const gaps = walk.slice(1).map((t, i) => t - walk[i]!);
        for (const g of gaps) peak = Math.max(peak, 1 / Math.max(g, 1e-6));
        const mid = gaps.slice(1, -1);
        if (mid.length >= 2) spread = Math.max(spread, Math.max(...mid) / Math.min(...mid));
        walk = [];
      };
      for (const t of times) {
        if (walk.length && t - walk[walk.length - 1]! > 1) close();
        walk.push(t);
      }
      close();
    }
  }
  return { peak, spread };
}
