// @vitest-environment jsdom
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LocalFilms } from "../src/app/workspace/local/local-films";
import { withLanguagePreferences } from "./ui-language";

// Issue #81: importing a completed chat reply as script text and choosing it for films, against a fake companion.
withLanguagePreferences("en");
const CODE = "abcde-fghij-kmnpq-rstuv";
const CHAT = "chat_abcdefghijklmnopqrs";
const REPLY = "CẢNH 1  \r\nBà kể chuyện.\n\n(ghi chú)";
// synthetic film ids, built at runtime
const uuid = (d: string) => `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
const A = uuid("1");
const B = uuid("2");
type Adoption = { materialId: string; revision: number; operationId: string };
type Call = { path: string; method: string; body: Record<string, unknown> | null };

function companion({ writable = true, lostCommit = false, lostAdopt = false, commitError, planning = true, chatScript = null as null | { materialId: string; title: string; revision: number; sha256: string } }: { writable?: boolean; planning?: boolean; lostCommit?: boolean; lostAdopt?: boolean; commitError?: string; chatScript?: null | { materialId: string; title: string; revision: number; sha256: string } } = {}) {
  const calls: Call[] = [];
  const films = [
    { id: A, title: "Film A", brief: "a" },
    { id: B, title: "Film B", brief: "b" },
  ];
  const materials: { id: string; title: string; createdAt: string; revisions: { n: number; sha256: string; bytes: number; createdAt: string; available: boolean; source: object; text: string }[] }[] = [];
  const adoptions: Record<string, Adoption> = {};
  const ops: Record<string, { operationId: string; replayed: boolean; outcome: object; request: string }> = {};
  const candidates: Record<string, { body: Record<string, unknown> }> = {};
  let chatState = { id: CHAT, filmId: A, status: "starting", problem: null, turns: [] as object[] };
  const json = (status: number, body: object) => new Response(JSON.stringify({ companion: "dyl-film-companion", ...body }), { status, headers: { "content-type": "application/json" } });
  const change = (filmId: string, to: Adoption | null) => {
    const from = adoptions[filmId] ?? null;
    if (to) adoptions[filmId] = to;
    else delete adoptions[filmId];
    return { filmId, from, to };
  };
  const record = (opId: string, request: string, run: () => object) => {
    const known = ops[opId];
    if (known) return known.request === request ? json(200, { operation: { ...known, replayed: true } }) : json(409, { error: "operation-conflict" });
    const op = { operationId: opId, replayed: false, outcome: run(), request };
    ops[opId] = op;
    return json(200, { operation: op });
  };
  const view = () => ({ state: "ok", writable, materials: materials.map((m) => ({ ...m, revisions: m.revisions.map(({ text, ...r }) => r) })), adoptions });
  const respond = (c: Call): Response => {
    const p = c.path, b = c.body ?? {};
    if (p === "/v1/film-companion") return json(200, { version: 1, chat: true, execution: false, materials: true, scriptContext: planning, shotPlans: planning });
    if (p === "/v1/workspace") return json(200, { version: 1, workspace: { id: "ws", skillPack: { name: "p", version: "1" } }, films: films.map(({ id, title }) => ({ id, title })) });
    let m = /^\/v1\/films\/([^/]+)$/.exec(p);
    if (m) return json(200, { film: films.find((f) => f.id === m![1]) });
    m = /^\/v1\/films\/([^/]+)\/chats$/.exec(p);
    if (m) return (chatState = { ...chatState, filmId: m[1]!, status: "starting", turns: [] }), json(202, { chat: { ...chatState, ...((b as { includeScript?: boolean }).includeScript && chatScript ? { script: chatScript } : {}) } });
    if (p === `/v1/chats/${CHAT}`) {
      if (chatState.status === "starting") chatState = { ...chatState, status: "ready" };
      else if (chatState.status === "running") chatState = { ...chatState, status: "ready", turns: [{ index: 0, message: "Viết cảnh mở đầu", responseLanguage: "vi", reply: REPLY, outcome: "completed", problem: null }] };
      return json(200, { chat: { ...chatState, ...(chatScript ? { script: chatScript } : {}) } });
    }
    if (p === `/v1/chats/${CHAT}/preview`) return json(200, { preview: { instructions: "I", input: "IN", contextId: "ctx" } });
    if (p === `/v1/chats/${CHAT}/turns`) return (chatState = { ...chatState, status: "running", turns: [{ index: 0, message: "Viết cảnh mở đầu", responseLanguage: "vi", reply: "", outcome: "running", problem: null }] }), json(202, { chat: chatState });
    if (p === `/v1/chats/${CHAT}/close`) return json(200, { closed: true });
    if (p === `/v1/script-materials`) return json(200, { materials: view() });
    m = /^\/v1\/script-materials\/([^/]+)\/revisions\/(\d+)$/.exec(p);
    if (m) return json(200, { text: materials.find((x) => x.id === m![1])!.revisions[Number(m[2]) - 1]!.text });
    if (p === `/v1/chats/${CHAT}/turns/0/import-preview`) {
      const id = `cand-${Object.keys(candidates).length + 1}`;
      candidates[id] = { body: b };
      const d = b.destination as { kind: string };
      return json(200, { preview: { candidateId: id, text: REPLY, sha256: "s".repeat(64), bytes: 40, effect: { material: d.kind === "new" ? "created" : "revised", revision: 1, adoption: b.adopt ? { filmId: A, from: adoptions[A] ?? null, to: { materialId: null, revision: 1 } } : null } } });
    }
    if (p === "/v1/script-materials/commit") {
      if (commitError) return json(409, { error: commitError });
      const res = record(b.operationId as string, String(b.candidateId), () => {
        const cand = candidates[b.candidateId as string]!.body;
        const id = `33333333-3333-4333-8333-3333333333${materials.length}`;
        materials.push({ id, title: (cand.destination as { title: string }).title, createdAt: "t", revisions: [{ n: 1, sha256: "s".repeat(64), bytes: 40, createdAt: "t", available: true, source: { filmId: A, turnIndex: 0, responseLanguage: "vi" }, text: REPLY }] });
        return { materialId: id, revision: 1, material: "created", adoption: cand.adopt ? change(A, { materialId: id, revision: 1, operationId: b.operationId as string }) : null };
      });
      if (lostCommit && calls.filter((x) => x.path === "/v1/script-materials/commit").length === 1) throw new TypeError("network lost");
      return res;
    }
    m = /^\/v1\/films\/([^/]+)\/script$/.exec(p);
    if (m) {
      const filmId = m[1]!;
      if (JSON.stringify(b.expectedAdoption ?? null) !== JSON.stringify(adoptions[filmId] ?? null) && !ops[b.operationId as string]) return json(409, { error: "stale" });
      const res = record(b.operationId as string, JSON.stringify(b), () => ({ materialId: b.materialId, revision: b.revision, material: null, adoption: change(filmId, { materialId: b.materialId as string, revision: b.revision as number, operationId: b.operationId as string }) }));
      if (lostAdopt && calls.filter((x) => /\/script$/.test(x.path)).length === 1) throw new TypeError("network lost");
      return res;
    }
    m = /^\/v1\/script-operations\/([^/]+)\/undo$/.exec(p);
    if (m) {
      const target = ops[m[1]!]!.outcome as { adoption: { filmId: string; from: Adoption | null; to: Adoption } };
      if (JSON.stringify(adoptions[target.adoption.filmId] ?? null) !== JSON.stringify(target.adoption.to)) return json(409, { error: "undo-conflict" });
      return record(b.operationId as string, `undo:${m[1]}`, () => ({ materialId: null, revision: null, material: null, adoption: change(target.adoption.filmId, target.adoption.from) }));
    }
    m = /^\/v1\/script-operations\/([^/]+)$/.exec(p);
    if (m) return ops[m[1]!] ? json(200, { operation: { ...ops[m[1]!], replayed: true } }) : json(404, { error: "operation-unknown" });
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
  return { calls, adoptions, materials };
}
const settle = () => act(async () => {});
const poll = () => act(() => new Promise((r) => setTimeout(r, 750)));
async function connectAndOpen(title: string, strict = false) {
  render(strict ? <StrictMode><LocalFilms /></StrictMode> : <LocalFilms />);
  fireEvent.change(screen.getByLabelText("Connection code"), { target: { value: CODE } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await settle();
  await openFilm(title);
}
async function openFilm(title: string) {
  fireEvent.click(screen.getByRole("button", { name: `Open ${title}` }));
  await settle();
  await settle();
  // The film room keeps the working view across a film switch; tests that read the script use the script view,
  // reached the way a user reaches it.
  fireEvent.click(screen.getByRole("tab", { name: "Script" }));
  await settle();
}
async function chatWithReply() {
  // The agent is mounted beside the surface; the chat itself still starts explicitly.
  fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
  await settle();
  await poll();
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Viết cảnh mở đầu" } });
  fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await settle();
  await poll();
}
async function importNew(title: string) {
  fireEvent.click(screen.getByRole("button", { name: "Import as script…" }));
  await settle();
  fireEvent.change(screen.getByLabelText("Material title"), { target: { value: title } });
  fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
  await settle();
}
const filmScript = () => document.querySelector("[data-film-script]")!.getAttribute("data-film-script");
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("script materials", () => {
  it("previews the whole reply exactly, imports it on explicit request and pins it for the film", async () => {
    const { calls } = companion();
    await connectAndOpen("Film A");
    expect(filmScript()).toBe("none");
    await chatWithReply();
    await importNew("Kịch bản mưa");
    expect(document.querySelector('[data-import-preview="text"]')!.textContent).toBe(REPLY);
    expect(screen.getByText(/The whole reply below, exactly as shown in the chat/)).toBeTruthy();
    expect(document.querySelector("[data-import-effect]")!.getAttribute("data-import-effect")).toBe("created");
    // any edit hides the preview; nothing is committed without Import
    fireEvent.change(screen.getByLabelText("Material title"), { target: { value: "Kịch bản mưa 2" } });
    expect(document.querySelector('[data-import-preview="text"]')).toBeNull();
    expect((screen.getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await settle();
    await settle();
    expect(screen.getByText(/Saved as revision 1\. This film now uses it\./)).toBeTruthy();
    expect(filmScript()).toMatch(/@1$/);
    expect(screen.getByText(/This film uses Kịch bản mưa 2 · r1/)).toBeTruthy();
    // ids and choices only: no text, path or provenance leaves the page
    const sent = calls.filter((c) => c.method === "POST" && c.path.includes("script") || c.path.includes("import-preview"));
    for (const c of sent) expect(JSON.stringify(c.body)).not.toMatch(/CẢNH|filmId|path|source/);
  });

  it("a lost answer is checked, and only the same request is sent again", async () => {
    const { calls } = companion({ lostCommit: true });
    await connectAndOpen("Film A");
    await chatWithReply();
    await importNew("T");
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/may have been saved/);
    fireEvent.click(screen.getByRole("button", { name: "Send the same request again" }));
    await settle();
    await settle();
    const commits = calls.filter((c) => c.path === "/v1/script-materials/commit").map((c) => c.body);
    expect(commits).toHaveLength(2);
    expect(commits[1]).toEqual(commits[0]);
    expect(screen.getByText(/already recorded earlier/)).toBeTruthy();
    expect(filmScript()).toMatch(/@1$/);
  });

  it("while an import's outcome is unknown, no new intent can be made: only Check or exactly the same request", async () => {
    const { calls } = companion({ lostCommit: true });
    await connectAndOpen("Film A");
    await chatWithReply();
    await importNew("T");
    fireEvent.click(screen.getByLabelText(/Use it for this film/));
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/may have been saved/);
    // the request is frozen: no new preview, destination, film choice, import or close
    for (const name of ["Preview import", "Import", "Close"]) expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    for (const label of ["Material title", "Use it for this film"]) expect(screen.getByLabelText(new RegExp(label)).matches(":disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await settle();
    expect(calls.filter((c) => c.path === "/v1/script-materials/commit")).toHaveLength(1);
    expect(calls.filter((c) => c.path.endsWith("/import-preview"))).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Send the same request again" }));
    await settle();
    await settle();
    const commits = calls.filter((c) => c.path === "/v1/script-materials/commit").map((c) => c.body);
    expect(commits).toHaveLength(2);
    expect(commits[1]).toEqual(commits[0]);
    expect(screen.getByText(/Saved as revision 1\./)).toBeTruthy();
    expect(filmScript()).toBe("none");
  });

  it("Check reconciles a lost answer under StrictMode", async () => {
    const { calls } = companion({ lostCommit: true });
    await connectAndOpen("Film A", true);
    await chatWithReply();
    await importNew("T");
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await settle();
    await settle();
    expect(calls.some((c) => c.method === "GET" && c.path.startsWith("/v1/script-operations/"))).toBe(true);
    expect(screen.getByText(/Saved as revision 1\. This film now uses it\./)).toBeTruthy();
    expect(calls.filter((c) => c.path === "/v1/script-materials/commit")).toHaveLength(1);
  });

  it("a film's pending choice blocks new choices and Undo until it is checked", async () => {
    const { calls, adoptions } = companion({ lostAdopt: true });
    await connectAndOpen("Film A");
    await chatWithReply();
    await importNew("Chung");
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await settle();
    await settle();
    const m = adoptions[A]!.materialId;
    await openFilm("Film B");
    fireEvent.change(screen.getByLabelText("Use another script revision"), { target: { value: `${m}@1` } });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Use this revision for this film" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/may have been saved/);
    expect((screen.getByLabelText("Use another script revision") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Use this revision for this film" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await settle();
    await settle();
    expect(filmScript()).toBe(`${m}@1`);
    expect(calls.filter((c) => /\/script$/.test(c.path))).toHaveLength(1);
  });

  it("a second film uses the same revision; undo puts back only that film's earlier choice", async () => {
    const { adoptions } = companion();
    await connectAndOpen("Film A");
    await chatWithReply();
    await importNew("Chung");
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await settle();
    await settle();
    const a = { ...adoptions[A] };
    await openFilm("Film B");
    expect(document.querySelector(".film-room-head h3")!.textContent).toBe("Film B");
    expect(filmScript()).toBe("none");
    fireEvent.change(screen.getByLabelText("Use another script revision"), { target: { value: `${a.materialId}@1` } });
    await settle();
    expect(document.querySelector('[data-choice-preview="text"]')!.textContent).toBe(REPLY);
    fireEvent.click(screen.getByRole("button", { name: "Use this revision for this film" }));
    await settle();
    await settle();
    expect(adoptions[B]).toMatchObject({ materialId: a.materialId, revision: 1 });
    fireEvent.click(screen.getByRole("button", { name: /Undo: go back to no script/ }));
    await settle();
    await settle();
    expect(adoptions[B]).toBeUndefined();
    expect(filmScript()).toBe("none");
    expect(adoptions[A]).toEqual(a);
  });

  it("refusals are named and a read-only store offers no import", async () => {
    companion({ commitError: "stale" });
    await connectAndOpen("Film A");
    await chatWithReply();
    await importNew("T");
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/changed since the preview/);
    cleanup();
    vi.unstubAllGlobals();
    companion({ writable: false });
    await connectAndOpen("Film A");
    await chatWithReply();
    fireEvent.click(screen.getByRole("button", { name: "Import as script…" }));
    await settle();
    expect(screen.queryByRole("button", { name: "Preview import" })).toBeNull();
    expect(screen.getAllByText(/read-only/).length).toBeGreaterThan(0);
  });
});

// ---- script→plan continuity (explicit intent through the mounted agent panel only) ----
describe("script→plan intent", () => {
  const documents0checkboxes = () => [...document.querySelectorAll("input[type=checkbox]")].map((c) => (c.closest("label")?.textContent || "").slice(0, 42));
  const dumpAll = () => ({ cb: documents0checkboxes(), notice: !!document.querySelector("[data-plan-intent-notice]") });

  // the fixture's own material id shape (line 75): "33333333-3333-4333-8333-33333333333" + materials.length
  const MAT0 = "33333333-3333-4333-8333-33333333333" + 0;
  const MAT1 = "34444444-4444-4444-8444-44444444444" + 1;
  const chatScriptOfA = { materialId: MAT0, title: "Kịch bản mưa", revision: 1, sha256: "s".repeat(64) };
  const fullDeskRound = async (opts: Parameters<typeof companion>[0] = {}) => {
    // seed a script material the real way: reply → Import → adopt (only real endpoints, so the intent's
    // identity film/material/revision/sha256/operationId is exactly what a click would carry)
    const { calls, materials } = companion(opts);
    await connectAndOpen("Film A");
    await chatWithReply();
    await importNew("Kịch bản mưa");
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await settle();
    await settle();
    return { calls, materials };
  };

  it("with a chat sharing exactly this snapshot it offers the task without overwriting the draft", async () => {
    // a chat already sharing THIS film's current snapshot (the real companion binds it at start; fixture stands in)
    const { calls } = await fullDeskRound({ chatScript: { materialId: `33333333-3333-4333-8333-33333333333${1 - 1}`.replace("33333333-3333-4333-8333-33333333333", `33333333-3333-4333-8333-3333333333`), title: "Kịch bản mưa", revision: 1, sha256: "s".repeat(64) } });
    const chatsBefore = calls.filter((c) => c.path.endsWith("/chats")).length;
    expect(screen.getByText(/Shares the brief and the selected script/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "keep me" } });
    const callsAtClick = calls.length;
    fireEvent.click(screen.getByRole("button", { name: /Plan shots from this script/ }));
    await settle();
    expect((screen.getByLabelText(/Ask Codex to/) as HTMLSelectElement).value).toBe("shot-plan");
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("keep me");
    // the intent must not start/send anything: the only post-click traffic is its own plain material recheck
    const postClick = calls.slice(callsAtClick);
    postClick.forEach((c) => { expect(c.method).toBe("GET"); expect(c.path).toContain("/script-materials"); });
    expect(postClick.some((c) => c.path.includes("/turns") || c.path.endsWith("/chats"))).toBe(false);
  });

  it("with the chat pinned to a different snapshot it explains and requires a new explicit intent", async () => {
    const { calls } = await fullDeskRound({ chatScript: { materialId: MAT1, title: "Another script", revision: 2, sha256: "x".repeat(64) } });
    const chatsBefore = calls.filter((c) => c.path.endsWith("/chats")).length;
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "kept draft again" } });
    const callsAtClick = calls.length;
    fireEvent.click(screen.getByRole("button", { name: /Plan shots from this script/ }));
    await settle();
    expect(screen.getByText(/pinned to Another script · r2, not the requested Kịch bản mưa · r1/)).toBeTruthy();
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("kept draft again");
    const preview = screen.getByRole("button", { name: "Preview what will be shared" }) as HTMLButtonElement;
    expect(preview.disabled).toBe(true);
    // the explicit recovery action restores the ordinary compose without touching the draft
    fireEvent.click(screen.getByRole("button", { name: /Use ordinary chat/ }));
    await settle();
    expect(((screen.getByLabelText(/Ask Codex to/) as HTMLSelectElement).value)).toBe("chat");
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("kept draft again");
    const postClickA = calls.slice(callsAtClick);
    postClickA.forEach((c) => { expect(c.method).toBe("GET"); expect(c.path).toContain("/script-materials"); });
    expect(postClickA.some((c) => c.path.includes("/turns") || c.path.endsWith("/chats"))).toBe(false);
  });

  it("the start snapshot stays authoritative: the setup is applied, then the start returns a matched script", async () => {
    // the fixture's start pins the SAME identity the request carries (a real chat start binds the current selection)
    const { calls } = await fullDeskRound({ chatScript: { materialId: `33333333-3333-4333-8333-33333333333${1 - 1}`.replace("33333333-3333-4333-8333-33333333333", `33333333-3333-4333-8333-3333333333`), title: "Kịch bản mưa", revision: 1, sha256: "s".repeat(64) } });
    // end the existing chat explicitly first; the intent then applies to the unstarted compose
    fireEvent.click(screen.getByRole("button", { name: "End chat" }));
    await settle();
    await settle();
    // request the planning setup: composition settings only, no network side effect
    const callsBeforeRequest = calls.length;
    fireEvent.click(screen.getByRole("button", { name: /Plan shots from this script/ }));
    await settle();
    expect((screen.getByLabelText(/Also share this film's selected script/) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/Planning request: /)).toBeTruthy();
    const postRequest = calls.slice(callsBeforeRequest);
    postRequest.forEach((c) => { expect(c.method).toBe("GET"); expect(c.path).toContain("/script-materials"); });
    expect(postRequest.some((c) => c.path.includes("/chats") || c.path.includes("/turns"))).toBe(false);
    // the compose has no message field until a chat exists; the settings hold through the explicit start
    expect(screen.queryByLabelText("Message")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
    await settle();
    await poll();
    // the fixture keeps the requested snapshot (material+revision+sha256), so the authored start matched:
    // the applied notice shifts to the chat context binding that the start returned (materialId@revision)
    expect((screen.getByLabelText(/Ask Codex to/) as HTMLSelectElement).value).toBe("shot-plan");
    expect(document.querySelector("[data-chat-context]")?.getAttribute("data-chat-context")).toMatch(/@1$/);
    expect(document.querySelector("[data-chat-context]")?.getAttribute("data-chat-context")).toMatch(/^33333333-3333-4333-8333-3333333333[0-9]@1$/);
    // every turn traffic was the round's own: one POST to turn and one associated read
    expect(calls.filter((c) => c.path.includes("/turns")).length).toBeLessThanOrEqual(2);
  });

  const planAction = () => screen.queryByRole("button", { name: /Plan shots from this script/ });
  const reopen = async () => {
    await openFilm("Film B");
    await openFilm("Film A");
  };

  it("moves focus into the agent panel, as its opener does, so the drawer is not left behind the focus", async () => {
    await fullDeskRound();
    fireEvent.click(planAction()!);
    await settle();
    await act(() => new Promise((r) => requestAnimationFrame(() => r(undefined))));
    expect(document.activeElement).toBe(document.querySelector(".desk-agent"));
  });

  it("an older companion, a film without a script and an unavailable revision offer no planning action", async () => {
    const older = companion({ planning: false });
    await connectAndOpen("Film A");
    await chatWithReply();
    await importNew("Kịch bản mưa");
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await settle();
    await settle();
    expect(filmScript()).toMatch(/@1$/);
    expect(planAction()).toBeNull();
    cleanup();
    expect(older.calls.some((c) => c.path === "/v1/script-materials")).toBe(true);

    const { materials } = await fullDeskRound();
    expect(planAction()).toBeTruthy();
    await openFilm("Film B");
    expect(planAction()).toBeNull();
    materials[0]!.revisions[0]!.available = false;
    await openFilm("Film A");
    expect(filmScript()).toMatch(/@1$/);
    expect(planAction()).toBeNull();
  });

  it("a film change cancels the request: coming back applies nothing", async () => {
    await fullDeskRound();
    fireEvent.click(screen.getByRole("button", { name: "End chat" }));
    await settle();
    fireEvent.click(planAction()!);
    await settle();
    expect((screen.getByLabelText(/Also share this film/) as HTMLInputElement).checked).toBe(true);
    await reopen();
    expect((screen.getByLabelText(/Also share this film/) as HTMLInputElement).checked).toBe(false);
    expect(document.querySelector("[data-plan-intent-notice]")).toBeNull();
  });
});
