// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { RigKit } from "../src/lib/rig-kit.mjs";
import type { Rasterize } from "../src/lib/rig-render";
import type { EncoderFactory } from "../src/lib/workspace-video";
import { FilmPreviewStage } from "../src/app/workspace/local/film-preview-stage";
import { ResourceLibraryPanel } from "../src/app/workspace/local/resource-library";
import { LocalFilms } from "../src/app/workspace/local/local-films";
import { withLanguagePreferences } from "./ui-language";

// Review regressions for accepted rig scenes: unknown library authority holds preview/export, lost answers are fenced
// and reconciled by operation id, and library changes never remount the preview. Fake companion, synthetic kit.
withLanguagePreferences("en");
const KIT = JSON.parse(readFileSync(join(__dirname, "../../../resources/rig-kits/sample-paper-room-v1.json"), "utf8")) as RigKit;
const [character, setting, sheet, arm] = KIT.resources;
const receive = KIT.scenes[0]!;
const uuid = (d: string) => `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
const FILM = uuid("1"), PLAN = uuid("2"), SCRIPT = uuid("3"), SCENE = uuid("4"), OP = uuid("5");
const ITEMS = { character: uuid("6"), setting: uuid("7"), sheet: uuid("8"), arm: uuid("9") };
const SHA = (c: string) => c.repeat(64);
const CODE = "abcde-fghij-kmnpq-rstuv";
const PLAN_TEXT = "Shot 1 · 3.0\nAction: she takes the letter.\nCaption: A letter.\n\nShot 2 · 2.0\nAction: the room is quiet.\n";
const rasterize: Rasterize = async (_s, w, h) => ({ w, h }) as unknown as CanvasImageSource;
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Op = { operationId: string; kind: "publish" | "bind" | "undo"; outcome: Record<string, unknown> };
function companion() {
  const s = {
    library: "ok" as "ok" | "corrupt" | "down",
    available: true,
    hold: null as Promise<void> | null,
    lose: null as null | "bind" | "undo" | "commit",
    binding: { itemId: SCENE, revision: 1, sha256: SHA("d"), plan: { materialId: PLAN, revision: 1, sha256: SHA("a") }, script: { materialId: SCRIPT, revision: 1, sha256: SHA("b") }, operationId: OP } as Record<string, unknown>,
    ops: {} as Record<string, Op>,
    writes: [] as { path: string; body: Record<string, unknown> }[],
    published: false,
  };
  const json = (status: number, body: object) => new Response(JSON.stringify({ companion: "dyl-film-companion", ...body }), { status, headers: { "content-type": "application/json" } });
  const rev = (sha: string, pins: object[] = [], available = true, source: object = { kind: "kit-import", kit: "sample-paper-room@1" }) => ({ n: 1, sha256: sha, bytes: 10, createdAt: "t", available, source, pins });
  const library = () => ({
    state: "ok", writable: true,
    items: [
      ...Object.entries(ITEMS).map(([role, id]) => ({ id, kind: role === "sheet" || role === "arm" ? "prop" : role, key: role, title: role, createdAt: "t", revisions: [rev(SHA("c"))] })),
      { id: SCENE, kind: "scene", key: "sample-receive-letter", title: "Sample · she takes the letter", createdAt: "t", revisions: [rev(SHA("d"), Object.entries(ITEMS).map(([role, itemId]) => ({ role, itemId, revision: 1, sha256: SHA("c") })), s.available, { kind: "chat-reply", filmId: FILM, chatId: "c".repeat(24), turnIndex: 0, responseLanguage: "en", replySha256: SHA("f"), completedAt: "t", task: "scene-data@1" })] },
    ],
    bindings: { [FILM]: { 1: s.binding } },
  });
  const content: Record<string, unknown> = { [SCENE]: receive, [ITEMS.character]: character, [ITEMS.setting]: setting, [ITEMS.sheet]: sheet, [ITEMS.arm]: arm };
  const record = (op: Op, lost: boolean) => {
    if (!s.ops[op.operationId]) s.ops[op.operationId] = op;
    if (lost) throw new TypeError("the answer was lost");
    return json(200, { operation: { ...s.ops[op.operationId], replayed: false } });
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const p = new URL(input).pathname;
      const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : null;
      if (init.method === "POST") s.writes.push({ path: p, body: body! });
      if (p === "/v1/film-companion") return json(200, { version: 1, chat: false, execution: false, materials: true, scriptContext: false, shotPlans: true, scriptTask: false, resources: true });
      if (p === "/v1/workspace") return json(200, { version: 1, workspace: { id: "ws", skillPack: { name: "p", version: "1" } }, films: [{ id: FILM, title: "Film A" }] });
      if (p === `/v1/films/${FILM}`) return json(200, { film: { id: FILM, title: "Film A", brief: "Synthetic." } });
      if (p === "/v1/script-materials") return json(200, { materials: { state: "ok", writable: true, materials: [], adoptions: {} } });
      if (p === "/v1/shot-plans") return json(200, { materials: { state: "ok", writable: true, materials: [{ id: PLAN, title: "Plan", createdAt: "t", revisions: [{ n: 1, sha256: SHA("a"), bytes: 9, createdAt: "t", available: true, source: { filmId: FILM, turnIndex: 0, responseLanguage: "en", script: { materialId: SCRIPT, revision: 1, sha256: SHA("b"), operationId: SCRIPT } } }] }], adoptions: { [FILM]: { materialId: PLAN, revision: 1, operationId: SCRIPT } } } });
      if (p === `/v1/shot-plans/${PLAN}/revisions/1`) return json(200, { text: PLAN_TEXT });
      if (p === `/v1/films/${FILM}/outputs`) return json(200, { outputs: [] });
      if (p === "/v1/film-resources") {
        if (s.hold) await s.hold;
        if (s.library === "down") throw new TypeError("down");
        return json(200, { resources: s.library === "ok" ? library() : { state: "corrupt", writable: false, problemCount: 1, items: [], bindings: {} } });
      }
      const m = /^\/v1\/film-resources\/([0-9a-f-]+)\/revisions\/1$/.exec(p);
      if (m) return json(200, { content: content[m[1]!] });
      if (p === "/v1/film-resources/kit-preview") return json(200, { preview: { candidateId: uuid("a"), title: KIT.title, source: { kind: "kit-import" }, kit: KIT, entries: [...KIT.resources, ...KIT.scenes].map((x, i) => ({ kind: i < 4 ? (x as { kind: string }).kind : "scene", key: x.key, title: x.title, sha256: SHA("e"), bytes: 10, effect: "unchanged", revision: 1 })) } });
      if (p === "/v1/film-resources/commit") {
        const lost = s.lose === "commit";
        s.lose = null;
        s.published = true;
        return record({ operationId: body!.operationId as string, kind: "publish", outcome: {} }, lost);
      }
      if (p === `/v1/films/${FILM}/shot-scenes`) {
        const id = body!.operationId as string, lost = s.lose === "bind";
        s.lose = null;
        if (!s.ops[id]) {
          if (body!.expected !== s.binding.operationId) return json(409, { error: "stale" });
          const to = body!.scene === null ? { default: true, plan: body!.plan, operationId: id } : { ...s.binding, operationId: id };
          s.ops[id] = { operationId: id, kind: "bind", outcome: { filmId: FILM, shotNumber: 1, from: s.binding, to } };
          s.binding = to;
        }
        return record(s.ops[id]!, lost);
      }
      const u = /^\/v1\/resource-operations\/([0-9a-f-]+)\/undo$/.exec(p);
      if (u) {
        const id = body!.operationId as string, lost = s.lose === "undo";
        s.lose = null;
        if (!s.ops[id]) {
          const t = s.ops[u[1]!]!;
          const to = { ...(t.outcome.from as object), operationId: id };
          s.ops[id] = { operationId: id, kind: "undo", outcome: { filmId: FILM, shotNumber: 1, from: s.binding, to } };
          s.binding = to;
        }
        return record(s.ops[id]!, lost);
      }
      const g = /^\/v1\/resource-operations\/([0-9a-f-]+)$/.exec(p);
      if (g) return s.ops[g[1]!] ? json(200, { operation: { ...s.ops[g[1]!], replayed: true } }) : json(404, { error: "operation-unknown" });
      return json(404, { error: "not-found" });
    }),
  );
  return s;
}
const encoderSpy = () => {
  const calls = { made: 0 };
  const encoder: EncoderFactory = async () => (calls.made++, { addFrame: async () => {}, addAudio: async () => {}, finalize: async () => new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112]), cancel: async () => {} });
  return { calls, encoder };
};
const stage = (encoder: EncoderFactory, extra: Record<string, unknown> = {}) => <FilmPreviewStage conn={{ endpoint: "http://127.0.0.1:47617", code: CODE }} filmId={FILM} plan={{ materialId: PLAN, revision: 1, sha256: SHA("a"), title: "Plan" }} resources rasterize={rasterize} encoder={encoder} {...extra} />;
const exportButton = () => screen.getByRole("button", { name: "Export MP4 video" }) as HTMLButtonElement;

describe("library authority holds preview and export", () => {
  it("while the library is being read: held, no encoder call; then the accepted scene is used", async () => {
    const s = companion();
    let release!: () => void;
    s.hold = new Promise((r) => (release = r));
    const { calls, encoder } = encoderSpy();
    render(stage(encoder));
    await screen.findByText(/Reading this film's accepted scenes… Preview and export wait/);
    expect(exportButton().disabled).toBe(true);
    fireEvent.click(exportButton());
    await flush();
    expect(calls.made).toBe(0);
    release();
    await screen.findByText(/Uses the accepted scene/);
    await screen.findByRole("button", { name: /Shot 1 · 6\.0s/ });
    expect(exportButton().disabled).toBe(false);
  });
  for (const failure of ["corrupt", "down"] as const) {
    it(`a ${failure} library holds everything with accepted scenes unknown, and recovers on Check again`, async () => {
      const s = companion();
      s.library = failure;
      const { calls, encoder } = encoderSpy();
      render(stage(encoder));
      await screen.findByText(/accepted scenes are unknown. Preview and export are held/);
      expect(exportButton().disabled).toBe(true);
      expect(screen.queryByRole("button", { name: /Shot 1 · 3\.0s/ })).toBeTruthy(); // the plan is still listed
      fireEvent.click(exportButton());
      await flush();
      expect(calls.made).toBe(0);
      s.library = "ok";
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await screen.findByText(/Uses the accepted scene/);
      await screen.findByRole("button", { name: /Shot 1 · 6\.0s/ });
      expect(exportButton().disabled).toBe(false);
    });
  }
  it("a refresh that reports the scene unavailable blocks it even though its frame was already loaded", async () => {
    const s = companion();
    const { encoder } = encoderSpy();
    const view = render(stage(encoder, { resourceVersion: 0 }));
    await screen.findByRole("button", { name: /Shot 1 · 6\.0s/ });
    s.available = false;
    view.rerender(stage(encoder, { resourceVersion: 1 }));
    await screen.findByText(/Export waits until every chosen scene can be drawn/);
    expect(exportButton().disabled).toBe(true);
  });
});

describe("lost answers are fenced and reconciled by operation id", () => {
  const ready = async (encoder: EncoderFactory) => {
    render(stage(encoder));
    await screen.findByText(/Uses the accepted scene/);
  };
  const chooseDefault = async () => {
    fireEvent.change(screen.getByRole("combobox", { name: /Motion for this shot/ }), { target: { value: "none" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Use for this shot" })));
  };
  it("bind: unknown fences new choices; Check reads that operation; one operation recorded", async () => {
    const s = companion();
    await ready(encoderSpy().encoder);
    s.lose = "bind";
    await chooseDefault();
    await screen.findByText(/it may have been saved. Nothing else can be changed/);
    expect((screen.getByRole("button", { name: "Use for this shot" }) as HTMLButtonElement).disabled).toBe(true);
    const id = s.writes.at(-1)!.body.operationId;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Check" })));
    await screen.findByText(/scene choice was saved/);
    await screen.findByText("Uses the drawn default.");
    expect(Object.values(s.ops).filter((o) => o.kind === "bind")).toHaveLength(1);
    expect(Object.keys(s.ops)).toEqual([id]);
  });
  it("bind: Send again repeats the exact request and the companion replays it", async () => {
    const s = companion();
    await ready(encoderSpy().encoder);
    s.lose = "bind";
    await chooseDefault();
    await screen.findByText(/it may have been saved/);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send the same request again" })));
    await screen.findByText(/scene choice was saved/);
    const binds = s.writes.filter((w) => w.path.endsWith("/shot-scenes"));
    expect(binds).toHaveLength(2);
    expect(binds[1]!.body).toEqual(binds[0]!.body);
    expect(Object.keys(s.ops)).toHaveLength(1);
  });
  it("undo: a lost answer keeps the undo's own id; Check reconciles it, not the bind", async () => {
    const s = companion();
    await ready(encoderSpy().encoder);
    await chooseDefault();
    await screen.findByText(/scene choice was saved/);
    const bindId = s.writes.at(-1)!.body.operationId;
    s.lose = "undo";
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    await screen.findByText(/it may have been saved/);
    const undo = s.writes.at(-1)!;
    expect(undo.path).toBe(`/v1/resource-operations/${bindId}/undo`);
    expect(undo.body.operationId).not.toBe(bindId);
    expect((screen.getByRole("button", { name: "Use for this shot" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Check" })));
    await screen.findByText(/Uses the accepted scene/);
    expect(Object.values(s.ops).filter((o) => o.kind === "undo").map((o) => o.operationId)).toEqual([undo.body.operationId]);
  });
  it("approval: an unknown outcome fences Discard and new previews; Check reconciles one publish", async () => {
    const s = companion();
    render(<ResourceLibraryPanel conn={{ endpoint: "http://127.0.0.1:47617", code: CODE }} rasterize={rasterize} />);
    await flush();
    await flush();
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Preview the built-in sample kit" })));
    s.lose = "commit";
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Approve and save 6 items" })));
    await screen.findByText(/it may have been saved/);
    expect((screen.getByRole("button", { name: "Discard draft" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Preview the built-in sample kit" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Check" })));
    await screen.findByText(/Approved and saved 6 items/);
    expect(Object.values(s.ops).filter((o) => o.kind === "publish")).toHaveLength(1);
  });
});

describe("library changes keep the preview's local edits", () => {
  it("approving a kit on the Resources tab does not remount the preview", async () => {
    companion();
    render(<LocalFilms />);
    fireEvent.change(screen.getByLabelText("Connection code"), { target: { value: CODE } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Connect" })));
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Open Film A" })));
    await flush();
    fireEvent.click(await screen.findByRole("tab", { name: "Preview" }));
    await screen.findByText(/Uses the accepted scene/);
    const caption = (await screen.findByRole("textbox", { name: "Shot caption" })) as HTMLInputElement;
    fireEvent.change(caption, { target: { value: "Edited locally" } });
    const stageNode = document.querySelector("[data-film-preview-stage]");
    fireEvent.click(screen.getByRole("tab", { name: "Resources" }));
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Preview the built-in sample kit" })));
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Approve and save 6 items" })));
    await screen.findByText(/Approved and saved 6 items/);
    fireEvent.click(screen.getByRole("tab", { name: "Preview" }));
    await flush();
    expect(document.querySelector("[data-film-preview-stage]")).toBe(stageNode);
    expect((screen.getByRole("textbox", { name: "Shot caption" }) as HTMLInputElement).value).toBe("Edited locally");
  });
});
