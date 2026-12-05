// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CodexChat } from "../src/app/workspace/local/codex-chat";
import { withLanguagePreferences } from "./ui-language";

// The history is the only part that moves with messages. jsdom has no layout, so the geometry a scroller would have
// is set by hand; real geometry is checked in a browser.
withLanguagePreferences("en");
const settle = () => act(async () => {});
const turn = (index: number, reply: string, outcome = "completed", task?: string) => ({ index, message: `m${index}`, responseLanguage: "en", reply, outcome, problem: null, ...(task ? { task } : {}) });
type State = { status: string; turns: object[]; script?: object | null };

function companion(first: State) {
  let state = first;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const path = new URL(input).pathname;
    const body = path === "/v1/shot-plans" || path === "/v1/script-materials" ? { materials: { state: "ok", writable: true, materials: [], adoptions: {} } } : { chat: { id: "c", filmId: "f", problem: null, script: null, ...state } };
    return new Response(JSON.stringify({ companion: "dyl-film-companion", ...body }), { status: 200, headers: { "content-type": "application/json" } });
  }));
  return { set: (s: State) => void (state = s) };
}
const mount = async (extra: object = {}) => {
  render(<CodexChat endpoint="http://127.0.0.1:47999" code="fixture" filmId="f" onChat={() => {}} onMaterialsChanged={() => {}} onPlansChanged={() => {}} scriptContext scriptTask {...extra} />);
  fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
  await settle();
};
const geometry = (el: HTMLElement, scrollHeight: number, clientHeight: number) => {
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: clientHeight });
};
const poll = () => act(async () => void (await vi.advanceTimersByTimeAsync(800)));
const log = () => document.querySelector<HTMLElement>(".codex-chat-log")!;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("follows a growing reply at the end, and leaves a reader of older messages where they are", async () => {
  vi.useFakeTimers();
  const c = companion({ status: "running", turns: [turn(0, "a", "running")] });
  await mount();
  const el = log();
  geometry(el, 1000, 300);
  c.set({ status: "running", turns: [turn(0, "ab", "running")] });
  await poll();
  expect(el.scrollTop).toBe(1000);

  el.scrollTop = 200;
  fireEvent.scroll(el);
  expect(screen.getByRole("button", { name: /Latest message/ })).toBeTruthy();
  geometry(el, 1500, 300);
  c.set({ status: "running", turns: [turn(0, "abc", "running")] });
  await poll();
  expect(el.scrollTop).toBe(200);

  fireEvent.click(screen.getByRole("button", { name: /Latest message/ }));
  expect(el.scrollTop).toBe(1500);
  expect(screen.queryByRole("button", { name: /Latest message/ })).toBeNull();
  expect(document.activeElement).toBe(el);
  c.set({ status: "ready", turns: [turn(0, "abc")] });
  await poll();
});

it("keeps an open save outside the history and the draft through it", async () => {
  companion({ status: "ready", turns: [turn(0, "a reply")] });
  await mount();
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "my draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Import as script…" }));
  await settle();
  const panel = document.querySelector(".script-import")!;
  expect(log().contains(panel)).toBe(false);
  expect(document.querySelector(".codex-chat-saving")!.textContent).toContain("From reply 1");
  expect(document.querySelector<HTMLFormElement>(".codex-chat-compose")!.hidden).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await settle();
  expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("my draft");
});

it("bounds the desk in the stylesheet: panel, history, preview and the short-viewport fallback", () => {
  const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
  expect(css).toMatch(/\.proto:has\(\.local-board\.is-open\) \{\s*height: 100dvh;/);
  expect(css).toMatch(/\.codex-chat-log \{\s*overflow-y: auto;/);
  expect(css).toMatch(/\.codex-chat-preview \{\s*max-height: 30dvh;/);
  expect(css).not.toContain("max-height: 76vh");
});

it("keeps the film room a top-aligned column, so the desk's height never stretches its title, tabs or facts", () => {
  const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
  const room = css.match(/\.film-room \{[^}]*\}/)?.[0] ?? "";
  expect(room).toContain("display: flex");
  expect(room).toContain("flex-direction: column");
  expect(css).not.toMatch(/\.film-room \{[^}]*display: grid/);
});

it("runs every desk animation only under no-preference motion, and never loops one", () => {
  const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
  const uses = [...css.matchAll(/animation: desk-[^;]*;/g)];
  expect(uses.length).toBeGreaterThan(0);
  for (const use of uses) {
    expect(use[0]).not.toContain("infinite");
    const before = css.slice(0, use.index);
    const media = before.slice(before.lastIndexOf("@media"));
    expect(media.slice(0, media.indexOf("{"))).toContain("prefers-reduced-motion: no-preference");
  }
});

it("a script task suggests a message only into an empty draft, removes it untouched, and sends the task", async () => {
  companion({ status: "ready", turns: [] });
  await mount({ selected: null });
  const task = screen.getByLabelText("Ask Codex to") as HTMLSelectElement;
  const message = screen.getByLabelText("Message") as HTMLTextAreaElement;
  fireEvent.change(task, { target: { value: "script" } });
  expect(message.value).toBe("Write a first script from the brief.");
  fireEvent.change(task, { target: { value: "chat" } });
  expect(message.value).toBe("");
  fireEvent.change(message, { target: { value: "mine" } });
  fireEvent.change(task, { target: { value: "script" } });
  expect(message.value).toBe("mine");
  expect(vi.mocked(fetch).mock.calls.some(([u]) => /preview|turns/.test(String(u)))).toBe(false);
});

it("names the next step from what is true, and never offers an ordinary reply as a plan", async () => {
  const onPlanShots = vi.fn();
  companion({ status: "ready", turns: [turn(0, "ordinary")] });
  await mount({ selected: null });
  expect(document.querySelector("[data-chat-next]")!.textContent).toMatch(/Import as script.*cannot become a shot plan/);
  expect(screen.queryByRole("button", { name: "Save as shot plan…" })).toBeNull();
  cleanup();
  companion({ status: "ready", turns: [] });
  await mount({ selected: { title: "Rain", revision: 1 }, onPlanShots });
  expect(document.querySelector("[data-chat-next]")!.textContent).toMatch(/Rain · r1 is selected, but this chat shares only the brief/);
  fireEvent.click(screen.getByRole("button", { name: "Plan shots" }));
  expect(onPlanShots).toHaveBeenCalledOnce();
});
