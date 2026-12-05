// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AttributeDiagram } from "../src/app/workspace/local/attribute-diagram";
import { filmAttributes, nextShotUsing, pipelineSummary } from "../src/lib/film-attributes";
import { PREFERENCE_KEY } from "../src/lib/language";
import { DEFAULT_LOOK } from "../src/lib/look";
import type { ParsedWorkspaceShot } from "../src/lib/workspace-video";
import { withLanguagePreferences } from "./ui-language";

// The attribute diagram of Preview & export, from synthetic parsed shots only.
withLanguagePreferences("en");
afterEach(() => cleanup());

const shot = (over: Partial<ParsedWorkspaceShot>): ParsedWorkspaceShot => ({ shotNumber: 1, id: "shot-1", title: "A", framing: "wide", durationSeconds: 2, action: "", continuity: "", soundCue: "", caption: "", ...over });
const SHOTS: readonly ParsedWorkspaceShot[] = [
  shot({ shotNumber: 1, id: "shot-1", sceneHeading: "INT. KITCHEN — NIGHT", setting: "interior", props: ["cup", "lamp"], pose: "sitting", characterCount: 1, action: "A figure sits at night.", soundCue: "wind" }),
  shot({ shotNumber: 2, id: "shot-2", sceneHeading: "INT. KITCHEN — NIGHT", setting: "interior", props: ["letter"], pose: "hands", characterCount: 1, action: "Hands open a letter at night.", soundCue: "silence" }),
  shot({ shotNumber: 3, id: "shot-3", sceneHeading: "EXT. PORCH — DAWN", setting: "porch", props: ["cup"], pose: "walking", characterCount: 1, action: "The figure walks out at dawn.", soundCue: "footsteps", durationSeconds: 1.5 }),
];

describe("filmAttributes", () => {
  it("derives settings, moods, poses, props and sound from the shots, then the look, each with its pipeline step", () => {
    const a = filmAttributes(SHOTS, { style: "ink-and-wash", palette: "sea-glass" });
    const by = (id: string) => a.find((x) => x.id === id);
    expect(by("setting:interior")).toMatchObject({ kind: "setting", shots: [1, 2], target: "scenes" });
    expect(by("mood:night")).toMatchObject({ shots: [1, 2], target: "scenes" });
    expect(by("mood:dawn")).toMatchObject({ shots: [3] });
    expect(by("prop:cup")).toMatchObject({ kind: "prop", shots: [1, 3], target: "shots" });
    expect(by("character:hands")).toMatchObject({ kind: "character", shots: [2], target: "shots" });
    expect(by("audio:silence")).toMatchObject({ shots: [2] });
    expect(by("audio:footsteps")).toMatchObject({ shots: [3] });
    expect(a.slice(-2)).toEqual([
      { id: "style", kind: "style", value: "ink-and-wash", shots: [1, 2, 3], target: "export" },
      { id: "palette", kind: "palette", value: "sea-glass", shots: [1, 2, 3], target: "export" },
    ]);
    // grouped by kind in a fixed order
    expect([...new Set(a.map((x) => x.kind))]).toEqual(["setting", "mood", "character", "prop", "audio", "style", "palette"]);
  });
  it("leaves out poses for shots with nobody in them and finds the next shot using an attribute", () => {
    const a = filmAttributes([shot({ characterCount: 0, pose: "standing" })], DEFAULT_LOOK);
    expect(a.some((x) => x.kind === "character")).toBe(false);
    const cup = filmAttributes(SHOTS, DEFAULT_LOOK).find((x) => x.id === "prop:cup")!;
    expect(nextShotUsing(cup, 1)).toBe(3);
    expect(nextShotUsing(cup, 3)).toBe(1);
    expect(pipelineSummary(SHOTS)).toEqual({ scenes: 2, shots: 3, seconds: 5.5 });
  });
});

