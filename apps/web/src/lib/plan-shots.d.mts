// Types for plan-shots.mjs (shared with the film companion, which runs it as plain JavaScript).
export type Field = "duration" | "framing" | "action" | "continuity" | "sound" | "caption" | "title" | "scene" | "props" | "choreography" | "other";
export type Draft = { n: number; head: string; lines: string[]; sceneHeading?: string | undefined };
export const MAX_SHOTS: number;
export const SHOT_HEAD: RegExp;
export const HEADING: RegExp;
export const SCENE_HEAD: RegExp;
export function strip(s: string): string;
export function fieldOf(line: string): [Field, string] | null;
export function planDrafts(content: string): { drafts: Draft[]; notes: { sound: string[]; continuity: string[] }; byShot: { sound: Map<number, string[]>; continuity: Map<number, string[]> } };
