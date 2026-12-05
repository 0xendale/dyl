// The attribute diagram's data: what the parsed shots of a film say about it (settings, moods, props, poses and
// sound), plus the film's chosen style and palette, each tied to the pipeline step it feeds and to the shots that use
// it. Derived on every render from the shots; nothing here is stored.

import type { FilmLook } from "./look";
import { cuesOf, isSilenceCue, shotMood, type ParsedWorkspaceShot } from "./workspace-video";

export type AttributeKind = "setting" | "mood" | "prop" | "character" | "audio" | "style" | "palette";
export type PipelineStep = "script" | "scenes" | "shots" | "export";
export const PIPELINE_STEPS: readonly PipelineStep[] = ["script", "scenes", "shots", "export"];
// Where each kind of attribute enters the pipeline: places and light shape scenes, what is in frame shapes shots,
// and the look is applied when the frames are drawn for preview and export.
export const ATTRIBUTE_TARGET: Readonly<Record<AttributeKind, PipelineStep>> = {
  setting: "scenes",
  mood: "scenes",
  prop: "shots",
  character: "shots",
  audio: "shots",
  style: "export",
  palette: "export",
};

export type FilmAttribute = {
  readonly id: string;
  readonly kind: AttributeKind;
  readonly value: string;
  // shot numbers (1-based) that use the attribute, in order
  readonly shots: readonly number[];
  readonly target: PipelineStep;
};

export function filmAttributes(shots: readonly ParsedWorkspaceShot[], look: FilmLook): FilmAttribute[] {
  const found = new Map<string, { kind: AttributeKind; value: string; shots: number[] }>();
  const add = (kind: AttributeKind, value: string | undefined, shot: number) => {
    if (!value) return;
    const id = `${kind}:${value}`;
    const entry = found.get(id) ?? { kind, value, shots: [] };
    if (!entry.shots.includes(shot)) entry.shots.push(shot);
    found.set(id, entry);
  };
  for (const s of shots) {
    const n = s.shotNumber;
    add("setting", s.setting, n);
    add("mood", shotMood(s), n);
    for (const p of s.props ?? []) add("prop", p, n);
    if ((s.characterCount ?? 1) > 0) add("character", s.pose ?? "standing", n);
    for (const c of isSilenceCue(s.soundCue) ? ["silence"] : cuesOf(s.soundCue)) add("audio", c, n);
  }
  const all = shots.map((s) => s.shotNumber);
  const order: readonly AttributeKind[] = ["setting", "mood", "character", "prop", "audio"];
  const derived = [...found.entries()]
    .map(([id, e]) => ({ id, kind: e.kind, value: e.value, shots: e.shots, target: ATTRIBUTE_TARGET[e.kind] }))
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.shots[0]! - b.shots[0]! || a.value.localeCompare(b.value));
  return [
    ...derived,
    { id: "style", kind: "style", value: look.style, shots: all, target: "export" },
    { id: "palette", kind: "palette", value: look.palette, shots: all, target: "export" },
  ];
}

// The next shot (after `current`, wrapping round) that uses an attribute; `current` itself only when it is the only one.
export function nextShotUsing(attribute: FilmAttribute, current: number): number | null {
  if (attribute.shots.length === 0) return null;
  return attribute.shots.find((n) => n > current) ?? attribute.shots[0]!;
}

export type PipelineSummary = { readonly scenes: number; readonly shots: number; readonly seconds: number };
// Scenes are the distinct scene headings of the shots; shots without one are counted by their setting.
export function pipelineSummary(shots: readonly ParsedWorkspaceShot[]): PipelineSummary {
  const scenes = new Set(shots.map((s) => s.sceneHeading?.trim().toLowerCase() || `setting:${s.setting ?? "?"}`));
  return { scenes: scenes.size, shots: shots.length, seconds: shots.reduce((t, s) => t + s.durationSeconds, 0) };
}
