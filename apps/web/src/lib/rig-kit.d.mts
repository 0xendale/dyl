// Types for rig-kit.mjs (shared with the film companion, which runs it as plain JavaScript).
export type Vec = readonly [number, number];
export type RigPart = { readonly svg: string; readonly size: Vec; readonly pivot: Vec; readonly raster?: 1 | 2; readonly shadow?: false };
export type ResourceKind = "character" | "setting" | "prop";
export type RigResource = {
  readonly format: "dyl-rig-resource";
  readonly version: 1;
  readonly kind: ResourceKind;
  readonly key: string;
  readonly title: string;
  readonly rig: "paper-biped@1" | "paper-room@1" | "folded-sheet@1" | "reaching-arm@1";
  readonly parts: Readonly<Record<string, RigPart>>;
  readonly data: unknown;
};
export type CastRef = { readonly key: string; readonly sha256: string };
export type CastRole = "character" | "setting" | "sheet" | "arm";
export type TrackKey = readonly [number, unknown, string?];
export type RigScene = {
  readonly format: "dyl-rig-scene";
  readonly version: 1;
  readonly key: string;
  readonly title: string;
  readonly cast: { readonly character: CastRef; readonly setting: CastRef; readonly sheet: CastRef; readonly arm?: CastRef };
  readonly duration: number;
  readonly stance: string;
  readonly attach: readonly { readonly t: number; readonly to: string; readonly anchor: string }[];
  readonly tracks: Readonly<Record<string, readonly TrackKey[]>>;
  readonly steps: Readonly<Record<string, readonly (readonly [number, string])[]>>;
  readonly contact?: { readonly time: number; readonly hand: "Front" | "Back"; readonly anchor: string; readonly holdUntil: number };
  readonly reviewFrames?: Readonly<Record<string, number>>;
};
export type RigKit = { readonly format: "dyl-rig-kit"; readonly version: 1; readonly title: string; readonly resources: readonly RigResource[]; readonly scenes: readonly RigScene[] };
export type Cast = { readonly character: RigResource; readonly setting: RigResource; readonly sheet: RigResource; readonly arm?: RigResource | undefined };
export type Design = {
  readonly parts: Readonly<Record<string, RigPart>>;
  readonly location: { readonly size: Vec; readonly layers: readonly { readonly part: string; readonly at: Vec; readonly slot: "back" | "front" }[] };
  readonly paper: string;
  readonly grain: string | null;
};
export type Placement = { readonly part: string; readonly x: number; readonly y: number; readonly rot: number; readonly sx: number; readonly sy: number; readonly shade: boolean };
export type Solved = { readonly t: number; readonly camera: { readonly at: Vec; readonly zoom: number }; readonly items: readonly Placement[]; readonly debug: { readonly holder: string; readonly anchors: Readonly<Record<string, Vec>>; readonly hands: Readonly<Record<"Front" | "Back", { readonly grip: Vec }>> } };

export const KIT_FORMAT: "dyl-rig-kit";
export const RESOURCE_FORMAT: "dyl-rig-resource";
export const SCENE_FORMAT: "dyl-rig-scene";
export const LIMITS: Readonly<{
  kitBytes: number; resourceBytes: number; sceneBytes: number; svgBytes: number; parts: number; kitResources: number; kitScenes: number; svgElements: number; svgDepth: number; svgAttrs: number; svgAttrChars: number; svgFilterPrimitives: number;
  partSide: number; resourcePixels: number; keys: number; attach: number; anchors: number; layers: number; stances: number; reviewFrames: number; coord: number; minDuration: number; maxDuration: number; fps: number; contactGap: number; titleChars: number;
}>;
export const KEY: RegExp;
export const RIGS: Readonly<Record<ResourceKind, readonly string[]>>;
export const BIPED_PARTS: readonly string[];
export const ROLES: Readonly<Record<CastRole, string>>;
export const EASES: readonly string[];
export const ease: Readonly<Record<"linear" | "inOutSine" | "inOutCubic" | "outCubic" | "outBack", (t: number) => number>>;
export function canonicalJson(v: unknown): string;
export function svgProblems(svg: unknown): string[];
export function resourceProblems(r: unknown): string[];
export function sceneProblems(s: unknown): string[];
export function castProblems(scene: RigScene, cast: Cast): string[];
export function motionProblems(design: Design, scene: RigScene): string[];
export type MotionDiagnostics = { readonly frames: number; readonly durationSeconds: number; readonly contact: { readonly hand: string; readonly anchor: string; readonly from: number; readonly until: number; readonly maxGapPx: number } | null; readonly maxTargetMissPx: { readonly Front: number; readonly Back: number }; readonly handTravelPx: { readonly Front: number; readonly Back: number }; readonly jointsInViewFraction: number };
export function motionDiagnostics(design: Design, scene: RigScene): MotionDiagnostics;
export function kitProblems(kit: unknown, size: number): string[];
export function composeDesign(cast: Cast): Design;
export function stillScene(cast: Partial<Record<CastRole, { readonly content: RigResource; readonly ref: CastRef } | undefined>>, key?: string, title?: string): RigScene | null;
export function solve(design: Design, scene: RigScene, t: number, blink?: (t: number, key: string) => number): Solved;
