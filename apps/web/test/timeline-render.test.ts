// @vitest-environment node
import { describe, expect, it } from "vitest";
import { FilmTimeline, RIG, SCENARIOS, cameraAt, cutAt, measureFilm, solveScene } from "@dyl/timeline";
import { drawPuppet } from "../src/lib/puppet";
import { SHEETS } from "../src/lib/film-art";
import { drawTimelineFrame, measureFilmInSteps } from "../src/lib/timeline-render";
import type { Ctx2D } from "../src/lib/workspace-video";

// A 2D context that logs every call and property set.
function recorder() {
  const log: string[] = [];
  const num = (a: unknown) => (typeof a === "number" ? a.toFixed(3) : typeof a === "string" ? a : "[object]");
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (key === "measureText") return (s: string) => ({ width: s.length * 10 });
      if (key === "createLinearGradient" || key === "createRadialGradient") return () => ({ addColorStop: () => undefined });
      return (...args: unknown[]) => void log.push(`${key}(${args.map(num).join(",")})`);
    },
    set(target, key: string, value) {
      target[key] = value;
      log.push(`${key}=${num(value)}`);
      return true;
    },
  }) as unknown as Ctx2D;
  return { ctx, log };
}
const film = SCENARIOS.find((s) => s.key === "rain-reversal")!.film;
const W = 1280, H = 720;

describe("drawTimelineFrame cast", () => {
  it("gives watercolor the same open versus closed eye cue as cel", () => {
    const at = (doBlink: boolean, style: "cel-cartoon" | "watercolor") => {
      const f = FilmTimeline.parse({
        format: "dyl-film-timeline", version: 1, title: "Blink",
        characters: [{ id: "actor", name: "Actor" }],
        props: [], sets: [{ id: "room", interior: true, span: [-2, 2], light: { key: "right", warmth: 0.1, level: 0.85 } }],
        scenes: [{
          id: "scene", set: "room", duration: 4, cast: [{ actor: "actor", x: 0, facing: 1 }], props: [],
          events: doBlink ? [{ do: "look", actor: "actor", at: 1, target: { point: [1, -0.25] } }] : [],
        }],
        shots: [{ id: "shot", scene: "scene", from: 0, to: 4, framing: "close", subject: { actor: "actor" } }],
      });
      const r = recorder();
      drawTimelineFrame(r.ctx, f, 1.08, { width: W, height: H, look: { style, palette: "auto" } });
      const { cut, sceneTime } = cutAt(f, 1.08);
      const radius = RIG.headR * H / cameraAt(f, cut.shot, sceneTime, W / H).height;
      const eye = r.log.filter((entry) => entry.startsWith("ellipse("))
        .map((entry) => entry.slice(8).split(",").map(Number))
        .find(([x, y, rx]) => x! > 0 && y! < 0 && Math.abs(rx! - radius * 0.115) < 0.001);
      expect(eye).toBeDefined();
      return eye![3]!;
    };
    for (const style of ["cel-cartoon", "watercolor"] as const) {
      expect(at(false, style)).toBeGreaterThan(at(true, style) * 4);
    }
  });

  it("gives two procedural characters different coats, also when one is over the shoulder", () => {
    const r = recorder();
    drawTimelineFrame(r.ctx, film, 0.5, { width: W, height: H });
    // identity coats do not follow the mood palette, so a character keeps its coat when the weather changes
    expect(r.log).toContain("fillStyle=#9b4a3c");
    expect(r.log).toContain("fillStyle=#4d6f96");
  });

  it("draws the over-the-shoulder actor turned to the subject, beside the subject's face, inside the frame", () => {
    const r = recorder();
    drawTimelineFrame(r.ctx, film, 0.5, { width: W, height: H });
    const { cut, sceneTime } = cutAt(film, 0.5);
    const cam = cameraAt(film, cut.shot, sceneTime, W / H);
    expect(cam.ots?.actor).toBe("tom");
    const scale = H / cam.height;
    const ana = solveScene(film, cut.shot.scene, sceneTime).actors.find((a) => a.actor === "ana")!;
    const faceX = (ana.head[0] - cam.cx) * scale + W / 2;
    // the foreground is the last actor placed: a translate followed by its mirror
    const at = Math.max(...r.log.map((l, i) => (/^scale\(-?1\.000,1\.000\)$/.test(l) && r.log[i - 1]?.startsWith("translate(") ? i : -1)));
    const [x, y] = r.log[at - 1]!.slice("translate(".length, -1).split(",").map(Number);
    expect(r.log[at]).toBe(`scale(${(-cam.ots!.side).toFixed(3)},1.000)`);
    const k = scale * 1.2;
    expect(Math.abs(x! - faceX)).toBeGreaterThan(RIG.headR * scale * 1.5 + 0.06 * k);
    expect(x!).toBeGreaterThan(0);
    expect(x!).toBeLessThan(W);
    // its head is inside the frame
    expect(y! + RIG.headY * k).toBeGreaterThan(0);
    expect(y! + RIG.headY * k).toBeLessThan(H);
  });
});

