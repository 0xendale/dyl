import type { PuppetPose } from "./choreography";
import type { CharacterSheet } from "./film-art";

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Performance = Pick<PuppetPose, "face" | "blink" | "gazeX" | "gazeY" | "mouth">;

const signed = (n: number) => Math.max(-1, Math.min(1, n));

// The same channels drive painted overlays and drawn features. Blink is 1 when the eyes are open.
export function faceActing(pose: Performance) {
  const lid = signed(pose.face?.lid ?? 0);
  return {
    brow: signed(pose.face?.brow ?? 0),
    innerBrow: signed(pose.face?.innerBrow ?? 0),
    open: Math.max(0, Math.min(1, pose.blink)) * (1 - 0.55 * Math.max(0, lid) + 0.25 * Math.max(0, -lid)),
    smile: signed(pose.face?.smile ?? 0),
    jaw: Math.max(0, signed(pose.face?.jaw ?? 0)),
  };
}

type Ink = { readonly eye: string; readonly brow: string; readonly lip: string; readonly catchlight: boolean };

// Draw in head-local pixels. The caller owns head shape, paint, and the facing transform.
export function drawFace(ctx: Ctx, pose: Performance, r: number, ink: Ink, view: "side" | "front" = "side"): void {
  const face = faceActing(pose);
  const gx = signed(pose.gazeX) * r * 0.09, gy = signed(pose.gazeY) * r * 0.09;
  const lift = r * (0.12 * face.brow + (pose.mouth === 2 ? 0.06 : 0));
  const tilt = r * 0.14 * face.innerBrow;
  const eyes = view === "front" ? [[-0.32, 1], [0.32, 1]] as const : [[0.24, 1], [0.66, 0.72]] as const;
  for (const [index, [x, scale]] of eyes.entries()) {
    const cx = x * r, cy = -r * 0.08 + gy;
    const eyeHalf = r * 0.115 * scale;
    const eyeHeight = r * 0.15 * Math.max(0.06, face.open);
    ctx.fillStyle = ink.eye;
    ctx.beginPath();
    ctx.ellipse(cx + gx * scale, cy, eyeHalf, eyeHeight, 0, 0, Math.PI * 2);
    ctx.fill();
    if (ink.catchlight && face.open > 0.58 && r >= 14) {
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(cx + gx * scale + r * 0.035, cy - eyeHeight * 0.42, r * 0.032, 0, Math.PI * 2);
      ctx.fill();
    }
    if (r < 10) continue;
    const by = -r * 0.4 + gy * 0.5 - lift;
    const browFloor = cy - eyeHeight - r * 0.07;
    const half = r * 0.155 * scale;
    const inner = index === 0 ? 1 : -1;
    ctx.strokeStyle = ink.brow;
    ctx.lineWidth = Math.max(1, r * 0.088 * scale);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx - inner * half, Math.min(browFloor, by + tilt * 0.55));
    ctx.quadraticCurveTo(cx, by - r * 0.09, cx + inner * half, Math.min(browFloor, by - tilt));
    ctx.stroke();
  }
  if (r >= 10) drawMouth(ctx, pose.mouth, view === "front" ? 0 : r * 0.62, r * 0.55, r, ink.lip, face.smile, face.jaw);
}

// 0 closed (a line) · 1 small open · 2 wide "ah" · 3 rounded "oo".
function drawMouth(ctx: Ctx, shape: 0 | 1 | 2 | 3, x: number, y: number, r: number, ink: string, smile: number, jaw: number): void {
  ctx.fillStyle = ink;
  ctx.strokeStyle = ink;
  ctx.beginPath();
  if (shape === 0) {
    ctx.lineWidth = Math.max(1, r * 0.06);
    ctx.lineCap = "round";
    ctx.moveTo(x - r * 0.20, y - r * 0.1 * smile);
    ctx.quadraticCurveTo(x, y + r * (0.025 + 0.16 * smile), x + r * 0.20, y - r * 0.1 * smile);
    ctx.stroke();
    return;
  }
  if (shape === 1) ctx.ellipse(x, y, r * 0.15, r * (0.07 + 0.11 * jaw), 0, 0, Math.PI * 2);
  else if (shape === 2) ctx.ellipse(x, y + r * 0.04, r * 0.17, r * (0.17 + 0.08 * jaw), 0, 0, Math.PI * 2);
  else ctx.ellipse(x, y + r * 0.02, r * 0.08, r * 0.1, 0, 0, Math.PI * 2);
  ctx.fill();
  if (shape === 2) {
    ctx.beginPath();
    ctx.ellipse(x, y + r * 0.13, r * 0.09, r * 0.05, 0, 0, Math.PI * 2);
    ctx.fillStyle = "#c46a6a";
    ctx.fill();
  }
}

// Eyelids over painted eyes (a blink, or drooping with tiredness or sadness), then the mouth's shape and the corners of
// a smile, all on a painted head whose source pixels map to the canvas through X/Y (kx, ky canvas per source pixel).
type FacePoints = { readonly eyes: CharacterSheet["eyes"]; readonly mouth: CharacterSheet["mouth"] };
export function paintLidsAndMouth(ctx: Ctx, pose: PuppetPose, ink: string, sheet: Pick<CharacterSheet, "skin" | "lash">, eyes: FacePoints["eyes"], mouth: FacePoints["mouth"], X: (px: number) => number, Y: (py: number) => number, kx: number, ky: number): void {
  // eyelids painted over the eyes: they close for a blink and droop with tiredness or sadness
  const face = faceActing(pose);
  const closed = 1 - Math.min(1, face.open);
  if (closed > 0.02) {
    for (const e of eyes) {
      const cx = X(e.x), cy = Y(e.y), rx = e.rx * kx, ry = e.ry * ky;
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx * 1.12, ry * 1.25, 0, 0, Math.PI * 2);
      ctx.clip();
      const edge = cy - ry * 1.25 + ry * 2.5 * closed;
      ctx.fillStyle = sheet.skin;
      ctx.fillRect(cx - rx * 1.2, cy - ry * 1.4, rx * 2.4, edge - (cy - ry * 1.4));
      ctx.restore();
      ctx.beginPath();
      ctx.moveTo(cx - rx * 1.05, edge - ry * 0.15 * (1 - closed));
      ctx.quadraticCurveTo(cx, edge + ry * 0.25 * closed, cx + rx * 1.05, edge - ry * 0.1);
      ctx.strokeStyle = sheet.lash;
      ctx.lineWidth = Math.max(1, ry * 0.32);
      ctx.lineCap = "round";
      ctx.stroke();
    }
  }
  const mx = X(mouth.x), my = Y(mouth.y), mw = mouth.w * kx;
  if (pose.mouth !== 0) drawMouth(ctx, pose.mouth, mx, my, mw * 1.6, ink, face.smile, face.jaw);
  // a smile lifts the mouth's corners, sadness turns them down: a faint crease at each corner, inside the mouth area
  const smile = face.smile;
  if (Math.abs(smile) > 0.05) {
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(mx, my, mw * 0.8, mw * 0.4, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.strokeStyle = sheet.lash;
    ctx.globalAlpha = 0.55 * Math.abs(smile);
    ctx.lineWidth = Math.max(1, mw * 0.05);
    ctx.lineCap = "round";
    ctx.beginPath();
    for (const side of [-1, 1]) {
      const cx = mx + (side * mw) / 2;
      ctx.moveTo(cx - side * mw * 0.12, my);
      ctx.quadraticCurveTo(cx, my, cx + side * mw * 0.12, my - smile * mw * 0.18);
    }
    ctx.stroke();
    ctx.restore();
  }
}
