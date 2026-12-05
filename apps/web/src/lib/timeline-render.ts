// Drawing and exporting a film authored as a scene timeline (@dyl/timeline). Every frame is a pure function of the
// timeline and the film time: the solver says where everyone is and what they hold, the camera is computed from that
// world, and this file only paints it. Preview and export call the same function.

import { FURNITURE, RIG, VIEW_SWITCH_DEPTH, cameraAt, doorGeometry, cutAt, cutsOf, measureFilm, solveScene, validateTimeline, type ActorFrame, type Camera, type FilmMetrics, type FilmSet, type FilmTimeline, type PropFrame, type SceneFrame } from "@dyl/timeline";
import { PLATES, loadFilmArt, type FilmArt, type PlateSpec } from "./film-art";
import { DEFAULT_LOOK, applyLookOverlay, paletteFor, type FilmLook, type Mood } from "./look";
import { drawPuppet, drawPuppetFront, type PuppetColors } from "./puppet";
import { withPastelMarks } from "./pastel";
import { drawWatercolorScene } from "./watercolor";
import { ASPECTS, VIDEO_FPS, mediabunnyEncoder, wrapText, type AspectRatio, type Ctx2D, type EncoderFactory, type ExportProgress, type ExportResult, type StereoBuffer } from "./workspace-video";

export type TimelineFrameOptions = {
  readonly width: number;
  readonly height: number;
  readonly art?: FilmArt | undefined;
  readonly look?: FilmLook | undefined;
  readonly captions?: boolean | undefined;
};

// Every piece of registered art a film refers to, decoded.
export function loadTimelineArt(film: FilmTimeline): Promise<FilmArt> {
  return loadFilmArt({
    plates: film.sets.flatMap((s) => (s.plate ? [s.plate] : [])),
    sheets: film.characters.flatMap((c) => (c.art ? [c.art] : [])),
    pictures: film.props.flatMap((p) => (p.art ? [p.art] : [])),
  });
}

type View = { readonly w: number; readonly h: number; readonly S: number; readonly scale: number; readonly cam: Camera; readonly sx: (x: number) => number; readonly sy: (y: number) => number };

export function drawTimelineFrame(ctx: Ctx2D, film: FilmTimeline, time: number, opts: TimelineFrameOptions): void {
  const { width: w, height: h } = opts;
  const look = opts.look ?? DEFAULT_LOOK;
  const { cut, sceneTime } = cutAt(film, time);
  const shot = cut.shot;
  const set = film.sets.find((s) => s.id === film.scenes.find((sc) => sc.id === shot.scene)?.set);
  const frame = solveScene(film, shot.scene, sceneTime);
  const cam = cameraAt(film, shot, sceneTime, w / h);
  const scale = h / cam.height;
  const view: View = { w, h, S: Math.min(w, h), scale, cam, sx: (x) => (x - cam.cx) * scale + w / 2, sy: (y) => (y - cam.cy) * scale + h / 2 };
  const mood: Mood = set?.interior ? "warm" : frame.rain > 0.3 ? "rain" : (set?.light.level ?? 1) < 0.4 ? "night" : "dawn";
  const pal = paletteFor(mood, look);

  ctx.save();
  if (look.style === "watercolor" || look.style === "pastel") {
    const colorsOf = (a: ActorFrame) => castColors(film, a, opts.art, pal);
    if (look.style === "pastel") withPastelMarks(ctx, w, h, cut.index + 1, time, (marks) => drawWatercolorScene(ctx, view, film, frame, set, colorsOf, marks));
    else drawWatercolorScene(ctx, view, film, frame, set, colorsOf);
    if (opts.captions && shot.caption) drawCaption(ctx, view, shot.caption);
    ctx.restore();
    return;
  }
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h);
  drawSet(ctx, view, set, opts.art, pal, frame);
  const doorways = (set?.plate ? PLATES[set.plate]?.doorways : undefined) ?? [];
  for (const p of frame.props) if (p.kind === "door" || p.kind === "chair") drawFurniture(ctx, view, p, frame, film, doorways);
  for (const a of frame.actors) if (a.actor !== cam.ots?.actor && a.depth < 0.3) contactShadow(ctx, view, a);
  drawCast(ctx, view, film, frame, set, opts.art, pal, look, (a) => a.actor !== cam.ots?.actor, null);
  for (const p of frame.props) if (p.kind === "table") drawFurniture(ctx, view, p, frame, film, doorways);
  for (const p of frame.props) if (p.kind !== "door" && p.kind !== "chair" && p.kind !== "table") drawSmallProp(ctx, view, film, p, opts.art);
  if (cam.ots) {
    // the subject's face on screen, which the foreground shoulder must leave clear
    const target = shot.subject;
    const subject = target && "actor" in target ? frame.actors.find((a) => a.actor === target.actor) : undefined;
    const r = RIG.headR * scale * 1.5;
    const face = subject ? { x0: view.sx(subject.head[0]) - r, x1: view.sx(subject.head[0]) + r, y: view.sy(subject.head[1]) } : null;
    drawCast(ctx, view, film, frame, set, opts.art, pal, look, (a) => a.actor === cam.ots?.actor, { face });
  }
  // Interior plates show the weather through their windows. Screen-space drops would cross the cast.
  if (frame.rain > 0.01 && !set?.interior) drawRain(ctx, view, frame);
  applyLookOverlay(ctx, look, pal, w, h, cut.index + 1);
  if (opts.captions && shot.caption) drawCaption(ctx, view, shot.caption);
  ctx.restore();
}