describe("drawPuppet", () => {
  const colors = { skin: "#fff", hair: "#000", coat: "#333", trousers: "#222", outline: "#111", light: "#eee", accent: "#c00" };
  const pose = solveScene(film, "sc8", 1).actors[0]!.pose;
  const sheet = SHEETS.traveler!;
  it("drops the shoulder for a character authored with art even when its sheet is missing", () => {
    const draw = (painted: boolean) => {
      const r = recorder();
      drawPuppet(r.ctx, 400, { ...pose, sit: false, hold: null }, colors, "cel-cartoon", 1, undefined, painted, false);
      return r.log;
    };
    expect(draw(true)).not.toEqual(draw(false));
  });
  it("acts with a painted face: brows, gaze and smile repaint parts of the sheet", () => {
    const draw = (face: { brow: number; smile: number }, gazeX: number) => {
      const r = recorder();
      drawPuppet(r.ctx, 400, { ...pose, sit: false, hold: null, mouth: 0, gazeX, gazeY: 0, face: { lid: 0, jaw: 0, ...face } }, colors, "cel-cartoon", 1, { image: {} as CanvasImageSource, sheet });
      return r.log.filter((l) => l.startsWith("drawImage("));
    };
    const rest = draw({ brow: 0, smile: 0 }, 0.3).length;
    expect(draw({ brow: 0.8, smile: 0 }, 0.3).length).toBe(rest + sheet.brows.length);
    expect(draw({ brow: 0, smile: 0 }, -0.8).length).toBe(rest + sheet.irises.length);
  });
});

describe("turns", () => {
  // walk-and-return turns its one actor at 3.0 s (TURN_SECONDS 0.24)
  const turning = (() => {
    const f = structuredClone(SCENARIOS.find((s) => s.key === "walk-and-return")!.film) as FilmTimeline;
    (f.characters[0] as { art?: string }).art = "traveler";
    return f;
  })();
  const draw = (t: number, front: boolean) => {
    const r = recorder();
    const sheet = { spec: SHEETS.traveler!, image: {} as CanvasImageSource, ...(front ? { front: { naturalWidth: 100, naturalHeight: 90 } as HTMLImageElement } : {}) };
    drawTimelineFrame(r.ctx, turning, t, { width: W, height: H, art: { plates: new Map(), sheets: new Map([["traveler", sheet]]), pictures: new Map() } });
    return r.log;
  };
  it("draws a character with a front view facing the camera mid-turn, and only then", () => {
    expect(draw(3.12, true)).not.toEqual(draw(3.12, false));
    expect(draw(2.9, true)).toEqual(draw(2.9, false));
  });
  it("keeps the feet planted through a turn: the body flips, the feet do not slide", () => {
    const at = (t: number) => solveScene(turning, turning.scenes[0]!.id, t).actors[0]!;
    expect(Math.abs(at(3.12).facing)).toBe(1);
    const xs = (t: number) => [at(t).feet.front[0], at(t).feet.back[0]].sort((p, q) => p - q);
    const [a, b] = [xs(2.99), xs(3.25)];
    expect(Math.max(Math.abs(a[0]! - b[0]!), Math.abs(a[1]! - b[1]!))).toBeLessThan(0.005);
  });
});

