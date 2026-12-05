// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  ASPECTS,
  DEFAULT_LANES,
  SAMPLE_RATE,
  VIDEO_FPS,
  bytesToBase64,
  cuesOf,
  drawShotFrame,
  exportWorkspaceVideo,
  isSilenceCue,
  mixFilmAudio,
  parseShotPlanDocument,
  propsOf,
  sha256Hex,
  synthesizeCues,
  synthesizeScore,
  timeline,
  type Ctx2D,
  type DecodedAudio,
  type ParsedWorkspaceShot,
  type VideoEncoderSink,
} from "../src/lib/workspace-video";

// Synthetic plans only, in the shape SHOT_PLAN_TASK asks for.
const PLAN_EN = `# Shot list

Shot 1 · 3.5
Action: A figure stands at a rainy window, then turns.
Framing: wide, to show the empty room.
Continuity: coat on, cup in right hand.
Sound: rain on glass from 0.0s.
Caption: "It was the last evening."

Shot 2 · 20
Action: The figure walks to the door.
Framing: medium
Sound: footsteps at 0.5s, a knock at 1.8s.

Shot 3 · 0.5
Action: Close on the hand on the handle.
Framing: close
Sound: silence — hold the breath.

# Continuity notes
- Shot 2: the cup is left on the sill.

# Sound and silence
- Shot 3: no music at all.
- A soft score under the whole film.

# Open choices
- Whose door is it?
`;
const PLAN_VI = `## Danh sách cảnh

**Cảnh 1** — toàn cảnh, 4 giây
Hành động: Bà ngồi bên hiên dưới mưa.
Âm thanh: tiếng mưa, chuông gió.

**Cảnh 2** — cận cảnh, 2,5 giây
Hành động: Đôi tay gấp lá thư.
Âm thanh: im lặng.

## Âm thanh và im lặng
- Cảnh 1: nhịp tim nhẹ ở giây thứ 3.
`;

const shot = (over: Partial<ParsedWorkspaceShot> = {}): ParsedWorkspaceShot => ({ shotNumber: 1, id: "shot-1", title: "A", framing: "wide", durationSeconds: 2, action: "", continuity: "", soundCue: "rain", caption: "", ...over });
const rms = (a: Float32Array, from = 0, to = a.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i]! * a[i]!;
  return Math.sqrt(s / Math.max(1, to - from));
};
const decoded = (seconds: number, value: number, rate = 24000, channels = 1): DecodedAudio => {
  const data = Array.from({ length: channels }, () => new Float32Array(Math.round(seconds * rate)).fill(value));
  return { sampleRate: rate, numberOfChannels: channels, length: data[0]!.length, duration: seconds, getChannelData: (c) => data[c]! };
};

