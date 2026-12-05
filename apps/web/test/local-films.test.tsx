// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { LocalFilms } from "../src/app/workspace/local/local-films";
import { PREFERENCE_KEY } from "../src/lib/language";
import { companionEndpoint, type FilmDetails, type VideoJob } from "../src/lib/film-companion";
import { readStylePlan } from "../src/lib/style-plan.mjs";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { withLanguagePreferences } from "./ui-language";

// Issue #77: the real local films page, against a fake film companion behind fetch.
withLanguagePreferences("en");
const CODE = "abcde-fghij-kmnpq-rstuv";
type Call = { url: string; method: string; auth: string | null; body: string | null };

type PostReply = "wrong-marker" | "malformed" | "internal" | "create-failed";
function companion({ version = 1, name = "dyl-film-companion", workspaceStatus = 200, lostPost = false, postError, postReply, hold, noFilms = false, lemo = false, episodes = false, codexStudio = false, jobs = [], publishingText = null, draftReply, renderStyle }: { noFilms?: boolean; version?: number; name?: string; workspaceStatus?: number; lostPost?: boolean; postError?: string; postReply?: PostReply; hold?: (c: Call) => boolean; lemo?: boolean; episodes?: boolean; codexStudio?: boolean; jobs?: readonly VideoJob[]; publishingText?: string | null; draftReply?: string; renderStyle?: { id: string; name: string; group: string; line: string } } = {}) {
  const studioEngine = codexStudio ? "lemo-opuscar-codex" : lemo ? "lemo-opuscar" : undefined;
  const calls: Call[] = [];
  // responses held back until released, oldest first: simulates a slow answer that arrives later
  const held: (() => void)[] = [];
  const films: FilmDetails[] = noFilms ? [] : [{ id: "f1", title: "<b>First</b> film", brief: "Line one\r\n  indented\n\nLast" }];
  const plans = new Map<string, { text: string; revision: string }>();
  const chat = { id: "chat_abcdefghijklmnopqrst", filmId: "f1", provider: codexStudio ? "codex" : "claude", status: "ready", problem: null, turns: [] };
  const json = (status: number, body: object) => new Response(JSON.stringify({ companion: name, ...body }), { status, headers: { "content-type": "application/json" } });
  const answer = async (input: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const call = { url: input, method: init.method ?? "GET", auth: headers.get("authorization"), body: (init.body as string) ?? null };
    calls.push(call);
    const reply = respond(call);
    if (hold?.(call)) await new Promise<void>((r) => held.push(r));
    return reply;
  };
  const respond = (call: Call) => {
    const path = new URL(call.url).pathname;
    if (path === "/v1/film-companion") return json(200, { version, episodes, jobHistory: jobs.length > 0, ...(studioEngine ? { jobs: [studioEngine], studio: { lemoInstalled: true, claudeReady: lemo } } : {}), ...(codexStudio || (lemo && draftReply) ? { chat: true, providers: [chat.provider] } : {}), renameFilms: Boolean(draftReply) });
    if (call.auth !== `Bearer ${CODE}`) return json(401, { error: "unauthorized" });
    if (path === "/v1/workspace") return workspaceStatus === 409 ? json(409, { error: "workspace-invalid", problemCount: 2 }) : json(200, { version: 1, workspace: { id: "ws-1", skillPack: { name: "dyl-film-skills", version: "1.0.0" } }, films: films.map(({ brief: _, ...summary }) => summary) });
    if (path === "/v1/engines" && studioEngine) return json(200, { engines: [{ id: studioEngine, label: "Lemo-Opuscar", runsOn: "local", styles: [renderStyle ?? { id: "paper", name: "Paper", group: "Animation", line: "Paper figures." }] }] });
    if (/^\/v1\/films\/[^/]+\/jobs$/.test(path)) return json(200, { jobs });
    if (/\/jobs\/[^/]+\/publishing-kit$/.test(path)) return json(200, { text: publishingText });
    if (/\/jobs\/[^/]+\/video$/.test(path)) return new Response("fixture", { headers: { "content-type": "video/mp4" } });
    if (draftReply) {
      const episode = /^\/v1\/films\/([^/]+)\/(chats|episode-plan|jobs\/preview)$/.exec(path);
      const selected = films.find((film) => film.id === episode?.[1]);
      if (selected && episode?.[2] === "chats") return json(200, { chat: { ...chat, filmId: selected.id } });
      if (path.startsWith(`/v1/chats/${chat.id}`)) {
        const body = JSON.parse(call.body ?? "{}");
        if (path.endsWith("/preview")) return json(200, { preview: { instructions: "Text only", input: `${films.at(-1)!.brief}\n\n${body.message}`, contextId: "review" } });
        if (path.endsWith("/turns")) return json(200, { chat: { ...chat, filmId: films.at(-1)!.id, turns: [{ index: 0, responseLanguage: "en", message: body.message, reply: draftReply, outcome: "completed", problem: null }] } });
        return json(200, { closed: true });
      }
      if (selected && episode?.[2] === "episode-plan") {
        const saved = plans.get(selected.id) ?? { text: "Prior production notes", revision: "a".repeat(64) };
        if (call.method === "GET") return json(200, { plan: saved });
        const { text, expected } = JSON.parse(call.body ?? "{}");
        if (expected !== saved.revision) return json(409, { error: "plan-conflict" });
        const updated = { text, revision: "b".repeat(64) };
        plans.set(selected.id, updated);
        return json(200, { plan: updated });
      }
      if (selected && episode?.[2] === "jobs/preview") return json(200, { preview: { text: selected.brief, contextId: "render-preview", engine: studioEngine, runsOn: "local" } });
    }
    const m = /^\/v1\/films\/(.+)$/.exec(path);
    if (m) return json(200, { film: films.find((f) => f.id === m[1]) });
    if (path === "/v1/films" && call.method === "POST") {
      const body = JSON.parse(call.body!);
      if (postError) return json(400, { error: postError });
      if (postReply === "create-failed") return json(500, { error: "create-failed" });
      const made: FilmDetails = { id: `f${films.length + 1}`, title: body.title, brief: body.brief, parentId: body.parentId, outputFormat: body.outputFormat };
      films.push(made);
      if (lostPost) throw new TypeError("network lost");
      // the film was created; the answer is then untrustworthy in various ways
      if (postReply === "wrong-marker") return new Response(JSON.stringify({ companion: "something-else", film: { id: made.id, title: made.title } }), { status: 201 });
      if (postReply === "malformed") return new Response("{not json", { status: 201 });
      if (postReply === "internal") return json(500, { error: "internal" });
      return json(201, { film: { id: made.id, title: made.title, parentId: made.parentId, outputFormat: made.outputFormat } });
    }
    return json(404, { error: "not-found" });
  };
  const fetchFake = vi.fn(async (input: string, init: RequestInit = {}) => answer(input, init));
  vi.stubGlobal("fetch", fetchFake);
  const release = async () => {
    const next = held.shift();
    next?.();
    await act(async () => {});
  };
  return { calls, films, plans, release, held };
}
const settle = () => act(async () => {});
async function connect() {
  fireEvent.change(screen.getByLabelText("Connection code"), { target: { value: CODE } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await settle();
}
const status = () => document.querySelector("[data-status]")!;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("local films", () => {
  it("accepts only a loopback address and sends nothing to anything else", async () => {
    expect(companionEndpoint("http://127.0.0.1:47617")).toBe("http://127.0.0.1:47617");
    expect(companionEndpoint("http://localhost:47617/")).toBe("http://localhost:47617");
    for (const bad of ["https://127.0.0.1:47617", "http://example.com:47617", "http://127.0.0.1", "http://127.0.0.1:47617/v1", "http://u:p@127.0.0.1:1", "http://127.0.0.1:1?x"]) expect(companionEndpoint(bad)).toBeNull();
    const { calls } = companion();
    render(<LocalFilms />);
    fireEvent.change(screen.getByLabelText("Companion address"), { target: { value: "http://example.com:47617" } });
    await connect();
    expect(status().getAttribute("data-status")).toBe("bad-endpoint");
    expect(calls).toHaveLength(0);
  });

  it("checks the identity first and never sends the code to another program", async () => {
    const { calls } = companion({ name: "something-else" });
    render(<LocalFilms />);
    await connect();
    expect(status().getAttribute("data-status")).toBe("not-companion");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.auth).toBeNull();
    cleanup();
    const v2 = companion({ version: 2 });
    render(<LocalFilms />);
    await connect();
    expect(status().getAttribute("data-status")).toBe("incompatible");
    expect(v2.calls.every((c) => c.auth === null)).toBe(true);
  });

  it("connects, lists and opens a film with its exact text, and keeps the code out of URLs", async () => {
    const { calls } = companion();
    render(<LocalFilms />);
    await connect();
    expect(status().getAttribute("data-status")).toBe("connected");
    expect(screen.getAllByText(/ws-1/).length).toBeGreaterThan(0);
    // user strings render as text, not markup
    // the film title is text both in the native picker and the card (never markup)
    expect(screen.getAllByText("<b>First</b> film").length).toBe(2);
    expect(document.querySelectorAll(".local-film-title").length).toBeGreaterThan(0);
    expect(document.querySelector(".local-film-picker option[value='f1']")!.textContent).toBe("<b>First</b> film");
    fireEvent.click(screen.getByRole("button", { name: /^Open / }));
    await settle();
    expect(document.querySelector(".local-film-brief")!.textContent).toBe("Line one\r\n  indented\n\nLast");
    expect(calls.every((c) => !c.url.includes(CODE))).toBe(true);
    expect(window.localStorage.getItem("code")).toBeNull();
    expect(JSON.stringify(window.localStorage)).not.toContain(CODE);
  });

  it("reports a refused code and a corrupt workspace", async () => {
    companion();
    render(<LocalFilms />);
    fireEvent.change(screen.getByLabelText("Connection code"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await settle();
    expect(status().getAttribute("data-status")).toBe("refused");
    cleanup();
    companion({ workspaceStatus: 409 });
    render(<LocalFilms />);
    await connect();
    expect(status().getAttribute("data-status")).toBe("corrupt");
    expect(status().textContent).toMatch(/2 problems/);
  });

  it("creates a film with the exact text once, keeps the text on errors, and cancel sends nothing", async () => {
    const { calls, films } = companion({ postError: "bad-request" });
    render(<LocalFilms />);
    await connect();
    const posts = () => calls.filter((c) => c.method === "POST").length;
    // cancel before sending: nothing sent
    fireEvent.click(screen.getByRole("button", { name: "New film" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(posts()).toBe(0);
    // blank title: checked here, text kept
    fireEvent.click(screen.getByRole("button", { name: "New film" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "  " } });
    // a textarea's value uses LF line breaks (HTML normalizes CRLF), so that is what the form sends
    fireEvent.change(screen.getByLabelText("Brief"), { target: { value: "kept\n  spaces " } });
    fireEvent.click(screen.getByRole("button", { name: "Create film" }));
    expect(screen.getByRole("alert").textContent).toBe("Give the film a title.");
    expect(posts()).toBe(0);
    // a refusal from the companion keeps the text too
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: " Phong bì đỏ " } });
    fireEvent.click(screen.getByRole("button", { name: "Create film" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/refused this title or brief/);
    expect((screen.getByLabelText("Brief") as HTMLTextAreaElement).value).toBe("kept\n  spaces ");
    expect(JSON.parse(calls.find((c) => c.method === "POST")!.body!)).toEqual({ title: " Phong bì đỏ ", brief: "kept\n  spaces " });
    expect(films).toHaveLength(1);
  });

  it("sends a create once even when clicked twice, then lists and opens it", async () => {
    const { calls } = companion();
    render(<LocalFilms />);
    await connect();
    fireEvent.click(screen.getByRole("button", { name: "New film" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Second" } });
    fireEvent.change(screen.getByLabelText("Brief"), { target: { value: "B\n" } });
    const submit = screen.getByRole("button", { name: "Create film" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    await settle();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getAllByText("Second")).toHaveLength(3); // card, picker option and the opened headline
    expect(document.querySelector(".local-film-brief")!.textContent).toBe("B\n");
  });

  it("says a create whose answer was lost may have happened, never retries, and lets the user refresh", async () => {
    const { calls } = companion({ lostPost: true });
    render(<LocalFilms />);
    await connect();
    fireEvent.click(screen.getByRole("button", { name: "New film" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Maybe" } });
    fireEvent.click(screen.getByRole("button", { name: "Create film" }));
    await settle();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/may have been created.*not sent twice/);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(screen.queryByText("Maybe")).toBeNull();
    fireEvent.click(within(alert).getByRole("button", { name: "Refresh" }));
    await settle();
    expect(screen.getAllByText("Maybe").length).toBe(2);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    // the draft is still there if it has to be sent again by hand
    fireEvent.click(screen.getByRole("button", { name: "New film" }));
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Maybe");
  });

  it("forgets the code and films on disconnect, and starts disconnected after a reload", async () => {
    companion();
    const view = render(<LocalFilms />);
    await connect();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(status().getAttribute("data-status")).toBe("disconnected");
    expect((screen.getByLabelText("Connection code") as HTMLInputElement).value).toBe("");
    expect(screen.queryByText("<b>First</b> film")).toBeNull();
    view.unmount();
    render(<LocalFilms />);
    expect(status().getAttribute("data-status")).toBe("disconnected");
    expect((screen.getByLabelText("Connection code") as HTMLInputElement).value).toBe("");
  });
});

describe("late answers and untrusted acknowledgements", () => {
  it("shows only the film opened last, even when an earlier answer arrives later", async () => {
    let holdA = true;
    const fake = companion({ hold: (c) => holdA && c.url.endsWith("/v1/films/f1") });
    fake.films.push({ id: "f2", title: "Second", brief: "B brief" });
    render(<LocalFilms />);
    await connect();
    const [openA, openB] = screen.getAllByRole("button", { name: /^Open / });
    fireEvent.click(openA!);
    await settle();
    holdA = false;
    fireEvent.click(openB!);
    await settle();
    expect(document.querySelector(".local-film-brief")!.textContent).toBe("B brief");
    await fake.release(); // A's answer arrives late
    expect(document.querySelector(".local-film-brief")!.textContent).toBe("B brief");
  });

  it("ignores a refresh answered after disconnect, and after a reconnect", async () => {
    let holding = false;
    const fake = companion({ hold: (c) => holding && c.url.endsWith("/v1/workspace") });
    render(<LocalFilms />);
    await connect();
    holding = true;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    const before = fake.calls.length;
    await fake.release();
    expect(status().getAttribute("data-status")).toBe("disconnected");
    expect((screen.getByLabelText("Connection code") as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
    expect(fake.calls.length).toBe(before);
    // reconnect, with an older refresh still pending from the previous session
    holding = false;
    await connect();
    expect(status().getAttribute("data-status")).toBe("connected");
    holding = true;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    holding = false;
    await connect();
    await fake.release();
    expect(status().getAttribute("data-status")).toBe("connected");
    expect(screen.getAllByRole("button", { name: "Disconnect" })).toHaveLength(1);
  });

  it("ignores answers that arrive after the page is left", async () => {
    let holding = false;
    const fake = companion({ hold: (c) => holding && c.url.includes("/v1/films/") });
    const view = render(<LocalFilms />);
    await connect();
    holding = true;
    fireEvent.click(screen.getByRole("button", { name: /^Open / }));
    await settle();
    view.unmount();
    const before = fake.calls.length;
    await fake.release();
    expect(fake.calls.length).toBe(before);
  });

  for (const end of ["disconnect", "reconnect", "unmount"] as const) {
    it(`makes no further authenticated read after a create when the refresh is answered after ${end}`, async () => {
      let holding = false;
      const fake = companion({ hold: (c) => holding && c.url.endsWith("/v1/workspace") });
      const view = render(<LocalFilms />);
      await connect();
      fireEvent.click(screen.getByRole("button", { name: "New film" }));
      fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Made" } });
      holding = true; // the automatic refresh after a successful create is held back
      fireEvent.click(screen.getByRole("button", { name: "Create film" }));
      await settle();
      expect(fake.films.map((f) => f.title)).toContain("Made"); // the create did happen
      if (end === "unmount") view.unmount();
      else {
        fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
        if (end === "reconnect") {
          holding = false;
          await connect();
        }
      }
      const before = fake.calls.length;
      await fake.release();
      const after = fake.calls.slice(before);
      expect(after.filter((c) => c.url.includes("/v1/films/"))).toEqual([]);
      if (end === "disconnect") expect(status().getAttribute("data-status")).toBe("disconnected");
      if (end === "reconnect") expect(document.querySelector(".local-film-brief")).toBeNull();
    });
  }

  for (const reply of ["wrong-marker", "malformed", "internal"] as const) {
    it(`treats a ${reply} answer to a sent create as unknown, never as nothing sent`, async () => {
      const fake = companion({ postReply: reply });
      render(<LocalFilms />);
      await connect();
      fireEvent.click(screen.getByRole("button", { name: "New film" }));
      fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Created" } });
      fireEvent.click(screen.getByRole("button", { name: "Create film" }));
      await settle();
      expect(fake.films.map((f) => f.title)).toContain("Created"); // it did happen
      expect(screen.getByRole("alert").textContent).toMatch(/may have been created/);
      expect(status().getAttribute("data-status")).toBe("connected");
      expect(document.body.textContent).not.toMatch(/Nothing was sent|nothing was published/);
      expect(fake.calls.filter((c) => c.method === "POST")).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "New film" }));
      expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Created");
    });
  }

  it("says nothing was published only when the companion itself reports a failed create", async () => {
    const fake = companion({ postReply: "create-failed" });
    render(<LocalFilms />);
    await connect();
    fireEvent.click(screen.getByRole("button", { name: "New film" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Fails" } });
    fireEvent.click(screen.getByRole("button", { name: "Create film" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/companion reports the film could not be created; nothing was published/);
    expect(fake.films).toHaveLength(1);
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Fails");
  });
});

describe("desk surface", () => {
  it("reviews and saves a section override, restores it on reload, and gates mixed production", async () => {
    const stylePlan = { main: "paper", rationale: "The paper follows the book story.", continuity: "", sections: [
      { start: 0, end: 10, beat: "A paper boat launches." }, { start: 10, end: 30, beat: "Show how the hull stays afloat." },
    ] };
    const { calls, films, plans } = companion({ codexStudio: true, episodes: true, draftReply: JSON.stringify({
      script: "A boat launches.", productionNotes: "Hold on the water.", stylePlan,
    }) });
    films.push({ id: "f2", parentId: "f1", title: "Boat launch", brief: "A small boat launches.", outputFormat: "shorts" });
    async function openEpisode() {
      await connect();
      fireEvent.click(screen.getByRole("button", { name: /^<b>First<\/b> film\s*\d+ episode/ }));
      fireEvent.click((await screen.findByText("Boat launch")).closest("button")!);
      fireEvent.click(await screen.findByRole("button", { name: "Edit production" }));
      await screen.findByRole("heading", { name: "Plan your film" });
    }
    const { unmount } = render(<LocalFilms />);
    await openEpisode();
    fireEvent.click(screen.getByText("Draft script & shot plan"));
    fireEvent.click(screen.getByText("Browse style references"));
    const whiteboard = screen.getByRole("button", { name: "B9 · Whiteboard Animation" });
    act(() => whiteboard.focus());
    expect(document.activeElement).toBe(whiteboard);
    const facts = within(document.getElementById(whiteboard.getAttribute("aria-controls")!)!);
    expect(facts.getByText(/Planning only/)).toBeTruthy();
    expect(facts.getByRole("link", { name: /Style reference/ }).getAttribute("href")).toContain("b9-live-sketch.md");
    expect(screen.queryByRole("option", { name: /B10/ })).toBeNull();
    fireEvent.click(whiteboard);
    fireEvent.click(screen.getByRole("button", { name: "Preview draft request" }));
    const send = await screen.findByRole("button", { name: "Send to Codex" });
    const draftRequest = JSON.parse(calls.find(({ url }) => /\/chats\/.+\/preview$/.test(url))!.body!).message;
    expect(draftRequest).toContain("Creator prefers B9");
    expect(draftRequest).toContain("paper = Paper");
    expect(draftRequest).not.toContain("B10");
    fireEvent.click(send);
    const suggested = within(await screen.findByRole("region", { name: "Suggested script and shot plan" }));
    expect(suggested.getByLabelText("Main style")).toHaveProperty("value", "paper");
    expect(suggested.getByLabelText("Section 2 style")).toHaveProperty("value", "");
    fireEvent.change(suggested.getByLabelText("Section 2 style"), { target: { value: "B9" } });
    expect(suggested.getByRole("button", { name: "Apply script & shot plan" })).toHaveProperty("disabled", true);
    fireEvent.change(suggested.getByLabelText("Why section 2 changes style"), { target: { value: "A diagram clarifies buoyancy." } });
    fireEvent.change(suggested.getByLabelText("Shared character, palette, captions and one voice"), { target: { value: "Same paper boat, blue ink, white captions and one narrator." } });
    fireEvent.click(suggested.getByRole("button", { name: "Apply script & shot plan" }));
    const review = within(screen.getByRole("group", { name: "Review draft replacements" }));
    expect(review.getByText(/A diagram clarifies buoyancy/)).toBeTruthy();
    fireEvent.click(review.getByRole("button", { name: "Confirm changes" }));
    await screen.findByText(/Applied: Script for this render, Shot plan/);
    fireEvent.click(screen.getByRole("button", { name: "Save plan" }));
    await screen.findByText("Plan saved");
    expect(readStylePlan(plans.get("f2")!.text)).toMatchObject({ kind: "styled", plan: { sections: [{ start: 0 }, { style: "B9" }] } });

    unmount();
    render(<LocalFilms />);
    await openEpisode();
    expect(await screen.findByLabelText("Section 2 style")).toHaveProperty("value", "B9");
    fireEvent.click(screen.getByRole("button", { name: "Continue to style & materials" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to review" }));
    expect(screen.getByText(/Rendering multiple styles in one video is not supported/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Preview what will be sent" })).toHaveProperty("disabled", true);
    expect(calls.some(({ url }) => url.endsWith("/jobs/preview"))).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    fireEvent.change(screen.getByLabelText("Section 2 style"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save plan" }));
    await screen.findByText("Plan saved");
    fireEvent.click(screen.getByRole("button", { name: "Continue to style & materials" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to review" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be sent" }));
    await screen.findByRole("region", { name: "What will be sent" });
    expect(JSON.parse(calls.find(({ url }) => url.endsWith("/jobs/preview"))!.body!)).toMatchObject({
      engine: "lemo-opuscar-codex", seconds: 30, aspect: "9:16", style: "paper", stylePlan: { main: "paper", sections: stylePlan.sections },
    });
    expect(calls.some(({ url, method }) => url.endsWith("/jobs") && method === "POST")).toBe(false);
  });

  it("carries the Shorts preset and reviewed draft through to the render preview", async () => {
    const draft = { title: "Ignore title", brief: "Ignore brief", script: "EXT. POND\nA paper boat drifts.", productionNotes: "Hold the final frame for two seconds." };
    const { calls, films } = companion({ codexStudio: true, episodes: true, draftReply: "```json\n" + JSON.stringify(draft) + "\n```" });
    render(<LocalFilms />);
    await connect();
    fireEvent.click(screen.getByRole("button", { name: /^<b>First<\/b> film\s*1 episode$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "New episode" }));
    const dialog = within(screen.getByRole("dialog", { name: "New episode" }));
    fireEvent.change(dialog.getByLabelText("Title"), { target: { value: "The Boat" } });
    fireEvent.change(dialog.getByLabelText("Brief"), { target: { value: "A small boat crosses a wide pond." } });
    fireEvent.change(dialog.getByLabelText("Output format"), { target: { value: "shorts" } });
    fireEvent.click(dialog.getByRole("button", { name: "Create episode" }));
    await screen.findByRole("heading", { name: "Plan your film" });
    expect(films.at(-1)).toMatchObject({ parentId: "f1", outputFormat: "shorts" });
    fireEvent.click(screen.getByText("Script for this render (optional)"));
    fireEvent.change(screen.getByLabelText("Script or narration"), { target: { value: "Prior narration" } });
    fireEvent.click(screen.getByText("Draft script & shot plan"));
    expect(calls.some((call) => call.url.endsWith("/chats"))).toBe(false);
    const preview = screen.getByRole("button", { name: "Preview draft request" });
    expect(document.getElementById(preview.getAttribute("aria-describedby")!)?.textContent).toContain("end another active studio chat");
    fireEvent.click(preview);
    const send = await screen.findByRole("button", { name: "Send to Codex" });
    const message = JSON.parse(calls.find((call) => call.url.endsWith("/preview"))!.body!).message;
    expect(message).toContain("30 seconds, 9:16, YouTube Shorts");
    expect(message).toContain("Line one");
    expect(calls.some((call) => call.url.endsWith("/turns"))).toBe(false);
    fireEvent.click(send);
    const proposed = await screen.findByLabelText("Proposed script");
    fireEvent.change(proposed, { target: { value: "EXT. POND\nThe boat reaches the other side." } });
    fireEvent.click(screen.getByRole("button", { name: "Apply script & shot plan" }));
    const review = within(screen.getByRole("group", { name: "Review draft replacements" }));
    expect(review.getByText("Prior narration")).toBeTruthy();
    expect(review.getByText("Prior production notes")).toBeTruthy();
    expect(review.getByText(/The boat reaches the other side/)).toBeTruthy();
    fireEvent.click(review.getByRole("button", { name: "Cancel" }));
    expect(screen.getByLabelText("Script or narration")).toHaveProperty("value", "Prior narration");
    fireEvent.click(screen.getByRole("button", { name: "Apply script & shot plan" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm changes" }));
    await screen.findByText(/Applied: Script for this render, Shot plan/);
    expect(films.at(-1)).toMatchObject({ title: "The Boat", brief: "A small boat crosses a wide pond." });
    fireEvent.click(screen.getByRole("button", { name: "Continue to style & materials" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to review" }));
    expect(screen.getByLabelText("Length (seconds)")).toHaveProperty("value", "30");
    expect(screen.getByLabelText("Frame")).toHaveProperty("value", "9:16");
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be sent" }));
    await screen.findByRole("region", { name: "What will be sent" });
    expect(JSON.parse(calls.find((call) => call.url.endsWith("/jobs/preview"))!.body!)).toMatchObject({
      seconds: 30, aspect: "9:16", inputs: { script: "EXT. POND\nThe boat reaches the other side.", plan: draft.productionNotes },
    });
    expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/jobs"))).toBe(false);
  });

  it("opts into Stickman Director for one Claude draft while keeping the Lemo render settings", async () => {
    const fixture = JSON.parse(readFileSync(resolve("test/fixtures/stickman-director-fold.json"), "utf8"));
    const { calls, films } = companion({
      lemo: true, episodes: true, draftReply: JSON.stringify(fixture.reply),
      renderStyle: { id: "paper-lines-fixture", name: fixture.style, group: "Animation", line: "Fixture render style." },
    });
    films[0] = { ...films[0]!, brief: fixture.concept };
    render(<LocalFilms />);
    await connect();
    fireEvent.click(screen.getByRole("button", { name: /^<b>First<\/b> film\s*1 episode$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "New episode" }));
    const dialog = within(screen.getByRole("dialog", { name: "New episode" }));
    fireEvent.change(dialog.getByLabelText("Title"), { target: { value: fixture.title } });
    fireEvent.change(dialog.getByLabelText("Brief"), { target: { value: fixture.brief } });
    fireEvent.change(dialog.getByLabelText("Output format"), { target: { value: "shorts" } });
    fireEvent.click(dialog.getByRole("button", { name: "Create episode" }));

    fireEvent.click(await screen.findByText("Draft script & shot plan"));
    const toggle = screen.getByRole("checkbox", { name: "Stickman Director" });
    const previewDraft = screen.getByRole("button", { name: "Preview draft request" });
    expect(toggle).toHaveProperty("checked", false);
    fireEvent.click(previewDraft);
    await screen.findByRole("button", { name: "Send to Claude" });
    const draftRequest = () => JSON.parse(calls.filter((call) => /\/chats\/[^/]+\/preview$/.test(call.url)).at(-1)!.body!).message;
    expect(draftRequest()).not.toContain("B1 Minimal Line Art");
    fireEvent.click(toggle);
    expect(screen.queryByRole("button", { name: "Send to Claude" })).toBeNull();
    fireEvent.click(previewDraft);
    const send = await screen.findByRole("button", { name: "Send to Claude" });
    expect(draftRequest()).toContain("B1 Minimal Line Art");
    expect(draftRequest()).toContain("30 seconds, 9:16, YouTube Shorts");
    expect(draftRequest()).toContain(fixture.concept);
    expect(within(screen.getByRole("region", { name: "What Claude will receive" })).getByText(/A folded sheet snaps open/)).toBeTruthy();
    expect(calls.filter((call) => call.url.endsWith("/chats")).map((call) => JSON.parse(call.body!))).toEqual([{ provider: "claude" }]);
    expect(calls.some((call) => call.url.endsWith("/turns"))).toBe(false);
    fireEvent.click(send);
    const plan = await screen.findByLabelText("Proposed shot plan");
    expect(plan).toHaveProperty("value", fixture.reply.productionNotes);
    expect(screen.getByLabelText("Plan for the video (optional)")).toHaveProperty("value", "Prior production notes");
    fireEvent.change(plan, { target: { value: fixture.reply.productionNotes + "\nLeave the final caption on screen." } });
    fireEvent.click(screen.getByRole("button", { name: "Apply script & shot plan" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Review draft replacements" })).getByRole("button", { name: "Confirm changes" }));
    await screen.findByText(/Applied: Script for this render, Shot plan/);
    fireEvent.click(screen.getByRole("button", { name: "Continue to style & materials" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to review" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be sent" }));
    await screen.findByRole("region", { name: "What will be sent" });
    expect(JSON.parse(calls.find((call) => call.url.endsWith("/jobs/preview"))!.body!)).toEqual({
      engine: "lemo-opuscar", style: "paper-lines-fixture", seconds: 30, aspect: "9:16", language: "en", notes: "",
      inputs: { script: fixture.reply.script, plan: fixture.reply.productionNotes + "\nLeave the final caption on screen." },
    });
    expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/jobs"))).toBe(false);
  });

  it("localizes the format picker and skippable Plan shortcut in Vietnamese", async () => {
    window.localStorage.setItem(PREFERENCE_KEY.ui, "vi");
    const { calls } = companion({ episodes: true, codexStudio: true });
    render(<LocalFilms />);
    fireEvent.change(screen.getByLabelText("Mã kết nối"), { target: { value: CODE } });
    fireEvent.click(screen.getByRole("button", { name: "Kết nối" }));
    fireEvent.click(await screen.findByRole("button", { name: /^<b>First<\/b> film\s*1 tập$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Tập mới" }));
    const form = within(screen.getByRole("dialog", { name: "Tập mới" }));
    expect(form.getByRole("option", { name: "YouTube Shorts · 30 giây · 9:16" })).toBeTruthy();
    fireEvent.change(form.getByLabelText("Tên phim"), { target: { value: "Thuyền giấy" } });
    fireEvent.click(form.getByRole("button", { name: "Tạo tập" }));
    const shortcut = await screen.findByText("Soạn kịch bản và kế hoạch cảnh quay");
    expect(shortcut.closest("details")?.open).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Tiếp tục chọn phong cách và tư liệu" }));
    fireEvent.click(screen.getByRole("button", { name: "Tiếp tục xem lại" }));
    expect(screen.getByLabelText("Độ dài (giây)")).toHaveProperty("value", "60");
    expect(screen.getByLabelText("Khung hình")).toHaveProperty("value", "16:9");
    expect(calls.filter((call) => call.method === "POST").map((call) => new URL(call.url).pathname)).toEqual(["/v1/films"]);
  });

  it("shows a bounded episode brief with the complete text in a reader", async () => {
    const { films } = companion({ lemo: true, episodes: true });
    const opening = "A kite lifts from a folded page.";
    const ending = "The kite lands by the tree.";
    const brief = `## Outline\n\n> **A kite** lifts from a [folded page](https://example.test).\n\n${"a".repeat(5000)}\n\n${ending}`;
    films[0] = { ...films[0]!, brief };
    render(<LocalFilms />);
    await connect();
    fireEvent.click(screen.getByRole("button", { name: /^<b>First<\/b> film\s*1 episode$/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Episode 1\s*<b>First<\/b> film$/ }));

    const card = await screen.findByRole("region", { name: "Episode brief" });
    expect(card.textContent).toContain(opening);
    expect(card.textContent).not.toMatch(/Outline|\*\*|https:/);
    expect(screen.queryByRole("button", { name: "Open publish kit" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit production" }).classList.contains("btn-primary")).toBe(true);
    expect(card.textContent).not.toContain(ending);
    expect(card.textContent!.length).toBeLessThan(400);
    const trigger = screen.getByRole("button", { name: "Read full brief" });
    trigger.focus();
    fireEvent.click(trigger);
    const reader = screen.getByRole("dialog", { name: "Episode brief" });
    expect(reader.textContent).toContain(brief);

    fireEvent.click(within(reader).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it.each([false, true])("makes the existing kit primary (render engine enabled: %s)", async (lemo) => {
    const platform = { title: "Paper kite", caption: "Existing caption for the paper kite.", hashtags: [] };
    const kit = { version: 1, tiktok: platform, reels: platform, shorts: platform, aiLabel: "", cover: { frameSeconds: 0, text: "A Paper Kite", reason: "Clear silhouette." } };
    const publishingText = "```dyl-publishing-kit\n" + JSON.stringify(kit) + "\n```";
    const { calls, films } = companion({ lemo, episodes: true, publishingText, jobs: [{
      id: "j1", filmId: "f1", engine: "lemo-opuscar", style: "paper", styleName: "Paper",
      seconds: 60, aspect: "9:16", status: "done", outcome: null, startedAt: "2026-01-01T00:00:00Z",
      endedAt: "2026-01-01T00:05:00Z", video: true, poster: false, log: [],
    }] });
    if (lemo) films[0] = { ...films[0]!, outputFormat: "shorts" };
    render(<LocalFilms />);
    await connect();
    fireEvent.click(screen.getByRole("button", { name: /^<b>First<\/b> film\s*1 episode$/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Episode 1\s*<b>First<\/b> film$/ }));
    const openKit = await screen.findByRole("button", { name: "Open publish kit" });
    expect(openKit.classList.contains("btn-primary")).toBe(true);
    expect(screen.getByRole("button", { name: "Watch render" })).toBeTruthy();
    const edit = screen.queryByRole("button", { name: "Edit production" });
    if (lemo) expect(edit?.classList.contains("btn-primary")).toBe(false);
    else expect(edit).toBeNull();
    fireEvent.click(openKit);
    const publishing = within(document.getElementById(openKit.getAttribute("aria-controls")!)!);
    const summary = publishing.getByText("Publish");
    await waitFor(() => expect(document.activeElement).toBe(summary));
    fireEvent(summary.closest("details")!, new Event("toggle"));
    expect((await screen.findAllByText("Existing caption for the paper kite.")).length).toBeGreaterThan(0);
    expect(publishing.getByRole("tab", { name: lemo ? "YouTube Shorts" : "TikTok", selected: true })).toBeTruthy();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("keeps the episode render watchable after a decoding error", async () => {
    const { calls } = companion({ lemo: true, episodes: true, jobs: [{
      id: "j1", filmId: "f1", engine: "lemo-opuscar", style: "paper", styleName: "Paper",
      seconds: 60, aspect: "16:9", status: "done", outcome: null, startedAt: "2026-01-01T00:00:00Z",
      endedAt: "2026-01-01T00:05:00Z", video: true, poster: false, log: [],
    }] });
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", class extends URL {
      static override createObjectURL = () => "blob:episode";
      static override revokeObjectURL = revokeObjectURL;
    });
    render(<LocalFilms />);
    await connect();
    fireEvent.click(screen.getByRole("button", { name: /^<b>First<\/b> film\s*1 episode$/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Episode 1\s*<b>First<\/b> film$/ }));
    const renderPanel = await screen.findByRole("region", { name: "Latest render" });
    expect(calls.filter((call) => call.url.endsWith("/video"))).toHaveLength(0);
    fireEvent.click(await within(renderPanel).findByRole("button", { name: "Watch render" }));
    const player = await within(renderPanel).findByLabelText("Latest episode render");
    expect(within(renderPanel).getByRole("link", { name: "Download MP4" })).toBeTruthy();
    fireEvent.error(player);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:episode");
    expect(within(renderPanel).getByRole("alert").textContent).toMatch(/Could not open the video/);
    expect(within(renderPanel).queryByRole("link", { name: "Download MP4" })).toBeNull();
    fireEvent.click(within(renderPanel).getByRole("button", { name: "Watch render" }));
    await within(renderPanel).findByLabelText("Latest episode render");
    expect(within(renderPanel).queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit production" }));
    fireEvent.click(await screen.findByRole("button", { name: "View video jobs" }));
    const jobs = screen.getByRole("heading", { name: "Videos for this film" });
    expect(document.activeElement).toBe(jobs);
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  });

  it.each(["Claude", "Codex"])("opens %s episodes in an overview with one entry into production", async (agent) => {
    const { calls } = companion({ lemo: agent === "Claude", codexStudio: agent === "Codex", episodes: true });
    render(<LocalFilms />);
    await connect();
    fireEvent.click(screen.getByRole("button", { name: /^<b>First<\/b> film\s*1 episode$/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Episode 1\s*<b>First<\/b> film$/ }));
    await screen.findByRole("heading", { name: "Episode brief" });
    expect(screen.queryByRole("heading", { name: "Plan your film" })).toBeNull();
    expect(screen.queryByText("Selected script")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit production" }));
    expect(screen.getByRole("heading", { name: "Plan your film" })).toBeTruthy();
    expect(screen.getByText("Script for this render (optional)")).toBeTruthy();
    expect(screen.getByText("Draft script & shot plan").closest("details")?.open).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Continue to style & materials" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to review" }));
    expect(screen.getByLabelText("Length (seconds)")).toHaveProperty("value", "60");
    expect(screen.getByLabelText("Frame")).toHaveProperty("value", "16:9");
    const activeEngine = agent === "Claude" ? "Claude Code" : "Codex";
    const otherEngine = agent === "Claude" ? "Codex" : "Claude Code";
    expect(screen.getByRole("button", { name: activeEngine, pressed: true })).toBeTruthy();
    const setup = screen.getByRole("button", { name: `Set up ${otherEngine}` });
    fireEvent.click(setup);
    expect(setup.getAttribute("aria-expanded")).toBe("true");
    const setupPanel = document.getElementById(setup.getAttribute("aria-controls")!)!;
    expect(within(setupPanel).getByRole("button", { name: agent === "Claude" ? "Copy: enable Codex rendering" : "Copy: start with Claude and Codex" })).toBeTruthy();
    expect(screen.getByRole("button", { name: activeEngine, pressed: true })).toBeTruthy();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("button", { name: "Film tools" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Episode overview" }));
    expect(await screen.findByRole("heading", { name: "Episode brief" })).toBeTruthy();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
  });

  it("opens new and existing films in Lemo, with film tools available on demand", async () => {
    const { calls } = companion({ lemo: true });
    render(<LocalFilms />);
    await connect();
    fireEvent.change(screen.getByRole("combobox", { name: "Open film" }), { target: { value: "f1" } });
    await settle();
    expect(screen.getByRole("tab", { name: "Make video", selected: true })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Plan your film" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Preview" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Film tools" }));
    fireEvent.click(screen.getByRole("tab", { name: "Preview" }));
    fireEvent.click(screen.getByRole("button", { name: "Film tools" }));
    expect(screen.getByRole("tab", { name: "Make video", selected: true })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "New film" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Chapter two" } });
    fireEvent.click(screen.getByRole("button", { name: "Create film" }));
    await settle();
    expect(screen.getByRole("heading", { name: "Chapter two" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Plan your film" })).toBeTruthy();
    expect(calls.filter((call) => call.method === "POST").map((call) => new URL(call.url).pathname)).toEqual(["/v1/films"]);
  });

  it("keeps workspace ids and the endpoint inside the setup disclosure, and tells an empty workspace to create a film", async () => {
    companion({ noFilms: true });
    render(<LocalFilms />);
    await connect();
    expect(document.querySelector(".local-setup summary")!.textContent).toBe("Workspace");
    expect(document.querySelector(".local-setup-panel")!.textContent).toContain("Workspace");
    expect(document.querySelector(".film-desk-empty")!.textContent).toBe("Create your first film to work on it here.");
    expect(screen.queryByLabelText("Open film")).toBeNull();
    expect(screen.getAllByRole("button", { name: "New film" })).toHaveLength(1);
    // the page heading stays in the accessibility tree once the ledger takes over
    expect(screen.getByRole("heading", { name: "Local film workspace", level: 1 })).toBeTruthy();
  });

  it("asks to open a film when the workspace has some, with the picker before New film in tab order", async () => {
    companion();
    render(<LocalFilms />);
    await connect();
    expect(document.querySelector(".film-desk-empty")!.textContent).toBe("Open a film to work on it here.");
    const row = document.querySelector(".local-shelf .proto-heading-row")!;
    const picker = within(row as HTMLElement).getByLabelText("Open film");
    const create = within(row as HTMLElement).getByRole("button", { name: "New film" });
    expect(picker.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("in Vietnamese", () => {
  withLanguagePreferences("vi");
  beforeEach(() => companion());
  it("keeps the compact theme and language controls in the header without the legacy tools menu", () => {
    render(<LocalFilms />);
    expect(document.querySelector(".proto-nav")).toBeNull();
    expect(screen.queryByText("Công cụ khác")).toBeNull();
    expect(screen.getByRole("group", { name: /Day–night theme|Sáng–tối/ }));
    expect(document.querySelector(".theme-toggle-compact button")).toBeTruthy();
    expect(screen.getByLabelText(/Interface language|Ngôn ngữ giao diện/)).toBeTruthy();
  });

  it("pins the intrinsic-size guard so long film titles/options wrap instead of widening the board", async () => {
    // Layout of this class cannot be computed in jsdom; the render contract is pinned by asserting the exact
    // guard rules the board relies on (grid children may shrink; the picker select cannot size its column).
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toContain(".local-board > * {\n  min-width: 0;\n}");
    const picker = css.match(/\.local-film-picker select \{[^}]*\}/)?.[0] ?? "";
    expect(picker).toContain("width: 100%");
    expect(picker).toContain("min-width: 0");
    expect(css).toMatch(/\.film-room-head h3 \{[^}]*overflow-wrap: anywhere/s);
  });

  it("speaks the interface language", async () => {
    render(<LocalFilms />);
    expect(screen.getByRole("heading", { name: "Không gian phim trên máy" })).toBeTruthy();
    expect(screen.getByLabelText("Mã kết nối")).toBeTruthy();
    expect(document.querySelector<HTMLElement>(".proto-banner [role=note]")!.textContent).toMatch(/Tệp phim/);
  });
});
