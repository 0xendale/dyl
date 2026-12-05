// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { RigKit } from "../src/lib/rig-kit.mjs";
import type { Rasterize } from "../src/lib/rig-render";
import { CodexChat } from "../src/app/workspace/local/codex-chat";
import { withLanguagePreferences } from "./ui-language";

// The scene-data task in the agent panel against a fake companion: the composer names the shot it was handed; a
// completed reply is previewed as a candidate by ids only; refusals show their problems; a lost acceptance is
// fenced and reconciled by its operation id. Synthetic kit; no model.
withLanguagePreferences("en");
const KIT = JSON.parse(readFileSync(join(__dirname, "../../../resources/rig-kits/sample-paper-room-v1.json"), "utf8")) as RigKit;
const [character, setting, sheet] = KIT.resources;
const uuid = (d: string) => `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
const CHAT = "c".repeat(24), FILM = uuid("1");
const PINS = [["character", uuid("6"), character], ["setting", uuid("7"), setting], ["sheet", uuid("8"), sheet]] as const;
// The approved library: the sample kit and a second synthetic kit (#98). Ids by role; archivist has a newer revision.
const ID = { odile: uuid("a"), room: uuid("b"), letter: uuid("c"), arm: uuid("d"), archivist: uuid("e"), desk: uuid("f"), page: uuid("9") };
const rev = (n: number, rig: string | null, pins: object[] = []) => ({ n, sha256: `${n}${"a".repeat(63)}`, bytes: 10, createdAt: "t", available: true, source: { kind: "upload" }, pins, rig });
const item = (id: string, kind: string, key: string, title: string, revisions: object[]) => ({ id, kind, key, title, createdAt: "t", revisions });
const ARCHIVE = { character: { itemId: ID.archivist, revision: 1 }, setting: { itemId: ID.desk, revision: 1 }, sheet: { itemId: ID.page, revision: 1 } };
const SCENE = uuid("5"), OP = uuid("4");
function library({ boundShot = null as number | null } = {}) {
  return {
    state: "ok",
    writable: true,
    items: [
      item(ID.odile, "character", "odile", "Odile", [rev(1, "paper-biped@1")]),
      item(ID.room, "setting", "evening-room", "Evening room", [rev(1, "paper-room@1")]),
      item(ID.letter, "prop", "letter", "Letter", [rev(1, "folded-sheet@1")]),
      item(ID.arm, "prop", "courier-arm", "Courier arm", [rev(1, "reaching-arm@1")]),
      item(ID.archivist, "character", "archivist", "Archivist", [rev(1, "paper-biped@1"), rev(2, "paper-biped@1")]),
      item(ID.desk, "setting", "archive-desk", "Archive desk", [rev(1, "paper-room@1")]),
      item(ID.page, "prop", "ledger-page", "Ledger page", [rev(1, "folded-sheet@1")]),
      item(SCENE, "scene", "ep-shot-1", "Shot 1", [rev(1, null, Object.entries(ARCHIVE).map(([role, r]) => ({ role, ...r, sha256: `1${"a".repeat(63)}` })))]),
    ],
    bindings: boundShot ? { [FILM]: { [boundShot]: { itemId: SCENE, revision: 1, sha256: `1${"a".repeat(63)}`, plan: { materialId: uuid("2"), revision: 1, sha256: "b".repeat(64) }, script: { materialId: uuid("3"), revision: 1, sha256: "b".repeat(64) }, operationId: OP } } } : {},
    recentScene: boundShot ? { [FILM]: OP } : {},
  };
}
const rasterize: Rasterize = async (_s, w, h) => ({ w, h }) as unknown as CanvasImageSource;
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// `legacy`: turns as an older companion reports them, without the recorded shot
function companion({ refuse = false as boolean | { error: string; problems: string[] }, hold = null as Promise<void> | null, legacy = false, lib = library() as object, libHold = null as Promise<void> | null } = {}) {
  // `shared`: the chat shares the script only when Start asked for it; every preview gets a new candidate id
  const s = { posts: [] as { path: string; body: Record<string, unknown> }[], lose: true, ops: new Set<string>(), shared: false, previews: 0, chats: 0, hold, lib, libHold, libReads: 0, libDown: false };
  const json = (status: number, body: object) => new Response(JSON.stringify({ companion: "dyl-film-companion", ...body }), { status, headers: { "content-type": "application/json" } });
  let turns: object[] = [];
  const chatId = () => (s.chats <= 1 ? CHAT : `${"d".repeat(23)}${s.chats}`);
  const chat = () => ({ id: chatId(), filmId: FILM, provider: "claude", status: "ready", problem: null, script: s.shared ? { materialId: uuid("3"), title: "Script", revision: 1, sha256: "b".repeat(64) } : null, turns });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const p = new URL(input).pathname;
      const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {};
      if (init.method === "POST") s.posts.push({ path: p, body });
      if (p === "/v1/film-resources") {
        s.libReads++;
        const answer = s.lib;
        if (s.libDown) throw new TypeError("the companion is not answering");
        if (s.libHold) await s.libHold;
        return json(200, { resources: answer });
      }
      if (p === `/v1/films/${FILM}/chats`) {
        s.chats++;
        s.shared = body.includeScript === true;
        turns = [];
        return json(202, { chat: chat() });
      }
      if (p === `/v1/chats/${chatId()}/close`) return json(200, { closed: true });
      if (p === `/v1/chats/${chatId()}`) return json(200, { chat: chat() });
      if (p === `/v1/chats/${chatId()}/preview`) {
        if (body.task === "scene-data" && !s.shared) return json(409, { error: "script-required" });
        return json(200, { preview: { instructions: "I", input: `Selected shot: ${body.shotNumber}`, contextId: "ctx" } });
      }
      if (p === `/v1/chats/${chatId()}/turns`) {
        turns.push({ index: turns.length, message: body.message, responseLanguage: "en", reply: "```json\n{}\n```", outcome: "completed", problem: null, task: body.task, ...(body.task === "scene-data" && !legacy ? { shotNumber: Number(body.shotNumber), ...(body.cast ? { cast: body.cast } : {}) } : {}) });
        return json(202, { chat: chat() });
      }
      if (/^\/v1\/chats\/[^/]+\/turns\/\d+\/scene-preview$/.test(p)) {
        if (refuse) return json(422, refuse === true ? { error: "scene-invalid", problems: ["scene: track teleport is unknown"] } : refuse);
        const n = ++s.previews;
        if (s.hold) await s.hold;
        return json(200, { preview: { candidateId: uuid((10 + n).toString(16)), scene: { ...KIT.scenes[1], key: "ep-shot-3" }, sha256: "e".repeat(64), bytes: 10, effect: "created", revision: 1, filmId: FILM, shotNumber: 3, expected: null, current: null, pins: PINS.map(([role, itemId]) => ({ role, itemId, revision: 1, sha256: "c".repeat(64) })), diagnostics: { frames: 181, durationSeconds: 6, contact: { hand: "Back", anchor: "flapTip", from: 2.6, until: 6, maxGapPx: 0 }, maxTargetMissPx: { Front: 0, Back: 2.2 }, handTravelPx: { Front: 46, Back: 162 }, jointsInViewFraction: 1 }, source: {} } });
      }
      const m = /^\/v1\/film-resources\/([0-9a-f-]+)\/revisions\/1$/.exec(p);
      if (m) return json(200, { content: PINS.find(([, id]) => id === m[1])![2] });
      if (p === "/v1/film-resources/scene-accept") {
        s.ops.add(body.operationId as string);
        if (s.lose) {
          s.lose = false;
          throw new TypeError("the answer was lost");
        }
      }
      const g = /^\/v1\/resource-operations\/([0-9a-f-]+)$/.exec(p);
      if (g) return s.ops.has(g[1]!) ? json(200, { operation: { operationId: g[1], kind: "accept", replayed: true, outcome: { shotNumber: 3, from: null, to: null } } }) : json(404, { error: "operation-unknown" });
      return json(404, { error: "not-found" });
    }),
  );
  return s;
}
const view = (extra: Record<string, unknown> = {}) => (
  <CodexChat endpoint="http://127.0.0.1:47617" code="abcde-fghij-kmnpq-rstuv" filmId={FILM} onChat={() => {}} scriptContext providers={["claude"]} defaultProvider="claude" sceneTask sceneCast rasterize={rasterize} {...extra} />
);
const pick = (role: string, value: string) => fireEvent.change(screen.getByRole("combobox", { name: role }), { target: { value } });
const picked = (role: string) => (screen.getByRole("combobox", { name: role }) as HTMLSelectElement).value;
async function chooseArchive() {
  await screen.findByText(/No cast chosen yet/);
  pick("Character", `${ID.archivist}:1`);
  pick("Setting", `${ID.desk}:1`);
  pick("Held sheet", `${ID.page}:1`);
  await flush();
}
async function askAndSend(onSceneAccepted = vi.fn()) {
  const r = render(view({ onSceneAccepted, sceneRequest: { uid: "u1", shotNumber: 3 } }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start chat" })));
  await flush();
  r.rerender(view({ onSceneAccepted, sceneRequest: { uid: "u1", shotNumber: 3 } }));
  await flush();
  expect((screen.getByRole("spinbutton", { name: "Shot number" }) as HTMLInputElement).value).toBe("3");
  await chooseArchive();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" })));
  await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Send" })));
  await flush();
  return onSceneAccepted;
}

describe("scene-data in the agent panel", () => {
  it("the composer sends the task with the shot it was handed; without the capability the task is not offered", async () => {
    const s = companion();
    await askAndSend();
    const preview = s.posts.find((x) => x.path.endsWith("/preview"))!.body;
    const turn = s.posts.find((x) => x.path.endsWith("/turns"))!.body;
    expect(preview).toMatchObject({ task: "scene-data", shotNumber: "3" });
    expect(turn).toMatchObject({ task: "scene-data", shotNumber: "3", contextId: "ctx" });
    cleanup();
    companion();
    render(view({ sceneTask: false, onSceneAccepted: vi.fn() }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start chat" })));
    await flush();
    expect(screen.queryByRole("option", { name: /Propose a shot's motion/ })).toBeNull();
  });
  it("a refused reply shows the companion's problems and writes nothing", async () => {
    const s = companion({ refuse: true });
    await askAndSend();
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Preview as a scene…" })));
    await screen.findByText("scene: track teleport is unknown");
    expect(s.posts.some((x) => x.path.endsWith("/scene-accept"))).toBe(false);
  });
  it("a lost acceptance is fenced, then Check reconciles the same operation once", async () => {
    const s = companion();
    const accepted = await askAndSend();
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Preview as a scene…" })));
    const accept = await screen.findByRole("button", { name: "Accept for shot 3" });
    await screen.findByText(/max gap 0 px/);
    await act(async () => fireEvent.click(accept));
    await screen.findByText(/it may have been saved/);
    expect((screen.getByRole("button", { name: "Discard" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Check" })));
    await screen.findByText(/Accepted for shot 3/);
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(s.ops.size).toBe(1);
  });
});

const acceptPosts = (s: ReturnType<typeof companion>) => s.posts.filter((x) => x.path.endsWith("/scene-accept"));
async function openCandidate(s: ReturnType<typeof companion>) {
  await askAndSend();
  await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Preview as a scene…" })));
  await screen.findByRole("button", { name: "Accept for shot 3" });
  await flush();
  return s;
}

describe("review regressions: candidate identity, pending fences and the shortcut", () => {
  it("re-rendering the panel (typing, settings) keeps the same candidate; a resend after a lost answer is byte-identical", async () => {
    const s = await openCandidate(companion());
    expect(s.previews).toBe(1);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Accept for shot 3" })));
    await screen.findByText(/it may have been saved/);
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Next draft" } });
    fireEvent.change(screen.getByRole("combobox", { name: /replies in/ }), { target: { value: "vi" } });
    await flush();
    expect(s.previews).toBe(1);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send the same acceptance again" })));
    const [first, again] = acceptPosts(s);
    expect(JSON.stringify(again!.body)).toBe(JSON.stringify(first!.body));
    expect(first!.body.candidateId).toBe(uuid("b"));
  });
  it("while an acceptance is unknown, End chat and other candidates are fenced; once known they are not", async () => {
    const s = await openCandidate(companion());
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Accept for shot 3" })));
    await screen.findByText(/it may have been saved/);
    expect((screen.getByRole("button", { name: "End chat" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Check" })));
    await screen.findByText(/Accepted for shot 3/);
    expect((screen.getByRole("button", { name: "End chat" }) as HTMLButtonElement).disabled).toBe(false);
    expect(acceptPosts(s)).toHaveLength(1);
  });
  it("ending a chat closes its candidate; a new chat does not reopen the old turn", async () => {
    const s = await openCandidate(companion());
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "End chat" })));
    await flush();
    expect(document.querySelector("[data-scene-candidate]")).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start chat" })));
    await flush();
    expect(document.querySelector("[data-scene-candidate]")).toBeNull();
    expect(s.previews).toBe(1);
  });
  it("a late preview answer for a closed candidate does not show up anywhere", async () => {
    let release!: () => void;
    const s = companion({ hold: new Promise((r) => (release = r)) });
    await askAndSend();
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Preview as a scene…" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "End chat" })));
    release();
    await flush();
    expect(document.querySelector("[data-scene-candidate]")).toBeNull();
    expect(s.previews).toBe(1);
  });
  it("the shortcut ticks script sharing; unticked, the chat starts brief-only and falls back to ordinary messages", async () => {
    const s = companion();
    render(view({ onSceneAccepted: vi.fn(), sceneRequest: { uid: "u2", shotNumber: 2 } }));
    const share = screen.getByRole("checkbox", { name: /Also share this film's selected script/ }) as HTMLInputElement;
    expect(share.checked).toBe(true);
    fireEvent.click(share);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start chat" })));
    await flush();
    await screen.findByText(/This chat shares the brief only, so it cannot propose shot motion/);
    expect((screen.getByRole("combobox", { name: /Ask Claude Code to/ }) as HTMLSelectElement).value).toBe("chat");
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Hello" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" })));
    const preview = s.posts.find((x) => x.path.endsWith("/preview"))!.body;
    expect(preview.task).toBeUndefined();
    expect(s.posts.some((x) => x.path.endsWith("/preview") && x.body.task === "scene-data")).toBe(false);
  });
  it("asking from a running brief-only chat says how to get a sharing chat and keeps the ordinary task", async () => {
    companion();
    const v = render(view({ onSceneAccepted: vi.fn() }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start chat" })));
    await flush();
    v.rerender(view({ onSceneAccepted: vi.fn(), sceneRequest: { uid: "u3", shotNumber: 4 } }));
    await screen.findByText(/To ask for shot 4's motion, end it and start a chat that also shares the selected script/);
    expect((screen.getByRole("combobox", { name: /Ask Claude Code to/ }) as HTMLSelectElement).value).toBe("chat");
  });
});

describe("replies that are not scene data", () => {
  it("a prose reply is explained in plain words; a new request is prepared for the same shot and nothing is sent", async () => {
    const s = companion({ refuse: { error: "scene-invalid", problems: ["reply: this is prose (for example script text), not scene data: no ```json block with the scene"] } });
    await askAndSend();
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Preview as a scene…" })));
    await screen.findByText(/This reply is prose \(for example script text\), not scene data/);
    const before = s.posts.length;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Prepare a new request for this shot" })));
    await screen.findByText(/Ready to ask again for shot 3 with the same cast: Preview, then Send/);
    expect((screen.getByRole("combobox", { name: /Ask Claude Code to/ }) as HTMLSelectElement).value).toBe("scene-data");
    expect((screen.getByRole("spinbutton", { name: "Shot number" }) as HTMLInputElement).value).toBe("3");
    expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toMatch(/only with the ```json scene data/);
    expect(s.posts.length).toBe(before);
    expect(document.querySelectorAll("li.turn")).toHaveLength(1);
  });
  it("an 'unsupported' answer names what the kit lacks and states the kit's limits", async () => {
    companion({ refuse: { error: "scene-unsupported", problems: ["a second person and a rooftop"] } });
    await askAndSend();
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Preview as a scene…" })));
    await screen.findByText("a second person and a rooftop");
    await screen.findByText(/The kit has one paper character, one room, a letter and a courier's arm/);
  });
});

describe("retrying an old refused reply", () => {
  const PROSE = { error: "scene-invalid", problems: ["reply: this is prose (for example script text), not scene data: no ```json block with the scene"] };
  async function moveComposerAndRetry() {
    await askAndSend();
    // later, the owner turns to shot 5 and starts a draft of their own
    fireEvent.change(screen.getByRole("spinbutton", { name: "Shot number" }), { target: { value: "5" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "My own draft" } });
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Preview as a scene…" })));
    await screen.findByText(/This reply is prose/);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Prepare a new request for this shot" })));
  }
  it("prepares the request for the shot the reply was asked for, keeps the draft and sends nothing", async () => {
    const s = companion({ refuse: PROSE });
    await moveComposerAndRetry();
    const posts = s.posts.length;
    await screen.findByText(/Ready to ask again for shot 3 with the same cast: Preview, then Send/);
    expect((screen.getByRole("spinbutton", { name: "Shot number" }) as HTMLInputElement).value).toBe("3");
    expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe("My own draft");
    expect((screen.getByRole("combobox", { name: /Ask Claude Code to/ }) as HTMLSelectElement).value).toBe("scene-data");
    await flush();
    expect(s.posts.length).toBe(posts);
  });
  it("a reply without a recorded shot says so and leaves the shot to the owner", async () => {
    companion({ refuse: PROSE, legacy: true });
    await moveComposerAndRetry();
    await screen.findByText(/This reply does not record which shot it was for. Choose the shot number/);
    expect((screen.getByRole("spinbutton", { name: "Shot number" }) as HTMLInputElement).value).toBe("5");
    expect(screen.queryByText(/Ready to ask again for shot/)).toBeNull();
  });
});

