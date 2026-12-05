export const PUBLISH_LIMITS = {
  tiktok: { caption: 2200 },
  reels: { caption: 2200, hashtags: 5 },
  shorts: { title: 100, caption: 5000, hashtags: 60 },
};

export const PUBLISH_KIT_MAX_BYTES = 64 * 1024;
export const COVER_SAFE_AREA = { top: 13, right: 16, bottom: 20, left: 6 };

export const PUBLISH_KIT_FORMAT = [
  "Use exactly one ```dyl-publishing-kit fenced JSON block.",
  'Shape: {"version":1,"tiktok":{"title":"…","caption":"…","hashtags":["#Example"]},"reels":{"title":"…","caption":"…","hashtags":["#Example"]},"shorts":{"title":"…","caption":"…","hashtags":["#Example"]},"aiLabel":"…","pinnedComment":"…","cover":{"frameSeconds":0,"text":"Three To Five Words","reason":"…"}}.',
  'Use either cover.frameSeconds (seconds into the finished video) or cover.framePrompt (describe a still to make). The pinnedComment is optional. Leave aiLabel empty only if no disclosure applies. If unsure what was generated, give a conditional reminder to review the platform setting before uploading.',
  'Keep hashtags separate from title and caption. On TikTok and Reels the title is the hook at the start of the caption. Keep the combined hook, caption and hashtags within 2200 characters. Use up to five relevant Reels hashtags. Shorts: title up to 100 characters, description plus hashtags up to 5000 characters. Keep disclosures accurate. For realistic AI-generated or materially altered content, remind the owner to use each applicable platform’s disclosure setting.',
].join("\n");

export const COVER_BRIEF = [
  "Make the opening frame usable as a cover: start on a clear subject or face close-up in action. Keep the hook honest and pay it off in the film.",
  `Use a 3–5-word, large, high-contrast overlay on the still. For a vertical 9:16 cover, keep the subject and text inside the centered 3:4 crop and an approximate UI guide (clear of the top ${COVER_SAFE_AREA.top}%, right ${COVER_SAFE_AREA.right}%, bottom ${COVER_SAFE_AREA.bottom}% and left ${COVER_SAFE_AREA.left}%). Check legibility at phone grid size.`,
].join("\n");

export const PUBLISHING_CHAT_PROMPT = [
  "Draft a publishing kit for this film from the film brief and any context already shared in this chat. Do not claim to have inspected the render. Describe a cover still to make instead of inventing a timestamp. Do not publish, run tools, or create files.",
  COVER_BRIEF,
  PUBLISH_KIT_FORMAT,
].join("\n\n");

const FENCE = /^```dyl-publishing-kit[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm;
const object = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v) => typeof v === "string" && v.trim() !== "";
const tag = /^#[\p{L}\p{M}\p{N}_]+$/u;

function platform(v) {
  if (!object(v) || !text(v.title) || !text(v.caption) || !Array.isArray(v.hashtags) || !v.hashtags.every((s) => typeof s === "string" && tag.test(s))) return null;
  return { title: v.title.trim(), caption: v.caption.trim(), hashtags: v.hashtags };
}

function coverOf(v) {
  if (!object(v) || !text(v.text) || !text(v.reason)) return null;
  const words = v.text.trim().split(/\s+/u).length;
  if (words < 3 || words > 5) return null;
  const fields = { text: v.text.trim(), reason: v.reason.trim() };
  if (v.framePrompt === undefined && Number.isFinite(v.frameSeconds) && v.frameSeconds >= 0) return { ...fields, frameSeconds: v.frameSeconds };
  if (v.frameSeconds === undefined && text(v.framePrompt)) return { ...fields, framePrompt: v.framePrompt.trim() };
  return null;
}

export function readPublishingKit(reply) {
  if (reply.length > PUBLISH_KIT_MAX_BYTES) return null;
  const blocks = [...reply.matchAll(FENCE)];
  if (blocks.length !== 1) return null;
  let value;
  try {
    value = JSON.parse(blocks[0][1]);
  } catch {
    return null;
  }
  if (!object(value) || value.version !== 1 || typeof value.aiLabel !== "string" || (value.pinnedComment !== undefined && typeof value.pinnedComment !== "string")) return null;
  const tiktok = platform(value.tiktok), reels = platform(value.reels), shorts = platform(value.shorts);
  const cover = coverOf(value.cover);
  if (!tiktok || !reels || !shorts || !cover) return null;
  return { tiktok, reels, shorts, cover, aiLabel: value.aiLabel.trim(), pinnedComment: value.pinnedComment?.trim() || "" };
}

export function publishingFields(kit, name) {
  const { title, caption, hashtags } = kit[name];
  const tags = hashtags.join(" ");
  const paste = (name === "shorts" ? [caption, tags] : [title, caption, tags]).filter(Boolean).join("\n\n");
  const limits = PUBLISH_LIMITS[name];
  const count = (s) => name === "tiktok" ? s.length : [...s].length;
  return {
    title, caption, tags, paste,
    titleCount: count(title), captionCount: count(caption), pasteCount: count(paste),
    hashtagCount: (paste.match(/#[\p{L}\p{M}\p{N}_]+/gu)?.length ?? 0)
      + (name === "shorts" ? (title.match(/#[\p{L}\p{M}\p{N}_]+/gu)?.length ?? 0) : 0),
    limits,
  };
}
