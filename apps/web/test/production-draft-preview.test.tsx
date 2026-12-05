// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createHash } from "node:crypto";
import { FilmPreviewStage } from "../src/app/workspace/local/film-preview-stage";
import { canonical, DRAFT_LIMITS, DRAFT_PALETTES, DRAFT_SETTINGS, DRAFT_STYLES, draftProblems } from "../src/lib/production-draft.mjs";
import { FILM_STYLES, PALETTE_IDS } from "../src/lib/look";
import { MAX_SHOT_SECONDS, MIN_SHOT_SECONDS } from "../src/lib/workspace-video";
import { MAX_SHOTS } from "../src/lib/plan-shots.mjs";
import type { DecodedAudio } from "../src/lib/workspace-video";
import { withLanguagePreferences } from "./ui-language";

// The Preview's production settings draft (issue #102) against a fake companion that keeps drafts like
// scripts/lib/production-drafts.mjs: conditional saves, replay by operation id, recent operations. Synthetic only.
withLanguagePreferences("en");
const uuid = (d: string) => `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
const CODE = "abcde-fghij-kmnpq-rstuv";
const ENDPOINT = "http://127.0.0.1:47617";
const WS = uuid("9");
const FILM = uuid("1");
const PLAN_ID = uuid("2");
const SCRIPT_ID = uuid("3");
const SELECTED_ID = uuid("4");
const PLAN_TEXT = "Shot 1 · 2.0\nAction: A figure waits by a window.\nFraming: wide\n\nShot 2 · 2.0\nAction: A hand opens a letter.\nFraming: close\n\nShot 3 · 1.5\nAction: The figure walks out.\nFraming: medium";
const PLAN = { materialId: PLAN_ID, revision: 1, sha256: "a".repeat(64), title: "Plan" };
const SELECTED = { materialId: SELECTED_ID, revision: 2, sha256: "c".repeat(64), title: "Selected script" };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const PATH = `/v1/films/${FILM}/production-drafts/${PLAN_ID}/1/${SELECTED_ID}/2`;

type Mode = "normal" | "lose-after-write" | "lose-before-write";
function companion() {
  const store = { file: null as null | { revision: number; sha256: string; savedAt: string; draft: unknown }, ops: [] as { operationId: string; revision: number; request: string }[], mode: "normal" as Mode, writes: 0, identityPlanSha: PLAN.sha256 };
  const posts: string[] = [];
  const json = (status: number, body: object) => new Response(JSON.stringify({ companion: "dyl-film-companion", ...body }), { status, headers: { "content-type": "application/json" } });
  const plans = { state: "ok", writable: true, materials: [{ id: PLAN_ID, title: "Plan", createdAt: "t", revisions: [{ n: 1, sha256: PLAN.sha256, bytes: 9, createdAt: "t", available: true, source: { filmId: FILM, turnIndex: 0, responseLanguage: "en", script: { materialId: SCRIPT_ID, revision: 3, sha256: "b".repeat(64), operationId: SCRIPT_ID } } }] }], adoptions: {} };
  const identity = () => ({ workspaceId: WS, filmId: FILM, plan: { materialId: PLAN_ID, revision: 1, sha256: store.identityPlanSha }, script: { materialId: SELECTED_ID, revision: 2, sha256: SELECTED.sha256 }, planSourceScript: { materialId: SCRIPT_ID, revision: 3, sha256: "b".repeat(64) }, shotCount: 3 });
  const draftState = () => ({ state: store.file ? "ok" : "absent", writable: true, identity: identity(), saved: store.file, operations: store.ops.map(({ operationId, revision }) => ({ operationId, revision })), others: 1 });
  const post = (raw: string) => {
    posts.push(raw);
    const b = JSON.parse(raw);
    const known = store.ops.find((o) => o.operationId === b.operationId);
    if (known) return known.request === raw ? json(200, { saved: { operationId: b.operationId, revision: known.revision, current: store.file!.revision, savedAt: store.file!.savedAt, replayed: true } }) : json(409, { error: "operation-conflict" });
    const cur = store.file;
    if (cur ? !b.expected || b.expected.revision !== cur.revision || b.expected.sha256 !== cur.sha256 : b.expected !== null) return json(409, { error: "stale" });
    if (draftProblems(b.draft, 3).length) return json(400, { error: "draft-invalid" });
    if (store.mode === "lose-before-write") throw new TypeError("network");
    const revision = (cur?.revision ?? 0) + 1;
    store.file = { revision, sha256: sha(canonical(b.draft)), savedAt: "2026-11-15T00:00:00.000Z", draft: b.draft };
    store.ops.push({ operationId: b.operationId, revision, request: raw });
    store.writes++;
    if (store.mode === "lose-after-write") throw new TypeError("network");
    return json(200, { saved: { operationId: b.operationId, revision, current: revision, savedAt: store.file.savedAt, replayed: false } });
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const p = new URL(input).pathname;
      if (p === "/v1/shot-plans") return json(200, { materials: plans });
      if (p === `/v1/shot-plans/${PLAN_ID}/revisions/1`) return json(200, { text: PLAN_TEXT });
      if (p.startsWith("/v1/script-materials/")) return json(200, { text: "INT. ROOM — synthetic" });
      if (p === `/v1/films/${FILM}/outputs`) return json(200, { outputs: [] });
      if (p === PATH && (init.method ?? "GET") === "GET") return json(200, { draft: draftState() });
      if (p === PATH && init.method === "POST") return post(init.body as string);
      return json(404, { error: "not-found" });
    }),
  );
  return { store, posts };
}

const decoded = (seconds: number): DecodedAudio => {
  const data = new Float32Array(Math.round(seconds * 48000)).fill(0.1);
  return { sampleRate: 48000, numberOfChannels: 1, length: data.length, duration: seconds, getChannelData: () => data };
};
const until = async (fn: () => unknown) => {
  for (let i = 0; i < 100 && !fn(); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  expect(fn()).toBeTruthy();
};
const state = () => document.querySelector("[data-draft-state]")?.getAttribute("data-draft-state");
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const voice = (body = "synthetic narration bytes") => new File([body], "voice.wav", { type: "audio/wav" });
const song = (body = "synthetic music bytes") => new File([body], "song.ogg", { type: "audio/ogg" });
const mount = (props: Partial<Parameters<typeof FilmPreviewStage>[0]> = {}) =>
  render(<FilmPreviewStage conn={{ endpoint: ENDPOINT, code: CODE }} filmId={FILM} plan={PLAN} selectedScript={SELECTED} drafts={{ workspaceId: WS }} decodeAudio={async () => decoded(2.2)} {...props} />);

beforeEach(() => {
  const ctx = new Proxy({} as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : k === "measureText" ? (s: string) => ({ width: s.length * 8 }) : k.startsWith("create") ? () => ({ addColorStop: () => {} }) : () => {}), set: (t, k: string, v) => ((t[k] = v), true) });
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

// edits on shot 2 and the mix, a narration file on shot 2 and a music track
async function edit() {
  await screen.findByText("Shot 1: A figure waits by a window");
  await until(() => state() === "absent");
  fireEvent.change(screen.getByLabelText("Aspect ratio"), { target: { value: "9:16" } });
  fireEvent.click(screen.getByLabelText("Burn-in captions"));
  fireEvent.click(button("Shot 2 · 2.0s"));
  fireEvent.click(button("Longer"));
  fireEvent.change(screen.getByLabelText("Scene setting"), { target: { value: "water" } });
  fireEvent.change(screen.getByLabelText("Shot caption"), { target: { value: "A synthetic caption" } });
  fireEvent.change(screen.getByLabelText("Narration for this shot"), { target: { files: [voice()] } });
  await screen.findByText("voice.wav · 2.2s");
  fireEvent.click(screen.getByLabelText("Fit the shot to the narration"));
  fireEvent.click(screen.getAllByLabelText("Mute")[2]!);
  fireEvent.change(screen.getByLabelText("Music track for the whole film"), { target: { files: [song()] } });
  await until(() => screen.queryByRole("button", { name: "Remove song.ogg" }));
}

describe("production settings draft", () => {
  it("keeps the shared limits and enums equal to the Preview's own", () => {
    expect([DRAFT_LIMITS.minSeconds, DRAFT_LIMITS.maxSeconds, DRAFT_LIMITS.shots]).toEqual([MIN_SHOT_SECONDS, MAX_SHOT_SECONDS, MAX_SHOTS]);
    expect([...DRAFT_STYLES]).toEqual([...FILM_STYLES]);
    expect([...DRAFT_PALETTES]).toEqual([...PALETTE_IDS]);
  });

  it("with an older companion: page-only, honestly labelled, nothing sent", async () => {
    companion();
    mount({ drafts: null });
    await screen.findByText(/This companion cannot keep production settings/);
    expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();
    expect((fetch as unknown as { mock: { calls: [string][] } }).mock.calls.some(([u]) => u.includes("production-drafts"))).toBe(false);
  });

  it("waits for the script selection before reading", async () => {
    companion();
    mount({ selectedScript: undefined });
    await screen.findByText(/Waiting for the film's script selection/);
    expect((fetch as unknown as { mock: { calls: [string][] } }).mock.calls.some(([u]) => u.includes("production-drafts"))).toBe(false);
  });

  it("saves settings only, then after a remount restores them only on Restore, with missing files held for export", async () => {
    const { store, posts } = companion();
    const view = mount();
    await edit();
    expect(screen.getByText(/Audio, image and video files are not saved/)).toBeTruthy();
    expect(screen.getByText(/the selected script Selected script r2 \(the plan was made from a different script, r3\)/)).toBeTruthy();
    expect(screen.getByText(/1 other saved setting/)).toBeTruthy();
    fireEvent.click(button("Save settings"));
    await until(() => state() === "saved");
    const sent = JSON.parse(posts[0]!);
    expect(sent.identity).toEqual({ workspaceId: WS, plan: { materialId: PLAN_ID, revision: 1, sha256: PLAN.sha256 }, script: { materialId: SELECTED_ID, revision: 2, sha256: SELECTED.sha256 } });
    expect(sent.draft).toEqual({
      aspect: "9:16",
      captions: false,
      look: { style: "cel-cartoon", palette: "auto" },
      lanes: { narration: { muted: false, gain: 1 }, music: { muted: false, gain: 0.8 }, cues: { muted: true, gain: 0.9 } },
      shots: { 2: { duration: 2.5, setting: "water", caption: "A synthetic caption", fit: true, narration: { name: "voice.wav", byteLength: 25, sha256: sha("synthetic narration bytes"), mediaType: "audio/wav" } } },
      music: { name: "song.ogg", byteLength: 21, sha256: sha("synthetic music bytes"), mediaType: "audio/ogg" },
    });
    // no media bytes, playback time, selection or export state travel
    expect(posts[0]!.length).toBeLessThan(2000);
    expect(posts[0]).not.toMatch(/synthetic narration bytes|blob:|playing|selected/);

    // reload: a fresh mount reads the draft but does not apply it
    view.unmount();
    mount();
    await until(() => state() === "dirty");
    expect((screen.getByLabelText("Aspect ratio") as HTMLSelectElement).value).toBe("16:9");
    fireEvent.click(button("Restore saved settings"));
    await until(() => state() === "saved");
    expect((screen.getByLabelText("Aspect ratio") as HTMLSelectElement).value).toBe("9:16");
    expect((screen.getByLabelText("Burn-in captions") as HTMLInputElement).checked).toBe(false);
    expect((screen.getAllByLabelText("Mute")[2] as HTMLInputElement).checked).toBe(true);
    fireEvent.click(button("Shot 2 · 2.5s"));
    expect((screen.getByLabelText("Shot caption") as HTMLInputElement).value).toBe("A synthetic caption");
    expect((screen.getByLabelText("Scene setting") as HTMLSelectElement).value).toBe("water");
    // the saved files are missing, never shown as loaded; export waits for every one of them
    expect(screen.queryByText("voice.wav · 2.2s")).toBeNull();
    expect(document.querySelector('[data-missing-slot="voice.wav"]')).toBeTruthy();
    expect(document.querySelector('[data-missing-slot="song.ogg"]')).toBeTruthy();
    expect(screen.getByText(/Export waits for 2 saved file\(s\) that are not attached: voice.wav, song.ogg/)).toBeTruthy();
    expect(button("Export MP4 video").disabled).toBe(true);

    // a different file is refused and nothing is replaced
    fireEvent.change(screen.getByLabelText("Narration for this shot"), { target: { files: [voice("other synthetic bytes!!!!")] } });
    await screen.findByText(/is not the saved file “voice.wav”/);
    expect(document.querySelector('[data-missing-slot="voice.wav"]')).toBeTruthy();
    // the same bytes (even under another name) fill the slot; fit and length are kept
    fireEvent.change(screen.getByLabelText("Narration for this shot"), { target: { files: [new File(["synthetic narration bytes"], "renamed.wav", { type: "audio/wav" })] } });
    await screen.findByText("renamed.wav · 2.2s");
    expect(document.querySelector('[data-missing-slot="voice.wav"]')).toBeNull();
    expect((screen.getByLabelText("Fit the shot to the narration") as HTMLInputElement).checked).toBe(true);
    expect(state()).toBe("saved");
    // the music slot is removed explicitly: export is free, the page now differs from the saved draft
    fireEvent.click(button("Remove missing song.ogg"));
    expect(button("Export MP4 video").disabled).toBe(false);
    expect(state()).toBe("dirty");
    expect(store.writes).toBe(1);
  });

  it("a lost answer holds Save and Restore; Check finds the operation; a resend is byte-identical and does not write twice", async () => {
    const { store, posts } = companion();
    mount();
    await edit();
    store.mode = "lose-after-write";
    fireEvent.click(button("Save settings"));
    await until(() => state() === "unknown");
    expect(button("Save settings").disabled).toBe(true);
    expect(button("Restore saved settings").disabled).toBe(true);
    store.mode = "normal";
    fireEvent.click(button("Send the same request again"));
    await until(() => state() === "saved");
    expect(posts[1]).toBe(posts[0]);
    expect(store.writes).toBe(1);
    expect(screen.getByText("Settings saved as r1.")).toBeTruthy();
  });

  it("Check after a lost request that was not recorded keeps it for an exact resend", async () => {
    const { store, posts } = companion();
    mount();
    await edit();
    store.mode = "lose-before-write";
    fireEvent.click(button("Save settings"));
    await until(() => state() === "unknown");
    fireEvent.click(button("Check"));
    await screen.findByText(/It was not recorded when asked/);
    expect(state()).toBe("unknown");
    store.mode = "normal";
    fireEvent.click(button("Send the same request again"));
    await until(() => state() === "saved");
    expect(posts[1]).toBe(posts[0]);
    expect(store.writes).toBe(1);
  });

  it("a conflicting save is refused, the edits stay, and nothing is overwritten without a new explicit Save", async () => {
    const { store } = companion();
    mount();
    await edit();
    // another client saved meanwhile
    store.file = { revision: 4, sha256: "d".repeat(64), savedAt: "2026-11-15T00:00:00.000Z", draft: { aspect: "16:9", captions: true, look: { style: "cel-cartoon", palette: "auto" }, lanes: { narration: { muted: false, gain: 1 }, music: { muted: false, gain: 0.8 }, cues: { muted: false, gain: 0.9 } }, shots: {}, music: null } };
    fireEvent.click(button("Save settings"));
    await screen.findByText(/Different settings were saved for this plan and script since you looked/);
    expect(store.writes).toBe(0);
    expect((screen.getByLabelText("Aspect ratio") as HTMLSelectElement).value).toBe("9:16");
    await until(() => state() === "dirty");
  });

  it("a companion describing another identity is not offered for Restore", async () => {
    const { store } = companion();
    store.identityPlanSha = "e".repeat(64);
    mount();
    await until(() => state() === "read-error");
    expect(button("Save settings").disabled).toBe(true);
    expect(button("Restore saved settings").disabled).toBe(true);
  });

  it("a file read that ends after Restore is not attached anywhere", async () => {
    const { store } = companion();
    store.file = { revision: 1, sha256: "f".repeat(64), savedAt: "2026-11-15T00:00:00.000Z", draft: { aspect: "16:9", captions: true, look: { style: "cel-cartoon", palette: "auto" }, lanes: { narration: { muted: false, gain: 1 }, music: { muted: false, gain: 0.8 }, cues: { muted: false, gain: 0.9 } }, shots: { 1: { caption: "Saved synthetic caption" } }, music: null } };
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    mount({ decodeAudio: async () => (await gate, decoded(1)) });
    await screen.findByText("Shot 1: A figure waits by a window");
    await until(() => state() === "dirty");
    fireEvent.change(screen.getByLabelText("Narration for this shot"), { target: { files: [voice()] } });
    await screen.findByText(/Reading attached files/);
    expect(button("Save settings").disabled).toBe(true);
    fireEvent.click(button("Restore saved settings"));
    await act(async () => release());
    await screen.findByText(/was not attached: the settings changed while it was read/);
    expect(screen.queryByText(/voice.wav ·/)).toBeNull();
    expect(state()).toBe("saved");
  });

  it("the newest choice for a slot wins over an older file whose decode ends later; other shots keep theirs", async () => {
    companion();
    const gates = new Map<string, () => void>();
    const decodeAudio = async (f: File) => {
      if (f.name === "older.wav") await new Promise<void>((r) => gates.set(f.name, r));
      return decoded(f.name === "older.wav" ? 1 : 2);
    };
    mount({ decodeAudio });
    await screen.findByText("Shot 1: A figure waits by a window");
    fireEvent.change(screen.getByLabelText("Narration for this shot"), { target: { files: [new File(["older bytes"], "older.wav", { type: "audio/wav" })] } });
    await until(() => gates.has("older.wav"));
    fireEvent.change(screen.getByLabelText("Narration for this shot"), { target: { files: [new File(["newer bytes"], "newer.wav", { type: "audio/wav" })] } });
    await screen.findByText("newer.wav · 2.0s");
    // shot 2 gets its own file meanwhile
    fireEvent.click(button("Shot 2 · 2.0s"));
    fireEvent.change(screen.getByLabelText("Narration for this shot"), { target: { files: [new File(["shot two bytes"], "two.wav", { type: "audio/wav" })] } });
    await screen.findByText("two.wav · 2.0s");
    await act(async () => gates.get("older.wav")!());
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(screen.getByText("two.wav · 2.0s")).toBeTruthy();
    fireEvent.click(button(/^Shot 1 · /));
    expect(screen.getByText("newer.wav · 2.0s")).toBeTruthy();
    expect(screen.queryByText(/older.wav/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Remove wins over a file still being read, for narration, picture and music; a stale picture URL is revoked", async () => {
    companion();
    const gates: (() => void)[] = [];
    const hold = () => new Promise<void>((r) => gates.push(r));
    const decodeAudio = async (f: File) => (f.name.startsWith("late") ? (await hold(), decoded(1)) : decoded(2));
    const loadVisual = async (f: File) => (f.name.startsWith("late") && (await hold()), { value: { kind: "image" as const, source: document.createElement("img"), width: 4, height: 4 }, name: f.name, url: `blob:${f.name}` });
    mount({ decodeAudio, loadVisual });
    await screen.findByText("Shot 1: A figure waits by a window");
    const pick = (label: string, name: string) => fireEvent.change(screen.getByLabelText(label), { target: { files: [new File([`${name} bytes`], name, { type: name.endsWith("png") ? "image/png" : "audio/wav" })] } });
    // something live in each slot, then a slow replacement, then Remove
    pick("Narration for this shot", "first.wav");
    pick("Picture or clip for this shot", "first.png");
    pick("Music track for the whole film", "first-song.wav");
    await screen.findByText("first.wav · 2.0s");
    await until(() => screen.queryByRole("button", { name: "Remove first.png" }) && screen.queryByRole("button", { name: "Remove first-song.wav" }));
    pick("Narration for this shot", "late.wav");
    pick("Picture or clip for this shot", "late.png");
    pick("Music track for the whole film", "late-song.wav");
    await until(() => gates.length === 3);
    fireEvent.click(button("Remove narration"));
    fireEvent.click(button("Remove first.png"));
    fireEvent.click(button("Remove first-song.wav"));
    await act(async () => gates.forEach((g) => g()));
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(screen.queryByText(/late.wav|first.wav ·/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove (late|first)/ })).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:late.png");
    expect(state()).toBe("absent");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a failed decode of a new choice keeps the earlier live file", async () => {
    companion();
    mount({ decodeAudio: async (f: File) => (f.name === "broken.wav" ? Promise.reject(new Error("decode")) : decoded(2)) });
    await screen.findByText("Shot 1: A figure waits by a window");
    fireEvent.change(screen.getByLabelText("Narration for this shot"), { target: { files: [new File(["good"], "good.wav", { type: "audio/wav" })] } });
    await screen.findByText("good.wav · 2.0s");
    fireEvent.change(screen.getByLabelText("Narration for this shot"), { target: { files: [new File(["bad"], "broken.wav", { type: "audio/wav" })] } });
    await screen.findByText(/“broken.wav” could not be read/);
    expect(screen.getByText("good.wav · 2.0s")).toBeTruthy();
  });

  it("refuses an attachment over the app's media limit before reading it", async () => {
    companion();
    mount();
    await screen.findByText("Shot 1: A figure waits by a window");
    const big = new File(["x"], "huge.wav", { type: "audio/wav" });
    Object.defineProperty(big, "size", { value: DRAFT_LIMITS.audioBytes + 1 });
    fireEvent.change(screen.getByLabelText("Narration for this shot"), { target: { files: [big] } });
    await screen.findByText(/“huge.wav” is empty or larger than 50 MB/);
    expect([...(screen.getByLabelText("Scene setting") as HTMLSelectElement).options].map((o) => o.value)).toEqual([...DRAFT_SETTINGS]);
  });
});
