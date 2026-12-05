import { describe, expect, it, vi } from "vitest";
import { BEATS, beatAt, beatSecondsOf, beatWeights, blinkAt, choreograph, gestureOf, mouthShape, speechWindow } from "../src/lib/choreography";
import { drawPuppet } from "../src/lib/puppet";
import { DEFAULT_LOOK, FIXED_PALETTES, MOOD_PALETTES, type FilmLook } from "../src/lib/look";
import {
  DEFAULT_LANES,
  VIDEO_FPS,
  drawShotFrame,
  exportWorkspaceVideo,
  mixFilmAudio,
  parseShotPlanDocument,
  timeline,
  type Ctx2D,
  type ParsedWorkspaceShot,
  type VideoEncoderSink,
} from "../src/lib/workspace-video";

// Synthetic shots only.
const shot = (over: Partial<ParsedWorkspaceShot> = {}): ParsedWorkspaceShot => ({
  shotNumber: 1,
  id: "shot-1",
  title: "At the window",
  framing: "medium",
  durationSeconds: 3,
  action: "A figure stands at the window and waves.",
  continuity: "",
  soundCue: "wind",
  caption: "It was the last evening of the summer.",
  setting: "porch",
  props: ["umbrella"],
  characterCount: 2,
  pose: "talking",
  cameraMotion: "push-in",
  ...over,
});

// A 2D context that logs every call with its arguments and every property set, so two drawings can be compared.
function recorder() {
  const log: string[] = [];
  const gradient = (kind: string) => ({ addColorStop: (o: number, c: string) => log.push(`${kind}.stop(${o},${c})`) });
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (key === "measureText") return (s: string) => ({ width: s.length * 10 });
      if (key === "createLinearGradient" || key === "createRadialGradient")
        return (...a: number[]) => (log.push(`${key}(${a.map((n) => n.toFixed(3)).join(",")})`), gradient(key));
      return (...args: unknown[]) => void log.push(`${key}(${args.map((a) => (typeof a === "number" ? a.toFixed(3) : String(a))).join(",")})`);
    },
    set(target, key: string, value) {
      target[key] = value;
      log.push(`${key}=${typeof value === "number" ? value.toFixed(3) : typeof value === "string" ? value : "[object]"}`);
      return true;
    },
  }) as unknown as Ctx2D;
  return { ctx, log };
}
const frame = (s: ParsedWorkspaceShot, local: number, look?: FilmLook, narrationSeconds?: number) => {
  const r = recorder();
  drawShotFrame(r.ctx, timeline([s]).shots[0]!, local, { width: 1280, height: 720, captions: true, look, narrationSeconds });
  return r.log;
};