describe("parseShotPlanDocument", () => {
  it("reads the SHOT_PLAN_TASK shape: durations (clamped), framing, continuity, sound and captions", () => {
    const { shots, soundNotes, continuityNotes } = parseShotPlanDocument(PLAN_EN);
    expect(shots.map((s) => s.id)).toEqual(["shot-1", "shot-2", "shot-3"]);
    expect(shots.map((s) => s.shotNumber)).toEqual([1, 2, 3]);
    expect(shots.map((s) => s.durationSeconds)).toEqual([3.5, 15, 1.5]);
    expect(shots.map((s) => s.framing)).toEqual(["wide", "medium", "close"]);
    expect(shots[0]!.action).toBe("A figure stands at a rainy window, then turns.");
    expect(shots[0]!.continuity).toBe("coat on, cup in right hand.");
    expect(shots[0]!.soundCue).toBe("rain on glass from 0.0s.");
    expect(shots[0]!.caption).toBe("It was the last evening.");
    expect(shots[1]!.continuity).toBe("the cup is left on the sill.");
    expect(shots[2]!.soundCue).toContain("no music at all.");
    expect(isSilenceCue(shots[2]!.soundCue)).toBe(true);
    expect(isSilenceCue(shots[1]!.soundCue)).toBe(false);
    expect(soundNotes).toBe("A soft score under the whole film.");
    expect(continuityNotes).toBe("");
  });

  it("reads Vietnamese headers, decimal commas and silence", () => {
    const { shots } = parseShotPlanDocument(PLAN_VI);
    expect(shots).toHaveLength(2);
    expect(shots.map((s) => [s.framing, s.durationSeconds])).toEqual([["wide", 4], ["close", 2.5]]);
    expect(shots[0]!.action).toBe("Bà ngồi bên hiên dưới mưa.");
    expect(shots[0]!.soundCue).toBe("tiếng mưa, chuông gió.; nhịp tim nhẹ ở giây thứ 3.");
    expect(cuesOf(shots[0]!.soundCue)).toEqual(expect.arrayContaining(["rain", "chime", "heartbeat"]));
    expect(isSilenceCue(shots[1]!.soundCue)).toBe(true);
    expect(shots[0]!.setting).toBe("porch");
    expect(shots[0]!.pose).toBe("sitting");
    expect(shots[1]!.pose).toBe("hands");
    expect(shots[1]!.props).toContain("letter");
  });

  it("extracts scene headings, settings, props, poses and dialogue captions from the shared script and brief context", () => {
    const scriptText = [
      "INT. BẾP NHÀ BÀ — CHIỀU MƯA",
      "Trên bàn gỗ có ấm trà nóng và chiếc đèn dầu. Hai bà cháu ngồi đối diện nhau bên cửa sổ.",
      "\"Con giữ lấy tấm ảnh này nhé.\"",
      "",
      "EXT. BẾN SÔNG — BÌNH MINH",
      "Con thuyền nhỏ neo cạnh bờ sông. Người cháu bước đi dưới tán cây.",
      "\"Sáng mai con lên đường.\"",
    ].join("\n");
    const plan = [
      "Shot 1 · 3.5",
      "Scene: INT. BẾP NHÀ BÀ — CHIỀU MƯA",
      "Framing: medium — slow push-in",
      "Action: Hai bà cháu ngồi bên bàn trà.",
      "",
      "Shot 2 · 4.0",
      "Scene: EXT. BẾN SÔNG — BÌNH MINH",
      "Framing: wide — pan right",
      "Action: Người cháu bước ra bến thuyền.",
    ].join("\n");
    const { shots } = parseShotPlanDocument(plan, {
      filmTitle: "Chiều quê",
      brief: "Câu chuyện về hai bà cháu ở ngôi nhà ven sông.",
      scriptTitle: "Kịch bản 1",
      scriptText,
    });
    expect(shots).toHaveLength(2);
    expect(shots[0]!.sceneHeading).toBe("INT. BẾP NHÀ BÀ — CHIỀU MƯA");
    expect(shots[0]!.setting).toBe("interior");
    expect(shots[0]!.pose).toBe("sitting");
    expect(shots[0]!.characterCount).toBe(2);
    expect(shots[0]!.cameraMotion).toBe("push-in");
    // props come from shot text first (bàn trà → cup, table); window/lamp/letter stay in script scene, not in this shot
    expect(shots[0]!.props).toEqual(expect.arrayContaining(["cup", "table"]));
    expect(shots[0]!.props).not.toContain("window");
    expect(shots[0]!.props).not.toContain("letter");
    expect(shots[0]!.caption).toBe("Con giữ lấy tấm ảnh này nhé.");
    expect(shots[0]!.scriptExcerpt).toContain("ấm trà nóng");

    expect(shots[1]!.sceneHeading).toBe("EXT. BẾN SÔNG — BÌNH MINH");
    expect(shots[1]!.setting).toBe("water");
    expect(shots[1]!.pose).toBe("walking");
    expect(shots[1]!.cameraMotion).toBe("pan-right");
    // props come from shot text (bến thuyền → boat); tree is in script scene body, not in shot text
    expect(shots[1]!.props).toContain("boat");
    expect(shots[1]!.props).not.toContain("tree");
    expect(shots[1]!.caption).toBe("Sáng mai con lên đường.");
  });

  it("reads a plain numbered list, and falls back to paragraphs and sentences", () => {
    const list = parseShotPlanDocument("1. Wide: the harbour at dawn, 6s.\n2. Close on a rope.\n3. Medium: two people wave.");
    expect(list.shots.map((s) => [s.framing, s.durationSeconds])).toEqual([["wide", 6], ["close", 4], ["medium", 4]]);
    const paragraphs = parseShotPlanDocument("A quiet morning.\n\nA door opens.");
    expect(paragraphs.shots.map((s) => s.action)).toEqual(["A quiet morning.", "A door opens."]);
    const sentences = parseShotPlanDocument("One. Two. Three. Four. Five.");
    expect(sentences.shots.length).toBeGreaterThan(1);
    expect(sentences.shots.map((s) => s.action).join(" ")).toBe("One. Two. Three. Four. Five.");
    expect(parseShotPlanDocument("Just one line").shots).toHaveLength(1);
    expect(parseShotPlanDocument("  \n ").shots).toEqual([]);
  });

  it("parses the stored plan used in the shot-plan tests", () => {
    const { shots } = parseShotPlanDocument("Shot 1 · 3.0\r\nAction: bà ngồi.");
    expect(shots).toEqual([expect.objectContaining({ id: "shot-1", durationSeconds: 3, action: "bà ngồi." })]);
  });
});

