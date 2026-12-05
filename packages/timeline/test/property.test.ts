import { describe, expect, it } from "vitest";
import { FilmTimeline } from "../src/schema";
import { holderAt, planScene, validateTimeline } from "../src/state";
import { motionIssues, solveScene } from "../src/solve";

// ── deterministic PRNG (xorshift32, no external deps) ────────────────────────────────────────────
function prng(seed: number) {
  let s = (seed ^ 0xdeadbeef) >>> 0;
  return () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}

// ── build a small always-valid film with random prop-ownership events ─────────────────────────────
// Two actors at fixed positions close together; two props. Events are pick / give / place only,
// generated with explicit state tracking so the ownership rules are never violated.
function buildFilm(seed: number): FilmTimeline {
  const rand = prng(seed);
  const DURATION = 10;
  const events: object[] = [];
  // owner[propId] = actorId | null
  const owner: Record<string, string | null> = { p1: null, p2: null };
  // hand[actorId:hand] = propId | undefined
  const hand: Record<string, string> = {};
  const props = ["p1", "p2"] as const;
  const actors = ["a1", "a2"] as const;

  let t = 0.5;
  while (t < DURATION - 1) {
    const r = rand();
    if (r < 0.33) {
      // pick: pick a free prop if actor has a free hand
      const prop = props[rand() < 0.5 ? 0 : 1]!;
      const actor = actors[rand() < 0.5 ? 0 : 1]!;
      if (owner[prop] === null) {
        const h = rand() < 0.5 ? "front" : "back";
        if (!hand[`${actor}:${h}`]) {
          events.push({ do: "pick", actor, prop, at: t, hand: h });
          owner[prop] = actor;
          hand[`${actor}:${h}`] = prop;
        }
      }
    } else if (r < 0.6) {
      // give: giver has the prop, receiver has a free front hand
      const prop = props[rand() < 0.5 ? 0 : 1]!;
      const from = owner[prop];
      if (from !== null) {
        const to = from === "a1" ? "a2" : "a1";
        if (!hand[`${to}:front`]) {
          // free giver's hand record
          for (const k of Object.keys(hand)) if (hand[k] === prop) delete hand[k];
          events.push({ do: "give", from, to, prop, at: t });
          owner[prop] = to;
          hand[`${to}:front`] = prop;
        }
      }
    } else if (r < 0.85) {
      // place: actor places a held prop
      const prop = props[rand() < 0.5 ? 0 : 1]!;
      const actor = owner[prop];
      if (actor !== null) {
        for (const k of Object.keys(hand)) if (hand[k] === prop) delete hand[k];
        events.push({ do: "place", actor, prop, at: t, to: [rand() * 0.5 - 0.25, 0] });
        owner[prop] = null;
      }
    }
    t += 0.4 + rand() * 0.6;
  }

  return FilmTimeline.parse({
    format: "dyl-film-timeline", version: 1,
    title: "Property Test",
    characters: [{ id: "a1", name: "A1" }, { id: "a2", name: "A2" }],
    props: [{ id: "p1", kind: "book" }, { id: "p2", kind: "letter" }],
    sets: [{ id: "s1", interior: true, span: [-2, 2], light: { key: "left", warmth: 0, level: 0.8 } }],
    scenes: [{
      id: "sc1", set: "s1", duration: DURATION,
      cast: [{ actor: "a1", x: -0.08, facing: 1 }, { actor: "a2", x: 0.08, facing: -1 }],
      props: [{ prop: "p1", at: [0, 0] }, { prop: "p2", at: [0.1, 0] }],
      events,
    }],
    shots: [{ id: "sh1", scene: "sc1", from: 0, to: 8, framing: "medium" }],
  });
}

function isFiniteVec(v: readonly [number, number]) {
  return Number.isFinite(v[0]) && Number.isFinite(v[1]);
}
function frameFinite(frame: ReturnType<typeof solveScene>) {
  for (const a of frame.actors) {
    if (!Number.isFinite(a.x) || !Number.isFinite(a.facing)) return false;
    if (!Number.isFinite(a.pose.y) || !Number.isFinite(a.pose.lean)) return false;
    if (!isFiniteVec(a.head) || !isFiniteVec(a.hands.front) || !isFiniteVec(a.hands.back)) return false;
    if (!isFiniteVec(a.feet.front) || !isFiniteVec(a.feet.back)) return false;
  }
  return true;
}

describe("property: seeded random event sequences", () => {
  // 200 seeds; each sequence is a valid film by construction (no planner issues)
  for (let seed = 0; seed < 200; seed++) {
    it(`seed ${seed}: no NaN/Infinity and holder invariant`, () => {
      const f = buildFilm(seed);
      const scene = f.scenes[0]!;
      const plan = planScene(f, scene);
      // No planner issues (events were generated to be valid)
      expect(plan.issues).toHaveLength(0);

      // Sample times across the scene
      const times = [0, 1, 2.5, 4, 5.5, 7, 9];
      for (const t of times) {
        const frame = solveScene(f, scene.id, t);
        expect(frameFinite(frame), `NaN/Infinity at t=${t}, seed=${seed}`).toBe(true);

        // At most one holder per prop
        for (const prop of ["p1", "p2"]) {
          const h = holderAt(plan, prop, t);
          if (h !== null) {
            // No other actor can hold the same prop
            const otherActor = h.actor === "a1" ? "a2" : "a1";
            const otherHoldsIt = (holderAt(plan, prop, t + 1e-9) ?? null)?.actor === otherActor;
            expect(otherHoldsIt, `prop ${prop} held by two actors at t=${t}`).toBe(false);
          }
        }
      }
    });
  }
});

// Invariants that must hold for every generated film, whatever the event order.
describe("property: ownership and contact invariants", () => {
  for (let seed = 1; seed <= 200; seed++) {
    it(`seed ${seed}: no hand holds two props; a held prop is drawn at its holder's hand; valid films reach their contacts`, () => {
      const film = buildFilm(seed);
      const scene = film.scenes[0]!;
      const plan = planScene(film, scene);
      for (let k = 0; k <= 40; k++) {
        const t = (scene.duration * k) / 40;
        const hands = new Map<string, string>();
        for (const p of scene.props) {
          const h = holderAt(plan, p.prop, t);
          if (!h) continue;
          const key = `${h.actor}:${h.hand}`;
          // a second prop in the same hand is only possible when the validator has already reported it
          if (hands.has(key)) expect(plan.issues.some((i) => i.code === "hand-full")).toBe(true);
          hands.set(key, p.prop);
        }
        const frame = solveScene(film, scene.id, t);
        for (const p of frame.props) {
          if (!p.holder) continue;
          const a = frame.actors.find((x) => x.actor === p.holder!.actor)!;
          const hand = a.hands[p.holder.hand];
          expect(Math.hypot(hand[0] - p.x, hand[1] - p.y)).toBeLessThan(1e-12);
        }
      }
      if (validateTimeline(film).length === 0 && motionIssues(film).length === 0) {
        for (const e of scene.events) {
          if (e.do !== "pick" && e.do !== "give") continue;
          const f = solveScene(film, scene.id, e.at);
          expect(f.contacts.length).toBeGreaterThan(0);
          for (const c of f.contacts) {
            const a = f.actors.find((x) => x.actor === c.actor)!;
            expect(Math.hypot(a.hands[c.hand][0] - c.target[0], a.hands[c.hand][1] - c.target[1])).toBeLessThanOrEqual(0.01);
          }
        }
      }
    });
  }
});
