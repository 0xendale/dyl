// Per-shot character motion: easing curves, the four beats of a shot (anticipation → action → contact → settle),
// blinks, gaze, mouth shapes and the pose of each character at a moment. Pure functions of their inputs, so the same
// shot at the same time always gives the same pose (preview and export draw the same frames).

import { ease } from "@dyl/timeline/rig-math";
export { ease };

const clamp01 = (t: number) => Math.max(0, Math.min(1, t));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export type Beat = "anticipation" | "action" | "contact" | "settle";
export const BEATS: readonly Beat[] = ["anticipation", "action", "contact", "settle"];
export type BeatWeights = readonly [number, number, number, number];
export const DEFAULT_BEAT_WEIGHTS: BeatWeights = [0.15, 0.45, 0.2, 0.2];

// Beat lengths from a plan's per-beat seconds (any may be missing): named beats keep their seconds (scaled down if
// they exceed the shot), the rest share what is left in the default proportions.
export function beatWeights(duration: number, seconds: Partial<Record<Beat, number>> | undefined): BeatWeights {
  if (!seconds || duration <= 0) return DEFAULT_BEAT_WEIGHTS;
  const given = BEATS.map((b) => (Number.isFinite(seconds[b]) && seconds[b]! > 0 ? seconds[b]! : null));
  const named = given.reduce<number>((s, v) => s + (v ?? 0), 0);
  if (named === 0) return DEFAULT_BEAT_WEIGHTS;
  const scale = named > duration * 0.95 ? (duration * 0.95) / named : 1;
  const rest = 1 - (named * scale) / duration;
  const freeDefault = BEATS.reduce((s, _, i) => s + (given[i] === null ? DEFAULT_BEAT_WEIGHTS[i]! : 0), 0);
  const w = BEATS.map((_, i) => (given[i] !== null ? (given[i]! * scale) / duration : freeDefault > 0 ? (DEFAULT_BEAT_WEIGHTS[i]! / freeDefault) * rest : 0));
  const total = w.reduce((s, v) => s + v, 0);
  return w.map((v) => v / total) as unknown as BeatWeights;
}

export type BeatState = { readonly beat: Beat; readonly index: number; readonly t: number; readonly p: number };
export function beatAt(local: number, duration: number, weights: BeatWeights = DEFAULT_BEAT_WEIGHTS): BeatState {
  const p = duration > 0 ? clamp01(local / duration) : 0;
  let start = 0;
  for (let i = 0; i < 4; i++) {
    const end = i === 3 ? 1 : start + weights[i]!;
    if (p < end || i === 3) return { beat: BEATS[i]!, index: i, t: weights[i]! > 0 ? clamp01((p - start) / (end - start)) : 1, p };
    start = end;
  }
  return { beat: "settle", index: 3, t: 1, p };
}

// FNV-1a, for seeds from text.
export const hashText = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};
const noise1 = (seed: number, n: number) => (hashText(`${seed}:${n}`) % 10000) / 10000;

// 1 = eyes open, 0 = shut. A blink of 0.14 s every 2.8–4.6 s, the gap fixed by the seed and blink number.
export function blinkAt(local: number, seed: number): number {
  let t = 0.6 + noise1(seed, -1) * 1.5;
  for (let k = 0; k < 200 && t <= local; k++) {
    if (local < t + 0.14) return 1 - Math.sin((Math.PI * (local - t)) / 0.14);
    t += 2.8 + noise1(seed, k) * 1.8;
  }
  return 1;
}

// 0 closed · 1 small open · 2 wide open ("ah") · 3 rounded ("oo").
export type MouthShape = 0 | 1 | 2 | 3;
export const MOUTH_SHAPES: readonly MouthShape[] = [0, 1, 2, 3];
// While speaking the mouth follows syllable beats of about 9 per second, each beat's shape fixed by the seed; the
// sound itself is not analysed.
export function mouthShape(local: number, speaking: boolean, seed: number): MouthShape {
  if (!speaking) return 0;
  const r = noise1(seed, Math.floor(local * 9));
  return r < 0.18 ? 0 : r < 0.48 ? 1 : r < 0.78 ? 2 : 3;
}

// When a line is spoken. Attached narration plays from the shot's start for its own length (cut at the shot's end,
// as in the mix); otherwise the caption is spoken from the start of the action beat at about 2.6 words a second,
// ending by the settle. An empty caption without narration is not spoken at all.
export function speechWindow(caption: string, duration: number, weights: BeatWeights = DEFAULT_BEAT_WEIGHTS, narrationSeconds?: number): readonly [number, number] {
  if (narrationSeconds !== undefined) return [0, Math.min(duration, Math.max(0, narrationSeconds))];
  const words = caption.split(/\s+/u).filter(Boolean).length;
  const start = weights[0] * duration;
  const latest = (1 - weights[3]) * duration;
  // no words → nothing is spoken (an empty window)
  return [start, words === 0 ? start : Math.min(latest, start + Math.max(0.6, words / 2.6))];
}

