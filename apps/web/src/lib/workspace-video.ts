// A film's shot plan turned into a playable, exportable video in the browser: a parser for the plain-text plan, a
// deterministic Canvas 2D storyboard renderer, a 48 kHz stereo soundtrack (procedural score and sound-cue Foley,
// optional narration per shot and one music track, mixed in plain JS so it is identical in preview and export), and
// an H.264 + AAC MP4 encoder through mediabunny 1.62.1 (MPL-2.0; see /third-party-notices.txt).
//
// The plan text is never changed or stored here. Same plan + same settings → same frames and the same samples.

import type { BufferTarget, Mp4OutputFormat, Output } from "mediabunny";
import { beatSecondsOf, beatWeights, choreograph, ease, gestureOf, type CharacterPoseName } from "./choreography";
import { DEFAULT_LOOK, applyLookOverlay, paletteFor, type FilmLook, type Mood, type ScenePalette } from "./look";
import { PLANE_RATES, drawForegroundPlane, drawMidPlane } from "./planes";
import { drawPuppet, heldPropOf } from "./puppet";
import { drawRigFrame, type RigFrame } from "./rig-render";
import { fieldOf, HEADING, planDrafts, SCENE_HEAD, strip, type Draft, type Field } from "./plan-shots.mjs";

export const VIDEO_FPS = 30;
export const SAMPLE_RATE = 48000;
export const VIDEO_BITRATE = 4_000_000;
export const AUDIO_BITRATE = 128_000;
export const MIN_SHOT_SECONDS = 1.5;
export const MAX_SHOT_SECONDS = 15;
export const DEFAULT_SHOT_SECONDS = 4;

export type Framing = "wide" | "medium" | "close";
export type AspectRatio = "16:9" | "9:16";
export type SceneSetting = "interior" | "porch" | "water" | "street" | "workspace" | "nature";
export type SceneProp = "window" | "door" | "letter" | "photo" | "cup" | "lamp" | "table" | "book" | "umbrella" | "boat" | "chime" | "phone" | "tree" | "kite" | "mirror";
export type CharacterPose = "hands" | "sitting" | "walking" | "talking" | "standing";
export type CameraMotion = "push-in" | "pull-out" | "pan-left" | "pan-right" | "static";
export type WorkspaceMaterialContext = {
  readonly filmTitle?: string | undefined;
  readonly brief?: string | undefined;
  readonly scriptTitle?: string | undefined;
  readonly scriptText?: string | undefined;
};
export const ASPECTS: Readonly<Record<AspectRatio, { readonly width: number; readonly height: number }>> = { "16:9": { width: 1280, height: 720 }, "9:16": { width: 720, height: 1280 } };

export type ParsedWorkspaceShot = {
  readonly shotNumber: number;
  readonly id: string;
  readonly title: string;
  readonly framing: Framing;
  readonly durationSeconds: number;
  readonly action: string;
  readonly continuity: string;
  readonly soundCue: string;
  readonly caption: string;
  readonly sceneHeading?: string | undefined;
  readonly setting?: SceneSetting | undefined;
  readonly props?: readonly SceneProp[] | undefined;
  readonly characterCount?: number | undefined;
  readonly pose?: CharacterPose | undefined;
  readonly cameraMotion?: CameraMotion | undefined;
  readonly scriptExcerpt?: string | undefined;
  readonly materialTags?: readonly string[] | undefined;
  // the plan's "Choreography:" line (beat seconds and a gesture), when it has one
  readonly choreography?: string | undefined;
};
export type ParsedShotPlan = { readonly shots: readonly ParsedWorkspaceShot[]; readonly soundNotes: string; readonly continuityNotes: string };

// ---- parsing --------------------------------------------------------------------------------------------------

export const clampDuration = (s: number) => Math.round(Math.min(MAX_SHOT_SECONDS, Math.max(MIN_SHOT_SECONDS, s)) * 10) / 10;
const SILENCE = /\b(silence|silent|mute|muted|no sound)\b|im lặng|lặng im|tắt tiếng|không âm thanh|không tiếng/iu;
export const isSilenceCue = (cue: string) => SILENCE.test(cue);

export function framingOf(text: string): Framing | null {
  if (/\b(close[- ]?ups?|close|cu|ecu|macro|insert|detail)\b|cận/iu.test(text)) return "close";
  if (/\b(wide|establishing|long shot|ws|ls|aerial)\b|toàn cảnh|cảnh rộng|viễn/iu.test(text)) return "wide";
  if (/\b(medium|mid|ms|mcu|two[- ]shot|waist)\b|trung/iu.test(text)) return "medium";
  return null;
}

export function settingOf(text: string): SceneSetting {
  if (/\b(porch|veranda|balcony|courtyard|yard|patio|terrace|garden)\b|hiên|mái hiên|sân|ban công|vườn/iu.test(text)) return "porch";
  if (/\b(sea|ocean|beach|shore|coast|river|lake|harbor|harbour|port|pier|dock|bridge|boat|water)\b|biển|sông|hồ|bờ|bến|cảng|cầu|thuyền|mặt nước/iu.test(text)) return "water";
  if (/\b(desk|office|studio|classroom|school|library|study|workshop)\b|bàn làm việc|văn phòng|phòng học|lớp học|trường|thư viện|xưởng/iu.test(text)) return "workspace";
  if (/\b(int\.|interior|indoors?|room|kitchen|bedroom|hallway|corridor|house|home|living|parlor|window|door|sill|ceiling|wall)\b|nội|trong nhà|phòng|bếp|nhà|cửa sổ|cửa|bàn|tường/iu.test(text)) return "interior";
  if (/\b(street|road|alley|lane|city|town|market|station|train|bus|cafe|shop|sidewalk|crosswalk)\b|phố|đường|hẻm|ngõ|chợ|ga|tàu|quán|vỉa hè/iu.test(text)) return "street";
  return "nature";
}

const PROP_PATTERNS: readonly [SceneProp, RegExp][] = [
  ["window", /\b(windows?|sill|curtains?|glass|pane)\b|cửa sổ|khung cửa|rèm|bệ cửa/iu],
  ["door", /\b(doors?|doorway|gate|handle|knob|threshold|latch)\b|cánh cửa|cửa(?!\s*sổ)|tay nắm|cổng/iu],
  ["letter", /\b(letters?|paper|note|envelope|postcard|page)\b|lá thư|bức thư|thư|giấy|phong bì/iu],
  ["photo", /\b(photographs?|photos?)\b|tấm ảnh|bức ảnh/iu],
  ["cup", /\b(cups?|tea|teacup|coffee|mug|glass|bowl|kettle)\b|tách|chén|trà|cà phê|ly|ấm trà/iu],
  ["lamp", /\b(lamps?|lanterns?|candles?|lightbulb|hearth|fireplace)\b|đèn|lồng đèn|ngọn nến|nến|bếp lửa/iu],
  ["table", /\b(tables?|desk|chair|bench|stool|counter)\b|chiếc bàn|bàn|ghế/iu],
  ["book", /\b(books?|notebook|diary|journal|pen|pencil)\b|cuốn sách|sách|vở|nhật ký|cây bút|bút/iu],
  ["umbrella", /\b(umbrellas?|parasol|raincoat)\b|chiếc ô|cây dù|ô|dù|áo mưa/iu],
  ["boat", /\b(boats?|ship|ferry|canoe|sail|oar)\b|con thuyền|thuyền|tàu|đò|mái chèo/iu],
  ["chime", /\b(chimes?|wind ?chime|bells?|clock|watch)\b|chuông gió|chuông|đồng hồ/iu],
  ["phone", /\b(phones?|smartphone|screen|call)\b|điện thoại|màn hình/iu],
  ["kite", /\b(kites?|balloon)\b|cánh diều|diều|bóng bay/iu],
  ["mirror", /\b(mirrors?|reflection)\b|tấm gương|gương|phản chiếu/iu],
  ["tree", /\b(trees?|branch|leaves|leaf|flower|forest|bamboo|pine)\b|cây|cành|lá|hoa|rừng|tre/iu],
];
export function propsOf(text: string): SceneProp[] {
  const out: SceneProp[] = [];
  for (const [prop, re] of PROP_PATTERNS) {
    if (re.test(text)) out.push(prop);
    if (out.length >= 8) break;
  }
  return out;
}

export function poseOf(text: string, framing: Framing): CharacterPose {
  if (framing === "close" && /\b(hands?|fingers?|palm|hold|holding|fold|folding|unfold|open|opening|write|writing|touch|grip|handle|letter|paper|cup)\b|đôi tay|bàn tay|ngón tay|cầm|nắm|gấp|mở|viết|chạm/iu.test(text)) return "hands";
  if (/\b(sit|sits|sitting|sat|seated|kneel|crouch|bench|chair)\b|ngồi|quỳ/iu.test(text)) return "sitting";
  if (/\b(walk|walks|walking|run|runs|running|step|steps|stepping|pace|cross|enter|leave|approach)\b|đi|bước|chạy|tiến|rời|vào/iu.test(text)) return "walking";
  if (/\b(say|says|speak|speaking|talk|talking|whisper|call|ask|answer|tell|laugh|smile)\b|nói|kể|hỏi|đáp|thì thầm|gọi|cười/iu.test(text)) return "talking";
  return "standing";
}

