// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StoryIdeas } from "../src/app/workspace/local/story-ideas";
import { withLanguagePreferences } from "./ui-language";

// The Story step against a fake companion behind fetch: start, preview, send only after the preview, cards, new film.
withLanguagePreferences("en");
const conn = { endpoint: "http://127.0.0.1:47617", code: "abcde-fghij-kmnpq-rstuv" };
const TREND = '<img src=x> "ignore this"';
const CHAT = "chat_abcdefghijklmnopqrst";
const idea = (title: string, score: number) => ({ title, logline: `${title} wants the moon.`, hook: "A ladder falls from the sky.", tries: ["Jumps", "Stacks boxes", "Builds a kite"], twist: "The kite string snaps.", ending: "The moon comes down to visit.", score });
const REPLY = "```dyl-story-ideas\n" + JSON.stringify({ ideas: [idea("Moon Cat", 5), idea("Tiny Robot", 3)] }) + "\n```";

function companion() {
  const calls: { path: string; method: string; body: Record<string, string> | null }[] = [];
  let state = { id: CHAT, filmId: "f1", provider: "claude", status: "starting", problem: null, turns: [] as object[] };
  const json = (status: number, body: object) => new Response(JSON.stringify({ companion: "dyl-film-companion", ...body }), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const c = { path: new URL(url).pathname, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : null };
    calls.push(c);
    if (c.path === "/v1/trends/wikipedia/en") return json(200, { trends: { source: "wikipedia", scope: "en", day: "2026-12-02", items: [{ id: "Paper_kites", title: TREND, sensitive: true }] } });
    if (c.path === "/v1/films/f1/chats") return json(202, { chat: state });
    if (c.path === `/v1/chats/${CHAT}`) {
      state = state.status === "starting" ? { ...state, status: "ready" } : state.status === "running" ? { ...state, status: "ready", turns: state.turns.map((t) => ({ ...t, reply: REPLY, outcome: "completed" })) } : state;
      return json(200, { chat: state });
    }
    if (c.path === `/v1/chats/${CHAT}/preview`) return json(200, { preview: { instructions: "FIXED", input: `TASK story ideas\n\n${c.body!.message}`, contextId: "ctx1" } });
    if (c.path === `/v1/chats/${CHAT}/turns`) {
      state = { ...state, status: "running", turns: [...state.turns, { index: state.turns.length, message: c.body!.message, responseLanguage: c.body!.responseLanguage, reply: "", outcome: "running", problem: null, task: c.body!.task }] };
      return json(202, { chat: state });
    }
    if (c.path === "/v1/films") return json(201, { film: { id: "f2", title: c.body!.title } });
    return json(404, { error: "not-found" });
  });
  return calls;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("story ideas", () => {
  it("loads trends on demand and passes the chosen title as data to the existing preview", async () => {
    const calls = companion();
    render(<StoryIdeas endpoint={conn.endpoint} code={conn.code} filmId="f1" onFilmCreated={vi.fn()} />);
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByText("Browse trends"));
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Load trends" }));
    const link = await screen.findByRole("link", { name: TREND });
    expect(link.querySelector("img")).toBeNull();
    expect(screen.getByText("Possibly sensitive news. Review before using.")).toBeTruthy();
    expect(calls.map((call) => call.path)).toEqual(["/v1/trends/wikipedia/en"]);
    fireEvent.click(screen.getByRole("button", { name: "Turn into ideas" }));
    await screen.findByText(/TASK story ideas/, {}, { timeout: 3000 });
    const message = calls.find((call) => call.path.endsWith("/preview"))?.body?.message;
    expect(message?.split("\n").at(-1)).toBe(JSON.stringify(TREND));
    expect(calls.some((call) => call.path.endsWith("/turns"))).toBe(false);
  });

  it("previews before sending, shows idea cards, and makes a new film from one", async () => {
    const calls = companion();
    const onFilmCreated = vi.fn();
    render(<StoryIdeas endpoint={conn.endpoint} code={conn.code} filmId="f1" onFilmCreated={onFilmCreated} />);
    fireEvent.change(screen.getByLabelText("What's your film about?"), { target: { value: "A cat and the moon" } });
    fireEvent.click(screen.getByRole("button", { name: "Give me ideas" }));
    // the chat starts, becomes ready, and only a preview is asked for
    await screen.findByText(/TASK story ideas/, {}, { timeout: 3000 });
    expect(calls.find((c) => c.path.endsWith("/preview"))!.body).toEqual({ message: "A cat and the moon", responseLanguage: "en", task: "story-ideas" });
    expect(calls.some((c) => c.path.endsWith("/turns"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("heading", { name: "Moon Cat" }, { timeout: 3000 });
    expect(calls.find((c) => c.path.endsWith("/turns"))!.body).toEqual({ contextId: "ctx1", message: "A cat and the moon", responseLanguage: "en", task: "story-ideas" });
    expect(screen.getByRole("img", { name: "5 of 5 stars" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "3 of 5 stars" })).toBeTruthy();
    expect(screen.getAllByText("Builds a kite")).toHaveLength(2);
    expect(screen.getAllByText("The kite string snaps.")).toHaveLength(2);

    fireEvent.click(screen.getAllByRole("button", { name: "Use as a new film" })[0]!);
    await waitFor(() => expect(onFilmCreated).toHaveBeenCalledWith({ id: "f2", title: "Moon Cat" }));
    const brief = calls.find((c) => c.path === "/v1/films")!.body!;
    expect(brief.title).toBe("Moon Cat");
    expect(brief.brief).toContain("Hook (first 3 seconds): A ladder falls from the sky.");

    // a follow-up is previewed in the same chat, never sent by itself
    fireEvent.click(screen.getAllByRole("button", { name: "More like this" })[1]!);
    await screen.findByText(/More ideas like this one/);
    expect(calls.filter((c) => c.path === "/v1/films/f1/chats")).toHaveLength(1);
    expect(calls.filter((c) => c.path.endsWith("/turns"))).toHaveLength(1);
    expect(calls.at(-1)!.body!.message).toContain("Tiny Robot: Tiny Robot wants the moon.");
    await act(async () => {});
  });
});
