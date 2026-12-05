import { describe, expect, it } from "vitest";
import { measureFilm } from "../src/metrics";
import { SCENARIOS } from "../src/scenarios";
import { FilmTimeline, holderAt, motionIssues, planScene, solveScene, stagingWarnings, validateTimeline } from "../src";

it("raises the inner brows in sadness and blends into a furrow under tension", () => {
  const film = FilmTimeline.parse({
    format: "dyl-film-timeline", version: 1, title: "Face transition",
    characters: [{ id: "actor", name: "Actor" }],
    props: [], sets: [{ id: "room", interior: true, span: [-2, 2], light: { key: "right", warmth: 0.1, level: 0.85 } }],
    scenes: [{
      id: "scene", set: "room", duration: 4, cast: [{ actor: "actor", x: 0, facing: 1 }], props: [],
      events: [{ do: "feel", actor: "actor", at: 1, emotion: "sad" }, { do: "feel", actor: "actor", at: 2, emotion: "tense" }],
    }],
    shots: [{ id: "shot", scene: "scene", from: 0, to: 4, framing: "close", subject: { actor: "actor" } }],
  });
  const browAt = (t: number) => solveScene(film, "scene", t).actors[0]!.pose.face.innerBrow;
  expect(browAt(0.5)).toBe(0);
  expect(browAt(1.6)).toBeGreaterThan(0.5);
  expect(browAt(2.15)).toBeLessThan(browAt(2));
  expect(browAt(2.15)).toBeGreaterThan(0);
  expect(browAt(2.8)).toBeLessThan(-0.5);
});

// ── per-scenario metric table (populated as tests run) ───────────────────────────────────────────
// Thresholds per assignment:
//   footSlide.maxPerPlant ≤ 0.002
//   contactGap.max        ≤ 0.002
//   cutJump.max           ≤ 0.002  (contiguous shots solve the same instant → 0 by determinism)
//   jerk.max              ≤ 0.02
//   facingFlipsAtCuts     === 0
//   footstepSync.maxOffset ≤ 1/30 + 1e-9

const FRAME_STEP = 1 / 30;

for (const scenario of SCENARIOS) {
  describe(`scenario "${scenario.key}"`, () => {
    it("passes validateTimeline with zero issues", () => {
      expect(validateTimeline(scenario.film)).toHaveLength(0);
    });

    it("passes motionIssues with zero issues", () => {
      expect(motionIssues(scenario.film)).toHaveLength(0);
    });

    it("metrics: footSlide.maxPerPlant ≤ 0.002", () => {
      const m = measureFilm(scenario.film);
      expect(m.footSlide.maxPerPlant).toBeLessThanOrEqual(0.002);
    });

    it("metrics: contactGap.max ≤ 0.002", () => {
      const m = measureFilm(scenario.film);
      expect(m.contactGap.max).toBeLessThanOrEqual(0.002);
    });

    it("metrics: cutJump.max ≤ 0.002", () => {
      const m = measureFilm(scenario.film);
      expect(m.cutJump.max).toBeLessThanOrEqual(0.002);
    });

    it("metrics: jerk.max ≤ 0.02", () => {
      const m = measureFilm(scenario.film);
      expect(m.jerk.max).toBeLessThanOrEqual(0.02);
    });

    it("metrics: facingFlipsAtCuts === 0", () => {
      const m = measureFilm(scenario.film);
      expect(m.facingFlipsAtCuts).toBe(0);
    });

    it("metrics: footstepSync.maxOffset ≤ 1/30 + 1e-9", () => {
      const m = measureFilm(scenario.film);
      expect(m.footstepSync.maxOffset).toBeLessThanOrEqual(FRAME_STEP + 1e-9);
    });

    it("staging: no jump cuts, lost subjects or off-frame actions", () => {
      expect(stagingWarnings(scenario.film)).toEqual([]);
    });

    it("metrics: on-screen contact gap ≤ 0.5 px, and contacts are actually measured where the film has them", () => {
      const m = measureFilm(scenario.film);
      expect(m.contactGapPx.max).toBeLessThanOrEqual(0.5);
      const touches = scenario.film.scenes.some((s) => s.events.some((e) => ["catch", "pick", "give", "open", "place"].includes(e.do)));
      if (touches) expect(m.contactGap.samples).toBeGreaterThan(0);
    });

    it("metrics: no screen-order breaks at cuts; turns pivot the feet by at most 0.05", () => {
      const m = measureFilm(scenario.film);
      expect(m.screenOrderBreaks).toBe(0);
      expect(m.adjustSlide.maxPerPlant).toBeLessThanOrEqual(0.05);
    });

    it("determinism: solving the same scene time twice gives deep-equal frames", () => {
      const film = scenario.film;
      const scene = film.scenes[0]!;
      const t = scene.duration * 0.4;
      const a = solveScene(film, scene.id, t);
      const b = solveScene(film, scene.id, t);
      expect(a).toEqual(b);
    });
  });
}

// ── scenario-specific semantic assertions ────────────────────────────────────────────────────────

describe("scenario 1 (walk-and-return): actor turns and walks back", () => {
  const { film } = SCENARIOS.find((s) => s.key === "walk-and-return")!;
  const scene = film.scenes[0]!;

  it("actor facing is +1 during outward walk", () => {
    const f = solveScene(film, scene.id, 0.5);
    expect(f.actors[0]!.facing).toBeGreaterThan(0.9);
  });

  it("actor facing is -1 after the turn event resolves", () => {
    // turn fires at t=3.0; facing flips mid-turn (TURN_SECONDS=0.24), settled by t=3.3
    const f = solveScene(film, scene.id, 3.4);
    expect(f.actors[0]!.facing).toBeLessThan(-0.9);
  });
});

