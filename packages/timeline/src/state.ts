import { FURNITURE } from "./rig";
import type { EventOf, FilmTimeline, Hand, Scene, Target, TimelineEvent } from "./schema";

// World state derived from a scene's events: never stored, always state(t) = fold(events ≤ t). This file owns the
// facts other layers read (who holds what, where each actor is going, when each actor turns, what the weather is) and
// the semantic checks a scene must pass before anything is solved or drawn.

export const WALK_SPEED = 0.22; // set units per second, about 0.7 body heights a second
export const TURN_SECONDS = 0.36; // the front view in the middle of a turn then holds about 0.18 s, long enough to read
export const REACH_SECONDS = 0.55;
export const SIT_SECONDS = 0.9;
export const DEFAULT_REACT_DELAY = 0.25;
export const THROUGH_SECONDS = 1.2;

export type Issue = { readonly path: string; readonly code: string; readonly message: string };

export type Holder = { readonly actor: string; readonly hand: Hand } | null;
// One span of a prop's life: held by a hand, flying, or resting at a point. `from` inclusive.
export type PropSpan =
  | { readonly from: number; readonly kind: "held"; readonly holder: { readonly actor: string; readonly hand: Hand } }
  | { readonly from: number; readonly kind: "flying"; readonly event: EventOf<"fly"> }
  | { readonly from: number; readonly kind: "rest"; readonly at: readonly [number, number] };

export type Walk = { readonly from: number; readonly until: number; readonly x0: number; readonly x1: number; readonly event: EventOf<"walk"> };
// going through a doorway: from x0 to the doorway's centre x, between the stage and out of sight behind the door
export type Pass = { readonly from: number; readonly until: number; readonly door: string; readonly way: "in" | "out"; readonly x0: number; readonly x: number };
export type SeatSpan = { readonly from: number; readonly until: number; readonly seat: string; readonly seatX: number };

export type ScenePlan = {
  readonly scene: Scene;
  readonly actors: readonly string[];
  readonly startX: ReadonlyMap<string, number>;
  readonly walks: ReadonlyMap<string, readonly Walk[]>;
  // facing changes: [time the turn starts, new facing]
  readonly turns: ReadonlyMap<string, readonly (readonly [number, 1 | -1])[]>;
  readonly startFacing: ReadonlyMap<string, 1 | -1>;
  readonly seats: ReadonlyMap<string, readonly SeatSpan[]>;
  readonly passes: ReadonlyMap<string, readonly Pass[]>;
  readonly props: ReadonlyMap<string, readonly PropSpan[]>;
  // when each event happens (a react happens at its stimulus time plus delay)
  readonly eventTime: ReadonlyMap<TimelineEvent, number>;
  readonly byId: ReadonlyMap<string, TimelineEvent>;
  readonly issues: readonly Issue[];
};

const actorOf = (e: TimelineEvent): string | null => ("actor" in e ? e.actor : e.do === "give" ? e.from : null);

// The time an event happens: its `at`, or for a reaction its stimulus' time plus the perception delay.
function resolveTimes(scene: Scene, byId: Map<string, TimelineEvent>, issues: Issue[]): Map<TimelineEvent, number> {
  const times = new Map<TimelineEvent, number>();
  const visit = (e: TimelineEvent, depth: number, path: string): number => {
    const known = times.get(e);
    if (known !== undefined) return known;
    if (e.do !== "react") {
      times.set(e, e.at);
      return e.at;
    }
    const stim = byId.get(e.to);
    if (!stim || depth > 8) {
      if (!stim) issues.push({ path: `${path}.to`, code: "unknown-stimulus", message: `react.to "${e.to}" names no event id in this scene` });
      else issues.push({ path, code: "reaction-cycle", message: "reactions form a cycle" });
      times.set(e, 0);
      return 0;
    }
    const t = visit(stim, depth + 1, path) + (e.delay ?? DEFAULT_REACT_DELAY);
    times.set(e, t);
    return t;
  };
  scene.events.forEach((e, i) => visit(e, 0, `events.${i}`));
  return times;
}

