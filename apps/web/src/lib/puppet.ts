// A layered 2D puppet: back limbs, coat, head with hair, eyes that blink and look, a mouth with four shapes, front
// limbs with two bones each and a held prop. Drawn from a PuppetPose (see choreography.ts) in units of the frame's
// short side `S`, feet at the origin, facing +x. The style decides outlines, line jitter, a shadow side and rim light.

import { RIG, limbEnd, shoulderDrop } from "@dyl/timeline";
import type { HeldProp, Limb, PuppetPose } from "./choreography";
import { STYLE_TRAITS, type FilmStyle } from "./look";
import type { CharacterSheet } from "./film-art";
import { drawFace, faceActing, paintLidsAndMouth } from "./face-acting";

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type PuppetColors = { readonly skin: string; readonly hair: string; readonly coat: string; readonly trousers: string; readonly outline: string; readonly light: string; readonly accent: string };

const seeded = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const SHADE = "rgba(0,0,0,0.24)";
// body measurements, in S: the timeline's skeleton, so every style draws the same figure
const { hipY: HIP_Y, shoulderY: SHOULDER_Y, headY: HEAD_Y, headR: HEAD_R, upperArm: UPPER_ARM, forearm: FOREARM, thigh: THIGH, shin: SHIN } = RIG;
// seated, the thigh is level and the shin drops to the floor
const SIT_DROP = -HIP_Y - SHIN;
// lowest edge of a held umbrella, relative to the hip: just above the top of the head (HEAD_Y - HIP_Y - HEAD_R)
const UMBRELLA_TOP = HEAD_Y - HIP_Y - HEAD_R - 0.012;

// A painted character: its sheet image and where the head, torso, eyes and mouth are on it (film-art.ts).
export type PaintedCharacter = { readonly image: CanvasImageSource; readonly sheet: CharacterSheet };

