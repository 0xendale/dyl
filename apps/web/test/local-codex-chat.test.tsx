// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LocalFilms } from "../src/app/workspace/local/local-films";
import { withLanguagePreferences } from "./ui-language";

// Issue #79: text chat about an opened local film, against a fake film companion behind fetch. No Codex runs.
withLanguagePreferences("en");
const CODE = "abcde-fghij-kmnpq-rstuv";
const CHAT = "chat_abcdefghijklmnopqrst";
const INSTRUCTIONS = "FIXED INSTRUCTIONS";
type Call = { path: string; method: string; auth: string | null; body: Record<string, string> | null };
type Turn = { index: number; message: string; responseLanguage: string; reply: string; outcome: string; problem: string | null };

// `script` decides what reading the chat answers next; by default a sent turn completes on the next read.
function companion({ chat = true, materials = true, scriptContext = true, shotPlans = true, start = "ready", afterStop = "interrupted", lostTurn = false, turnError, hold, providers }: { chat?: boolean; materials?: boolean; scriptContext?: boolean; shotPlans?: boolean; start?: string; afterStop?: "interrupted" | "unknown"; lostTurn?: boolean; turnError?: string; hold?: (c: Call) => boolean; providers?: string[] } = {}) {
  const calls: Call[] = [];
  const held: (() => void)[] = [];
  const films = [
    { id: "f1", title: "First", brief: "Bà kể chuyện." },
    { id: "f2", title: "Second", brief: "Other" },
  ];
  let state = { id: CHAT, filmId: "f1", status: "starting", problem: null as string | null, turns: [] as Turn[], provider: undefined as string | undefined };
  const json = (status: number, body: object) => new Response(JSON.stringify({ companion: "dyl-film-companion", ...body }), { status, headers: { "content-type": "application/json" } });
  const respond = (c: Call) => {
    // without `providers`: an older companion, which chats with Codex and names no provider
    if (c.path === "/v1/film-companion") return json(200, { version: 1, chat, materials, scriptContext, shotPlans, execution: false, ...(providers ? { providers, defaultProvider: providers[0] ?? null } : {}) });
    if (c.auth !== `Bearer ${CODE}`) return json(401, { error: "unauthorized" });
    if (c.path === "/v1/workspace") return json(200, { version: 1, workspace: { id: "ws-1", skillPack: { name: "p", version: "1" } }, films: films.map(({ id, title }) => ({ id, title })) });
    const film = /^\/v1\/films\/([^/]+)$/.exec(c.path);
    if (film) return json(200, { film: films.find((f) => f.id === film[1]) });
    const chats = /^\/v1\/films\/([^/]+)\/chats$/.exec(c.path);
    if (chats) {
      state = { id: CHAT, filmId: chats[1]!, status: "starting", problem: null, turns: [], provider: providers ? (c.body?.provider ?? providers[0]) : undefined };
      return json(202, { chat: state });
    }
    const m = /^\/v1\/chats\/([^/]+)(?:\/(\w+))?$/.exec(c.path);
    if (!m || m[1] !== CHAT) return json(404, { error: "chat-not-found" });
    const last = state.turns.at(-1);
    switch (m[2]) {
      case undefined:
        if (state.status === "starting") state = start === "ready" ? { ...state, status: "ready" } : { ...state, status: "ended", problem: start };
        else if (state.status === "running" && last) state = { ...state, status: "ready", turns: [...state.turns.slice(0, -1), { ...last, reply: "Gợi ý: mở bằng mưa.", outcome: "completed" }] };
        else if (state.status === "stopping" && last) state = afterStop === "interrupted" ? { ...state, status: "ready", turns: [...state.turns.slice(0, -1), { ...last, outcome: "interrupted" }] } : { ...state, status: "ended", problem: "unknown", turns: [...state.turns.slice(0, -1), { ...last, outcome: "unknown", problem: "unknown" }] };
        return json(200, { chat: state });
      case "preview":
        return json(200, { preview: { instructions: INSTRUCTIONS, input: `BRIEF\nReply in ${c.body!.responseLanguage}.\n\n${c.body!.message}`, contextId: `ctx:${c.body!.responseLanguage}:${c.body!.message}` } });
      case "turns":
        if (turnError) return json(409, { error: turnError });
        state = { ...state, status: "running", turns: [...state.turns, { index: state.turns.length, message: c.body!.message!, responseLanguage: c.body!.responseLanguage!, reply: "", outcome: "running", problem: null }] };
        if (lostTurn) throw new TypeError("network lost");
        return json(202, { chat: state });
      case "stop":
        state = { ...state, status: "stopping", turns: last ? [...state.turns.slice(0, -1), { ...last, outcome: "stopping" }] : [] };
        return json(202, { chat: state });
      case "close":
        state = { ...state, id: "gone" };
        return json(200, { closed: true });
    }
    return json(404, { error: "not-found" });
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const c: Call = { path: new URL(input).pathname, method: init.method ?? "GET", auth: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(init.body as string) : null };
      calls.push(c);
      const reply = respond(c);
      if (hold?.(c)) await new Promise<void>((r) => held.push(r));
      return reply;
    }),
  );
  return { calls, release: () => held.shift()?.() };
}
const settle = () => act(async () => {});
const poll = () => act(() => new Promise((r) => setTimeout(r, 750)));
async function openFilm(title = "First") {
  render(<LocalFilms />);
  fireEvent.change(screen.getByLabelText("Connection code"), { target: { value: CODE } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: `Open ${title}` }));
  await settle();
  // The agent is mounted beside the film's work surface; the chat needs no tab switch any more.
  await settle();
}
async function startChat() {
  fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
  await settle();
  await poll();
}
const chatStatus = () => document.querySelector("[data-chat-status]")?.getAttribute("data-chat-status");
const type = (text: string) => fireEvent.change(screen.getByLabelText("Message"), { target: { value: text } });
// the chat's own reply-language radios (the page language toggle has radios too)
const repliesTo = (l: "en" | "vi") => {
  const select = screen.getByRole("combobox", { name: /Codex replies in|Codex trả lời bằng/ });
  fireEvent.change(select, { target: { value: l } });
};
const reply = (): HTMLSelectElement | null =>
  screen.queryByRole("combobox", { name: /Codex replies in|Codex trả lời bằng/ });