export function planScene(film: FilmTimeline, scene: Scene, path = "scene"): ScenePlan {
  const issues: Issue[] = [];
  const issue = (p: string, code: string, message: string) => issues.push({ path: `${path}.${p}`, code, message });
  const characters = new Set(film.characters.map((c) => c.id));
  const propKinds = new Map(film.props.map((p) => [p.id, p.kind]));
  const set = film.sets.find((s) => s.id === scene.set);
  if (!set) issue("set", "unknown-set", `set "${scene.set}" is not declared`);

  const byId = new Map<string, TimelineEvent>();
  scene.events.forEach((e, i) => {
    if (!e.id) return;
    if (byId.has(e.id)) issue(`events.${i}.id`, "duplicate-id", `event id "${e.id}" is used twice`);
    byId.set(e.id, e);
  });
  const eventTime = resolveTimes(scene, byId, issues);
  const order = scene.events.map((e, i) => ({ e, i, t: eventTime.get(e) ?? 0 })).sort((a, b) => a.t - b.t || a.i - b.i);

  // ---- cast -------------------------------------------------------------------------------------------------------
  const actors: string[] = [];
  const startX = new Map<string, number>();
  const startFacing = new Map<string, 1 | -1>();
  scene.cast.forEach((c, i) => {
    if (!characters.has(c.actor)) issue(`cast.${i}.actor`, "unknown-actor", `"${c.actor}" is not a declared character`);
    if (startX.has(c.actor)) issue(`cast.${i}.actor`, "duplicate-actor", `"${c.actor}" is placed twice`);
    actors.push(c.actor);
    startX.set(c.actor, c.x);
    startFacing.set(c.actor, c.facing);
  });
  for (const { e, i } of order) {
    for (const a of [actorOf(e), e.do === "give" ? e.to : null]) {
      if (a && !startX.has(a)) issue(`events.${i}`, "actor-not-in-scene", `"${a}" acts here but is not in this scene's cast`);
    }
    if (eventTime.get(e)! > scene.duration + 1e-9) issue(`events.${i}`, "after-scene-end", `event at ${eventTime.get(e)!.toFixed(2)} s is after the scene ends (${scene.duration} s)`);
    if ("until" in e && e.until !== undefined && e.until < e.at) issue(`events.${i}.until`, "ends-before-start", "until is before at");
    if ("prop" in e && !propKinds.has(e.prop)) issue(`events.${i}.prop`, "unknown-prop", `prop "${e.prop}" is not declared`);
  }

  // Rough x of what an event draws attention to, from the events so far (walk targets, prop flights, holders). Used
  // only to decide which way to face, so the approximation (no easing) is enough.
  const propX = (prop: string, t: number): number | null => {
    let px: number | null = scene.props.find((p) => p.prop === prop)?.at?.[0] ?? null;
    let holder: string | null = scene.props.find((p) => p.prop === prop)?.holder?.actor ?? null;
    for (const { e, t: et } of order) {
      if (et > t + 1e-9 || !("prop" in e) || e.prop !== prop) continue;
      if (e.do === "fly") {
        holder = null;
        const k = Math.max(0, Math.min(1, (t - e.at) / Math.max(0.01, e.until - e.at)));
        px = e.from[0] + (e.to[0] - e.from[0]) * k;
      } else if (e.do === "catch" || e.do === "pick") holder = e.actor;
      else if (e.do === "give") holder = e.to;
      else if (e.do === "place") {
        holder = null;
        px = e.to[0];
      }
    }
    return holder ? (x.get(holder) ?? null) : px;
  };
  const targetX = (target: Target, t: number): number | null => {
    if ("point" in target) return target.point[0];
    if ("offscreen" in target) return target.offscreen === "up" ? null : target.offscreen === "left" ? (set?.span[0] ?? -1) - 1.5 : (set?.span[1] ?? 1) + 1.5;
    if ("prop" in target) return propX(target.prop, t);
    return x.get(target.actor) ?? null;
  };
  const attentionX = (e: TimelineEvent, a: string, t: number): number | null => {
    if (e.do === "look") return targetX(e.target, t);
    if (e.do === "catch" || e.do === "pick") return propX(e.prop, t - 1e-6);
    if (e.do === "give") return x.get(a === e.from ? e.to : e.from) ?? null;
    if (e.do === "react") {
      const stim = byId.get(e.to);
      if (!stim) return null;
      if ("prop" in stim) return propX(stim.prop, t);
      if (stim.do === "weather") return null;
      const who = "actor" in stim ? stim.actor : null;
      return who && who !== a ? (x.get(who) ?? null) : null;
    }
    return null;
  };

  // ---- locomotion and facing ---------------------------------------------------------------------------------------
  const walks = new Map<string, Walk[]>(actors.map((a) => [a, []]));
  const turns = new Map<string, [number, 1 | -1][]>(actors.map((a) => [a, []]));
  const seatSpans = new Map<string, SeatSpan[]>(actors.map((a) => [a, []]));
  const passes = new Map<string, Pass[]>(actors.map((a) => [a, []]));
  // behind a door: from the start for an actor whose first `through` comes out of it
  const inside = new Map<string, boolean>();
  for (const { e } of order) if (e.do === "through" && !inside.has(e.actor)) inside.set(e.actor, e.way === "out");
  const x = new Map(startX);
  const facing = new Map(startFacing);
  const busyUntil = new Map<string, number>();
  const seated = new Map<string, { seat: string; seatX: number; from: number }>();
  scene.cast.forEach((c) => {
    if (!c.seat) return;
    const at = scene.props.find((p) => p.prop === c.seat)?.at;
    seated.set(c.actor, { seat: c.seat, seatX: at?.[0] ?? c.x, from: 0 });
  });
  const face = (a: string, t: number, f: 1 | -1) => {
    if (facing.get(a) === f) return;
    facing.set(a, f);
    turns.get(a)?.push([t, f]);
  };
  for (const { e, i, t } of order) {
    if (e.do === "walk") {
      const a = e.actor;
      if ((busyUntil.get(a) ?? -1) > t + 1e-9) issue(`events.${i}`, "overlapping-walks", `"${a}" starts walking at ${t.toFixed(2)} s before the previous walk ends at ${busyUntil.get(a)!.toFixed(2)} s`);
      if (seated.has(a)) issue(`events.${i}`, "walk-while-seated", `"${a}" must stand before walking`);
      if (inside.get(a)) issue(`events.${i}`, "walk-while-inside", `"${a}" is behind a door at ${t.toFixed(2)} s; come out through it (way "out") before walking`);
      const x0 = x.get(a) ?? 0;
      const d = e.to - x0;
      if (Math.abs(d) < 1e-6) continue;
      const dir: 1 | -1 = d > 0 ? 1 : -1;
      const turning = facing.get(a) !== dir;
      face(a, t, dir);
      const from = t + (turning ? TURN_SECONDS : 0);
      // a little extra time for speeding up and slowing down
      const until = from + Math.abs(d) / (e.speed ?? WALK_SPEED) + 0.35;
      if (until > scene.duration + 1e-9) issue(`events.${i}`, "walk-overruns-scene", `"${a}" is still walking at the scene's end (${until.toFixed(2)} s > ${scene.duration} s); start earlier, walk less far or lengthen the scene`);
      walks.get(a)?.push({ from, until, x0, x1: e.to, event: e });
      x.set(a, e.to);
      busyUntil.set(a, until);
      if (set && (e.to < set.span[0] - 0.4 || e.to > set.span[1] + 0.4)) issue(`events.${i}.to`, "far-off-set", `walk target ${e.to} is far outside the set span ${JSON.stringify(set.span)}`);
    } else if (e.do === "turn") {
      face(e.actor, t, e.facing);
    } else if (e.do === "through") {
      const a = e.actor;
      const at = scene.props.find((p) => p.prop === e.prop)?.at;
      if (propKinds.get(e.prop) === "door" && !at) issue(`events.${i}.prop`, "door-not-placed", `door "${e.prop}" has no position in this scene`);
      if (propKinds.has(e.prop) && propKinds.get(e.prop) !== "door") issue(`events.${i}.prop`, "not-a-door", `"${e.prop}" is not a door`);
      const width = film.props.find((p) => p.id === e.prop)?.size?.[0] ?? FURNITURE.door.width;
      const cx = (at?.[0] ?? x.get(a) ?? 0) + width / 2, x0 = x.get(a) ?? 0;
      const opened = scene.events.some((o) => o.do === "open" && o.prop === e.prop && (eventTime.get(o) ?? 0) + 0.6 <= t + 1e-9);
      if (!opened) issue(`events.${i}`, "door-shut", `"${e.prop}" is not open at ${t.toFixed(2)} s; open it at least 0.6 s before going through`);
      if ((e.way === "in") === Boolean(inside.get(a))) issue(`events.${i}.way`, "through-twice", `"${a}" is already ${inside.get(a) ? "behind" : "out of"} the door at ${t.toFixed(2)} s`);
      if (e.way === "in" && Math.abs(x0 - cx) > 0.12) issue(`events.${i}`, "not-at-door", `"${a}" is ${Math.abs(x0 - cx).toFixed(2)} from the doorway's centre (x ${cx.toFixed(2)}); walk there first (within 0.12)`);
      if (seated.has(a)) issue(`events.${i}`, "through-while-seated", `"${a}" must stand before going through a door`);
      if ((busyUntil.get(a) ?? -1) > t + 1e-9) issue(`events.${i}`, "through-while-walking", `"${a}" is still walking at ${t.toFixed(2)} s`);
      passes.get(a)?.push({ from: t, until: t + THROUGH_SECONDS, door: e.prop, way: e.way, x0, x: cx });
      x.set(a, cx);
      busyUntil.set(a, t + THROUGH_SECONDS);
      inside.set(a, e.way === "in");
    } else if (e.do === "look" || e.do === "react" || e.do === "catch" || e.do === "pick" || e.do === "give") {
      // attention to something behind turns the whole body (after a moment of perception), unless seated or walking
      const who = e.do === "give" ? [e.from, e.to] : [e.actor];
      for (const a of who) {
        if (seated.has(a) || (busyUntil.get(a) ?? -1) > t + 1e-9) continue;
        const tx = attentionX(e, a, t);
        const ax = x.get(a) ?? 0;
        if (tx === null || Math.abs(tx - ax) < 0.03) continue;
        const want: 1 | -1 = tx > ax ? 1 : -1;
        const lead = e.do === "catch" || e.do === "pick" ? REACH_SECONDS + 0.3 : e.do === "give" ? REACH_SECONDS + 0.4 : -0.15;
        if (facing.get(a) !== want) face(a, Math.max(0, t - lead), want);
      }
    } else if (e.do === "sit") {
      const seatAt = scene.props.find((p) => p.prop === e.seat)?.at;
      if (propKinds.get(e.seat) !== "chair") issue(`events.${i}.seat`, "not-a-seat", `"${e.seat}" is not a chair`);
      if (!seatAt) issue(`events.${i}.seat`, "seat-not-placed", `chair "${e.seat}" has no position in this scene`);
      else if (Math.abs((x.get(e.actor) ?? 0) - seatAt[0]) > 0.09) issue(`events.${i}`, "seat-out-of-reach", `"${e.actor}" is ${Math.abs((x.get(e.actor) ?? 0) - seatAt[0]).toFixed(2)} from the chair; walk to it first (within 0.09)`);
      if ((busyUntil.get(e.actor) ?? -1) > t + 1e-9) issue(`events.${i}`, "sit-while-walking", `"${e.actor}" is still walking at ${t.toFixed(2)} s`);
      seated.set(e.actor, { seat: e.seat, seatX: seatAt?.[0] ?? x.get(e.actor) ?? 0, from: t });
      x.set(e.actor, seatAt?.[0] ?? x.get(e.actor) ?? 0);
    } else if (e.do === "stand") {
      const s = seated.get(e.actor);
      if (!s) issue(`events.${i}`, "not-seated", `"${e.actor}" is not seated`);
      else {
        seatSpans.get(e.actor)?.push({ from: s.from, until: t, seat: s.seat, seatX: s.seatX });
        seated.delete(e.actor);
      }
    }
  }
  for (const [a, s] of seated) seatSpans.get(a)?.push({ from: s.from, until: Infinity, seat: s.seat, seatX: s.seatX });

  // ---- ownership: one holder at a time, changed only by an event -----------------------------------------------------
  const props = new Map<string, PropSpan[]>();
  const holderNow = new Map<string, Holder>();
  const handHolds = new Map<string, string>(); // `${actor}:${hand}` → prop
  for (const [i, p] of scene.props.entries()) {
    if (!propKinds.has(p.prop)) issue(`props.${i}.prop`, "unknown-prop", `prop "${p.prop}" is not declared`);
    if (props.has(p.prop)) issue(`props.${i}.prop`, "prop-placed-twice", `prop "${p.prop}" is placed twice in this scene; one prop is in one place (or one hand) at a time`);
    if (p.holder) {
      if (!startX.has(p.holder.actor)) issue(`props.${i}.holder`, "actor-not-in-scene", `"${p.holder.actor}" is not in this scene`);
      const k = `${p.holder.actor}:${p.holder.hand}`;
      if (handHolds.has(k)) issue(`props.${i}.holder`, "hand-full", `${k} already holds "${handHolds.get(k)}"`);
      handHolds.set(k, p.prop);
      props.set(p.prop, [{ from: 0, kind: "held", holder: p.holder }]);
      holderNow.set(p.prop, p.holder);
    } else {
      props.set(p.prop, [{ from: 0, kind: "rest", at: p.at ?? [0, 0] }]);
      holderNow.set(p.prop, null);
      if (!p.at) issue(`props.${i}`, "prop-nowhere", `prop "${p.prop}" needs either at or holder`);
    }
  }
  const take = (prop: string, actor: string, hand: Hand, t: number, i: number) => {
    const k = `${actor}:${hand}`;
    if (handHolds.has(k) && handHolds.get(k) !== prop) issue(`events.${i}`, "hand-full", `${actor}'s ${hand} hand already holds "${handHolds.get(k)}" at ${t.toFixed(2)} s`);
    handHolds.set(k, prop);
    holderNow.set(prop, { actor, hand });
    props.get(prop)?.push({ from: t, kind: "held", holder: { actor, hand } });
  };
  const free = (prop: string) => {
    const h = holderNow.get(prop);
    if (h) handHolds.delete(`${h.actor}:${h.hand}`);
    holderNow.set(prop, null);
  };
  for (const { e, i, t } of order) {
    if (!("prop" in e) || !props.has(e.prop)) continue;
    const h = holderNow.get(e.prop) ?? null;
    if (e.do === "fly") {
      if (h) issue(`events.${i}`, "flying-while-held", `"${e.prop}" is held by ${h.actor} when it starts to fly at ${t.toFixed(2)} s; release it first`);
      free(e.prop);
      props.get(e.prop)?.push({ from: t, kind: "flying", event: e });
    } else if (e.do === "catch" || e.do === "pick") {
      if (h && h.actor !== e.actor) issue(`events.${i}`, "held-by-other", `"${e.prop}" is held by ${h.actor}; use give to pass it`);
      if (h && h.actor === e.actor) continue;
      const spans = props.get(e.prop)!;
      const last = spans[spans.length - 1]!;
      if (e.do === "catch" && last.kind !== "flying") issue(`events.${i}`, "catch-not-flying", `"${e.prop}" is not in the air at ${t.toFixed(2)} s; use pick for a resting prop`);
      if (e.do === "catch" && last.kind === "flying" && t > last.event.until + 1e-9) issue(`events.${i}`, "catch-after-landing", `"${e.prop}" lands at ${last.event.until} s, before the catch at ${t.toFixed(2)} s`);
      free(e.prop);
      take(e.prop, e.actor, e.hand ?? "front", t, i);
    } else if (e.do === "give") {
      if (!h || h.actor !== e.from) issue(`events.${i}`, "give-without-holding", `${e.from} does not hold "${e.prop}" at ${t.toFixed(2)} s`);
      free(e.prop);
      take(e.prop, e.to, "front", t, i);
    } else if (e.do === "place") {
      if (!h || h.actor !== e.actor) issue(`events.${i}`, "place-without-holding", `${e.actor} does not hold "${e.prop}" at ${t.toFixed(2)} s`);
      free(e.prop);
      props.get(e.prop)?.push({ from: t, kind: "rest", at: e.to });
    } else if (e.do === "examine") {
      if (!h || h.actor !== e.actor) issue(`events.${i}`, "examine-without-holding", `${e.actor} does not hold "${e.prop}" at ${t.toFixed(2)} s`);
    } else if (e.do === "open") {
      if (propKinds.get(e.prop) !== "door") issue(`events.${i}.prop`, "not-a-door", `"${e.prop}" is not a door`);
    }
  }
  // a flight that nobody catches ends resting where it lands
  for (const spans of props.values()) {
    for (let k = 0; k < spans.length; k++) {
      const s = spans[k]!;
      const next = spans[k + 1];
      if (s.kind === "flying" && (!next || next.from > s.event.until + 1e-9)) spans.splice(k + 1, 0, { from: s.event.until, kind: "rest", at: s.event.to });
    }
  }

  return { scene, actors, startX, walks, turns, startFacing, seats: seatSpans, passes, props, eventTime, byId, issues };
}