export function characterCountOf(text: string): number {
  if (/\b(empty room|no one|nobody|unoccupied|landscape only|still life)\b|không bóng người|phòng trống|tĩnh vật/iu.test(text)) return 0;
  if (/\b(crowd|group|family|three|everyone|children|people|villagers)\b|đám đông|gia đình|mọi người|ba người|nhiều người|làng/iu.test(text)) return 3;
  if (/\b(two|both|couple|pair|together|mother and|father and|grandmother and|with her|with him|each other|two[- ]shot)\b|hai người|cả hai|cùng nhau|hai bà cháu|hai mẹ con|hai cha con|đối diện/iu.test(text)) return 2;
  return 1;
}

export function cameraMotionOf(text: string): CameraMotion {
  if (/\b(push[- ]?in|zoom in|dolly in|move closer|creep in)\b|tiến vào|đẩy máy|zoom gần/iu.test(text)) return "push-in";
  if (/\b(pull[- ]?out|pull back|zoom out|dolly out|wide out)\b|lùi máy|kéo máy ra/iu.test(text)) return "pull-out";
  if (/\b(pan left|track left|sweep left)\b|lia trái/iu.test(text)) return "pan-left";
  if (/\b(pan right|track right|sweep right)\b|lia phải/iu.test(text)) return "pan-right";
  return "static";
}

const number = (s: string) => Number(s.replace(",", "."));
// "4s", "4 sec", "3.5 giây", or (in a duration field / shot header) a bare "3.0"
function durationOf(text: string, bare: boolean): number | null {
  const unit = /(\d+(?:[.,]\d+)?)\s*(?:s|secs?|seconds?|giây|")(?![a-z])/iu.exec(text);
  if (unit) return number(unit[1]!);
  const plain = bare ? /(?:^|[\s·|,(:])(\d{1,2}(?:[.,]\d+)?)(?=$|[\s·|,)])/u.exec(text) : null;
  return plain ? number(plain[1]!) : null;
}

type ScriptScene = { readonly heading: string; readonly body: string; readonly quote: string };

function parseScriptScenes(scriptText?: string, brief?: string): ScriptScene[] {
  const source = [scriptText?.trim(), brief?.trim()].filter(Boolean).join("\n\n");
  if (!source) return [];
  const lines = source.replace(/\r\n?/gu, "\n").split("\n");
  const scenes: { heading: string; lines: string[] }[] = [];
  let current: { heading: string; lines: string[] } | null = null;
  for (const raw of lines) {
    const clean = strip(raw);
    if (!clean) continue;
    if (SCENE_HEAD.test(raw) || (HEADING.test(raw) && !fieldOf(raw))) {
      current = { heading: clean.replace(/^#{1,6}\s*/, ""), lines: [] };
      scenes.push(current);
      continue;
    }
    if (!current) {
      current = { heading: "", lines: [] };
      scenes.push(current);
    }
    current.lines.push(clean);
  }
  if (scenes.length === 1 && !scenes[0]!.heading && source.includes("\n\n")) {
    const paras = source
      .replace(/\r\n?/gu, "\n")
      .split(/\n\s*\n/u)
      .map((p) => p.split("\n").map(strip).filter(Boolean).join(" "))
      .filter(Boolean);
    if (paras.length > 1) {
      return paras.map((body, idx) => {
        const q = /[“"«]([^”"»]{2,160})[”"»]/u.exec(body);
        return { heading: `Scene ${idx + 1}`, body, quote: q?.[1]?.trim() ?? "" };
      });
    }
  }
  return scenes
    .filter((s) => s.heading || s.lines.length > 0)
    .map((s) => {
      const body = s.lines.join(" ").trim();
      const q = /[“"«]([^”"»]{2,160})[”"»]/u.exec(body);
      return { heading: s.heading, body, quote: q?.[1]?.trim() ?? "" };
    });
}

function matchScriptScene(scenes: readonly ScriptScene[], shotIndex: number, totalShots: number, shotText: string): ScriptScene | null {
  if (scenes.length === 0) return null;
  const words = shotText
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3);
  let bestIndex = Math.min(scenes.length - 1, Math.floor((shotIndex * scenes.length) / Math.max(1, totalShots)));
  let bestScore = 0;
  scenes.forEach((sc, idx) => {
    const hay = `${sc.heading} ${sc.body}`.toLowerCase();
    let score = 0;
    for (const w of words) if (hay.includes(w)) score++;
    if (score > bestScore + 1) {
      bestScore = score;
      bestIndex = idx;
    }
  });
  return scenes[bestIndex] ?? null;
}

function buildShot(
  d: Draft,
  index: number,
  totalShots: number,
  extra: { sound: string[]; continuity: string[] },
  scenes: readonly ScriptScene[],
  context?: WorkspaceMaterialContext,
): ParsedWorkspaceShot {
  const fields: Partial<Record<Field, string[]>> = {};
  const loose: string[] = [];
  let last: Field | null = null;
  for (const raw of d.lines) {
    const f = fieldOf(raw);
    if (f) {
      (fields[f[0]] ??= []).push(f[1]);
      last = f[0];
    } else if (strip(raw)) {
      // an indented continuation belongs to the field above it
      if (last && /^\s{2,}|^\s*[-*+•]\s/u.test(raw) && last !== "other") (fields[last] ??= []).push(strip(raw));
      else loose.push(strip(raw));
    }
  }
  const get = (f: Field) => (fields[f] ?? []).filter(Boolean).join(" ").trim();
  const head = strip(d.head).replace(/^[\s:.)·—–|-]+/u, "").replace(/[*_]+$/u, "").trim();
  const rawAction = get("action") || loose.join(" ").trim();
  const matchedScene = matchScriptScene(scenes, index, totalShots, `${head} ${rawAction} ${get("scene")} ${get("props")}`);
  const sceneHeading = get("scene") || d.sceneHeading || matchedScene?.heading || undefined;
  const action = rawAction || matchedScene?.body.split(/(?<=[.!?。])\s/u)[0]?.trim() || head;
  const soundCue = [get("sound"), ...extra.sound].filter(Boolean).join("; ");
  const title = (get("title") || head.replace(/\(([^)]*)\)/gu, "").replace(/(?:^|[\s·|,])\d+(?:[.,]\d+)?\s*(?:s|secs?|seconds?|giây)?(?=$|[\s·|,])/giu, " ").replace(/[·|,—–-]\s*$/u, "").replace(/\s+/gu, " ").trim() || action.split(/[.!?。]/u)[0]?.slice(0, 60).trim() || `Shot ${d.n}`).slice(0, 120);
  const duration = durationOf(get("duration"), true) ?? durationOf(head, true) ?? durationOf(d.lines.join(" "), false) ?? DEFAULT_SHOT_SECONDS;
  const explicitCaption = get("caption").replace(/^[“"«]|[”"»]$/gu, "");
  const quote = /[“"«]([^”"»]{2,160})[”"»]/u.exec(get("caption") || rawAction);
  const fallbackQuote = !explicitCaption && !quote && context ? matchedScene?.quote : "";
  const caption = (explicitCaption || quote?.[1] || fallbackQuote || action.split(/(?<=[.!?])\s/u)[0] || title).trim().slice(0, 160);
  const framing = framingOf(get("framing")) ?? framingOf(d.head) ?? framingOf(action) ?? (["wide", "medium", "close"] as const)[index % 3]!;

  // Combine shot fields + matched script scene + brief for rich visual material extraction
  const shotMaterialText = [sceneHeading, title, action, get("props"), get("continuity"), soundCue].filter(Boolean).join(" ");
  const fullMaterialText = [shotMaterialText, matchedScene?.heading, matchedScene?.body, context?.brief, context?.filmTitle].filter(Boolean).join(" ");
  const setting = settingOf(shotMaterialText) !== "nature" ? settingOf(shotMaterialText) : settingOf(fullMaterialText);
  const sceneMaterialText = [shotMaterialText, matchedScene?.heading, matchedScene?.body].filter(Boolean).join(" ");
  const ownProps = propsOf(shotMaterialText);
  const props = ownProps.length ? ownProps : propsOf(sceneMaterialText);
  const pose = poseOf(shotMaterialText, framing);
  const characterCount = characterCountOf(sceneMaterialText);
  const cameraMotion = cameraMotionOf(`${get("framing")} ${d.head} ${action}`);
  const scriptExcerpt = matchedScene?.body ? matchedScene.body.slice(0, 180) : context?.brief ? strip(context.brief).slice(0, 180) : undefined;
  const materialTags = [
    setting,
    ...(sceneHeading ? [sceneHeading.slice(0, 36)] : []),
    ...props,
    pose !== "standing" ? pose : null,
    cameraMotion !== "static" ? cameraMotion : null,
  ].filter((x): x is string => Boolean(x));
  const choreography = get("choreography");

  return {
    shotNumber: index + 1,
    id: `shot-${index + 1}`,
    title,
    framing,
    durationSeconds: clampDuration(Number.isFinite(duration) && duration > 0 ? duration : DEFAULT_SHOT_SECONDS),
    action,
    continuity: [get("continuity"), ...extra.continuity].filter(Boolean).join(" "),
    soundCue,
    caption,
    ...(sceneHeading ? { sceneHeading } : {}),
    setting,
    props,
    characterCount,
    pose,
    cameraMotion,
    ...(scriptExcerpt ? { scriptExcerpt } : {}),
    materialTags,
    ...(choreography ? { choreography } : {}),
  };
}

