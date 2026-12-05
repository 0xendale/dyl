// The watercolor style: the same solved frame as every other style (who stands where, in what pose, what the camera
// sees), painted as translucent brush strokes and washes on warm paper. Nothing here moves anything; it only paints.
//
// The stroke model (a ribbon of varying width at partial opacity with dry-brush bristle tracks) is adapted from the
// Lemo-Opuscar watercolor engine (github.com/lemomo-ai/lemo-opuscar, styles/watercolor/demo/engine.js):
//   Copyright (c) 2026 SecondFirst Pty Ltd, trading as LemoLab. MIT License.
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
//   documentation files (the "Software"), to deal in the Software without restriction, including without limitation
//   the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
//   permit persons to whom the Software is furnished to do so, subject to the following conditions: The above
//   copyright notice and this permission notice shall be included in all copies or substantial portions of the
//   Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
//   LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
//   SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
//   CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
//   IN THE SOFTWARE.

import { FURNITURE, RIG, doorGeometry, shoulderDrop, skeleton, type ActorFrame, type FilmSet, type FilmTimeline, type PropFrame, type SceneFrame } from "@dyl/timeline";
import { drawFace } from "./face-acting";
import type { PuppetColors } from "./puppet";
import type { Ctx2D } from "./workspace-video";

export type Pt = readonly [number, number];
export type WashView = { readonly w: number; readonly h: number; readonly scale: number; readonly sx: (x: number) => number; readonly sy: (y: number) => number };
export type Rng = () => number;

export const PAPER = "#f1e9da";
const INK = "#2b2520", LIGHT = "#f3cb7c";