export function spanAt<T extends { readonly from: number }>(spans: readonly T[] | undefined, t: number): T | undefined {
  if (!spans) return undefined;
  let found: T | undefined;
  for (const s of spans) if (s.from <= t + 1e-9) found = s;
  return found;
}

export const holderAt = (plan: ScenePlan, prop: string, t: number): Holder => {
  const s = spanAt(plan.props.get(prop), t);
  return s?.kind === "held" ? s.holder : null;
};

export function weatherAt(scene: Scene, t: number): { readonly rain: number; readonly wind: number } {
  let rain = scene.conditions?.rain ?? 0, wind = scene.conditions?.wind ?? 0;
  for (const e of [...scene.events].filter((e): e is EventOf<"weather"> => e.do === "weather").sort((a, b) => a.at - b.at)) {
    if (e.at > t) break;
    const k = e.over && e.over > 0 ? Math.min(1, (t - e.at) / e.over) : 1;
    if (e.rain !== undefined) rain += (e.rain - rain) * k;
    if (e.wind !== undefined) wind += (e.wind - wind) * k;
  }
  return { rain, wind };
}

export const describeTarget = (t: Target) => ("actor" in t ? `actor ${t.actor}` : "prop" in t ? `prop ${t.prop}` : "point" in t ? `point ${t.point.join(",")}` : `offscreen ${t.offscreen}`);

