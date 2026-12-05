import { describe, expect, it } from "vitest";
import { FilmTimeline } from "../src/schema";
import { motionIssues, solveScene, soundEvents } from "../src/solve";
import { validateTimeline } from "../src/state";
import { SCENARIOS } from "../src/scenarios";

// The Open Door: max at x 0, the door hinged at 0 (0.13 wide, so its doorway's centre is 0.065), opened at 1 s.
const door = SCENARIOS.find((s) => s.key === "open-door")!.film;
function withEvents(events: unknown[], castX = 0): FilmTimeline {
  const raw = structuredClone(door) as any;
  raw.scenes[0].cast[0].x = castX;
  raw.scenes[0].events = [{ do: "open", actor: "max", prop: "door1", at: 1 }, ...events];
  return FilmTimeline.parse(raw);
}
const codes = (film: FilmTimeline) => [...validateTimeline(film), ...motionIssues(film)].map((i) => i.code);
const max = (film: FilmTimeline, t: number) => solveScene(film, "sc5", t).actors[0]!;

describe("going through a door", () => {
  it("steps into the doorway with its back to the camera and is gone at the end", () => {
    const film = withEvents([{ do: "through", actor: "max", prop: "door1", at: 2, way: "in" }]);
    expect(codes(film)).toEqual([]);
    expect(max(film, 1.9)).toMatchObject({ depth: 0, view: "side", adjusting: false });
    const mid = max(film, 2.6);
    expect(mid.depth).toBeCloseTo(0.5, 6);
    expect(mid).toMatchObject({ view: "back", adjusting: true, door: "door1" });
    expect(max(film, 1.9).door).toBeNull();
    // the first step in is still drawn in profile (the in-between narrows it), then the back
    expect(max(film, 2.1).view).toBe("side");
    expect(max(film, 2.1).depth).toBeGreaterThan(0);
    expect(max(film, 2.2).view).toBe("back");
    expect(mid.x).toBeCloseTo(0.065, 2);
    expect(max(film, 3.3)).toMatchObject({ depth: 1, view: "side" });
  });

  it("waits unseen behind the door until it comes out facing the camera, then walks", () => {
    const film = withEvents([
      { do: "through", actor: "max", prop: "door1", at: 2, way: "out" },
      { do: "walk", actor: "max", at: 3.4, to: 0.5 },
    ], 1.5);
    expect(codes(film)).toEqual([]);
    expect(max(film, 0).depth).toBe(1);
    expect(max(film, 0).x).toBeCloseTo(0.065, 2);
    expect(max(film, 2.3)).toMatchObject({ view: "front" });
    expect(max(film, 3.3).depth).toBe(0);
    expect(max(film, 6.9).x).toBeCloseTo(0.5, 2);
  });

  it("reports a shut door, a doorway out of reach, going in twice and walking while inside", () => {
    expect(codes(withEvents([{ do: "through", actor: "max", prop: "door1", at: 1.2, way: "in" }]))).toContain("door-shut");
    expect(codes(withEvents([{ do: "through", actor: "max", prop: "door1", at: 2, way: "in" }], -0.3))).toContain("not-at-door");
    expect(codes(withEvents([
      { do: "through", actor: "max", prop: "door1", at: 2, way: "in" },
      { do: "through", actor: "max", prop: "door1", at: 4, way: "in" },
    ]))).toContain("through-twice");
    expect(codes(withEvents([
      { do: "through", actor: "max", prop: "door1", at: 2, way: "in" },
      { do: "walk", actor: "max", at: 4, to: 0.5 },
    ]))).toContain("walk-while-inside");
  });

  it("sounds its steps without counting them as a walk's cadence", () => {
    const film = withEvents([{ do: "through", actor: "max", prop: "door1", at: 2, way: "in" }]);
    const steps = soundEvents(film, "sc5").filter((s) => s.kind === "footstep");
    expect(steps).toHaveLength(3);
    expect(steps.every((s) => s.actor === undefined)).toBe(true);
  });
});

describe("camera on a subject with a partner too far away to share the picture", () => {
  it("stays on the subject even when the partner is listed first in the cast", async () => {
    const { cameraAt } = await import("../src/camera");
    const raw = structuredClone(door) as any;
    raw.characters.push({ id: "ann", name: "Ann" });
    raw.scenes[0].cast.unshift({ actor: "ann", x: -0.9, facing: 1 });
    raw.scenes[0].events.push({ do: "look", actor: "max", at: 0, until: 3, target: { actor: "ann", part: "head" } });
    const shot = { id: "m", scene: "sc5", from: 0, to: 3, framing: "medium" as const, subject: { actor: "max" } };
    const film = FilmTimeline.parse(raw);
    const cam = cameraAt(film, shot, 1, 9 / 16);
    expect(Math.abs(cam.cx - 0)).toBeLessThan(cam.height * (9 / 16) * 0.3);
  });
});

describe("close-up of someone looking at what they hold", () => {
  it("keeps the examined prop in the picture, widening only as much as it needs", async () => {
    const { cameraAt } = await import("../src/camera");
    const { solveScene } = await import("../src/solve");
    const film = SCENARIOS.find((s) => s.key === "flying-catch")!.film;
    const scene = film.scenes[0]!;
    const shot = { id: "c", scene: scene.id, from: 4.5, to: 6.3, framing: "close" as const, subject: { actor: "yuki" } };
    const aspect = 9 / 16, cam = cameraAt(film, shot, 5, aspect);
    const scroll = solveScene(film, scene.id, 4.5).props.find((p) => p.prop === "scroll")!;
    expect(Math.abs(scroll.x - cam.cx)).toBeLessThan((cam.height * aspect) / 2);
    expect(cam.height).toBeLessThanOrEqual(0.24);
  });
});
