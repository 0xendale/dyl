// Types for production-draft.mjs (shared with the film companion, which runs it as plain JavaScript).
export type DraftSlot = { readonly name: string; readonly byteLength: number; readonly sha256: string; readonly mediaType: string | null };
export type DraftLane = { readonly muted: boolean; readonly gain: number };
export type DraftShot = {
  readonly duration?: number;
  readonly setting?: "interior" | "porch" | "water" | "street" | "workspace" | "nature";
  readonly caption?: string;
  readonly fit?: true;
  readonly visual?: DraftSlot;
  readonly narration?: DraftSlot;
};
export type ProductionDraft = {
  readonly aspect: "16:9" | "9:16";
  readonly captions: boolean;
  readonly look: { readonly style: string; readonly palette: string };
  readonly lanes: { readonly narration: DraftLane; readonly music: DraftLane; readonly cues: DraftLane };
  readonly shots: Readonly<Record<string, DraftShot>>;
  readonly music: DraftSlot | null;
};
export const DRAFT_FORMAT: string;
export const DRAFT_VERSION: number;
export const DRAFT_LIMITS: {
  readonly shots: number;
  readonly minSeconds: number;
  readonly maxSeconds: number;
  readonly maxGain: number;
  readonly captionChars: number;
  readonly nameChars: number;
  readonly mediaTypeChars: number;
  readonly audioBytes: number;
  readonly visualBytes: number;
  readonly bodyBytes: number;
  readonly fileBytes: number;
  readonly operations: number;
};
export const DRAFT_ASPECTS: readonly string[];
export const DRAFT_SETTINGS: readonly string[];
export const DRAFT_STYLES: readonly string[];
export const DRAFT_PALETTES: readonly string[];
export function canonical(v: unknown): string;
export function slotProblems(slot: unknown, kind: "audio" | "visual"): string[];
export function draftProblems(draft: unknown, shotCount: number): string[];