// `painted`: the character is authored with a painted sheet, so its shoulder sits in the costume's armhole (as the
// timeline solver assumes) even when the sheet failed to load; `thinLine`: take the thin painted outline.
export function drawPuppet(ctx: Ctx, S: number, pose: PuppetPose, colors: PuppetColors, style: FilmStyle, jitterSeed: number, art?: PaintedCharacter, painted = Boolean(art), thinLine = painted): void {
  const sheetImage = art?.image;
  const sheet = art?.sheet;
  const tr = STYLE_TRAITS[style];
  const rand = seeded(jitterSeed);
  // over painted plates every figure takes the thin painted line, so a cast reads as one drawing
  const ow = tr.outline * S * (thinLine ? 0.22 : 1);
  // a filled shape: wash/solid fill, then its outline (and, in ink, a second slightly shifted line)
  const shape = (build: () => void, fill: string, opts: { shade?: (() => void) | undefined; rim?: (() => void) | undefined } = {}) => {
    ctx.beginPath();
    build();
    ctx.globalAlpha = tr.fillAlpha;
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.globalAlpha = 1;
    if (tr.shade && opts.shade) {
      ctx.save();
      ctx.beginPath();
      build();
      ctx.clip();
      ctx.beginPath();
      opts.shade();
      ctx.fillStyle = SHADE;
      ctx.fill();
      ctx.restore();
    }
    if (ow > 0) {
      ctx.beginPath();
      build();
      ctx.strokeStyle = colors.outline;
      ctx.lineWidth = ow;
      ctx.lineJoin = "round";
      ctx.stroke();
      if (tr.jitter > 0) {
        ctx.save();
        ctx.translate((rand() - 0.5) * tr.jitter * S * 2, (rand() - 0.5) * tr.jitter * S * 2);
        ctx.globalAlpha = 0.45;
        ctx.beginPath();
        build();
        ctx.stroke();
        ctx.restore();
      }
    }
    if (tr.rim && opts.rim) {
      ctx.save();
      ctx.beginPath();
      opts.rim();
      ctx.strokeStyle = colors.light;
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = S * 0.0045;
      ctx.lineCap = "round";
      ctx.stroke();
      ctx.restore();
    }
  };
  // a two-bone limb as a thick rounded stroke over its outline; returns the end point (hand or foot)
  const limb = (ox: number, oy: number, angles: Limb, l1: number, l2: number, width: number, color: string) => {
    const { elbow, end } = limbEnd(ox, oy, angles, l1 * S, l2 * S);
    const path = () => {
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(elbow[0], elbow[1]);
      ctx.lineTo(end[0], end[1]);
    };
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (ow > 0) {
      path();
      ctx.strokeStyle = colors.outline;
      ctx.lineWidth = width * S + ow * 2;
      ctx.stroke();
    }
    path();
    // painted costume cloth is opaque; a translucent wash would let the plate show through the sleeves
    ctx.globalAlpha = sheetImage ? 1 : tr.fillAlpha;
    ctx.lineWidth = width * S;
    if (sheet) {
      // the costume vest is sleeveless: arms are canvas shirt sleeves, legs dark trousers; each bone is shaded across
      // its own width, so a raised arm is lit like a hanging one
      const radius = width * S / 2;
      const tones = color === colors.coat ? sheet.sleeve : (["#63717a", "#454f59", "#292e39"] as const);
      for (const [a, b] of [[[ox, oy], elbow], [elbow, end]] as const) {
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
        const fabric = ctx.createLinearGradient(a[0] + nx * radius, a[1] + ny * radius, a[0] - nx * radius, a[1] - ny * radius);
        fabric.addColorStop(0, tones[0]);
        fabric.addColorStop(0.38, tones[1]);
        fabric.addColorStop(1, tones[2]);
        ctx.strokeStyle = fabric;
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
      }
    } else {
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    if (tr.jitter > 0) {
      ctx.save();
      ctx.translate((rand() - 0.5) * tr.jitter * S * 2, (rand() - 0.5) * tr.jitter * S * 2);
      path();
      ctx.strokeStyle = colors.outline;
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = Math.max(1, ow);
      ctx.stroke();
      ctx.restore();
    }
    return end;
  };
  const circle = (x: number, y: number, r: number) => () => ctx.arc(x, y, r, 0, Math.PI * 2);

  ctx.save();
  const drop = pose.sit ? SIT_DROP * S : 0;
  ctx.translate(pose.x * S, pose.y * S);
  const hipY = HIP_Y * S + drop;
  if (pose.sit) {
    // a simple chair behind the figure, its seat just under the hip
    const seat = hipY + S * 0.012;
    ctx.fillStyle = colors.outline;
    ctx.globalAlpha = 0.72;
    ctx.fillRect(-S * 0.058, seat - S * 0.11, S * 0.012, S * 0.11 - seat);
    ctx.fillRect(-S * 0.058, seat, S * 0.12, S * 0.014);
    ctx.fillRect(S * 0.05, seat, S * 0.012, -seat);
    ctx.globalAlpha = 1;
  }
  // a fold or seam: a short curve in the outline colour, drawn faint so it reads as cloth, not a cut
  const crease = (x0: number, y0: number, cx: number, cy: number, x1: number, y1: number, alpha = 0.4) => {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(cx, cy, x1, y1);
    ctx.strokeStyle = colors.outline;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = Math.max(1, S * 0.0026);
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();
  };
  // a leg in trousers ending in a heeled boot whose toe points forward (+x)
  const leg = (ox: number, angles: Limb) => {
    const end = limb(ox, hipY, angles, THIGH, SHIN, 0.026, colors.trousers);
    const { elbow: knee } = limbEnd(ox, hipY, angles, THIGH * S, SHIN * S);
    const [ax, ay] = end;
    // boot shaft over the lower shin
    const top: readonly [number, number] = [ax + (knee[0] - ax) * 0.42, ay + (knee[1] - ay) * 0.42];
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(top[0], top[1]);
    ctx.lineTo(ax, ay);
    ctx.lineCap = "round";
    ctx.strokeStyle = colors.outline;
    ctx.lineWidth = S * 0.028 + ow;
    ctx.stroke();
    ctx.restore();
    shape(() => {
      ctx.moveTo(ax - S * 0.013, ay - S * 0.014);
      ctx.lineTo(ax - S * 0.015, ay + S * 0.005); // heel
      ctx.lineTo(ax + S * 0.03, ay + S * 0.005); // sole
      ctx.quadraticCurveTo(ax + S * 0.034, ay - S * 0.007, ax + S * 0.014, ay - S * 0.011); // toe cap
      ctx.lineTo(ax + S * 0.012, ay - S * 0.018);
      ctx.closePath();
    }, colors.outline, { rim: () => (ctx.moveTo(ax + S * 0.006, ay - S * 0.012), ctx.quadraticCurveTo(ax + S * 0.026, ay - S * 0.01, ax + S * 0.03, ay)) });
    // welt between upper and sole
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ax - S * 0.014, ay + S * 0.001);
    ctx.lineTo(ax + S * 0.031, ay + S * 0.001);
    ctx.strokeStyle = colors.light;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = Math.max(1, S * 0.0018);
    ctx.stroke();
    ctx.restore();
  };
  // legs under the jacket, back leg first
  leg(S * RIG.legBackX, pose.legBack);
  leg(S * RIG.legFrontX, pose.legFront);

  // upper body leans around the hip
  ctx.save();
  ctx.translate(0, hipY);
  ctx.rotate(pose.lean);
  const sy = (SHOULDER_Y - HIP_Y) * S; // shoulders, relative to the hip
  // a hand with the shirt cuff showing at the end of the sleeve
  const hand = ([x, y]: readonly [number, number]) => {
    if (!sheetImage) {
      shape(circle(x, y, S * 0.011), colors.skin);
      return;
    }
    const size = S * 0.011;
    const tone = ctx.createLinearGradient(x - size, y - size, x + size, y + size);
    // the skin's own colour into shadow: the palette's highlight would turn a painted character's hands white
    tone.addColorStop(0, colors.skin);
    tone.addColorStop(0.5, colors.skin);
    tone.addColorStop(1, "#663e30");
    ctx.fillStyle = tone;
    ctx.beginPath();
    ctx.moveTo(x - size * 0.72, y - size * 0.72);
    ctx.quadraticCurveTo(x + size * 0.65, y - size, x + size * 0.94, y);
    ctx.quadraticCurveTo(x + size * 0.63, y + size * 1.08, x - size * 0.4, y + size * 0.92);
    ctx.quadraticCurveTo(x - size, y + size * 0.5, x - size * 0.72, y - size * 0.72);
    ctx.fill();
    crease(x + size * 0.13, y - size * 0.42, x + size * 0.52, y, x + size * 0.28, y + size * 0.54, 0.26);
  };
  const sleeve = (ox: number, angles: Limb) => {
    // under the costume vest the shoulder sits inside the armhole, so its round cap never shows above the vest
    const shoulder = sy + S * shoulderDrop(painted);
    const end = limb(ox, shoulder, angles, UPPER_ARM, FOREARM, sheetImage ? 0.017 : 0.022, colors.coat);
    const { elbow } = limbEnd(ox, shoulder, angles, UPPER_ARM * S, FOREARM * S);
    // a fold at the inside of the elbow and the cuff at the wrist
    crease(elbow[0] - S * 0.006, elbow[1] - S * 0.006, elbow[0], elbow[1] + S * 0.002, elbow[0] + S * 0.006, elbow[1] - S * 0.004);
    const k = 1 - (S * 0.012) / Math.max(1, Math.hypot(end[0] - elbow[0], end[1] - elbow[1]));
    ctx.save();
    ctx.beginPath();
    ctx.arc(elbow[0] + (end[0] - elbow[0]) * k, elbow[1] + (end[1] - elbow[1]) * k, S * 0.0065, 0, Math.PI * 2);
    ctx.fillStyle = colors.light;
    ctx.fill();
    // cloth in the shade of the sleeve, not a highlight (which reads as a white disc close up)
    ctx.fillStyle = "rgba(70, 48, 36, .3)";
    ctx.fill();
    ctx.restore();
    return end;
  };
  // back arm
  hand(sleeve(S * RIG.armBackX, pose.armBack));
  // the costume vest is sleeveless, so the neck and the front sleeve go under it and come out of the collar and
  // armhole instead of being pasted over it
  const frontEnd = sheetImage ? sleeve(S * RIG.armFrontX, pose.armFront) : null;
  if (sheetImage) {
    // the neck in the jaw's shadow, lightening towards the collar
    const neck = ctx.createLinearGradient(0, sy - S * 0.024, 0, sy + S * 0.006);
    neck.addColorStop(0, "#7a4a30");
    neck.addColorStop(0.45, colors.skin);
    neck.addColorStop(1, "#b97850");
    ctx.fillStyle = neck;
    ctx.beginPath();
    ctx.moveTo(-S * 0.0075, sy - S * 0.024);
    ctx.lineTo(S * 0.0075, sy - S * 0.024);
    ctx.lineTo(S * 0.0095, sy + S * 0.006);
    ctx.lineTo(-S * 0.0095, sy + S * 0.006);
    ctx.closePath();
    ctx.fill();
    // Right half of the transparent costume sheet, pivoted on the same shoulders as the sleeves.
    const [tx, ty, tw, th] = sheet!.torso;
    ctx.drawImage(sheetImage, tx, ty, tw, th, -S * 0.047, sy - S * 0.008, S * 0.094, S * 0.144);
  } else {
    // tailored jacket: square shoulders, a nipped waist and a slight flare over the hip
    const jacket = () => {
      ctx.moveTo(-S * 0.036, sy + S * 0.008);
      ctx.quadraticCurveTo(-S * 0.03, sy - S * 0.008, 0, sy - S * 0.008);
      ctx.quadraticCurveTo(S * 0.032, sy - S * 0.008, S * 0.036, sy + S * 0.006);
      ctx.quadraticCurveTo(S * 0.042, sy + S * 0.035, S * 0.027, sy + S * 0.064);
      ctx.lineTo(S * 0.037, S * 0.032);
      ctx.quadraticCurveTo(0, S * 0.042, -S * 0.037, S * 0.034);
      ctx.lineTo(-S * 0.028, sy + S * 0.064);
      ctx.quadraticCurveTo(-S * 0.04, sy + S * 0.035, -S * 0.036, sy + S * 0.008);
      ctx.closePath();
    };
    shape(jacket, colors.coat, {
      shade: () => ctx.rect(-S * 0.06, sy - S * 0.02, S * 0.05, S * 0.2),
      rim: () => (ctx.moveTo(S * 0.035, sy + S * 0.008), ctx.quadraticCurveTo(S * 0.041, sy + S * 0.035, S * 0.027, sy + S * 0.064), ctx.lineTo(S * 0.036, S * 0.03)),
    });
    // shirt at the throat, then the lapels folded over it, notched below the collar
    shape(() => (ctx.moveTo(-S * 0.008, sy - S * 0.006), ctx.lineTo(S * 0.02, sy - S * 0.006), ctx.lineTo(S * 0.008, sy + S * 0.03), ctx.closePath()), colors.light);
    shape(() => {
      ctx.moveTo(S * 0.022, sy - S * 0.007);
      ctx.lineTo(S * 0.03, sy + S * 0.008);
      ctx.lineTo(S * 0.024, sy + S * 0.012); // notch
      ctx.lineTo(S * 0.03, sy + S * 0.02);
      ctx.lineTo(S * 0.008, sy + S * 0.046);
      ctx.lineTo(S * 0.014, sy + S * 0.01);
      ctx.closePath();
    }, colors.coat, { rim: () => (ctx.moveTo(S * 0.03, sy + S * 0.02), ctx.lineTo(S * 0.008, sy + S * 0.046)) });
    // turned-up collar behind the neck
    shape(() => (ctx.moveTo(-S * 0.016, sy - S * 0.006), ctx.quadraticCurveTo(-S * 0.008, sy - S * 0.018, S * 0.004, sy - S * 0.012), ctx.lineTo(S * 0.006, sy - S * 0.004), ctx.closePath()), colors.coat);
    // folds: waist suppression, a pull from the button, a hip pocket flap and the back vent
    crease(S * 0.006, sy + S * 0.05, S * 0.016, sy + S * 0.06, S * 0.024, sy + S * 0.062);
    crease(-S * 0.024, sy + S * 0.05, -S * 0.016, sy + S * 0.064, -S * 0.02, sy + S * 0.078);
    crease(S * 0.004, sy + S * 0.074, S * 0.012, sy + S * 0.07, S * 0.026, sy + S * 0.074, 0.3);
    crease(S * 0.014, S * 0.006, S * 0.022, S * 0.005, S * 0.032, S * 0.008, 0.55);
    crease(-S * 0.03, S * 0.034, -S * 0.031, S * 0.02, -S * 0.029, S * 0.008, 0.5);
    // front edge below the lapels and the buttons
    crease(S * 0.008, sy + S * 0.046, S * 0.012, S * 0.01, S * 0.026, S * 0.038, 0.55);
    ctx.fillStyle = colors.accent;
    for (const by of [0.054, 0.072]) {
      ctx.beginPath();
      ctx.arc(S * 0.012, sy + S * by, S * 0.0028, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  // head, tilted around the neck
  ctx.save();
  ctx.translate(0, hipY);
  ctx.rotate(pose.lean);
  const neckY = sy - S * 0.004;
  if (!sheetImage) {
    ctx.fillStyle = colors.skin;
    ctx.fillRect(-S * 0.008, neckY - S * 0.02, S * 0.016, S * 0.022);
  }
  ctx.translate(0, neckY);
  ctx.rotate(pose.headTilt);
  const hy = (HEAD_Y - SHOULDER_Y) * S; // head centre, relative to the neck
  const r = HEAD_R * S;
  if (sheetImage) {
    const [hx0, hy0, hw, hh] = sheet!.head;
    const X = (px: number) => -r * 1.45 + (px / hw) * r * 2.68, Y = (py: number) => hy - r * 1.1 + (py / hh) * r * 2.28;
    ctx.drawImage(sheetImage, hx0, hy0, hw, hh, -r * 1.45, hy - r * 1.1, r * 2.68, r * 2.28);
    const kx = (r * 2.68) / hw, ky = (r * 2.28) / hh;
    // the painting's own part moved by (dx, dy) source pixels, inside an ellipse clip of the part's size
    const repaint = (x: number, y: number, w: number, h: number, dx: number, dy: number) => {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(X(x + dx), Y(y + dy), (w / 2) * kx, (h / 2) * ky, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(sheetImage, hx0 + x - w / 2, hy0 + y - h / 2, w, h, X(x - w / 2 + dx), Y(y - h / 2 + dy), w * kx, h * ky);
      ctx.restore();
    };
    // brows rise with surprise or worry and lower into a frown: the painted brow is covered with feathered skin, then
    // its strip is painted again, moved (source pixels)
    const face = faceActing(pose);
    const lift = face.brow * 5 + (pose.mouth === 2 ? 2 : 0);
    if (Math.abs(lift) > 0.25 || Math.abs(face.innerBrow) > 0.05) {
      for (const [index, b] of sheet!.brows.entries()) {
        ctx.save();
        ctx.translate(X(b.x), Y(b.y));
        ctx.scale(b.w * 0.62 * kx, b.h * 0.95 * ky);
        const skin = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
        skin.addColorStop(0, sheet!.skin);
        skin.addColorStop(0.65, sheet!.skin);
        skin.addColorStop(1, `${sheet!.skin}00`);
        ctx.fillStyle = skin;
        ctx.beginPath();
        ctx.arc(0, 0, 1, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        ctx.save();
        const bx = X(b.x), by = Y(b.y - lift);
        ctx.translate(bx, by);
        ctx.rotate(face.innerBrow * (index === 0 ? -0.26 : 0.26));
        ctx.translate(-bx, -by);
        repaint(b.x, b.y, b.w, b.h, 0, -lift);
        ctx.restore();
      }
    }
    // the irises follow the gaze (the painting already looks a little ahead, the rest gaze): the painted iris is
    // covered with the eye white and painted again, moved, all inside the eye
    const gx = Math.max(-0.6, Math.min(0.6, (pose.gazeX - 0.3) * 0.6)), gy = Math.max(-0.4, Math.min(0.4, pose.gazeY * 0.4));
    sheet!.irises.forEach((iris, n) => {
      const e = sheet!.eyes[n];
      if (!e || Math.hypot(gx, gy) * iris.r < 0.4) return;
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(X(e.x), Y(e.y), e.rx * kx, e.ry * ky, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = sheet!.white;
      ctx.beginPath();
      ctx.ellipse(X(iris.x), Y(iris.y), iris.r * 1.05 * kx, iris.r * 1.05 * ky, 0, 0, Math.PI * 2);
      ctx.fill();
      repaint(iris.x, iris.y, iris.r * 2, iris.r * 2, gx * iris.r, gy * iris.r);
      ctx.restore();
    });
    paintLidsAndMouth(ctx, pose, colors.outline, sheet!, sheet!.eyes, sheet!.mouth, X, Y, kx, ky);
  } else {
    // the skull round at the back; brow, nose, lips and chin in profile at the front
    const head = () => {
      ctx.moveTo(r * 0.36, hy - r * 0.93);
      ctx.arc(0, hy, r, -1.2, 0.95, true);
      ctx.quadraticCurveTo(r * 0.8, hy + r * 1.02, r * 0.86, hy + r * 0.72); // chin
      ctx.quadraticCurveTo(r * 0.94, hy + r * 0.6, r * 0.9, hy + r * 0.5); // lips
      ctx.quadraticCurveTo(r * 0.98, hy + r * 0.42, r * 0.98, hy + r * 0.32);
      ctx.lineTo(r * 1.16, hy + r * 0.26); // nose tip
      ctx.quadraticCurveTo(r * 1.04, hy + r * 0.02, r * 0.97, hy - r * 0.16); // bridge
      ctx.quadraticCurveTo(r * 1.04, hy - r * 0.3, r * 0.98, hy - r * 0.5); // brow ridge
      ctx.quadraticCurveTo(r * 0.82, hy - r * 0.86, r * 0.36, hy - r * 0.93);
      ctx.closePath();
    };
    shape(head, colors.skin, { shade: () => ctx.rect(-r * 1.2, hy - r * 1.2, r * 0.75, r * 2.4), rim: () => (ctx.moveTo(r * 0.9, hy - r * 0.62), ctx.quadraticCurveTo(r * 1.04, hy - r * 0.3, r * 0.97, hy - r * 0.16)) });
    // ear, a little behind the centre
    shape(() => ctx.ellipse(-r * 0.16, hy + r * 0.1, r * 0.15, r * 0.22, 0.2, 0, Math.PI * 2), colors.skin);
    // hair: a side-parted quiff swept back over the crown, full at the nape, with a sideburn
    const hair = () => {
      ctx.moveTo(r * 0.82, hy - r * 0.62);
      ctx.quadraticCurveTo(r * 0.9, hy - r * 1.32, r * 0.1, hy - r * 1.3); // quiff
      ctx.quadraticCurveTo(-r * 0.9, hy - r * 1.22, -r * 1.08, hy - r * 0.2); // crown to back
      ctx.quadraticCurveTo(-r * 1.12, hy + r * 0.38, -r * 0.82, hy + r * 0.62); // nape
      ctx.quadraticCurveTo(-r * 0.6, hy + r * 0.3, -r * 0.4, hy + r * 0.2);
      ctx.lineTo(-r * 0.36, hy - r * 0.18); // behind the ear
      ctx.lineTo(r * 0.06, hy - r * 0.08); // sideburn
      ctx.lineTo(r * 0.02, hy - r * 0.5);
      ctx.quadraticCurveTo(r * 0.4, hy - r * 0.72, r * 0.82, hy - r * 0.62); // hairline
      ctx.closePath();
    };
    shape(hair, colors.hair, { shade: () => ctx.rect(-r * 1.3, hy - r * 1.4, r * 0.9, r * 2.2), rim: () => (ctx.moveTo(r * 0.1, hy - r * 1.3), ctx.quadraticCurveTo(r * 0.9, hy - r * 1.32, r * 0.82, hy - r * 0.62)) });
    // combed strands catching the light
    ctx.save();
    ctx.strokeStyle = colors.light;
    ctx.globalAlpha = 0.3;
    ctx.lineWidth = Math.max(1, S * 0.0018);
    ctx.lineCap = "round";
    ctx.beginPath();
    for (const k of [0, 1, 2]) {
      ctx.moveTo(r * (0.6 - k * 0.12), hy - r * (0.85 + k * 0.12));
      ctx.quadraticCurveTo(-r * (0.1 + k * 0.1), hy - r * (1.05 + k * 0.06), -r * (0.7 + k * 0.1), hy - r * (0.6 + k * 0.1));
    }
    ctx.stroke();
    ctx.restore();
    ctx.save();
    ctx.translate(0, hy);
    drawFace(ctx, pose, r, { eye: colors.outline, brow: colors.hair, lip: colors.outline, catchlight: style !== "ink-and-wash" });
    ctx.restore();
  }
  ctx.restore();

  // front arm last, so a held prop sits in front of the jacket
  ctx.save();
  ctx.translate(0, hipY);
  ctx.rotate(pose.lean);
  const handAt = frontEnd ?? sleeve(S * RIG.armFrontX, pose.armFront);
  drawHeld(ctx, S, pose.hold, handAt, colors, shape);
  hand(handAt);
  ctx.restore();
  ctx.restore();
}

function drawHeld(ctx: Ctx, S: number, held: HeldProp, [hx, hy]: readonly [number, number], colors: PuppetColors, shape: (build: () => void, fill: string) => void) {
  if (held === "umbrella") {
    // the canopy stays above the head whatever the arm does, so it never covers the face
    const cx = hx * 0.35, cy = Math.min(hy - S * 0.2, UMBRELLA_TOP * S);
    ctx.strokeStyle = colors.outline;
    ctx.lineWidth = S * 0.006;
    ctx.beginPath();
    ctx.moveTo(hx, hy + S * 0.02);
    ctx.lineTo(cx, cy - S * 0.03);
    ctx.stroke();
    shape(() => {
      ctx.arc(cx, cy, S * 0.13, Math.PI, 0);
      ctx.closePath();
    }, colors.accent);
  } else if (held === "cup") {
    shape(() => ctx.rect(hx - S * 0.012, hy - S * 0.034, S * 0.026, S * 0.03), colors.light);
  } else if (held === "letter" || held === "book") {
    shape(() => ctx.rect(hx - S * 0.006, hy - S * 0.03, S * 0.05, S * 0.036), held === "book" ? colors.accent : colors.light);
  } else if (held === "phone") {
    shape(() => ctx.rect(hx - S * 0.006, hy - S * 0.036, S * 0.018, S * 0.032), colors.outline);
  }
}

// The prop a character holds, from what the shot names (an umbrella first, then a cup, a letter, a book, a phone).
export function heldPropOf(props: readonly string[]): HeldProp {
  for (const p of ["umbrella", "cup", "letter", "book", "phone"] as const) if (props.includes(p)) return p;
  return null;
}

// The in-between drawing of a turn: a painted character seen from the front, standing (feet at the origin). Uses the
// sheet's front-view head and its costume torso, which is painted frontally; arms hang at the sides.
// The body seen from the front or the back (the head picture says which; only a front gets lids and a mouth). `stride`
// counts steps taken towards or away from the camera: the boots lift in turn.
export function drawPuppetFront(ctx: Ctx, S: number, pose: PuppetPose, colors: PuppetColors, sheet: CharacterSheet, image: CanvasImageSource, frontHead: CanvasImageSource & { readonly naturalWidth: number; readonly naturalHeight: number }, view: "front" | "back" = "front", stride = 0, torso?: CanvasImageSource, reach: readonly (readonly [number, number] | null)[] = []): void {
  const hipY = HIP_Y * S, sy = SHOULDER_Y * S;
  const stroke = (x0: number, y0: number, x1: number, y1: number, width: number, tones: readonly string[]) => {
    const g = ctx.createLinearGradient(x0 - width / 2, 0, x0 + width / 2, 0);
    tones.forEach((c, i) => g.addColorStop(i / (tones.length - 1), c));
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineCap = "round";
    ctx.strokeStyle = g;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  ctx.save();
  // legs and boots seen from the front
  for (const [i, x] of [-0.013, 0.013].entries()) {
    const lift = S * 0.014 * Math.max(0, Math.sin(Math.PI * (stride + i)));
    stroke(x * S, hipY, x * S, -S * 0.012 - lift, S * 0.026, ["#63717a", "#454f59", "#292e39"]);
    ctx.fillStyle = colors.outline;
    ctx.beginPath();
    ctx.ellipse(x * S, -S * 0.006 - lift, S * 0.016, S * 0.009, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // arms at the sides; stepping, each arm swings with the opposite leg: seen end-on, the hand rises and tucks in as it
  // swings towards or away from the camera. A hand the solver raises (`reach`: screen-left, screen-right, set units
  // from the root) is followed as it rises, so a held prop stays in it; seen from the front a raised arm crosses the body
  const arms = [-1, 1].map((side, i) => {
    const swing = stride > 0 ? Math.max(0, Math.sin(Math.PI * (stride + 1 - i))) : 0;
    let hx = side * S * (0.039 - 0.006 * swing), hy = hipY + S * (0.036 - 0.022 * swing);
    const r = reach[i], w = r ? Math.min(1, Math.max(0, (hy / S - r[1] - 0.015) / 0.05)) : 0; // resting hands sit up to 0.01 higher
    if (r) [hx, hy] = [hx + (r[0] * S - hx) * w, hy + (r[1] * S - hy) * w];
    return { side, hx, hy, raised: w > 0.3 };
  });
  const drawArm = ({ side, hx, hy }: (typeof arms)[number]) => {
    stroke(side * S * 0.032, sy + S * 0.016, hx, hy - S * 0.008, S * 0.014, [sheet.sleeve[2], sheet.sleeve[1], sheet.sleeve[2]]);
    ctx.fillStyle = sheet.skin;
    ctx.beginPath();
    ctx.arc(hx, hy, S * 0.008, 0, Math.PI * 2);
    ctx.fill();
  };
  for (const arm of arms) if (!arm.raised || view === "back") drawArm(arm);
  // neck, torso, head (the head image is scaled so its width matches the side head's painted width)
  ctx.fillStyle = sheet.skin;
  ctx.fillRect(-S * 0.009, sy - S * 0.02, S * 0.018, S * 0.026);
  const [tx, ty, tw, th] = sheet.torso;
  // a painting of this side of the garment if there is one, else the profile sheet's
  if (torso) ctx.drawImage(torso, -S * 0.047, sy - S * 0.008, S * 0.094, S * 0.144);
  else ctx.drawImage(image, tx, ty, tw, th, -S * 0.047, sy - S * 0.008, S * 0.094, S * 0.144);
  for (const arm of arms) if (arm.raised && view === "front") drawArm(arm);
  const r = HEAD_R * S, hw = r * 2.5, hh = (hw * frontHead.naturalHeight) / frontHead.naturalWidth;
  const x0 = -hw / 2, y0 = HEAD_Y * S + r * 1.15 - hh, k = hw / frontHead.naturalWidth;
  ctx.drawImage(frontHead, x0, y0, hw, hh);
  // the lids take the front painting's skin, not the side sheet's
  if (sheet.front && view === "front") paintLidsAndMouth(ctx, pose, colors.outline, { skin: sheet.front.skin, lash: sheet.lash }, sheet.front.eyes, sheet.front.mouth, (px) => x0 + px * k, (py) => y0 + py * k, k, k);
  ctx.restore();
}
