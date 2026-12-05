export const EPISODE_FORMATS = Object.freeze({
  standard: Object.freeze({ seconds: 60, aspect: "16:9", platform: "tiktok" }),
  shorts: Object.freeze({ seconds: 30, aspect: "9:16", platform: "shorts" }),
});

export function isEpisodeFormat(value) {
  return typeof value === "string" && Object.hasOwn(EPISODE_FORMATS, value);
}
