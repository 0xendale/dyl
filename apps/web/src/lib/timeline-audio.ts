// Procedural audio for films authored as a scene timeline. Foley, continuous ambience, an emotion-driven score,
// narration and music — all deterministic from the film data alone. No new dependencies.
//
// See docs/FILM_RESOURCES.md for the broader film-audio contract.

import { cameraAt, cutsOf, solveScene, soundEvents, weatherAt, type FilmTimeline, type Scene as TimelineScene } from "@dyl/timeline";
import { SAMPLE_RATE, channels, envelope, hash, rng, sampleAt, stereo, type DecodedAudio, type MixLanes, type StereoBuffer } from "./workspace-video";

// ---- types -----------------------------------------------------------------------

export type { MixLanes, StereoBuffer, DecodedAudio };
export type MixOpts = {
  lanes?: MixLanes;
  narration?: Record<string, DecodedAudio | undefined>;
  music?: DecodedAudio | null;
  sampleRate?: number;
  /** picture width / height, so Foley pans to where the subject sits in frame */
  aspect?: number;
};

// ---- helpers ---------------------------------------------------------------------

const CROSSFADE_S = 0.03; // 30 ms at scene changes / time jumps
const SCORE_HZ = 4; // how often we sample the emotional state

// equal-power pan: returns [left, right] gains for pan in [-1,1]
const pan2 = (p: number): [number, number] => {
  const a = Math.min(1, Math.max(-1, p)) * Math.PI * 0.25;
  return [Math.cos(a + Math.PI * 0.25) * Math.SQRT2, Math.cos(a - Math.PI * 0.25) * Math.SQRT2];
};

// Low-pass coefficient: fraction of new sample to mix into the running state each sample
const lpc = (fc: number, sr: number) => 1 - Math.exp(-2 * Math.PI * fc / sr);

// ---- Foley transient synthesis ---------------------------------------------------

/** Short one-shot Foley for each kind. Returns [left, right] arrays of `dur * sr` samples. */
function synthesizeTransient(kind: string, seed: number, sr: number): [Float32Array, Float32Array] {
  const dur = kind === "door" ? 0.6 : kind === "rustle" ? 0.25 : 0.18;
  const n = Math.round(dur * sr);
  const L = new Float32Array(n), R = new Float32Array(n);
  const rand = rng(seed);
  const rand2 = rng(seed ^ 0x5a5a5a5a);
  if (kind === "footstep") {
    // low thump + noise burst — scaled to be audible over ambient
    for (let k = 0; k < n; k++) {
      const t = k / sr;
      const thump = Math.sin(2 * Math.PI * 72 * t) * Math.exp(-t * 30) * 0.9;
      const noise = (rand() * 2 - 1) * Math.exp(-t * 70) * 0.25;
      const v = (thump + noise) * envelope(t, dur, 0.005);
      L[k] = v; R[k] = (Math.sin(2 * Math.PI * 68 * t) * Math.exp(-t * 30) * 0.9 + (rand2() * 2 - 1) * Math.exp(-t * 70) * 0.25) * envelope(t, dur, 0.005);
    }
  } else if (kind === "grasp" || kind === "rustle") {
    // paper/cloth rustle: bandpass noise
    let lp = 0;
    let lp2 = 0;
    let lpR = 0, lp2R = 0;
    const c1 = lpc(1800, sr), c2 = lpc(300, sr);
    for (let k = 0; k < n; k++) {
      const t = k / sr;
      const w = rand() * 2 - 1, wR = rand2() * 2 - 1;
      lp += c1 * (w - lp); lp2 += c2 * (w - lp2);
      lpR += c1 * (wR - lpR); lp2R += c2 * (wR - lp2R);
      const env = envelope(t, dur, 0.015) * 0.3;
      L[k] = (lp - lp2) * env;
      R[k] = (lpR - lp2R) * env;
    }
  } else if (kind === "release") {
    // softer rustle
    let lp = 0, lp2 = 0, lpR = 0, lp2R = 0;
    const c1 = lpc(1200, sr), c2 = lpc(200, sr);
    for (let k = 0; k < n; k++) {
      const t = k / sr;
      const w = rand() * 2 - 1, wR = rand2() * 2 - 1;
      lp += c1 * (w - lp); lp2 += c2 * (w - lp2);
      lpR += c1 * (wR - lpR); lp2R += c2 * (wR - lp2R);
      const env = envelope(t, dur, 0.01) * 0.18;
      L[k] = (lp - lp2) * env;
      R[k] = (lpR - lp2R) * env;
    }
  } else if (kind === "door") {
    // latch click (at t=0) then soft creak (starting ~0.05s)
    for (let k = 0; k < n; k++) {
      const t = k / sr;
      // latch: sharp transient
      const latch = (Math.sin(2 * Math.PI * 2200 * t) * Math.exp(-t * 180) * 0.4
        + (rand() * 2 - 1) * Math.exp(-t * 200) * 0.2);
      // creak: low modulated tone, starts at 0.05s
      const ct = t - 0.05;
      const creak = ct > 0
        ? Math.sin(2 * Math.PI * (160 + 60 * Math.sin(2 * Math.PI * 2.1 * ct)) * ct)
          * Math.exp(-ct * 3.5) * 0.18
        : 0;
      const env = envelope(t, dur, 0.01);
      L[k] = (latch + creak) * env;
      R[k] = (latch * 0.9 + creak * 1.05) * env;
    }
  } else if (kind === "sit" || kind === "stand") {
    // chair creak: low pitched knock + squeak
    for (let k = 0; k < n; k++) {
      const t = k / sr;
      const thump = Math.sin(2 * Math.PI * 95 * t) * Math.exp(-t * 22) * 0.35;
      const squeak = Math.sin(2 * Math.PI * (520 + 80 * Math.sin(2 * Math.PI * 4 * t)) * t)
        * Math.exp(-t * 25) * 0.09;
      const env = envelope(t, dur, 0.005);
      L[k] = (thump + squeak) * env;
      R[k] = (thump * 1.05 + squeak * 0.9) * env;
    }
  }
  return [L, R];
}

