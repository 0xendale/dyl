// Depth planes around the action: a mid plane of distant silhouettes behind it and a foreground plane in front of
// it (out-of-focus shapes at the frame edges and near particles). Each plane moves with the camera at its own rate,
// which is what reads as parallax. Seeded per shot; same inputs → same drawing.

import type { Mood, ScenePalette } from "./look";

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Setting = "interior" | "porch" | "water" | "street" | "workspace" | "nature";
const seeded = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const wrap = (v: number, span: number) => ((v % span) + span) % span;

// Camera rates of each plane relative to the action plane (1).
export const PLANE_RATES = { far: 0.25, mid: 0.55, action: 1, foreground: 1.6 } as const;

// Outdoors: a row of soft trees or roofs between the far hills and the action, on the horizon.
export function drawMidPlane(ctx: Ctx, setting: Setting, pal: ScenePalette, w: number, horizon: number, S: number, offset: number, seed: number): void {
  if (setting === "interior" || setting === "workspace") return;
  const r = seeded(seed ^ 0x51ed27);
  ctx.save();
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = pal.hill;
  const span = w + S * 0.6;
  for (let i = 0; i < 9; i++) {
    const x = wrap(r() * span + offset, span) - S * 0.3;
    const size = S * (0.03 + r() * 0.05);
    ctx.beginPath();
    if (setting === "street") ctx.rect(x - size, horizon - size * 2.2, size * 2, size * 2.2);
    else if (setting === "water") ctx.ellipse(x, horizon, size * 2.4, size * 0.5, 0, Math.PI, 0);
    else ctx.arc(x, horizon - size * 0.6, size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// In front of the action: blurred dark shapes at the edges (leaves outdoors, a curtain edge and a plant indoors, a
// lamp post on a street) and particles larger and faster than the background ones.
export function drawForegroundPlane(ctx: Ctx, setting: Setting, mood: Mood, pal: ScenePalette, w: number, h: number, S: number, offset: number, local: number, seed: number): void {
  const r = seeded(seed ^ 0x2545f491);
  ctx.save();
  ctx.filter = `blur(${Math.max(1, Math.round(S * 0.008))}px)`;
  ctx.fillStyle = pal.figure;
  ctx.globalAlpha = 0.78;
  if (setting === "interior" || setting === "workspace") {
    // curtain edge on the left, a pot plant at the bottom right
    const cx = -S * 0.02 + offset * 0.4;
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    for (let y = 0; y <= h; y += h / 8) ctx.lineTo(cx + S * (0.06 + 0.015 * Math.sin(y * 0.02 + local * 0.6)), y);
    ctx.lineTo(cx - S * 0.1, h);
    ctx.lineTo(cx - S * 0.1, 0);
    ctx.closePath();
    ctx.fill();
    const px = w - S * 0.08 + offset;
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.ellipse(px + (r() - 0.5) * S * 0.12, h - S * (0.06 + r() * 0.12), S * 0.06, S * 0.02, -0.6 + r() * 1.2 + Math.sin(local * 0.8 + i) * 0.05, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (setting === "street") {
    const lx = w * 0.9 + offset;
    ctx.fillRect(lx, h * 0.05, S * 0.025, h);
    ctx.beginPath();
    ctx.arc(lx + S * 0.012, h * 0.06, S * 0.04, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // leaf clusters hanging into the top corners, swaying
    for (const corner of [0, 1]) {
      const bx = (corner ? w + S * 0.04 : -S * 0.04) + offset;
      for (let i = 0; i < 7; i++) {
        const sway = Math.sin(local * 1.1 + i + corner) * S * 0.006;
        ctx.beginPath();
        ctx.ellipse(bx + (corner ? -1 : 1) * r() * S * 0.16 + sway, r() * S * 0.14, S * 0.05, S * 0.018, (corner ? 0.6 : -0.6) + (r() - 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.filter = "none";
  // near particles: petals or dust; rain is already drawn by the weather layer
  if (mood !== "rain") {
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = mood === "night" ? pal.accent : pal.light;
    for (let i = 0; i < 12; i++) {
      const x = wrap(r() * w + offset * 1.2 + local * S * (0.03 + r() * 0.03), w);
      const y = wrap(r() * h + local * S * (0.02 + r() * 0.03), h);
      ctx.beginPath();
      ctx.ellipse(x, y, S * 0.006, S * 0.0035, local + i, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}
