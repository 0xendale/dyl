// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StudioPlanning } from "../src/app/workspace/local/studio-planning";
import { withLanguagePreferences } from "./ui-language";

withLanguagePreferences("en");
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(["claude", "codex"] as const)("sends only a reviewed %s request and adopts the plan on selection", async (provider) => {
  const agent = provider === "claude" ? "Claude" : "Codex";
  const id = "chat_abcdefghijklmnopqrst";
  const conn = { endpoint: "http://127.0.0.1:47617", code: "abcde-fghij-kmnpq-rstuv" };
  const calls: { path: string; body: Record<string, string> }[] = [];
  const plan = "Opening: wind lifts the paper kite. At 0:45 it lands safely.";
  const chat = { id, filmId: "film", provider, status: "ready", problem: null, turns: [] };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(String(init.body)) : {};
    calls.push({ path, body });
    const response = path.endsWith("/preview")
      ? { preview: { instructions: "Text only", input: body.message, contextId: "ctx-review" } }
      : path.endsWith("/turns")
        ? { chat: { ...chat, turns: [{ index: 0, responseLanguage: "en", message: body.message, reply: plan, outcome: "completed", problem: null }] } }
        : { chat };
    return new Response(JSON.stringify({ companion: "dyl-film-companion", ...response }), { headers: { "content-type": "application/json" } });
  });
  const onPlan = vi.fn();
  render(<StudioPlanning conn={conn} filmId="film" provider={provider} ready plan="" onPlan={onPlan} />);
  fireEvent.change(screen.getByLabelText(`What should ${agent} help you plan?`), { target: { value: "A paper kite in a storm" } });
  fireEvent.click(screen.getByRole("button", { name: `Plan with ${agent}` }));
  const send = await screen.findByRole("button", { name: `Send to ${agent}` });
  expect(calls.map(({ path }) => path)).toEqual(["/v1/films/film/chats", `/v1/chats/${id}/preview`]);
  expect(calls[0]?.body).toEqual({ provider });
  expect(calls[1]?.body.message).toContain("A paper kite in a storm");
  fireEvent.click(send);
  await screen.findByText(`${agent}’s latest plan`);
  expect(calls.at(-1)?.body).toMatchObject({ contextId: "ctx-review", message: calls[1]?.body.message });
  expect(onPlan).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(`${agent}’s latest plan`));
  fireEvent.click(screen.getByRole("button", { name: "Use this plan" }));
  expect(onPlan).toHaveBeenCalledWith(plan);
});
