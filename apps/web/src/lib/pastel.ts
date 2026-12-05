// The pastel style: the watercolor scene (watercolor.ts: the same set, props and figures, in the same order) drawn
// with p5.brush instead of Canvas2D washes: flat shapes with a pencil edge and charcoal lines, then a sheet of pastel
// strokes over the whole picture. p5.brush paints with WebGL2 on its own canvas; each flush lays what it has painted onto the
// frame. Heads and faces stay with the shared face code.
// Without WebGL2 (an old browser, the node tests) the frame is painted with the watercolor marks instead.
import * as p5brush from "../vendor/p5.brush/brush.esm.js";
import { WATERCOLOR_MARKS, mix, type Brushwork, type Pt } from "./watercolor";
import type { Ctx2D } from "./workspace-video";

export type BrushApi = Pick<typeof p5brush, "load" | "clear" | "render" | "push" | "pop" | "translate" | "seed" | "noiseSeed" | "scaleBrushes" | "set" | "noStroke" | "wash" | "noWash" | "mass" | "noMass" | "spline" | "polygon">;
type Image = OffscreenCanvas | HTMLCanvasElement;

// brush sizes were judged at a 540-pixel short side; 2.3 px of charcoal per unit of weight at scale 1
const SCALE_AT_540 = 1.6, CHARCOAL_PX = 2.3;
// a stroke wider than this (px) is laid as a shape with a pencil edge, not as one charcoal line
const SHAPE_PX = 10;
// the pastel sheet boils (is redrawn differently) this many times a second, from this many drawings
export const GRAIN_BOIL = { perSecond: 4, drawings: 3 } as const;

// The marks of one frame of size w×h. `b` is p5.brush (a recording fake in tests), `surface` the WebGL2 canvas it
// draws on and `clearSurface` empties it to transparent.
export function pastelMarks(b: BrushApi, surface: Image, clearSurface: () => void, w: number, h: number): Brushwork {
  const scale = (SCALE_AT_540 * Math.min(w, h)) / 540;
  // the frame's own transform (a small prop is drawn rotated) maps the marks to the screen
  const screen = (ctx: Ctx2D, pts: readonly Pt[]): Pt[] => {
    const m = ctx.getTransform();
    return pts.map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
  };
  const unit = (ctx: Ctx2D) => { const m = ctx.getTransform(); return Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)); };
  const shape = (P: readonly Pt[], fill: string, opacity: number) => {
    b.noStroke();
    b.wash(fill, Math.round(255 * Math.min(1, opacity)));
    b.polygon(P);
    b.noWash();
    b.set("2B", mix(fill, "#000000", 0.5), 2);
    b.polygon(P);
    b.noStroke();
  };
  return {
    wash(ctx, _rng, pts, fill, a) {
      shape(screen(ctx, pts), fill, a * 1.6);
    },
    stroke(ctx, s, am = 1) {
      if (s.pts.length < 2) return;
      const width = (s.ws.reduce((t, x) => t + x, 0) / s.ws.length) * unit(ctx);
      if (width > SHAPE_PX) {
        const side = (sign: number) => s.pts.map(([x, y], i) => [x + (sign * s.nx[i]! * s.ws[i]!) / 2, y + (sign * s.ny[i]! * s.ws[i]!) / 2] as Pt);
        shape(screen(ctx, [...side(1), ...side(-1).reverse()]), s.col, s.a * am * 1.1);
        return;
      }
      b.set(s.a * am < 0.45 ? "HB" : "charcoal", s.col, Math.max(0.3, width / (CHARCOAL_PX * scale)));
      b.spline(screen(ctx, s.pts), 0.5);
      b.noStroke();
    },
    flush(ctx) {
      b.render();
      lay(ctx, surface, "source-over", 1);
      clearSurface();
    },
  };
}

// Lays a whole-frame image over the frame, untransformed.
function lay(ctx: Ctx2D, image: Image, op: GlobalCompositeOperation, alpha: number) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = op;
  ctx.globalAlpha *= alpha;
  ctx.drawImage(image, 0, 0);
  ctx.restore();
}

// The pastel sheet: two passes of p5.brush pastel massing, dark and light, across the whole frame. Too slow to draw
// every frame, so it is drawn once per frame size and drawing, then reused.
function drawGrain(b: BrushApi, w: number, h: number, drawing: number) {
  b.seed(9001 + drawing);
  b.noiseSeed(9001 + drawing);
  b.noStroke();
  const page: Pt[] = [[-w * 0.05, -h * 0.05], [w * 1.05, -h * 0.05], [w * 1.05, h * 1.05], [-w * 0.05, h * 1.05]];
  b.mass("pastel", "#3a2c20", { precision: 0.45, strength: 0.6, gradient: 0.35 });
  b.polygon(page);
  b.mass("pastel", "#f6eedc", { precision: 0.4, strength: 0.15 });
  b.polygon(page);
  b.noMass();
}

// One WebGL2 surface for p5.brush, made on first use and remade when the frame size changes, with its pastel sheets.
type Surface = { canvas: OffscreenCanvas; gl: WebGL2RenderingContext; scale: number; grain: (OffscreenCanvas | undefined)[] };
let surface: Surface | null | undefined;
function surfaceFor(w: number, h: number): Surface | null {
  if (surface === null) return null;
  if (surface && surface.canvas.width === w && surface.canvas.height === h) return surface;
  if (typeof OffscreenCanvas === "undefined") return (surface = null);
  const canvas = new OffscreenCanvas(w, h);
  try {
    p5brush.load(canvas);
  } catch {
    return (surface = null);
  }
  const gl = canvas.getContext("webgl2");
  if (!gl) return (surface = null);
  surface = { canvas, gl, scale: surface?.scale ?? 1, grain: [] };
  return surface;
}

// Paints one pastel frame at film time `time` with `draw` (the watercolor scene with these marks).
export function withPastelMarks(ctx: Ctx2D, w: number, h: number, seed: number, time: number, draw: (marks: Brushwork) => void): void {
  const s = surfaceFor(w, h);
  if (!s) return draw(WATERCOLOR_MARKS);
  // p5.brush's own clear leaves white at zero alpha, which a premultiplied canvas adds as white: clear it ourselves
  const clearSurface = () => {
    p5brush.clear();
    s.gl.clearColor(0, 0, 0, 0);
    s.gl.clear(s.gl.COLOR_BUFFER_BIT);
  };
  const scale = (SCALE_AT_540 * Math.min(w, h)) / 540;
  // scaleBrushes multiplies every brush's size, so bring it from the last frame's scale to this one's
  if (s.scale !== scale) {
    p5brush.scaleBrushes(scale / s.scale);
    s.scale = scale;
  }
  const drawing = Math.floor(Math.max(0, time) * GRAIN_BOIL.perSecond) % GRAIN_BOIL.drawings;
  let grain = s.grain[drawing];
  p5brush.push();
  p5brush.translate(-w / 2, -h / 2);
  try {
    if (!grain) {
      clearSurface();
      drawGrain(p5brush, w, h, drawing);
      p5brush.render();
      grain = new OffscreenCanvas(w, h);
      grain.getContext("2d")?.drawImage(s.canvas, 0, 0);
      s.grain[drawing] = grain;
    }
    clearSurface();
    p5brush.seed(seed);
    p5brush.noiseSeed(seed);
    draw(pastelMarks(p5brush, s.canvas, clearSurface, w, h));
  } finally {
    p5brush.pop();
  }
  lay(ctx, grain, "soft-light", 0.6);
}
