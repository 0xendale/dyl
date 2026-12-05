import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { measureFilm, SCENARIOS } from "../src";

// The recorded baseline: each scenario's metrics when the suite was last accepted. A change that makes any metric
// worse than its baseline (beyond a small tolerance) fails, so motion quality can only ratchet up. Regenerate with
// DYL_UPDATE_BASELINE=1 after an intended change, and review the diff.
const FILE = fileURLToPath(new URL("./baseline.json", import.meta.url));
const r = (x: number) => Math.round(x * 1e5) / 1e5;
const snapshot = () =>
  Object.fromEntries(SCENARIOS.map(({ key, film }) => {
    const m = measureFilm(film);
    return [key, { footSlide: r(m.footSlide.maxPerPlant), adjustSlide: r(m.adjustSlide.maxPerPlant), contactGap: r(m.contactGap.max), contactGapPx: r(m.contactGapPx.max), cutJump: r(m.cutJump.max), jerk: r(m.jerk.max), footstepSync: r(m.footstepSync.maxOffset), cadencePeak: r(m.cadence.peak), cadenceSpread: r(m.cadence.spread), screenOrderBreaks: m.screenOrderBreaks, facingFlipsAtCuts: m.facingFlipsAtCuts }];
  }));

describe("metrics baseline", () => {
  it("no scenario metric is worse than its recorded baseline", () => {
    const now = snapshot();
    if (process.env.DYL_UPDATE_BASELINE === "1" || !existsSync(FILE)) writeFileSync(FILE, `${JSON.stringify(now, null, 2)}\n`);
    const base = JSON.parse(readFileSync(FILE, "utf8")) as Record<string, Record<string, number>>;
    for (const [key, metrics] of Object.entries(now)) {
      expect(base[key], `baseline has no entry for ${key}`).toBeDefined();
      for (const [name, value] of Object.entries(metrics)) expect(value, `${key}.${name}`).toBeLessThanOrEqual((base[key]![name] ?? 0) * 1.05 + 1e-4);
    }
  });
});
