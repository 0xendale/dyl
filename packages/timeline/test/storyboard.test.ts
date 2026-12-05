import { describe, expect, it } from "vitest";
import { describeStoryboard, storyboardToTimeline, type StoryboardFacts } from "../src/storyboard";
import { measureFilm, METRIC_LIMITS, stagingWarnings } from "../src";
import { motionIssues } from "../src/solve";
import { validateTimeline } from "../src/state";

const umbrella: StoryboardFacts = {
  title: "The Umbrella",
  panels: [
    { setting: "street", framing: "wide", people: [{ who: "woman", x: 0.25, facing: "right", action: "stand", feeling: "sad" }] },
    { setting: "street", framing: "wide", people: [{ who: "woman", x: 0.25, facing: "right", action: "look", toward: "man" }, { who: "man", x: 0.8, facing: "left", action: "walk", toward: "woman", holds: "umbrella" }] },
    { setting: "street", framing: "medium", people: [{ who: "man", x: 0.7, facing: "left", action: "give", toward: "woman", holds: "umbrella" }, { who: "woman", x: 0.3, facing: "right", action: "stand" }] },
    { setting: "street", framing: "close", people: [{ who: "woman", x: 0.5, facing: "camera", action: "stand", feeling: "happy" }] },
  ],
};
const visit: StoryboardFacts = {
  title: "The Visit",
  panels: [
    { setting: "doorway", framing: "wide", people: [{ who: "young man", x: 0.3, facing: "right", action: "stand" }] },
    { setting: "doorway", framing: "wide", people: [{ who: "old man", x: 0.5, facing: "left", action: "come-out", feeling: "warm" }, { who: "young man", x: 0.3, facing: "right", action: "look", toward: "old man" }] },
    { setting: "doorway", framing: "wide", people: [{ who: "old man", x: 0.5, facing: "away", action: "go-in" }, { who: "young man", x: 0.5, facing: "away", action: "go-in" }] },
    { setting: "room", framing: "wide", people: [{ who: "young man", x: 0.4, facing: "right", action: "sit", holds: "letter" }] },
    { setting: "room", framing: "close", people: [{ who: "young man", x: 0.5, facing: "right", action: "read", holds: "letter", feeling: "warm" }] },
  ],
};
const problems = (facts: StoryboardFacts) => {
  const film = storyboardToTimeline(facts);
  const m = measureFilm(film);
  return { issues: [...validateTimeline(film), ...motionIssues(film), ...stagingWarnings(film)].map((i) => `${i.code}: ${i.message}`), slide: m.footSlide.maxPerPlant, film };
};

describe("storyboard to timeline", () => {
  it("turns a street storyboard into a valid film: entrance, hand-over, close-up", () => {
    const { issues, slide, film } = problems(umbrella);
    expect(issues).toEqual([]);
    expect(slide).toBeLessThan(METRIC_LIMITS.footSlide);
    expect(film.shots.map((s) => s.framing)).toEqual(["wide", "wide", "medium", "close"]);
    const scene = film.scenes[0]!;
    expect(scene.events.some((e) => e.do === "give")).toBe(true);
    // comes in from just outside the shot on the right, to stop within reach of her
    const woman = scene.cast.find((c) => c.actor.startsWith("woman"))!.x;
    expect(scene.cast.find((c) => c.actor.startsWith("man"))!.x).toBeCloseTo(woman + 0.2 + 0.45, 6);
  });
  it("turns doorway and room panels into scenes with a door to come out of and go in by, and a chair", () => {
    const { issues, film } = problems(visit);
    expect(issues).toEqual([]);
    expect(film.scenes.map((s) => s.set)).toEqual(["doorway", "room"]);
    expect(film.scenes[0]!.events.filter((e) => e.do === "through").map((e) => (e as { way: string }).way)).toEqual(["out", "in", "in"]);
  });
  it("reads back what it understood, one line per panel", () => {
    expect(describeStoryboard(umbrella)[2]).toBe("3. medium shot, street: man on the right hands over towards woman with the umbrella; woman on the left stands");
  });
  it("points out reads that cannot be right, and none in a sound storyboard", async () => {
    const { storyboardIssues } = await import("../src/storyboard");
    expect(storyboardIssues(umbrella)).toEqual([]);
    expect(storyboardIssues(visit)).toEqual([]);
    const misread: StoryboardFacts = { title: "x", panels: [{ setting: "street", framing: "wide", people: [{ who: "man", x: 0.3, facing: "right", action: "go-in" }, { who: "man", x: 0.6, facing: "left", action: "give", toward: "street" }] }] };
    expect(storyboardIssues(misread)).toEqual([
      "panel 1: man uses a door, but the setting is a street",
      'panel 1: two people are both called "man"; give each person their own name',
      'panel 1: man hands over towards "street", who is nobody in the storyboard',
      "panel 1: man hands over something, but holds nothing",
    ]);
  });
  it("rejects facts that are not a storyboard", () => {
    expect(() => storyboardToTimeline({ title: "x", panels: [{ setting: "moon", framing: "wide", people: [] }] } as never)).toThrow();
  });
});
