// @vitest-environment node
import { describe, expect, it } from "vitest";
import { SCENARIOS, solveScene } from "@dyl/timeline";
import { pastelMarks, type BrushApi } from "../src/lib/pastel";
import { drawWatercolorScene, type Stroke } from "../src/lib/watercolor";
import type { Ctx2D } from "../src/lib/workspace-video";

// p5.brush needs WebGL2, so these record what the pastel marks ask of it and of the frame.
function recorder() {
  const calls: string[] = [];
  const b = new Proxy({}, { get: (_, key: string) => (...a: unknown[]) => void calls.push(`${key}(${a.map((x) => (Array.isArray(x) ? `${x.length}pts` : typeof x === "number" ? x.toFixed(2) : typeof x === "object" ? "{}" : String(x))).join(",")})`) }) as BrushApi;
  let m = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const ctx = {
    getTransform: () => m,
    setTransform: (a: number, b2: number, c: number, d: number, e: number, f: number) => { m = { a, b: b2, c, d, e, f }; calls.push("ctx.setTransform"); },
    translate: (x: number, y: number) => { m = { ...m, e: m.e + x, f: m.f + y }; },
    save: () => calls.push("ctx.save"),
    restore: () => calls.push("ctx.restore"),
    drawImage: () => calls.push("ctx.drawImage"),
  } as unknown as Ctx2D;
  return { b, ctx, calls };
}
const stroke = (w: number, a = 0.9): Stroke => ({ pts: [[0, 0], [50, 0], [100, 0]], ws: [w, w, w], nx: [0, 0, 0], ny: [1, 1, 1], col: "#336699", a, rib: 0.6, br: [] });

describe("pastel marks", () => {
  it("lays a wash as a flat shape with a pencil edge", () => {
    const { b, ctx, calls } = recorder();
    const marks = pastelMarks(b, {} as OffscreenCanvas, () => calls.push("clear"), 1280, 720);
    marks.wash(ctx, Math.random, [[0, 0], [4, 0], [4, 3]], "#88aacc", 0.5, 2);
    expect(calls).toEqual(["noStroke()", "wash(#88aacc,204.00)", "polygon(3pts)", "noWash()", "set(2B,#445566,2.00)", "polygon(3pts)", "noStroke()"]);
  });

  it("draws thin strokes as charcoal lines and wide ones as edged shapes", () => {
    const { b, ctx, calls } = recorder();
    const marks = pastelMarks(b, {} as OffscreenCanvas, () => {}, 1280, 720);
    marks.stroke(ctx, stroke(4));
    expect(calls[0]).toMatch(/^set\(charcoal,#336699,/);
    expect(calls[1]).toBe("spline(3pts,0.50)");
    calls.length = 0;
    marks.stroke(ctx, stroke(4, 0.3));
    expect(calls[0]).toMatch(/^set\(HB,/);
    calls.length = 0;
    marks.stroke(ctx, stroke(40));
    expect(calls).toContain("polygon(6pts)");
    expect(calls.some((c) => c.startsWith("set(2B,"))).toBe(true);
  });

  it("follows the frame's transform and lays its surface down untransformed", () => {
    const { b, ctx, calls } = recorder();
    let painted: unknown;
    const proxy = new Proxy(b, { get: (t, k: string) => (k === "spline" ? (p: unknown) => (painted = p) : (t as Record<string, unknown>)[k]) }) as BrushApi;
    const marks = pastelMarks(proxy, {} as OffscreenCanvas, () => calls.push("clear"), 1280, 720);
    ctx.translate(100, 50);
    marks.stroke(ctx, stroke(4));
    expect(painted).toEqual([[100, 50], [150, 50], [200, 50]]);
    calls.length = 0;
    marks.flush(ctx);
    expect(calls).toEqual(["render()", "ctx.save", "ctx.setTransform", "ctx.drawImage", "ctx.restore", "clear"]);
  });

  it("flushes before the frame paints a figure's head and hands", () => {
    const { film } = SCENARIOS[0]!;
    const order: string[] = [];
    const ctx = new Proxy({}, {
      get: (_, k: string) => (k === "createRadialGradient" || k === "createLinearGradient" ? () => ({ addColorStop() {} }) : () => void ((k === "ellipse" || k === "arc") && order.push("ctx"))),
      set: () => true,
    }) as unknown as Ctx2D;
    const marks = { wash: () => void order.push("mark"), stroke: () => void order.push("mark"), flush: () => void order.push("flush") };
    const scene = film.scenes[0]!, frame = solveScene(film, scene.id, 1);
    const view = { w: 640, h: 360, scale: 300, sx: (x: number) => 320 + x * 300, sy: (y: number) => 300 + y * 300 };
    drawWatercolorScene(ctx, view, film, frame, film.sets.find((x) => x.id === scene.set), () => ({ skin: "#e0b090", hair: "#202020", coat: "#335577", trousers: "#222222", outline: "#111111", light: "#ffffff", accent: "#ffcc66" }), marks);
    expect(order).toContain("ctx");
    // no mark is still waiting when the frame itself draws, and none is left at the end
    const unflushed = order.reduce((pending, e) => (e === "mark" ? true : e === "flush" ? false : (expect(pending).toBe(false), pending)), false);
    expect(unflushed).toBe(false);
  });
});