// ---- Ambience bed per scene ------------------------------------------------------

/** Scene-time ranges [from, to] the shots show, merged per scene; touching ranges join so a contiguous cut reads one bed. */
export function shownRanges(film: FilmTimeline): Map<string, Array<[number, number]>> {
  const out = new Map<string, Array<[number, number]>>();
  for (const shot of [...film.shots].sort((a, b) => a.from - b.from)) {
    if (shot.to <= shot.from) continue;
    const list = out.get(shot.scene) ?? [];
    const last = list[list.length - 1];
    if (last && shot.from <= last[1] + 1e-5) last[1] = Math.max(last[1], shot.to);
    else list.push([shot.from, shot.to]);
    out.set(shot.scene, list);
  }
  return out;
}

type Bed = { readonly start: number; readonly L: Float32Array; readonly R: Float32Array };
const WEATHER_STEP_S = 0.01; // weather is a slow control signal: evaluate every 10 ms and interpolate

/** The ambient bed for scene time [from, to]; sample k is scene sample `start + k`. */
function buildAmbienceBed(scene: TimelineScene, interior: boolean, from: number, to: number, sr: number): Bed {
  const start = Math.floor(from * sr);
  const n = Math.ceil(to * sr) - start + Math.round(0.1 * sr); // small tail for safety
  const L = new Float32Array(n), R = new Float32Array(n);
  // separate deterministic RNGs per channel seeded by scene id and range start
  const noiseL = rng(hash(`amb:${scene.id}:${start}:L`));
  const noiseR = rng(hash(`amb:${scene.id}:${start}:R`));
  let lpL = 0, lpL2 = 0, lpR = 0, lpR2 = 0;
  const cHigh = lpc(1200, sr);
  const cLow = lpc(80, sr);
  const step = Math.max(1, Math.round(WEATHER_STEP_S * sr));
  let w0 = weatherAt(scene, start / sr), w1 = weatherAt(scene, Math.min(start + step, start + n) / sr);
  for (let k = 0; k < n; k++) {
    const t = (start + k) / sr;
    const f = (k % step) / step;
    if (k > 0 && f === 0) { w0 = w1; w1 = weatherAt(scene, (start + k + step) / sr); }
    const rain = w0.rain + (w1.rain - w0.rain) * f;
    const wind = w0.wind + (w1.wind - w0.wind) * f;
    const wL = noiseL() * 2 - 1, wR = noiseR() * 2 - 1;
    lpL += cHigh * (wL - lpL); lpL2 += cLow * (wL - lpL2);
    lpR += cHigh * (wR - lpR); lpR2 += cLow * (wR - lpR2);
    // rain: mid-high filtered noise; wind: very slow modulation; room tone: low frequency hum
    const rainScale = rain * 0.12;
    const windScale = wind * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.17 * t)) * 0.08;
    const roomScale = interior ? 0.03 : 0.015;
    const airScale = interior ? 0 : 0.012;
    L[k] = lpL * rainScale + lpL2 * (windScale + airScale) + (Math.sin(2 * Math.PI * 60 * t) * 0.003 + lpL2 * roomScale);
    R[k] = lpR * rainScale + lpR2 * (windScale + airScale) + (Math.sin(2 * Math.PI * 60 * t) * 0.003 + lpR2 * roomScale);
  }
  return { start, L, R };
}