describe("timeline", () => {
  it("quantises shots to whole frames", () => {
    const tl = timeline([shot({ durationSeconds: 1.5 }), shot({ id: "shot-2", durationSeconds: 2.01 })]);
    expect(tl.shots.map((s) => [s.startFrame, s.frames])).toEqual([[0, 45], [45, 60]]);
    expect(tl.totalFrames).toBe(105);
    expect(tl.duration).toBe(3.5);
  });
});

describe("audio", () => {
  const shots = [shot({ soundCue: "rain and footsteps" }), shot({ id: "shot-2", shotNumber: 2, soundCue: "silence" })];
  const half = 2 * SAMPLE_RATE;

  it("synthesises 48 kHz stereo Foley that differs per channel, and honours silence", () => {
    const cues = synthesizeCues(shots);
    expect(cues.sampleRate).toBe(48000);
    expect(cues.left.length).toBe(4 * SAMPLE_RATE);
    expect(rms(cues.left, 0, half)).toBeGreaterThan(0.01);
    expect(rms(cues.right, 0, half)).toBeGreaterThan(0.01);
    expect(cues.left.slice(1000, 1100)).not.toEqual(cues.right.slice(1000, 1100));
    expect(rms(cues.left, half, 2 * half)).toBeLessThan(rms(cues.left, 0, half) * 0.1);
    // deterministic
    expect(synthesizeCues(shots).left).toEqual(cues.left);
  });

  it("synthesises a score that also drops under a silence cue", () => {
    const score = synthesizeScore(shots);
    expect(rms(score.left, SAMPLE_RATE / 2, half - SAMPLE_RATE / 2)).toBeGreaterThan(0.02);
    expect(rms(score.left, half + SAMPLE_RATE, 2 * half - SAMPLE_RATE)).toBeLessThan(0.01);
  });

  it("mixes lanes with mute and gain, places narration at its shot and loops music", () => {
    const quiet = { muted: true, gain: 1 };
    const none = { narration: quiet, music: quiet, cues: quiet };
    expect(rms(mixFilmAudio({ shots, lanes: none }).left)).toBe(0);
    const cuesOnly = mixFilmAudio({ shots, lanes: { ...none, cues: { muted: false, gain: 1 } } });
    const cuesHalf = mixFilmAudio({ shots, lanes: { ...none, cues: { muted: false, gain: 0.5 } } });
    expect(rms(cuesHalf.left, 0, half)).toBeCloseTo(rms(cuesOnly.left, 0, half) * 0.5, 3);
    // narration (24 kHz mono, resampled) only in shot 2, cut at its end
    const voiced = mixFilmAudio({ shots, lanes: { ...none, narration: { muted: false, gain: 1 } }, narration: { "shot-2": decoded(5, 0.5) } });
    expect(rms(voiced.left, 0, half)).toBe(0);
    expect(voiced.left[half + 100]).toBeCloseTo(0.45, 5);
    expect(voiced.right[half + 100]).toBeCloseTo(0.45, 5);
    // music loops over the whole film, ducks under narration and quiets on a silence beat
    const music = mixFilmAudio({ shots, lanes: { ...none, music: { muted: false, gain: 1 } }, music: decoded(0.5, 0.5, 48000, 2) });
    expect(Math.abs(music.left[Math.round(1.5 * SAMPLE_RATE)]!)).toBeGreaterThan(0.2);
    const ducked = mixFilmAudio({ shots: [shot({ soundCue: "" })], lanes: { ...DEFAULT_LANES, cues: quiet }, music: decoded(1, 0.5), narration: { "shot-1": decoded(2, 0.0001) } });
    const open = mixFilmAudio({ shots: [shot({ soundCue: "" })], lanes: { ...DEFAULT_LANES, cues: quiet }, music: decoded(1, 0.5) });
    expect(rms(ducked.left, SAMPLE_RATE, SAMPLE_RATE + 2000)).toBeLessThan(rms(open.left, SAMPLE_RATE, SAMPLE_RATE + 2000) * 0.7);
    expect(rms(music.left, half + SAMPLE_RATE / 2, 2 * half - SAMPLE_RATE * 1.5)).toBeLessThan(rms(music.left, SAMPLE_RATE / 2, half - SAMPLE_RATE / 2) * 0.5);
    // never beyond full scale
    const loud = mixFilmAudio({ shots, lanes: { ...DEFAULT_LANES, narration: { muted: false, gain: 2 } }, narration: { "shot-1": decoded(2, 1) } });
    expect(Math.max(...loud.left.subarray(0, half))).toBeLessThanOrEqual(1);
  });


  it("cue regexes respect word boundaries (rain not in train, heart not in hearth, ring not in during, cửa sổ is not knock/door)", () => {
    expect(cuesOf("on the train")).not.toContain("rain");
    expect(cuesOf("brain fog")).not.toContain("rain");
    expect(cuesOf("by the hearth")).not.toContain("heartbeat");
    expect(cuesOf("during the ceremony")).not.toContain("chime");
    expect(cuesOf("cửa sổ is open")).not.toContain("knock");
    expect(cuesOf("cửa sổ is open")).not.toContain("door");
    // positive cases still work
    expect(cuesOf("rain on glass")).toContain("rain");
    expect(cuesOf("heart beating")).toContain("heartbeat");
    expect(cuesOf("wind chime rings")).toContain("chime");
    expect(cuesOf("knock on the door")).toContain("knock");
    expect(cuesOf("knock on the door")).toContain("door");
    expect(cuesOf("cửa phòng creaks")).toContain("door");
    expect(cuesOf("gõ cửa")).toContain("knock");
  });

  it("door cue produces audio and is distinct from knock (triple knock)", () => {
    const doorShot = [shot({ soundCue: "door opens" })];
    const knockShot = [shot({ soundCue: "knock on the door" })];
    const doorCues = synthesizeCues(doorShot);
    const knockCues = synthesizeCues(knockShot);
    expect(rms(doorCues.left, 0, SAMPLE_RATE)).toBeGreaterThan(0.001);
    expect(doorCues.left).not.toEqual(knockCues.left);
  });

  it("footsteps for a walking shot start in the action beat, not at t=0", () => {
    // default beat weights: anticipation=0.15, so action starts at 0.15*dur
    const dur = 6;
    const walkShot = [shot({ soundCue: "footsteps", pose: "walking", durationSeconds: dur })];
    const genericShot = [shot({ soundCue: "footsteps", durationSeconds: dur })];
    const walkCues = synthesizeCues(walkShot);
    const genericCues = synthesizeCues(genericShot);
    // walking: silence in anticipation beat [0, 0.15*6=0.9s]; fixed clock: steps at 0, 0.55s, etc.
    const anticipationEnd = Math.round(0.9 * SAMPLE_RATE);
    expect(rms(walkCues.left, 0, anticipationEnd)).toBeLessThan(rms(genericCues.left, 0, anticipationEnd));
  });
});

