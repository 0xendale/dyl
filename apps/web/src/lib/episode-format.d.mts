export const EPISODE_FORMATS: {
  readonly standard: { readonly seconds: 60; readonly aspect: "16:9"; readonly platform: "tiktok" };
  readonly shorts: { readonly seconds: 30; readonly aspect: "9:16"; readonly platform: "shorts" };
};
export type EpisodeFormat = keyof typeof EPISODE_FORMATS;
export function isEpisodeFormat(value: unknown): value is EpisodeFormat;
