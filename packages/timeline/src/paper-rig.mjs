// Solve an approved paper rig scene in its authored units. The browser paints these layers and the companion
// measures the same hand contacts. The caller owns validation of the versioned kit.
import { bendDistance, ease, firstBoneOffset, rotatePoint as rot } from "./rig-math.mjs";

const RAD = Math.PI / 180;
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const dir = (a) => [Math.cos(a), Math.sin(a)];
const angle = (from, to) => Math.atan2(to[1] - from[1], to[0] - from[0]);

// keys: [[time, value, easeName?], ...] sorted by time; the ease names the curve arriving at that key
function span(keys, t) {
  if (t <= keys[0][0]) return [keys[0], keys[0], 0];
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) return [keys[i - 1], keys[i], ease[keys[i][2] ?? "inOutCubic"]((t - keys[i - 1][0]) / (keys[i][0] - keys[i - 1][0]))];
  }
  const last = keys[keys.length - 1];
  return [last, last, 0];
}
const trackNum = (shot, name, t, dflt = 0) => {
  const keys = shot.tracks[name];
  if (!keys) return dflt;
  const [a, b, u] = span(keys, t);
  return a[1] + (b[1] - a[1]) * u;
};
const trackVec = (shot, name, t, resolveV = (v) => v) => {
  const [a, b, u] = span(shot.tracks[name], t);
  const p = resolveV(a[1]), q = resolveV(b[1]);
  return [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u];
};
const step = (shot, name, t, dflt) => {
  let v = dflt;
  for (const [kt, kv] of shot.steps?.[name] ?? []) if (kt <= t + 1e-9) v = kv;
  return v;
};

function body(design, shot, t) {
  const R = design.character.rig, s = design.character.scale;
  const root = trackVec(shot, "root", t), lean = trackNum(shot, "lean", t) * RAD;
  const at = (p) => add(root, mul(rot(p, lean), s));
  return { root, lean, s, at, shoulder: { Front: at(R.shoulderFront), Back: at(R.shoulderBack) } };
}

// Two-bone arm: the track gives the grip point (rig units from the root, or {at: anchor}); the hand's world angle is
// its own track, so the wrist follows exactly and a reachable grip target is met without iteration.
function hand(design, shot, t, side, anchorOf) {
  const b = body(design, shot, t), R = design.character.rig, s = b.s, name = `hand${side}`;
  const target = trackVec(shot, name, t, (v) => (Array.isArray(v) ? add(b.root, mul(v, s)) : anchorOf(v.at)));
  const S = b.shoulder[side];
  const hr = shot.tracks[`${name}.rot`] ? trackNum(shot, `${name}.rot`, t) * RAD : angle(S, target);
  const L1 = R.upperArm * s, L2 = R.forearm * s, g = R.handGrip * s;
  const want = sub(target, mul(dir(hr), g));
  const d = Math.hypot(want[0] - S[0], want[1] - S[1]), a = angle(S, want);
  const dc = bendDistance(d, L1, L2, 1e-3);
  const wrist = add(S, mul(dir(a), dc));
  const phi = firstBoneOffset(dc, L1, L2);
  const elbow = add(S, mul(dir(a + phi * R.elbowBend), L1));
  return { shoulder: S, elbow, wrist, rot: hr, grip: add(wrist, mul(dir(hr), g)), target };
}

const attachIndex = (shot, t) => shot.attach.reduce((k, a, i) => (a.t <= t + 1e-9 ? i : k), 0);

// The sheet hangs from whoever holds it (attach[k]). While a hand holds it, that hand's own {at} keys mean "where the
// anchor was when it was taken", resolved through the previous holder, so there is no cycle (depth <= attach count).
function letter(design, shot, t, k) {
  if (k < 0) throw new Error("a hand that holds the sheet from the start needs numeric keys");
  const L = design.letter, att = shot.attach[k];
  const lrot = trackNum(shot, "letter.rot", t) * RAD, open = trackNum(shot, "letter.open", t, -1);
  const local = (name) => {
    const a = L.anchors[name];
    return mul(rot(a.flap ? [a.at[0], a.at[1] * open] : a.at, lrot), L.scale);
  };
  const held = att.to === "courier" ? trackVec(shot, "courier.pos", t) : hand(design, shot, t, att.to.slice(4), (n) => letter(design, shot, att.t, k - 1).anchor(n)).grip;
  const origin = sub(held, local(att.anchor));
  return { origin, rot: lrot, open, scale: L.scale, anchor: (name) => add(origin, local(name)) };
}

