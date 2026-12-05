// Rig kits (docs/FILM_RESOURCES.md): the versioned resource and scene formats of a workspace's resource library, their
// strict validation. The film companion and browser run the same checks before storing or drawing a kit.
// Validation never trusts its input: every count, length, number and reference is bounded before it is used.

import { solve } from "../../../../packages/timeline/src/paper-rig.mjs";
export { solve };
export { ease } from "../../../../packages/timeline/src/rig-math.mjs";

export const KIT_FORMAT = "dyl-rig-kit";
export const RESOURCE_FORMAT = "dyl-rig-resource";
export const SCENE_FORMAT = "dyl-rig-scene";
export const LIMITS = Object.freeze({
  kitBytes: 256 * 1024,
  resourceBytes: 256 * 1024,
  sceneBytes: 64 * 1024,
  svgBytes: 64 * 1024,
  parts: 64,
  kitResources: 8,
  kitScenes: 8,
  svgElements: 2000,
  svgDepth: 16,
  svgAttrs: 32,
  svgAttrChars: 16384,
  svgFilterPrimitives: 8,
  partSide: 2048,
  resourcePixels: 6_000_000,
  keys: 64,
  attach: 8,
  anchors: 8,
  layers: 16,
  stances: 4,
  reviewFrames: 8,
  coord: 100_000,
  minDuration: 1.5,
  maxDuration: 15,
  fps: 30,
  contactGap: 0.5,
  titleChars: 120,
});

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const keysIn = (v, required, optional = []) => isObject(v) && required.every((k) => Object.hasOwn(v, k)) && Object.keys(v).every((k) => required.includes(k) || optional.includes(k));
const num = (v, lo = -LIMITS.coord, hi = LIMITS.coord) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const vec = (v, lo, hi) => Array.isArray(v) && v.length === 2 && num(v[0], lo, hi) && num(v[1], lo, hi);
const titleOk = (t) => typeof t === "string" && t.isWellFormed() && /\S/.test(t) && t.length <= LIMITS.titleChars && !/[\u0000-\u001f\u007f<>]/.test(t);
export const KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SHA = /^[0-9a-f]{64}$/;
const PART_ID = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
const ANCHOR = /^[A-Za-z][A-Za-z0-9]{0,15}$/;