describe("film renderer", () => {
  it("draws the same frame for the same shot, look and time", () => {
    const look: FilmLook = { style: "ink-and-wash", palette: "dusk-ember" };
    for (const t of [0, 0.4, 1.3, 2.9]) expect(frame(shot(), t, look)).toEqual(frame(shot(), t, look));
  });

  it("keeps the old call shape: no look draws the default look", () => {
    expect(frame(shot(), 1)).toEqual(frame(shot(), 1, DEFAULT_LOOK));
  });

  it("moves the characters over a shot (frames differ in time)", () => {
    const a = frame(shot(), 0.2), b = frame(shot(), 1.5), c = frame(shot(), 2.8);
    expect(a).not.toEqual(b);
    expect(b).not.toEqual(c);
  });

  it("draws each style visibly differently", () => {
    const logs = (["ink-and-wash", "cel-cartoon", "cinematic-glow"] as const).map((style) => frame(shot(), 1, { style, palette: "auto" }));
    expect(logs[0]).not.toEqual(logs[1]);
    expect(logs[1]).not.toEqual(logs[2]);
    expect(logs[0]).not.toEqual(logs[2]);
    // ink: paper wash multiplied over the frame; cel: thick outlines; glow: screen-blended bloom and no outlines
    expect(logs[0]).toContain("globalCompositeOperation=multiply");
    expect(logs[2]).toContain("globalCompositeOperation=screen");
    const widths = (log: string[]) => log.filter((l) => l.startsWith("lineWidth=")).map((l) => Number(l.slice(10)));
    expect(Math.max(...widths(logs[1]!))).toBeGreaterThan(0);
    expect(logs[1]!.filter((l) => l === `lineWidth=${(0.0062 * 720).toFixed(3)}`).length).toBeGreaterThan(3);
    expect(logs[2]!.some((l) => l === `lineWidth=${(0.0062 * 720).toFixed(3)}`)).toBe(false);
  });

  it("uses the palette override for every shot and the mood's palette on auto", () => {
    const night = shot({ action: "At night under the moon, a figure waves." });
    const auto = frame(night, 1, { style: "cel-cartoon", palette: "auto" }).join("\n");
    expect(auto).toContain(MOOD_PALETTES.night.sky[0]);
    for (const id of ["porcelain-night", "dusk-ember", "sea-glass"] as const) {
      const log = frame(night, 1, { style: "cel-cartoon", palette: id }).join("\n");
      expect(log).toContain(FIXED_PALETTES[id].sky[0]);
      expect(log).toContain(FIXED_PALETTES[id].coat);
      expect(log).not.toContain(MOOD_PALETTES.night.sky[0]);
    }
  });

  it("export draws every frame with the preview's look and narration timing", async () => {
    const look: FilmLook = { style: "cinematic-glow", palette: "sea-glass" };
    const shots = [shot({ durationSeconds: 1 }), shot({ id: "shot-2", shotNumber: 2, durationSeconds: 1, pose: "walking" })];
    const r = recorder();
    const frames: string[][] = [];
    let from = 0;
    const sink: VideoEncoderSink = {
      addFrame: async () => void (frames.push(r.log.slice(from)), (from = r.log.length)),
      addAudio: async () => {},
      finalize: async () => new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112]),
      cancel: async () => {},
    };
    const narrationSeconds = { "shot-1": 0.5 };
    await exportWorkspaceVideo({ shots, aspect: "16:9", captions: true, look, narrationSeconds, audio: mixFilmAudio({ shots, lanes: DEFAULT_LANES }), signal: new AbortController().signal, encoder: vi.fn(async () => sink), surface: { canvas: {} as OffscreenCanvas, ctx: r.ctx } });
    const tl = timeline(shots).shots;
    expect(frames).toHaveLength(2 * VIDEO_FPS);
    for (const i of [0, 7, 15, 29]) {
      const p = recorder();
      drawShotFrame(p.ctx, tl[0]!, i / VIDEO_FPS, { width: 1280, height: 720, captions: true, look, narrationSeconds: 0.5 });
      expect(frames[i]).toEqual(p.log);
    }
    const p = recorder();
    drawShotFrame(p.ctx, tl[1]!, 10 / VIDEO_FPS, { width: 1280, height: 720, captions: true, look });
    expect(frames[VIDEO_FPS + 10]).toEqual(p.log);
  });
});

