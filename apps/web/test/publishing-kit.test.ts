import { describe, expect, it } from "vitest";
import { PUBLISH_KIT_MAX_BYTES, publishingFields, readPublishingKit } from "../src/lib/publishing-kit.mjs";

const social = { title: "Kite Takes Flight", caption: "A short paper story.", hashtags: ["#Paper", "#PhimNgắn"] };
const kit = {
  version: 1, tiktok: social, reels: social, shorts: social,
  aiLabel: "Enable the platform label if the video contains realistic synthetic footage.",
  cover: { frameSeconds: 0, text: "One Last Gust", reason: "The kite’s shape reads at grid size." },
};
const block = (value: unknown) => `\`\`\`dyl-publishing-kit\n${JSON.stringify(value)}\n\`\`\``;

describe("publishing kit", () => {
  it("reads one versioned block with either kind of cover brief", () => {
    const parsed = readPublishingKit(`Draft\r\n${block(kit).replaceAll("\n", "\r\n")}`);
    expect(parsed?.cover).toEqual(kit.cover);
    expect(parsed?.pinnedComment).toBe("");
    const cover = { framePrompt: "Show the kite rising", text: "Over The Roof", reason: "One clear subject." };
    expect(readPublishingKit(block({ ...kit, cover, pinnedComment: "Would you fly it?" }))).toMatchObject({ cover, pinnedComment: "Would you fly it?" });
  });

  it("leaves legacy or malformed content for the text fallback", () => {
    for (const input of [
      "# Legacy posting notes", block({ ...kit, version: 2 }), block(kit) + "\n" + block(kit),
      block({ ...kit, reels: { ...social, hashtags: ["#two words"] } }),
      block({ ...kit, cover: { ...kit.cover, frameSeconds: -1 } }),
      block({ ...kit, cover: { ...kit.cover, text: "One word" } }),
      block({ ...kit, cover: { ...kit.cover, framePrompt: "Two selectors" } }),
      block(kit) + " ".repeat(PUBLISH_KIT_MAX_BYTES),
    ]) expect(readPublishingKit(input)).toBeNull();
  });

  it("keeps over-limit fields visible and counts exactly what the combined copy will paste", () => {
    const caption = "✨".repeat(2200) + "🚀";
    const shorts = { title: "T".repeat(101) + " #Kite", caption: "Description", hashtags: ["#ShortFilm"] };
    const result = readPublishingKit(block({ ...kit, tiktok: { ...social, caption }, shorts }))!;
    expect(publishingFields(result, "tiktok")).toMatchObject({
      paste: `${social.title}\n\n${caption}\n\n#Paper #PhimNgắn`, captionCount: 2202, pasteCount: 2239, limits: { caption: 2200 },
    });
    expect(publishingFields(result, "shorts")).toMatchObject({
      titleCount: 107, paste: "Description\n\n#ShortFilm", hashtagCount: 2, limits: { title: 100, caption: 5000, hashtags: 60 },
    });
  });
});
