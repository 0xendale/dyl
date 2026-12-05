import { describe, expect, it } from "vitest";
import { FilmTimeline } from "../src/schema";
import { motionIssues } from "../src/solve";
import { SCENARIOS } from "../src/scenarios";

const door = SCENARIOS.find((s) => s.key === "open-door")!.film;
function withPickAt(at: number): FilmTimeline {
  const raw = structuredClone(door) as any;
  raw.props.push({ id: "cup", kind: "cup" });
  const sc = raw.scenes[0];
  sc.props.push({ prop: "cup", at: [0.09, -0.16] });
  sc.events.unshift({ do: "pick", actor: "max", prop: "cup", at });
  return FilmTimeline.parse(raw);
}

describe("one hand, one action", () => {
  it("reports a contact taken over by a later action of the same hand", () => {
    expect(motionIssues(withPickAt(0.7)).map((i) => i.code)).toContain("hand-busy");
  });
  it("accepts actions of one hand that are spaced apart", () => {
    expect(motionIssues(door).map((i) => i.code)).not.toContain("hand-busy");
  });
});

describe("door size", () => {
  it("defaults to the stage door and keeps its handle 0.02 from the latch edge of a sized door", async () => {
    const { doorGeometry, solveScene } = await import("../src/solve");
    expect(doorGeometry(undefined).handle).toEqual([0.11, -0.15]);
    const raw = structuredClone(door) as any;
    raw.props[0].size = [0.15, 0.37];
    const sized = FilmTimeline.parse(raw);
    const at = sized.scenes[0]!.events.find((e) => e.do === "open")!.at;
    const c = solveScene(sized, sized.scenes[0]!.id, at).contacts.find((x) => x.why === "open")!;
    expect(c.target[0]).toBeCloseTo(0.13, 6);
    expect(motionIssues(sized)).toHaveLength(0);
  });
});