const mulberry = (seed: number): Rng => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const seedOf = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7);
const hash = (n: number) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const vnoise = (x: number) => { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return hash(i) + (hash(i + 1) - hash(i)) * u; };
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
export const mix = (a: string, b: string, t: number) => { const A = rgb(a), B = rgb(b), k = Math.max(0, Math.min(1, t)); return `#${A.map((v, i) => Math.round(v + (B[i]! - v) * k).toString(16).padStart(2, "0")).join("")}`; };
const rgba = (h: string, a: number) => { const [r, g, b] = rgb(h.length === 7 ? h : "#000000"); return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a)).toFixed(3)})`; };

// ---- strokes and washes ---------------------------------------------------------------------------------------------
export type Stroke = { readonly pts: readonly Pt[]; readonly ws: readonly number[]; readonly nx: readonly number[]; readonly ny: readonly number[]; readonly col: string; readonly a: number; readonly rib: number; readonly br: readonly { off: number; bw: number; a: number; end: number; dash: number[] }[] };
// a brush stroke along `pts` (screen px) of base width `w`: "even" keeps its width, "tip" tapers to a point
function mk(rng: Rng, pts: readonly Pt[], w: number, col: string, o: { prof?: "even" | "tip" | "brush"; nb?: number; a?: number } = {}): Stroke {
  const n = pts.length, seed = rng() * 1000, prof = o.prof ?? "brush", ws: number[] = [], nx: number[] = [], ny: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = i / Math.max(1, n - 1);
    const f = prof === "even" ? Math.min(1, s / 0.06 + 0.35) * Math.min(1, (1 - s) / 0.08 + 0.4) : prof === "tip" ? Math.pow(1 - s * 0.92, 0.85) * Math.min(1, s / 0.05 + 0.6) : Math.min(1, s / 0.1 + 0.3) * Math.pow(1 - s * 0.85, 0.6);
    ws.push(Math.max(0.5, w * f * (1 + 0.18 * (vnoise(seed + i * 0.9) * 2 - 1))));
    const p = pts[Math.max(0, i - 1)]!, q = pts[Math.min(n - 1, i + 1)]!, dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy) || 1;
    nx.push(-dy / L);
    ny.push(dx / L);
  }
  const nb = o.nb ?? (w >= 6 ? Math.min(7, Math.max(3, Math.round(w / 3.2))) : 0), br = [];
  for (let j = 0; j < nb; j++) {
    const dash: number[] = [];
    for (let k = 0; k < 6; k++) dash.push(k % 2 ? 1 + rng() * (w * 0.5 + 2) : 18 + rng() * 72);
    br.push({ off: -0.46 + rng() * 0.92, bw: Math.max(0.7, (w / nb) * (0.6 + rng() * 0.7)), a: 0.3 + rng() * 0.55, end: 0.72 + rng() * 0.28, dash });
  }
  return { pts, ws, nx, ny, col, a: o.a ?? 0.92, rib: nb ? 0.62 : 0.92, br };
}
function drawS(ctx: Ctx2D, s: Stroke, am = 1) {
  const P = s.pts, n = P.length;
  if (n < 2) return;
  ctx.beginPath();
  for (let i = 0; i < n; i++) { const x = P[i]![0] + s.nx[i]! * s.ws[i]! / 2, y = P[i]![1] + s.ny[i]! * s.ws[i]! / 2; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
  for (let i = n - 1; i >= 0; i--) ctx.lineTo(P[i]![0] - s.nx[i]! * s.ws[i]! / 2, P[i]![1] - s.ny[i]! * s.ws[i]! / 2);
  ctx.closePath();
  ctx.fillStyle = rgba(s.col, s.a * s.rib * am);
  ctx.fill();
  if (!s.br.length) return;
  ctx.lineCap = "round";
  for (const b of s.br) {
    const end = Math.floor((n - 1) * b.end);
    if (end < 1) continue;
    ctx.beginPath();
    for (let i = 0; i <= end; i++) { const x = P[i]![0] + s.nx[i]! * s.ws[i]! * b.off, y = P[i]![1] + s.ny[i]! * s.ws[i]! * b.off; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
    ctx.setLineDash(b.dash);
    ctx.lineWidth = b.bw;
    ctx.strokeStyle = rgba(s.col, s.a * b.a * am);
    ctx.stroke();
  }
  ctx.setLineDash([]);
}
const line = (rng: Rng, a: Pt, b: Pt, w: number, col: string, o: Parameters<typeof mk>[4] = {}, steps = 8): Stroke =>
  mk(rng, Array.from({ length: steps + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps] as Pt), w, col, o);
// a translucent wash: the same polygon three times with jittered vertices, so its edges pool darker where they disagree
function wash(ctx: Ctx2D, rng: Rng, pts: readonly Pt[], fill: string, a: number, jit: number) {
  for (let p = 0; p < 3; p++) {
    ctx.beginPath();
    pts.forEach(([x, y], i) => { const X = x + (rng() - 0.5) * jit, Y = y + (rng() - 0.5) * jit * 1.6; if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); });
    ctx.closePath();
    ctx.fillStyle = rgba(fill, (a / 3) * 1.6);
    ctx.fill();
  }
}
// How the marks are made. Watercolor paints them straight onto the frame; another look (pastel.ts) may draw them on a
// surface of its own, which `flush` lays onto the frame. The scene calls flush before the frame itself paints (heads,
// hands, rain) and before a figure's clip or fade, so everything keeps its order.
export type Brushwork = {
  readonly wash: (ctx: Ctx2D, rng: Rng, pts: readonly Pt[], fill: string, a: number, jit: number) => void;
  readonly stroke: (ctx: Ctx2D, s: Stroke, am?: number) => void;
  readonly flush: (ctx: Ctx2D) => void;
};
export const WATERCOLOR_MARKS: Brushwork = { wash, stroke: drawS, flush: () => {} };
function rect(x0: number, y0: number, x1: number, y1: number, n = 6): Pt[] {
  const P: Pt[] = [];
  for (let i = 0; i < n; i++) P.push([x0 + ((x1 - x0) * i) / n, y0]);
  for (let i = 0; i < n; i++) P.push([x1, y0 + ((y1 - y0) * i) / n]);
  for (let i = 0; i < n; i++) P.push([x1 - ((x1 - x0) * i) / n, y1]);
  for (let i = 0; i < n; i++) P.push([x0, y1 - ((y1 - y0) * i) / n]);
  return P;
}

// ---- paper ----------------------------------------------------------------------------------------------------------
let paperCache: { w: number; h: number; canvas: OffscreenCanvas } | undefined;
function paper(ctx: Ctx2D, w: number, h: number) {
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, w, h);
  if (typeof OffscreenCanvas === "undefined") return;
  if (paperCache?.w !== w || paperCache.h !== h) {
    const canvas = new OffscreenCanvas(w, h), g = canvas.getContext("2d");
    if (!g) return;
    const rng = mulberry(3), S = Math.min(w, h);
    // mottling, then short curved fibres, light and dark
    for (let i = 0; i < 60; i++) {
      const x = rng() * w, y = rng() * h, r = S * (0.05 + rng() * 0.25), dark = rng() < 0.5;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, dark ? `rgba(120,90,60,${(0.05 * rng()).toFixed(3)})` : `rgba(255,255,255,${(0.08 * rng()).toFixed(3)})`);
      gr.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = gr;
      g.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    g.lineCap = "round";
    for (let i = 0; i < (w * h) / 900; i++) {
      const x = rng() * w, y = rng() * h, a = rng() * Math.PI, l = S * (0.006 + rng() * 0.03);
      g.strokeStyle = rng() < 0.5 ? "rgba(90,70,50,.07)" : "rgba(255,255,255,.2)";
      g.lineWidth = 0.6 + rng() * 0.6;
      g.beginPath();
      g.moveTo(x, y);
      g.quadraticCurveTo(x + Math.cos(a + 0.5) * l * 0.5, y + Math.sin(a + 0.5) * l * 0.5, x + Math.cos(a) * l, y + Math.sin(a) * l);
      g.stroke();
    }
    paperCache = { w, h, canvas };
  }
  ctx.drawImage(paperCache.canvas, 0, 0);
}

// ---- the set: washes from what the set says (inside or out, light, weather), placed in set units --------------------
function setColors(set: FilmSet | undefined, frame: SceneFrame) {
  const rig = set?.light ?? { key: "left" as const, warmth: 0, level: 0.8 };
  const warm = Math.max(0, rig.warmth);
  const sky = mix(frame.rain > 0.3 ? "#71849c" : rig.level < 0.45 ? "#56667f" : "#a7bfd2", "#d8ac80", warm * 0.6);
  return { sky, facade: mix(sky, "#9a8f86", 0.45), win: mix(sky, "#3a4458", 0.65), street: mix(sky, "#5b6878", 0.45), sheen: mix(sky, "#ffffff", 0.35), wall: mix("#e3b47a", "#c8ccc4", 1 - warm), floor: mix("#a87650", "#857a70", 1 - warm) };
}
function drawSet(ctx: Ctx2D, v: WashView, set: FilmSet | undefined, frame: SceneFrame, bw: Brushwork) {
  const c = setColors(set, frame), k = v.scale, seed = seedOf(set?.id ?? "set"), jit = Math.max(2, 0.008 * k);
  const [s0, s1] = set?.span ?? [-1.2, 1.2];
  const W = (x0: number, y0: number, x1: number, y1: number): Pt[] => rect(v.sx(x0), v.sy(y0), v.sx(x1), v.sy(y1));
  if (set?.interior) {
    bw.wash(ctx, mulberry(seed), rect(-20, -20, v.w + 20, v.h + 20), c.wall, 0.6, jit * 2);
    bw.wash(ctx, mulberry(seed + 1), W(s0 - 2, -0.13, s1 + 2, 0.02), mix(c.wall, "#6e4a2c", 0.35), 0.45, jit);
    bw.wash(ctx, mulberry(seed + 2), W(s0 - 2, 0, s1 + 2, 1), c.floor, 0.7, jit);
    const rng = mulberry(seed + 3);
    for (let i = 0; i < 14; i++) { const y = rng() * 0.25; bw.stroke(ctx, line(rng, [v.sx(s0 - 1 + rng() * (s1 - s0)), v.sy(y)], [v.sx(s0 + rng() * (s1 - s0 + 1)), v.sy(y)], Math.max(2, 0.01 * k), mix(c.floor, "#000000", 0.2), { prof: "even", a: 0.3 })); }
    // a window onto the weather
    const wx = (s0 + s1) / 2 + 0.35;
    bw.wash(ctx, mulberry(seed + 4), W(wx, -0.42, wx + 0.22, -0.18), frame.rain > 0.3 ? "#5d7088" : "#9fc2dc", 0.8, jit * 0.5);
    for (const [a, b] of [[[wx, -0.42], [wx + 0.22, -0.42]], [[wx, -0.18], [wx + 0.22, -0.18]], [[wx, -0.42], [wx, -0.18]], [[wx + 0.22, -0.42], [wx + 0.22, -0.18]], [[wx + 0.11, -0.42], [wx + 0.11, -0.18]]] as const)
      bw.stroke(ctx, line(rng, [v.sx(a[0]), v.sy(a[1])], [v.sx(b[0]), v.sy(b[1])], Math.max(2, 0.008 * k), "#6e4a2c", { prof: "even", nb: 0 }));
    return;
  }
  bw.wash(ctx, mulberry(seed), rect(-20, -20, v.w + 20, v.h + 20), c.sky, 0.6, jit * 2);
  // a row of house fronts behind the stage, with dark windows (and none where the story has a door)
  const rng = mulberry(seed + 1), doors = frame.props.filter((p) => p.kind === "door").map((p) => p.x);
  for (let x = s0 - 1.2; x < s1 + 1.2; ) {
    const w = 0.35 + rng() * 0.25, top = -0.62 - rng() * 0.22, tone = mix(c.facade, rng() < 0.5 ? "#ffffff" : "#000000", 0.08);
    bw.wash(ctx, mulberry(seed + 10 + Math.round(x * 100)), W(x - 0.01, top, x + w + 0.01, 0.01), tone, 0.62, jit);
    bw.stroke(ctx, line(rng, [v.sx(x), v.sy(top)], [v.sx(x + w), v.sy(top)], Math.max(2, 0.014 * k), mix(c.win, "#000000", 0.2), { prof: "even", a: 0.7 }));
    for (const row of [top + 0.08, top + 0.3]) for (let wx = x + 0.05; wx + 0.08 < x + w - 0.03; wx += 0.13) {
      if (row + 0.11 > -0.3 || doors.some((d) => wx + 0.08 > d - 0.05 && wx < d + 0.2)) continue;
      bw.wash(ctx, mulberry(seed + Math.round(wx * 1000) + Math.round(row * 100)), W(wx, row, wx + 0.08, row + 0.11), c.win, 0.7, jit * 0.5);
    }
    x += w;
  }
  bw.wash(ctx, mulberry(seed + 2), W(s0 - 3, -0.004, s1 + 3, 1.5), c.street, 0.62, jit);
  const r2 = mulberry(seed + 3);
  for (let i = 0; i < 18; i++) { const x = s0 - 1 + r2() * (s1 - s0 + 2), y = 0.02 + r2() * 0.3; bw.stroke(ctx, line(r2, [v.sx(x), v.sy(y)], [v.sx(x + 0.1 + r2() * 0.3), v.sy(y)], Math.max(2, 0.008 * k), c.sheen, { prof: "brush", nb: 2, a: 0.3 + r2() * 0.2 })); }
}

// ---- furniture and props --------------------------------------------------------------------------------------------
const WOOD = "#7d5230";
function drawFurniture(ctx: Ctx2D, v: WashView, film: FilmTimeline, p: PropFrame, frame: SceneFrame, bw: Brushwork) {
  const k = v.scale, rng = mulberry(seedOf(p.prop)), X = (x: number) => v.sx(p.x + x), Y = v.sy, wd = (u: number) => Math.max(1.5, u * k);
  if (p.kind === "door") {
    const { width, height } = doorGeometry(film.props.find((d) => d.id === p.prop));
    bw.wash(ctx, rng, rect(X(0), Y(-height), X(width), Y(0)), LIGHT, 0.9, wd(0.004));
    for (const x of [0, width]) bw.stroke(ctx, line(rng, [X(x), Y(-height - 0.01)], [X(x), Y(0)], wd(0.014), "#3a2f26", { prof: "even", nb: 3 }));
    const pw = width * (1 - 0.8 * p.open);
    bw.wash(ctx, rng, rect(X(0), Y(-height), X(pw), Y(0)), "#5a4430", 0.95, wd(0.003));
    bw.stroke(ctx, line(rng, [X(pw * 0.3), Y(-height + 0.03)], [X(pw * 0.3), Y(-0.03)], wd(0.006), "#3a2a1c", { prof: "even", nb: 0, a: 0.5 }));
    return;
  }
  if (p.kind === "chair") {
    const sitter = frame.actors.find((a) => a.seat === p.prop), back = sitter ? -Math.sign(sitter.facing || 1) : -1, { seatY, seatHalf, backTop } = FURNITURE.chair;
    bw.stroke(ctx, line(rng, [X(-seatHalf), Y(seatY)], [X(seatHalf), Y(seatY)], wd(0.012), WOOD, { prof: "even", nb: 3 }));
    for (const x of [-seatHalf + 0.006, seatHalf - 0.006]) bw.stroke(ctx, line(rng, [X(x), Y(seatY)], [X(x), Y(0)], wd(0.008), WOOD, { prof: "even", nb: 0 }));
    bw.stroke(ctx, line(rng, [X(back * (seatHalf - 0.005)), Y(seatY)], [X(back * (seatHalf + 0.004)), Y(backTop)], wd(0.009), WOOD, { prof: "even", nb: 2 }));
    return;
  }
  if (p.kind === "table") {
    for (const x of [-0.07, 0.07]) bw.stroke(ctx, line(rng, [X(x), Y(-0.1)], [X(x), Y(0)], wd(0.01), "#6b4528", { prof: "even", nb: 2 }));
    bw.stroke(ctx, line(rng, [X(-0.088), Y(-0.105)], [X(0.088), Y(-0.105)], wd(0.014), WOOD, { prof: "even", nb: 4 }));
  }
}
function drawSmallProp(ctx: Ctx2D, v: WashView, p: PropFrame, bw: Brushwork) {
  const k = v.scale, rng = mulberry(seedOf(p.prop) + 5), x = v.sx(p.x), y = v.sy(p.y);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(p.angle);
  const box = (w: number, h: number, dy: number, col: string) => bw.wash(ctx, rng, rect((-w / 2) * k, (dy - h / 2) * k, (w / 2) * k, (dy + h / 2) * k, 2), col, 0.92, Math.max(1, 0.002 * k));
  if (p.kind === "letter") box(0.046, 0.06, p.holder ? -0.027 : -0.03, "#f6ead0");
  else if (p.kind === "photo") { box(0.052, 0.036, p.holder ? -0.016 : -0.018, "#f6ead0"); box(0.042, 0.026, p.holder ? -0.017 : -0.019, "#8aa0a8"); }
  else if (p.kind === "cup") box(0.024, 0.022, -0.011, "#efe3cc");
  else if (p.kind === "book") box(0.04, 0.03, -0.015, "#9b4f3a");
  else if (p.kind === "umbrella") {
    bw.stroke(ctx, line(rng, [0, 0], [0, -0.16 * k], Math.max(1.5, 0.004 * k), INK, { prof: "even", nb: 0 }));
    bw.wash(ctx, rng, Array.from({ length: 13 }, (_, i) => [Math.cos(Math.PI + (i / 12) * Math.PI) * 0.11 * k, -0.16 * k + Math.sin(Math.PI + (i / 12) * Math.PI) * 0.05 * k] as Pt), "#3f5f7f", 0.9, Math.max(1, 0.003 * k));
  }
  ctx.restore();
}

// ---- the cast: each figure from the solver's joints, as brush strokes ------------------------------------------------
function drawFigure(ctx: Ctx2D, v: WashView, film: FilmTimeline, a: ActorFrame, frame: SceneFrame, colors: PuppetColors, seed: number, painted: boolean, bw: Brushwork) {
  if (a.depth >= 0.999) return;
  bw.flush(ctx);
  const pose = a.pose, far = 1 - 0.2 * a.depth, narrow = a.turn > 0 ? Math.max(0.2, Math.abs(Math.cos(Math.PI * a.turn))) : 1;
  // a point in the figure's own frame (set units, facing +x, feet at 0) → screen
  const P = (lx: number, ly: number): Pt => [v.sx(a.x + lx * a.facing * narrow * far), v.sy(-0.03 * a.depth + ly * far)];
  const hipY = pose.y + RIG.hipY, bones = skeleton(pose, painted);
  const sY = RIG.shoulderY - RIG.hipY + shoulderDrop(painted);
  // a hip-centred skeleton point (or a point in the leaned upper body) in the figure's own frame
  const leaned = (x: number, y: number): [number, number] => [x * Math.cos(pose.lean) - y * Math.sin(pose.lean), hipY + x * Math.sin(pose.lean) + y * Math.cos(pose.lean)];
  const at = ([x, y]: readonly [number, number]): [number, number] => [x, hipY + y];
  const k = v.scale * far, wd = (u: number) => Math.max(1.2, u * k), rng = mulberry(seed);
  const limbPts = (l: typeof bones.legBack) => [P(...at(l.root)), P(...at(l.joint)), P(...at(l.end))] as const;
  // the head turns on the neck by headTilt, the way the puppet draws it
  const neck = at(bones.neck), head = at(bones.head);
  ctx.save();
  if (a.depth > 0) {
    const door = frame.props.find((p) => p.prop === a.door);
    if (door && a.depth > 0.45) { const { width, height } = doorGeometry(film.props.find((d) => d.id === door.prop)); ctx.beginPath(); ctx.rect(v.sx(door.x), v.sy(-height), width * v.scale, (height + 0.02) * v.scale); ctx.clip(); }
    ctx.globalAlpha = 1 - Math.min(1, Math.max(0, (a.depth - 0.55) / 0.45)) ** 2;
  }
  const trousers = mix(colors.trousers, "#20242c", 0.3), coat = colors.coat, coatShade = mix(colors.coat, "#000000", 0.25);
  const limbStroke = (pts: readonly Pt[], w: number, col: string) => bw.stroke(ctx, mk(rng, pts, wd(w), col, { prof: "even", nb: 3 }));
  const lb = limbPts(bones.legBack), lf = limbPts(bones.legFront);
  limbStroke(lb, 0.026, mix(trousers, "#000000", 0.25));
  const ab = limbPts(bones.armBack);
  limbStroke(ab, 0.02, coatShade);
  // the coat from the collar to below the hip
  const hem = leaned(0.004, 0.05);
  bw.stroke(ctx, mk(rng, [P(...neck), P(...leaned(0, sY * 0.5)), P(0, hipY), P(...hem)], wd(0.064), coat, { prof: "even", nb: 5 }));
  bw.stroke(ctx, mk(rng, [P(...leaned(-0.022, sY)), P(...leaned(-0.024, 0)), P(...leaned(-0.02, 0.045))], wd(0.016), coatShade, { prof: "even", nb: 2, a: 0.55 }));
  limbStroke(lf, 0.026, trousers);
  for (const f of [lb[2], lf[2]]) bw.stroke(ctx, line(rng, [f[0] - wd(0.008) * a.facing, f[1]], [f[0] + wd(0.03) * a.facing * narrow, f[1]], wd(0.014), INK, { prof: "even", nb: 0 }, 3));
  bw.flush(ctx);
  // head: a skin wash, the shadow side, hair over the crown, and at readable sizes an eye and a mouth
  const [hx, hyS] = P(...head), r = RIG.headR * k;
  ctx.beginPath();
  ctx.ellipse(hx, hyS, r * 0.92 * Math.max(0.6, narrow), r, 0, 0, Math.PI * 2);
  ctx.fillStyle = rgba(colors.skin, 0.92);
  ctx.fill();
  const back = -a.facing;
  ctx.beginPath();
  ctx.ellipse(hx + back * r * 0.3 * narrow, hyS - r * 0.05, r * 0.6 * narrow, r * 0.92, 0, 0, Math.PI * 2);
  ctx.fillStyle = rgba(mix(colors.skin, "#7a5040", 0.4), 0.3);
  ctx.fill();
  // hair: a wash over the crown and the back of the head, its hairline a chord across the brow (all of it from behind)
  const [h0, h1] = a.view === "back" ? [0, Math.PI * 2] : back < 0 ? [Math.PI * 0.88, Math.PI * 1.74] : [Math.PI * 1.26, Math.PI * 2.12];
  ctx.beginPath();
  ctx.ellipse(hx, hyS - r * 0.04, r * 0.98 * Math.max(0.6, narrow), r * 1.02, 0, h0, h1);
  ctx.closePath();
  ctx.fillStyle = rgba(colors.hair, 0.88);
  ctx.fill();
  if (a.view !== "back" && r > 6) {
    ctx.save();
    ctx.translate(hx, hyS);
    ctx.scale(a.facing * Math.max(0.6, narrow), 1);
    ctx.rotate(pose.headTilt + pose.lean);
    drawFace(ctx, pose, r, { eye: rgba(INK, 0.85), brow: rgba(colors.hair, 0.84), lip: rgba("#8a4434", 0.88), catchlight: false }, a.view);
    ctx.restore();
  }
  const af = limbPts(bones.armFront);
  limbStroke(af, 0.02, coat);
  bw.flush(ctx);
  for (const h of [ab[2], af[2]]) { ctx.beginPath(); ctx.arc(h[0], h[1], wd(0.011), 0, Math.PI * 2); ctx.fillStyle = rgba(colors.skin, 0.92); ctx.fill(); }
  ctx.restore();
}

function drawRain(ctx: Ctx2D, v: WashView, frame: SceneFrame) {
  const n = Math.round(320 * frame.rain), slant = 0.12 + 0.3 * frame.wind, S = Math.min(v.w, v.h);
  ctx.save();
  ctx.lineCap = "round";
  for (let i = 0; i < n; i++) {
    const sp = 1.15 + hash(i * 1.7 + 0.3) * 0.55, L = S * (0.025 + hash(i * 2.9 + 0.1) * 0.03), x0 = hash(i * 0.91 + 0.7) * v.w * 1.2 - v.w * 0.1;
    const y = ((hash(i * 3.3 + 0.9) * 1.2 + frame.t * sp) % 1.2) * v.h - v.h * 0.1, x = x0 + y * slant;
    ctx.strokeStyle = rgba("#5c7a98", 0.28 + hash(i * 5.1) * 0.3);
    ctx.lineWidth = Math.max(1, S * (0.0013 + hash(i * 7.7) * 0.0013));
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - L * slant, y - L);
    ctx.stroke();
  }
  ctx.restore();
}

// The whole frame in watercolor. `colorsOf` gives each actor the colours every style gives it.
export function drawWatercolorScene(ctx: Ctx2D, v: WashView, film: FilmTimeline, frame: SceneFrame, set: FilmSet | undefined, colorsOf: (a: ActorFrame) => PuppetColors, bw: Brushwork = WATERCOLOR_MARKS) {
  paper(ctx, v.w, v.h);
  drawSet(ctx, v, set, frame, bw);
  for (const p of frame.props) if (p.kind === "door" || p.kind === "chair") drawFurniture(ctx, v, film, p, frame, bw);
  for (const a of frame.actors) {
    const index = film.characters.findIndex((c) => c.id === a.actor);
    drawFigure(ctx, v, film, a, frame, colorsOf(a), 101 + index * 97, Boolean(film.characters[index]?.art), bw);
  }
  for (const p of frame.props) if (p.kind === "table") drawFurniture(ctx, v, film, p, frame, bw);
  for (const p of frame.props) if (p.kind !== "door" && p.kind !== "chair" && p.kind !== "table") drawSmallProp(ctx, v, p, bw);
  bw.flush(ctx);
  if (frame.rain > 0.01 && !set?.interior) drawRain(ctx, v, frame);
}