// `blink(t, sceneKey)` gives 1 (open) .. 0 (shut); the web app passes choreography's blinkAt.
export function solve(design, shot, t, blink = () => 1) {
  const C = design.character, R = C.rig, s = C.scale, b = body(design, shot, t);
  const k = attachIndex(shot, t), att = shot.attach[k], L = letter(design, shot, t, k);
  const hands = {};
  for (const side of ["Front", "Back"]) {
    const holder = att.to === `hand${side}`;
    hands[side] = hand(design, shot, t, side, holder ? (n) => letter(design, shot, att.t, k - 1).anchor(n) : L.anchor);
  }
  const items = [];
  const put = (part, [x, y], r = 0, sx = 1, sy = sx, shade = false) => items.push({ part, x, y, rot: r, sx, sy, shade });
  const limb = (side, shade) => {
    const h = hands[side];
    put("upperArm", h.shoulder, angle(h.shoulder, h.elbow) - Math.PI / 2, s, s, shade);
    put("forearm", h.elbow, angle(h.elbow, h.wrist) - Math.PI / 2, s, s, shade);
    put(`hand${step(shot, `hand${side}.shape`, t, "Relaxed")}`, h.wrist, h.rot - Math.PI / 2, s, s, shade);
  };
  const layers = (slot) => design.location.layers.filter((l) => l.slot === slot).forEach((l) => put(l.part, l.at));

  layers("back");
  limb("Back", true);
  const st = R.stances[shot.stance];
  put("leg", add(b.root, mul(st.legBack, s)), trackNum(shot, "legBack", t) * RAD, s, s, true);
  put("leg", add(b.root, mul(st.legFront, s)), trackNum(shot, "legFront", t) * RAD, s);
  put(st.skirt, b.root, 0, s);
  put("bodice", b.root, b.lean, s);
  put("scarfTail", b.at(R.scarfTail), trackNum(shot, "scarf", t) * RAD, s);

  const neck = b.at(R.neck), headRot = b.lean * R.headFollow + trackNum(shot, "head", t) * RAD;
  const hp = (p) => add(neck, mul(rot(p, headRot), s));
  put("head", neck, headRot, s);
  const eye = step(shot, "eye", t, "Open"), gaze = shot.tracks.gaze ? trackVec(shot, "gaze", t) : [0, 0];
  const lid = eye === "Open" ? Math.max(0.12, blink(t, shot.key)) : 1;
  const brow = [0, -trackNum(shot, "brow", t)], browRot = headRot + trackNum(shot, "browTilt", t) * RAD, far = R.face.farScale;
  put(`eye${eye}`, hp(add(R.face.eyeFar, gaze)), headRot, s * far, s * far * lid);
  put(`eye${eye}`, hp(add(R.face.eyeNear, gaze)), headRot, s, s * lid);
  put("brow", hp(add(R.face.browFar, brow)), browRot, s * far);
  put("brow", hp(add(R.face.browNear, brow)), browRot, s);
  put(`mouth${step(shot, "mouth", t, "Neutral")}`, hp(R.face.mouth), headRot, s);
  put("glasses", hp(R.face.eyeNear), headRot, s);
  put("scarf", b.at(R.scarf), (b.lean + headRot) / 2, s);

  layers("front");
  const courier = shot.tracks["courier.pos"] ? { pos: trackVec(shot, "courier.pos", t), rot: trackNum(shot, "courier.rot", t) * RAD } : null;
  if (courier) put("courierArm", courier.pos, courier.rot, design.courier.scale);
  limb("Front", false);

  // the sheet below the fold, then the flap: its outside while folded down, its inside once lifted past the fold
  put("letterPanel", L.origin, L.rot, L.scale);
  if (L.open < 0) put("letterFlapOut", L.origin, L.rot, L.scale, L.scale * -L.open);
  else put("letterFlapIn", L.origin, L.rot, L.scale, L.scale * L.open);
  // thumbs go over the paper, the rest of each hand stays behind it: that overlap is what reads as a grasp
  for (const side of ["Back", "Front"]) if (step(shot, `hand${side}.shape`, t, "Relaxed") === "Grip") put("thumb", hands[side].grip, hands[side].rot - Math.PI / 2, s);
  if (courier && att.to === "courier") put("courierThumb", courier.pos, courier.rot + Math.PI / 2, design.courier.scale);

  const anchors = Object.fromEntries(Object.keys(design.letter.anchors).map((n) => [n, L.anchor(n)]));
  return { t, camera: { at: trackVec(shot, "camera", t), zoom: trackNum(shot, "zoom", t, 1) }, items, debug: { holder: att.to, hands, anchors, root: b.root, neck, courier: courier?.pos ?? null } };
}