// Structure is checked by the zod schema; this checks meaning across the whole film.
export function validateTimeline(film: FilmTimeline): Issue[] {
  const issues: Issue[] = [];
  const dup = (list: readonly { id: string }[], what: string) => {
    const seen = new Set<string>();
    list.forEach((x, i) => {
      if (seen.has(x.id)) issues.push({ path: `${what}.${i}.id`, code: "duplicate-id", message: `${what} id "${x.id}" is used twice` });
      seen.add(x.id);
    });
  };
  dup(film.characters, "characters");
  dup(film.props, "props");
  dup(film.sets, "sets");
  dup(film.scenes, "scenes");
  dup(film.shots, "shots");
  const scenes = new Map(film.scenes.map((s) => [s.id, s]));
  film.scenes.forEach((s, i) => issues.push(...planScene(film, s, `scenes.${i}`).issues));
  let total = 0;
  film.shots.forEach((shot, i) => {
    const s = scenes.get(shot.scene);
    if (!s) return issues.push({ path: `shots.${i}.scene`, code: "unknown-scene", message: `scene "${shot.scene}" is not declared` });
    if (shot.to - shot.from < 0.5) issues.push({ path: `shots.${i}`, code: "shot-too-short", message: "a shot needs at least 0.5 s" });
    if (shot.to - shot.from > 15) issues.push({ path: `shots.${i}`, code: "shot-too-long", message: "a shot may last at most 15 s" });
    if (shot.to > s.duration + 1e-9) issues.push({ path: `shots.${i}.to`, code: "after-scene-end", message: `shot ends at ${shot.to} s, after its scene (${s.duration} s)` });
    const cast = new Set(s.cast.map((c) => c.actor));
    const t = shot.subject;
    if (t && "actor" in t && !cast.has(t.actor)) issues.push({ path: `shots.${i}.subject`, code: "subject-not-in-scene", message: `${t.actor} is not in scene ${s.id}` });
    if (t && "prop" in t && !s.props.some((p) => p.prop === t.prop)) issues.push({ path: `shots.${i}.subject`, code: "subject-not-in-scene", message: `prop ${t.prop} is not in scene ${s.id}` });
    if (shot.ots && !cast.has(shot.ots)) issues.push({ path: `shots.${i}.ots`, code: "subject-not-in-scene", message: `${shot.ots} is not in scene ${s.id}` });
    total += Math.max(0, shot.to - shot.from);
  });
  if (total > 120 + 1e-9) issues.push({ path: "shots", code: "film-too-long", message: `the film runs ${total.toFixed(1)} s; the limit is 120 s` });
  return issues;
}