// ---- the set ------------------------------------------------------------------------------------------------------
function drawSet(ctx: Ctx2D, v: View, set: FilmSet | undefined, art: FilmArt | undefined, pal: ReturnType<typeof paletteFor>, frame: SceneFrame) {
  const plate = set?.plate ? art?.plates.get(set.plate) : undefined;
  // the plate is the stage the actors stand on: it is registered to set coordinates (same scale and position as the
  // cast), so props and actors never drift against the painted architecture; it goes soft as the camera moves in
  const bgScale = v.scale;
  const blur = v.cam.focus * v.S * 0.012;
  ctx.save();
  if (blur > 0.3) ctx.filter = `blur(${blur.toFixed(1)}px)`;
  if (plate) {
    const { spec, image } = plate;
    const pw = spec.width * bgScale, ph = pw * (image.naturalHeight / image.naturalWidth);
    const x = v.w / 2 + (spec.centreX - spec.width / 2 - v.cam.cx) * bgScale;
    const y = v.h / 2 + (0 - v.cam.cy) * bgScale - spec.ground * ph;
    // the plate never moves off its registration; where the frame runs past its edges, its edge pixels are stretched
    // out to the frame's edge, so nothing on the stage ever drifts against the painting
    const iw = image.naturalWidth, ih = image.naturalHeight;
    const L = Math.max(0, x), R = Math.min(v.w, x + pw), T = Math.max(0, y), B = Math.min(v.h, y + ph);
    ctx.drawImage(image, x, y, pw, ph);
    if (x > 0) ctx.drawImage(image, 0, 0, 1, ih, -1, y, x + 2, ph);
    if (x + pw < v.w) ctx.drawImage(image, iw - 1, 0, 1, ih, x + pw - 1, y, v.w - x - pw + 2, ph);
    if (y > 0) ctx.drawImage(image, 0, 0, iw, 1, x, -1, pw, y + 2);
    if (y + ph < v.h) ctx.drawImage(image, 0, ih - 1, iw, 1, x, y + ph - 1, pw, v.h - y - ph + 2);
    // corners: the plate's corner pixel
    for (const [cx, cy, sx, sy] of [[0, 0, 0, 0], [R, 0, iw - 1, 0], [0, B, 0, ih - 1], [R, B, iw - 1, ih - 1]] as const) {
      const w = cx === 0 ? L : v.w - R, h = cy === 0 ? T : v.h - B;
      if (w > 0 && h > 0) ctx.drawImage(image, sx, sy, 1, 1, cx === 0 ? -1 : cx - 1, cy === 0 ? -1 : cy - 1, w + 2, h + 2);
    }
  } else {
    const ground = v.h / 2 + (0 - v.cam.cy) * bgScale;
    const top = ctx.createLinearGradient(0, 0, 0, Math.max(1, ground));
    top.addColorStop(0, set?.interior ? pal.wall : pal.sky[0]);
    top.addColorStop(1, set?.interior ? pal.wood : pal.sky[1]);
    ctx.fillStyle = top;
    ctx.fillRect(0, 0, v.w, v.h);
    ctx.fillStyle = set?.interior ? pal.wood : pal.ground;
    ctx.fillRect(0, ground, v.w, v.h - ground);
    if (frame.rain > 0.2 && !set?.interior) {
      ctx.fillStyle = "rgba(150, 190, 210, .12)";
      ctx.fillRect(0, ground, v.w, v.h - ground);
    }
  }
  ctx.restore();
}