describe("through a doorway", () => {
  // max opens the door at 1 s and goes in at 2 s (THROUGH_SECONDS 1.2)
  const going = (() => {
    const f = structuredClone(SCENARIOS.find((s) => s.key === "open-door")!.film) as any;
    f.characters[0].art = "traveler";
    f.scenes[0].events = [{ do: "open", actor: "max", prop: "door1", at: 1 }, { do: "through", actor: "max", prop: "door1", at: 2, way: "in" }];
    return f as FilmTimeline;
  })();
  const draw = (t: number, back: boolean) => {
    const r = recorder();
    const sheet = { spec: SHEETS.traveler!, image: {} as CanvasImageSource, ...(back ? { back: { naturalWidth: 100, naturalHeight: 90 } as HTMLImageElement } : {}) };
    drawTimelineFrame(r.ctx, going, t, { width: W, height: H, art: { plates: new Map(), sheets: new Map([["traveler", sheet]]), pictures: new Map() } });
    return r.log;
  };
  it("shows the back going in, seen only through the opening once past the wall, and nothing once inside", () => {
    expect(draw(2.9, true)).not.toEqual(draw(2.9, false));
    expect(draw(1.5, true)).toEqual(draw(1.5, false));
    expect(draw(2.9, true)).toContain("clip()");
    expect(draw(2.3, true)).not.toContain("clip()");
    // the in-between: the profile narrows on the first step in (its scale is below 1 across, full height)
    const narrowed = draw(2.1, true).find((l) => /^scale\(-?0\.[0-9]+,1\.000\)$/.test(l));
    expect(narrowed).toBeDefined();
    expect(draw(1.5, true).some((l) => /^scale\(-?0\.[0-9]+,1\.000\)$/.test(l))).toBe(false);
    const inside = draw(3.4, true), noActor = (() => {
      const r = recorder();
      drawTimelineFrame(r.ctx, { ...going, scenes: [{ ...going.scenes[0]!, cast: [] , events: [] }] } as FilmTimeline, 3.4, { width: W, height: H });
      return r.log;
    })();
    expect(inside.filter((l) => l.startsWith("drawImage(")).length).toBe(noActor.filter((l) => l.startsWith("drawImage(")).length);
  });
});

describe("front and back views stepping", () => {
  it("swing one arm with the opposite leg, and keep both at the sides standing", async () => {
    const { drawPuppetFront } = await import("../src/lib/puppet");
    const hands = (stride: number) => {
      const r = recorder();
      const pose = { x: 0, y: 0, lean: 0, headTilt: 0, gazeX: 0, gazeY: 0, blink: 1, mouth: 0, armBack: [0, 0], armFront: [0, 0], legBack: [0, 0], legFront: [0, 0], sit: false, hold: null } as any;
      drawPuppetFront(r.ctx, 1000, pose, {} as any, SHEETS.traveler!, {} as CanvasImageSource, { naturalWidth: 100, naturalHeight: 90 } as HTMLImageElement, "back", stride);
      return r.log.filter((l) => l.startsWith("arc(")).map((l) => l.slice(4).split(",").slice(0, 2).map(Number));
    };
    const [left, right] = hands(0.5), [l0, r0] = hands(0);
    expect(l0![1]).toBe(r0![1]);
    expect(right![1]).toBeLessThan(r0![1]! - 10); // the right arm swings while the left leg steps
    expect(left).toEqual(l0);
  });
  it("follow a raised hand (over the body, seen from the front) and leave a resting one at the side", async () => {
    const { drawPuppetFront } = await import("../src/lib/puppet");
    const draw = (reach: ([number, number] | null)[]) => {
      const r = recorder();
      const pose = { x: 0, y: 0, lean: 0, headTilt: 0, gazeX: 0, gazeY: 0, blink: 1, mouth: 0, armBack: [0, 0], armFront: [0, 0], legBack: [0, 0], legFront: [0, 0], sit: false, hold: null } as any;
      drawPuppetFront(r.ctx, 1000, pose, {} as any, SHEETS.traveler!, {} as CanvasImageSource, { naturalWidth: 100, naturalHeight: 90 } as HTMLImageElement, "front", 0, undefined, reach);
      return r.log;
    };
    const arcs = (log: string[]) => log.filter((l) => l.startsWith("arc(")).map((l) => l.slice(4).split(",").slice(0, 2).map(Number));
    expect(arcs(draw([[-0.05, -0.124], [0.05, -0.126]]))).toEqual(arcs(draw([])));
    const raised = draw([null, [0.02, -0.22]]);
    expect(arcs(raised)[1]).toEqual([20, -220]);
    // the raised arm comes after the torso picture
    expect(raised.findIndex((l) => l.startsWith("arc(20.000"))).toBeGreaterThan(raised.findIndex((l) => l.startsWith("drawImage(")));
  });
  it("paints the back of the garment from its own picture when there is one", async () => {
    const { drawPuppetFront } = await import("../src/lib/puppet");
    const images = (torso?: CanvasImageSource) => {
      const r = recorder();
      const pose = { x: 0, y: 0, lean: 0, headTilt: 0, gazeX: 0, gazeY: 0, blink: 1, mouth: 0, armBack: [0, 0], armFront: [0, 0], legBack: [0, 0], legFront: [0, 0], sit: false, hold: null } as any;
      drawPuppetFront(r.ctx, 1000, pose, {} as any, SHEETS.traveler!, {} as CanvasImageSource, { naturalWidth: 100, naturalHeight: 90 } as HTMLImageElement, "back", 0, torso);
      return r.log.filter((l) => l.startsWith("drawImage(")).map((l) => l.split(",").length);
    };
    expect(images()).toEqual([9, 5]); // a crop of the profile sheet, then the head
    expect(images({} as CanvasImageSource)).toEqual([5, 5]);
  });
});

