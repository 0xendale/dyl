// Drawing an accepted rig scene (docs/FILM_RESOURCES.md) on a Canvas 2D, for preview and MP4 export alike. Everything
// read from the companion is validated again here before any part is decoded; parts are only ever decoded as images
// (never inserted as markup), from object URLs that are revoked once decoded.
import { blinkAt, hashText } from "./choreography";
import { castProblems, composeDesign, resourceProblems, sceneProblems, solve, type Cast, type Design, type RigResource, type RigScene } from "./rig-kit.mjs";

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type RigFrame = { readonly design: Design; readonly scene: RigScene; readonly bitmaps: ReadonlyMap<string, CanvasImageSource> };
// One part's SVG text → a drawable bitmap at w×h device pixels (shade: the far-side darkened copy).
export type Rasterize = (svg: string, w: number, h: number, shade: boolean) => Promise<CanvasImageSource>;

export class RigError extends Error {}
const DECODE_MS = 5000;

export const rasterizeSvg: Rasterize = async (svg, w, h, shade) => {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const img = new Image(w, h);
    img.src = url;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([img.decode(), new Promise((_, reject) => (timer = setTimeout(() => reject(new RigError("decode timed out")), DECODE_MS)))]).finally(() => clearTimeout(timer));
    const c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
    const x = c.getContext("2d") as Ctx2D | null;
    if (!x) throw new RigError("no canvas");
    x.drawImage(img, 0, 0, w, h);
    if (shade) {
      x.globalCompositeOperation = "source-atop";
      x.fillStyle = "rgba(40,22,34,0.22)";
      x.fillRect(0, 0, w, h);
    }
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
};

// The parts drawn with a shaded far-side copy (rig-kit solve: back arm and back leg).
const SHADED = new Set(["upperArm", "forearm", "handRelaxed", "handOpen", "handGrip", "leg"]);

// Validates a scene with its cast and decodes every part it can draw. Throws RigError with the problems otherwise.
export async function loadRigFrame(scene: unknown, cast: { readonly [role: string]: unknown }, rasterize: Rasterize = rasterizeSvg): Promise<RigFrame> {
  const problems = [...sceneProblems(scene), ...Object.values(cast).flatMap((r) => resourceProblems(r))];
  if (problems.length) throw new RigError(problems.slice(0, 5).join("; "));
  const s = scene as RigScene, c = cast as unknown as Cast;
  const more = castProblems(s, c);
  if (more.length) throw new RigError(more.slice(0, 5).join("; "));
  const design = composeDesign(c);
  const bitmaps = new Map<string, CanvasImageSource>();
  for (const [id, p] of Object.entries(design.parts)) {
    const r = p.raster ?? 2, w = Math.round(p.size[0] * r), h = Math.round(p.size[1] * r);
    bitmaps.set(id, await rasterize(p.svg, w, h, false));
    if (SHADED.has(id)) bitmaps.set(`${id}#shade`, await rasterize(p.svg, w, h, true));
  }
  return { design, scene: s, bitmaps };
}
export type { RigResource, RigScene };

// One frame at `t` seconds into the scene: paper, the parts in order with a soft paper shadow, then the grain.
export function drawRigFrame(ctx: Ctx2D, W: number, H: number, frame: RigFrame, t: number): void {
  const { design, scene, bitmaps } = frame;
  const solved = solve(design, scene, Math.max(0, Math.min(scene.duration, t)), (time, key) => blinkAt(time, hashText(key)));
  const k = Math.min(W / design.location.size[0], H / design.location.size[1]) * solved.camera.zoom;
  const [cx, cy] = solved.camera.at;
  const u = Math.min(W / 1280, H / 720);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = design.paper;
  ctx.fillRect(0, 0, W, H);
  for (const it of solved.items) {
    const p = design.parts[it.part]!;
    const img = bitmaps.get(it.shade ? `${it.part}#shade` : it.part);
    if (!img) continue;
    ctx.setTransform(k, 0, 0, k, W / 2 - k * cx, H / 2 - k * cy);
    ctx.translate(it.x, it.y);
    ctx.rotate(it.rot);
    ctx.scale(it.sx, it.sy);
    const lit = p.shadow !== false;
    ctx.shadowColor = lit ? "rgba(50,28,20,0.3)" : "transparent";
    ctx.shadowBlur = lit ? 5 * u : 0;
    ctx.shadowOffsetX = lit ? 2 * u : 0;
    ctx.shadowOffsetY = lit ? 3 * u : 0;
    ctx.drawImage(img, -p.pivot[0], -p.pivot[1], p.size[0], p.size[1]);
  }
  ctx.shadowColor = "transparent";
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const grain = design.grain && bitmaps.get(design.grain);
  if (grain) {
    ctx.globalCompositeOperation = "multiply";
    ctx.drawImage(grain, 0, 0, W, H);
    ctx.globalCompositeOperation = "source-over";
  }
  ctx.restore();
}