// Sorted-key JSON: the exact bytes a resource or scene is stored and hashed as.
export const canonicalJson = (v) => JSON.stringify(v, (k, x) => (isObject(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));

// ---- strict passive SVG subset -------------------------------------------------------------------------------------
// A small tokenizer, not a sanitizer: anything outside the subset is refused, never rewritten. No DOCTYPE, entities,
// processing instructions, CDATA, text, scripts, styles, events, links or foreign content; `url(#id)` paint references
// only to ids defined in the same document.

const SVG_NS = "http://www.w3.org/2000/svg";
const ELEMENTS = new Set(["svg", "g", "defs", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "linearGradient", "radialGradient", "stop", "pattern", "clipPath", "filter", "feTurbulence", "feColorMatrix", "feGaussianBlur", "feOffset", "feBlend", "feComposite", "feFlood", "feMerge", "feMergeNode"]);
const PAINT = new Set(["fill", "stroke"]);
const REF_ONLY = new Set(["filter", "clip-path"]);
const COLOR_ATTRS = new Set(["stop-color", "flood-color"]);
const TRANSFORMS = new Set(["transform", "gradientTransform", "patternTransform"]);
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
// Every value is parsed against its attribute's grammar and range: finite numbers only, bounded coordinates, short
// lists, closed keyword sets, and filter regions/frequencies that keep a filter's work bounded.
const C = 100_000;
const NUM = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
const numIn = (v, lo, hi) => NUM.test(v) && Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi;
const listOf = (v, min, max, ok) => {
  const xs = v.trim().split(/[\s,]+/);
  return v.trim() !== "" && xs.length >= min && xs.length <= max && xs.every(ok);
};
const length = (lo, hi, pct = [lo, hi]) => (v) => (v.endsWith("%") ? numIn(v.slice(0, -1), pct[0], pct[1]) : numIn(v, lo, hi));
const oneOf = (...words) => (v) => words.includes(v);
const coord = length(-C, C, [-1000, 1000]);
const size = length(0, C, [0, 1000]);
const unit = (v) => numIn(v, 0, 1);
const UNITS = oneOf("userSpaceOnUse", "objectBoundingBox");
const RESULT = (v) => ID.test(v);
// the filter region: at most 4x the element box, a few element sizes away
const filterPos = (v, el) => (el === "filter" ? length(-4096, 4096, [-200, 100])(v) : coord(v));
const filterSize = (v, el) => (el === "filter" ? length(0, 4096, [0, 400])(v) && Number(v.replace("%", "")) > 0 : size(v));
const PATH_TOKEN = /([MmLlHhVvCcSsQqTtAaZz])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)|([\s,]+)/y;
function pathOk(d) {
  let pos = 0, first = true;
  while (pos < d.length) {
    PATH_TOKEN.lastIndex = pos;
    const m = PATH_TOKEN.exec(d);
    if (!m) return false;
    pos = PATH_TOKEN.lastIndex;
    if (m[1] && first && m[1] !== "M" && m[1] !== "m") return false;
    if (m[1]) first = false;
    else if (m[2] && (first || !numIn(m[2], -C, C))) return false;
  }
  return !first;
}
const TRANSFORM_END = /\s*$/y;
const ARITY = { matrix: [6], translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewX: [1], skewY: [1] };
const TRANSFORM_FN = /\s*(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^()]*)\)\s*,?/y;
function transformOk(v) {
  let pos = 0, n = 0;
  for (;;) {
    TRANSFORM_END.lastIndex = pos;
    if (TRANSFORM_END.test(v)) break;
    TRANSFORM_FN.lastIndex = pos;
    const m = TRANSFORM_FN.exec(v);
    if (!m || ++n > 16) return false;
    pos = TRANSFORM_FN.lastIndex;
    const name = m[1], args = m[2].trim() === "" ? [] : m[2].trim().split(/[\s,]+/);
    const bound = name === "scale" ? 100 : name.startsWith("skew") ? 89 : C;
    if (!ARITY[name].includes(args.length) || !args.every((x) => numIn(x, -bound, bound))) return false;
  }
  return n > 0 || v.trim() === "";
}
const VALUES = {
  d: pathOk,
  x: filterPos, y: filterPos, width: filterSize, height: filterSize,
  x1: coord, y1: coord, x2: coord, y2: coord, cx: coord, cy: coord, fx: coord, fy: coord, dx: coord, dy: coord,
  r: size, rx: size, ry: size,
  viewBox: (v) => listOf(v, 4, 4, (x) => numIn(x, -C, C)) && v.trim().split(/[\s,]+/).slice(2).every((x) => Number(x) > 0),
  points: (v) => listOf(v, 2, 4000, (x) => numIn(x, -C, C)) && v.trim().split(/[\s,]+/).length % 2 === 0,
  offset: length(0, 1, [0, 100]),
  opacity: unit, "fill-opacity": unit, "stroke-opacity": unit, "stop-opacity": unit, "flood-opacity": unit,
  "stroke-width": size,
  "stroke-linecap": oneOf("butt", "round", "square"),
  "stroke-linejoin": oneOf("miter", "round", "bevel"),
  "stroke-miterlimit": (v) => numIn(v, 1, 100),
  "stroke-dasharray": (v) => v === "none" || listOf(v, 1, 16, (x) => numIn(x, 0, C)),
  "stroke-dashoffset": (v) => numIn(v, -C, C),
  "fill-rule": oneOf("nonzero", "evenodd"), "clip-rule": oneOf("nonzero", "evenodd"),
  patternUnits: UNITS, patternContentUnits: UNITS, gradientUnits: UNITS, clipPathUnits: UNITS, filterUnits: UNITS, primitiveUnits: UNITS,
  spreadMethod: oneOf("pad", "reflect", "repeat"),
  preserveAspectRatio: (v) => /^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max))(?:\s+(?:meet|slice))?$/.test(v),
  type: oneOf("fractalNoise", "turbulence", "matrix", "saturate", "hueRotate", "luminanceToAlpha"),
  baseFrequency: (v) => listOf(v, 1, 2, (x) => numIn(x, 0, 2)),
  numOctaves: (v) => /^[1-4]$/.test(v),
  seed: (v) => numIn(v, 0, 1_000_000),
  stitchTiles: oneOf("stitch", "noStitch"),
  values: (v) => listOf(v, 1, 20, (x) => numIn(x, -360, 360)),
  stdDeviation: (v) => listOf(v, 1, 2, (x) => numIn(x, 0, 50)),
  in: (v) => v === "SourceGraphic" || v === "SourceAlpha" || RESULT(v), in2: (v) => v === "SourceGraphic" || v === "SourceAlpha" || RESULT(v),
  result: RESULT,
  mode: oneOf("normal", "multiply", "screen", "darken", "lighten", "overlay"),
  operator: oneOf("over", "in", "out", "atop", "xor", "arithmetic"),
  k1: (v) => numIn(v, -100, 100), k2: (v) => numIn(v, -100, 100), k3: (v) => numIn(v, -100, 100), k4: (v) => numIn(v, -100, 100),
};
const PLAIN = new Set(["id", ...Object.keys(VALUES)]);
const COLOR = /^(?:none|currentColor|transparent|#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,20})$/;
const NUMBER = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
const TOKEN = /\s*(?:<!--([\s\S]*?)-->|<\/([A-Za-z][A-Za-z0-9]*)\s*>|<([A-Za-z][A-Za-z0-9]*)((?:\s+[A-Za-z][A-Za-z0-9:-]*\s*=\s*(?:"[^"<&]*"|'[^'<&]*'))*)\s*(\/?)>)/y;
const WS_END = /\s*$/y;
const ATTR = /\s+([A-Za-z][A-Za-z0-9:-]*)\s*=\s*(?:"([^"<&]*)"|'([^'<&]*)')/g;

// The problems of one part's SVG text (empty when it is inside the subset). Also returns its declared size.
export function svgProblems(svg) {
  if (typeof svg !== "string" || !svg.isWellFormed()) return ["svg: not a well-formed string"];
  if (svg.length > LIMITS.svgBytes || new TextEncoder().encode(svg).length > LIMITS.svgBytes) return [`svg: larger than ${LIMITS.svgBytes} bytes`];
  if (svg.includes("&")) return ["svg: entity or character references are not allowed"];
  const stack = [], ids = new Set(), refs = new Set();
  let pos = 0, elements = 0, filters = 0, rootDone = false;
  const p = [];
  while (pos < svg.length && p.length === 0) {
    WS_END.lastIndex = pos;
    if (WS_END.test(svg)) break;
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(svg);
    if (!m) {
      p.push(`svg: unsupported content at character ${pos}`);
      break;
    }
    pos = TOKEN.lastIndex;
    const [, comment, close, open, attrText, selfClose] = m;
    if (comment !== undefined) {
      if (comment.includes("--")) p.push("svg: malformed comment");
      continue;
    }
    if (close !== undefined) {
      if (stack.pop() !== close) p.push(`svg: unbalanced </${close}>`);
      else if (stack.length === 0) rootDone = true;
      continue;
    }
    if (rootDone || (stack.length === 0 && open !== "svg")) {
      p.push("svg: one <svg> root element only");
      break;
    }
    if (!ELEMENTS.has(open)) {
      p.push(`svg: <${open}> is not allowed`);
      break;
    }
    if (++elements > LIMITS.svgElements) p.push(`svg: more than ${LIMITS.svgElements} elements`);
    if (open.startsWith("fe") && ++filters > LIMITS.svgFilterPrimitives) p.push(`svg: more than ${LIMITS.svgFilterPrimitives} filter primitives`);
    const attrs = new Map();
    for (const a of attrText.matchAll(ATTR)) {
      const name = a[1], value = a[2] ?? a[3];
      if (attrs.has(name)) p.push(`svg: duplicate ${name}`);
      attrs.set(name, value);
    }
    if (attrs.size > LIMITS.svgAttrs) p.push(`svg: more than ${LIMITS.svgAttrs} attributes on <${open}>`);
    for (const [name, value] of attrs) {
      if (value.length > LIMITS.svgAttrChars) p.push(`svg: ${name} is too long`);
      else if (name === "xmlns") {
        if (stack.length !== 0 || value !== SVG_NS) p.push("svg: unexpected xmlns");
      } else if (PAINT.has(name) || REF_ONLY.has(name)) {
        const ref = /^url\(#([A-Za-z][A-Za-z0-9_-]{0,63})\)$/.exec(value);
        if (ref) refs.add(ref[1]);
        else if (REF_ONLY.has(name) ? value !== "none" : !COLOR.test(value)) p.push(`svg: ${name} must be a colour or url(#id)`);
      } else if (COLOR_ATTRS.has(name)) {
        if (!COLOR.test(value)) p.push(`svg: ${name} must be a colour`);
      } else if (TRANSFORMS.has(name)) {
        if (!transformOk(value)) p.push(`svg: unsupported ${name}`);
      } else if (!PLAIN.has(name)) p.push(`svg: attribute ${name} is not allowed`);
      else if (name === "id") {
        if (!ID.test(value) || ids.has(value)) p.push("svg: bad or duplicate id");
        ids.add(value);
      } else if (!VALUES[name](value, open)) p.push(`svg: unsupported ${name} value`);
    }
    if (stack.length === 0) {
      const w = Number(attrs.get("width")), h = Number(attrs.get("height"));
      if (attrs.get("xmlns") !== SVG_NS) p.push("svg: the root needs the SVG namespace");
      if (!(NUMBER.test(attrs.get("width") ?? "") && NUMBER.test(attrs.get("height") ?? "") && w > 0 && h > 0 && w <= LIMITS.partSide * 2 && h <= LIMITS.partSide * 2)) p.push("svg: the root needs a numeric width and height");
      if (!/^\s*-?[\d.]+(?:[\s,]+-?[\d.]+){3}\s*$/.test(attrs.get("viewBox") ?? "")) p.push("svg: the root needs a viewBox");
    }
    if (selfClose) {
      if (stack.length === 0) rootDone = true;
    } else if (stack.push(open) > LIMITS.svgDepth) p.push(`svg: nested deeper than ${LIMITS.svgDepth}`);
  }
  if (!p.length && (stack.length || !rootDone)) p.push("svg: unclosed element");
  for (const r of refs) if (!ids.has(r)) p.push(`svg: url(#${r}) has no target`);
  return p;
}

// ---- resources -----------------------------------------------------------------------------------------------------

export const RIGS = Object.freeze({ character: ["paper-biped@1"], setting: ["paper-room@1"], prop: ["folded-sheet@1", "reaching-arm@1"] });
export const BIPED_PARTS = Object.freeze(["head", "bodice", "skirtStanding", "skirtSeated", "leg", "upperArm", "forearm", "handRelaxed", "handOpen", "handGrip", "thumb", "scarf", "scarfTail", "glasses", "eyeOpen", "eyeDown", "brow", "mouthNeutral", "mouthSmile", "mouthO"]);
const FIXED_PARTS = { "paper-biped@1": BIPED_PARTS, "folded-sheet@1": ["panel", "flapOut", "flapIn"], "reaching-arm@1": ["arm", "thumb"] };
const scaleOk = (v) => num(v, 0.05, 4);
const lenOk = (v) => num(v, 0.5, 1000);

function partProblems(id, part) {
  if (!keysIn(part, ["svg", "size", "pivot"], ["raster", "shadow"])) return [`part ${id}: unexpected fields`];
  const p = [];
  if (!vec(part.size, 1, LIMITS.partSide)) p.push(`part ${id}: size must be 1-${LIMITS.partSide}`);
  if (!vec(part.pivot, -LIMITS.partSide, LIMITS.partSide * 2)) p.push(`part ${id}: bad pivot`);
  if (part.raster !== undefined && part.raster !== 1 && part.raster !== 2) p.push(`part ${id}: raster must be 1 or 2`);
  if (part.shadow !== undefined && part.shadow !== false) p.push(`part ${id}: shadow can only be false`);
  return [...p, ...svgProblems(part.svg).map((x) => `part ${id}: ${x}`)];
}
const pixels = (part) => Math.round(part.size[0] * (part.raster ?? 2)) * Math.round(part.size[1] * (part.raster ?? 2));

function bipedProblems(d, parts) {
  if (!keysIn(d, ["scale", "rig"]) || !scaleOk(d.scale)) return ["character: data needs scale and rig"];
  const r = d.rig;
  if (!keysIn(r, ["neck", "headFollow", "shoulderFront", "shoulderBack", "upperArm", "forearm", "handGrip", "elbowBend", "scarf", "scarfTail", "face", "stances"])) return ["character: unexpected rig fields"];
  const p = [];
  for (const k of ["neck", "shoulderFront", "shoulderBack", "scarf", "scarfTail"]) if (!vec(r[k], -2000, 2000)) p.push(`character: bad ${k}`);
  for (const k of ["upperArm", "forearm", "handGrip"]) if (!lenOk(r[k])) p.push(`character: bad ${k}`);
  if (!num(r.headFollow, 0, 2)) p.push("character: bad headFollow");
  if (r.elbowBend !== 1 && r.elbowBend !== -1) p.push("character: elbowBend must be 1 or -1");
  const f = r.face;
  if (!keysIn(f, ["eyeNear", "eyeFar", "browNear", "browFar", "mouth", "farScale"]) || !num(f.farScale, 0.1, 2) || !["eyeNear", "eyeFar", "browNear", "browFar", "mouth"].every((k) => vec(f[k], -2000, 2000))) p.push("character: bad face");
  const st = r.stances;
  if (!isObject(st) || !Object.keys(st).length || Object.keys(st).length > LIMITS.stances) return [...p, "character: 1-4 stances"];
  for (const [name, s] of Object.entries(st)) {
    if (!/^[a-z]{1,16}$/.test(name) || !keysIn(s, ["skirt", "legFront", "legBack"]) || !Object.hasOwn(parts, s.skirt) || !vec(s.legFront, -2000, 2000) || !vec(s.legBack, -2000, 2000)) p.push(`character: bad stance ${name}`);
  }
  return p;
}
function roomProblems(d, parts) {
  if (!keysIn(d, ["size", "paper", "grain", "layers"])) return ["setting: data needs size, paper, grain and layers"];
  const p = [];
  if (!vec(d.size, 1, 8192)) p.push("setting: bad size");
  if (typeof d.paper !== "string" || !/^#[0-9A-Fa-f]{6}$/.test(d.paper)) p.push("setting: paper must be #rrggbb");
  if (d.grain !== null && !Object.hasOwn(parts, d.grain)) p.push("setting: grain must name a part or be null");
  if (!Array.isArray(d.layers) || d.layers.length > LIMITS.layers) return [...p, `setting: at most ${LIMITS.layers} layers`];
  d.layers.forEach((l, i) => {
    if (!keysIn(l, ["part", "at", "slot"]) || !Object.hasOwn(parts, l.part) || !vec(l.at, -8192, 8192) || !["back", "front"].includes(l.slot)) p.push(`setting: bad layer ${i}`);
  });
  return p;
}
function sheetProblems(d) {
  if (!keysIn(d, ["scale", "anchors"]) || !scaleOk(d.scale) || !isObject(d.anchors)) return ["prop: data needs scale and anchors"];
  const names = Object.keys(d.anchors);
  if (!names.length || names.length > LIMITS.anchors) return [`prop: 1-${LIMITS.anchors} anchors`];
  return names.filter((n) => !ANCHOR.test(n) || !keysIn(d.anchors[n], ["at"], ["flap"]) || !vec(d.anchors[n].at, -2000, 2000) || (d.anchors[n].flap !== undefined && d.anchors[n].flap !== true)).map((n) => `prop: bad anchor ${n.slice(0, 16)}`);
}

// The problems of one resource (empty when valid).
export function resourceProblems(r) {
  if (!keysIn(r, ["format", "version", "kind", "key", "title", "rig", "parts", "data"])) return ["resource: unexpected fields"];
  if (r.format !== RESOURCE_FORMAT || r.version !== 1) return ["resource: unsupported format or version"];
  if (!Object.hasOwn(RIGS, r.kind) || !RIGS[r.kind].includes(r.rig)) return ["resource: unsupported kind or rig"];
  const p = [];
  if (typeof r.key !== "string" || !KEY.test(r.key)) p.push("resource: bad key");
  if (!titleOk(r.title)) p.push("resource: bad title");
  if (!isObject(r.parts)) return [...p, "resource: parts must be an object"];
  const ids = Object.keys(r.parts);
  if (!ids.length || ids.length > LIMITS.parts) return [...p, `resource: 1-${LIMITS.parts} parts`];
  const fixed = FIXED_PARTS[r.rig];
  if (fixed && (ids.length !== fixed.length || !fixed.every((id) => Object.hasOwn(r.parts, id)))) return [...p, `resource: ${r.rig} needs exactly the parts ${fixed.join(", ")}`];
  for (const id of ids) {
    if (!PART_ID.test(id)) p.push("resource: bad part id");
    else p.push(...partProblems(id, r.parts[id]));
  }
  if (p.length) return p;
  if (ids.reduce((s, id) => s + pixels(r.parts[id]), 0) > LIMITS.resourcePixels) p.push(`resource: parts rasterise to more than ${LIMITS.resourcePixels} pixels`);
  if (r.rig === "paper-biped@1") p.push(...bipedProblems(r.data, r.parts));
  else if (r.rig === "paper-room@1") p.push(...roomProblems(r.data, r.parts));
  else if (r.rig === "folded-sheet@1") p.push(...sheetProblems(r.data));
  else if (!keysIn(r.data, ["scale"]) || !scaleOk(r.data.scale)) p.push("prop: data needs only scale");
  return p;
}

// ---- scenes --------------------------------------------------------------------------------------------------------

// The cast roles a scene names, and the kind/rig each must be.
export const ROLES = Object.freeze({ character: "paper-biped@1", setting: "paper-room@1", sheet: "folded-sheet@1", arm: "reaching-arm@1" });
export const EASES = Object.freeze(["linear", "inOutSine", "inOutCubic", "outCubic", "outBack"]);
const VEC_TRACKS = ["camera", "root", "gaze", "courier.pos"];
const NUM_TRACKS = ["zoom", "lean", "head", "brow", "browTilt", "legFront", "legBack", "scarf", "handFront.rot", "handBack.rot", "courier.rot", "letter.rot", "letter.open"];
const TARGET_TRACKS = ["handFront", "handBack"];
const REQUIRED_TRACKS = ["camera", "root", "handFront", "handBack"];
const STEPS = { "handFront.shape": ["Relaxed", "Open", "Grip"], "handBack.shape": ["Relaxed", "Open", "Grip"], eye: ["Open", "Down"], mouth: ["Neutral", "Smile", "O"] };
const refOk = (v) => keysIn(v, ["key", "sha256"]) && typeof v.key === "string" && KEY.test(v.key) && typeof v.sha256 === "string" && SHA.test(v.sha256);

function keyProblems(name, keys, duration, valueOk) {
  if (!Array.isArray(keys) || !keys.length || keys.length > LIMITS.keys) return [`track ${name}: 1-${LIMITS.keys} keys`];
  let last = -1;
  for (const k of keys) {
    if (!Array.isArray(k) || k.length < 2 || k.length > 3 || !num(k[0], 0, duration) || k[0] <= last || !valueOk(k[1]) || (k.length === 3 && !EASES.includes(k[2]))) return [`track ${name}: bad key`];
    last = k[0];
  }
  return [];
}

// The problems of a scene on its own (cast resources are checked by castProblems).
export function sceneProblems(s) {
  if (!keysIn(s, ["format", "version", "key", "title", "cast", "duration", "stance", "attach", "tracks", "steps"], ["contact", "reviewFrames"])) return ["scene: unexpected fields"];
  if (s.format !== SCENE_FORMAT || s.version !== 1) return ["scene: unsupported format or version"];
  const p = [];
  if (typeof s.key !== "string" || !KEY.test(s.key)) p.push("scene: bad key");
  if (!titleOk(s.title)) p.push("scene: bad title");
  if (!keysIn(s.cast, ["character", "setting", "sheet"], ["arm"]) || !Object.values(s.cast).every(refOk)) p.push("scene: cast needs character, setting and sheet (and optionally arm) as {key, sha256}");
  if (!num(s.duration, LIMITS.minDuration, LIMITS.maxDuration)) return [...p, `scene: duration must be ${LIMITS.minDuration}-${LIMITS.maxDuration} s`];
  const d = s.duration;
  if (typeof s.stance !== "string" || !/^[a-z]{1,16}$/.test(s.stance)) p.push("scene: bad stance");
  if (!isObject(s.tracks) || !isObject(s.steps)) return [...p, "scene: tracks and steps must be objects"];
  for (const name of Object.keys(s.tracks)) {
    const keys = s.tracks[name];
    if (VEC_TRACKS.includes(name)) p.push(...keyProblems(name, keys, d, (v) => vec(v)));
    else if (NUM_TRACKS.includes(name)) p.push(...keyProblems(name, keys, d, (v) => num(v)));
    else if (TARGET_TRACKS.includes(name)) p.push(...keyProblems(name, keys, d, (v) => vec(v) || (keysIn(v, ["at"]) && typeof v.at === "string" && ANCHOR.test(v.at))));
    else p.push(`scene: unknown track ${name.slice(0, 24)}`);
  }
  for (const name of REQUIRED_TRACKS) if (!Object.hasOwn(s.tracks, name)) p.push(`scene: track ${name} is required`);
  if (Object.hasOwn(s.tracks, "courier.rot") && !Object.hasOwn(s.tracks, "courier.pos")) p.push("scene: courier.rot needs courier.pos");
  for (const name of Object.keys(s.steps)) {
    if (!Object.hasOwn(STEPS, name)) p.push(`scene: unknown step ${name.slice(0, 24)}`);
    else p.push(...keyProblems(name, s.steps[name], d, (v) => STEPS[name].includes(v)).map((x) => x.replace("track", "step")));
  }
  if (!Array.isArray(s.attach) || !s.attach.length || s.attach.length > LIMITS.attach) p.push(`scene: 1-${LIMITS.attach} attach entries`);
  else {
    let last = -1;
    s.attach.forEach((a, i) => {
      if (!keysIn(a, ["t", "to", "anchor"]) || !num(a.t, 0, d) || (i === 0 ? a.t !== 0 : a.t <= last) || !["courier", "handFront", "handBack"].includes(a.to) || typeof a.anchor !== "string" || !ANCHOR.test(a.anchor)) p.push(`scene: bad attach ${i}`);
      else last = a.t;
      if (a?.to === "courier" && !Object.hasOwn(s.tracks, "courier.pos")) p.push("scene: the courier holds the sheet without a courier.pos track");
    });
  }
  if (s.contact !== undefined && (!keysIn(s.contact, ["time", "hand", "anchor", "holdUntil"]) || !num(s.contact.time, 0, d) || !num(s.contact.holdUntil, s.contact.time, d) || !["Front", "Back"].includes(s.contact.hand) || typeof s.contact.anchor !== "string" || !ANCHOR.test(s.contact.anchor))) p.push("scene: bad contact");
  if (s.reviewFrames !== undefined && (!isObject(s.reviewFrames) || Object.keys(s.reviewFrames).length > LIMITS.reviewFrames || !Object.entries(s.reviewFrames).every(([k, v]) => /^[a-z]{1,16}$/.test(k) && num(v, 0, d)))) p.push("scene: bad reviewFrames");
  if (Object.hasOwn(s.tracks, "courier.pos") && !Object.hasOwn(s.cast ?? {}, "arm")) p.push("scene: a courier track needs an arm in the cast");
  return p;
}

// The problems of a scene against its resolved cast ({role: resource}), including its motion over every frame.
export function castProblems(scene, cast) {
  const p = [];
  for (const [role, rig] of Object.entries(ROLES)) {
    const r = cast[role];
    if (r === undefined) {
      if (role !== "arm" && Object.hasOwn(scene.cast, role)) p.push(`scene: ${role} is missing`);
      continue;
    }
    if (r.rig !== rig) p.push(`scene: ${role} must be a ${rig} resource`);
  }
  if (p.length) return p;
  const anchors = cast.sheet.data.anchors;
  if (!Object.hasOwn(cast.character.data.rig.stances, scene.stance)) p.push(`scene: the character has no stance ${scene.stance}`);
  for (const name of TARGET_TRACKS) for (const k of scene.tracks[name]) if (isObject(k[1]) && !Object.hasOwn(anchors, k[1].at)) p.push(`scene: ${name} names an unknown anchor`);
  for (const a of scene.attach) if (!Object.hasOwn(anchors, a.anchor)) p.push("scene: attach names an unknown anchor");
  if (scene.contact && !Object.hasOwn(anchors, scene.contact.anchor)) p.push("scene: contact names an unknown anchor");
  if (p.length) return p;
  return motionProblems(composeDesign(cast), scene);
}

// A still, valid scene of a chosen cast ({role: {content, ref: {key, sha256}}}): a standing pose holding the sheet, no
// story action. null when the cast cannot form one. Shared by the scene-data example and the kit-request starter.
export function stillScene(cast, key = "example-still", title = "Example") {
  const { character, setting, sheet, arm } = cast;
  if (!character || !setting || !sheet) return null;
  const [w, h] = setting.content.data.size;
  const stances = Object.keys(character.content.data.rig.stances);
  const anchor = Object.entries(sheet.content.data.anchors).find(([, a]) => !a.flap)?.[0] ?? Object.keys(sheet.content.data.anchors)[0];
  const root = [Math.round(w * 0.62), Math.round(h * 0.565)];
  const scene = { format: SCENE_FORMAT, version: 1, key, title, cast: { character: character.ref, setting: setting.ref, sheet: sheet.ref, ...(arm ? { arm: arm.ref } : {}) }, duration: 4, stance: stances.includes("standing") ? "standing" : stances[0], attach: [{ t: 0, to: "handFront", anchor }], tracks: { camera: [[0, [root[0], Math.round(h / 2)]]], zoom: [[0, 1.5]], root: [[0, root]], handFront: [[0, [60, -60]]], handBack: [[0, [30, 30]]] }, steps: {} };
  const contents = Object.fromEntries(Object.entries(cast).filter(([, x]) => x).map(([role, x]) => [role, x.content]));
  return sceneProblems(scene).length || castProblems(scene, contents).length ? null : scene;
}

// Every frame must solve to finite, bounded placements, and a declared contact must hold (grip on its anchor).
export function motionProblems(design, scene) {
  const frames = Math.round(scene.duration * LIMITS.fps);
  for (let i = 0; i <= frames; i++) {
    const t = Math.min(scene.duration, i / LIMITS.fps);
    let s;
    try {
      s = solve(design, scene, t);
    } catch {
      return [`scene: motion cannot be solved at ${t.toFixed(2)} s`];
    }
    if (!s.items.every((it) => Object.hasOwn(design.parts, it.part) && [it.x, it.y, it.rot, it.sx, it.sy].every((v) => num(v)))) return [`scene: motion leaves bounds at ${t.toFixed(2)} s`];
    if (!vec(s.camera.at) || !num(s.camera.zoom, 0.1, 10)) return [`scene: camera leaves bounds at ${t.toFixed(2)} s`];
    const c = scene.contact;
    if (c && t >= c.time - 1e-9 && t <= c.holdUntil + 1e-9) {
      const g = s.debug.hands[c.hand].grip, a = s.debug.anchors[c.anchor];
      if (Math.hypot(g[0] - a[0], g[1] - a[1]) > LIMITS.contactGap) return [`scene: the ${c.hand.toLowerCase()} hand leaves its contact at ${t.toFixed(2)} s`];
    }
  }
  return [];
}

// Numbers a reviewer (or an assistant, as text) can check without seeing frames: per frame at 30 fps, how far each
// grip ends from its target (an unreachable target), the contact gap, how far each hand travels relative to the body,
// and the share of frames whose joints stay inside a 16:9 view of the camera. Never throws on a scene that passed
// sceneProblems/castProblems.
export function motionDiagnostics(design, scene) {
  const frames = Math.round(scene.duration * LIMITS.fps);
  const r2 = (v) => Math.round(v * 100) / 100;
  const out = { frames: frames + 1, durationSeconds: scene.duration, contact: null, maxTargetMissPx: { Front: 0, Back: 0 }, handTravelPx: { Front: 0, Back: 0 }, jointsInViewFraction: 0 };
  let prev = null, inView = 0, gap = 0;
  for (let i = 0; i <= frames; i++) {
    const t = Math.min(scene.duration, i / LIMITS.fps);
    const s = solve(design, scene, t), d = s.debug;
    const k = Math.min(1280 / design.location.size[0], 720 / design.location.size[1]) * s.camera.zoom;
    const pts = [d.neck, d.root, d.hands.Front.grip, d.hands.Back.grip, d.hands.Front.elbow, d.hands.Back.elbow];
    if (pts.every((p) => Math.abs(k * (p[0] - s.camera.at[0])) <= 640 && Math.abs(k * (p[1] - s.camera.at[1])) <= 360)) inView++;
    const cur = {};
    for (const side of ["Front", "Back"]) {
      const h = d.hands[side];
      out.maxTargetMissPx[side] = Math.max(out.maxTargetMissPx[side], Math.hypot(h.grip[0] - h.target[0], h.grip[1] - h.target[1]));
      cur[side] = [h.grip[0] - d.root[0], h.grip[1] - d.root[1]];
      if (prev) out.handTravelPx[side] += Math.hypot(cur[side][0] - prev[side][0], cur[side][1] - prev[side][1]);
    }
    prev = cur;
    const c = scene.contact;
    if (c && t >= c.time - 1e-9 && t <= c.holdUntil + 1e-9) gap = Math.max(gap, Math.hypot(d.hands[c.hand].grip[0] - d.anchors[c.anchor][0], d.hands[c.hand].grip[1] - d.anchors[c.anchor][1]));
  }
  if (scene.contact) out.contact = { hand: scene.contact.hand, anchor: scene.contact.anchor, from: scene.contact.time, until: scene.contact.holdUntil, maxGapPx: r2(gap) };
  for (const side of ["Front", "Back"]) {
    out.maxTargetMissPx[side] = r2(out.maxTargetMissPx[side]);
    out.handTravelPx[side] = Math.round(out.handTravelPx[side]);
  }
  out.jointsInViewFraction = r2(inView / (frames + 1));
  return out;
}

// The problems of a kit (resources and scenes it brings). Scenes may name resources of the kit or of the library;
// the caller resolves and checks those (castProblems).
export function kitProblems(kit, size) {
  if (size > LIMITS.kitBytes) return [`kit: larger than ${LIMITS.kitBytes} bytes`];
  if (!keysIn(kit, ["format", "version", "title", "resources", "scenes"])) return ["kit: unexpected fields"];
  if (kit.format !== KIT_FORMAT || kit.version !== 1) return ["kit: unsupported format or version"];
  const p = [];
  if (!titleOk(kit.title)) p.push("kit: bad title");
  if (!Array.isArray(kit.resources) || kit.resources.length > LIMITS.kitResources || !Array.isArray(kit.scenes) || kit.scenes.length > LIMITS.kitScenes || kit.resources.length + kit.scenes.length === 0) return [...p, `kit: up to ${LIMITS.kitResources} resources and ${LIMITS.kitScenes} scenes`];
  const keys = new Set();
  for (const [i, r] of kit.resources.entries()) {
    p.push(...resourceProblems(r).map((x) => `resources[${i}] ${x}`));
    if (keys.has(r?.key)) p.push(`resources[${i}]: duplicate key`);
    keys.add(r?.key);
  }
  for (const [i, s] of kit.scenes.entries()) {
    p.push(...sceneProblems(s).map((x) => `scenes[${i}] ${x}`));
    if (keys.has(s?.key)) p.push(`scenes[${i}]: duplicate key`);
    keys.add(s?.key);
  }
  return p.slice(0, 50);
}

// ---- the fixed adapter -----------------------------------------------------------------------------------------------
// From the G0 experiment: static resources + one scene's keyframes + a time -> a flat list of part placements. Pure
// geometry: the same design, scene and time always give the same frame.

// The design the solver reads, from a scene's validated cast. Part ids are namespaced so resources cannot collide.
export function composeDesign(cast) {
  const parts = { ...cast.character.parts, letterPanel: cast.sheet.parts.panel, letterFlapOut: cast.sheet.parts.flapOut, letterFlapIn: cast.sheet.parts.flapIn };
  if (cast.arm) Object.assign(parts, { courierArm: cast.arm.parts.arm, courierThumb: cast.arm.parts.thumb });
  for (const [id, part] of Object.entries(cast.setting.parts)) parts[`set.${id}`] = part;
  const d = cast.setting.data;
  return {
    parts,
    character: cast.character.data,
    letter: cast.sheet.data,
    courier: cast.arm ? cast.arm.data : null,
    location: { size: d.size, layers: d.layers.map((l) => ({ ...l, part: `set.${l.part}` })) },
    paper: d.paper,
    grain: d.grain === null ? null : `set.${d.grain}`,
  };
}
