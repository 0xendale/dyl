// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PHOTOGRAPH_FILM, PHOTO_STUDY } from "../src/lib/photo-study";
import { readTimelineDocument } from "../src/lib/timeline-document";

const doc = (body: string) => `# A plan\n\n\`\`\`dyl-film-timeline\n${body}\n\`\`\`\n`;

describe("readTimelineDocument", () => {
  it("reads the sample film with no issues", () => {
    const r = readTimelineDocument(PHOTO_STUDY);
    expect(r?.issues).toEqual([]);
    expect(r?.film?.title).toBe(PHOTOGRAPH_FILM.title);
  });

  it("is null for a prose plan", () => {
    expect(readTimelineDocument("# Plan\n\nShot 1: a street in the rain.\n\n```json\n{}\n```\n")).toBeNull();
  });

  it("reports malformed JSON", () => {
    const r = readTimelineDocument(doc("{ not json"));
    expect(r?.film).toBeNull();
    expect(r?.issues[0]?.code).toBe("json");
  });

  it("reports schema errors with their path", () => {
    const film = structuredClone(PHOTOGRAPH_FILM) as { scenes: { duration: unknown }[] };
    film.scenes[0]!.duration = "long";
    const r = readTimelineDocument(doc(JSON.stringify(film)));
    expect(r?.film).toBeNull();
    expect(r?.issues.some((i) => i.code === "schema" && i.path === "scenes.0.duration")).toBe(true);
  });

  it("surfaces semantic issues", () => {
    const film = structuredClone(PHOTOGRAPH_FILM) as { shots: { scene: string }[] };
    film.shots[0]!.scene = "nowhere";
    const r = readTimelineDocument(doc(JSON.stringify(film)));
    expect(r?.film).not.toBeNull();
    expect(r?.issues).toContainEqual(expect.objectContaining({ path: "shots.0.scene", code: "unknown-scene" }));
  });

  it("refuses more than one timeline block", () => {
    const one = doc(JSON.stringify(PHOTOGRAPH_FILM));
    const r = readTimelineDocument(one + "\n" + one);
    expect(r?.film).toBeNull();
    expect(r?.issues[0]?.code).toBe("multiple-timelines");
  });
});

describe("readTimelineDocument art keys", () => {
  it("reports art keys that are not registered, with their path", () => {
    const film = structuredClone(PHOTOGRAPH_FILM) as { characters: { art?: string }[]; sets: { plate?: string }[]; props: { art?: string }[] };
    film.characters[0]!.art = "nobody";
    film.sets[0]!.plate = "nowhere";
    film.props[0]!.art = "nothing";
    const r = readTimelineDocument(doc(JSON.stringify(film)));
    expect(r?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "characters.0.art", code: "unknown-art" }),
        expect.objectContaining({ path: "sets.0.plate", code: "unknown-art" }),
        expect.objectContaining({ path: "props.0.art", code: "unknown-art" }),
      ]),
    );
  });
});
