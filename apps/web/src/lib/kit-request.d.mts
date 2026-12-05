// Types for kit-request.mjs (pure; also run by the script tests as plain JavaScript).
import type { CastRole } from "./rig-kit.mjs";
export const REQUEST_FILE: "kit-request.md";
export const STARTER_FILE: "starter-kit.json";
export const OUTPUT_FILE: "kit.json";
export type KitTarget = "character" | "setting";
export const TARGETS: readonly KitTarget[];
export const DESCRIPTION_CHARS: number;
export const REQUEST_BYTES: number;
export type BasePick = { readonly itemId: string; readonly revision: number; readonly sha256: string; readonly key: string; readonly title: string; readonly content: unknown };
export type KitRequestRefusal = "target" | "description" | "cast-incomplete" | "content-invalid" | "role-mismatch" | "too-large" | "changed" | "no-still" | "kit-invalid";
export function cleanDescription(text: unknown): string | null;
export function buildKitRequest(input: { readonly target: string; readonly description: string; readonly cast: Partial<Record<CastRole, BasePick>> }, sha256: (text: string) => Promise<string>): Promise<{ readonly ok: true; readonly request: string; readonly starter: string } | { readonly ok: false; readonly reason: KitRequestRefusal; readonly role?: CastRole }>;
