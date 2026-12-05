// Types for the part of p5.brush 3.3.0 (standalone build) the studio uses. See README.md.
export type BrushPoint = readonly [number, number];
export type MassOptions = { readonly precision?: number; readonly strength?: number; readonly gradient?: number; readonly outline?: boolean; readonly style?: "arcs" | "scribble" };

export function load(canvas: OffscreenCanvas | HTMLCanvasElement): void;
export function clear(color?: string): void;
export function render(): void;
export function push(): void;
export function pop(): void;
export function translate(x: number, y: number): void;
export function seed(n: number): void;
export function noiseSeed(n: number): void;
export function scaleBrushes(factor: number): void;
export function set(name: string, color: string, weight: number): void;
export function noStroke(): void;
export function wash(color: string, opacity: number): void;
export function noWash(): void;
export function mass(name: string, color: string, options?: MassOptions): void;
export function noMass(): void;
export function spline(points: readonly BrushPoint[], curvature?: number): void;
export function polygon(points: readonly BrushPoint[]): void;
