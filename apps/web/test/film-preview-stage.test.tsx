// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FilmPreviewStage } from "../src/app/workspace/local/film-preview-stage";
import { LocalFilms } from "../src/app/workspace/local/local-films";
import type { DecodedAudio, EncoderFactory, VideoEncoderSink } from "../src/lib/workspace-video";
import { PREFERENCE_KEY } from "../src/lib/language";
import { withLanguagePreferences } from "./ui-language";

// The Preview tab's video studio against a fake companion and fake encoder/decoder (JSDOM has no WebCodecs or
// WebAudio). Synthetic plan text only.
withLanguagePreferences("en");
const uuid = (d: string) => `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
const CODE = "abcde-fghij-kmnpq-rstuv";
const ENDPOINT = "http://127.0.0.1:47617";
const FILM = uuid("1");
const PLAN_ID = uuid("2");
const SCRIPT_ID = uuid("3");
const PLAN_TEXT = "Shot 1 · 2.0\nAction: A figure waits by a window.\nFraming: wide\nSound: rain\n\nShot 2 · 2.0\nAction: A hand opens a letter.\nFraming: close\nSound: silence\n\nShot 3 · 1.5\nAction: The figure walks out.\nFraming: medium\nSound: footsteps";
const MP4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]);
type Call = { path: string; method: string; body: Record<string, unknown> | null };

// the default is a companion from before `shotPlanStore` that reports `shotPlans` without chat
const OLD_CAPS = { chat: false, execution: false, materials: true, scriptContext: false, shotPlans: true, scriptTask: false };
// `upgrade`: what the summary reports as `upgradeNeeded` (undefined: an older companion leaves it out); `ledgerV2`:
// what the companion's ledger really is, which alone decides the refusal; `outputAnswers`: how the next video saves
// are answered in turn ("refuse": a named refusal, "lost": an answer that cannot be trusted, a promise: held until it settles)
function companion({ caps = OLD_CAPS as Record<string, unknown>, adopted = true, empty = false, loseFirstWrite = false, upgrade = true as boolean | undefined, ledgerV2 = false, outputAnswers = [] as ("refuse" | "lost" | Promise<void>)[] } = {}) {
  const calls: Call[] = [];
  const outputs: Record<string, unknown>[] = [];
  const json = (status: number, body: object) => new Response(JSON.stringify({ companion: "dyl-film-companion", ...body }), { status, headers: { "content-type": "application/json" } });
  const plans = {
    state: "ok", writable: true,
    materials: [{ id: PLAN_ID, title: "Plan", createdAt: "t", revisions: [{ n: 1, sha256: "a".repeat(64), bytes: 9, createdAt: "t", available: true, source: { filmId: FILM, turnIndex: 0, responseLanguage: "en", script: { materialId: SCRIPT_ID, revision: 3, sha256: "b".repeat(64), operationId: SCRIPT_ID } } }] }],
    adoptions: (adopted ? { [FILM]: { materialId: PLAN_ID, revision: 1, operationId: SCRIPT_ID } } : {}) as Record<string, unknown>,
  };
  if (empty) plans.materials = [];
  let v2 = ledgerV2;
  // plans typed by hand: recorded once per operation id, replayed after that; texts kept for revision reads
  const written = new Map<string, { id: string; text: string }>();
  const adoptedFrom = new Map<string, unknown>();
  const respond = async (c: Call): Promise<Response> => {
    const p = c.path;
    if (p === "/v1/film-companion") return json(200, { version: 1, ...caps });
    if (p === "/v1/workspace") return json(200, { version: 1, workspace: { id: "ws", skillPack: { name: "p", version: "1" } }, films: [{ id: FILM, title: "Film A" }] });
    if (p === `/v1/films/${FILM}`) return json(200, { film: { id: FILM, title: "Film A", brief: "Two people sit by the kitchen window with a warm cup of tea." } });
    if (p === "/v1/script-materials") return json(200, { materials: { state: "ok", writable: true, materials: [], adoptions: {} } });
    if (p === `/v1/script-materials/${SCRIPT_ID}/revisions/3`) return json(200, { text: "INT. KITCHEN — EVENING\nA warm lamp glows beside a teacup on the table.\n\"Stay a little longer.\"" });
    if (p === "/v1/shot-plans") return json(200, { materials: { ...plans, ...(upgrade === undefined ? {} : { upgradeNeeded: written.size ? false : upgrade }) } });
    if (p === `/v1/shot-plans/${PLAN_ID}/revisions/1`) return json(200, { text: PLAN_TEXT });
    if (p === "/v1/shot-plans/manual" && c.method === "POST") {
      const b = c.body as { operationId: string; filmId: string; title: string; text: string; upgradeAcknowledged: boolean };
      const known = written.get(b.operationId);
      if (!known && !v2 && b.upgradeAcknowledged !== true) return json(409, { error: "upgrade-required" });
      v2 = true;
      const id = known?.id ?? MANUAL_ID;
      if (!known) {
        written.set(b.operationId, { id, text: b.text });
        plans.materials.push({ id, title: b.title, createdAt: "t", revisions: [{ n: 1, sha256: "c".repeat(64), bytes: b.text.length, createdAt: "t", available: true, source: { kind: "manual", filmId: b.filmId } as never }] });
        // the answer is lost after the write: the page must not guess
        if (loseFirstWrite) return json(500, { error: "durability-unknown", operationId: b.operationId });
      }
      return json(200, { operation: { operationId: b.operationId, replayed: !!known, outcome: { materialId: id, revision: 1, material: "created", adoption: null } } });
    }
    if (p === `/v1/shot-plans/${MANUAL_ID}/revisions/1`) return json(200, { text: [...written.values()][0]?.text ?? MANUAL_TEXT });
    if (p === `/v1/films/${FILM}/shot-plan` && c.method === "POST") {
      const b = c.body!;
      const to = { materialId: b.materialId, revision: b.revision, operationId: b.operationId };
      const from = plans.adoptions[FILM] ?? null;
      plans.adoptions[FILM] = to;
      adoptedFrom.set(b.operationId as string, from);
      return json(200, { operation: { operationId: b.operationId, replayed: false, outcome: { materialId: b.materialId, revision: b.revision, material: null, adoption: { filmId: FILM, from, to } } } });
    }
    const undo = /^\/v1\/shot-plan-operations\/([^/]+)\/undo$/.exec(p);
    if (undo && c.method === "POST") {
      const from = adoptedFrom.get(undo[1]!) ?? null;
      const to = plans.adoptions[FILM];
      if (from) plans.adoptions[FILM] = from;
      else delete plans.adoptions[FILM];
      return json(200, { operation: { operationId: c.body!.operationId, replayed: false, outcome: { materialId: null, revision: null, material: null, adoption: { filmId: FILM, from: to, to: from } } } });
    }
    if (p === `/v1/films/${FILM}/outputs` && c.method === "GET") return json(200, { outputs: [...outputs].reverse() });
    if (p === `/v1/films/${FILM}/outputs` && c.method === "POST") {
      const answer = outputAnswers.shift();
      if (answer === "refuse") return json(503, { error: "store-unavailable" });
      if (answer === "lost") return json(500, { error: "durability-unknown" });
      await answer;
      const b = c.body!;
      const { mp4Base64: _, sha256, ...rest } = b;
      const o = { ...rest, outputNumber: outputs.length + 1, fileName: `video-r${outputs.length + 1}.mp4`, byteLength: MP4.length, sha256, createdAt: "2026-11-07T00:00:00.000Z" };
      outputs.push(o);
      return json(201, { output: o });
    }
    if (p === `/v1/films/${FILM}/outputs/1/file`) return new Response(MP4, { status: 200, headers: { "content-type": "video/mp4" } });
    return json(404, { error: "not-found" });
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const c: Call = { path: new URL(input).pathname, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : null };
      calls.push(c);
      return respond(c);
    }),
  );
  return { calls, outputs };
}

const decoded = (seconds: number): DecodedAudio => {
  const data = new Float32Array(Math.round(seconds * 48000)).fill(0.1);
  return { sampleRate: 48000, numberOfChannels: 1, length: data.length, duration: seconds, getChannelData: () => data };
};
function fakeEncoder(gate?: Promise<void>) {
  const log = { frames: 0, samples: 0, cancelled: false };
  const encoder: EncoderFactory = async () => {
    const sink: VideoEncoderSink = {
      addFrame: async () => {
        if (++log.frames === 10 && gate) await gate;
      },
      addAudio: async (_c, from, to) => void (log.samples += to - from),
      finalize: async () => MP4,
      cancel: async () => void (log.cancelled = true),
    };
    return sink;
  };
  return { log, encoder };
}
const settle = () => act(async () => {});
const until = async (fn: () => unknown) => {
  for (let i = 0; i < 100 && !fn(); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  expect(fn()).toBeTruthy();
};
const PLAN = { materialId: PLAN_ID, revision: 1, sha256: "a".repeat(64), title: "Plan" };
const MANUAL_ID = uuid("4");
const MANUAL_TEXT = "Shot 1 · 2.0\nAction: A synthetic kite rises.\n\nShot 2 · 1.5\nAction: The string tightens.";

beforeEach(() => {
  const gradient = { addColorStop: () => {} };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : k === "measureText" ? (s: string) => ({ width: s.length * 8 }) : k.startsWith("create") ? () => gradient : () => {}),
    set: (t, k: string, v) => ((t[k] = v), true),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ctx) as never);
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:test-${++n}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FilmPreviewStage", () => {
  it("parses the plan, edits shots and the mix, attaches narration, exports and saves the MP4 with provenance", async () => {
    const { calls } = companion();
    const { log, encoder } = fakeEncoder();
    const decodeAudio = vi.fn(async () => decoded(2.2));
    render(<FilmPreviewStage conn={{ endpoint: ENDPOINT, code: CODE }} filmId={FILM} plan={PLAN} encoder={encoder} decodeAudio={decodeAudio} />);
    await screen.findByText("Shot 1: A figure waits by a window");
    expect(screen.getByText(/script r3 · 3 shots · 0:05/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Shot \d · / }).map((b) => b.textContent)).toEqual(["Shot 1 · 2.0s", "Shot 2 · 2.0s", "Shot 3 · 1.5s"]);
    expect(screen.getByText("No video saved for this film yet.")).toBeTruthy();

    // shot 2: a silence beat; make it longer, then fit it to attached narration
    fireEvent.click(screen.getByRole("button", { name: "Shot 2 · 2.0s" }));
    expect(screen.getByText("silence")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Longer" }));
    expect(screen.getByLabelText("Shot 2 duration").textContent).toBe("2.5s");
    const voice = new File(["x"], "voice.wav", { type: "audio/wav" });
    fireEvent.change(screen.getByLabelText("Narration for this shot"), { target: { files: [voice] } });
    await screen.findByText("voice.wav · 2.2s");
    expect(decodeAudio).toHaveBeenCalledWith(voice);
    fireEvent.click(screen.getByLabelText("Fit the shot to the narration"));
    expect(screen.getByLabelText("Shot 2 duration").textContent).toBe("2.5s");
    expect(screen.getByRole("button", { name: "Longer" })).toHaveProperty("disabled", true);

    // mixer: mute the sound cues, lower the music; aspect and captions
    const mutes = screen.getAllByLabelText("Mute");
    fireEvent.click(mutes[2]!);
    fireEvent.change(screen.getByLabelText("Music / Score gain"), { target: { value: "0.5" } });
    fireEvent.change(screen.getByLabelText(/Aspect ratio/), { target: { value: "9:16" } });
    fireEvent.click(screen.getByLabelText("Burn-in captions"));

    // play / pause with no WebAudio: the page clock drives the canvas
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));

    fireEvent.click(screen.getByRole("button", { name: "Export MP4 video" }));
    await until(() => screen.queryByRole("link", { name: "Download MP4" }));
    expect(log.frames).toBe(60 + 75 + 45);
    expect(log.samples).toBe((180 / 30) * 48000);
    await until(() => screen.queryByText(`Saved as films/${FILM}/output/video-r1.mp4`));
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.path).toBe(`/v1/films/${FILM}/outputs`);
    expect(post.body).toMatchObject({
      mp4Base64: "AAAAGGZ0eXBpc29t",
      shotPlanId: PLAN_ID,
      shotPlanRevision: 1,
      scriptRevision: 3,
      aspectRatio: "9:16",
      durationSeconds: 6,
      shotCount: 3,
      audio: { hasNarration: true, hasMusicTrack: false, hasProceduralSound: true, sampleRate: 48000, channels: 2 },
      captionsBurnedIn: false,
    });
    expect(post.body!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(screen.getByLabelText("Exported video").getAttribute("src")).toMatch(/^blob:test-/);

    // the saved list and replay
    await until(() => screen.queryByRole("button", { name: "Open video-r1.mp4" }));
    expect(screen.getByText("Shot plan r1")).toBeTruthy();
    expect(screen.getByText("Script r3")).toBeTruthy();
    expect(screen.getByText("narration + score & cues")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open video-r1.mp4" }));
    await until(() => screen.queryByRole("link", { name: "Download video-r1.mp4" }));
  });

  it("a plan written by hand exports with no script, even when the film selects one", async () => {
    const { calls } = companion({ empty: true });
    // the plan exists before the stage opens: write it through the same fake route
    await fetch(`${ENDPOINT}/v1/shot-plans/manual`, { method: "POST", body: JSON.stringify({ operationId: uuid("5"), filmId: FILM, title: "Hand", text: MANUAL_TEXT, upgradeAcknowledged: true }) });
    const { encoder } = fakeEncoder();
    render(<FilmPreviewStage conn={{ endpoint: ENDPOINT, code: CODE }} filmId={FILM} plan={{ materialId: MANUAL_ID, revision: 1, sha256: "c".repeat(64), title: "Hand" }} selectedScript={{ materialId: SCRIPT_ID, revision: 3, title: "Kitchen" }} encoder={encoder} />);
    await screen.findByText("Shot 1: A synthetic kite rises");
    expect(screen.queryByText(/script r3 · /)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Export MP4 video" }));
    await until(() => screen.queryByText(`Saved as films/${FILM}/output/video-r1.mp4`));
    const post = calls.find((c) => c.method === "POST" && c.path.endsWith("/outputs"))!;
    expect(post.body).toMatchObject({ shotPlanId: MANUAL_ID, shotPlanRevision: 1, scriptRevision: null, shotCount: 2 });
  });

  it("cancels an export: the encoder is cancelled and nothing is saved", async () => {
    const { calls } = companion();
    let release!: () => void;
    const { log, encoder } = fakeEncoder(new Promise<void>((r) => (release = r)));
    render(<FilmPreviewStage conn={{ endpoint: ENDPOINT, code: CODE }} filmId={FILM} plan={PLAN} encoder={encoder} />);
    await screen.findByText("Shot 1: A figure waits by a window");
    fireEvent.click(screen.getByRole("button", { name: "Export MP4 video" }));
    await until(() => log.frames === 10);
    expect(screen.getByLabelText("Export progress")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    release();
    await screen.findByText("Export cancelled; nothing was saved.");
    expect(log.cancelled).toBe(true);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  const exportOnce = async (answers: ("refuse" | "lost" | Promise<void>)[]) => {
    const { calls } = companion({ outputAnswers: answers });
    const { encoder } = fakeEncoder();
    render(<FilmPreviewStage conn={{ endpoint: ENDPOINT, code: CODE }} filmId={FILM} plan={PLAN} encoder={encoder} />);
    await screen.findByText("Shot 1: A figure waits by a window");
    fireEvent.click(screen.getByRole("button", { name: "Export MP4 video" }));
    await until(() => screen.queryByRole("link", { name: "Download MP4" }));
    const posts = () => calls.filter((c) => c.method === "POST" && c.path.endsWith("/outputs"));
    return { posts };
  };

  it("after a named refusal, Try saving again sends the very request of the encoded video, not the edited settings", async () => {
    const { posts } = await exportOnce(["refuse"]);
    await screen.findByText("Not saved to the workspace (store-unavailable).");
    const download = screen.getByRole("link", { name: "Download MP4" });
    expect(download.getAttribute("download")).toBe(`film-${FILM.slice(0, 8)}-16x9.mp4`);
    // the page's settings change after the video was encoded
    fireEvent.change(screen.getByLabelText(/Aspect ratio/), { target: { value: "9:16" } });
    fireEvent.click(screen.getByLabelText("Burn-in captions"));
    fireEvent.click(screen.getAllByLabelText("Mute")[1]!);
    fireEvent.click(screen.getByRole("button", { name: "Shot 1 · 2.0s" }));
    fireEvent.click(screen.getByRole("button", { name: "Longer" }));
    fireEvent.click(screen.getByRole("button", { name: "Try saving again" }));
    await until(() => screen.queryByText(`Saved as films/${FILM}/output/video-r1.mp4`));
    expect(posts()).toHaveLength(2);
    expect(posts()[1]!.body).toEqual(posts()[0]!.body);
    expect(posts()[0]!.body).toMatchObject({ aspectRatio: "16:9", captionsBurnedIn: true, durationSeconds: 5.5, audio: { hasProceduralSound: true } });
    // the finished video and its download are unchanged throughout
    expect(screen.getByRole("link", { name: "Download MP4" }).getAttribute("download")).toBe(`film-${FILM.slice(0, 8)}-16x9.mp4`);
    expect(screen.getByRole("link", { name: "Download MP4" }).getAttribute("href")).toBe(download.getAttribute("href"));
  });

  it("a local failure preparing the save keeps the finished video and lets the same video be saved again", async () => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "digest").mockRejectedValueOnce(new Error("synthetic digest failure")).mockImplementation(digest);
    const { posts } = await exportOnce([]);
    await screen.findByText("Not saved to the workspace (preparation-failed).");
    expect(screen.queryByText(/could not be encoded/)).toBeNull();
    const href = screen.getByRole("link", { name: "Download MP4" }).getAttribute("href");
    expect(posts()).toHaveLength(0);
    fireEvent.change(screen.getByLabelText(/Aspect ratio/), { target: { value: "9:16" } });
    fireEvent.click(screen.getByRole("button", { name: "Try saving again" }));
    await until(() => screen.queryByText(`Saved as films/${FILM}/output/video-r1.mp4`));
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.body).toMatchObject({ mp4Base64: "AAAAGGZ0eXBpc29t", aspectRatio: "16:9", durationSeconds: 5.5 });
    expect(screen.getByRole("link", { name: "Download MP4" }).getAttribute("href")).toBe(href);
  });

  it("while a save is in flight a second export cannot start; Download stays available", async () => {
    let release!: () => void;
    const { posts } = await exportOnce([new Promise<void>((r) => (release = r))]);
    await until(() => posts().length === 1);
    expect(screen.getByText("Saving to the workspace…")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Export MP4 video" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("link", { name: "Download MP4" })).toBeTruthy();
    release();
    await until(() => screen.queryByText(`Saved as films/${FILM}/output/video-r1.mp4`));
    expect(screen.getByRole("button", { name: "Export MP4 video" })).toHaveProperty("disabled", false);
    expect(posts()).toHaveLength(1);
  });

  it("an answer that cannot be trusted is never retried blindly", async () => {
    const { posts } = await exportOnce(["lost"]);
    await screen.findByText("No answer came back: it may have been saved. Check the list below.");
    expect(screen.queryByRole("button", { name: "Try saving again" })).toBeNull();
    expect(screen.getByRole("link", { name: "Download MP4" })).toBeTruthy();
    expect(posts()).toHaveLength(1);
  });

  it("says so when the browser cannot encode, without sending anything", async () => {
    const { calls } = companion();
    render(<FilmPreviewStage conn={{ endpoint: ENDPOINT, code: CODE }} filmId={FILM} plan={PLAN} canEncode={async () => false} />);
    await screen.findByText("Shot 1: A figure waits by a window");
    fireEvent.click(screen.getByRole("button", { name: "Export MP4 video" }));
    await screen.findByText(/cannot export an MP4 here/);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});

describe("LocalFilms preview tab", () => {
  it("opens the studio from the Shot plan tab once the film uses a plan", async () => {
    companion();
    render(<LocalFilms />);
    fireEvent.change(screen.getByLabelText("Connection code"), { target: { value: CODE } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Open Film A" }));
    await settle();
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    await until(() => screen.queryByRole("button", { name: "Preview & export video" }));
    expect(document.querySelector(".film-overview")?.textContent).toContain("Preview and MP4 export: from the shot plan");
    fireEvent.click(screen.getByRole("button", { name: "Preview & export video" }));
    expect(screen.getByRole("tab", { name: "Preview" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Preview" }));
    await screen.findByText("Shot 1: A figure waits by a window");
    expect(document.querySelector("[data-film-preview-stage]")).toBeTruthy();
    expect(document.querySelector("[data-shot-materials]")?.textContent).toContain("setting: interior");
    expect(document.querySelector("[data-shot-materials]")?.textContent).toContain("prop: window");
    expect(document.querySelector("[data-shot-script-excerpt]")?.textContent).toContain("warm lamp glows");
    fireEvent.change(screen.getByLabelText("Scene setting"), { target: { value: "porch" } });
    expect((screen.getByLabelText("Scene setting") as HTMLSelectElement).value).toBe("porch");
    fireEvent.change(screen.getByLabelText("Shot caption"), { target: { value: "Custom subtitle line" } });
    expect((screen.getByLabelText("Shot caption") as HTMLInputElement).value).toBe("Custom subtitle line");
  });

  const open = async () => {
    render(<LocalFilms />);
    // the setup copy never says saved plans need chat
    expect(document.body.textContent).toContain("saved shot plans still preview and export to MP4");
    expect(document.body.textContent).not.toMatch(/MP4 need chat/i);
    fireEvent.change(screen.getByLabelText("Connection code"), { target: { value: CODE } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Open Film A" }));
    await settle();
    await settle();
  };
  const STORAGE_ONLY = { chat: false, execution: false, materials: true, scriptContext: false, shotPlans: false, shotPlanStore: true, scriptTask: false, resources: false, sceneTask: false, sceneCast: false, productionDrafts: false };

  it("storage only: a saved plan opens preview and export without chat, and no AI entry point is shown", async () => {
    companion({ caps: STORAGE_ONLY });
    await open();
    const banner = document.querySelector("[data-next-step]")!.textContent!;
    expect(banner).toContain("saved shot plans, preview and MP4");
    expect(banner).toContain("Asking the agent for a new shot plan needs chat");
    expect(banner).not.toMatch(/preview and MP4 need chat/i);
    expect(document.querySelector(".film-overview")?.textContent).toContain("Shot plans: usable");
    expect(screen.queryByRole("button", { name: "Agent chat" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    await until(() => screen.queryByRole("button", { name: "Preview & export video" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview & export video" }));
    await screen.findByText("Shot 1: A figure waits by a window");
    expect(document.querySelector("[data-film-preview-stage]")).toBeTruthy();
  });

  it("storage only: with no plan chosen, a bilingual empty state explains how to get one, and a saved revision can be chosen", async () => {
    const { calls } = companion({ caps: STORAGE_ONLY, adopted: false });
    await open();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    await until(() => document.querySelector("[data-plan-empty]"));
    expect(document.querySelector("[data-plan-empty]")!.textContent).toMatch(/no saved shot plan yet: the agent writes one from a script, which needs film chat/);
    expect(screen.queryByRole("button", { name: /^Plan shots from/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Go to Script" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Preview" }));
    expect(screen.getByText(/Choose one on the Shot plan tab/)).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    fireEvent.change(screen.getByLabelText("Use another shot plan revision"), { target: { value: `${PLAN_ID}@1` } });
    await until(() => screen.queryByRole("button", { name: "Use this revision for this film" }));
    fireEvent.click(screen.getByRole("button", { name: "Use this revision for this film" }));
    await until(() => screen.queryByRole("button", { name: "Preview & export video" }));
    expect(calls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual([`/v1/films/${FILM}/shot-plan`]);
    expect(calls.some((c) => c.path.includes("/chats"))).toBe(false);
  });

  it("the storage-only empty state is Vietnamese when the interface is", async () => {
    window.localStorage.setItem(PREFERENCE_KEY.ui, "vi");
    companion({ caps: STORAGE_ONLY, adopted: false });
    render(<LocalFilms />);
    fireEvent.change(screen.getByLabelText("Mã kết nối"), { target: { value: CODE } });
    fireEvent.click(screen.getByRole("button", { name: "Kết nối" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Film A/ }));
    await settle();
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Kế hoạch cảnh quay" }));
    await until(() => document.querySelector("[data-plan-empty]"));
    expect(document.querySelector("[data-plan-empty]")!.textContent).toMatch(/chưa có kế hoạch nào: trợ lý lập kế hoạch từ kịch bản, việc này cần trò chuyện phim/);
  });

  it("an older companion without chat or shotPlans keeps its plan tab hidden and says an update brings saved plans", async () => {
    companion({ caps: { ...OLD_CAPS, shotPlans: false } });
    await open();
    expect(screen.queryByRole("tab", { name: "Shot plan" })).toBeNull();
    expect(document.querySelector("[data-next-step]")!.textContent).toContain("offers shot plans only with chat. Update Draw Your Life");
  });

  const MANUAL = { ...STORAGE_ONLY, shotPlanStore: true, manualShotPlans: true };

  it("storage only, first film: a plan typed by hand is saved, then explicitly chosen, previewed; nothing goes to chat", async () => {
    const { calls } = companion({ caps: MANUAL, adopted: false, empty: true });
    await open();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    await until(() => document.querySelector("[data-plan-empty]"));
    expect(document.querySelector("[data-plan-empty]")!.textContent).toMatch(/write one yourself below, no chat needed/);
    const save = screen.getByRole("button", { name: "Save shot plan" });
    expect(save).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Plan title"), { target: { value: "Kite" } });
    fireEvent.change(screen.getByLabelText("Shots"), { target: { value: MANUAL_TEXT } });
    // a fresh workspace: the upgrade is explained and must be agreed to on its own; Save alone does not agree
    await until(() => document.querySelector("[data-plan-upgrade]"));
    expect(document.querySelector("[data-plan-upgrade]")!.textContent).toContain("earlier versions of the Draw Your Life app and companion cannot open any saved shot plan in this workspace");
    expect(save).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByLabelText("I agree to upgrade this workspace's shot plans"));
    fireEvent.click(save);
    await until(() => document.querySelector("[data-manual-plan-saved]"));
    expect(document.querySelector("[data-manual-plan-saved]")!.textContent).toBe("Saved “Kite” as a new shot plan, revision 1. This film does not use it until you choose it.");
    // saving chose nothing for the film
    expect(screen.queryByRole("button", { name: "Preview & export video" })).toBeNull();
    const posted = calls.filter((c) => c.method === "POST");
    expect(posted.map((c) => c.path)).toEqual(["/v1/shot-plans/manual"]);
    expect(posted[0]!.body).toMatchObject({ filmId: FILM, title: "Kite", text: MANUAL_TEXT, upgradeAcknowledged: true });
    // upgraded: the next plan asks no agreement again
    await until(() => !document.querySelector("[data-plan-upgrade]"));
    await until(() => screen.queryByRole("option", { name: "Kite · r1" }));
    fireEvent.change(screen.getByLabelText("Use another shot plan revision"), { target: { value: `${MANUAL_ID}@1` } });
    await until(() => screen.queryByRole("button", { name: "Use this revision for this film" }));
    fireEvent.click(screen.getByRole("button", { name: "Use this revision for this film" }));
    await until(() => screen.queryByRole("button", { name: "Preview & export video" }));
    expect(document.querySelector("[data-plan-source]")!.textContent).toBe("Written by hand in this app; it names no script.");
    fireEvent.click(screen.getByRole("button", { name: "Preview & export video" }));
    await screen.findByText("Shot 1: A synthetic kite rises");
    expect(calls.some((c) => c.path.includes("/chats"))).toBe(false);
  });

  it("a lost answer to a typed plan offers only Check or the same request again, which replays", async () => {
    const { calls } = companion({ caps: MANUAL, adopted: false, empty: true, loseFirstWrite: true });
    await open();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    await until(() => screen.queryByLabelText("Shots"));
    fireEvent.change(screen.getByLabelText("Shots"), { target: { value: MANUAL_TEXT } });
    await until(() => screen.queryByLabelText("I agree to upgrade this workspace's shot plans"));
    fireEvent.click(screen.getByLabelText("I agree to upgrade this workspace's shot plans"));
    fireEvent.click(screen.getByRole("button", { name: "Save shot plan" }));
    await until(() => screen.queryByRole("button", { name: "Send the same request again" }));
    expect(screen.getByLabelText("Shots").closest("fieldset")!.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Send the same request again" }));
    await until(() => document.querySelector("[data-manual-plan-saved]"));
    expect(document.querySelector("[data-manual-plan-saved]")!.textContent).toContain("(already recorded earlier)");
    const writes = calls.filter((c) => c.path === "/v1/shot-plans/manual");
    expect(writes).toHaveLength(2);
    expect(writes[1]!.body).toEqual(writes[0]!.body);
    expect(writes[0]!.body!.upgradeAcknowledged).toBe(true);
  });

  it("the typed-plan form is Vietnamese when the interface is", async () => {
    window.localStorage.setItem(PREFERENCE_KEY.ui, "vi");
    companion({ caps: MANUAL, adopted: false, empty: true });
    render(<LocalFilms />);
    fireEvent.change(screen.getByLabelText("Mã kết nối"), { target: { value: CODE } });
    fireEvent.click(screen.getByRole("button", { name: "Kết nối" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Film A/ }));
    await settle();
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Kế hoạch cảnh quay" }));
    await until(() => screen.queryByRole("button", { name: "Lưu kế hoạch cảnh quay" }));
    expect(screen.getByText("Tự viết kế hoạch cảnh quay")).toBeTruthy();
    await until(() => document.querySelector("[data-plan-upgrade]"));
    expect(document.querySelector("[data-plan-upgrade]")!.textContent).toMatch(/các phiên bản cũ của ứng dụng Draw Your Life và trình đồng hành không mở được bất kỳ kế hoạch cảnh quay đã lưu nào/);
    expect(screen.getByLabelText("Tôi đồng ý nâng cấp kế hoạch cảnh quay của không gian này")).toBeTruthy();
    expect(document.querySelector("[data-plan-empty]")!.textContent).toMatch(/hãy tự viết một kế hoạch bên dưới, không cần trò chuyện/);
  });

  const typePlan = async () => {
    await open();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    await until(() => screen.queryByLabelText("Shots"));
    fireEvent.change(screen.getByLabelText("Shots"), { target: { value: MANUAL_TEXT } });
  };

  it("an upgraded workspace asks no agreement and sends none", async () => {
    const { calls } = companion({ caps: MANUAL, adopted: false, empty: true, upgrade: false, ledgerV2: true });
    await typePlan();
    await settle();
    expect(document.querySelector("[data-plan-upgrade]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save shot plan" }));
    await until(() => document.querySelector("[data-manual-plan-saved]"));
    expect(calls.find((c) => c.path === "/v1/shot-plans/manual")!.body!.upgradeAcknowledged).toBe(false);
  });

  it("a summary that does not say (older companion) is treated as needing the agreement", async () => {
    companion({ caps: MANUAL, adopted: false, empty: true, upgrade: undefined });
    await typePlan();
    await until(() => document.querySelector("[data-plan-upgrade]"));
    expect(screen.getByRole("button", { name: "Save shot plan" })).toHaveProperty("disabled", true);
  });

  it("when the companion's ledger still needs the upgrade, its refusal brings the agreement back and nothing is saved", async () => {
    const { calls } = companion({ caps: MANUAL, adopted: false, empty: true, upgrade: false, ledgerV2: false });
    await typePlan();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Save shot plan" }));
    await until(() => document.querySelector("[data-plan-upgrade]"));
    expect(screen.getByRole("alert").textContent).toContain("must be upgraded before the first hand-written plan is saved");
    expect(document.querySelector("[data-manual-plan-saved]")).toBeNull();
    expect(screen.getByRole("button", { name: "Save shot plan" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByLabelText("I agree to upgrade this workspace's shot plans"));
    fireEvent.click(screen.getByRole("button", { name: "Save shot plan" }));
    await until(() => document.querySelector("[data-manual-plan-saved]"));
    const writes = calls.filter((c) => c.path === "/v1/shot-plans/manual").map((c) => c.body!.upgradeAcknowledged);
    expect(writes).toEqual([false, true]);
  });

  const saveKite = async () => {
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    await until(() => screen.queryByLabelText("Shots"));
    fireEvent.change(screen.getByLabelText("Plan title"), { target: { value: "Kite" } });
    fireEvent.change(screen.getByLabelText("Shots"), { target: { value: MANUAL_TEXT } });
    await until(() => screen.queryByLabelText("I agree to upgrade this workspace's shot plans"));
    fireEvent.click(screen.getByLabelText("I agree to upgrade this workspace's shot plans"));
    fireEvent.click(screen.getByRole("button", { name: "Save shot plan" }));
    await until(() => document.querySelector("[data-manual-plan-saved]"));
  };
  const chooser = () => screen.getByLabelText("Use another shot plan revision") as HTMLSelectElement;
  const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST").map((c) => c.path);

  it("first film: the saved revision's own action preselects it, the owner confirms it, then opens Preview and can Undo", async () => {
    const { calls } = companion({ caps: MANUAL, adopted: false, empty: true });
    await open();
    await saveKite();
    // saving chose nothing; the next action names the exact saved revision
    expect(screen.queryByRole("button", { name: "Preview & export video" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Preview “Kite”/ })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Choose “Kite” · r1 for this film…" }));
    await until(() => chooser().value === `${MANUAL_ID}@1`);
    expect(document.activeElement).toBe(chooser());
    await until(() => screen.queryByRole("button", { name: "Use this revision for this film" }));
    expect(document.querySelector("[data-choice-preview]")!.textContent).toBe(MANUAL_TEXT);
    // preselecting is not choosing: only the save was sent
    expect(posts(calls)).toEqual(["/v1/shot-plans/manual"]);
    fireEvent.click(screen.getByRole("button", { name: "Use this revision for this film" }));
    await until(() => screen.queryByRole("button", { name: "Preview “Kite” · r1" }));
    const adopt = calls.find((c) => c.path === `/v1/films/${FILM}/shot-plan`)!;
    expect(adopt.body).toMatchObject({ materialId: MANUAL_ID, revision: 1, expectedAdoption: null });
    fireEvent.click(screen.getByRole("button", { name: "Preview “Kite” · r1" }));
    expect(screen.getByRole("tab", { name: "Preview" }).getAttribute("aria-selected")).toBe("true");
    // the button hid with its panel: focus is on the Preview tab, not lost
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Preview" }));
    await screen.findByText("Shot 1: A synthetic kite rises");
    // Undo stays the chooser's own: back to no plan, and the saved revision's action is "Choose" again
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo: go back to no shot plan" }));
    await until(() => screen.queryByRole("button", { name: "Choose “Kite” · r1 for this film…" }));
    expect(document.querySelector("[data-film-plan]")!.getAttribute("data-film-plan")).toBe("none");
    expect(calls.some((c) => c.path.includes("/chats"))).toBe(false);
  });

  it("with another plan in use: choosing the saved revision names that plan as expected, and Undo returns to it", async () => {
    const { calls } = companion({ caps: MANUAL, adopted: true, upgrade: false, ledgerV2: true });
    await open();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    // the Preview tab, mounted for the plan in use, has its own "Shots"
    await until(() => document.querySelector("[data-manual-plan=text]"));
    fireEvent.change(screen.getByLabelText("Plan title"), { target: { value: "Kite" } });
    fireEvent.change(document.querySelector("[data-manual-plan=text]")!, { target: { value: MANUAL_TEXT } });
    fireEvent.click(screen.getByRole("button", { name: "Save shot plan" }));
    await until(() => document.querySelector("[data-manual-plan-saved]"));
    // the film still uses its plan; Preview there is for that plan, not the saved one
    expect(document.querySelector("[data-film-plan]")!.getAttribute("data-film-plan")).toBe(`${PLAN_ID}@1`);
    fireEvent.click(await screen.findByRole("button", { name: "Choose “Kite” · r1 for this film…" }));
    await until(() => screen.queryByRole("button", { name: "Use this revision for this film" }));
    expect(posts(calls)).toEqual(["/v1/shot-plans/manual"]);
    fireEvent.click(screen.getByRole("button", { name: "Use this revision for this film" }));
    await until(() => screen.queryByRole("button", { name: "Preview “Kite” · r1" }));
    expect(calls.find((c) => c.path === `/v1/films/${FILM}/shot-plan`)!.body).toMatchObject({ materialId: MANUAL_ID, revision: 1, expectedAdoption: { materialId: PLAN_ID, revision: 1, operationId: SCRIPT_ID } });
    fireEvent.click(screen.getByRole("button", { name: "Undo: go back to Plan · r1" }));
    await until(() => document.querySelector("[data-film-plan]")?.getAttribute("data-film-plan") === `${PLAN_ID}@1`);
    await until(() => screen.queryByRole("button", { name: "Choose “Kite” · r1 for this film…" }));
  });

  it("the owner's own chooser change wins over the saved revision's preselect", async () => {
    companion({ caps: MANUAL, adopted: false, empty: true });
    await open();
    await saveKite();
    fireEvent.click(await screen.findByRole("button", { name: "Choose “Kite” · r1 for this film…" }));
    await until(() => chooser().value === `${MANUAL_ID}@1`);
    fireEvent.change(chooser(), { target: { value: "" } });
    await settle();
    await settle();
    expect(chooser().value).toBe("");
    expect(screen.queryByRole("button", { name: "Use this revision for this film" })).toBeNull();
  });

  it("after a lost answer the next action appears only once the save is confirmed", async () => {
    companion({ caps: MANUAL, adopted: false, empty: true, loseFirstWrite: true });
    await open();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    await until(() => screen.queryByLabelText("Shots"));
    fireEvent.change(screen.getByLabelText("Shots"), { target: { value: MANUAL_TEXT } });
    await until(() => screen.queryByLabelText("I agree to upgrade this workspace's shot plans"));
    fireEvent.click(screen.getByLabelText("I agree to upgrade this workspace's shot plans"));
    fireEvent.click(screen.getByRole("button", { name: "Save shot plan" }));
    await until(() => screen.queryByRole("button", { name: "Send the same request again" }));
    expect(document.querySelector("[data-manual-plan-next]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send the same request again" }));
    await until(() => screen.queryByRole("button", { name: "Choose “My shot plan” · r1 for this film…" }));
  });

  it("the saved revision's actions are Vietnamese when the interface is", async () => {
    window.localStorage.setItem(PREFERENCE_KEY.ui, "vi");
    companion({ caps: MANUAL, adopted: false, empty: true, upgrade: false, ledgerV2: true });
    render(<LocalFilms />);
    fireEvent.change(screen.getByLabelText("Mã kết nối"), { target: { value: CODE } });
    fireEvent.click(screen.getByRole("button", { name: "Kết nối" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Film A/ }));
    await settle();
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Kế hoạch cảnh quay" }));
    await until(() => screen.queryByLabelText("Các cảnh quay"));
    fireEvent.change(screen.getByLabelText("Tên kế hoạch"), { target: { value: "Diều" } });
    fireEvent.change(screen.getByLabelText("Các cảnh quay"), { target: { value: MANUAL_TEXT } });
    fireEvent.click(screen.getByRole("button", { name: "Lưu kế hoạch cảnh quay" }));
    fireEvent.click(await screen.findByRole("button", { name: "Chọn “Diều” · r1 cho phim này…" }));
    await until(() => screen.queryByRole("button", { name: "Dùng phiên bản này cho phim" }));
    fireEvent.click(screen.getByRole("button", { name: "Dùng phiên bản này cho phim" }));
    await until(() => screen.queryByRole("button", { name: "Xem trước “Diều” · r1" }));
  });

  // holds matching requests until released; `release(i, response?)` answers the i-th held one
  const holdFetch = (match: (path: string) => boolean) => {
    const inner = globalThis.fetch;
    const held: { go: (r?: Response) => void }[] = [];
    let on = true;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      if (!on || !match(new URL(input).pathname)) return inner(input, init);
      return new Promise<Response>((done) => held.push({ go: (r) => (r ? done(r) : void inner(input, init).then(done)) }));
    });
    return { held, stop: () => void (on = false) };
  };

  it("leaving the Shot plan tab cancels a pick still waiting for the list: it never applies or takes focus later", async () => {
    companion({ caps: MANUAL, adopted: false, empty: true });
    await open();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    await until(() => screen.queryByLabelText("I agree to upgrade this workspace's shot plans"));
    fireEvent.change(screen.getByLabelText("Plan title"), { target: { value: "Kite" } });
    fireEvent.change(screen.getByLabelText("Shots"), { target: { value: MANUAL_TEXT } });
    fireEvent.click(screen.getByLabelText("I agree to upgrade this workspace's shot plans"));
    // the list reload after the save is held, so the new revision is not listed yet when Choose is clicked
    const hold = holdFetch((p) => p === "/v1/shot-plans");
    fireEvent.click(screen.getByRole("button", { name: "Save shot plan" }));
    fireEvent.click(await screen.findByRole("button", { name: "Choose “Kite” · r1 for this film…" }));
    fireEvent.click(screen.getByRole("tab", { name: "Brief" }));
    hold.stop();
    await act(async () => hold.held.splice(0).forEach((h) => h.go()));
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    await until(() => screen.queryByRole("option", { name: "Kite · r1" }));
    await settle();
    expect(chooser().value).toBe("");
    expect(document.activeElement).not.toBe(chooser());
  });

  it("a late failed read for an earlier choice (A → none → A) shows no error over the later one", async () => {
    companion({ caps: STORAGE_ONLY, adopted: false });
    await open();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    await until(() => screen.queryByRole("option", { name: "Plan · r1" }));
    const hold = holdFetch((p) => p === `/v1/shot-plans/${PLAN_ID}/revisions/1`);
    fireEvent.change(chooser(), { target: { value: `${PLAN_ID}@1` } });
    fireEvent.change(chooser(), { target: { value: "" } });
    fireEvent.change(chooser(), { target: { value: `${PLAN_ID}@1` } });
    await until(() => hold.held.length === 2);
    await act(async () => hold.held[1]!.go());
    await until(() => screen.queryByRole("button", { name: "Use this revision for this film" }));
    await act(async () => hold.held[0]!.go(new Response(JSON.stringify({ companion: "dyl-film-companion", error: "revision-unavailable" }), { status: 409, headers: { "content-type": "application/json" } })));
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Use this revision for this film" })).toBeTruthy();
  });
});