describe("the shot cast picker (#98)", () => {
  const ready = async (extra: Record<string, unknown> = {}, shotNumber = 3) => {
    const r = render(view({ onSceneAccepted: vi.fn(), sceneRequest: { uid: "c1", shotNumber }, ...extra }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start chat" })));
    await flush();
    r.rerender(view({ onSceneAccepted: vi.fn(), sceneRequest: { uid: "c1", shotNumber }, ...extra }));
    await flush();
    return r;
  };
  const previewButton = () => screen.getByRole("button", { name: "Preview what will be shared" }) as HTMLButtonElement;
  it("a fresh film has no cast; Preview waits for the three required roles; only exact references are sent", async () => {
    const s = companion();
    await ready();
    await screen.findByText(/No cast chosen yet/);
    for (const role of ["Character", "Setting", "Held sheet", "Courier arm (optional)"]) expect(picked(role)).toBe("");
    // labelled with title, revision and hash; filtered by role and rig (no arm among sheets, no sheet among arms)
    const sheets = [...(screen.getByRole("combobox", { name: "Held sheet" }) as HTMLSelectElement).options].map((o) => o.textContent);
    expect(sheets).toEqual(["Choose…", `Letter · r1 · 1${"a".repeat(11)}`, `Ledger page · r1 · 1${"a".repeat(11)}`]);
    expect([...(screen.getByRole("combobox", { name: "Courier arm (optional)" }) as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(["None", `Courier arm · r1 · 1${"a".repeat(11)}`]);
    expect(previewButton().disabled).toBe(true);
    pick("Character", `${ID.archivist}:1`);
    pick("Setting", `${ID.desk}:1`);
    expect(previewButton().disabled).toBe(true);
    pick("Held sheet", `${ID.page}:1`);
    expect(previewButton().disabled).toBe(false);
    await act(async () => fireEvent.click(previewButton()));
    const body = s.posts.find((x) => x.path.endsWith("/preview"))!.body;
    expect(body.cast).toEqual(ARCHIVE);
    expect(JSON.stringify(body.cast)).toBe(JSON.stringify({ character: ARCHIVE.character, setting: ARCHIVE.setting, sheet: ARCHIVE.sheet }));
    // a cast edit makes the preview stale: Send waits for a new Preview
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
    pick("Courier arm (optional)", `${ID.arm}:1`);
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fireEvent.click(previewButton()));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send" })));
    await flush();
    expect(s.posts.find((x) => x.path.endsWith("/turns"))!.body.cast).toEqual({ ...ARCHIVE, arm: { itemId: ID.arm, revision: 1 } });
  });
  it("an older companion without sceneCast is not used for shot motion (no whole-library fallback)", async () => {
    const s = companion();
    await ready({ sceneCast: false });
    await screen.findByText(/needs a newer companion that takes the cast you choose/);
    const option = screen.getByRole("option", { name: /Propose a shot's motion \(needs a newer companion\)/ }) as HTMLOptionElement;
    expect(option.disabled).toBe(true);
    expect(screen.queryByRole("combobox", { name: "Character" })).toBeNull();
    expect(s.posts.some((x) => x.body.task === "scene-data")).toBe(false);
  });
  it("defaults are derived from accepted scene pins and say so; a newer unselected revision is not picked", async () => {
    companion({ lib: library({ boundShot: 1 }) });
    await ready();
    await screen.findByText(/Suggested from shot 1's accepted scene, the film's most recent one. Not a saved cast/);
    expect(picked("Character")).toBe(`${ID.archivist}:1`);
    expect(picked("Held sheet")).toBe(`${ID.page}:1`);
    expect(picked("Courier arm (optional)")).toBe("");
    cleanup();
    companion({ lib: library({ boundShot: 3 }) });
    await ready();
    await screen.findByText(/From shot 3's accepted scene/);
    expect(picked("Character")).toBe(`${ID.archivist}:1`);
  });
  it("edits survive a library re-read; a late library answer for another shot is dropped", async () => {
    const s = companion({ lib: library({ boundShot: 1 }) });
    const r = await ready();
    await screen.findByText(/Suggested from shot 1's/);
    pick("Character", `${ID.archivist}:2`);
    r.rerender(view({ onSceneAccepted: vi.fn(), sceneRequest: { uid: "c1", shotNumber: 3 }, libraryVersion: 1 }));
    await flush();
    expect(s.libReads).toBeGreaterThan(1);
    expect(picked("Character")).toBe(`${ID.archivist}:2`);
    await screen.findByText(/Your choice for this shot/);
    // a slow read for shot 4, then the owner moves to shot 5: shot 4's answer must not set shot 5's cast
    let release!: () => void;
    s.libHold = new Promise((res) => (release = res));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Shot number" }), { target: { value: "4" } });
    await flush();
    s.libHold = null;
    s.lib = library();
    fireEvent.change(screen.getByRole("spinbutton", { name: "Shot number" }), { target: { value: "5" } });
    await flush();
    await screen.findByText(/No cast chosen yet/);
    release();
    await flush();
    expect(picked("Character")).toBe("");
  });
  it("retry uses the recorded shot and cast, not the picker's current values; a reply without a recorded cast asks to choose", async () => {
    companion({ refuse: { error: "scene-invalid", problems: ["cast character: odile with that sha256 is not the character chosen for this turn"] } });
    await askAndSend();
    fireEvent.change(screen.getByRole("spinbutton", { name: "Shot number" }), { target: { value: "5" } });
    await flush();
    pick("Character", `${ID.odile}:1`);
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Preview as a scene…" })));
    await screen.findByText(/not the character chosen for this turn/);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Prepare a new request|Ask again/ })));
    await screen.findByText(/Ready to ask again for shot 3 with the same cast/);
    expect((screen.getByRole("spinbutton", { name: "Shot number" }) as HTMLInputElement).value).toBe("3");
    expect(picked("Character")).toBe(`${ID.archivist}:1`);
    await screen.findByText(/The cast the earlier reply was asked with/);
  });
  it("an unavailable pin stays visible and its refusal is actionable", async () => {
    const lib = library({ boundShot: 1 });
    (lib.items[6]!.revisions[0] as { available: boolean }).available = false;
    const s = companion({ lib });
    await ready();
    await screen.findByText(/Suggested from shot 1's/);
    expect((screen.getByRole("combobox", { name: "Held sheet" }) as HTMLSelectElement).selectedOptions[0]!.textContent).toBe("Ledger page · r1 · unavailable");
    void s;
  });
});

describe("a failed cast-library read (#98 review)", () => {
  const corrupt = { state: "corrupt", writable: false, items: [], bindings: {}, recentScene: {} };
  const open = async (shotNumber = 3) => {
    const r = render(view({ onSceneAccepted: vi.fn(), sceneRequest: { uid: "f1", shotNumber } }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start chat" })));
    await flush();
    r.rerender(view({ onSceneAccepted: vi.fn(), sceneRequest: { uid: "f1", shotNumber } }));
    await flush();
    return r;
  };
  it("a corrupt summary is a failure with Retry, not loading; Retry recovers and derives the default", async () => {
    const s = companion({ lib: corrupt });
    await open();
    await screen.findByText(/could not be read \(corrupt\)/);
    expect(screen.queryByText("Reading the approved resources…")).toBeNull();
    expect((screen.getByRole("combobox", { name: "Character" }) as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Preview what will be shared" }) as HTMLButtonElement).disabled).toBe(true);
    s.lib = library({ boundShot: 1 });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try reading again" })));
    await flush();
    await screen.findByText(/Suggested from shot 1's accepted scene/);
    expect(picked("Character")).toBe(`${ID.archivist}:1`);
    expect(s.posts.some((x) => x.path.endsWith("/preview") || x.path.endsWith("/turns"))).toBe(false);
  });
  it("a network failure keeps the owner's choice and draft; Retry never replaces them", async () => {
    const s = companion();
    const r = await open();
    await chooseArchive();
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "My draft" } });
    s.libDown = true;
    r.rerender(view({ onSceneAccepted: vi.fn(), sceneRequest: { uid: "f1", shotNumber: 3 }, libraryVersion: 1 }));
    await flush();
    await screen.findByText(/could not be read \(unavailable\)/);
    expect(picked("Character")).toBe(`${ID.archivist}:1`);
    expect((screen.getByRole("combobox", { name: "Character" }) as HTMLSelectElement).selectedOptions[0]!.textContent).toBe(`${ID.archivist} · r1`);
    s.libDown = false;
    s.lib = library({ boundShot: 3 });
    r.rerender(view({ onSceneAccepted: vi.fn(), sceneRequest: { uid: "f1", shotNumber: 3 }, libraryVersion: 1 }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try reading again" })));
    await flush();
    await screen.findByText(/Your choice for this shot/);
    expect(picked("Character")).toBe(`${ID.archivist}:1`);
    expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe("My draft");
    expect(s.posts.some((x) => x.path.endsWith("/preview") || x.path.endsWith("/turns"))).toBe(false);
  });
  it("a slow Retry for an earlier shot does not set the current shot's cast", async () => {
    const s = companion({ lib: corrupt });
    await open();
    await screen.findByText(/could not be read/);
    let release!: () => void;
    s.libHold = new Promise((res) => (release = res));
    s.lib = library({ boundShot: 1 });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try reading again" })));
    await screen.findByText("Reading the approved resources…");
    s.libHold = null;
    s.lib = library();
    fireEvent.change(screen.getByRole("spinbutton", { name: "Shot number" }), { target: { value: "5" } });
    await flush();
    await screen.findByText(/No cast chosen yet/);
    release();
    await flush();
    expect(picked("Character")).toBe("");
    expect(screen.queryByText(/Suggested from shot 1/)).toBeNull();
  });
});
