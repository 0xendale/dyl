// @vitest-environment node
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SCENARIOS, cutsOf, type FilmTimeline } from "@dyl/timeline";
import { SHEETS, type FilmArt } from "../src/lib/film-art";
import { FILM_STYLES } from "../src/lib/look";
import { drawTimelineFrame } from "../src/lib/timeline-render";
import type { Ctx2D } from "../src/lib/workspace-video";

// Every canvas call the timeline renderer makes, hashed per scenario, style and art, at seven moments of each film.
// A refactor of the character drawing must leave these unchanged; an intended visual change regenerates them with
// DYL_UPDATE_DRAWINGS=1 (review the diff of what changed and why).
const FILE = fileURLToPath(new URL("./drawing-baseline.json", import.meta.url));
function drawLog(film: FilmTimeline, style: (typeof FILM_STYLES)[number], art: FilmArt | undefined): string {
  const hash = createHash("sha256");
  const num = (a: unknown) => (typeof a === "number" ? a.toFixed(2) : typeof a === "string" ? a : "·");
  const target: Record<string, unknown> = {};
  const ctx = new Proxy(target, {
    get(t, key: string) {
      if (key in t) return t[key];
      if (key === "measureText") return (s: string) => ({ width: s.length * 10 });
      if (key === "createLinearGradient" || key === "createRadialGradient" || key === "createPattern") return (...a: unknown[]) => (hash.update(`${key}(${a.map(num)})`), { addColorStop: (o: number, c: string) => hash.update(`stop(${num(o)},${c})`) });
      return (...a: unknown[]) => void hash.update(`${key}(${a.map(num)})`);
    },
    set(t, key: string, value) {
      t[key] = value;
      hash.update(`${key}=${num(value)}`);
      return true;
    },
  }) as unknown as Ctx2D;
  const { duration } = cutsOf(film);
  for (let i = 0; i < 7; i++) drawTimelineFrame(ctx, film, (duration * (i + 0.5)) / 7, { width: 1280, height: 720, look: { style, palette: "auto" }, ...(art ? { art } : {}) });
  return hash.digest("hex").slice(0, 16);
}
const image = { naturalWidth: 100, naturalHeight: 90 } as HTMLImageElement;
const painted: FilmArt = { plates: new Map(), pictures: new Map(), sheets: new Map(Object.entries(SHEETS).map(([k, spec]) => [k, { spec, image, front: image, back: image, frontTorso: image, backTorso: image }])) };
const sheetKey = Object.keys(SHEETS)[0]!;
const snapshot = () =>
  Object.fromEntries(SCENARIOS.flatMap(({ key, film }) => {
    const withArt: FilmTimeline = { ...film, characters: film.characters.map((c) => ({ ...c, art: sheetKey })) };
    return FILM_STYLES.flatMap((style) => [[`${key}/${style}`, drawLog(film, style, undefined)], [`${key}/${style}/painted`, drawLog(withArt, style, painted)]]);
  }));

describe("drawing baseline", () => {
  it("draws every scenario, style and art exactly as recorded", () => {
    const now = snapshot();
    if (process.env.DYL_UPDATE_DRAWINGS === "1" || !existsSync(FILE)) writeFileSync(FILE, `${JSON.stringify(now, null, 1)}\n`);
    expect(now).toEqual(JSON.parse(readFileSync(FILE, "utf8")));
  });
});