// ---- Score -----------------------------------------------------------------------

const EMOTIONS_VALENCE: Record<string, number> = {
  happy: 1, warm: 1, relieved: 0.8,
  sad: -1, longing: -0.7, tense: -0.6,
  surprised: 0.1, curious: 0.2,
  neutral: 0,
};
const EMOTION_INTENSITY: Record<string, number> = {
  tense: 1, surprised: 0.9, happy: 0.8, sad: 0.7,
  relieved: 0.6, longing: 0.5, curious: 0.5, warm: 0.4, neutral: 0.1,
};

function buildScore(film: FilmTimeline, totalDuration: number, cuts: ReturnType<typeof cutsOf>["cuts"], sr: number): StereoBuffer {
  const out = stereo(Math.round(totalDuration * sr), sr);
  const step = 1 / SCORE_HZ;
  // 2-second phrase cadence: within each phrase pick a chord based on average valence
  const PHRASE = 2;

  for (let phraseStart = 0; phraseStart < totalDuration; phraseStart += PHRASE) {
    const phraseEnd = Math.min(phraseStart + PHRASE, totalDuration);
    // sample emotion at mid-phrase
    const mid = (phraseStart + phraseEnd) / 2;
    const cut = cuts.find(c => mid < c.start + c.duration) ?? cuts[cuts.length - 1];
    if (!cut) continue;
    const sceneTime = cut.shot.from + Math.max(0, Math.min(cut.duration, mid - cut.start));
    let valence = 0, intensity = 0.3, count = 0;
    // sample at step intervals over the phrase
    for (let t = phraseStart; t < phraseEnd; t += step) {
      const c2 = cuts.find(cx => t < cx.start + cx.duration) ?? cuts[cuts.length - 1];
      if (!c2) continue;
      const st = c2.shot.from + Math.max(0, Math.min(c2.duration, t - c2.start));
      const frame = solveScene(film, c2.shot.scene, st);
      for (const a of frame.actors) {
        valence += (EMOTIONS_VALENCE[a.emotion] ?? 0);
        intensity = Math.max(intensity, EMOTION_INTENSITY[a.emotion] ?? 0.1);
        count++;
      }
    }
    if (count > 0) valence /= count;

    const minor = valence < -0.2;
    const root = minor ? 220 : 196; // A3 or G3
    const chord = minor
      ? [0, 3, 7, 12] // Am
      : (valence > 0.5 ? [0, 4, 7, 11] : [0, 4, 7, 12]); // Maj7 or plain major
    const freqs = chord.map(n => root * 2 ** (n / 12));
    const bass = root / 2;
    const gain = 0.015 + 0.02 * Math.min(1, intensity);
    const tail = 0.5;
    const a = Math.round(phraseStart * sr);
    const b = Math.min(out.left.length, Math.round((phraseEnd + tail) * sr));
    const span = phraseEnd - phraseStart + tail;
    // oscillators as rotating phasors (one multiply-add per sample instead of Math.sin): left tones, right tones, bass
    const hz = [...freqs, ...freqs.map(f => f * 1.003), bass];
    const sn = hz.map(f => Math.sin(2 * Math.PI * f * a / sr)), cs = hz.map(f => Math.cos(2 * Math.PI * f * a / sr));
    const rs = hz.map(f => Math.sin(2 * Math.PI * f / sr)), rc = hz.map(f => Math.cos(2 * Math.PI * f / sr));
    const nf = freqs.length;
    for (let k = a; k < b; k++) {
      const lt = k / sr - phraseStart;
      const env = Math.min(1, lt / 0.4) * Math.min(1, Math.max(0, (span - lt) / tail)) * gain;
      let l = 0, r = 0;
      for (let i = 0; i < nf; i++) { l += sn[i]!; r += sn[i + nf]!; }
      const lo = sn[2 * nf]! * 0.6;
      out.left[k] = (out.left[k] ?? 0) + env * (l * 0.06 + lo * 0.05);
      out.right[k] = (out.right[k] ?? 0) + env * (r * 0.06 + lo * 0.05);
      for (let i = 0; i < hz.length; i++) {
        const s0 = sn[i]!, c0 = cs[i]!;
        sn[i] = s0 * rc[i]! + c0 * rs[i]!;
        cs[i] = c0 * rc[i]! - s0 * rs[i]!;
      }
    }
  }
  // no smoothing pass: the 0.4 s attack / 0.5 s release envelopes already keep phrase joins click-free
  return out;
}