describe("propsOf (bug fixes)", () => {
  it("photo/photograph maps to 'photo' prop, not 'letter'", () => {
    expect(propsOf("she holds a photograph")).toContain("photo");
    expect(propsOf("she holds a photograph")).not.toContain("letter");
    expect(propsOf("tấm ảnh của bà")).toContain("photo");
    expect(propsOf("tấm ảnh của bà")).not.toContain("letter");
    expect(propsOf("she unfolds a letter")).toContain("letter");
    expect(propsOf("she unfolds a letter")).not.toContain("photo");
  });
});

describe("parseShotPlanDocument (props scoping)", () => {
  it("props do not bleed from brief into shots that have their own props", () => {
    const { shots } = parseShotPlanDocument("Shot 1 · 3.0\nAction: a figure walks to the door.\n", {
      filmTitle: "Test",
      brief: "The story features a decorated umbrella and a bookshelf full of books.",
      scriptTitle: "",
      scriptText: "",
    });
    expect(shots[0]!.props).toContain("door");
    expect(shots[0]!.props).not.toContain("umbrella");
    expect(shots[0]!.props).not.toContain("book");
  });

  it("props fall back to matched script scene when shot text yields nothing", () => {
    const { shots } = parseShotPlanDocument("Shot 1 · 3.0\nScene: INT. ROOM — DAY\nAction: silence.\n", {
      filmTitle: "Test",
      brief: "",
      scriptTitle: "",
      scriptText: "INT. ROOM — DAY\nA lamp on the table, a cup of tea nearby.",
    });
    // shot action has no props; fallback to script scene finds lamp, cup, table
    expect(shots[0]!.props).toEqual(expect.arrayContaining(["lamp", "cup", "table"]));
  });
});

