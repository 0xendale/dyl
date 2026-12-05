import { describe, expect, it } from "vitest";
import { METRIC_LIMITS, cameraAt, cutAt, cutsOf, solveScene, measureFilm, motionIssues, stagingWarnings, validateTimeline } from "@dyl/timeline";
import { PHOTOGRAPH_FILM, PHOTO_STUDY } from "../src/lib/photo-study";
import { readTimelineDocument } from "../src/lib/timeline-document";

// The bundled sample film is data only; it must stay valid, well staged and within every motion limit.
describe("The Photograph sample film", () => {
  it("is a 60-second film with no validation, motion or staging problems", () => {
    expect(cutsOf(PHOTOGRAPH_FILM).duration).toBeCloseTo(60, 6);
    expect(validateTimeline(PHOTOGRAPH_FILM)).toEqual([]);
    expect(motionIssues(PHOTOGRAPH_FILM)).toEqual([]);
    expect(stagingWarnings(PHOTOGRAPH_FILM)).toEqual([]);
  });
  it("meets every metric limit at the portrait export size", () => {
    const m = measureFilm(PHOTOGRAPH_FILM, 30, { width: 720, height: 1280 });
    expect(m.footSlide.maxPerPlant).toBeLessThanOrEqual(METRIC_LIMITS.footSlide);
    expect(m.contactGap.max).toBeLessThanOrEqual(METRIC_LIMITS.contactGap);
    expect(m.contactGapPx.max).toBeLessThanOrEqual(METRIC_LIMITS.contactGapPx);
    expect(m.contactGap.samples).toBeGreaterThan(0);
    expect(m.cutJump.max).toBeLessThanOrEqual(METRIC_LIMITS.cutJump);
    expect(m.jerk.max).toBeLessThanOrEqual(METRIC_LIMITS.jerk);
    expect(m.footstepSync.maxOffset).toBeLessThanOrEqual(METRIC_LIMITS.footstepSync);
    expect(m.screenOrderBreaks).toBe(0);
    expect(m.facingFlipsAtCuts).toBe(0);
  });
  it("keeps both faces and the photograph inside the portrait handoff and closing two-shot", () => {
    const aspect = 720 / 1280;
    for (const time of [36.55, 36.8, 47, 50.5]) {
      const { cut, sceneTime } = cutAt(PHOTOGRAPH_FILM, time);
      const camera = cameraAt(PHOTOGRAPH_FILM, cut.shot, sceneTime, aspect);
      const frame = solveScene(PHOTOGRAPH_FILM, cut.shot.scene, sceneTime);
      const photo = frame.props.find((prop) => prop.prop === "photo")!;
      expect(frame.actors).toHaveLength(2);
      for (const [x, radius] of [...frame.actors.map((actor) => [actor.head[0], 0.036] as const), [photo.x, 0.026] as const]) {
        expect(Math.abs(x - camera.cx) + radius).toBeLessThan(camera.height * aspect / 2);
      }
    }
  });
  it("round-trips through its plan document", () => {
    const doc = readTimelineDocument(PHOTO_STUDY);
    expect(doc?.issues).toEqual([]);
    expect(doc?.film).toEqual(PHOTOGRAPH_FILM);
  });
});
