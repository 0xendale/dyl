// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ease as choreographyEase } from "../src/lib/choreography";
import { ease, solve, composeDesign, type RigKit } from "../src/lib/rig-kit.mjs";
import { drawRigFrame, loadRigFrame, RigError, type Rasterize } from "../src/lib/rig-render";
import { drawShotFrame, exportWorkspaceVideo, timeline, type EncoderFactory, type ParsedWorkspaceShot } from "../src/lib/workspace-video";
import { FilmPreviewStage } from "../src/app/workspace/local/film-preview-stage";
import { withLanguagePreferences } from "./ui-language";

// Accepted rig scenes (docs/FILM_RESOURCES.md) in the shared renderer and the preview stage. Synthetic kit only.
withLanguagePreferences("en");
const KIT = JSON.parse(readFileSync(join(__dirname, "../../../resources/rig-kits/sample-paper-room-v1.json"), "utf8")) as RigKit;
const [character, setting, sheet, arm] = KIT.resources as [RigKit["resources"][0], RigKit["resources"][0], RigKit["resources"][0], RigKit["resources"][0]];
const receive = KIT.scenes[0]!;
const cast = { character, setting, sheet, arm };
const stubRaster = () => {
  const calls: { w: number; h: number; shade: boolean }[] = [];
  const rasterize: Rasterize = async (_svg, w, h, shade) => (calls.push({ w, h, shade }), { w, h, shade } as unknown as CanvasImageSource);
  return { calls, rasterize };
};
// a 2D context that records what is drawn
function recorder() {
  const ops: [string, unknown][] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : k === "measureText" ? () => ({ width: 10 }) : (...a: unknown[]) => (ops.push([k, a]), { addColorStop: () => {} })),
    set: (t, k: string, v) => ((t[k] = v), ops.push([`set:${k}`, v]), true),
  });
  return { ops, ctx: ctx as unknown as CanvasRenderingContext2D };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("rig kit and renderer", () => {
  it("uses the same easing curves as the choreography module", () => {
    for (const name of Object.keys(choreographyEase) as (keyof typeof choreographyEase)[]) for (const t of [0, 0.13, 0.5, 0.77, 1]) expect(ease[name](t)).toBe(choreographyEase[name](t));
  });
  it("validates before decoding, decodes each part once (plus the shaded far-side limbs)", async () => {
    const { calls, rasterize } = stubRaster();
    const frame = await loadRigFrame(receive, cast, rasterize);
    const parts = Object.keys(frame.design.parts).length;
    expect(calls.filter((c) => !c.shade)).toHaveLength(parts);
    expect(calls.filter((c) => c.shade)).toHaveLength(6);
    const active = structuredClone(cast);
    (active.sheet.parts as Record<string, { svg: string }>).panel!.svg = active.sheet.parts.panel!.svg.replace("<svg ", '<svg onload="x()" ');
    const s2 = stubRaster();
    await expect(loadRigFrame(receive, active, s2.rasterize)).rejects.toBeInstanceOf(RigError);
    expect(s2.calls).toHaveLength(0);
    await expect(loadRigFrame({ ...receive, cast: { ...receive.cast, arm: undefined } }, { character, setting, sheet }, s2.rasterize)).rejects.toBeInstanceOf(RigError);
  });
  it("keeps the grip on the letter through the contact hold and draws deterministically", async () => {
    const design = composeDesign(cast);
    const c = receive.contact!;
    for (let t = c.time; t <= c.holdUntil; t += 1 / 30) {
      const d = solve(design, receive, t).debug;
      const g = d.hands[c.hand].grip, a = d.anchors[c.anchor]!;
      expect(Math.hypot(g[0] - a[0], g[1] - a[1])).toBeLessThan(0.01);
    }
    const frame = await loadRigFrame(receive, cast, stubRaster().rasterize);
    const a = recorder(), b = recorder();
    drawRigFrame(a.ctx, 1280, 720, frame, 2.9);
    drawRigFrame(b.ctx, 1280, 720, frame, 2.9);
    expect(JSON.stringify(a.ops)).toBe(JSON.stringify(b.ops));
    expect(a.ops.find(([k]) => k === "set:fillStyle")?.[1]).toBe("#F3E7CF");
    expect(a.ops.filter(([k]) => k === "drawImage").length).toBe(solve(frame.design, receive, 2.9).items.length + 1);
  });
  it("drawShotFrame draws a given rig instead of the procedural scene; without one it is unchanged", async () => {
    const frame = await loadRigFrame(receive, cast, stubRaster().rasterize);
    const shot: ParsedWorkspaceShot = { shotNumber: 1, id: "s1", title: "T", framing: "wide", durationSeconds: 6, action: "a", continuity: "", soundCue: "", caption: "" };
    const timed = timeline([shot]).shots[0]!;
    const withRig = recorder(), without = recorder();
    drawShotFrame(withRig.ctx, timed, 1, { width: 1280, height: 720, captions: false, rig: frame });
    drawShotFrame(without.ctx, timed, 1, { width: 1280, height: 720, captions: false });
    expect(withRig.ops.find(([k]) => k === "set:fillStyle")?.[1]).toBe("#F3E7CF");
    expect(without.ops.find(([k]) => k === "set:fillStyle")?.[1]).not.toBe("#F3E7CF");
  });
  it("export draws the same rig frames for a bound shot and keeps audio and cancellation", async () => {
    const frame = await loadRigFrame(receive, cast, stubRaster().rasterize);
    const shots: ParsedWorkspaceShot[] = [{ shotNumber: 1, id: "s1", title: "T", framing: "wide", durationSeconds: 6, action: "a", continuity: "", soundCue: "", caption: "" }];
    const surface = recorder();
    let frames = 0;
    const encoder: EncoderFactory = async () => ({ addFrame: async () => void frames++, addAudio: async () => {}, finalize: async () => new Uint8Array([1]), cancel: async () => {} });
    const audio = { sampleRate: 48000, left: new Float32Array(48000 * 6), right: new Float32Array(48000 * 6) };
    await exportWorkspaceVideo({ shots, aspect: "16:9", captions: false, rigs: { s1: frame }, audio, signal: new AbortController().signal, encoder, surface: { canvas: {} as OffscreenCanvas, ctx: surface.ctx } });
    expect(frames).toBe(180);
    expect(surface.ops.filter(([k, v]) => k === "set:fillStyle" && v === "#F3E7CF").length).toBe(180);
  });
});