// A 2D context that records what was drawn.
function recorder() {
  const calls: string[] = [];
  const texts: string[] = [];
  const gradient = { addColorStop: () => {} };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (key === "measureText") return (s: string) => ({ width: s.length * 10 });
      if (key === "createLinearGradient" || key === "createRadialGradient") return () => gradient;
      return (...args: unknown[]) => {
        calls.push(key);
        if (key === "fillText") texts.push(String(args[0]));
      };
    },
    set(target, key: string, value) {
      target[key] = value;
      return true;
    },
  }) as unknown as Ctx2D;
  return { ctx, calls, texts };
}

describe("drawShotFrame", () => {
  const timed = timeline([shot({ caption: "It was the last evening.", soundCue: "rain" })]).shots[0]!;
  it("draws the scene, only the optional caption at both aspect ratios", () => {
    for (const aspect of ["16:9", "9:16"] as const) {
      const r = recorder();
      drawShotFrame(r.ctx, timed, 1, { ...ASPECTS[aspect], captions: true });
      expect(r.calls).toContain("arc"); // the protagonist and the sky
      expect(r.texts).toEqual(["It was the last evening."]);
      const off = recorder();
      drawShotFrame(off.ctx, timed, 1, { ...ASPECTS[aspect], captions: false });
      expect(off.texts).toEqual([]);
    }
  });
  it("draws a local visual instead of the scene", () => {
    const r = recorder();
    drawShotFrame(r.ctx, timed, 1, { width: 1280, height: 720, captions: false, visual: { kind: "image", source: {} as CanvasImageSource, width: 640, height: 480 } });
    expect(r.calls).toContain("drawImage");
  });
  it("renders distinct environments, props and close-up hand inserts without extra canvas text", () => {
    const richShots = timeline([
      shot({ shotNumber: 1, id: "shot-1", framing: "wide", setting: "interior", props: ["window", "door", "cup", "lamp", "table"], characterCount: 2, pose: "sitting", caption: "Inside the kitchen." }),
      shot({ shotNumber: 2, id: "shot-2", framing: "medium", setting: "porch", props: ["chime", "umbrella"], pose: "talking", caption: "On the veranda." }),
      shot({ shotNumber: 3, id: "shot-3", framing: "wide", setting: "water", props: ["boat"], pose: "walking", cameraMotion: "pan-right", caption: "By the river." }),
      shot({ shotNumber: 4, id: "shot-4", framing: "close", setting: "workspace", props: ["letter", "book"], pose: "hands", caption: "Unfolding the letter." }),
    ]).shots;
    for (const s of richShots) {
      const r = recorder();
      drawShotFrame(r.ctx, s, 0.5, { width: 1280, height: 720, captions: true });
      expect(r.calls).toContain("arc");
      expect(r.texts).toEqual([s.shot.caption]);
    }
  });
});

