export const ease: Readonly<Record<"linear" | "inOutSine" | "inOutCubic" | "outCubic" | "outBack", (t: number) => number>>;
export function bendDistance(distance: number, firstLength: number, secondLength: number, clearance: number): number;
export function firstBoneOffset(distance: number, firstLength: number, secondLength: number): number;
export function rotatePoint(point: readonly [number, number], angle: number): readonly [number, number];