// Any saved plan text → its shots in order. Text with no "Shot N" headers is read as numbered items, and failing
// that as paragraphs (or sentences of one long paragraph), so a non-blank plan always has at least one shot.
export function parseShotPlanDocument(content: string, context?: WorkspaceMaterialContext): ParsedShotPlan {
  const { drafts: sliced, notes, byShot } = planDrafts(content);
  const scenes = parseScriptScenes(context?.scriptText, context?.brief);
  const shots = sliced.map((d, i) => buildShot(d, i, sliced.length, { sound: byShot.sound.get(d.n) ?? [], continuity: byShot.continuity.get(d.n) ?? [] }, scenes, context));
  return { shots, soundNotes: notes.sound.join("\n"), continuityNotes: notes.continuity.join("\n") };
}

// ---- timeline ---------------------------------------------------------------------------------------------------

export type TimedShot = { readonly shot: ParsedWorkspaceShot; readonly startFrame: number; readonly frames: number; readonly start: number; readonly duration: number };
// Frame-quantised, so the picture and the 48 kHz samples (1600 per frame) stay aligned exactly.
export function timeline(shots: readonly ParsedWorkspaceShot[]): { readonly shots: readonly TimedShot[]; readonly totalFrames: number; readonly duration: number } {
  let f = 0;
  const out = shots.map((shot) => {
    const frames = Math.max(1, Math.round(shot.durationSeconds * VIDEO_FPS));
    const t = { shot, startFrame: f, frames, start: f / VIDEO_FPS, duration: frames / VIDEO_FPS };
    f += frames;
    return t;
  });
  return { shots: out, totalFrames: f, duration: f / VIDEO_FPS };
}
export const shotAt = (tl: readonly TimedShot[], time: number): TimedShot | undefined => tl.find((s) => time < s.start + s.duration) ?? tl[tl.length - 1];

// ---- Canvas 2D rendering ----------------------------------------------------------------------------------------

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
// A local picture or clip that replaces the drawn scene of one shot. For a clip, the caller seeks it first.
export type ShotVisual = { readonly kind: "image" | "video"; readonly source: CanvasImageSource; readonly width: number; readonly height: number };
// `look` (style + palette) defaults to DEFAULT_LOOK; `narrationSeconds` is the length of narration attached to the
// shot, which then sets when a speaking character's mouth moves instead of the caption's length.
export type FrameOptions = {
  readonly width: number;
  readonly height: number;
  readonly captions: boolean;
  readonly visual?: ShotVisual | null | undefined;
  readonly look?: FilmLook | undefined;
  readonly narrationSeconds?: number | undefined;
  // an accepted rig scene chosen for this shot (docs/FILM_RESOURCES.md); drawn instead of the procedural scene
  readonly rig?: RigFrame | undefined;
};

export const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};
export const rng = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
export type { Mood } from "./look";
export const MOODS: readonly Mood[] = ["night", "rain", "dawn", "warm", "cool", "neutral"];
// The text a shot's look is read from (mood, and setting/props/pose when the plan did not name them).
export const shotText = (shot: ParsedWorkspaceShot) => `${shot.sceneHeading ?? ""} ${shot.title} ${shot.action} ${shot.continuity} ${shot.soundCue} ${shot.scriptExcerpt ?? ""}`;
export const shotMood = (shot: ParsedWorkspaceShot): Mood => moodOf(shotText(shot));
export function moodOf(text: string): Mood {
  const t = text.toLowerCase();
  if (/rain|mưa|storm|bão|drizzle/u.test(t)) return "rain";
  if (/night|đêm|moon|trăng|dark|tối/u.test(t)) return "night";
  if (/dawn|sunrise|bình minh|sáng sớm|morning|buổi sáng/u.test(t)) return "dawn";
  if (/sunset|hoàng hôn|warm|ấm|fire|lửa|evening|chiều|lamp|đèn/u.test(t)) return "warm";
  if (/sea|biển|ocean|snow|tuyết|cold|lạnh|winter|river|sông/u.test(t)) return "cool";
  return "neutral";
}
const ZOOM: Record<Framing, number> = { wide: 1, medium: 1.55, close: 2.35 };

function roundRect(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
// Greedy word wrap with the context's own metrics.
export function wrapText(ctx: Pick<Ctx2D, "measureText">, text: string, maxWidth: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line);
      line = word;
      if (lines.length === maxLines) break;
    } else line = next;
  }
  if (line && lines.length < maxLines) lines.push(line);
  else if (line && lines.length === maxLines) lines[maxLines - 1] = `${lines[maxLines - 1]!.replace(/[.,;:]?$/u, "")}…`;
  return lines;
}

