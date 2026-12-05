import { TIMELINE_FORMAT } from "./schema";
import type { FilmMetrics } from "./metrics";
import type { Issue } from "./state";

// The thresholds a solved film must meet (the same bars the solver's own tests hold it to).
export const METRIC_LIMITS = { footSlide: 0.002, contactGap: 0.002, contactGapPx: 0.5, cutJump: 0.002, jerk: 0.02, footstepSync: 1 / 30, cadenceSpread: 1.25, adjustSlide: 0.005, facingFlipsAtCuts: 0, screenOrderBreaks: 0 } as const;
const MAX_LISTED = 20;
const n = (x: number) => (Math.round(x * 10000) / 10000).toString();

// Turns validator and motion issues, and any metric over its threshold, into one repair request for the model that
// wrote the timeline. Empty when there is nothing to fix.
export function timelineRepairPrompt(issues: readonly Issue[], metrics?: FilmMetrics, staging: readonly Issue[] = []): string {
  const lines = issues.slice(0, MAX_LISTED).map((i) => `- ${i.path || "(film)"} [${i.code}]: ${i.message}`);
  if (issues.length > MAX_LISTED) lines.push(`- …and ${issues.length - MAX_LISTED} more of the same kinds`);
  if (metrics) {
    const m = metrics, L = METRIC_LIMITS;
    if (m.footSlide.maxPerPlant > L.footSlide) lines.push(`- metric footSlide.maxPerPlant is ${n(m.footSlide.maxPerPlant)} (must be ≤ ${L.footSlide}): a planted foot slides; give walks enough time and avoid moving an actor while a step is planted`);
    if (m.contactGap.max > L.contactGap) lines.push(`- metric contactGap.max is ${n(m.contactGap.max)} (must be ≤ ${L.contactGap}): a hand misses what it holds or catches; bring the actor or the prop within reach`);
    if (m.cutJump.max > L.cutJump) lines.push(`- metric cutJump.max is ${n(m.cutJump.max)} (must be ≤ ${L.cutJump}): a body jumps across a cut; make continuous shots share the same boundary time (next from = previous to)`);
    if (m.jerk.max > L.jerk) lines.push(`- metric jerk.max is ${n(m.jerk.max)} at ${n(m.jerk.at)} s (must be ≤ ${L.jerk}): motion starts or stops too harshly there; space the events out`);
    if (m.footstepSync.maxOffset > L.footstepSync) lines.push(`- metric footstepSync.maxOffset is ${n(m.footstepSync.maxOffset)} s (must be ≤ ${n(L.footstepSync)} s): footsteps drift from the feet`);
    if (m.adjustSlide.maxPerPlant > L.adjustSlide) lines.push(`- metric adjustSlide.maxPerPlant is ${n(m.adjustSlide.maxPerPlant)} (must be ≤ ${L.adjustSlide}): a foot slides while turning or sitting down`);
    if (m.cadence.spread > L.cadenceSpread) lines.push(`- metric cadence.spread is ${n(m.cadence.spread)} (must be ≤ ${L.cadenceSpread}): a walk's steps speed up and slow down instead of keeping a rhythm`);
    if (m.contactGapPx.max > L.contactGapPx) lines.push(`- metric contactGapPx.max is ${n(m.contactGapPx.max)} px (must be ≤ ${L.contactGapPx} px): a hand visibly misses what it touches on screen`);
    if (m.screenOrderBreaks > L.screenOrderBreaks) lines.push(`- metric screenOrderBreaks is ${m.screenOrderBreaks} (must be 0): two people swap sides of the picture across a continuous cut`);
    if (m.facingFlipsAtCuts > L.facingFlipsAtCuts) lines.push(`- metric facingFlipsAtCuts is ${m.facingFlipsAtCuts} (must be 0): an actor faces the other way across a continuous cut; turn them inside a shot instead`);
  }
  // staging advice is listed after the problems, as advice
  for (const w of staging.slice(0, 10)) lines.push(`- advice ${w.path} [${w.code}]: ${w.message}`);
  if (!lines.length) return "";
  return [`Fix these problems and reply with the whole corrected \`\`\`${TIMELINE_FORMAT} block (exactly one block, format v1, nothing else):`, ...lines].join("\n");
}