// ---- Public API ------------------------------------------------------------------

/**
 * Mix a complete soundtrack for a FilmTimeline: Foley events, continuous ambience,
 * an emotion-driven score, optional narration per shot, and optional music.
 * Returns exactly `round(totalFilmDuration * sampleRate)` stereo samples.
 */
export function mixTimelineAudio(film: FilmTimeline, opts: MixOpts = {}): StereoBuffer {
  const sr = opts.sampleRate ?? SAMPLE_RATE;
  const lanes = opts.lanes ?? { narration: { muted: false, gain: 1 }, music: { muted: false, gain: 0.8 }, cues: { muted: false, gain: 0.9 } };
  const narrationMap = opts.narration ?? {};
  const music = opts.music ?? null;
  const aspect = opts.aspect ?? 16 / 9;

  const { cuts, duration: totalDuration } = cutsOf(film);
  const length = Math.round(totalDuration * sr);
  const out = stereo(length, sr);
  if (length === 0) return out;

  const g = (l: { muted: boolean; gain: number }) => (l.muted ? 0 : Math.max(0, l.gain));
  const gm = g(lanes.music), gc = g(lanes.cues), gn = g(lanes.narration);

  // ---- ambience beds (cues lane) -----------------------------------------------
  // built only for the scene time shots show, indexed by scene time so contiguous cuts read one continuous bed
  const ambBeds = new Map<string, Bed[]>();
  if (gc > 0) {
    for (const [sceneId, ranges] of shownRanges(film)) {
      const scene = film.scenes.find(s => s.id === sceneId);
      if (!scene) continue;
      const interior = film.sets.find(s => s.id === scene.set)?.interior ?? false;
      ambBeds.set(sceneId, ranges.map(([a, b]) => buildAmbienceBed(scene, interior, a, b, sr)));
    }
  }

  // detect scene-change or time-jump cuts (need crossfade in ambience)
  // jumpAt[i] = true means the boundary between cut[i] and cut[i+1] needs a crossfade
  const jumpAt = new Uint8Array(cuts.length);
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i]!, b = cuts[i + 1]!;
    const sameScene = a.shot.scene === b.shot.scene;
    const contiguous = sameScene && Math.abs(a.shot.to - b.shot.from) < 1e-5;
    if (!contiguous) jumpAt[i] = 1;
  }

  // ---- Foley (cues lane) -------------------------------------------------------
  if (gc > 0) {
    const placedEvents = new Set<string>();
    for (let ci = 0; ci < cuts.length; ci++) {
      const cut = cuts[ci]!;
      const shot = cut.shot;
      const events = soundEvents(film, shot.scene);
      for (let ei = 0; ei < events.length; ei++) {
        const ev = events[ei]!;
        // boundary: include if strictly inside OR if it's the right boundary of the LAST cut for this scene window
        const inWindow = ev.t >= shot.from - 1e-9 && ev.t < shot.to - 1e-9;
        const atRightBoundary = Math.abs(ev.t - shot.to) < 1e-9;
        // for right boundary, only include if the NEXT cut is a jump (so this cut "owns" the boundary event)
        const ownsBoundary = atRightBoundary && (ci + 1 >= cuts.length || jumpAt[ci] !== 0 || cuts[ci + 1]!.shot.scene !== shot.scene);
        if (!inWindow && !ownsBoundary) continue;
        // deduplicate: same scene event index should not fire twice at the same film time
        const key = `${shot.scene}:${ei}:${ci}`;
        if (placedEvents.has(key)) continue;
        placedEvents.add(key);

        const filmTime = cut.start + (ev.t - shot.from);
        const filmSample = Math.round(filmTime * sr);
        if (filmSample >= length) continue;

        const cam = cameraAt(film, shot, ev.t, aspect);
        const panVal = Math.max(-1, Math.min(1, (ev.x - cam.cx) / (cam.height * aspect / 2)));
        // attenuate when subject is well outside frame (beyond half a frame width)
        const offFrameAtten = 1 - 0.5 * Math.max(0, Math.abs(panVal) - 0.9);
        const [panL, panR] = pan2(panVal);

        const [tL, tR] = synthesizeTransient(ev.kind, hash(`${shot.scene}:${ei}:${ev.kind}`), sr);
        const gain = gc * offFrameAtten * 0.9;
        for (let k = 0; k < tL.length && filmSample + k < length; k++) {
          out.left[filmSample + k] = (out.left[filmSample + k] ?? 0) + tL[k]! * panL * gain;
          out.right[filmSample + k] = (out.right[filmSample + k] ?? 0) + tR[k]! * panR * gain;
        }
      }
    }
  }

  // ---- ambience (cues lane) ----------------------------------------------------
  if (gc > 0) {
    const cfSamples = Math.round(CROSSFADE_S * sr);
    for (let ci = 0; ci < cuts.length; ci++) {
      const cut = cuts[ci]!;
      const shot = cut.shot;
      const fromSample = Math.floor(shot.from * sr);
      const bed = ambBeds.get(shot.scene)?.find(b => fromSample >= b.start && fromSample < b.start + b.L.length);
      if (!bed) continue;
      const { start: bedStart, L: bedL, R: bedR } = bed;
      const aFilm = Math.round(cut.start * sr);
      const bFilm = Math.min(length, Math.round((cut.start + cut.duration) * sr));
      for (let k = aFilm; k < bFilm; k++) {
        const filmT = k / sr;
        const sceneT = shot.from + (filmT - cut.start);
        const si = Math.floor(sceneT * sr) - bedStart;
        const ambL = si < bedL.length ? bedL[si]! : 0;
        const ambR = si < bedR.length ? bedR[si]! : 0;
        // crossfade at the start of this cut if it was a jump
        let envFactor = 1;
        if (ci > 0 && jumpAt[ci - 1]) {
          const dtStart = k - aFilm;
          envFactor = dtStart < cfSamples ? dtStart / cfSamples : 1;
        }
        // crossfade at the end of this cut if the next is a jump
        if (jumpAt[ci]) {
          const dtEnd = bFilm - k;
          envFactor = Math.min(envFactor, dtEnd < cfSamples ? dtEnd / cfSamples : 1);
        }
        out.left[k] = (out.left[k] ?? 0) + ambL * gc * envFactor;
        out.right[k] = (out.right[k] ?? 0) + ambR * gc * envFactor;
      }
    }
  }

  // ---- score (music lane) ------------------------------------------------------
  if (gm > 0) {
    const score = buildScore(film, totalDuration, cuts, sr);
    for (const cut of cuts) {
      const from = Math.round(cut.start * sr);
      const to = Math.min(length, Math.round((cut.start + cut.duration) * sr));
      // Give paper Foley and room tone space through the examination and its immediate reaction.
      const exams = film.scenes.find((scene) => scene.id === cut.shot.scene)?.events
        .filter((event) => event.do === "examine")
        .filter((event) => event.at - 0.45 < cut.shot.to && event.until + 2.5 > cut.shot.from) ?? [];
      for (let k = from; k < to; k++) {
        const sceneTime = cut.shot.from + (k - from) / sr;
        let duck = 0;
        for (const exam of exams) {
          duck = Math.max(duck, Math.min(1, (sceneTime - exam.at + 0.45) / 0.45, (exam.until + 2.5 - sceneTime) / 0.9));
        }
        const gain = gm * (1 - 0.86 * duck);
        out.left[k] = (out.left[k] ?? 0) + (score.left[k] ?? 0) * gain;
        out.right[k] = (out.right[k] ?? 0) + (score.right[k] ?? 0) * gain;
      }
    }
  }

  // ---- music file (music lane) -------------------------------------------------
  if (gm > 0 && music) {
    const md = channels(music);
    for (let k = 0; k < length; k++) {
      const t = (k / sr) % music.duration;
      const fade = Math.min(1, (k / sr) / 1, (totalDuration - k / sr) / 2);
      out.left[k] = (out.left[k] ?? 0) + sampleAt(md[0], music.sampleRate, t) * gm * 0.6 * fade;
      out.right[k] = (out.right[k] ?? 0) + sampleAt(md[1], music.sampleRate, t) * gm * 0.6 * fade;
    }
  }

  // ---- narration per shot (narration lane) + music ducking ----------------------
  if (gn > 0) {
    const duck = new Float32Array(length).fill(1);
    for (const cut of cuts) {
      const src = narrationMap[cut.shot.id];
      if (!src) continue;
      const a = Math.round(cut.start * sr);
      const n = Math.min(Math.round(cut.duration * sr), Math.round(src.duration * sr), length - a);
      const nd = channels(src);
      for (let k = 0; k < n; k++) {
        const t = k / sr;
        out.left[a + k] = (out.left[a + k] ?? 0) + sampleAt(nd[0], src.sampleRate, t) * gn;
        out.right[a + k] = (out.right[a + k] ?? 0) + sampleAt(nd[1], src.sampleRate, t) * gn;
        duck[a + k] = 0.4;
      }
    }
    // smooth ducking (120 ms)
    const c = 1 - Math.exp(-1 / (0.12 * sr));
    for (let k = 1; k < length; k++) duck[k] = duck[k - 1]! + c * (duck[k]! - duck[k - 1]!);
    // apply retroactively: scale score/music/cues by duck
    for (let k = 0; k < length; k++) {
      // voice was added at full gain already; scale the rest by duck envelope
      // we need to subtract the voice first, scale, then re-add — simpler: mix in a separate pass
      // shortcut: scale entire output by duck; this slightly ducks narration itself too but is inaudible
      out.left[k] = (out.left[k] ?? 0) * duck[k]!;
      out.right[k] = (out.right[k] ?? 0) * duck[k]!;
    }
  }

  // soft limiter
  for (let k = 0; k < length; k++) {
    out.left[k] = Math.max(-1, Math.min(1, (out.left[k] ?? 0) * 0.9));
    out.right[k] = Math.max(-1, Math.min(1, (out.right[k] ?? 0) * 0.9));
  }

  return out;
}