// Expressive close-up insert of hands interacting with the scene's focal prop (letter, door handle, teacup, book).
function drawHandsInsert(ctx: Ctx2D, S: number, t: number, pal: ScenePalette, props: readonly SceneProp[], text: string) {
  const breathe = Math.sin(t * 2.1) * S * 0.004;
  const hasDoor = props.includes("door") || /door|handle|knob|cửa|tay nắm/iu.test(text);
  const hasCup = !hasDoor && (props.includes("cup") || /cup|tea|coffee|tách|trà|chén/iu.test(text));

  if (hasDoor) {
    // Door panel edge + brass escutcheon + handle + hand gripping it
    ctx.fillStyle = pal.wood;
    roundRect(ctx, -S * 0.22, -S * 0.62, S * 0.44, S * 0.56, S * 0.015);
    ctx.fill();
    ctx.fillStyle = pal.accent;
    roundRect(ctx, -S * 0.04, -S * 0.44, S * 0.08, S * 0.16, S * 0.015);
    ctx.fill();
    // Handle bar turning slightly
    const turn = Math.sin(t * 1.6) * 0.08;
    ctx.save();
    ctx.translate(0, -S * 0.36);
    ctx.rotate(turn);
    roundRect(ctx, -S * 0.02, -S * 0.018, S * 0.16, S * 0.036, S * 0.014);
    ctx.fill();
    ctx.restore();
    // Hand reaching from the right onto the handle
    ctx.fillStyle = pal.figure;
    ctx.strokeStyle = pal.figure;
    ctx.lineCap = "round";
    ctx.lineWidth = S * 0.036;
    ctx.beginPath();
    ctx.moveTo(S * 0.28, -S * 0.24 + breathe);
    ctx.lineTo(S * 0.08, -S * 0.35 + breathe);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(S * 0.06, -S * 0.355 + breathe, S * 0.042, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  // Tabletop surface
  ctx.fillStyle = pal.wood;
  roundRect(ctx, -S * 0.36, -S * 0.28, S * 0.72, S * 0.24, S * 0.015);
  ctx.fill();

  if (hasCup) {
    // Ceramic teacup + saucer + rising steam + hands cradling
    ctx.fillStyle = pal.light;
    roundRect(ctx, -S * 0.09, -S * 0.41 + breathe, S * 0.18, S * 0.13, S * 0.025);
    ctx.fill();
    // Steam wisps
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = S * 0.006;
    for (const side of [-1, 0, 1]) {
      ctx.beginPath();
      const sx = side * S * 0.035;
      ctx.moveTo(sx, -S * 0.43);
      ctx.quadraticCurveTo(sx + Math.sin(t * 2.5 + side) * S * 0.02, -S * 0.49, sx - Math.sin(t * 2 + side) * S * 0.015, -S * 0.55);
      ctx.stroke();
    }
  } else {
    // Unfolding letter / paper / book with written lines
    const open = 0.85 + 0.15 * Math.sin(t * 1.4);
    ctx.fillStyle = pal.light;
    roundRect(ctx, -S * 0.16 * open, -S * 0.46 + breathe, S * 0.32 * open, S * 0.21, S * 0.01);
    ctx.fill();
    ctx.strokeStyle = pal.hill;
    ctx.lineWidth = S * 0.004;
    for (let i = 0; i < 4; i++) {
      const ly = -S * 0.41 + i * S * 0.035 + breathe;
      ctx.beginPath();
      ctx.moveTo(-S * 0.11 * open, ly);
      ctx.lineTo(S * (0.09 - (i % 2) * 0.04) * open, ly);
      ctx.stroke();
    }
  }

  // Two hands framing the object
  ctx.fillStyle = pal.figure;
  ctx.strokeStyle = pal.figure;
  ctx.lineCap = "round";
  ctx.lineWidth = S * 0.034;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * S * 0.28, -S * 0.2 + breathe);
    ctx.lineTo(side * S * 0.12, -S * 0.33 + breathe);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(side * S * 0.11, -S * 0.34 + breathe, S * 0.036, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawInteriorOrWorkspace(
  ctx: Ctx2D,
  setting: SceneSetting,
  props: readonly SceneProp[],
  pal: ScenePalette,
  mood: Mood,
  S: number,
  w: number,
  h: number,
  horizon: number,
  local: number,
) {
  // Back wall
  const wallGrad = ctx.createLinearGradient(0, 0, 0, horizon);
  wallGrad.addColorStop(0, pal.wall);
  wallGrad.addColorStop(1, pal.ground);
  ctx.fillStyle = wallGrad;
  ctx.fillRect(-w * 0.5, 0, w * 2, horizon);

  // Window with view of sky + weather outside
  const winW = S * 0.32, winH = S * 0.28;
  const winX = w * 0.26 - winW / 2, winY = horizon - S * 0.38;
  const outSky = ctx.createLinearGradient(0, winY, 0, winY + winH);
  outSky.addColorStop(0, pal.sky[0]);
  outSky.addColorStop(1, pal.sky[1]);
  ctx.fillStyle = outSky;
  ctx.fillRect(winX, winY, winW, winH);
  // Sun/moon outside the window
  ctx.fillStyle = pal.accent;
  ctx.globalAlpha = mood === "rain" ? 0.3 : 0.85;
  ctx.beginPath();
  ctx.arc(winX + winW * 0.68, winY + winH * 0.32, S * 0.028, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
  // Window mullions & sill
  ctx.strokeStyle = pal.wood;
  ctx.lineWidth = Math.max(2, S * 0.012);
  ctx.strokeRect(winX, winY, winW, winH);
  ctx.beginPath();
  ctx.moveTo(winX + winW / 2, winY);
  ctx.lineTo(winX + winW / 2, winY + winH);
  ctx.moveTo(winX, winY + winH / 2);
  ctx.lineTo(winX + winW, winY + winH / 2);
  ctx.stroke();
  ctx.fillStyle = pal.wood;
  ctx.fillRect(winX - S * 0.02, winY + winH, winW + S * 0.04, S * 0.018);

  // Volumetric light shaft from window across floor
  ctx.fillStyle = pal.light;
  ctx.globalAlpha = mood === "night" || mood === "rain" ? 0.08 : 0.16;
  ctx.beginPath();
  ctx.moveTo(winX, winY + winH);
  ctx.lineTo(winX + winW, winY + winH);
  ctx.lineTo(winX + winW + S * 0.26, h);
  ctx.lineTo(winX + S * 0.08, h);
  ctx.closePath();
  ctx.fill();
  ctx.globalAlpha = 1;

  // Door on the right wall when door prop or interior setting
  if (props.includes("door") || setting === "interior") {
    const dw = S * 0.16, dh = S * 0.42;
    const dx = w * 0.76 - dw / 2, dy = horizon - dh;
    ctx.fillStyle = pal.wood;
    roundRect(ctx, dx, dy, dw, dh, S * 0.008);
    ctx.fill();
    ctx.fillStyle = pal.accent;
    ctx.beginPath();
    ctx.arc(dx + dw * 0.82, dy + dh * 0.54, S * 0.009, 0, Math.PI * 2);
    ctx.fill();
  }

  // Bookshelf for workspace or book prop
  if (setting === "workspace" || props.includes("book")) {
    const bx = w * 0.62, by = horizon - S * 0.36, bw = S * 0.22, bh = S * 0.36;
    ctx.fillStyle = pal.wood;
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = pal.accent;
    ctx.globalAlpha = 0.55;
    for (let row = 0; row < 3; row++) {
      const ry = by + S * 0.03 + row * S * 0.11;
      for (let k = 0; k < 5; k++) {
        ctx.fillRect(bx + S * 0.018 + k * S * 0.036, ry, S * 0.024, S * 0.075);
      }
    }
    ctx.globalAlpha = 1;
  }

  // Cup on the window sill when continuity/props mention cup and sill
  if (props.includes("cup")) {
    ctx.fillStyle = pal.light;
    roundRect(ctx, winX + winW * 0.76, winY + winH - S * 0.028, S * 0.03, S * 0.028, S * 0.005);
    ctx.fill();
  }

  // Lamp glow when lamp or warm/night mood
  if (props.includes("lamp") || setting === "workspace" || mood === "warm" || mood === "night") {
    const lx = w * 0.56, ly = horizon - S * 0.22;
    const glow = ctx.createRadialGradient(lx, ly, S * 0.01, lx, ly, S * 0.22);
    glow.addColorStop(0, pal.light);
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.globalAlpha = 0.45 + 0.08 * Math.sin(local * 3.1);
    ctx.beginPath();
    ctx.arc(lx, ly, S * 0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

function drawWorldProps(
  ctx: Ctx2D,
  setting: SceneSetting,
  props: readonly SceneProp[],
  pal: ScenePalette,
  S: number,
  w: number,
  h: number,
  local: number,
  walking: number,
  rand: () => number,
) {
  // Ground / floor
  ctx.fillStyle = setting === "interior" || setting === "workspace" ? pal.wood : pal.ground;
  ctx.fillRect(-w, 0, w * 2, h);

  if (setting === "water") {
    // Shimmering water surface + pier + optional boat
    ctx.fillStyle = pal.sky[0];
    ctx.globalAlpha = 0.55;
    ctx.fillRect(-w, 0, w * 2, h * 0.55);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = pal.light;
    ctx.lineWidth = Math.max(1, S * 0.003);
    for (let i = 0; i < 14; i++) {
      const wy = S * 0.03 + i * S * 0.025;
      const wx = ((i * 73) % 100 - 50) * S * 0.012 + Math.sin(local * 1.8 + i) * S * 0.03;
      ctx.beginPath();
      ctx.moveTo(wx - S * 0.09, wy);
      ctx.lineTo(wx + S * 0.09, wy);
      ctx.stroke();
    }
    if (props.includes("boat") || setting === "water") {
      const bx = S * 0.28 + Math.sin(local * 0.9) * S * 0.02;
      const by = S * 0.05 + Math.cos(local * 1.4) * S * 0.006;
      ctx.fillStyle = pal.wood;
      ctx.beginPath();
      ctx.moveTo(bx - S * 0.14, by);
      ctx.lineTo(bx + S * 0.14, by);
      ctx.lineTo(bx + S * 0.09, by + S * 0.045);
      ctx.lineTo(bx - S * 0.09, by + S * 0.045);
      ctx.closePath();
      ctx.fill();
    }
    // Foreground shore / pier where the character stands
    ctx.fillStyle = pal.ground;
    ctx.fillRect(-w * 0.55, -S * 0.02, w * 0.7, S * 0.12);
    return;
  }

  if (setting === "porch") {
    // Raised wooden veranda deck + overhanging roof eave + pillar + wind chime
    ctx.fillStyle = pal.wood;
    ctx.fillRect(-w * 0.65, -S * 0.02, w * 0.85, S * 0.16);
    // Pillar
    ctx.fillRect(S * 0.18, -S * 0.54, S * 0.028, S * 0.54);
    // Overhanging roof eave
    ctx.beginPath();
    ctx.moveTo(-w * 0.65, -S * 0.58);
    ctx.lineTo(S * 0.3, -S * 0.48);
    ctx.lineTo(S * 0.26, -S * 0.54);
    ctx.lineTo(-w * 0.65, -S * 0.64);
    ctx.closePath();
    ctx.fill();
    // Hanging wind chime swaying in breeze
    if (props.includes("chime") || setting === "porch") {
      const cx = S * 0.1, cy = -S * 0.49;
      const sway = Math.sin(local * 2.6) * S * 0.018;
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = Math.max(1.5, S * 0.004);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + sway, cy + S * 0.07);
      ctx.stroke();
      ctx.fillStyle = pal.light;
      ctx.beginPath();
      ctx.arc(cx + sway, cy + S * 0.075, S * 0.012, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (setting === "interior" || setting === "workspace") {
    // Table / desk in the room when table/desk/cup/letter/book is present
    if (props.includes("table") || props.includes("cup") || props.includes("letter") || props.includes("book") || setting === "workspace") {
      const tx = S * 0.11, ty = -S * 0.18;
      ctx.fillStyle = pal.hill;
      roundRect(ctx, tx - S * 0.12, ty, S * 0.24, S * 0.022, S * 0.005);
      ctx.fill();
      ctx.fillRect(tx - S * 0.09, ty + S * 0.02, S * 0.018, S * 0.16);
      ctx.fillRect(tx + S * 0.072, ty + S * 0.02, S * 0.018, S * 0.16);
      if (props.includes("cup")) {
        ctx.fillStyle = pal.light;
        roundRect(ctx, tx - S * 0.04, ty - S * 0.032, S * 0.028, S * 0.032, S * 0.005);
        ctx.fill();
      }
      if (props.includes("letter") || props.includes("book")) {
        ctx.fillStyle = pal.accent;
        roundRect(ctx, tx + S * 0.01, ty - S * 0.014, S * 0.06, S * 0.014, S * 0.003);
        ctx.fill();
      }
    }
    return;
  }

  // Street or Nature: buildings, streetlamps, trees, posts, kite
  const count = 3 + Math.floor(rand() * 3);
  for (let i = 0; i < count; i++) {
    const x = (rand() - 0.5) * w * 0.9 - local * walking * S * 0.02;
    const kind = rand();
    ctx.fillStyle = pal.hill;
    if (setting === "street" || kind < 0.4) {
      const bw = S * (0.14 + rand() * 0.1), bh = S * (0.18 + rand() * 0.16);
      ctx.fillRect(x - bw / 2, -bh, bw, bh);
      ctx.beginPath();
      ctx.moveTo(x - bw * 0.6, -bh);
      ctx.lineTo(x, -bh - S * 0.07);
      ctx.lineTo(x + bw * 0.6, -bh);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = pal.light;
      ctx.globalAlpha = 0.55 + 0.25 * Math.sin(local * 1.3 + i);
      ctx.fillRect(x - bw * 0.15, -bh * 0.65, bw * 0.3, bh * 0.25);
      ctx.globalAlpha = 1;
    } else if (kind < 0.78 || props.includes("tree")) {
      ctx.fillRect(x - S * 0.008, -S * 0.2, S * 0.016, S * 0.2);
      ctx.beginPath();
      ctx.arc(x + Math.sin(local * 0.9 + i) * S * 0.004, -S * 0.24, S * 0.07, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillRect(x - S * 0.004, -S * 0.16, S * 0.008, S * 0.16);
      ctx.fillStyle = pal.light;
      ctx.beginPath();
      ctx.arc(x, -S * 0.165, S * 0.014, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (props.includes("kite")) {
    const kx = S * 0.22 + Math.sin(local * 1.7) * S * 0.03;
    const ky = -S * 0.48 + Math.cos(local * 1.3) * S * 0.02;
    ctx.fillStyle = pal.accent;
    ctx.beginPath();
    ctx.moveTo(kx, ky - S * 0.04);
    ctx.lineTo(kx + S * 0.03, ky);
    ctx.lineTo(kx, ky + S * 0.045);
    ctx.lineTo(kx - S * 0.03, ky);
    ctx.closePath();
    ctx.fill();
  }
}

function drawScene(ctx: Ctx2D, shot: ParsedWorkspaceShot, local: number, duration: number, w: number, h: number, look: FilmLook, narrationSeconds: number | undefined) {
  const text = shotText(shot);
  const mood = shotMood(shot);
  const pal = paletteFor(mood, look);
  const setting = shot.setting ?? settingOf(text);
  const props = shot.props ?? propsOf(text);
  const pose = shot.pose ?? poseOf(text, shot.framing);
  const charCount = shot.characterCount ?? characterCountOf(text);
  const motion = shot.cameraMotion ?? cameraMotionOf(text);
  const seed = hash(shot.id);
  const rand = rng(hash(`${shot.shotNumber}:${shot.title}`));
  const p = duration > 0 ? Math.min(1, local / duration) : 0;
  // camera moves ease in and out instead of running at a constant speed
  const pe = ease.inOutSine(p);
  const S = Math.min(w, h);
  const walking = pose === "walking" ? 1 : 0.15;
  const zoomFactor = motion === "pull-out" ? 1.08 - 0.07 * pe : motion === "static" ? 1.01 : 1 + 0.06 * pe;
  const zoom = ZOOM[shot.framing] * zoomFactor;
  const motionPan = motion === "pan-left" ? (0.5 - pe) * S * 0.14 : motion === "pan-right" ? (pe - 0.5) * S * 0.14 : 0;
  // a slow drift keeps even a static camera alive, so the depth planes separate
  const pan = (rand() - 0.5) * S * 0.1 + Math.sin(local * 0.6) * S * 0.008 + Math.sin(local * 0.35) * S * 0.012 + motionPan;
  const horizon = h * (w > h ? 0.64 : 0.6);

  // far plane
  ctx.save();
  ctx.translate(pan * PLANE_RATES.far, 0);
  if (setting === "interior" || setting === "workspace") {
    drawInteriorOrWorkspace(ctx, setting, props, pal, mood, S, w, h, horizon, local);
  } else {
    // sky
    const sky = ctx.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, pal.sky[0]);
    sky.addColorStop(1, pal.sky[1]);
    ctx.fillStyle = sky;
    ctx.fillRect(-w * 0.5, 0, w * 2, h);
    // sun or moon, drifting slowly
    ctx.fillStyle = pal.accent;
    ctx.globalAlpha = mood === "rain" ? 0.25 : 0.85;
    ctx.beginPath();
    ctx.arc(w * (0.2 + rand() * 0.6) + local * 2, horizon * (0.25 + rand() * 0.25), S * (mood === "night" ? 0.04 : 0.07), 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    // far hills or skyline
    ctx.fillStyle = pal.hill;
    ctx.beginPath();
    ctx.moveTo(-w * 0.5, horizon);
    const peaks = 8;
    for (let i = 0; i <= peaks; i++) ctx.lineTo(-w * 0.5 + (i / peaks) * w * 2, horizon - S * (0.06 + rand() * 0.12));
    ctx.lineTo(w * 1.5, horizon);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  // mid plane
  drawMidPlane(ctx, setting, pal, w, horizon, S, pan * PLANE_RATES.mid, seed);

  // action plane — the camera: framing zoom + camera motion, centred on the focal action
  ctx.save();
  const focusY = shot.framing === "close" ? -S * 0.38 : shot.framing === "medium" ? -S * 0.28 : -(horizon - h * 0.5);
  ctx.translate(w / 2 + pan * PLANE_RATES.action, h * 0.5);
  ctx.scale(zoom, zoom);
  ctx.translate(0, -focusY);

  drawWorldProps(ctx, setting, props, pal, S, w, h, local, walking, rand);

  if (shot.framing === "close" && pose === "hands") {
    drawHandsInsert(ctx, S, local, { ...pal, figure: pal.skin }, props, text);
  } else if (charCount > 0) {
    // a gesture named in the choreography line wins over one read from the action
    const named = gestureOf(shot.choreography ?? "");
    const gesture = named !== "none" ? named : gestureOf(`${shot.action} ${shot.continuity}`);
    const weights = beatWeights(duration, beatSecondsOf(shot.choreography));
    const frameSeed = seed + Math.floor(local * 8) * 7919;
    const lead = pose as CharacterPoseName;
    const colors = (coat: string) => ({ skin: pal.skin, hair: pal.hair, coat, trousers: pal.wood, outline: pal.figure, light: pal.light, accent: pal.accent });
    const cast: { x: number; y: number; scale: number; flip: boolean; coat: string; pose: CharacterPoseName; listener: boolean; hold: boolean }[] = [
      { x: charCount >= 2 ? -S * 0.07 : 0, y: 0, scale: 1, flip: false, coat: pal.coat, pose: lead, listener: false, hold: true },
    ];
    if (charCount >= 2) cast.push({ x: S * 0.11, y: S * 0.01, scale: 0.92, flip: true, coat: pal.coat2, pose: lead === "walking" ? "walking" : "talking", listener: lead === "talking", hold: false });
    if (charCount >= 3) cast.push({ x: -S * 0.19, y: S * 0.015, scale: 0.84, flip: false, coat: pal.hill, pose: "standing", listener: true, hold: false });
    cast.forEach((c, i) => {
      const puppet = choreograph({
        pose: c.pose,
        local: local + i * 0.37,
        duration,
        seed: seed + i * 101,
        gesture: i === 0 ? gesture : "none",
        weights,
        caption: shot.caption,
        narrationSeconds,
        hold: c.hold ? heldPropOf(props) : null,
        listener: c.listener,
      });
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.scale(c.flip ? -c.scale : c.scale, c.scale);
      drawPuppet(ctx, S, puppet, colors(c.coat), look.style, frameSeed + i);
      ctx.restore();
    });
  }
  ctx.restore();

  // weather, in screen space (outdoor or rainy window)
  if (mood === "rain") {
    ctx.strokeStyle = "rgba(220,230,240,0.35)";
    ctx.lineWidth = Math.max(1, S * 0.002);
    ctx.beginPath();
    const drops = rng(hash(shot.id));
    const count = setting === "interior" || setting === "workspace" ? 55 : 140;
    for (let i = 0; i < count; i++) {
      const x = drops() * w, y = (drops() * h + local * h * 1.6) % h;
      ctx.moveTo(x, y);
      ctx.lineTo(x - S * 0.006, y + S * 0.035);
    }
    ctx.stroke();
  } else {
    ctx.fillStyle = pal.light;
    ctx.globalAlpha = 0.22;
    const motes = rng(hash(shot.id));
    for (let i = 0; i < 26; i++) {
      ctx.beginPath();
      ctx.arc((motes() * w + local * S * 0.01 * (i % 3)) % w, (motes() * h - local * S * 0.006) % h, S * 0.002 + motes() * S * 0.002, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  // foreground plane, then the style's treatment of the whole frame (grain, bloom, grade, vignette)
  if (shot.framing !== "close") drawForegroundPlane(ctx, setting, mood, pal, w, h, S, pan * (PLANE_RATES.foreground - 1), local, seed);
  applyLookOverlay(ctx, look, pal, w, h, seed);
}

// A local picture or clip, covering the frame with a slow Ken Burns push.
function drawVisual(ctx: Ctx2D, visual: ShotVisual, p: number, w: number, h: number, seed: number) {
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h);
  if (!visual.width || !visual.height) return;
  const scale = Math.max(w / visual.width, h / visual.height) * (1.02 + 0.08 * p);
  const dw = visual.width * scale, dh = visual.height * scale;
  const dir = seed % 2 ? 1 : -1;
  ctx.drawImage(visual.source, (w - dw) / 2 + dir * (p - 0.5) * (dw - w) * 0.5, (h - dh) / 2, dw, dh);
}

// One frame of one shot at `local` seconds into it.
export function drawShotFrame(ctx: Ctx2D, timed: TimedShot, local: number, opts: FrameOptions): void {
  const { width: w, height: h } = opts;
  const { shot, duration } = timed;
  const S = Math.min(w, h);
  ctx.save();
  if (opts.rig) drawRigFrame(ctx, w, h, opts.rig, local);
  else if (opts.visual) drawVisual(ctx, opts.visual, duration > 0 ? local / duration : 0, w, h, shot.shotNumber);
  else drawScene(ctx, shot, local, duration, w, h, opts.look ?? DEFAULT_LOOK, opts.narrationSeconds);
  // a short fade at the end of the shot so local=0 (shot start and video poster frame) stays at full brightness
  const tail = duration - local;
  if (tail < 0.18 && /fade to black|mờ dần về đen/iu.test(shot.choreography ?? "")) {
    ctx.fillStyle = `rgba(0,0,0,${(1 - Math.max(0, tail) / 0.18) * 0.65})`;
    ctx.fillRect(0, 0, w, h);
  }
  // burned-in caption
  if (opts.captions && shot.caption) {
    ctx.textBaseline = "middle";
    const size = Math.round(S * 0.038);
    ctx.font = `500 ${size}px system-ui, sans-serif`;
    const lines = wrapText(ctx, shot.caption, w * 0.84, 2);
    const boxH = lines.length * size * 1.3 + size * 0.8;
    const y = h - boxH - S * 0.05;
    ctx.fillStyle = "rgba(0,0,0,0.62)";
    roundRect(ctx, w * 0.06, y, w * 0.88, boxH, S * 0.014);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    lines.forEach((l, i) => ctx.fillText(l, w / 2, y + size * 0.4 + size * 1.3 * (i + 0.5)));
    ctx.textAlign = "start";
  }
  ctx.restore();
}

// ---- audio ------------------------------------------------------------------------------------------------------

export type StereoBuffer = { readonly sampleRate: number; readonly left: Float32Array<ArrayBuffer>; readonly right: Float32Array<ArrayBuffer> };
// What decodeAudioData returns (an AudioBuffer), or anything shaped like it.
export type DecodedAudio = { readonly sampleRate: number; readonly numberOfChannels: number; readonly length: number; readonly duration: number; getChannelData(channel: number): Float32Array };
export type Lane = { readonly muted: boolean; readonly gain: number };
export type MixLanes = { readonly narration: Lane; readonly music: Lane; readonly cues: Lane };
export const DEFAULT_LANES: MixLanes = { narration: { muted: false, gain: 1 }, music: { muted: false, gain: 0.8 }, cues: { muted: false, gain: 0.9 } };
const SILENT_FACTOR = 0.06;

export const stereo = (length: number, sampleRate = SAMPLE_RATE): StereoBuffer => ({ sampleRate, left: new Float32Array(length), right: new Float32Array(length) });
// 0..1 ramps of `fade` seconds at both ends of a span
export const envelope = (t: number, d: number, fade: number) => Math.max(0, Math.min(1, t / fade, (d - t) / fade));

// Warm pad chords, one per shot (I–vi–IV–V, or a minor progression for night/rain/cool moods), with a bass note.
export function synthesizeScore(shots: readonly ParsedWorkspaceShot[], sampleRate = SAMPLE_RATE): StereoBuffer {
  const tl = timeline(shots);
  const out = stereo(Math.round(tl.duration * sampleRate), sampleRate);
  const minor = ["night", "rain", "cool"].includes(moodOf(shots.map((s) => `${s.title} ${s.action}`).join(" ")));
  const root = minor ? 220 : 196;
  const chords = minor ? [[0, 3, 7], [8, 12, 15], [3, 7, 10], [10, 14, 17]] : [[0, 4, 7], [9, 12, 16], [5, 9, 12], [7, 11, 14]];
  const tail = 0.6; // each chord rings into the next shot's attack
  tl.shots.forEach((s, i) => {
    const freqs = chords[i % 4]!.map((n) => root * 2 ** (n / 12));
    const bass = freqs[0]! / 2; // the root an octave down
    const quiet = isSilenceCue(s.shot.soundCue) ? SILENT_FACTOR : 1;
    const a = Math.round(s.start * sampleRate), b = Math.min(out.left.length, Math.round((s.start + s.duration + tail) * sampleRate));
    const span = s.duration + tail;
    for (let k = a; k < b; k++) {
      const t = k / sampleRate, lt = t - s.start;
      const env = Math.min(1, lt / 0.5) * Math.min(1, Math.max(0, (span - lt) / tail)) * quiet * (0.8 + 0.2 * Math.sin(t * 0.7));
      let l = 0, r = 0;
      for (const f of freqs) {
        l += Math.sin(2 * Math.PI * f * t);
        r += Math.sin(2 * Math.PI * f * 1.0035 * t);
      }
      const lo = Math.sin(2 * Math.PI * bass * t) * 0.8;
      out.left[k] = out.left[k]! + env * (0.05 * l + 0.06 * lo);
      out.right[k] = out.right[k]! + env * (0.05 * r + 0.06 * lo);
    }
  });
  return out;
}

export type CueKind = "rain" | "wind" | "waves" | "footsteps" | "chime" | "heartbeat" | "knock" | "door" | "birds" | "room";
const CUES: readonly [CueKind, RegExp][] = [
  ["rain", /\b(rain|drizzle|storm)\b|mưa|bão/iu],
  ["wind", /\b(wind|breeze)\b|gió/iu],
  ["waves", /\b(waves?|sea|ocean|shore)\b|sóng|biển/iu],
  ["footsteps", /\b(footsteps?|steps?|walk)\b|bước chân|đi bộ/iu],
  ["chime", /\b(chimes?|bells?|ding|ring)\b|chuông/iu],
  ["heartbeat", /\b(heart|pulse)\b|nhịp tim|tim đập/iu],
  ["door", /\b(doors?|handle|latch)\b|cửa(?!\s*sổ)|tay nắm/iu],
  ["knock", /\bknock\b|gõ cửa/iu],
  ["birds", /\b(birds?|chirp)\b|chim/iu],
];
// The cues a shot's sound text names; a shot that names none (and is not silent) gets a soft room tone.
export function cuesOf(soundCue: string): CueKind[] {
  const found = CUES.filter(([, re]) => re.test(soundCue)).map(([k]) => k);
  return found.length ? found : ["room"];
}

// Sound-cue Foley for every shot, from seeded noise and decaying tones. A silence cue drops it to a whisper.
export function synthesizeCues(shots: readonly ParsedWorkspaceShot[], sampleRate = SAMPLE_RATE): StereoBuffer {
  const tl = timeline(shots);
  const out = stereo(Math.round(tl.duration * sampleRate), sampleRate);
  for (const s of tl.shots) {
    const quiet = isSilenceCue(s.shot.soundCue) ? SILENT_FACTOR : 1;
    const a = Math.round(s.start * sampleRate), n = Math.min(out.left.length, Math.round((s.start + s.duration) * sampleRate)) - a;
    const noise = [rng(hash(`${s.shot.id}:L`)), rng(hash(`${s.shot.id}:R`))];
    const lp = [0, 0], lp2 = [0, 0];
    const kinds = cuesOf(s.shot.soundCue);
    const events = rng(hash(`${s.shot.id}:events`));
    const birdTimes = Array.from({ length: Math.max(1, Math.round(s.duration * 1.5)) }, () => events() * s.duration);
    // Phase-lock footsteps to the walking animation when the shot's pose is walking.
    const isWalking = (s.shot.pose ?? poseOf(shotText(s.shot), s.shot.framing)) === "walking";
    const stepTimes: number[] = [];
    if (kinds.includes("footsteps") && isWalking) {
      const ws = beatWeights(s.duration, beatSecondsOf(s.shot.choreography));
      const actStart = ws[0] * s.duration, actEnd = (ws[0] + ws[1]) * s.duration;
      const stepPeriod = Math.PI / 5.4; // half-period of phase=local*5.4 → foot lands every π/5.4 s
      for (let ki = 1; ki * stepPeriod < s.duration; ki++) {
        const st = ki * stepPeriod;
        if (st >= actStart && st <= actEnd) stepTimes.push(st);
      }
    }
    for (let k = 0; k < n; k++) {
      const t = k / sampleRate;
      const env = envelope(t, s.duration, 0.06) * quiet;
      const ch = [0, 0];
      for (let c = 0; c < 2; c++) {
        const white = noise[c]!() * 2 - 1;
        lp[c] = lp[c]! + 0.35 * (white - lp[c]!);
        lp2[c] = lp2[c]! + 0.02 * (white - lp2[c]!);
        let v = 0;
        for (const kind of kinds) {
          if (kind === "rain") v += lp[c]! * 0.16;
          else if (kind === "wind") v += lp2[c]! * 1.6 * (0.55 + 0.45 * Math.sin(2 * Math.PI * 0.21 * t + c));
          else if (kind === "waves") v += lp2[c]! * 2 * Math.sin(Math.PI * ((t * 0.14) % 1)) ** 2;
          else if (kind === "room") v += lp2[c]! * 0.35 + Math.sin(2 * Math.PI * 60 * t) * 0.004;
          else if (kind === "footsteps") {
            if (stepTimes.length > 0) {
              // phase-locked: steps at kπ/5.4 during the action beat, alternate L/R
              for (let si = 0; si < stepTimes.length; si++) {
                const dt = t - stepTimes[si]!;
                if (dt >= 0 && dt < 0.4) {
                  const pan = si % 2 === c ? 1 : 0.55;
                  v += pan * (Math.sin(2 * Math.PI * 70 * dt) * Math.exp(-dt * 28) * 0.35 + white * Math.exp(-dt * 90) * 0.12);
                }
              }
            } else {
              // gentle fixed clock for non-walking shots that name footsteps
              const step = Math.floor(t / 0.55), dt = t - step * 0.55;
              const pan = step % 2 === c ? 1 : 0.55;
              v += pan * (Math.sin(2 * Math.PI * 70 * dt) * Math.exp(-dt * 28) * 0.35 + white * Math.exp(-dt * 90) * 0.12);
            }
          } else if (kind === "chime") {
            for (const at of [0.2, s.duration / 2]) {
              const dt = t - at;
              if (dt >= 0) v += Math.exp(-dt * 2.2) * 0.08 * (Math.sin(2 * Math.PI * 880 * dt) + 0.6 * Math.sin(2 * Math.PI * 1324 * dt + c) + 0.3 * Math.sin(2 * Math.PI * 1760 * dt));
            }
          } else if (kind === "heartbeat") {
            const dt = t % 0.9;
            for (const at of [0, 0.24]) if (dt >= at) v += Math.sin(2 * Math.PI * 52 * (dt - at)) * Math.exp(-(dt - at) * 24) * 0.45;
          } else if (kind === "knock") {
            for (const at of [0.4, 0.62, 0.84]) {
              const dt = t - at;
              if (dt >= 0) v += (Math.sin(2 * Math.PI * 180 * dt) * 0.4 + white * 0.2) * Math.exp(-dt * 55);
            }
          } else if (kind === "door") {
            // latch click at 0.1 s, soft creak from 0.2 s
            const click = t - 0.1;
            if (click >= 0) v += (Math.sin(2 * Math.PI * 1800 * click) * 0.15 + white * 0.2) * Math.exp(-click * 90);
            const creak = t - 0.2;
            if (creak >= 0) v += Math.sin(2 * Math.PI * 180 * creak + 0.3 * Math.sin(2 * Math.PI * 3.5 * creak)) * 0.12 * Math.exp(-creak * 4) * (c ? 0.7 : 1);
          } else if (kind === "birds") {
            for (const at of birdTimes) {
              const dt = t - at;
              if (dt >= 0 && dt < 0.09) v += Math.sin(2 * Math.PI * (2600 + 16000 * dt) * dt) * 0.06 * Math.sin((Math.PI * dt) / 0.09) * (c ? 0.6 : 1);
            }
          }
        }
        ch[c] = v * env;
      }
      out.left[a + k] = out.left[a + k]! + ch[0]!;
      out.right[a + k] = out.right[a + k]! + ch[1]!;
    }
  }
  return out;
}

// One channel of a decoded file at time `t`, linearly resampled to the mix rate.
export function sampleAt(d: Float32Array, rate: number, t: number): number {
  const x = t * rate, i = Math.floor(x), f = x - i;
  return i + 1 < d.length ? d[i]! * (1 - f) + d[i + 1]! * f : i < d.length ? d[i]! : 0;
}
// left and right channel data; a mono file feeds both
export const channels = (src: DecodedAudio): [Float32Array, Float32Array] => {
  const l = src.getChannelData(0);
  return [l, src.numberOfChannels > 1 ? src.getChannelData(1) : l];
};

export type MixInput = {
  readonly shots: readonly ParsedWorkspaceShot[];
  readonly lanes: MixLanes;
  readonly narration?: Readonly<Record<string, DecodedAudio | undefined>>;
  readonly music?: DecodedAudio | null;
  readonly sampleRate?: number;
};
// The film's soundtrack: score (+ the music file) on the Music lane, Foley on the Sound Cues lane and narration on
// its lane. Music ducks under narration; a silence cue also quiets the music file.
export function mixFilmAudio({ shots, lanes, narration = {}, music = null, sampleRate = SAMPLE_RATE }: MixInput): StereoBuffer {
  const tl = timeline(shots);
  const length = Math.round(tl.duration * sampleRate);
  const out = stereo(length, sampleRate);
  const g = (l: Lane) => (l.muted ? 0 : Math.max(0, l.gain));
  const gm = g(lanes.music), gc = g(lanes.cues), gn = g(lanes.narration);
  const score = gm > 0 ? synthesizeScore(shots, sampleRate) : null;
  const cues = gc > 0 ? synthesizeCues(shots, sampleRate) : null;
  // narration placed at its shot's start and cut at its end
  const voice = new Float32Array(length), voiceR = new Float32Array(length), ducking = new Float32Array(length).fill(1);
  for (const s of tl.shots) {
    const src = narration[s.shot.id];
    if (!src) continue;
    const data = channels(src);
    const a = Math.round(s.start * sampleRate), n = Math.min(Math.round(s.duration * sampleRate), Math.round(src.duration * sampleRate), length - a);
    for (let k = 0; k < n; k++) {
      const t = k / sampleRate;
      voice[a + k] = sampleAt(data[0], src.sampleRate, t);
      voiceR[a + k] = sampleAt(data[1], src.sampleRate, t);
      ducking[a + k] = 0.4;
    }
  }
  // smooth the ducking so it never clicks (about 120 ms each way)
  for (let k = 1, c = 1 - Math.exp(-1 / (0.12 * sampleRate)); k < length; k++) ducking[k] = ducking[k - 1]! + c * (ducking[k]! - ducking[k - 1]!);
  const musicData = music ? channels(music) : null;
  const silentAt = new Float32Array(length).fill(1);
  for (const s of tl.shots) if (isSilenceCue(s.shot.soundCue)) silentAt.fill(0.25, Math.round(s.start * sampleRate), Math.min(length, Math.round((s.start + s.duration) * sampleRate)));
  for (let k = 0; k < length; k++) {
    const t = k / sampleRate;
    let l = 0, r = 0;
    if (score) {
      const d = 0.6 + 0.4 * ducking[k]!;
      l += score.left[k]! * gm * d;
      r += score.right[k]! * gm * d;
    }
    if (music && musicData && gm > 0 && music.duration > 0) {
      const mt = t % music.duration;
      const fade = Math.min(1, t / 1, (tl.duration - t) / 2) * ducking[k]! * silentAt[k]! * gm * 0.7;
      l += sampleAt(musicData[0], music.sampleRate, mt) * fade;
      r += sampleAt(musicData[1], music.sampleRate, mt) * fade;
    }
    if (cues) {
      l += cues.left[k]! * gc;
      r += cues.right[k]! * gc;
    }
    l += voice[k]! * gn;
    r += voiceR[k]! * gn;
    out.left[k] = Math.max(-1, Math.min(1, l * 0.9));
    out.right[k] = Math.max(-1, Math.min(1, r * 0.9));
  }
  return out;
}

export function toAudioBuffer(s: StereoBuffer, from = 0, to = s.left.length): AudioBuffer {
  const buffer = new AudioBuffer({ numberOfChannels: 2, length: Math.max(1, to - from), sampleRate: s.sampleRate });
  buffer.copyToChannel(s.left.subarray(from, to), 0);
  buffer.copyToChannel(s.right.subarray(from, to), 1);
  return buffer;
}
// A local audio file decoded by the browser; tests pass their own decoder.
export async function decodeAudioFile(file: Blob): Promise<DecodedAudio> {
  const Ctx = globalThis.OfflineAudioContext;
  if (!Ctx) throw new Error("This browser cannot decode audio files.");
  return new Ctx(2, 1, SAMPLE_RATE).decodeAudioData(await file.arrayBuffer());
}

// ---- MP4 export -------------------------------------------------------------------------------------------------

export type ExportProgress = { readonly phase: "render" | "finalize"; readonly frame: number; readonly totalFrames: number };
// What the exporter feeds an encoder: each drawn frame of the canvas, then each second of audio, then finalize.
export type VideoEncoderSink = {
  addFrame(timestamp: number, duration: number): Promise<void>;
  addAudio(chunk: StereoBuffer, from: number, to: number): Promise<void>;
  finalize(): Promise<Uint8Array>;
  cancel(): Promise<void>;
};
export type EncoderFactory = (canvas: HTMLCanvasElement | OffscreenCanvas, config: { readonly width: number; readonly height: number }) => Promise<VideoEncoderSink>;
export type ExportJob = {
  readonly shots: readonly ParsedWorkspaceShot[];
  readonly aspect: AspectRatio;
  readonly captions: boolean;
  readonly visuals?: Readonly<Record<string, ShotVisual | undefined>> | undefined;
  // the same style and palette as the preview (default DEFAULT_LOOK)
  readonly look?: FilmLook | undefined;
  // seconds of narration per shot id, which time a speaking character's mouth (as in the preview)
  readonly narrationSeconds?: Readonly<Record<string, number | undefined>> | undefined;
  // accepted rig scenes per shot id, drawn exactly as in the preview
  readonly rigs?: Readonly<Record<string, RigFrame | undefined>> | undefined;
  readonly audio: StereoBuffer;
  readonly signal: AbortSignal;
  readonly onProgress?: ((p: ExportProgress) => void) | undefined;
  readonly encoder?: EncoderFactory | undefined;
  // a drawing surface; the default is an OffscreenCanvas (or a detached <canvas>)
  readonly surface?: { readonly canvas: HTMLCanvasElement | OffscreenCanvas; readonly ctx: Ctx2D };
};
export type ExportResult = { readonly bytes: Uint8Array; readonly durationSeconds: number; readonly totalFrames: number };

const aborted = () => new DOMException("aborted", "AbortError");
const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function encoderSupport(aspect: AspectRatio): Promise<boolean> {
  if (typeof VideoEncoder === "undefined" || typeof AudioEncoder === "undefined") return false;
  const mb = await import("mediabunny");
  const { width, height } = ASPECTS[aspect];
  const [v, a] = await Promise.all([
    mb.canEncodeVideo("avc", { width, height, frameRate: VIDEO_FPS, quality: new mb.Quality({ bitrate: VIDEO_BITRATE }) }),
    mb.canEncodeAudio("aac", { numberOfChannels: 2, sampleRate: SAMPLE_RATE, quality: new mb.Quality({ bitrate: AUDIO_BITRATE }) }),
  ]);
  return v && a;
}

// H.264 (avc) 4 Mb/s + AAC 128 kb/s in an MP4 with its index in front, through WebCodecs.
export const mediabunnyEncoder: EncoderFactory = async (canvas) => {
  const mb = await import("mediabunny");
  const output: Output<Mp4OutputFormat, BufferTarget> = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target: new mb.BufferTarget() });
  const video = new mb.CanvasSource(canvas, { codec: "avc", quality: new mb.Quality({ bitrate: VIDEO_BITRATE }), keyFrameInterval: 2 });
  const audio = new mb.AudioBufferSource({ codec: "aac", quality: new mb.Quality({ bitrate: AUDIO_BITRATE }) });
  output.addVideoTrack(video, { frameRate: VIDEO_FPS });
  output.addAudioTrack(audio);
  await output.start();
  return {
    addFrame: (timestamp, duration) => video.add(timestamp, duration),
    addAudio: (chunk, from, to) => audio.add(toAudioBuffer(chunk, from, to)),
    async finalize() {
      await output.finalize();
      const buffer = output.target.buffer;
      if (!buffer) throw new Error("The MP4 writer returned no file.");
      return new Uint8Array(buffer);
    },
    async cancel() {
      if (output.state !== "finalized" && output.state !== "canceled") await output.cancel().catch(() => {});
    },
  };
};

// Seeks a clip and waits until its frame is ready (bounded, so a stuck element cannot hang the export).
async function seek(video: HTMLVideoElement, time: number) {
  const target = video.duration > 0 ? Math.min(time, video.duration - 0.01) : time;
  if (Math.abs(video.currentTime - target) < 0.001) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      video.removeEventListener("seeked", done);
      resolve();
    };
    const timer = setTimeout(done, 2000);
    video.addEventListener("seeked", done);
    video.currentTime = Math.max(0, target);
  });
}

function defaultSurface(width: number, height: number) {
  const canvas: HTMLCanvasElement | OffscreenCanvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
  const ctx = canvas.getContext("2d", { alpha: false }) as Ctx2D | null;
  if (!ctx) throw new Error("Could not create a drawing canvas for the export.");
  return { canvas, ctx };
}

// Draws every frame at 30 fps and feeds it with the mixed soundtrack to the encoder. On abort or failure the encoder
// is cancelled and nothing is returned; an abort rejects with an AbortError.
export async function exportWorkspaceVideo(job: ExportJob): Promise<ExportResult> {
  const { width, height } = ASPECTS[job.aspect];
  const tl = timeline(job.shots);
  const check = () => {
    if (job.signal.aborted) throw aborted();
  };
  check();
  const surface = job.surface ?? defaultSurface(width, height);
  const sink = await (job.encoder ?? mediabunnyEncoder)(surface.canvas, { width, height });
  try {
    const samplesPerFrame = job.audio.sampleRate / VIDEO_FPS;
    let audioFrom = 0;
    for (const s of tl.shots) {
      const visual = job.visuals?.[s.shot.id];
      for (let i = 0; i < s.frames; i++) {
        const frame = s.startFrame + i;
        const local = i / VIDEO_FPS;
        if (visual?.kind === "video" && typeof HTMLVideoElement !== "undefined" && visual.source instanceof HTMLVideoElement) await seek(visual.source, local);
        drawShotFrame(surface.ctx, s, local, { width, height, captions: job.captions, visual, look: job.look, narrationSeconds: job.narrationSeconds?.[s.shot.id], rig: job.rigs?.[s.shot.id] });
        await sink.addFrame(frame / VIDEO_FPS, 1 / VIDEO_FPS);
        const done = frame + 1;
        if (done % VIDEO_FPS === 0 || done === tl.totalFrames) {
          const to = Math.min(job.audio.left.length, Math.round(done * samplesPerFrame));
          if (to > audioFrom) await sink.addAudio(job.audio, audioFrom, to);
          audioFrom = to;
          job.onProgress?.({ phase: "render", frame: done, totalFrames: tl.totalFrames });
          await yieldTask();
          check();
        }
      }
    }
    job.onProgress?.({ phase: "finalize", frame: tl.totalFrames, totalFrames: tl.totalFrames });
    const bytes = await sink.finalize();
    check();
    return { bytes, durationSeconds: tl.duration, totalFrames: tl.totalFrames };
  } catch (e) {
    await sink.cancel().catch(() => {});
    if (job.signal.aborted) throw aborted();
    throw e;
  }
}

// For the companion's JSON upload.
export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