describe("painted doorways", () => {
  // a door hung in a doorway painted on the plate is drawn as its panel only; elsewhere it also gets a frame and light
  const doorFilm = (size: [number, number]) => {
    const f = structuredClone(SCENARIOS.find((s) => s.key === "open-door")!.film) as FilmTimeline;
    (f.sets[0] as { plate?: string }).plate = "doorway-street";
    (f.props[0] as { size?: [number, number] }).size = size;
    return f;
  };
  const fills = (f: FilmTimeline) => {
    const r = recorder();
    drawTimelineFrame(r.ctx, f, 0.5, { width: W, height: H });
    return r.log.filter((l) => l.startsWith("fillRect(")).length;
  };
  it("skips the frame only when the door matches the plate's doorway", () => {
    expect(fills(doorFilm([0.15, 0.37]))).toBe(fills(doorFilm([0.13, 0.37])) - 2);
  });
});

describe("measureFilmInSteps", () => {
  it("matches measureFilm and reports progress per scene", async () => {
    const seen: number[] = [];
    const m = await measureFilmInSteps(film, (done) => seen.push(done));
    expect(seen).toEqual([0, 1]);
    const whole = measureFilm(film, 30);
    expect({ ...m, issues: [] }).toEqual({ ...whole, issues: [] });
  });
  it("combines scenes: maxima stay maxima and counts add up", async () => {
    const two: FilmTimeline = { ...film, scenes: [film.scenes[0]!, { ...film.scenes[0]!, id: "sc9" }], shots: [...film.shots, { ...film.shots[0]!, id: "x1", scene: "sc9" }] };
    const m = await measureFilmInSteps(two);
    const one = measureFilm(film, 30);
    expect(m.frames).toBe(one.frames * 2);
    expect(m.footSlide.maxPerPlant).toBe(one.footSlide.maxPerPlant);
  });
});

describe("watercolor", () => {
  const look = { style: "watercolor", palette: "auto" } as const;
  it("paints the same frame every time for the same film time", () => {
    const a = recorder(), b = recorder();
    drawTimelineFrame(a.ctx, film, 3.2, { width: W, height: H, look });
    drawTimelineFrame(b.ctx, film, 3.2, { width: W, height: H, look });
    expect(a.log.length).toBeGreaterThan(100);
    expect(a.log).toEqual(b.log);
  });

  it("paints each head where the solver puts it", () => {
    const door = SCENARIOS.find((s) => s.key === "open-door")!.film;
    for (const t of [0.5, 2.5]) {
      const r = recorder();
      drawTimelineFrame(r.ctx, door, t, { width: W, height: H, look });
      const { cut, sceneTime } = cutAt(door, t);
      const cam = cameraAt(door, cut.shot, sceneTime, W / H), scale = H / cam.height;
      const heads = r.log.filter((l) => l.startsWith("ellipse(")).map((l) => l.slice(8, -1).split(",").map(Number));
      for (const a of solveScene(door, cut.shot.scene, sceneTime).actors) {
        const x = (a.head[0] - cam.cx) * scale + W / 2, y = (a.head[1] - cam.cy) * scale + H / 2;
        // the solver's head point leaves out the tilt on the neck that every style draws: within a third of the head
        const near = Math.min(...heads.map(([hx, hy]) => Math.hypot(hx! - x, hy! - y)));
        expect(near).toBeLessThan(RIG.headR * scale * 0.35);
      }
    }
  });
});