describe("scenario 2 (flying-catch): prop holder null before catch, catcher after", () => {
  const { film } = SCENARIOS.find((s) => s.key === "flying-catch")!;
  const scene = film.scenes[0]!;
  const plan = planScene(film, scene);

  it("prop holder is null before the fly starts", () => {
    expect(holderAt(plan, "scroll", 0.5)).toBeNull();
  });

  it("prop holder is null while it is in the air", () => {
    expect(holderAt(plan, "scroll", 2.0)).toBeNull();
  });

  it("prop holder is the catcher after the catch", () => {
    const h = holderAt(plan, "scroll", 3.5);
    expect(h?.actor).toBe("yuki");
  });
});

describe("scenario 3 (hand-off-cut): contiguous shots share the exact same instant", () => {
  const { film } = SCENARIOS.find((s) => s.key === "hand-off-cut")!;

  it("token held by ada before give, by ben after", () => {
    const scene = film.scenes[0]!;
    const plan = planScene(film, scene);
    expect(holderAt(plan, "token", 1.0)?.actor).toBe("ada");
    expect(holderAt(plan, "token", 5.0)?.actor).toBe("ben");
  });

  it("cutJump is 0 (same scene instant solved twice from both sides)", () => {
    expect(measureFilm(film).cutJump.max).toBe(0);
  });
});

describe("scenario 4 (sit-and-stand): actor pose.y > 0.05 while seated", () => {
  const { film } = SCENARIOS.find((s) => s.key === "sit-and-stand")!;
  const scene = film.scenes[0]!;

  it("pose.y > 0.05 at mid-sit (t = 5.0)", () => {
    const f = solveScene(film, scene.id, 5.0);
    expect(f.actors[0]!.pose.y).toBeGreaterThan(0.05);
  });

  it("pose.y is back near 0 after standing (t = 8.5)", () => {
    const f = solveScene(film, scene.id, 8.5);
    expect(f.actors[0]!.pose.y).toBeLessThan(0.01);
  });
});

describe("scenario 5 (open-door): door opens and actor walks through", () => {
  const { film } = SCENARIOS.find((s) => s.key === "open-door")!;
  const scene = film.scenes[0]!;

  it("door open value is 0 before the event and > 0 after", () => {
    const before = solveScene(film, scene.id, 0.5);
    const after = solveScene(film, scene.id, 1.5);
    expect(before.props[0]!.open).toBe(0);
    expect(after.props[0]!.open).toBeGreaterThan(0);
  });

  it("actor x increases after walking through", () => {
    const start = solveScene(film, scene.id, 2.0);
    const end = solveScene(film, scene.id, 5.0);
    expect(end.actors[0]!.x).toBeGreaterThan(start.actors[0]!.x);
  });
});

describe("scenario 6 (offscreen-react): reaction fires after stimulus delay", () => {
  const { film } = SCENARIOS.find((s) => s.key === "offscreen-react")!;
  const scene = film.scenes[0]!;

  it("lea's emotion becomes surprised after the reaction time (2.0 + 0.25 + blend)", () => {
    // reaction fires at ~2.25; emotion blends over 0.6 s; at t=3.5 it should be surprised
    const f = solveScene(film, scene.id, 3.5);
    expect(f.actors.find((a) => a.actor === "lea")!.emotion).toBe("surprised");
  });
});

describe("scenario 7 (prop-carrier): holder is the carrier inside AND outside shots", () => {
  const { film } = SCENARIOS.find((s) => s.key === "prop-carrier")!;
  const scene = film.scenes[0]!;
  const plan = planScene(film, scene);
  // shots cover: 0–2.5, 3.3–5.5, 6.5–10.5; gap at t≈2.8 (outside all shots)
  const shotRanges = film.shots.map((s) => [s.from, s.to] as const);
  const insideTimes = [1.0, 4.0, 7.0];
  const outsideTime = 2.8; // in gap 2.5–3.3, rio at x=1.1 outside set span

  it("prop held by rio at all sampled times inside shots", () => {
    for (const t of insideTimes) {
      const h = holderAt(plan, "bag", t);
      expect(h?.actor, `t=${t}`).toBe("rio");
    }
  });

  it("prop still held by rio at t=2.8 (outside every shot)", () => {
    expect(shotRanges.some(([from, to]) => outsideTime >= from && outsideTime <= to)).toBe(false);
    expect(holderAt(plan, "bag", outsideTime)?.actor).toBe("rio");
  });
});

describe("scenario 8 (rain-reversal): rain ramps up mid-scene", () => {
  const { film } = SCENARIOS.find((s) => s.key === "rain-reversal")!;
  const scene = film.scenes[0]!;

  it("rain is 0 before the weather event", () => {
    const f = solveScene(film, scene.id, 3.0);
    expect(f.rain).toBe(0);
  });

  it("rain is > 0 after partial ramp", () => {
    const f = solveScene(film, scene.id, 5.0);
    expect(f.rain).toBeGreaterThan(0);
    expect(f.rain).toBeLessThan(0.7);
  });

  it("rain reaches target after full ramp", () => {
    const f = solveScene(film, scene.id, 7.0);
    expect(f.rain).toBeCloseTo(0.7, 4);
  });
});
