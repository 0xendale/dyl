import { describe, expect, it } from "vitest";
import { ideaBrief, readStoryIdeas, STORY_IDEAS_LIMITS } from "../src/lib/story-ideas";

const idea = (n: number, over: Record<string, unknown> = {}) => ({ title: `Idea ${n}`, logline: "A snail wants the last strawberry.", hook: "A strawberry falls.", tries: ["Climbs", "Slides", "Flies a leaf"], twist: "A bird takes it.", ending: "A new strawberry falls.", score: 4, ...over });
const block = (body: unknown) => `Here you go:\n\`\`\`dyl-story-ideas\n${JSON.stringify(body)}\n\`\`\`\nEnjoy!`;

describe("story ideas reply", () => {
  it("reads the one block, ignoring prose around it and unknown fields", () => {
    const ideas = readStoryIdeas(block({ ideas: [idea(1, { extra: true }), idea(2)], note: "x" }));
    expect(ideas).toHaveLength(2);
    expect(ideas![0]).toEqual({ title: "Idea 1", logline: "A snail wants the last strawberry.", hook: "A strawberry falls.", tries: ["Climbs", "Slides", "Flies a leaf"], twist: "A bird takes it.", ending: "A new strawberry falls.", score: 4 });
  });

  it("drops ideas with the wrong shape and keeps the rest", () => {
    const bad = [idea(1, { score: 6 }), idea(2, { score: 2.5 }), idea(3, { tries: ["a", "b"] }), idea(4, { tries: ["a", "", "c"] }), idea(5, { hook: "" }), idea(6, { title: "x".repeat(STORY_IDEAS_LIMITS.title + 1) }), idea(7, { twist: "x".repeat(STORY_IDEAS_LIMITS.text + 1) }), idea(8, { tries: ["a", "b", "x".repeat(STORY_IDEAS_LIMITS.attempt + 1)] }), null, "idea", [idea(9)]];
    expect(readStoryIdeas(block({ ideas: [...bad, idea(10)] }))?.map((i) => i.title)).toEqual(["Idea 10"]);
  });

  it("bounds the count", () => {
    expect(readStoryIdeas(block({ ideas: Array.from({ length: 20 }, (_, n) => idea(n)) }))).toHaveLength(STORY_IDEAS_LIMITS.ideas);
  });

  it("is null without exactly one usable block", () => {
    expect(readStoryIdeas("Just prose.")).toBeNull();
    expect(readStoryIdeas(block({ ideas: [idea(1)] }) + "\n" + block({ ideas: [idea(2)] }))).toBeNull();
    expect(readStoryIdeas("```dyl-story-ideas\n{not json\n```")).toBeNull();
    expect(readStoryIdeas(block({ ideas: "many" }))).toBeNull();
    expect(readStoryIdeas(block([idea(1)]))).toBeNull();
    expect(readStoryIdeas(block({ ideas: [idea(1, { score: 0 })] }))).toBeNull();
    expect(readStoryIdeas("```json\n" + JSON.stringify({ ideas: [idea(1)] }) + "\n```")).toBeNull();
  });

  it("writes a brief in the playbook's order", () => {
    expect(ideaBrief(idea(1) as never)).toBe("A snail wants the last strawberry.\n\nHook (first 3 seconds): A strawberry falls.\nTry 1: Climbs\nTry 2: Slides\nTry 3: Flies a leaf\nTwist: A bird takes it.\nEnding (loops to the opening): A new strawberry falls.\n");
  });
});
