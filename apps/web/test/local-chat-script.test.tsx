// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LocalFilms } from "../src/app/workspace/local/local-films";
import { withLanguagePreferences } from "./ui-language";

// Issue #83: an explicitly opted-in chat shares the film's selected script, against a fake companion.
withLanguagePreferences("en");
const CODE = "abcde-fghij-kmnpq-rstuv";
const CHAT = "chat_abcdefghijklmnopqrs";
const SCRIPT = "﻿CẢNH 1  \r\nBà kể.\n";
const SHA = "ab".repeat(32);
const SCRIPT_ID = { materialId: "m-1", title: "Kịch bản mưa", revision: 2, sha256: SHA };
type Call = { path: string; method: string; body: Record<string, unknown> | null };

function companion({ scriptContext = true, startError, sendError, previewError, holdStart = false }: { scriptContext?: boolean; startError?: string; sendError?: string; previewError?: string; holdStart?: boolean } = {}) {
  const calls: Call[] = [];
  const held: (() => void)[] = [];
  let chat = { id: CHAT, filmId: "f1", status: "starting", problem: null, turns: [] as object[], script: null as object | null };
  const films = [
    { id: "f1", title: "First", brief: "Brief" },
    { id: "f2", title: "Second", brief: "Other" },
  ];
  const json = (status: number, body: object) => new Response(JSON.stringify({ companion: "dyl-film-companion", ...body }), { status, headers: { "content-type": "application/json" } });
  const respond = (c: Call) => {
    const p = c.path;
    if (p === "/v1/film-companion") return json(200, { version: 1, chat: true, execution: false, materials: true, ...(scriptContext ? { scriptContext: true } : {}) });
    if (p === "/v1/workspace") return json(200, { version: 1, workspace: { id: "ws", skillPack: { name: "p", version: "1" } }, films: films.map(({ id, title }) => ({ id, title })) });
    if (p === "/v1/script-materials") return json(200, { materials: { state: "ok", writable: true, materials: [], adoptions: {} } });
    let m = /^\/v1\/films\/([^/]+)$/.exec(p);
    if (m) return json(200, { film: films.find((f) => f.id === m![1]) });
    m = /^\/v1\/films\/([^/]+)\/chats$/.exec(p);
    if (m) {
      if (startError) return json(409, { error: startError });
      chat = { ...chat, filmId: m[1]!, status: "starting", turns: [], script: c.body?.includeScript === true ? SCRIPT_ID : null };
      return json(202, { chat });
    }
    if (p === `/v1/chats/${CHAT}`) {
      if (chat.status === "starting") chat = { ...chat, status: "ready" };
      else if (chat.status === "running") chat = { ...chat, status: "ready", turns: chat.turns.map((t) => ({ ...t, reply: "ok", outcome: "completed" })) };
      return json(200, { chat });
    }
    if (p === `/v1/chats/${CHAT}/preview`) {
      if (previewError) return json(409, { error: previewError });
      const scriptBlock = chat.script && chat.turns.length === 0 ? `Selected script (material “Kịch bản mưa”, revision 2, sha256 ${SHA}; pinned for this film, exactly as stored):\n<<<\n${SCRIPT}\n>>>\n\n` : "";
      return json(200, { preview: { instructions: "I", input: `Film brief …\n\n${scriptBlock}Reply in English.\n\n${c.body!.message}`, contextId: "ctx" } });
    }
    if (p === `/v1/chats/${CHAT}/turns`) return sendError ? json(409, { error: sendError }) : ((chat = { ...chat, status: "running", turns: [...chat.turns, { index: chat.turns.length, message: c.body!.message, responseLanguage: "en", reply: "", outcome: "running", problem: null }] }), json(202, { chat }));
    if (p === `/v1/chats/${CHAT}/close`) return json(200, { closed: true });
    return json(404, { error: "not-found" });
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const c: Call = { path: new URL(input).pathname, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : null };
      calls.push(c);
      const r = respond(c);
      if (holdStart && /\/chats$/.test(c.path)) await new Promise<void>((x) => held.push(x));
      return r;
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
const optIn = () => screen.getByLabelText(/Also share this film's selected script/) as HTMLInputElement;
const starts = (calls: Call[]) => calls.filter((c) => /\/chats$/.test(c.path)).map((c) => c.body);
const context = () => document.querySelector("[data-chat-context]")?.getAttribute("data-chat-context");
async function preview(message = "Mở đầu?") {
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: message } });
  fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
  await settle();
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("selected script in chat", () => {
  it("is off by default: Start sends an empty body and the chat shares the brief only", async () => {
    const { calls } = companion();
    await openFilm();
    expect(optIn().checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
    await settle();
    await poll();
    expect(starts(calls)).toEqual([{}]);
    expect(context()).toBe("brief");
    await preview();
    expect(document.querySelector('[data-preview="script-source"]')).toBeNull();
  });

  it("an explicit opt-in shares the selected revision, shown in full with its identity before Send", async () => {
    const { calls } = companion();
    await openFilm();
    fireEvent.click(optIn());
    fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
    await settle();
    await poll();
    expect(starts(calls)).toEqual([{ includeScript: true }]);
    expect(context()).toBe("m-1@2");
    await preview();
    expect(document.querySelector('[data-preview="script-source"]')!.textContent).toContain(`Kịch bản mưa · r2 · sha256 ${SHA}`);
    expect(document.querySelector('[data-preview="input"]')!.textContent).toContain(`<<<\n${SCRIPT}\n>>>`);
    expect(calls.some((c) => c.path.endsWith("/turns"))).toBe(false);
    // after the first Send the script is not repeated: no source line, no script text, the context line still names it
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settle();
    await poll();
    await preview("Tiếp?");
    expect(document.querySelector('[data-preview="script-source"]')).toBeNull();
    expect(document.querySelector('[data-preview="input"]')!.textContent).not.toContain(SCRIPT);
    expect(context()).toBe("m-1@2");
    // the browser never sends script text, paths or provenance
    for (const c of calls) expect(JSON.stringify(c.body ?? {})).not.toMatch(/CẢNH|materialId|sha256|path/);
  });

  it("names refusals and leaves the brief-only chat available", async () => {
    const { calls } = companion({ startError: "script-not-selected" });
    await openFilm();
    fireEvent.click(optIn());
    fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/no script selected/);
    expect(screen.getByRole("button", { name: "Start chat" })).toBeTruthy();
    cleanup();
    vi.unstubAllGlobals();
    for (const [where, opts] of [["preview", { previewError: "script-changed" }], ["send", { sendError: "script-changed" }]] as const) {
      const c2 = companion(opts);
      await openFilm();
      fireEvent.click(optIn());
      fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
      await settle();
      await poll();
      await preview();
      if (where === "send") fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await settle();
      expect(screen.getByRole("alert").textContent).toMatch(/changed or is no longer available since this chat started, so nothing was sent/);
      expect(c2.calls.filter((c) => c.path.endsWith("/turns")).length).toBe(where === "send" ? 1 : 0);
      cleanup();
      vi.unstubAllGlobals();
    }
    expect(calls.length).toBeGreaterThan(0);
  });

  it("an older companion is told apart: no opt-in offered, brief only", async () => {
    const { calls } = companion({ scriptContext: false });
    await openFilm();
    expect(screen.queryByLabelText(/Also share this film's selected script/)).toBeNull();
    expect(screen.getByText(/needs a newer companion/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
    await settle();
    expect(starts(calls)).toEqual([{}]);
  });

  it("a delayed opted-in start answered after switching films changes nothing", async () => {
    const { calls, release } = companion({ holdStart: true });
    await openFilm();
    fireEvent.click(optIn());
    fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Open Second" }));
    await settle();
    const count = calls.length;
    release();
    await settle();
    await poll();
    expect(calls.length).toBe(count);
    expect(context()).toBeUndefined();
    expect(optIn().checked).toBe(false);
  });
});