describe("exportWorkspaceVideo", () => {
  const shots = [shot({ durationSeconds: 1.5 }), shot({ id: "shot-2", shotNumber: 2, durationSeconds: 1.5 })];
  const audio = mixFilmAudio({ shots, lanes: DEFAULT_LANES });
  const fake = () => {
    const log = { frames: 0, samples: 0, cancelled: false, finalized: false };
    const sink: VideoEncoderSink = {
      addFrame: async () => void log.frames++,
      addAudio: async (_c, from, to) => void (log.samples += to - from),
      finalize: async () => ((log.finalized = true), new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])),
      cancel: async () => void (log.cancelled = true),
    };
    return { log, encoder: vi.fn(async () => sink) };
  };

  it("feeds every frame and every sample to the encoder, with progress", async () => {
    const { log, encoder } = fake();
    const progress: number[] = [];
    const r = await exportWorkspaceVideo({ shots, aspect: "9:16", captions: true, audio, signal: new AbortController().signal, encoder, surface: { canvas: {} as OffscreenCanvas, ctx: recorder().ctx }, onProgress: (p) => progress.push(p.frame) });
    expect(encoder).toHaveBeenCalledWith(expect.anything(), { width: 720, height: 1280 });
    expect(log.frames).toBe(3 * VIDEO_FPS);
    expect(log.samples).toBe(3 * SAMPLE_RATE);
    expect(progress).toEqual([30, 60, 90, 90]);
    expect(r.durationSeconds).toBe(3);
    expect(new TextDecoder().decode(r.bytes.subarray(4))).toBe("ftyp");
  });

  it("cancels the encoder and rejects with AbortError when aborted", async () => {
    const { log, encoder } = fake();
    const ac = new AbortController();
    const run = exportWorkspaceVideo({ shots, aspect: "16:9", captions: false, audio, signal: ac.signal, encoder, surface: { canvas: {} as OffscreenCanvas, ctx: recorder().ctx }, onProgress: (p) => p.frame === 30 && ac.abort() });
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(log.cancelled).toBe(true);
    expect(log.finalized).toBe(false);
    expect(log.frames).toBe(30);
  });

  it("encodes bytes for the companion", async () => {
    expect(bytesToBase64(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]))).toBe("AAAAGGZ0eXA=");
    expect(await sha256Hex(new Uint8Array([]))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});
