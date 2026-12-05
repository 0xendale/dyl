import { describe, expect, it } from "vitest";
import { FilmTimeline } from "../src/schema";
import { holderAt, planScene, validateTimeline, weatherAt } from "../src/state";

// ── minimal valid base ───────────────────────────────────────────────────────────────────────────
const BASE_RAW = {
  format: "dyl-film-timeline", version: 1, title: "T",
  characters: [{ id: "a1", name: "A1" }, { id: "a2", name: "A2" }],
  props: [{ id: "p1", kind: "book" }, { id: "p2", kind: "letter" }, { id: "ch1", kind: "chair" }],
  sets: [{ id: "s1", interior: true, span: [-2, 2], light: { key: "left", warmth: 0, level: 0.8 } }],
  scenes: [{
    id: "sc1", set: "s1", duration: 10,
    cast: [{ actor: "a1", x: 0, facing: 1 }, { actor: "a2", x: 0.1, facing: -1 }],
    props: [{ prop: "p1", at: [0, 0] }, { prop: "p2", at: [0.5, 0] }, { prop: "ch1", at: [0.5, 0] }],
    events: [],
  }],
  shots: [{ id: "sh1", scene: "sc1", from: 0, to: 8, framing: "medium" }],
};
function film(events: unknown[], sceneProps?: unknown[]): FilmTimeline {
  return FilmTimeline.parse({
    ...BASE_RAW,
    scenes: [{ ...BASE_RAW.scenes[0], ...(sceneProps ? { props: sceneProps } : {}), events }],
  });
}
const codes = (f: FilmTimeline) => validateTimeline(f).map((i) => i.code);

// ── ownership invariants ──────────────────────────────────────────────────────────────────────────
describe("ownership invariants", () => {
  it("give-without-holding: from actor does not hold the prop", () => {
    expect(codes(film([{ do: "give", from: "a2", to: "a1", prop: "p1", at: 2 }]))).toContain("give-without-holding");
  });

  it("catch-not-flying: catching a resting prop reports the code", () => {
    expect(codes(film([{ do: "catch", actor: "a1", prop: "p1", at: 2 }]))).toContain("catch-not-flying");
  });

  it("held-by-other: picking a prop another actor holds", () => {
    const f = film(
      [{ do: "pick", actor: "a2", prop: "p1", at: 2 }],
      [{ prop: "p1", holder: { actor: "a1", hand: "front" } }, { prop: "p2", at: [0.5, 0] }, { prop: "ch1", at: [0.5, 0] }],
    );
    expect(codes(f)).toContain("held-by-other");
  });

  it("hand-full: same hand already holds another prop", () => {
    expect(codes(film([
      { do: "pick", actor: "a1", prop: "p1", at: 1, hand: "front" },
      { do: "pick", actor: "a1", prop: "p2", at: 2, hand: "front" },
    ]))).toContain("hand-full");
  });

  it("place-without-holding: actor does not hold the prop", () => {
    expect(codes(film([{ do: "place", actor: "a1", prop: "p1", at: 2, to: [0.5, 0] }]))).toContain("place-without-holding");
  });

  it("seat-out-of-reach: actor too far from the chair", () => {
    // a1 starts at x=0; ch1 is at x=0.5 (default base props); |0-0.5| = 0.5 > 0.09
    expect(codes(film([{ do: "sit", actor: "a1", at: 2, seat: "ch1" }]))).toContain("seat-out-of-reach");
  });

  it("overlapping-walks: second walk starts before first ends", () => {
    // first walk d=0.44: dur = 0.44/0.22 + 0.35 = 2.35 s; second at 1.5 is too early
    expect(codes(film([
      { do: "walk", actor: "a1", at: 0, to: 0.44 },
      { do: "walk", actor: "a1", at: 1.5, to: 0 },
    ]))).toContain("overlapping-walks");
  });

  it("unknown-stimulus: react to an event id that does not exist", () => {
    expect(codes(film([{ do: "react", actor: "a1", to: "no-such-id" }]))).toContain("unknown-stimulus");
  });

  it("reaction-cycle: two reacts point at each other past the depth limit", () => {
    expect(codes(film([
      { id: "ev1", do: "react", actor: "a1", to: "ev2" },
      { id: "ev2", do: "react", actor: "a2", to: "ev1" },
    ]))).toContain("reaction-cycle");
  });

  it("valid film has zero issues", () => {
    expect(validateTimeline(FilmTimeline.parse(BASE_RAW))).toHaveLength(0);
  });
});

// ── holderAt invariant: at most one holder, matches events ────────────────────────────────────────
describe("holderAt", () => {
  it("tracks ownership through pick and give", () => {
    const f = FilmTimeline.parse(BASE_RAW);
    const scene = f.scenes[0]!;
    const plan = planScene(f, scene);
    expect(holderAt(plan, "p1", 0.5)).toBeNull();

    const f2 = film([{ do: "pick", actor: "a1", prop: "p1", at: 2 }]);
    const plan2 = planScene(f2, f2.scenes[0]!);
    expect(holderAt(plan2, "p1", 1.5)).toBeNull();
    expect(holderAt(plan2, "p1", 2.5)?.actor).toBe("a1");
  });
});

// ── weatherAt ramps ───────────────────────────────────────────────────────────────────────────────
describe("weatherAt", () => {
  const scene = FilmTimeline.parse(BASE_RAW).scenes[0]!;
  const rampScene = {
    ...scene,
    events: [{ id: "w1", do: "weather" as const, at: 3.0, rain: 0.8 as const, over: 5.0 }],
  };

  it("returns initial conditions before the event", () => {
    const { rain, wind } = weatherAt(rampScene, 2.0);
    expect(rain).toBe(0);
    expect(wind).toBe(0);
  });

  it("returns 0 at the event's own start (k = 0)", () => {
    expect(weatherAt(rampScene, 3.0).rain).toBeCloseTo(0, 10);
  });

  it("returns half the target at the midpoint of `over`", () => {
    expect(weatherAt(rampScene, 5.5).rain).toBeCloseTo(0.4, 6);
  });

  it("returns the full target once `over` has elapsed", () => {
    expect(weatherAt(rampScene, 8.5).rain).toBeCloseTo(0.8, 6);
  });
});

describe("a prop is in one place at a time", () => {
  it("reports a prop placed twice in a scene", async () => {
    const { SCENARIOS } = await import("../src/scenarios");
    const raw = structuredClone(SCENARIOS.find((s) => s.key === "open-door")!.film) as any;
    raw.scenes[0].props.push({ prop: "door1", at: [0.5, 0] });
    expect(validateTimeline(FilmTimeline.parse(raw)).map((i) => i.code)).toContain("prop-placed-twice");
  });
});