describe("AttributeDiagram", () => {
  it("shows labelled attributes, highlights the selected shot's, jumps to shots and changes the look", () => {
    const onSelectShot = vi.fn();
    const onLook = vi.fn();
    render(<AttributeDiagram shots={SHOTS} current={1} look={DEFAULT_LOOK} onLook={onLook} onSelectShot={onSelectShot} script={{ title: "Draft", revision: 3 }} durationSeconds={5.5} />);
    expect(screen.getByRole("heading", { name: "Attribute diagram" })).toBeTruthy();
    const cup = screen.getByRole("button", { name: "Prop: Cup — shots 1, 3 (in the selected shot)" });
    expect(cup.getAttribute("data-linked")).toBe("true");
    expect(cup.getAttribute("data-target")).toBe("shots");
    const porch = screen.getByRole("button", { name: "Setting: Porch / courtyard — shot 3" });
    expect(porch.getAttribute("data-linked")).toBeNull();
    fireEvent.click(cup);
    expect(onSelectShot).toHaveBeenCalledWith(3);
    fireEvent.click(porch);
    expect(onSelectShot).toHaveBeenLastCalledWith(3);

    const nodes = screen.getByRole("list", { name: "Pipeline" });
    expect([...nodes.querySelectorAll("[data-node]")].map((n) => n.getAttribute("data-node"))).toEqual(["script", "scenes", "shots", "export"]);
    expect(nodes.textContent).toContain("Draft · r3");
    expect(nodes.textContent).toContain("2 scenes");
    expect(nodes.textContent).toContain("3 shots · shot 1 selected");
    expect(nodes.textContent).toContain("Cel cartoon · 5.5s");

    fireEvent.change(screen.getByLabelText("Film style"), { target: { value: "cinematic-glow" } });
    expect(onLook).toHaveBeenCalledWith({ style: "cinematic-glow", palette: "auto" });
    fireEvent.change(screen.getByLabelText("Palette override"), { target: { value: "paper-moon" } });
    expect(onLook).toHaveBeenLastCalledWith({ style: "cel-cartoon", palette: "paper-moon" });
  });
  it("draws one measured curve per attribute into its step, plus the three pipeline links", () => {
    const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("film-attr-graph")) return rect(10, 10, 800, 400);
      const attr = this.getAttribute("data-attr"), node = this.getAttribute("data-node");
      if (attr === "prop:cup") return rect(110, 20, 40, 20);
      if (attr === "style") return rect(510, 20, 80, 20);
      if (node) return rect(10 + ["script", "scenes", "shots", "export"].indexOf(node) * 200, 210, 150, 50);
      return rect(10, 10, 10, 10);
    });
    try {
      const { container } = render(<AttributeDiagram shots={SHOTS} current={1} look={DEFAULT_LOOK} onLook={() => {}} onSelectShot={() => {}} />);
      const paths = [...container.querySelectorAll(".proto-links path")];
      const chips = container.querySelectorAll("[data-attr]").length;
      expect(paths).toHaveLength(chips + 3);
      const d = paths.map((p) => p.getAttribute("d"));
      // prop:cup chip bottom-centre (120,30) → Shots node top-centre (475,200), relative to the graph box
      expect(d).toContain("M120,30 C120,115 475,115 475,200");
      // style control (540,30) → Preview & export node (675,200)
      expect(d).toContain("M540,30 C540,115 675,115 675,200");
      // Script → Scenes: right edge (150,225) to left edge (200,225)
      expect(d).toContain("M150,225 C175,225 175,225 200,225");
      // attributes not in the selected shot are dimmed
      const porchIndex = [...container.querySelectorAll("[data-attr]")].findIndex((c) => c.getAttribute("data-attr") === "setting:porch");
      expect(paths[porchIndex]!.getAttribute("class")).toBe("is-dim");
    } finally {
      spy.mockRestore();
    }
  });
  it("disables its controls while exporting and is translated", () => {
    window.localStorage.setItem(PREFERENCE_KEY.ui, "vi");
    render(<AttributeDiagram shots={SHOTS} current={2} look={{ style: "ink-and-wash", palette: "dusk-ember" }} onLook={() => {}} onSelectShot={() => {}} disabled />);
    expect(screen.getByRole("heading", { name: "Sơ đồ thuộc tính" })).toBeTruthy();
    const letter = screen.getByRole("button", { name: "Đạo cụ: Lá thư — cảnh 2 (có trong cảnh đang chọn)" });
    expect(letter).toHaveProperty("disabled", true);
    expect((screen.getByLabelText("Phong cách phim") as HTMLSelectElement).disabled).toBe(true);
    expect(screen.getByRole("list", { name: "Quy trình" }).textContent).toContain("chỉ có tóm tắt");
  });
});
