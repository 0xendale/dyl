import { describe, expect, it } from "vitest";
import { holderAt, motionIssues, planScene, validateTimeline } from "@dyl/timeline";
import { compilePlanToTimeline, planToTimelineDocument } from "../src/lib/plan-to-timeline";
import { readTimelineDocument } from "../src/lib/timeline-document";
import { parseShotPlanDocument } from "../src/lib/workspace-video";

// Synthetic plans only. The first four are the prose plans other tests use (workspace-video, film-preview-stage).
const PLAN_EN = `# Shot list

Shot 1 · 3.5
Action: A figure stands at a rainy window, then turns.
Framing: wide, to show the empty room.
Continuity: coat on, cup in right hand.
Sound: rain on glass from 0.0s.
Caption: "It was the last evening."

Shot 2 · 20
Action: The figure walks to the door.
Framing: medium
Sound: footsteps at 0.5s, a knock at 1.8s.

Shot 3 · 0.5
Action: Close on the hand on the handle.
Framing: close
Sound: silence — hold the breath.
`;
const PLAN_VI = `## Danh sách cảnh

**Cảnh 1** — toàn cảnh, 4 giây
Hành động: Bà ngồi bên hiên dưới mưa.
Âm thanh: tiếng mưa, chuông gió.

**Cảnh 2** — cận cảnh, 2,5 giây
Hành động: Đôi tay gấp lá thư.
Âm thanh: im lặng.
`;
const PLAN_STAGE = "Shot 1 · 2.0\nAction: A figure waits by a window.\nFraming: wide\nSound: rain\n\nShot 2 · 2.0\nAction: A hand opens a letter.\nFraming: close\nSound: silence\n\nShot 3 · 1.5\nAction: The figure walks out.\nFraming: medium\nSound: footsteps";
const PLAN_MANUAL = "Shot 1 · 2.0\nAction: A synthetic kite rises.\n\nShot 2 · 1.5\nAction: The string tightens.";
const CONVERSATION = `Shot 1 · 4 · wide
Action: Two friends sit together at a kitchen table, both smiling.

Shot 2 · 3 · medium
Action: She says "Do you remember the old song?" to him.

Shot 3 · 3 · medium
Action: He says yes to her quietly, sad.

Shot 4 · 3 · close
Action: She says goodbye to him, smiling.`;
const WALK_AND_SIT = `Shot 1 · 6 · wide
Action: A man walks across the room toward the window.

Shot 2 · 4 · medium
Action: He sits on a chair by the window.

Shot 3 · 3 · close
Action: He points at the window, curious.`;
const PICK_UP = `Shot 1 · 3 · wide
Action: A woman stands alone in her room. A letter lies on the table.

Shot 2 · 4 · medium
Action: She picks up the letter and holds it.

Shot 3 · 4 · close
Action: She reads the letter, holding it to the light. Tears.

Shot 4 · 5 · wide
Action: Holding the letter, she walks out of the room.`;
const CORPUS = { PLAN_EN, PLAN_VI, PLAN_STAGE, PLAN_MANUAL, CONVERSATION, WALK_AND_SIT, PICK_UP };

const compile = (text: string) => compilePlanToTimeline(parseShotPlanDocument(text), { title: "Synthetic" });

describe("compilePlanToTimeline", () => {
  it.each(Object.entries(CORPUS))("%s compiles to a film with no timeline or motion issues", (_, text) => {
    const { film, unknowns } = compile(text);
    expect(validateTimeline(film)).toEqual([]);
    expect(motionIssues(film)).toEqual([]);
    expect(unknowns.length).toBeGreaterThan(0);
    // every shot becomes a contiguous window of its scene's time
    for (const scene of film.scenes) {
      const own = film.shots.filter((s) => s.scene === scene.id);
      own.forEach((s, i) => expect(s.from).toBeCloseTo(i === 0 ? 0 : own[i - 1]!.to));
      expect(own[own.length - 1]!.to).toBeCloseTo(scene.duration);
    }
  });

  it("is deterministic", () => {
    for (const text of Object.values(CORPUS)) expect(JSON.stringify(compile(text))).toBe(JSON.stringify(compile(text)));
  });

  it("groups consecutive shots of one setting into one scene with one set per setting", () => {
    const { film } = compile(`Shot 1 · 3\nAction: A woman in the kitchen.\n\nShot 2 · 3\nAction: She waits in the kitchen.\n\nShot 3 · 3\nAction: She walks down the street.\n\nShot 4 · 3\nAction: Back in the kitchen.`);
    expect(film.scenes.map((s) => s.set)).toEqual(["interior", "street", "interior"]);
    expect(film.sets.map((s) => [s.id, s.interior, s.plate])).toEqual([["interior", true, undefined], ["street", false, undefined]]);
    expect(film.shots.map((s) => s.scene)).toEqual(["scene-1", "scene-1", "scene-2", "scene-3"]);
  });

  it("casts a two-person conversation with alternating speakers and listeners who look", () => {
    const { film, unknowns } = compile(CONVERSATION);
    expect(film.characters.map((c) => c.id)).toEqual(["lead", "second"]);
    const events = film.scenes[0]!.events;
    expect(events.filter((e) => e.do === "say").map((e) => "actor" in e && e.actor)).toEqual(["lead", "second", "lead"]);
    expect(events.find((e) => e.do === "say" && e.line)).toMatchObject({ line: "Do you remember the old song?" });
    expect(events.some((e) => e.do === "look" && "actor" in e.target && e.target.actor === "lead")).toBe(true);
    expect(events.some((e) => e.do === "feel" && e.emotion === "sad")).toBe(true);
    expect(unknowns.some((u) => u.includes("unnamed"))).toBe(true);
  });

  it("walks, then places a chair where the lead sits", () => {
    const { film } = compile(WALK_AND_SIT);
    const scene = film.scenes[0]!;
    expect(scene.events.map((e) => e.do)).toEqual(expect.arrayContaining(["walk", "sit", "look"]));
    const plan = planScene(film, scene);
    expect(plan.seats.get("lead")?.[0]?.seat).toBe("chair-1");
  });

  it("keeps a picked-up prop in the lead's hand across the scene's later shots", () => {
    const { film, unknowns } = compile(PICK_UP);
    const scene = film.scenes[0]!;
    expect(scene.events.some((e) => e.do === "pick" && e.prop === "letter")).toBe(true);
    const plan = planScene(film, scene);
    for (const shot of film.shots.filter((s) => s.from >= 7)) expect(holderAt(plan, "letter", (shot.from + shot.to) / 2)).toEqual({ actor: "lead", hand: "front" });
    expect(unknowns.some((u) => u.startsWith("Shot 2:"))).toBe(true);
  });

  it("drops shots beyond the 120 s film limit and says so", () => {
    const long = Array.from({ length: 10 }, (_, i) => `Shot ${i + 1} · 15\nAction: A figure waits.`).join("\n\n");
    const { film, unknowns } = compile(long);
    expect(film.shots).toHaveLength(8);
    expect(unknowns.some((u) => u.startsWith("Shot 9 and later"))).toBe(true);
  });
});

describe("planToTimelineDocument", () => {
  it("writes plan text the studio reads back as the same timeline film", () => {
    const { text, film, unknowns } = planToTimelineDocument(parseShotPlanDocument(PICK_UP), { title: "Letter" });
    expect(text.startsWith("# Letter (scene timeline)")).toBe(true);
    for (const u of unknowns) expect(text).toContain(`- ${u}`);
    const doc = readTimelineDocument(text);
    expect(doc?.issues).toEqual([]);
    expect(doc?.film).toEqual(film);
  });
});