// Per-beat seconds named in a plan's choreography text, e.g. "anticipation 0.4s · action 1.2s · contact 0.5s ·
// settle 0.6s" (Vietnamese: chuẩn bị, hành động, chạm, lắng). Beats not named are left out; none named → undefined.
const BEAT_WORDS: readonly [Beat, string][] = [
  ["anticipation", "anticipation|wind-?up|chuẩn bị|lấy đà"],
  ["action", "action|hành động"],
  ["contact", "contact|chạm|tiếp xúc"],
  ["settle", "settle|lắng|kết thúc"],
];
export function beatSecondsOf(text: string | undefined): Partial<Record<Beat, number>> | undefined {
  if (!text) return undefined;
  const out: Partial<Record<Beat, number>> = {};
  for (const [beat, words] of BEAT_WORDS) {
    const m = new RegExp(`(?:^|[^\\p{L}])(?:${words})\\s*[:=]?\\s*(\\d+(?:[.,]\\d+)?)\\s*(?:s|secs?|seconds?|giây)?(?![\\p{L}\\d])`, "iu").exec(text);
    const v = m ? Number(m[1]!.replace(",", ".")) : NaN;
    if (Number.isFinite(v) && v > 0) out[beat] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export type Gesture = "none" | "nod" | "reach" | "turn" | "wave" | "point" | "look";
// The contact beat's gesture named in a plan's choreography or action text.
export function gestureOf(text: string): Gesture {
  if (/\b(wave|waves|waving)\b|vẫy/iu.test(text)) return "wave";
  if (/\b(point|points|pointing)\b|chỉ tay|chỉ về/iu.test(text)) return "point";
  if (/\b(nod|nods|nodding|bow|bows)\b|gật|cúi chào/iu.test(text)) return "nod";
  if (/\b(reach|reaches|take|takes|pick|picks|lift|lifts|hand over|offer)\b|với lấy|cầm lên|nhấc|đưa cho/iu.test(text)) return "reach";
  if (/\b(turn|turns|turning|glance back)\b|quay lại|ngoảnh/iu.test(text)) return "turn";
  if (/\b(look up|looks up|gaze|stare|watch|watches)\b|nhìn lên|ngắm|nhìn theo/iu.test(text)) return "look";
  return "none";
}

// A character's pose: offsets in units of the frame's short side, angles in radians. Limb angles are measured from
// straight down, positive towards the side the character faces (+x); the second angle bends the lower limb.
export type Limb = readonly [number, number];
export type HeldProp = "umbrella" | "cup" | "letter" | "book" | "phone" | null;
export type PuppetPose = {
  readonly x: number;
  readonly y: number;
  readonly lean: number;
  readonly headTilt: number;
  readonly gazeX: number;
  readonly gazeY: number;
  readonly blink: number;
  readonly mouth: MouthShape;
  readonly armBack: Limb;
  readonly armFront: Limb;
  readonly legBack: Limb;
  readonly legFront: Limb;
  readonly sit: boolean;
  readonly hold: HeldProp;
  // brows, lids, smile and jaw from an emotion (the timeline solver sets it; the procedural choreography does not)
  readonly face?: { readonly brow: number; readonly innerBrow?: number; readonly lid: number; readonly smile: number; readonly jaw: number };
};
export type CharacterPoseName = "hands" | "sitting" | "walking" | "talking" | "standing";
export type ChoreographyInput = {
  readonly pose: CharacterPoseName;
  readonly local: number;
  readonly duration: number;
  readonly seed: number;
  readonly weights?: BeatWeights | undefined;
  readonly gesture?: Gesture | undefined;
  readonly speaking?: boolean | undefined;
  readonly caption?: string | undefined;
  // seconds of narration attached to the shot (it then sets when the speaker's mouth moves)
  readonly narrationSeconds?: number | undefined;
  readonly hold?: HeldProp | undefined;
  // a listener reacts (nods on contact) instead of leading the action
  readonly listener?: boolean | undefined;
};

const REST: PuppetPose = { x: 0, y: 0, lean: 0, headTilt: 0, gazeX: 0.3, gazeY: 0, blink: 1, mouth: 0, armBack: [-0.14, 0.06], armFront: [0.14, 0.06], legBack: [-0.04, 0], legFront: [0.04, 0], sit: false, hold: null };

export function choreograph(input: ChoreographyInput): PuppetPose {
  const { pose, local, duration, seed } = input;
  const weights = input.weights ?? DEFAULT_BEAT_WEIGHTS;
  const b = beatAt(local, duration, weights);
  // amount of wind-up (rises in anticipation, released early in the action), main-action progress, the contact
  // pulse, and the return to rest (overshooting slightly) during the settle
  const antic = b.index === 0 ? ease.inOutSine(b.t) : b.index === 1 ? 1 - ease.outCubic(clamp01(b.t * 3)) : 0;
  const act = b.index === 0 ? 0 : b.index === 1 ? ease.inOutCubic(b.t) : 1;
  const contact = b.index === 2 ? Math.sin(Math.PI * b.t) : 0;
  const settle = b.index === 3 ? ease.outBack(b.t) : 0;
  const hold = 1 - settle; // the action pose fades back to rest
  const breathe = Math.sin(local * 2.2 + (seed % 7)) * 0.004;
  const blink = blinkAt(local, seed);
  const [s0, s1] = speechWindow(input.caption ?? "", duration, weights, input.narrationSeconds);
  const talking = input.speaking ?? pose === "talking";
  const speaking = talking && !input.listener && local >= s0 && local < s1;
  const mouth = mouthShape(local, speaking, seed);
  const gesture = input.gesture ?? "none";
  let p: PuppetPose = { ...REST, y: breathe, blink, mouth, hold: input.hold ?? null };

  if (pose === "walking") {
    const amp = 0.5 * act * (1 - contact * 0.6) * hold;
    const phase = local * 5.4;
    const swing = Math.sin(phase) * amp;
    const travel = (ease.inOutCubic(clamp01((b.p - weights[0]) / (weights[1] + weights[2]))) - 0.5) * 0.16;
    p = {
      ...p,
      x: travel,
      y: breathe - Math.abs(Math.cos(phase)) * 0.01 * amp + antic * 0.006,
      lean: -0.06 * antic + 0.05 * amp + 0.04 * contact,
      legBack: [-swing, -Math.max(0, Math.sin(phase + 0.6)) * amp * 0.9],
      legFront: [swing, -Math.max(0, -Math.sin(phase + 0.6)) * amp * 0.9],
      armBack: [-0.14 + swing * 0.7, 0.15 + 0.2 * amp],
      armFront: [0.14 - swing * 0.7, 0.15 + 0.2 * amp],
      gazeX: 0.6,
    };
  } else if (pose === "sitting") {
    const reach = act * hold;
    const toMouth = p.hold === "cup" ? contact : 0;
    p = {
      ...p,
      sit: true,
      lean: 0.08 * antic + 0.05 * reach - 0.03 * settle,
      armFront: [lerp(0.25, 1.15, reach) - 0.5 * toMouth, lerp(0.5, 0.35, reach) + 1.5 * toMouth],
      armBack: [0.35, 0.9],
      legBack: [Math.PI / 2, -Math.PI / 2],
      legFront: [Math.PI / 2 - 0.05, -Math.PI / 2 + 0.05],
      gazeX: lerp(0.3, 0.8, reach),
      gazeY: lerp(0, 0.4, reach),
      headTilt: 0.06 * reach,
    };
  } else if (pose === "talking") {
    const g = act * hold;
    p = {
      ...p,
      headTilt: -0.08 * antic + 0.07 * contact * Math.sin(local * 9),
      lean: 0.03 * g,
      armFront: [0.14 + 0.85 * g + 0.25 * contact, 0.06 + 1.0 * g],
      armBack: [-0.14 - 0.1 * g, 0.06 + 0.3 * g],
      gazeX: 0.8,
    };
  } else {
    // standing: a weight shift, then a turn of the head and gaze towards the action, a small nod on contact
    const turn = act * hold;
    p = { ...p, x: 0.006 * Math.sin(local * 0.9), lean: -0.03 * antic, headTilt: 0.12 * contact, gazeX: lerp(0.2, 1, turn), gazeY: -0.3 * turn };
  }

  if (pose === "standing" && gesture === "reach" && !input.listener) {
    const extension = act * hold;
    p = {
      ...p,
      x: p.x - 0.014 * antic + 0.034 * extension,
      lean: p.lean - 0.09 * antic + 0.23 * extension,
      headTilt: -0.09 * extension,
      armBack: [-0.12 - 0.2 * extension, 0.3 + 0.25 * antic + 0.2 * extension],
      legBack: [-0.05 - 0.24 * extension, 0.07],
      legFront: [0.06 + 0.15 * extension, -0.19 * extension],
    };
  }

  if (input.listener) {
    p = { ...p, headTilt: p.headTilt + 0.14 * contact, gazeX: 0.9 };
  } else if (gesture !== "none" && b.index >= 2) {
    const k = b.index === 2 ? ease.outCubic(clamp01(b.t * 2)) : hold;
    if (gesture === "wave") p = { ...p, armFront: [lerp(p.armFront[0], 2.7, k), lerp(p.armFront[1], 0.4 + 0.35 * Math.sin(local * 12), k)] };
    else if (gesture === "point") p = { ...p, armFront: [lerp(p.armFront[0], 1.55, k), lerp(p.armFront[1], 0, k)], gazeX: 1 };
    else if (gesture === "reach") p = { ...p, armFront: [lerp(p.armFront[0], 1.3, k), lerp(p.armFront[1], 0.15, k)], lean: p.lean + 0.05 * k };
    else if (gesture === "nod") p = { ...p, headTilt: p.headTilt + 0.18 * contact };
    else if (gesture === "turn") p = { ...p, gazeX: lerp(p.gazeX, -1, k), lean: p.lean - 0.03 * k };
    else if (gesture === "look") p = { ...p, gazeY: lerp(p.gazeY, -1, k), headTilt: p.headTilt - 0.1 * k };
  }
  return p;
}
