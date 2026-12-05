// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SCENARIOS } from "@dyl/timeline";
import { TimelineStage } from "../src/app/workspace/local/timeline-stage";
import { readTimelineDocument } from "../src/lib/timeline-document";
import { withLanguagePreferences } from "./ui-language";

withLanguagePreferences("en");
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const PLAN = { materialId: "p", revision: 2, sha256: "a".repeat(64), title: "Plan" };
const CONN = { endpoint: "http://127.0.0.1:1", code: "c" };
const FILM = SCENARIOS.find((s) => s.key === "rain-reversal")!.film;
const block = (film: object) => "```dyl-film-timeline\n" + JSON.stringify(film) + "\n```\n";

describe("TimelineStage", () => {
  it("lists each issue with its path and holds export", () => {
    const doc = readTimelineDocument("```dyl-film-timeline\n{ broken\n```\n")!;
    render(<TimelineStage conn={CONN} filmId="f" plan={PLAN} scriptRevision={null} film={doc.film} issues={doc.issues} />);
    expect(screen.getByRole("alert").textContent).toContain("not valid JSON");
    expect((screen.getByRole("button", { name: "Export MP4 video" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("never solves a film with problems: a placeholder instead of the preview, no play or measure", () => {
    const doc = readTimelineDocument(block({ ...FILM, shots: [{ ...FILM.shots[0]!, scene: "nowhere" }] }))!;
    expect(doc.film).not.toBeNull();
    expect(doc.issues.length).toBeGreaterThan(0);
    render(<TimelineStage conn={CONN} filmId="f" plan={PLAN} scriptRevision={null} film={doc.film} issues={doc.issues} />);
    expect(screen.getByRole("alert").textContent).toContain("unknown-scene");
    expect(document.querySelector("[data-timeline-placeholder]")).toBeTruthy();
    expect(document.querySelector("canvas")).toBeNull();
    expect(screen.queryByRole("button", { name: "Play" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Measure motion" })).toBeNull();
    expect((screen.getByRole("button", { name: "Export MP4 video" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows a frame that throws as a message instead of crashing", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as never);
    render(<TimelineStage conn={CONN} filmId="f" plan={PLAN} scriptRevision={null} film={FILM} issues={[]} />);
    expect(document.querySelector("[data-draw-error]")?.textContent).toMatch(/could not be drawn/);
  });

  it("measures scene by scene with progress, and the button comes back", async () => {
    render(<TimelineStage conn={CONN} filmId="f" plan={PLAN} scriptRevision={null} film={FILM} issues={[]} />);
    const button = screen.getByRole("button", { name: "Measure motion" }) as HTMLButtonElement;
    act(() => fireEvent.click(button));
    expect(screen.getByText(/Measuring every frame… \d+%/)).toBeTruthy();
    expect(button.disabled).toBe(true);
    await waitFor(() => expect(screen.getByText(/Foot slide:/)).toBeTruthy(), { timeout: 10000 });
    expect(button.disabled).toBe(false);
  });

  it("builds a contact sheet: three instants per shot, in film order", async () => {
    render(<TimelineStage conn={CONN} filmId="f" plan={PLAN} scriptRevision={null} film={FILM} issues={[]} />);
    const toggle = screen.getByRole("button", { name: "Contact sheet" }) as HTMLButtonElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    act(() => fireEvent.click(toggle));
    await waitFor(() => expect(document.querySelectorAll("[data-sheet-shot]").length).toBe(FILM.shots.length));
    const rows = [...document.querySelectorAll("[data-sheet-shot]")];
    expect(rows.map((r) => r.getAttribute("data-sheet-shot"))).toEqual(FILM.shots.map((s) => s.id));
    expect(rows[0]!.querySelectorAll("figure").length).toBe(3);
    fireEvent.click(screen.getByRole("button", { name: "Contact sheet" }));
    expect(document.querySelectorAll("[data-sheet-shot]").length).toBe(0);
  });
});
