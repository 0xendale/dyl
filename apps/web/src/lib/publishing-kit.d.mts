export const PUBLISH_KIT_MAX_BYTES: number;
export const COVER_SAFE_AREA: { top: number; right: number; bottom: number; left: number };
export const PUBLISH_KIT_FORMAT: string;
export const COVER_BRIEF: string;
export const PUBLISHING_CHAT_PROMPT: string;
export type PublishingPlatform = "tiktok" | "reels" | "shorts";
type Platform = { readonly title: string; readonly caption: string; readonly hashtags: readonly string[] };
type Cover = { readonly text: string; readonly reason: string } & ({ readonly frameSeconds: number } | { readonly framePrompt: string });
export type PublishingKit = Readonly<Record<PublishingPlatform, Platform>> & {
  readonly aiLabel: string;
  readonly pinnedComment: string;
  readonly cover: Cover;
};
export function readPublishingKit(reply: string): PublishingKit | null;
export function publishingFields(kit: PublishingKit, name: PublishingPlatform): {
  title: string; caption: string; tags: string; paste: string;
  titleCount: number; captionCount: number; pasteCount: number; hashtagCount: number;
  limits: { readonly title?: number; readonly caption: number; readonly hashtags?: number };
};