const send = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("film chat", () => {
  it("circles the film-room tabs with arrows and honours Home/End, focus travelling with the selection", async () => {
    companion({ chat: true });
    await openFilm("Second");
    const selected = () => screen.getByRole("tab", { selected: true }).textContent!.trim();
    const selectedTab = () => screen.getByRole("tab", { selected: true });
    const focused = () => document.activeElement!.textContent!.trim();
    // the film opens on the central Brief; the arrows walk Brief → Script → Shot plan → Preview and wrap.
    expect(selected()).toBe("Brief");
    fireEvent.keyDown(selectedTab(), { key: "ArrowRight" });
    await act(async () => {});
    await act(async () => {});
    expect(selected()).toBe("Script");
    expect(focused()).toBe("Script");
    fireEvent.keyDown(selectedTab(), { key: "ArrowRight" });
    await act(async () => {});
    expect(selected()).toBe("Shot plan");
    // Home returns to the first tab and End jumps to the last; focus travels with the selection both ways.
    fireEvent.keyDown(selectedTab(), { key: "Home" });
    await act(async () => {});
    expect(selected()).toBe("Brief");
    expect(focused()).toBe("Brief");
    fireEvent.keyDown(selectedTab(), { key: "End" });
    await act(async () => {});
    expect(selected()).toBe("Preview");
    expect(focused()).toBe("Preview");
  });

  it("is offered only when the companion turned it on", async () => {
    const { calls } = companion({ chat: false });
    await openFilm();
    expect(screen.queryByRole("button", { name: "Start chat" })).toBeNull();
    expect(screen.getByText(/Film chat is off/)).toBeTruthy();
    expect(calls.some((c) => c.path.includes("/chats"))).toBe(false);
  });

  it("an older companion without chat says what the connection can do and that an update brings saved shot plans", async () => {
    companion({ chat: false, scriptContext: false, shotPlans: false });
    await openFilm();
    const next = document.querySelector("[data-next-step]")!;
    expect(next.textContent).toContain("Connected for films, scripts.");
    expect(next.textContent).toContain("offers shot plans only with chat. Update Draw Your Life");
    expect(screen.queryByRole("tab", { name: "Shot plan" })).toBeNull();
    expect(document.querySelector(".preview-stage")?.textContent).toContain("this companion offers none");
    expect(document.querySelector(".preview-stage")?.textContent).not.toContain("Shot plan tab");
    // reconnecting shows the same truthful state, and nothing was asked of a chat
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(document.querySelector("[data-next-step]")).toBeNull();
    fireEvent.change(screen.getByLabelText("Connection code"), { target: { value: CODE } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await settle();
    expect(document.querySelector("[data-next-step]")?.textContent).toContain("only with chat");
  });

  it("with chat and shot plans, shows no extra next-step note", async () => {
    companion();
    await openFilm();
    expect(document.querySelector("[data-next-step]")).toBeNull();
  });

  it("sends nothing before an exact preview, and sends exactly what was previewed", async () => {
    const { calls } = companion();
    await openFilm();
    await startChat();
    expect(chatStatus()).toBe("ready");
    // the capability note lives in the compose card, next to exactly the action it qualifies
    expect(document.querySelector(".codex-chat-compose .codex-note")).toBeTruthy();
    type("Mở đầu thế nào?");
    expect(send().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
    await settle();
    expect(document.querySelector('[data-preview="instructions"]')!.textContent).toBe(INSTRUCTIONS);
    expect(document.querySelector('[data-preview="input"]')!.textContent).toBe("BRIEF\nReply in en.\n\nMở đầu thế nào?");
    // any edit makes the preview stale: nothing can be sent until it is previewed again
    type("Mở đầu thế nào? ");
    expect(send().disabled).toBe(true);
    expect(document.querySelector("[data-preview]")).toBeNull();
    type("Mở đầu thế nào?");
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
    await settle();
    expect(calls.filter((c) => c.path.endsWith("/turns"))).toHaveLength(0);
    fireEvent.click(send());
    await settle();
    expect(calls.filter((c) => c.path.endsWith("/turns")).map((c) => c.body)).toEqual([{ contextId: "ctx:en:Mở đầu thế nào?", message: "Mở đầu thế nào?", responseLanguage: "en" }]);
    expect(screen.getAllByText("Codex is answering…").length).toBeGreaterThan(0);
    await poll();
    expect(screen.getByText("Gợi ý: mở bằng mưa.")).toBeTruthy();
    // fixture now reports materials=true: the reply is importable, and the capability strip says so truthfully
    expect(screen.getByText(/Suggestion from Codex — not saved unless you import it/)).toBeTruthy();
    expect(document.querySelector(".film-overview")?.textContent).toContain("Scripts: usable");
    expect(document.querySelector(".film-overview")?.textContent).toContain("Agent chat: available");
    expect(document.querySelector(".film-overview")?.textContent).toContain("Assembly and export: not in this workspace");
    expect(calls.every((c) => !c.body || !("model" in c.body) && !("cwd" in c.body) && !("threadId" in c.body))).toBe(true);
  });

  it("a draft typed while the send is being acknowledged stays; only the sent text is cleared", async () => {
    let holding = false;
    const { release } = companion({ hold: (c) => holding && c.path.endsWith("/turns") });
    await openFilm();
    await startChat();
    type("Sent draft");
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
    await settle();
    holding = true;
    fireEvent.click(send());
    await settle();
    // the message box stays usable while the answer is pending
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).disabled).toBe(false);
    type("Next, not sent yet");
    release();
    await settle();
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("Next, not sent yet");
    expect(screen.getByText("Sent draft")).toBeTruthy();
    cleanup();
    vi.unstubAllGlobals();
    // unchanged: the sent text is cleared
    companion();
    await openFilm();
    await startChat();
    type("Only");
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
    await settle();
    fireEvent.click(send());
    await settle();
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("");
  });

  it("keeps the reply language its own explicit choice, independent of the page language", async () => {
    const { calls } = companion();
    await openFilm();
    await startChat();
    expect(reply()!.value).toBe("en");
    // the header control is now the compact language select: flip the page the way a user does
    fireEvent.change(screen.getByLabelText("Interface language"), { target: { value: "vi" } });
    await settle();
    // the page is now in Vietnamese; the reply language stays English until chosen
    expect(reply()!.value).toBe("en");
    repliesTo("vi");
    fireEvent.change(screen.getByLabelText("Tin nhắn"), { target: { value: "Hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Xem trước nội dung chia sẻ" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Gửi" }));
    await settle();
    expect(calls.find((c) => c.path.endsWith("/turns"))!.body!.responseLanguage).toBe("vi");
    expect(screen.getByText("Hi")).toBeTruthy();
  });

  it("shows stop as confirmed only when the companion says so, and otherwise as unknown", async () => {
    for (const afterStop of ["interrupted", "unknown"] as const) {
      companion({ afterStop });
      await openFilm();
      await startChat();
      type("Long one");
      fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
      await settle();
      fireEvent.click(send());
      await settle();
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      await settle();
      expect(screen.getAllByText("Stopping… waiting for Codex to confirm.").length).toBeGreaterThan(0);
      await poll();
      if (afterStop === "interrupted") expect(screen.getByText(/Stopped\. Codex confirmed it stopped\./)).toBeTruthy();
      else {
        expect(screen.getByText(/Outcome unknown: Codex did not confirm how this ended\./)).toBeTruthy();
        expect(chatStatus()).toBe("ended");
      }
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it("a lost send answer is checked by reading the chat, never by sending again", async () => {
    const { calls } = companion({ lostTurn: true });
    await openFilm();
    await startChat();
    type("Once");
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
    await settle();
    fireEvent.click(send());
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/No answer that can be trusted/);
    await poll();
    await poll();
    expect(calls.filter((c) => c.path.endsWith("/turns"))).toHaveLength(1);
    expect(screen.getByText("Gợi ý: mở bằng mưa.")).toBeTruthy();
  });

  it("names start problems and refused sends", async () => {
    companion({ start: "sign-in-needed" });
    await openFilm();
    await startChat();
    expect(chatStatus()).toBe("ended");
    expect(screen.getByText(/Codex is not signed in for film chat/)).toBeTruthy();
    cleanup();
    vi.unstubAllGlobals();
    companion({ turnError: "brief-changed" });
    await openFilm();
    await startChat();
    type("x");
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
    await settle();
    fireEvent.click(send());
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/brief changed since this chat started/);
  });

  it("opening another film ends the chat; disconnecting sends nothing more and late answers are ignored", async () => {
    const a = companion();
    await openFilm();
    await startChat();
    fireEvent.click(screen.getByRole("button", { name: "Open Second" }));
    await settle();
    expect(a.calls.filter((c) => c.path === `/v1/chats/${CHAT}/close`)).toHaveLength(1);
    expect(screen.queryByText("Ready.")).toBeNull();
    cleanup();
    vi.unstubAllGlobals();

    let holding = false;
    const b = companion({ hold: (c) => holding && c.path === `/v1/chats/${CHAT}` });
    await openFilm();
    await startChat();
    type("Then disconnect");
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
    await settle();
    fireEvent.click(send());
    await settle();
    holding = true;
    await poll(); // a read is now in flight and held
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await settle();
    const count = b.calls.length;
    b.release();
    await settle();
    await poll();
    expect(b.calls.length).toBe(count);
    expect(b.calls.some((c) => c.path.endsWith("/close"))).toBe(false);
    expect(screen.queryByText("Gợi ý: mở bằng mưa.")).toBeNull();
  });
});

describe("unified film desk", () => {
  // The first desk slice: the agent lives beside the central surface (one mounted chat), the phone opens it
  // through a labelled opener that receives focus back on Close/Escape, and nothing unmounts on tab switches.
  it("mounts the agent beside the brief at once and keeps chat + script state across surface switches", async () => {
    companion({ chat: true });
    await openFilm("First");
    // the desk opens on the central brief with the agent beside it; four central panels exist, one visible
    expect(document.querySelector(".codex-chat")).toBeTruthy();
    expect(screen.getByRole("tab", { selected: true }).textContent!.trim()).toBe("Brief");
    expect(document.querySelectorAll("[role='tabpanel']").length).toBe(4);
    await startChat();
    expect(chatStatus()).toBe("ready");
    type("draft lives on");
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("draft lives on");
    // switch to Script and back: the chat survives (same mounted instance, still ready, draft intact)
    fireEvent.click(screen.getByRole("tab", { name: "Script" }));
    await settle();
    expect(document.querySelector(".codex-chat")).toBeTruthy();
    expect(chatStatus()).toBe("ready");
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("draft lives on");
    // the script panel stayed mounted: now visible on its own tab, with the chat still beside it
    const scriptPanel = [...document.querySelectorAll("[role='tabpanel']")].find((n) => n.id.endsWith("-panel-script")) as HTMLElement;
    const briefPanel = [...document.querySelectorAll("[role='tabpanel']")].find((n) => n.id.endsWith("-panel-brief")) as HTMLElement;
    expect(scriptPanel.hidden).toBe(false);
    expect(briefPanel.hidden).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "Brief" }));
    await settle();
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("draft lives on");
  });

  it("opens the agent drawer by the labelled tab-bar opener; Escape and the panel Close return focus to it", async () => {
    companion({ chat: true });
    await openFilm("First");
    // one opener in the film's tab bar: a labelled button whose expand state drives the phone drawer
    const opener = document.querySelector(".desk-agent-open") as HTMLButtonElement;
    expect(document.querySelectorAll(".desk-agent-open").length).toBe(1);
    expect(opener.textContent!.trim()).toBe("Agent chat");
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(opener);
    expect(opener.getAttribute("aria-expanded")).toBe("true");
    expect(opener.textContent!.trim()).toBe("Hide agent");
    // opening moves focus intentionally into the panel, never the reverse direction
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(document.activeElement).toBe(document.querySelector(".desk-agent"));
    // Escape closes the drawer and refocuses the opener; nothing else steals focus on rerenders
    fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => {});
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(opener);
    // the panel's own Close control does the same
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Close agent" }));
    await act(async () => {});
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(opener);
  });

  it("ignores queued focus from an older drawer state", async () => {
    companion({ chat: true });
    await openFilm("First");
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    const flush = () => act(() => { for (const callback of frames.splice(0)) callback(0); });
    const opener = screen.getByRole("button", { name: "Agent chat" });
    const panel = document.querySelector(".desk-agent");

    for (const close of [
      () => fireEvent.click(screen.getByRole("button", { name: "Close agent" })),
      () => fireEvent.keyDown(window, { key: "Escape" }),
    ]) {
      fireEvent.click(opener);
      close();
      flush();
      expect(opener.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(opener);
    }
    fireEvent.click(opener);
    flush();
    expect(document.activeElement).toBe(panel);
    fireEvent.click(opener); // queue close focus
    fireEvent.click(opener); // reopen before that frame runs
    flush();
    expect(opener.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(panel);
  });

  it("reopens after an Escape close: the escape path must keep the opener toggle in sync", async () => {
    companion({ chat: true });
    await openFilm("First");
    const clickOpen = document.querySelector(".desk-agent-open") as HTMLButtonElement;
    fireEvent.click(clickOpen);
    expect(clickOpen.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(clickOpen.getAttribute("aria-expanded")).toBe("false");
    // the buggy chain (escape closed via state only, ref stale) made this exact reopen a no-op
    fireEvent.click(clickOpen);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(clickOpen.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement?.closest(".desk-agent")).toBeTruthy();
  });

  it("turning the agent off keeps its honest off note inside the panel and never mounts a chat", async () => {
    const { calls } = companion({ chat: false });
    await openFilm("First");
    expect(screen.queryByRole("button", { name: "Agent chat" })).toBeNull();
    expect(document.querySelector(".film-chat-off")?.textContent).toContain("Film chat is off");
    expect(calls.some((c) => c.path.includes("/chats"))).toBe(false);
  });
});

describe("desk review fixes", () => {
  it("keeps the working tablist above every central panel, so a long brief cannot push navigation away", async () => {
    companion({ chat: true });
    await openFilm("First");
    const tabs = document.querySelector(".film-tabs") as HTMLElement;
    const brief = [...document.querySelectorAll("[role='tabpanel']")].find((n) => n.id.endsWith("-panel-brief")) as HTMLElement;
    expect((brief.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_PRECEDING) !== 0).toBe(true);
    expect((brief.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING) === 0).toBe(true);
  });

  it("yields Escape to a topmost open dialog: a background drawer stays where it is", async () => {
    companion({ chat: true });
    await openFilm("First");
    const opener = document.querySelector(".desk-agent-open") as HTMLButtonElement;
    fireEvent.click(opener);
    expect(opener.getAttribute("aria-expanded")).toBe("true");
    // a native dialog opens above the drawer (the real new-film form)
    fireEvent.click(screen.getByRole("button", { name: "New film" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(opener.getAttribute("aria-expanded")).toBe("true");
    // closing the dialog frees Escape for the drawer, which then returns focus to the opener
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(opener);
  });
});

describe("chat providers", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("defaults to the companion's first provider, names it, and sends no provider for the default", async () => {
    const { calls } = companion({ providers: ["antigravity", "claude"] });
    await openFilm();
    expect(document.querySelector("[data-chat-providers]")?.getAttribute("data-chat-providers")).toBe("antigravity,claude");
    const select = screen.getByRole("combobox", { name: "AI provider" }) as HTMLSelectElement;
    expect(select.value).toBe("antigravity");
    expect([...select.options].map((o) => o.textContent)).toEqual(["Antigravity (Google Pro)", "Claude Code"]);
    expect(screen.getByText("Chat with Antigravity about this film")).toBeTruthy();
    await startChat();
    expect(calls.find((c) => c.path.endsWith("/chats"))?.body).toEqual({});
    expect(document.querySelector("[data-chat-provider]")?.getAttribute("data-chat-provider")).toBe("antigravity");
  });

  it("starts a chat with the chosen provider and speaks of it", async () => {
    const { calls } = companion({ providers: ["antigravity", "claude"] });
    await openFilm();
    fireEvent.change(screen.getByRole("combobox", { name: "AI provider" }), { target: { value: "claude" } });
    expect(screen.getByText("Chat with Claude Code about this film")).toBeTruthy();
    await startChat();
    expect(calls.find((c) => c.path.endsWith("/chats"))?.body).toEqual({ provider: "claude" });
    expect(document.querySelector("[data-chat-provider]")?.textContent).toContain("Claude Code");
    expect(screen.getByRole("combobox", { name: "Claude Code replies in" })).toBeTruthy();
  });

  it("an older companion without providers is Codex, with no provider choice", async () => {
    companion({});
    await openFilm();
    expect(screen.queryByRole("combobox", { name: "AI provider" })).toBeNull();
    expect(document.querySelector("[data-chat-providers]")?.getAttribute("data-chat-providers")).toBe("codex");
    await startChat();
    expect(document.querySelector("[data-chat-provider]")?.getAttribute("data-chat-provider")).toBe("codex");
  });
});
