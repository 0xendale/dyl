// @vitest-environment jsdom
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LocalFilms } from "../src/app/workspace/local/local-films";
import { withLanguagePreferences } from "./ui-language";
import { PHOTOGRAPH_FILM } from "../src/lib/photo-study";

// Issue #85: shot-plan task turns and retained shot plans, against a fake companion with both stores.
withLanguagePreferences("en");
const CODE = "abcde-fghij-kmnpq-rstuv";
const CHAT = "chat_abcdefghijklmnopqrs";
const uuid = (d: string) => `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
const A = uuid("1");
const B = uuid("2");
const SCRIPT_M = uuid("3");
const SHA1 = "a".repeat(64);
const SHA2 = "b".repeat(64);
const PLAN = "Shot 1 · 3.0\r\nAction: bà ngồi.";
type Adoption = { materialId: string; revision: number; operationId: string };
type Call = { path: string; method: string; body: Record<string, unknown> | null };
type Mat = { id: string; title: string; createdAt: string; revisions: { n: number; sha256: string; bytes: number; createdAt: string; available: boolean; source: Record<string, unknown>; text: string }[] };

function companion({ shotPlans = true, lostPlanCommit = false, holdPreview = false, filmScriptForA = { revision: 1, sha: SHA1 }, planState = "ok", planWritable = true, replies = [] }: { replies?: string[]; shotPlans?: boolean; lostPlanCommit?: boolean; holdPreview?: boolean; filmScriptForA?: { revision: number; sha: string } | null; planState?: string; planWritable?: boolean } = {}) {
  const calls: Call[] = [];
  const held: (() => void)[] = [];
  const films = [
    { id: A, title: "Film A", brief: "a" },
    { id: B, title: "Film B", brief: "b" },
  ];
  // scripts store: one material with r1 (SHA1) and r2 (SHA2); film A uses `filmScriptForA`
  const scripts = { materials: [{ id: SCRIPT_M, title: "Kịch bản", createdAt: "t", revisions: [1, 2].map((n) => ({ n, sha256: n === 1 ? SHA1 : SHA2, bytes: 5, createdAt: "t", available: true, source: { filmId: A, turnIndex: 0, responseLanguage: "vi" } })) }], adoptions: filmScriptForA ? { [A]: { materialId: SCRIPT_M, revision: filmScriptForA.revision, operationId: uuid("4") } } : {} };
  const plans = { materials: [] as Mat[], adoptions: {} as Record<string, Adoption>, ops: {} as Record<string, { operationId: string; replayed: boolean; outcome: Record<string, unknown>; request: string }>, candidates: {} as Record<string, Record<string, unknown>> };
  let chat = { id: CHAT, filmId: A, status: "starting", problem: null, turns: [] as Record<string, unknown>[], script: null as object | null };
  const json = (status: number, body: object) => new Response(JSON.stringify({ companion: "dyl-film-companion", ...body }), { status, headers: { "content-type": "application/json" } });
  const change = (filmId: string, to: Adoption | null) => {
    const from = plans.adoptions[filmId] ?? null;
    if (to) plans.adoptions[filmId] = to;
    else delete plans.adoptions[filmId];
    return { filmId, from, to };
  };
  const record = (opId: string, request: string, run: () => Record<string, unknown>) => {
    const known = plans.ops[opId];
    if (known) return known.request === request ? json(200, { operation: { ...known, replayed: true } }) : json(409, { error: "operation-conflict" });
    plans.ops[opId] = { operationId: opId, replayed: false, outcome: run(), request };
    return json(200, { operation: plans.ops[opId] });
  };
  const respond = (c: Call): Response => {
    const p = c.path, b = c.body ?? {};
    if (p === "/v1/film-companion") return json(200, { version: 1, chat: true, execution: false, materials: true, scriptContext: true, ...(shotPlans ? { shotPlans: true } : {}) });
    if (p === "/v1/workspace") return json(200, { version: 1, workspace: { id: "ws", skillPack: { name: "p", version: "1" } }, films: films.map(({ id, title }) => ({ id, title })) });
    let m = /^\/v1\/films\/([^/]+)$/.exec(p);
    if (m) return json(200, { film: films.find((f) => f.id === m![1]) });
    m = /^\/v1\/films\/([^/]+)\/chats$/.exec(p);
    if (m) return (chat = { ...chat, filmId: m[1]!, status: "starting", turns: [], script: b.includeScript ? { materialId: SCRIPT_M, title: "Kịch bản", revision: 1, sha256: SHA1 } : null }), json(202, { chat });
    if (p === `/v1/chats/${CHAT}`) {
      if (chat.status === "starting") chat = { ...chat, status: "ready" };
      else if (chat.status === "running") chat = { ...chat, status: "ready", turns: chat.turns.map((t) => ({ ...t, reply: t.task ? (replies[t.index as number] ?? PLAN) : "Chỉ trò chuyện.", outcome: "completed" })) };
      return json(200, { chat });
    }
    if (p === `/v1/chats/${CHAT}/preview`) return json(200, { preview: { instructions: "I", input: `${b.task === "shot-plan" ? "Task (shot plan, DYL guidance …):\n<<<\nGUIDANCE\n>>>\n\n" : ""}Reply in English.\n\n${b.message}`, contextId: `ctx:${b.task ?? "chat"}:${b.message}` } });
    if (p === `/v1/chats/${CHAT}/turns`) return (chat = { ...chat, status: "running", turns: [...chat.turns, { index: chat.turns.length, message: b.message, responseLanguage: "en", reply: "", outcome: "running", problem: null, ...(b.task === "shot-plan" || b.task === "timeline" ? { task: b.task } : {}) }] }), json(202, { chat });
    if (p === "/v1/script-materials") return json(200, { materials: { state: "ok", writable: true, materials: scripts.materials, adoptions: scripts.adoptions } });
    if (p === "/v1/shot-plans" && planState !== "ok") return json(200, { materials: { state: planState, writable: false, problemCount: 1, materials: [], adoptions: {} } });
    if (p === "/v1/shot-plans") return json(200, { materials: { state: "ok", writable: planWritable, materials: plans.materials.map((x) => ({ ...x, revisions: x.revisions.map(({ text, ...r }) => r) })), adoptions: plans.adoptions } });
    if (/^\/v1\/script-materials\/[^/]+\/revisions\/\d+$/.test(p)) return json(200, { text: "CẢNH 1" });
    m = /^\/v1\/shot-plans\/([^/]+)\/revisions\/(\d+)$/.exec(p);
    if (m) return json(200, { text: plans.materials.find((x) => x.id === m![1])!.revisions[Number(m[2]) - 1]!.text });
    m = /^\/v1\/chats\/[^/]+\/turns\/(\d+)\/plan-preview$/.exec(p);
    if (m) {
      const id = uuid(String(Object.keys(plans.candidates).length + 5));
      plans.candidates[id] = b;
      return json(200, { preview: { candidateId: id, text: PLAN, sha256: "c".repeat(64), bytes: 30, effect: { material: "created", revision: 1, adoption: b.adopt ? { filmId: A, from: plans.adoptions[A] ?? null, to: { materialId: null, revision: 1 } } : null } } });
    }
    if (p === "/v1/shot-plans/commit") {
      const res = record(b.operationId as string, String(b.candidateId), () => {
        const cand = plans.candidates[b.candidateId as string]!;
        const id = uuid("9");
        plans.materials.push({ id, title: (cand.destination as { title: string }).title, createdAt: "t", revisions: [{ n: 1, sha256: "c".repeat(64), bytes: 30, createdAt: "t", available: true, source: { filmId: A, turnIndex: 0, responseLanguage: "en", script: { materialId: SCRIPT_M, revision: 1, sha256: SHA1, operationId: uuid("4") } }, text: PLAN }] });
        return { materialId: id, revision: 1, material: "created", adoption: cand.adopt ? change(A, { materialId: id, revision: 1, operationId: b.operationId as string }) : null };
      });
      if (lostPlanCommit && calls.filter((x) => x.path === "/v1/shot-plans/commit").length === 1) throw new TypeError("network lost");
      return res;
    }
    m = /^\/v1\/films\/([^/]+)\/shot-plan$/.exec(p);
    if (m) {
      const filmId = m[1]!;
      return record(b.operationId as string, JSON.stringify(b), () => ({ materialId: b.materialId, revision: b.revision, material: null, adoption: change(filmId, { materialId: b.materialId as string, revision: b.revision as number, operationId: b.operationId as string }) }));
    }
    m = /^\/v1\/shot-plan-operations\/([^/]+)\/undo$/.exec(p);
    if (m) {
      const target = plans.ops[m[1]!]!.outcome as { adoption: { filmId: string; from: Adoption | null; to: Adoption } };
      if (JSON.stringify(plans.adoptions[target.adoption.filmId] ?? null) !== JSON.stringify(target.adoption.to)) return json(409, { error: "undo-conflict" });
      return record(b.operationId as string, `undo:${m[1]}`, () => ({ materialId: null, revision: null, material: null, adoption: change(target.adoption.filmId, target.adoption.from) }));
    }
    m = /^\/v1\/shot-plan-operations\/([^/]+)$/.exec(p);
    if (m) return plans.ops[m[1]!] ? json(200, { operation: { ...plans.ops[m[1]!], replayed: true } }) : json(404, { error: "operation-unknown" });
    return json(404, { error: "not-found" });
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const c: Call = { path: new URL(input).pathname, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : null };
      calls.push(c);
      const r = respond(c);
      if (holdPreview && c.path.endsWith("/preview")) await new Promise<void>((x) => held.push(x));
      return r;
    }),
  );
  return { calls, plans, release: () => held.shift()?.() };
}
const settle = () => act(async () => {});
const poll = () => act(() => new Promise((r) => setTimeout(r, 750)));
async function connect(strict = false) {
  render(strict ? <StrictMode><LocalFilms /></StrictMode> : <LocalFilms />);
  fireEvent.change(screen.getByLabelText("Connection code"), { target: { value: CODE } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await settle();
}
async function openFilm(title: string) {
  // On a wide window the shelf is the card list; on the title's first (card) occurrence the list keeps no option.
  fireEvent.click(screen.getByRole("button", { name: `Open ${title}` }));
  await settle();
  await settle();
  // Same film-room tab rule as the script-materials tests: the script view is a tab.
  fireEvent.click(screen.getByRole("tab", { name: "Script" }));
  await settle();
}
async function startChat(withScript = true) {
  // the agent pane is mounted beside the surface, no tab switch needed
  if (withScript) fireEvent.click(screen.getByLabelText(/Also share this film's selected script/));
  fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
  await settle();
  await poll();
}
const planTask = () => screen.queryByLabelText("Ask Codex to") as HTMLSelectElement | null;
async function sendPlanTurn(message = "Lập kế hoạch") {
  fireEvent.change(planTask()!, { target: { value: "shot-plan" } });
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: message } });
  fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await settle();
  await poll();
}
async function savePlan(title = "Kế hoạch A") {
  fireEvent.click(screen.getByRole("button", { name: "Save as shot plan…" }));
  await settle();
  fireEvent.change(screen.getByLabelText("Plan title"), { target: { value: title } });
  fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  await settle();
  await settle();
}
const planAttr = () => document.querySelector("[data-film-plan]")?.getAttribute("data-film-plan");
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("shot plans", () => {
  it("planning stays visible but disabled in a brief-only chat, usable when the script is shared; ordinary messages send no task", async () => {
    const { calls } = companion();
    await connect();
    await openFilm("Film A");
    await startChat(false);
    const plan = [...planTask()!.options].find((o) => o.value === "shot-plan")!;
    expect(plan.disabled).toBe(true);
    expect(plan.textContent).toMatch(/needs a chat sharing a script/);
    fireEvent.click(screen.getByRole("button", { name: "End chat" }));
    await settle();
    await startChat(true);
    expect(planTask()!.value).toBe("chat");
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Xin chào" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
    await settle();
    expect(calls.filter((c) => c.path.endsWith("/preview")).at(-1)!.body).toEqual({ message: "Xin chào", responseLanguage: "en" });
    // choosing the task invalidates that preview at once; the new preview shows the guidance
    fireEvent.change(planTask()!, { target: { value: "shot-plan" } });
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
    await settle();
    expect(calls.filter((c) => c.path.endsWith("/preview")).at(-1)!.body).toEqual({ message: "Xin chào", responseLanguage: "en", task: "shot-plan" });
    expect(document.querySelector('[data-preview="input"]')!.textContent).toContain("Task (shot plan");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settle();
    expect(calls.filter((c) => c.path.endsWith("/turns")).at(-1)!.body).toEqual({ contextId: "ctx:shot-plan:Xin chào", message: "Xin chào", responseLanguage: "en", task: "shot-plan" });
  });

  it("a preview answered after the task changed is not sendable", async () => {
    const { release, calls } = companion({ holdPreview: true });
    await connect();
    await openFilm("Film A");
    await startChat(true);
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
    await settle();
    fireEvent.change(planTask()!, { target: { value: "shot-plan" } }); // changed while the preview is in flight
    release();
    await settle();
    expect(document.querySelector('[data-preview="input"]')).toBeNull();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    expect(calls.some((c) => c.path.endsWith("/turns"))).toBe(false);
  });

  it("a plan turn is saved as a shot plan only, through the plan store, and shows where it came from", async () => {
    const { calls } = companion();
    await connect();
    await openFilm("Film A");
    await startChat(true);
    await sendPlanTurn();
    expect(screen.queryByRole("button", { name: "Import as script…" })).toBeNull();
    await savePlan();
    expect(screen.getByText(/Saved as revision 1\. This film now uses it\./)).toBeTruthy();
    expect(planAttr()).toBe(`${uuid("9")}@1`);
    expect(document.querySelector("[data-plan-source]")!.getAttribute("data-plan-source")).toBe("match");
    expect(screen.getByText(/Planned from the script “Kịch bản” · r1/)).toBeTruthy();
    expect(calls.some((c) => c.path.includes("/import-preview") || c.path === "/v1/script-materials/commit")).toBe(false);
    for (const c of calls.filter((x) => x.method === "POST")) expect(JSON.stringify(c.body)).not.toMatch(/Shot 1|"script"|sha256/);
  });

  it("the plan section tells a different or unknown current script apart, without changing the plan", async () => {
    companion({ filmScriptForA: { revision: 2, sha: SHA2 } });
    await connect();
    await openFilm("Film A");
    await startChat(true);
    await sendPlanTurn();
    await savePlan();
    expect(document.querySelector("[data-plan-source]")!.getAttribute("data-plan-source")).toBe("differs");
    expect(planAttr()).toBe(`${uuid("9")}@1`);
  });

  it("a lost plan answer is checked in the plan store and retried only as the same request, under StrictMode", async () => {
    const { calls } = companion({ lostPlanCommit: true });
    await connect(true);
    await openFilm("Film A");
    await startChat(true);
    await sendPlanTurn();
    await savePlan();
    expect(screen.getByRole("alert").textContent).toMatch(/may have been saved/);
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await settle();
    await settle();
    expect(calls.some((c) => c.method === "GET" && c.path.startsWith("/v1/shot-plan-operations/"))).toBe(true);
    expect(calls.some((c) => c.path.startsWith("/v1/script-operations/"))).toBe(false);
    expect(screen.getByText(/Saved as revision 1/)).toBeTruthy();
  });

  it("two films pin the same plan independently; undo goes to the plan store", async () => {
    const { calls, plans } = companion();
    await connect();
    await openFilm("Film A");
    await startChat(true);
    await sendPlanTurn();
    await savePlan();
    await openFilm("Film B");
    // The pinned plan of the film B is a shot-plan-tab concern.
    fireEvent.click(screen.getByRole("tab", { name: /Shot plan/ }));
    await settle();
    expect(planAttr()).toBe("none");
    fireEvent.change(screen.getByLabelText("Use another shot plan revision"), { target: { value: `${uuid("9")}@1` } });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Use this revision for this film" }));
    await settle();
    await settle();
    expect(plans.adoptions[B]).toMatchObject({ materialId: uuid("9"), revision: 1 });
    expect(plans.adoptions[A]).toMatchObject({ materialId: uuid("9"), revision: 1 });
    // film B has no script: its plan section says the current script cannot be matched
    expect(document.querySelector("[data-plan-source]")!.getAttribute("data-plan-source")).toBe("differs");
    fireEvent.click(screen.getByRole("button", { name: /Undo: go back to no shot plan/ }));
    await settle();
    await settle();
    expect(plans.adoptions[B]).toBeUndefined();
    expect(plans.adoptions[A]).toBeTruthy();
    expect(calls.some((c) => /^\/v1\/shot-plan-operations\/[^/]+\/undo$/.test(c.path))).toBe(true);
  });

  it("an import left open in an ended chat does not open itself in the next chat", async () => {
    companion();
    await connect();
    await openFilm("Film A");
    await startChat(true);
    await sendPlanTurn();
    fireEvent.click(screen.getByRole("button", { name: "Save as shot plan…" }));
    await settle();
    expect(screen.getByLabelText("Plan title")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "End chat" }));
    await settle();
    // the opt-in stays ticked for the next chat
    expect((screen.getByLabelText(/Also share this film's selected script/) as HTMLInputElement).checked).toBe(true);
    await startChat(false);
    await sendPlanTurn("again");
    expect(screen.queryByLabelText("Plan title")).toBeNull();
    expect(screen.getByRole("button", { name: "Save as shot plan…" })).toBeTruthy();
  });

  it("a damaged or locked plan store names the plans and their recovery command; scripts stay usable", async () => {
    for (const [opts, expected] of [
      [{ planState: "corrupt" }, /shot-plans folder cannot be used safely.*materials-inspect <film folder> --store shot-plans/],
      [{ planWritable: false }, /Shot plans are read-only/],
    ] as const) {
      companion(opts);
      await connect();
      await openFilm("Film A");
      const planSection = document.querySelector("[data-film-plan]")!.closest("section")!;
      const scriptSection = document.querySelector("[data-film-script]")!.closest("section")!;
      expect(planSection.textContent).toMatch(expected);
      expect(planSection.textContent).not.toMatch(/script materials/i);
      // the healthy script store shows no warning and stays usable
      expect(scriptSection.querySelector(".proto-warn")).toBeNull();
      expect(scriptSection.querySelector("select")).toBeTruthy();
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it("reconnecting to a companion without shot plans does not leave the film on a tab that no longer exists", async () => {
    companion();
    await connect();
    await openFilm("Film A");
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await settle();
    companion({ shotPlans: false });
    fireEvent.change(screen.getByLabelText("Connection code"), { target: { value: CODE } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Open Film A" }));
    await settle();
    await settle();
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Brief");
    expect(screen.getByRole("tabpanel")).toBeTruthy();
  });

  it("an empty Shot plan view names its prerequisite and acts on it, without starting anything", async () => {
    const { calls } = companion();
    await connect();
    await openFilm("Film B");
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    const plan = document.querySelector("[data-film-plan]")!.closest("section")!;
    expect(plan.querySelector("[data-next-step]")!.textContent).toMatch(/made from a script this film uses/);
    fireEvent.click(screen.getByRole("button", { name: "Go to Script" }));
    expect(screen.getByRole("tab", { name: "Script" }).getAttribute("aria-selected")).toBe("true");
    await openFilm("Film A");
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Shot plan" }));
    fireEvent.click(screen.getByRole("button", { name: "Plan shots from Kịch bản · r1" }));
    await settle();
    expect((screen.getByLabelText(/Also share this film/) as HTMLInputElement).checked).toBe(true);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("an older companion without shot plans shows no planning or plan controls", async () => {
    companion({ shotPlans: false });
    await connect();
    await openFilm("Film A");
    await startChat(true);
    expect(planTask()).toBeNull();
    expect(planAttr()).toBeUndefined();
  });
});

describe("a timeline reply is checked before it can be kept", () => {
  it("lists the problems, prepares a repair request through Preview, and allows saving once valid", async () => {
    const block = (film: object) => "```dyl-film-timeline\n" + JSON.stringify(film) + "\n```";
    const bad = { ...PHOTOGRAPH_FILM, shots: [{ ...PHOTOGRAPH_FILM.shots[0]!, to: 0.2 }, ...PHOTOGRAPH_FILM.shots.slice(1)] };
    const { calls } = companion({ replies: [block(bad), block(PHOTOGRAPH_FILM)] });
    await connect();
    await openFilm("Film A");
    await startChat();
    fireEvent.change(planTask()!, { target: { value: "timeline" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be shared" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settle();
    await poll();
    expect(document.querySelector("[data-timeline-check=issues]")?.textContent).toContain("shot-too-short");
    expect(screen.queryByRole("button", { name: "Save as shot plan…" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ask to fix (round 1 of 3)" }));
    await settle();
    const asked = calls.filter((c) => c.path.endsWith("/preview")).at(-1)!.body!;
    expect(asked.task).toBe("timeline");
    expect(String(asked.message)).toMatch(/^Fix these problems and reply with the whole corrected ```dyl-film-timeline block[\s\S]*shots\.0 \[shot-too-short\]/);
    // previewed, not sent: the owner still presses Send
    expect(calls.filter((c) => c.path.endsWith("/turns")).length).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settle();
    await poll();
    expect(document.querySelector("[data-timeline-check=ok]")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save as shot plan…" })).toBeTruthy();
    // a valid film's motion is measured on request, scene by scene
    fireEvent.click(screen.getByRole("button", { name: "Check motion" }));
    expect(screen.getByText(/Checking motion… \d+%/)).toBeTruthy();
    await waitFor(() => expect(document.querySelector("[data-motion-check]")).toBeTruthy(), { timeout: 20000 });
  }, 30000);
});
