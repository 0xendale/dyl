// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StudioDraftReply } from "../src/app/workspace/local/studio-draft-reply";
import { DRAFT_TEXT_LIMIT, readStudioDraft, type DraftParts } from "../src/lib/studio-draft";
import { makeStyleCatalog, readStylePlan, writeStylePlan } from "../src/lib/style-plan.mjs";
import { withLanguagePreferences } from "./ui-language";

withLanguagePreferences("en");
afterEach(cleanup);

const parts = { title: "Paper Boat", brief: "A boat catches a current.", script: "EXT. POND\nThe boat sails. 🌊", productionNotes: "Hold on the ripples." };
const reply = "Here is the draft.\n\n```json\n" + JSON.stringify(parts) + "\n```";

it("parses fenced or bare JSON and rejects missing, malformed, or overlong fields", () => {
  expect(readStudioDraft(reply)).toEqual(parts);
  expect(readStudioDraft(JSON.stringify({ ...parts, productionNotes: undefined }))).toEqual({ title: parts.title, brief: parts.brief, script: parts.script });
  for (const raw of ["A plain reply", "```json\n{broken}\n```", '{"title":"Boat"}', JSON.stringify({ ...parts, brief: " " }), JSON.stringify({ ...parts, script: 42 }), JSON.stringify({ ...parts, script: "\ud800" }), JSON.stringify({ ...parts, script: "x".repeat(DRAFT_TEXT_LIMIT + 1) })]) {
    expect(readStudioDraft(raw)).toBeNull();
  }
});

it("applies to an empty field immediately and requires a fresh review if existing text changes", async () => {
  const onApply = vi.fn(async () => null);
  const current = { title: "Original title", brief: "", script: "Original script", productionNotes: "" };
  const { rerender } = render(<StudioDraftReply reply={reply} current={current} disabled={false} onApply={onApply} />);
  fireEvent.click(screen.getByRole("button", { name: "Apply film brief" }));
  await screen.findByText("Applied: Film brief");
  expect(onApply).toHaveBeenCalledWith({ brief: parts.brief });

  const afterBrief = { ...current, brief: parts.brief };
  rerender(<StudioDraftReply reply={reply} current={afterBrief} disabled={false} onApply={onApply} />);
  fireEvent.click(screen.getByRole("button", { name: "Apply all" }));
  const review = within(screen.getByRole("group", { name: "Review draft replacements" }));
  expect(review.getByText("Original title")).toBeTruthy();
  expect(review.getByText(parts.title)).toBeTruthy();
  expect(review.getByText("Original script")).toBeTruthy();
  expect(onApply).toHaveBeenCalledTimes(1);
  rerender(<StudioDraftReply reply={reply} current={{ ...afterBrief, script: "New manual edit" }} disabled={false} onApply={onApply} />);
  expect(review.getByRole("button", { name: "Confirm changes" })).toHaveProperty("disabled", true);
  fireEvent.click(review.getByRole("button", { name: "Cancel" }));
  expect(onApply).toHaveBeenCalledTimes(1);
});

it("keeps a plain-text reply readable and reviews it before replacing a script", async () => {
  const onApply = vi.fn(async () => null);
  render(<StudioDraftReply reply="A plain reply" current={{ script: "Earlier draft", productionNotes: "" }} disabled={false} onApply={onApply} />);
  expect(screen.getByText("A plain reply")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use whole reply as script" }));
  const review = within(screen.getByRole("group", { name: "Review draft replacements" }));
  expect(review.getByText("Earlier draft")).toBeTruthy();
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.click(review.getByRole("button", { name: "Confirm changes" }));
  await screen.findByText("Applied: Script for this render");
  expect(onApply).toHaveBeenCalledWith({ script: "A plain reply" });
});

it("refuses B10 and skips the agent's styles without replacing saved decisions", async () => {
  const onApply = vi.fn(async (_parts: DraftParts) => null);
  const plan = { main: "B1", rationale: "Minimal marks fit the story.", continuity: "", sections: [{ start: 0, end: 30, beat: "The boat launches." }] };
  render(<StudioDraftReply reply={JSON.stringify({ ...parts, stylePlan: { ...plan, main: "B10" } })}
    current={{ script: "", productionNotes: writeStylePlan("Original notes", plan) }} disabled={false} onApply={onApply}
    editableEpisodeDraft catalog={makeStyleCatalog([])} seconds={30} />);
  expect(screen.getByText(/missing from the current catalog/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Apply shot plan" })).toHaveProperty("disabled", true);
  expect(screen.getByRole("button", { name: "Apply script & shot plan" })).toHaveProperty("disabled", true);
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Skip suggested styles" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply shot plan" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm changes" }));
  await screen.findByText("Applied: Shot plan");
  expect(readStylePlan(onApply.mock.calls[0]![0].productionNotes!)).toEqual({ kind: "styled", notes: parts.productionNotes, plan });
});
