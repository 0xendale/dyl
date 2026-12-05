// A film's production settings draft, version 1 (issue #102): the Preview's editing values plus the metadata of the
// files it had attached (name, size, sha256, the browser-reported type), never the files' bytes. Shared by the web app
// and the film companion, which validates every draft it reads or writes; plain JavaScript, no imports but plan-shots.
// The enums and shot limits are the Preview's own (workspace-video.ts, look.ts); a web test checks they still agree.
import { MAX_SHOTS } from "./plan-shots.mjs";

export const DRAFT_FORMAT = "dyl-production-draft";
export const DRAFT_VERSION = 1;
export const DRAFT_LIMITS = Object.freeze({
  shots: MAX_SHOTS,
  minSeconds: 1.5,
  maxSeconds: 15,
  maxGain: 1.5,
  captionChars: 1000,
  nameChars: 255,
  mediaTypeChars: 127,
  // AUDIO_LIMITS.maxFileBytes and CLIP_LIMITS.maxFileBytes
  audioBytes: 50 * 1024 * 1024,
  visualBytes: 150 * 1024 * 1024,
  // the companion's request body limit (MAX_BODY_BYTES); the stored file adds identity and recent operations
  bodyBytes: 256 * 1024,
  fileBytes: 512 * 1024,
  operations: 32,
});
export const DRAFT_ASPECTS = Object.freeze(["16:9", "9:16"]);
export const DRAFT_SETTINGS = Object.freeze(["interior", "porch", "water", "street", "workspace", "nature"]);
export const DRAFT_STYLES = Object.freeze(["ink-and-wash", "cel-cartoon", "cinematic-glow", "watercolor", "pastel"]);
export const DRAFT_PALETTES = Object.freeze(["auto", "porcelain-night", "kitchen-morning", "dusk-ember", "sea-glass", "paper-moon"]);
const LANES = ["narration", "music", "cues"];
const SHOT_FIELDS = ["duration", "setting", "caption", "fit", "visual", "narration"];
const SHA = /^[0-9a-f]{64}$/;
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/;

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const exact = (v, keys) => isObject(v) && Object.keys(v).sort().join(",") === [...keys].sort().join(",");
const text = (v, max) => typeof v === "string" && v.isWellFormed() && v.length <= max;
// JSON with every object's keys sorted: the bytes hashed for a draft or a request, the same in browser and companion.
export const canonical = (v) => JSON.stringify(v, (k, x) => (isObject(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));

// One attachment slot. `kind` "audio" (narration, music) or "visual" (picture or clip) picks the size limit.
export function slotProblems(slot, kind) {
  const max = kind === "audio" ? DRAFT_LIMITS.audioBytes : DRAFT_LIMITS.visualBytes;
  if (!exact(slot, ["name", "byteLength", "sha256", "mediaType"])) return ["unexpected fields"];
  const p = [];
  if (!text(slot.name, DRAFT_LIMITS.nameChars) || !/\S/.test(slot.name)) p.push("bad name");
  if (!Number.isInteger(slot.byteLength) || slot.byteLength < 1 || slot.byteLength > max) p.push(`byteLength must be 1..${max}`);
  if (typeof slot.sha256 !== "string" || !SHA.test(slot.sha256)) p.push("sha256 is not a lowercase SHA-256");
  if (slot.mediaType !== null && !(typeof slot.mediaType === "string" && slot.mediaType.length <= DRAFT_LIMITS.mediaTypeChars && MEDIA_TYPE.test(slot.mediaType))) p.push("bad mediaType");
  return p;
}

// The problems of a draft for a plan of `shotCount` shots (empty when valid). Strict: exact keys, closed enums,
// finite bounded numbers, shot keys "1".."shotCount" with at least one value each.
export function draftProblems(draft, shotCount) {
  if (!Number.isInteger(shotCount) || shotCount < 1 || shotCount > DRAFT_LIMITS.shots) return ["the plan has no shots to bind"];
  if (!exact(draft, ["aspect", "captions", "look", "lanes", "shots", "music"])) return ["draft: unexpected fields"];
  const p = [];
  if (!DRAFT_ASPECTS.includes(draft.aspect)) p.push("aspect: not 16:9 or 9:16");
  if (typeof draft.captions !== "boolean") p.push("captions: not a boolean");
  if (!exact(draft.look, ["style", "palette"]) || !DRAFT_STYLES.includes(draft.look.style) || !DRAFT_PALETTES.includes(draft.look.palette)) p.push("look: unknown style or palette");
  if (!exact(draft.lanes, LANES)) p.push("lanes: unexpected fields");
  else
    for (const l of LANES) {
      const v = draft.lanes[l];
      if (!exact(v, ["muted", "gain"]) || typeof v.muted !== "boolean" || typeof v.gain !== "number" || !Number.isFinite(v.gain) || v.gain < 0 || v.gain > DRAFT_LIMITS.maxGain) p.push(`lanes.${l}: muted must be a boolean and gain 0..${DRAFT_LIMITS.maxGain}`);
    }
  if (draft.music !== null) for (const x of slotProblems(draft.music, "audio")) p.push(`music: ${x}`);
  if (!isObject(draft.shots)) return [...p, "shots: not an object"];
  for (const [key, s] of Object.entries(draft.shots)) {
    const where = `shots.${key.slice(0, 8)}`;
    if (!/^[1-9][0-9]?$/.test(key) || Number(key) > shotCount) {
      p.push(`${where}: not a shot of this plan (1..${shotCount})`);
      continue;
    }
    if (!isObject(s) || Object.keys(s).length === 0 || Object.keys(s).some((k) => !SHOT_FIELDS.includes(k))) {
      p.push(`${where}: unexpected fields`);
      continue;
    }
    const d = s.duration;
    // the Preview's steps: clampDuration keeps one decimal inside MIN_SHOT_SECONDS..MAX_SHOT_SECONDS
    if (d !== undefined && !(typeof d === "number" && Number.isFinite(d) && d >= DRAFT_LIMITS.minSeconds && d <= DRAFT_LIMITS.maxSeconds && Math.round(d * 10) / 10 === d)) p.push(`${where}.duration: must be ${DRAFT_LIMITS.minSeconds}..${DRAFT_LIMITS.maxSeconds} s in tenths`);
    if (s.setting !== undefined && !DRAFT_SETTINGS.includes(s.setting)) p.push(`${where}.setting: unknown`);
    if (s.caption !== undefined && !text(s.caption, DRAFT_LIMITS.captionChars)) p.push(`${where}.caption: text up to ${DRAFT_LIMITS.captionChars} characters`);
    if (s.fit !== undefined && s.fit !== true) p.push(`${where}.fit: only true is stored`);
    if (s.visual !== undefined) for (const x of slotProblems(s.visual, "visual")) p.push(`${where}.visual: ${x}`);
    if (s.narration !== undefined) for (const x of slotProblems(s.narration, "audio")) p.push(`${where}.narration: ${x}`);
  }
  return p;
}