// ---- the preview stage with a fake companion ----------------------------------------------------------------------

const uuid = (d: string) => `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
const FILM = uuid("1"), PLAN = uuid("2"), SCRIPT = uuid("3"), SCENE = uuid("4"), OP = uuid("5");
const ITEMS = { character: uuid("6"), setting: uuid("7"), sheet: uuid("8"), arm: uuid("9") };
const SHA = (c: string) => c.repeat(64);
const PLAN_TEXT = "Shot 1 · 3.0\nAction: she takes the letter.\n\nShot 2 · 2.0\nAction: the room is quiet.\n";
function companion({ sceneAvailable = true } = {}) {
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  const json = (status: number, body: object) => new Response(JSON.stringify({ companion: "dyl-film-companion", ...body }), { status, headers: { "content-type": "application/json" } });
  const rev = (sha: string, pins: object[] = [], available = true) => ({ n: 1, sha256: sha, bytes: 10, createdAt: "t", available, source: { kind: "kit-import", kit: "sample-paper-room@1" }, pins });
  const library = {
    state: "ok", writable: true,
    items: [
      ...Object.entries(ITEMS).map(([role, id]) => ({ id, kind: role === "sheet" || role === "arm" ? "prop" : role, key: role, title: role, createdAt: "t", revisions: [rev(SHA("c"))] })),
      { id: SCENE, kind: "scene", key: "sample-receive-letter", title: "Sample · she takes the letter", createdAt: "t", revisions: [rev(SHA("d"), Object.entries(ITEMS).map(([role, itemId]) => ({ role, itemId, revision: 1, sha256: SHA("c") })), sceneAvailable)] },
    ],
    bindings: { [FILM]: { 1: { itemId: SCENE, revision: 1, sha256: SHA("d"), plan: { materialId: PLAN, revision: 1, sha256: SHA("a") }, script: { materialId: SCRIPT, revision: 1, sha256: SHA("b") }, operationId: OP } } },
  };
  const content: Record<string, unknown> = { [SCENE]: receive, [ITEMS.character]: character, [ITEMS.setting]: setting, [ITEMS.sheet]: sheet, [ITEMS.arm]: arm };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const p = new URL(input).pathname;
      if (init.method === "POST") posts.push({ path: p, body: JSON.parse(init.body as string) });
      if (p === "/v1/shot-plans/" + PLAN + "/revisions/1") return json(200, { text: PLAN_TEXT });
      if (p === "/v1/shot-plans") return json(200, { materials: { state: "ok", writable: true, materials: [], adoptions: {} } });
      if (p === `/v1/films/${FILM}/outputs`) return json(200, { outputs: [] });
      if (p === "/v1/film-resources") return json(200, { resources: library });
      const m = /^\/v1\/film-resources\/([0-9a-f-]+)\/revisions\/1$/.exec(p);
      if (m) return content[m[1]!] ? json(200, { content: content[m[1]!] }) : json(404, { error: "not-found" });
      if (p === `/v1/films/${FILM}/shot-scenes`) return json(409, { error: "stale" });
      return json(404, { error: "not-found" });
    }),
  );
  return { posts };
}
const stage = (extra = {}) => render(<FilmPreviewStage conn={{ endpoint: "http://127.0.0.1:47617", code: "abcde-fghij-kmnpq-rstuv" }} filmId={FILM} plan={{ materialId: PLAN, revision: 1, sha256: SHA("a"), title: "Plan" }} resources rasterize={stubRaster().rasterize} encoder={async () => ({ addFrame: async () => {}, addAudio: async () => {}, finalize: async () => new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112]), cancel: async () => {} })} {...extra} />);

describe("preview stage with accepted scenes", () => {
  it("draws a bound shot from its pinned scene, at the scene's length, and can export", async () => {
    companion();
    stage();
    await screen.findByText(/Uses the accepted scene Sample · she takes the letter · r1/);
    await screen.findByRole("button", { name: /Shot 1 · 6\.0s/ });
    expect((screen.getByRole("button", { name: "Export MP4 video" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText(/Its accepted scene sets this shot's length/)).toBeTruthy();
  });
  it("an unavailable accepted scene is shown as such, never replaced, and export waits", async () => {
    companion({ sceneAvailable: false });
    stage();
    await screen.findByText(/Export waits until every chosen scene can be drawn/);
    expect((screen.getByRole("button", { name: "Export MP4 video" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("a scene choice sends ids and the exact plan pin; a refusal is shown", async () => {
    const { posts } = companion();
    stage();
    await screen.findByText(/Uses the accepted scene/);
    fireEvent.change(screen.getByRole("combobox", { name: /Motion for this shot/ }), { target: { value: "none" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Use for this shot" })));
    expect(posts[0]!.path).toBe(`/v1/films/${FILM}/shot-scenes`);
    expect(posts[0]!.body).toMatchObject({ shotNumber: 1, scene: null, plan: { materialId: PLAN, revision: 1, sha256: SHA("a") }, expected: OP });
    await screen.findByText(/The shot's scene changed since you looked/);
  });
});