// ---- furniture and props --------------------------------------------------------------------------------------------
const WOOD: readonly [string, string, string] = ["#9a6038", "#5a321d", "#24140d"];
function woodFill(ctx: Ctx2D, x0: number, y0: number, x1: number, y1: number) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0, WOOD[0]);
  g.addColorStop(0.45, WOOD[1]);
  g.addColorStop(1, WOOD[2]);
  return g;
}
function drawFurniture(ctx: Ctx2D, v: View, p: PropFrame, frame: SceneFrame, film: FilmTimeline, doorways: NonNullable<PlateSpec["doorways"]>) {
  const k = v.scale;
  const X = v.sx(p.x), G = v.sy(0);
  ctx.save();
  if (p.kind === "chair") {
    // the backrest stands behind whoever sits, opposite the way they face
    const sitter = frame.actors.find((a) => a.seat === p.prop);
    const back = sitter ? -Math.sign(sitter.facing || 1) : -1;
    ctx.fillStyle = woodFill(ctx, X - 0.05 * k, G - 0.2 * k, X + 0.05 * k, G);
    const { seatY, seatHalf, backTop } = FURNITURE.chair, legH = -seatY - 0.012;
    ctx.fillRect(X - seatHalf * k, G + seatY * k, 2 * seatHalf * k, 0.012 * k); // seat
    ctx.fillRect(X - (seatHalf - 0.005) * k, G - legH * k, 0.008 * k, legH * k); // legs
    ctx.fillRect(X + (seatHalf - 0.013) * k, G - legH * k, 0.008 * k, legH * k);
    ctx.fillRect(X + back * (seatHalf - 0.005) * k - 0.004 * k, G + backTop * k, 0.009 * k, (seatY - backTop) * k); // back post
    ctx.fillRect(X + back * (seatHalf - 0.005) * k - 0.006 * k, G + backTop * k, 0.013 * k, 0.012 * k);
  } else if (p.kind === "table") {
    ctx.fillStyle = woodFill(ctx, X, G - 0.11 * k, X, G);
    ctx.fillRect(X - 0.085 * k, G - 0.11 * k, 0.17 * k, 0.012 * k);
    ctx.fillRect(X - 0.075 * k, G - 0.1 * k, 0.01 * k, 0.1 * k);
    ctx.fillRect(X + 0.065 * k, G - 0.1 * k, 0.01 * k, 0.1 * k);
    ctx.fillStyle = "rgba(255, 220, 170, .3)";
    ctx.fillRect(X - 0.085 * k, G - 0.11 * k, 0.17 * k, 0.002 * k);
  } else if (p.kind === "door") {
    // frame, then the panel turning on its left hinge (seen face-on it narrows as it opens), then its handle
    const { width: dw, height: dh, handle } = doorGeometry(film.props.find((d) => d.id === p.prop)), top = G - dh * k, width = dw * k;
    // in a doorway painted on the plate only the panel is drawn; otherwise a frame and the light behind it too
    if (!doorways.some((d) => Math.abs(d.x - p.x) < 0.005 && Math.abs(d.width - dw) < 0.005 && Math.abs(d.height - dh) < 0.005)) {
      ctx.fillStyle = "#1c120c";
      ctx.fillRect(X - 0.008 * k, top - 0.008 * k, width + 0.016 * k, (dh + 0.008) * k);
      ctx.fillStyle = "rgba(255, 214, 150, .55)";
      ctx.fillRect(X, top, width, dh * k);
    }
    const pw = width * (1 - 0.8 * p.open);
    ctx.fillStyle = woodFill(ctx, X, top, X + pw, G);
    ctx.fillRect(X, top, pw, dh * k);
    ctx.strokeStyle = "rgba(14, 7, 4, .5)";
    ctx.lineWidth = 0.003 * k;
    ctx.strokeRect(X + pw * 0.15, top + 0.03 * k, pw * 0.7, 0.13 * k);
    ctx.fillStyle = "#d9b26a";
    ctx.beginPath();
    ctx.arc(X + pw * (handle[0] / dw), v.sy(handle[1]), 0.006 * k, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawSmallProp(ctx: Ctx2D, v: View, film: FilmTimeline, p: PropFrame, art: FilmArt | undefined) {
  const k = v.scale;
  const spec = film.props.find((x) => x.id === p.prop);
  const picture = spec?.art ? art?.pictures.get(spec.art) : undefined;
  ctx.save();
  ctx.translate(v.sx(p.x), v.sy(p.y));
  ctx.rotate(p.angle);
  if (!p.holder && !p.flying) {
    // resting on the ground: a soft shadow under it
    ctx.fillStyle = "rgba(12, 14, 24, .35)";
    ctx.beginPath();
    ctx.ellipse(0, 0.002 * k, 0.03 * k, 0.005 * k, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  if (p.kind === "photo" || p.kind === "letter") {
    const cw = (p.kind === "photo" ? 0.052 : 0.046) * k, ch = (p.kind === "photo" ? 0.036 : 0.06) * k;
    // held cards sit just above the fingers
    const dy = p.holder ? -ch * 0.45 : -ch * 0.5;
    ctx.shadowColor = "rgba(0,0,0,.35)";
    ctx.shadowBlur = 0.01 * k;
    ctx.fillStyle = "#f6ead0";
    ctx.fillRect(-cw / 2, dy - ch / 2, cw, ch);
    ctx.shadowColor = "transparent";
    if (picture && p.kind === "photo") {
      const b = cw * 0.07;
      const iw = picture.naturalWidth, ih = picture.naturalHeight;
      const r = Math.max((cw - 2 * b) / iw, (ch - 2.6 * b) / ih);
      const sw = (cw - 2 * b) / r, sh = (ch - 2.6 * b) / r;
      ctx.drawImage(picture, (iw - sw) / 2, (ih - sh) / 2, sw, sh, -cw / 2 + b, dy - ch / 2 + b, cw - 2 * b, ch - 2.6 * b);
    } else if (picture) {
      ctx.drawImage(picture, -cw / 2, dy - ch / 2, cw, ch);
    } else {
      ctx.strokeStyle = "rgba(60, 50, 40, .5)";
      ctx.lineWidth = Math.max(1, 0.0015 * k);
      for (let i = 1; i < 5; i++) {
        ctx.beginPath();
        ctx.moveTo(-cw * 0.38, dy - ch / 2 + (ch * i) / 5.5);
        ctx.lineTo(cw * 0.38, dy - ch / 2 + (ch * i) / 5.5);
        ctx.stroke();
      }
    }
  } else if (p.kind === "cup") {
    ctx.fillStyle = "#e8e2d4";
    ctx.fillRect(-0.012 * k, -0.022 * k, 0.024 * k, 0.022 * k);
  } else if (p.kind === "book") {
    ctx.fillStyle = "#6b2f2a";
    ctx.fillRect(-0.02 * k, -0.03 * k, 0.04 * k, 0.03 * k);
  } else if (p.kind === "umbrella") {
    ctx.strokeStyle = "#2a2622";
    ctx.lineWidth = 0.004 * k;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -0.16 * k);
    ctx.stroke();
    ctx.fillStyle = "#283a52";
    ctx.beginPath();
    ctx.ellipse(0, -0.16 * k, 0.11 * k, 0.05 * k, 0, Math.PI, 0);
    ctx.fill();
  }
  ctx.restore();
}

function contactShadow(ctx: Ctx2D, v: View, a: ActorFrame) {
  const k = v.scale;
  const x = v.sx((a.feet.front[0] + a.feet.back[0]) / 2), y = v.sy(0);
  const g = ctx.createRadialGradient(x, y, 0, x, y, 0.07 * k);
  g.addColorStop(0, "rgba(14, 16, 28, .5)");
  g.addColorStop(1, "rgba(14, 16, 28, 0)");
  ctx.save();
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(x, y, 0.07 * k, 0.013 * k, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// ---- the cast: drawn on one layer, lit like its set, laid over it ---------------------------------------------------
let layerCanvas: OffscreenCanvas | undefined;
function castLayer(w: number, h: number): OffscreenCanvasRenderingContext2D | null {
  if (typeof OffscreenCanvas === "undefined") return null;
  if (layerCanvas?.width !== w || layerCanvas.height !== h) layerCanvas = new OffscreenCanvas(w, h);
  const layer = layerCanvas.getContext("2d");
  if (!layer) return null;
  layer.setTransform(1, 0, 0, 1, 0, 0);
  layer.clearRect(0, 0, w, h);
  return layer;
}

// a character's coat when neither its sheet nor its colours give one: a stable colour per place in the cast, never
// shared by two characters. It does not follow the scene's mood palette: weather and light tint the cast through the
// lighting pass, so a character keeps the same coat when it starts to rain.
const IDENTITY_COATS = ["#9b4a3c", "#4d6f96", "#7d6b3a", "#5b4a6e", "#3f7a5c", "#8a5a7a"] as const;
const fallbackCoat = (index: number) => IDENTITY_COATS[Math.max(0, index) % IDENTITY_COATS.length] ?? `hsl(${Math.round((index * 137.5) % 360)} 32% 40%)`;

// The colours a character is drawn in, in every style: its sheet's, else its own, else a stable identity coat.
function castColors(film: FilmTimeline, a: ActorFrame, art: FilmArt | undefined, pal: ReturnType<typeof paletteFor>): PuppetColors {
  const index = film.characters.findIndex((c) => c.id === a.actor);
  const character = film.characters[index];
  const sheet = character?.art ? art?.sheets.get(character.art) : undefined;
  return {
    skin: sheet?.spec.skin ?? character?.colors?.skin ?? pal.skin,
    hair: character?.colors?.hair ?? pal.hair,
    coat: sheet?.spec.coat ?? character?.colors?.coat ?? fallbackCoat(index),
    trousers: character?.colors?.trousers ?? pal.wood,
    outline: pal.figure,
    light: pal.light,
    accent: pal.accent,
  };
}

function drawCast(ctx: Ctx2D, v: View, film: FilmTimeline, frame: SceneFrame, set: FilmSet | undefined, art: FilmArt | undefined, pal: ReturnType<typeof paletteFor>, look: FilmLook, include: (a: ActorFrame) => boolean, foreground: { readonly face: { readonly x0: number; readonly x1: number; readonly y: number } | null } | null) {
  const actors = frame.actors.filter(include);
  if (!actors.length) return;
  const layer = castLayer(v.w, v.h);
  const g: Ctx2D = layer ?? ctx;
  for (const a of actors) {
    const index = film.characters.findIndex((c) => c.id === a.actor);
    const character = film.characters[index];
    const sheet = character?.art ? art?.sheets.get(character.art) : undefined;
    const colors = castColors(film, a, art, pal);
    if (a.depth >= 0.999) continue;
    g.save();
    // in a doorway: smaller and higher as it goes back, fading into the dark, and once past the wall only seen through
    // the opening
    const far = 1 - 0.2 * a.depth;
    if (a.depth > 0) {
      const door = frame.props.find((p) => p.prop === a.door);
      if (door && a.depth > 0.45) {
        const { width, height } = doorGeometry(film.props.find((d) => d.id === door.prop));
        g.beginPath();
        g.rect(v.sx(door.x), v.sy(-height), width * v.scale, (height + 0.02) * v.scale);
        g.clip();
      }
      g.globalAlpha = 1 - Math.min(1, Math.max(0, (a.depth - 0.55) / 0.45)) ** 2;
      g.filter = `brightness(${(1 - 0.45 * a.depth).toFixed(3)})`;
    }
    // facing the camera or away from it, with art for that view (otherwise the profile below)
    const head = a.view === "front" ? sheet?.front : a.view === "back" ? sheet?.back : undefined;
    // the switch between profile and front or back in a doorway: the profile narrows into it and the new view widens
    // out of it, like the in-between drawing of a turn
    const sw = (d: number) => Math.min(1, Math.max(0.35, d));
    const switching = a.depth > 0 ? (a.view === "side" ? sw(1 - (0.65 * a.depth) / VIEW_SWITCH_DEPTH) : sw(0.35 + (0.65 * (a.depth - VIEW_SWITCH_DEPTH)) / 0.1)) : 1;
    if (sheet && head && !(foreground && v.cam.ots)) {
      g.translate(v.sx(a.x), v.sy(-0.03 * a.depth));
      g.scale(switching, 1);
      drawPuppetFront(g, v.scale * far, { ...a.pose, sit: false, hold: null }, colors, sheet.spec, sheet.image, head, a.view === "back" ? "back" : "front", a.depth * 3, a.view === "back" ? sheet.backTorso : sheet.frontTorso, frontReach(a));
      g.restore();
      continue;
    }
    // drawPuppet works in pixels (its line widths have a 1 px floor), so the scale is passed, not applied to the canvas
    let k = v.scale;
    if (foreground && v.cam.ots) {
      // over the shoulder: nearer the lens on the camera's side, seen from behind (turned towards the subject), its
      // head and shoulder inside the frame at the edge and clear of the subject's face
      k = v.scale * 1.2;
      const side = v.cam.ots.side, r = RIG.headR * k, face = foreground.face;
      let hx = side > 0 ? v.w - r * 1.6 : r * 1.6;
      if (face) hx = side > 0 ? Math.max(hx, face.x1 + 0.07 * k) : Math.min(hx, face.x0 - 0.07 * k);
      const hy = (face?.y ?? v.h * 0.4) + r * 1.2;
      g.translate(hx, hy - RIG.headY * k);
      g.scale(-side, 1);
    } else {
      g.translate(v.sx(a.x), v.sy(-0.03 * a.depth));
      k *= far;
      // no front view to show mid-turn: the drawing narrows through the turn (its feet stay planted in the solve)
      g.scale(a.facing * (a.turn > 0 ? Math.abs(Math.cos(Math.PI * a.turn)) : 1) * switching, 1);
    }
    const pose = { ...a.pose, sit: false, hold: null };
    // the shoulder follows what the solver assumed (a character authored with art), even if its sheet failed to load
    drawPuppet(g, k, pose, colors, look.style, index + 1, sheet ? { image: sheet.image, sheet: sheet.spec } : undefined, Boolean(character?.art), Boolean(set?.plate));
    g.restore();
  }
  if (layer) light(ctx, layer, v, set, foreground !== null);
}

// The solved hands as the front and back views see them (screen-left, screen-right; set units from the root): each hand
// on its own side of the body, the higher one first if both are on one side.
function frontReach(a: ActorFrame): [readonly [number, number] | null, readonly [number, number] | null] {
  const out: [readonly [number, number] | null, readonly [number, number] | null] = [null, null];
  for (const h of [a.hands.front, a.hands.back].sort((p, q) => p[1] - q[1])) {
    const i = h[0] < a.x ? 0 : 1;
    out[out[i] ? 1 - i : i] = [h[0] - a.x, h[1]];
  }
  return out;
}

// Light the cast like its set: the key from its side and warmth, a cool fill on the far side, a darker floor bounce at
// the feet, and a soft edge so the figures sit in the paint rather than on it.
function light(ctx: Ctx2D, layer: OffscreenCanvasRenderingContext2D, v: View, set: FilmSet | undefined, foreground: boolean) {
  const rig = set?.light ?? { key: "left", warmth: 0, level: 0.8 };
  const { w, h, S } = v;
  layer.setTransform(1, 0, 0, 1, 0, 0);
  layer.globalCompositeOperation = "source-atop";
  const [x0, y0, x1, y1] = rig.key === "left" ? [0, 0, w, h * 0.7] : rig.key === "right" ? [w, 0, 0, h * 0.7] : rig.key === "top" ? [w / 2, 0, w / 2, h] : [w / 2, h, w / 2, 0];
  const key = layer.createLinearGradient(x0, y0, x1, y1);
  const warm = rig.warmth >= 0 ? `rgba(255, 176, 92, ${(0.24 * rig.warmth).toFixed(3)})` : `rgba(150, 190, 235, ${(-0.22 * rig.warmth).toFixed(3)})`;
  key.addColorStop(0, warm);
  key.addColorStop(0.55, "rgba(255, 255, 255, 0)");
  key.addColorStop(1, `rgba(28, 36, 70, ${(0.2 + 0.25 * (1 - rig.level)).toFixed(3)})`);
  layer.fillStyle = key;
  layer.fillRect(0, 0, w, h);
  const floor = layer.createLinearGradient(0, h * 0.45, 0, h);
  floor.addColorStop(0, "rgba(20, 22, 40, 0)");
  floor.addColorStop(1, set?.interior ? "rgba(70, 36, 18, .34)" : "rgba(20, 22, 40, .38)");
  layer.fillStyle = floor;
  layer.fillRect(0, 0, w, h);
  layer.globalCompositeOperation = "source-over";
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.shadowColor = "rgba(8, 10, 22, .5)";
  ctx.shadowBlur = S * 0.018;
  ctx.shadowOffsetX = S * 0.004;
  ctx.shadowOffsetY = S * 0.006;
  ctx.filter = foreground ? `blur(${(S * 0.008).toFixed(1)}px) brightness(.45) saturate(.6)` : `blur(${(S * 0.0007).toFixed(2)}px)`;
  ctx.drawImage(layer.canvas, 0, 0);
  ctx.restore();
}

function drawRain(ctx: Ctx2D, v: View, frame: SceneFrame) {
  const count = Math.round(150 * frame.rain);
  ctx.save();
  ctx.strokeStyle = `rgba(220,230,240,${(0.18 + 0.2 * frame.rain).toFixed(3)})`;
  ctx.lineWidth = Math.max(1, v.S * 0.002);
  ctx.beginPath();
  let seed = 9173;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const slant = -v.S * (0.006 + 0.02 * frame.wind);
  for (let i = 0; i < count; i++) {
    const x = rnd() * v.w, y = (rnd() * v.h + frame.t * v.h * 1.6) % v.h;
    ctx.moveTo(x, y);
    ctx.lineTo(x + slant, y + v.S * 0.035);
  }
  ctx.stroke();
  ctx.restore();
}

function drawCaption(ctx: Ctx2D, v: View, text: string) {
  const size = Math.round(v.S * 0.042);
  ctx.save();
  ctx.font = `600 ${size}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  const lines = wrapText(ctx, text, v.w * 0.84, 3);
  lines.forEach((line, i) => {
    const y = v.h - v.S * 0.06 - (lines.length - 1 - i) * size * 1.25;
    ctx.lineWidth = size * 0.18;
    ctx.strokeStyle = "rgba(0,0,0,.75)";
    ctx.strokeText(line, v.w / 2, y);
    ctx.fillStyle = "#fff";
    ctx.fillText(line, v.w / 2, y);
  });
  ctx.restore();
}

// ---- export -------------------------------------------------------------------------------------------------------
export type TimelineExportJob = {
  readonly film: FilmTimeline;
  readonly aspect: AspectRatio;
  readonly captions: boolean;
  readonly art?: FilmArt | undefined;
  readonly look?: FilmLook | undefined;
  readonly audio: StereoBuffer;
  readonly signal: AbortSignal;
  readonly onProgress?: ((p: ExportProgress) => void) | undefined;
  readonly encoder?: EncoderFactory | undefined;
};
export async function exportTimelineFilm(job: TimelineExportJob): Promise<ExportResult> {
  const { width, height } = ASPECTS[job.aspect];
  const duration = cutsOf(job.film).duration;
  const totalFrames = Math.max(1, Math.round(duration * VIDEO_FPS));
  const aborted = () => new DOMException("aborted", "AbortError");
  if (job.signal.aborted) throw aborted();
  const canvas: HTMLCanvasElement | OffscreenCanvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
  const ctx = canvas.getContext("2d", { alpha: false }) as Ctx2D | null;
  if (!ctx) throw new Error("Could not create a drawing canvas for the export.");
  const sink = await (job.encoder ?? mediabunnyEncoder)(canvas, { width, height });
  try {
    const samplesPerFrame = job.audio.sampleRate / VIDEO_FPS;
    let audioFrom = 0;
    for (let frame = 0; frame < totalFrames; frame++) {
      drawTimelineFrame(ctx, job.film, frame / VIDEO_FPS, { width, height, art: job.art, look: job.look, captions: job.captions });
      await sink.addFrame(frame / VIDEO_FPS, 1 / VIDEO_FPS);
      const done = frame + 1;
      if (done % VIDEO_FPS === 0 || done === totalFrames) {
        const to = Math.min(job.audio.left.length, Math.round(done * samplesPerFrame));
        if (to > audioFrom) await sink.addAudio(job.audio, audioFrom, to);
        audioFrom = to;
        job.onProgress?.({ phase: "render", frame: done, totalFrames });
        await new Promise<void>((r) => setTimeout(r, 0));
        if (job.signal.aborted) throw aborted();
      }
    }
    job.onProgress?.({ phase: "finalize", frame: totalFrames, totalFrames });
    const bytes = await sink.finalize();
    if (job.signal.aborted) throw aborted();
    return { bytes, durationSeconds: totalFrames / VIDEO_FPS, totalFrames };
  } catch (e) {
    await sink.cancel().catch(() => {});
    if (job.signal.aborted) throw aborted();
    throw e;
  }
}
export { RIG };

// measureFilm one scene at a time, yielding to the page between scenes so a long film never freezes the tab.
// shortcut: two shots of one scene with another scene's shot between them count as a continuous cut if their times
// meet; measure in a worker over the whole film if that ever misreports.
// `frameSize` is the picture the film will be exported at, so on-screen gaps are in real pixels.
export async function measureFilmInSteps(film: FilmTimeline, onProgress?: (done: number, total: number) => void, frameSize?: { readonly width: number; readonly height: number }): Promise<FilmMetrics> {
  const parts: FilmMetrics[] = [];
  for (const [i, scene] of film.scenes.entries()) {
    onProgress?.(i, film.scenes.length);
    await new Promise<void>((r) => setTimeout(r, 0));
    parts.push(measureFilm({ ...film, scenes: [scene], shots: film.shots.filter((s) => s.scene === scene.id) }, VIDEO_FPS, frameSize));
  }
  onProgress?.(film.scenes.length, film.scenes.length);
  const merged = parts.reduce<Record<string, unknown> | null>((acc, m) => (acc ? mergeMetrics(acc, m) : { ...m }), null) ?? { ...measureFilm({ ...film, scenes: [], shots: [] }, VIDEO_FPS, frameSize) };
  return { ...(merged as FilmMetrics), issues: validateTimeline(film) };
}
// Per-scene metrics combined field by field, so new measures combine without changes here: a "max…" takes the larger,
// a part with an "at" keeps the one whose max is larger, every other number (frames, totals, counts) adds up.
function mergeMetrics(a: Record<string, unknown>, b: object): Record<string, unknown> {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const x = a[k];
    if (typeof v === "number" && typeof x === "number") out[k] = k.startsWith("max") ? Math.max(x, v) : x + v;
    else if (v && x && typeof v === "object" && typeof x === "object" && !Array.isArray(v)) {
      const p = v as Record<string, unknown>, q = x as Record<string, unknown>;
      out[k] = "at" in p ? (Number(p.max) > Number(q.max) ? p : q) : mergeMetrics(q, p);
    }
  }
  return out;
}