describe("choreography", () => {
  it("runs anticipation, action, contact and settle in order", () => {
    const seen = [0, 0.3, 0.9, 1.5, 1.9].map((t) => beatAt(t, 2).beat);
    expect(seen).toEqual(["anticipation", "action", "action", "contact", "settle"]);
    expect(BEATS).toHaveLength(4);
  });

  it("reads beat seconds from choreography text in English and Vietnamese", () => {
    expect(beatSecondsOf("anticipation 0.4s · action 1.2s · contact 0.5s (waves) · settle 0.6s")).toEqual({ anticipation: 0.4, action: 1.2, contact: 0.5, settle: 0.6 });
    expect(beatSecondsOf("chuẩn bị 0,5 giây, hành động 1 giây, chạm 0.3s, lắng 0.7s")).toEqual({ anticipation: 0.5, action: 1, contact: 0.3, settle: 0.7 });
    expect(beatSecondsOf("interaction 2s")).toBeUndefined();
    expect(beatSecondsOf(undefined)).toBeUndefined();
    const w = beatWeights(3, beatSecondsOf("anticipation 0.6s, settle 0.6s"));
    expect(w[0]).toBeCloseTo(0.2);
    expect(w[3]).toBeCloseTo(0.2);
    expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });

  it("uses four mouth shapes only while the caption or narration is spoken", () => {
    const shapes = new Set(Array.from({ length: 60 }, (_, i) => mouthShape(i / 9, true, 7)));
    expect([...shapes].sort()).toEqual([0, 1, 2, 3]);
    expect(mouthShape(1, false, 7)).toBe(0);
    const caption = speechWindow("five words in this line", 4);
    expect(caption[0]).toBeCloseTo(0.6);
    expect(caption[1]).toBeCloseTo(0.6 + 5 / 2.6);
    expect(speechWindow("ignored", 4, undefined, 1.5)).toEqual([0, 1.5]);
    expect(speechWindow("ignored", 4, undefined, 9)).toEqual([0, 4]);
    const mouths = (narrationSeconds?: number) => Array.from({ length: 40 }, (_, i) => choreograph({ pose: "talking", local: i / 10, duration: 4, seed: 3, caption: "a b", narrationSeconds }).mouth);
    expect(mouths(0.5).slice(5).every((m) => m === 0)).toBe(true);
    expect(mouths(3.5).slice(5, 35).some((m) => m !== 0)).toBe(true);
  });

  it("keeps the mouth closed when there is no caption and no narration", () => {
    const mouths = (caption: string, narrationSeconds?: number) => Array.from({ length: 40 }, (_, i) => choreograph({ pose: "talking", local: i / 10, duration: 4, seed: 3, caption, narrationSeconds }).mouth);
    for (const caption of ["", "   \n\t"]) {
      expect(speechWindow(caption, 4)).toEqual([0.6, 0.6]);
      expect(mouths(caption).every((m) => m === 0)).toBe(true);
      // attached narration still speaks with an empty caption
      expect(mouths(caption, 2).slice(0, 20).some((m) => m !== 0)).toBe(true);
    }
  });

  it("blinks and gestures deterministically", () => {
    expect(Array.from({ length: 100 }, (_, i) => blinkAt(i / 10, 42))).toEqual(Array.from({ length: 100 }, (_, i) => blinkAt(i / 10, 42)));
    expect(Array.from({ length: 100 }, (_, i) => blinkAt(i / 10, 42)).some((b) => b < 0.5)).toBe(true);
    expect(gestureOf("She waves goodbye")).toBe("wave");
    expect(gestureOf("Bà gật đầu")).toBe("nod");
    const base = { pose: "standing" as const, duration: 2, seed: 1 };
    const atContact = choreograph({ ...base, local: 1.5, gesture: "reach" });
    expect(atContact.armFront[0]).toBeGreaterThan(choreograph({ ...base, local: 1.5 }).armFront[0]);
    expect(choreograph({ ...base, local: 0.1 })).not.toEqual(choreograph({ ...base, local: 1.5 }));
  });
});

describe("plan choreography line", () => {
  it("is read when present and absent otherwise", () => {
    const plan = `Shot 1 · 3
Action: She stands at the gate.
Choreography: anticipation 0.4s · action 1.2s · contact 0.6s, waves · settle 0.8s

Shot 2 · 2
Action: He sits down.
Biên đạo: chuẩn bị 0.3 giây, chạm 0.5 giây, gật đầu
`;
    const [a, b] = parseShotPlanDocument(plan).shots;
    expect(a!.choreography).toBe("anticipation 0.4s · action 1.2s · contact 0.6s, waves · settle 0.8s");
    expect(a!.action).toBe("She stands at the gate.");
    expect(b!.choreography).toContain("gật đầu");
    expect("choreography" in parseShotPlanDocument("Shot 1 · 3\nAction: She stands.").shots[0]!).toBe(false);
  });

  it("changes the drawn motion: a named gesture and beat timing reach the frames", () => {
    const plain = shot({ action: "She stands at the gate.", pose: "standing", characterCount: 1 });
    const choreographed = { ...plain, choreography: "anticipation 0.2s · action 0.6s · contact 1.2s, waves · settle 1s" };
    expect(frame(choreographed, 1.2)).not.toEqual(frame(plain, 1.2));
  });
});

describe("puppet", () => {
  it("holds an umbrella above the head, never over the face", () => {
    const S = 720;
    for (const pose of ["talking", "walking", "standing", "sitting"] as const)
      for (let i = 0; i < 40; i++) {
        const r = recorder();
        drawPuppet(r.ctx, S, choreograph({ pose, local: i / 10, duration: 4, seed: 9, hold: "umbrella" }), { skin: "#fff", hair: "#000", coat: "#333", trousers: "#222", outline: "#111", light: "#eee", accent: "#c00" }, "cel-cartoon", 1);
        // the canopy is the arc of radius 0.13·S, drawn in the hip frame; the top of the head is at -0.112·S there
        const canopy = r.log.find((l) => l.startsWith("arc(") && l.split(",")[2] === (0.13 * S).toFixed(3));
        expect(canopy, `${pose} at ${i / 10}s`).toBeDefined();
        expect(Number(canopy!.slice(4).split(",")[1])).toBeLessThanOrEqual(-0.112 * S);
      }
  });
});
