import { describe, expect, it } from "vitest";
import { timelineRepairPrompt, type FilmMetrics } from "../src";

const good: FilmMetrics = {
  frames: 100,
  footSlide: { maxPerPlant: 0.001, total: 0.01 },
  contactGap: { max: 0, samples: 3 },
  cutJump: { max: 0, cuts: 1 },
  adjustSlide: { maxPerPlant: 0 },
  contactGapPx: { max: 0, samples: 1 },
  screenOrderBreaks: 0,
  jerk: { max: 0.01, at: 2 },
  facingFlipsAtCuts: 0,
  footstepSync: { maxOffset: 0, steps: 4 },
  cadence: { peak: 2, spread: 1 },
  issues: [],
};

describe("timelineRepairPrompt", () => {
  it("is empty when nothing fails", () => {
    expect(timelineRepairPrompt([])).toBe("");
    expect(timelineRepairPrompt([], good)).toBe("");
  });

  it("lists every issue with path, code and message and asks for the whole block", () => {
    const p = timelineRepairPrompt([
      { path: "scenes.0.events.3", code: "seat-out-of-reach", message: "walk to it first" },
      { path: "", code: "json", message: "bad JSON" },
    ]);
    expect(p).toMatch(/^Fix these problems and reply with the whole corrected ```dyl-film-timeline block/);
    expect(p).toContain("- scenes.0.events.3 [seat-out-of-reach]: walk to it first");
    expect(p).toContain("- (film) [json]: bad JSON");
  });

  it("caps a long list", () => {
    const issues = Array.from({ length: 25 }, (_, i) => ({ path: `shots.${i}`, code: "shot-too-short", message: "short" }));
    const p = timelineRepairPrompt(issues);
    expect(p.split("\n").filter((l) => l.startsWith("- shots.")).length).toBe(20);
    expect(p).toContain("…and 5 more");
  });

  it("phrases failing metrics with their numbers and thresholds", () => {
    const p = timelineRepairPrompt([], { ...good, footSlide: { maxPerPlant: 0.0123, total: 1 }, jerk: { max: 0.05, at: 4.5 }, facingFlipsAtCuts: 2, footstepSync: { maxOffset: 0.1, steps: 2 }, cadence: { peak: 7, spread: 3 } });
    expect(p).toContain("footSlide.maxPerPlant is 0.0123 (must be ≤ 0.002)");
    expect(p).toContain("jerk.max is 0.05 at 4.5 s (must be ≤ 0.02)");
    expect(p).toContain("facingFlipsAtCuts is 2 (must be 0)");
    expect(p).toContain("footstepSync.maxOffset is 0.1 s (must be ≤ 0.0333 s)");
    expect(p).toContain("cadence.spread is 3 (must be ≤ 1.25)");
    expect(p).not.toContain("contactGap");
    expect(p).not.toContain("cutJump");
  });
});
