"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useUi } from "../../../lib/language";
import { bindShotScene, draftPath, readProductionDraft, saveProductionDraft, type DraftPin, type DraftState, readFilmOutputFile, readFilmOutputs, readMaterials, readResourceContent, readResourceOperation, readResources, readRevisionText, saveFilmOutput, undoResourceOperation, writeManualPlan, type FilmVideoOutputRequest, type FilmVideoOutputSummary, type ResourceLibrary, type ResourceOperation, type SceneBinding, type ShotBinding, isSceneBinding } from "../../../lib/film-companion";
import { loadRigFrame, type Rasterize, type RigFrame } from "../../../lib/rig-render";
import {
  ASPECTS,
  DEFAULT_LANES,
  MAX_SHOT_SECONDS,
  MIN_SHOT_SECONDS,
  VIDEO_FPS,
  bytesToBase64,
  clampDuration,
  decodeAudioFile,
  drawShotFrame,
  encoderSupport,
  exportWorkspaceVideo,
  isSilenceCue,
  mixFilmAudio,
  parseShotPlanDocument,
  sha256Hex,
  shotAt,
  timeline,
  toAudioBuffer,
  type AspectRatio,
  type Ctx2D,
  type DecodedAudio,
  type EncoderFactory,
  type MixLanes,
  type SceneSetting,
  type ShotVisual,
  type StereoBuffer,
} from "../../../lib/workspace-video";
import { DEFAULT_LOOK, type FilmLook } from "../../../lib/look";
import { canonical, DRAFT_LIMITS, draftProblems, slotProblems } from "../../../lib/production-draft.mjs";
import type { DraftShot, DraftSlot, ProductionDraft } from "../../../lib/production-draft.mjs";
import { AttributeDiagram } from "./attribute-diagram";
import { TimelineStage } from "./timeline-stage";
import { readTimelineDocument } from "../../../lib/timeline-document";
import { planToTimelineDocument } from "../../../lib/plan-to-timeline";

// Preview & export of the film's selected shot plan: the plan text is parsed into shots, drawn on a canvas with a
// soundtrack, and encoded to an MP4 that can be saved to <workspace>/films/<id>/output/. Local files attached here
// stay in this page's memory; only a finished MP4 and its provenance are sent, and only to the companion.

// `manualShotPlans`: the companion can save a typed plan as a new plan revision (offered for a converted timeline)
type Conn = { readonly endpoint: string; readonly code: string; readonly manualShotPlans?: boolean };
export type StagePlan = { readonly materialId: string; readonly revision: number; readonly sha256: string; readonly title: string };
export type StageScript = { readonly materialId: string; readonly revision: number; readonly title: string; readonly sha256?: string };
// `slot`: the file's name, size, sha256 and browser-reported type, as a production settings draft records it
type Attached<T> = { readonly value: T; readonly name: string; readonly url?: string; readonly slot?: DraftSlot };
// slots of a restored draft whose files are not attached in this page (never shown as loaded)
type Missing = { readonly visual: Readonly<Record<string, DraftSlot>>; readonly narration: Readonly<Record<string, DraftSlot>>; readonly music: DraftSlot | null };
const NO_MISSING: Missing = { visual: {}, narration: {}, music: null };
type Expected = { readonly revision: number; readonly sha256: string } | null;
// one draft save at a time, kept with its exact request bytes until its outcome is known
type DraftPending = { readonly operationId: string; readonly expected: Expected; readonly body: string; readonly state: "sending" | "unknown" };
const samePin = (a: DraftPin | null, b: DraftPin | null) => (a === null || b === null ? a === b : a.materialId === b.materialId && a.revision === b.revision && a.sha256 === b.sha256);
const sameBytes = (a: DraftSlot | undefined | null, b: DraftSlot | undefined | null) => !!a && !!b && a.byteLength === b.byteLength && a.sha256 === b.sha256;
const mb = (n: number) => `${Math.round(n / 1048576)} MB`;
type SaveState = { readonly kind: "saving" | "unknown" } | { readonly kind: "saved"; readonly output: FilmVideoOutputSummary } | { readonly kind: "error"; readonly category: string };
// A finished video keeps what it was encoded from (bytes, encoded duration and the settings used), so every save of it,
// including a retry after a refusal, sends that same request whatever the page's settings are now.
type Encoded = { readonly bytes: Uint8Array; readonly metadata: Omit<FilmVideoOutputRequest, "mp4Base64" | "sha256"> };
type ExportState =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly fraction: number }
  | { readonly kind: "cancelled" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "done"; readonly url: string; readonly fileName: string; readonly video: Encoded; readonly save: SaveState };

// A local picture or clip, decoded by the browser.
export async function loadVisualFile(file: File): Promise<Attached<ShotVisual>> {
  const url = URL.createObjectURL(file);
  try {
    if (file.type.startsWith("video/")) {
      const el = Object.assign(document.createElement("video"), { muted: true, playsInline: true, preload: "auto", src: url });
      await new Promise<void>((resolve, reject) => {
        el.addEventListener("loadeddata", () => resolve(), { once: true });
        el.addEventListener("error", () => reject(new Error("video")), { once: true });
      });
      return { value: { kind: "video", source: el, width: el.videoWidth, height: el.videoHeight }, name: file.name, url };
    }
    const img = new Image();
    img.src = url;
    await img.decode();
    return { value: { kind: "image", source: img, width: img.naturalWidth, height: img.naturalHeight }, name: file.name, url };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

type BindBody = Parameters<typeof bindShotScene>[3];
type Pending = ({ readonly kind: "bind"; readonly body: BindBody } | { readonly kind: "undo"; readonly target: string; readonly operationId: string }) & { readonly state: "sending" | "unknown" };

// Shown instead of a shot whose accepted scene cannot be drawn: never the drawn default in its place.
function drawUnavailable(ctx: Ctx2D, w: number, h: number, text: string) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#2b2326";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#f3e7cf";
  ctx.font = `500 ${Math.round(Math.min(w, h) * 0.035)}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text.length > 90 ? `${text.slice(0, 89)}…` : text, w / 2, h / 2, w * 0.9);
  ctx.restore();
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${(Math.floor(s) % 60).toString().padStart(2, "0")}`;

export function FilmPreviewStage({
  conn,
  filmId,
  plan,
  filmTitle,
  filmBrief,
  selectedScript,
  decodeAudio = decodeAudioFile,
  loadVisual = loadVisualFile,
  encoder,
  canEncode = encoderSupport,
  resources = false,
  resourceVersion = 0,
  rasterize,
  onAskScene,
  accepted = null,
  drafts = null,
}: {
  readonly conn: Conn;
  readonly filmId: string;
  readonly plan: StagePlan;
  readonly filmTitle?: string | undefined;
  readonly filmBrief?: string | undefined;
  readonly selectedScript?: StageScript | null | undefined;
  readonly decodeAudio?: (file: File) => Promise<DecodedAudio>;
  readonly loadVisual?: (file: File) => Promise<Attached<ShotVisual>>;
  readonly encoder?: EncoderFactory;
  readonly canEncode?: (aspect: AspectRatio) => Promise<boolean>;
  // the companion keeps a resource library: shots can use accepted rig scenes (docs/FILM_RESOURCES.md)
  readonly resources?: boolean;
  // bumped by the page when the library changed elsewhere (Resources tab): the library is read again, edits here stay
  readonly resourceVersion?: number;
  readonly rasterize?: Rasterize;
  // opens the agent chat with the scene-data task for this shot (the owner still previews, sends and accepts)
  readonly onAskScene?: ((shotNumber: number) => void) | undefined;
  // a scene accepted in the agent panel: offered for Undo here like any other choice
  readonly accepted?: ResourceOperation | null | undefined;
  // the companion keeps production settings drafts (docs/SHOT_PLANS.md); null: this page only
  readonly drafts?: { readonly workspaceId: string } | null | undefined;
}) {
  const { t } = useUi();
  const id = useId();
  const [text, setText] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [scriptRevision, setScriptRevision] = useState<number | null>(null);
  const [scriptText, setScriptText] = useState<string | null>(null);
  const [scriptTitle, setScriptTitle] = useState<string | null>(selectedScript?.title ?? null);
  const [aspect, setAspect] = useState<AspectRatio>("16:9");
  const [captions, setCaptions] = useState(true);
  const [durations, setDurations] = useState<Record<string, number>>({});
  const [settings, setSettings] = useState<Record<string, SceneSetting>>({});
  const [captionOverrides, setCaptionOverrides] = useState<Record<string, string>>({});
  const [fit, setFit] = useState<Record<string, boolean>>({});
  const [visuals, setVisuals] = useState<Record<string, Attached<ShotVisual>>>({});
  const [narration, setNarration] = useState<Record<string, Attached<DecodedAudio>>>({});
  const [music, setMusic] = useState<Attached<DecodedAudio> | null>(null);
  const [lanes, setLanes] = useState<MixLanes>(DEFAULT_LANES);
  // the film's style and palette, chosen in the attribute diagram; page memory only, like the other studio settings
  const [look, setLook] = useState<FilmLook>(DEFAULT_LOOK);
  const [selected, setSelected] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [exp, setExp] = useState<ExportState>({ kind: "idle" });
  const [outputs, setOutputs] = useState<readonly FilmVideoOutputSummary[] | "unavailable" | null>(null);
  const [replay, setReplay] = useState<{ readonly n: number; readonly url: string; readonly fileName: string } | null>(null);
  // accepted rig scenes: the library, each applicable binding's drawable frame (by binding operation), and the
  // intent of the last scene choice (one operation id per intent, so a resend after a lost answer replays)
  // null while the library is being read for the first time; "unavailable" when it could not be read or is not usable.
  // Either way the stored choices are unknown, so preview and export are held (never drawn with the default instead).
  const [library, setLibrary] = useState<ResourceLibrary | "unavailable" | null>(null);
  const [rigFrames, setRigFrames] = useState<Record<string, { readonly kind: "ready"; readonly frame: RigFrame } | { readonly kind: "error"; readonly message: string }>>({});
  const [sceneChoice, setSceneChoice] = useState<Record<string, string>>({});
  // one write at a time (a scene choice or its Undo), kept with its exact request and operation id until its outcome is
  // known: while it is unknown no other write is offered; Check reads that operation, Send again repeats it exactly
  const [pending, setPending] = useState<Pending | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [lastBind, setLastBind] = useState<ResourceOperation | null>(null);
  // production settings draft: what the companion has saved for this exact identity, missing attachment slots,
  // files being read (Save waits for them) and a restore/remove counter that fences reads still in flight
  const [missing, setMissing] = useState<Missing>(NO_MISSING);
  const [attaching, setAttaching] = useState(0);
  const epoch = useRef(0);
  const [server, setServer] = useState<DraftState | "error" | null>(null);
  const [draftPending, setDraftPending] = useState<DraftPending | null>(null);
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const planPin = useMemo(() => ({ materialId: plan.materialId, revision: plan.revision, sha256: plan.sha256 }), [plan]);
  // undefined while the film's script selection is not known (or has no hash): no draft is read or saved then
  const scriptPin: DraftPin | null | undefined = selectedScript === undefined ? undefined : selectedScript === null ? null : selectedScript.sha256 ? { materialId: selectedScript.materialId, revision: selectedScript.revision, sha256: selectedScript.sha256 } : undefined;
  const dPath = drafts && scriptPin !== undefined ? draftPath(filmId, planPin, scriptPin) : null;
  const pathNow = useRef(dPath);
  pathNow.current = dPath;
  const canvas = useRef<HTMLCanvasElement>(null);
  const alive = useRef(true);
  const abort = useRef<AbortController | null>(null);
  const urls = useRef(new Set<string>());
  const keep = (url: string) => (urls.current.add(url), url);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abort.current?.abort();
      stopAudio();
      void audio.current.ctx?.close?.().catch(() => {});
      for (const u of urls.current) URL.revokeObjectURL(u);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    void (async () => {
      const r = await readRevisionText(conn.endpoint, conn.code, plan.materialId, plan.revision, "plans");
      if (!alive.current) return;
      if (r.kind === "ok") setText(r.value);
      else setLoadError(true);
      const m = await readMaterials(conn.endpoint, conn.code, "plans");
      if (!alive.current || m.kind !== "ok") return;
      const sourceScript = m.value.materials.find((x) => x.id === plan.materialId)?.revisions.find((x) => x.n === plan.revision)?.source.script ?? null;
      // the export records the script the plan was made from; a plan written by hand names none, so none is claimed
      setScriptRevision(sourceScript?.revision ?? null);
      const targetScript = selectedScript ?? (sourceScript ? { materialId: sourceScript.materialId, revision: sourceScript.revision, title: "" } : null);
      if (targetScript) {
        const sr = await readRevisionText(conn.endpoint, conn.code, targetScript.materialId, targetScript.revision, "scripts");
        if (!alive.current) return;
        if (sr.kind === "ok") {
          setScriptText(sr.value);
          if (targetScript.title) setScriptTitle(targetScript.title);
        }
      }
    })();
    void loadOutputs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const loadLibrary = async () => {
    if (!resources) return;
    const r = await readResources(conn.endpoint, conn.code);
    if (!alive.current) return;
    if (r.kind === "ok" && r.value.state === "ok") {
      setLibrary(r.value);
      // a scene that failed to load is tried again against the new summary
      setRigFrames((m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v.kind === "ready")));
    } else setLibrary("unavailable");
  };
  useEffect(() => {
    void loadLibrary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resourceVersion]);
  useEffect(() => {
    if (accepted) setLastBind(accepted);
  }, [accepted]);
  const held = resources && (library === null || library === "unavailable");
  // a binding applies only to the plan revision it was made for; it is drawn from exactly its pinned revisions
  const bindings = useMemo(() => (library && library !== "unavailable" ? (library.bindings[filmId] ?? {}) : {}), [library, filmId]);
  const applies = (b: ShotBinding | undefined): b is SceneBinding => isSceneBinding(b) && b.plan.materialId === planPin.materialId && b.plan.revision === planPin.revision && b.plan.sha256 === planPin.sha256;
  useEffect(() => {
    if (!library || library === "unavailable") return;
    for (const b of Object.values(bindings)) {
      if (!applies(b) || rigFrames[b.operationId]) continue;
      void (async () => {
        try {
          const rev = library.items.find((i) => i.id === b.itemId)?.revisions[b.revision - 1];
          if (!rev || !rev.available || rev.sha256 !== b.sha256) throw new Error(t("the accepted scene revision is unavailable", "bản cảnh đã duyệt không dùng được"));
          const scene = await readResourceContent(conn.endpoint, conn.code, b.itemId, b.revision);
          if (scene.kind !== "ok") throw new Error(t("the scene could not be read", "không đọc được cảnh"));
          const cast: Record<string, unknown> = {};
          for (const pin of rev.pins) {
            const c = await readResourceContent(conn.endpoint, conn.code, pin.itemId, pin.revision);
            if (c.kind !== "ok") throw new Error(t(`its ${pin.role} r${pin.revision} could not be read`, `không đọc được ${pin.role} r${pin.revision}`));
            cast[pin.role] = c.value;
          }
          const frame = await loadRigFrame(scene.value, cast, rasterize);
          if (alive.current) setRigFrames((m) => ({ ...m, [b.operationId]: { kind: "ready", frame } }));
        } catch (e) {
          if (alive.current) setRigFrames((m) => ({ ...m, [b.operationId]: { kind: "error", message: e instanceof Error ? e.message : String(e) } }));
        }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library, bindings]);
  const loadOutputs = async () => {
    const r = await readFilmOutputs(conn.endpoint, conn.code, filmId);
    if (alive.current) setOutputs(r.kind === "ok" ? r.value : "unavailable");
  };
  // Reads what is saved; never changes the page's settings (only Restore does).
  const loadDraft = async (): Promise<DraftState | null> => {
    const p = dPath;
    if (!p || !drafts) return null;
    const r = await readProductionDraft(conn.endpoint, conn.code, p);
    if (!alive.current || pathNow.current !== p) return null;
    const id = r.kind === "ok" ? r.value.identity : null;
    // the companion must describe exactly this identity; anything else is never offered as these settings
    if (!id || id.workspaceId !== drafts.workspaceId || id.filmId !== filmId || !samePin(id.plan, planPin) || !samePin(id.script, scriptPin ?? null)) {
      setServer("error");
      return null;
    }
    setServer(r.kind === "ok" ? r.value : "error");
    return r.kind === "ok" ? r.value : null;
  };
  useEffect(() => {
    void loadDraft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dPath]);

  const materialContext = useMemo(
    () => (filmTitle || filmBrief || scriptText || scriptTitle ? { filmTitle, brief: filmBrief, scriptTitle: scriptTitle ?? undefined, scriptText: scriptText ?? undefined } : undefined),
    [filmTitle, filmBrief, scriptTitle, scriptText],
  );
  // a plan whose body is a scene timeline is that film; only prose plans take the procedural path below
  const timelineDoc = useMemo(() => (text === null ? null : readTimelineDocument(text)), [text]);
  const parsed = useMemo(() => (text === null || timelineDoc ? null : parseShotPlanDocument(text, materialContext)), [text, timelineDoc, materialContext]);
  // "Convert to scene timeline": the converted plan text, shown for review; saving it makes a new plan revision only
  const [converted, setConverted] = useState<{ readonly title: string; readonly text: string; readonly unknowns: readonly string[] } | null>(null);
  const [convertCopied, setConvertCopied] = useState<boolean | null>(null);
  type ConvertSave = { readonly kind: "saving" | "unknown" | "saved" } | { readonly kind: "error"; readonly category: string };
  const [convertSave, setConvertSave] = useState<ConvertSave | null>(null);
  // kept until the outcome is known, so a retry after a lost answer is the same request
  const convertOp = useRef<string | null>(null);
  const convert = () => {
    if (!parsed) return;
    const title = `${plan.title} (scene timeline)`.slice(0, 200);
    const doc = planToTimelineDocument(parsed, { title: plan.title });
    setConverted({ title, text: doc.text, unknowns: doc.unknowns });
    setConvertCopied(null);
    setConvertSave(null);
    convertOp.current = null;
  };
  const saveConverted = async () => {
    if (!converted) return;
    convertOp.current ??= crypto.randomUUID();
    setConvertSave({ kind: "saving" });
    // the workspace upgrade agreement lives in "Write a shot plan"; it is never given implicitly here
    const r = await writeManualPlan(conn.endpoint, conn.code, filmId, converted.title, converted.text, convertOp.current, false);
    if (!alive.current) return;
    if (r.kind === "unknown") return setConvertSave({ kind: "unknown" });
    convertOp.current = null;
    setConvertSave(r.kind === "ok" ? { kind: "saved" } : { kind: "error", category: r.kind === "error" ? r.category : r.kind });
  };
  // per shot id: the drawable rig frame of its applicable binding, or why a chosen scene cannot be drawn (then the shot
  // is shown as unavailable and export waits; the drawn default is never substituted for an accepted scene)
  const rigOf = useMemo(() => {
    const out: Record<string, { readonly frame?: RigFrame; readonly blocked?: string }> = {};
    for (const s of parsed?.shots ?? []) {
      const b = bindings[String(s.shotNumber)];
      if (!applies(b)) continue;
      // availability as the library reports it now: a cached frame never outlives its revision or cast
      const rev = library && library !== "unavailable" ? library.items.find((i) => i.id === b.itemId)?.revisions[b.revision - 1] : undefined;
      const usable = !!rev && rev.available && rev.sha256 === b.sha256 && rev.pins.every((p) => library !== "unavailable" && !!library?.items.find((i) => i.id === p.itemId)?.revisions[p.revision - 1]?.available);
      const f = rigFrames[b.operationId];
      out[s.id] = !usable ? { blocked: t("the accepted scene revision is unavailable", "bản cảnh đã duyệt không dùng được") } : !f ? { blocked: t("loading the accepted scene…", "đang tải cảnh đã duyệt…") } : f.kind === "ready" ? { frame: f.frame } : { blocked: f.message };
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed, bindings, rigFrames, library]);
  const shots = useMemo(
    () =>
      (parsed?.shots ?? []).map((s) => {
        const rig = rigOf[s.id]?.frame;
        if (rig) return { ...s, ...(settings[s.id] ? { setting: settings[s.id] } : {}), caption: captionOverrides[s.id] !== undefined ? captionOverrides[s.id]! : s.caption, durationSeconds: rig.scene.duration };
        const n = narration[s.id];
        const setting = settings[s.id] ?? s.setting;
        const caption = captionOverrides[s.id] !== undefined ? captionOverrides[s.id]! : s.caption;
        return {
          ...s,
          ...(setting ? { setting } : {}),
          caption,
          durationSeconds: fit[s.id] && n ? clampDuration(n.value.duration + 0.3) : (durations[s.id] ?? s.durationSeconds),
        };
      }),
    [parsed, durations, settings, captionOverrides, fit, narration, rigOf],
  );
  const rigs = useMemo(() => Object.fromEntries(Object.entries(rigOf).flatMap(([k, v]) => (v.frame ? [[k, v.frame]] : []))), [rigOf]);
  const blocked = Object.entries(rigOf).filter(([, v]) => v.blocked);
  const tl = useMemo(() => timeline(shots), [shots]);
  const { width, height } = ASPECTS[aspect];
  const visualOf = useMemo(() => Object.fromEntries(Object.entries(visuals).map(([k, v]) => [k, v.value])), [visuals]);

  // the mix, computed when first needed after anything that changes it
  const mixCache = useRef<{ key: unknown; value: StereoBuffer } | null>(null);
  const mixKey = useMemo(() => ({}), [shots, lanes, narration, music]);
  // the narration lengths that time speaking mouths, shared by preview and export (none while the lane is silent)
  const narrationSeconds = useMemo(
    () => (lanes.narration.muted || lanes.narration.gain <= 0 ? {} : Object.fromEntries(Object.entries(narration).map(([k, v]) => [k, v.value.duration]))),
    [lanes, narration],
  );
  const mix = () => {
    if (mixCache.current?.key !== mixKey) mixCache.current = { key: mixKey, value: mixFilmAudio({ shots, lanes, narration: Object.fromEntries(Object.entries(narration).map(([k, v]) => [k, v.value])), music: music?.value ?? null }) };
    return mixCache.current.value;
  };

  // drawing the frame at `time`
  const draw = (at: number) => {
    const ctx = canvas.current?.getContext("2d") as Ctx2D | null | undefined;
    const s = shotAt(tl.shots, at);
    if (!ctx || !s) return;
    const local = Math.max(0, Math.min(s.duration - 1e-6, at - s.start));
    const v = visualOf[s.shot.id];
    if (held) return drawUnavailable(ctx, width, height, library === null ? t("Reading this film's accepted scenes…", "Đang đọc các cảnh đã duyệt của phim…") : t("The accepted scenes cannot be read, so the preview is held.", "Không đọc được các cảnh đã duyệt, nên xem trước đang tạm dừng."));
    const why = rigOf[s.shot.id]?.blocked;
    if (why) return drawUnavailable(ctx, width, height, t(`Shot ${s.shot.shotNumber}: its accepted scene cannot be drawn (${why}).`, `Cảnh ${s.shot.shotNumber}: không vẽ được cảnh đã duyệt (${why}).`));
    if (v?.kind === "video" && v.source instanceof HTMLVideoElement && Math.abs(v.source.currentTime - local) > 0.25) v.source.currentTime = local;
    drawShotFrame(ctx, s, local, { width, height, captions, visual: v, look, narrationSeconds: narrationSeconds[s.shot.id], rig: rigs[s.shot.id] });
  };
  useEffect(() => {
    if (!playing) draw(time);
  });

  // playback: WebAudio is the clock when there is one
  const audio = useRef<{ ctx: AudioContext | null; node: AudioBufferSourceNode | null; startedAt: number; frame: number }>({ ctx: null, node: null, startedAt: 0, frame: 0 });
  const now = () => (audio.current.ctx ? audio.current.ctx.currentTime : performance.now() / 1000);
  function stopAudio() {
    const a = audio.current;
    cancelAnimationFrame(a.frame);
    try {
      a.node?.stop();
    } catch {
      // already stopped
    }
    a.node = null;
  }
  const play = (from: number) => {
    stopAudio();
    const start = from >= tl.duration - 1e-3 ? 0 : from;
    const a = audio.current;
    const AC = typeof AudioContext === "undefined" ? null : AudioContext;
    if (AC && !a.ctx) a.ctx = new AC({ sampleRate: 48000 });
    if (a.ctx) {
      void a.ctx.resume();
      const node = a.ctx.createBufferSource();
      node.buffer = toAudioBuffer(mix());
      node.connect(a.ctx.destination);
      node.start(0, start);
      a.node = node;
    }
    a.startedAt = now() - start;
    setPlaying(true);
    const tick = () => {
      const at = now() - a.startedAt;
      if (at >= tl.duration) {
        stopAudio();
        setPlaying(false);
        setTime(tl.duration);
        return;
      }
      draw(at);
      setTime(at);
      a.frame = requestAnimationFrame(tick);
    };
    a.frame = requestAnimationFrame(tick);
  };
  const pause = () => {
    stopAudio();
    setPlaying(false);
  };
  // a change to the picture or the mix while playing carries on from the same moment with the new settings
  const restart = useRef(play);
  restart.current = play;
  useEffect(() => {
    if (playing) restart.current(now() - audio.current.startedAt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mixKey, captions, aspect, visuals, look, narrationSeconds, rigs]);

  const seekTo = (at: number) => {
    const v = Math.max(0, Math.min(tl.duration, at));
    setTime(v);
    const s = shotAt(tl.shots, v);
    if (s) setSelected(s.shot.shotNumber - 1);
    if (playing) play(v);
  };

  // Reads a chosen file's bytes for its slot (size within the app's media limits, sha256), then decodes it. A slot
  // restored without its file takes only the same bytes. A read that ends after a Restore or a removal is dropped.
  const missingNow = useRef(missing);
  missingNow.current = missing;
  // per slot (kind + shot, or the music track): the latest choice or removal; an older read that ends later is dropped
  const slotSeq = useRef(0);
  const slotTurn = useRef<Record<string, number>>({});
  const slotKey = (kind: "visual" | "narration" | "music", shotId?: string) => (kind === "music" ? "music" : `${kind}:${shotId}`);
  const claimSlot = (key: string) => (slotTurn.current[key] = ++slotSeq.current);
  const attachFile = async <T,>(file: File | undefined, kind: "visual" | "narration" | "music", load: (f: File) => Promise<Attached<T>>, done: (v: Attached<T>, shotId: string) => void) => {
    if (!file) return;
    setFileError(null);
    const max = kind === "visual" ? DRAFT_LIMITS.visualBytes : DRAFT_LIMITS.audioBytes;
    if (file.size < 1 || file.size > max) return setFileError(t(`“${file.name}” is empty or larger than ${mb(max)}.`, `“${file.name}” trống hoặc lớn hơn ${mb(max)}.`));
    const e = epoch.current;
    // the shot this file was chosen for, fixed now: a late read never lands on another shot
    const shotId = current.id;
    const want = kind === "music" ? missingNow.current.music : missingNow.current[kind][shotId];
    const key = slotKey(kind, shotId);
    const turn = claimSlot(key);
    const superseded = () => slotTurn.current[key] !== turn;
    setAttaching((n) => n + 1);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const sha256 = await sha256Hex(bytes);
      if (!alive.current || superseded()) return;
      if (epoch.current !== e) return setFileError(t(`“${file.name}” was not attached: the settings changed while it was read. Attach it again.`, `Chưa gắn “${file.name}”: thiết lập đã đổi trong lúc đọc tệp. Hãy gắn lại.`));
      if (want && !sameBytes(want, { ...want, byteLength: bytes.length, sha256 }))
        return setFileError(t(`“${file.name}” is not the saved file “${want.name}” (${want.byteLength} bytes, SHA-256 ${want.sha256.slice(0, 12)}…). Nothing was replaced. Attach that same file, or remove the missing file first to use another one.`, `“${file.name}” không phải tệp đã lưu “${want.name}” (${want.byteLength} byte, SHA-256 ${want.sha256.slice(0, 12)}…). Không thay gì cả. Hãy gắn đúng tệp đó, hoặc bỏ tệp đang thiếu trước khi dùng tệp khác.`));
      const named: DraftSlot = { name: file.name.slice(0, DRAFT_LIMITS.nameChars).trim() ? file.name.slice(0, DRAFT_LIMITS.nameChars) : "file", byteLength: bytes.length, sha256, mediaType: file.type || null };
      // the browser's reported type is kept only when it is a plain media type; it is never trusted for anything else
      const slot = want ?? (slotProblems(named, kind === "visual" ? "visual" : "audio").length ? { ...named, mediaType: null } : named);
      const v = await load(file);
      if (!alive.current) return;
      if (superseded() || epoch.current !== e) {
        if (v.url) URL.revokeObjectURL(v.url);
        if (superseded()) return;
        return setFileError(t(`“${file.name}” was not attached: the settings changed while it was read. Attach it again.`, `Chưa gắn “${file.name}”: thiết lập đã đổi trong lúc đọc tệp. Hãy gắn lại.`));
      }
      done({ ...v, slot }, shotId);
      if (want) setMissing((m) => (kind === "music" ? { ...m, music: null } : { ...m, [kind]: Object.fromEntries(Object.entries(m[kind]).filter(([k]) => k !== shotId)) }));
    } catch {
      // the slot keeps what it had (a newer choice, or the earlier live file)
      if (alive.current && !superseded()) setFileError(t(`“${file.name}” could not be read by this browser.`, `Trình duyệt không đọc được “${file.name}”.`));
    } finally {
      if (alive.current) setAttaching((n) => n - 1);
    }
  };

  const runExport = async () => {
    if (exp.kind === "running" || (exp.kind === "done" && exp.save.kind === "saving") || blocked.length || held || missingSlots.length) return;
    const ac = new AbortController();
    abort.current = ac;
    pause();
    // what this export encodes with, fixed now: later edits on the page never relabel this video
    const on = (l: keyof MixLanes) => !lanes[l].muted && lanes[l].gain > 0;
    const provenance = {
      shotPlanId: plan.materialId,
      shotPlanRevision: plan.revision,
      scriptRevision,
      aspectRatio: aspect,
      shotCount: shots.length,
      audio: { hasNarration: on("narration") && Object.keys(narration).length > 0, hasMusicTrack: on("music") && !!music, hasProceduralSound: on("music") || on("cues"), sampleRate: 48000 as const, channels: 2 as const },
      captionsBurnedIn: captions,
    };
    const fileName = `film-${filmId.slice(0, 8)}-${aspect === "16:9" ? "16x9" : "9x16"}.mp4`;
    setExp({ kind: "running", fraction: 0 });
    try {
      if (!encoder && !(await canEncode(aspect))) {
        setExp({ kind: "error", message: t("This browser has no H.264/AAC WebCodecs encoder, so it cannot export an MP4 here. Try a current Chrome or Edge.", "Trình duyệt này không có bộ mã hoá WebCodecs H.264/AAC nên không xuất được MP4 ở đây. Hãy thử Chrome hoặc Edge mới.") });
        return;
      }
      const r = await exportWorkspaceVideo({ shots, aspect, captions, visuals: visualOf, look, narrationSeconds, rigs, audio: mix(), signal: ac.signal, encoder, onProgress: (p) => alive.current && setExp({ kind: "running", fraction: p.frame / p.totalFrames }) });
      if (!alive.current) return;
      const video: Encoded = { bytes: r.bytes, metadata: { ...provenance, durationSeconds: r.durationSeconds } };
      const url = keep(URL.createObjectURL(new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: "video/mp4" })));
      setExp({ kind: "done", url, fileName, video, save: { kind: "saving" } });
      void saveOutput(url, video);
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof DOMException && e.name === "AbortError") setExp({ kind: "cancelled" });
      else setExp({ kind: "error", message: t(`The video could not be encoded: ${e instanceof Error ? e.message : String(e)}`, `Không mã hoá được video: ${e instanceof Error ? e.message : String(e)}`) });
    } finally {
      if (abort.current === ac) abort.current = null;
    }
  };
  // Saves one finished video from its frozen bytes and metadata; its outcome only ever lands on that same video (by its
  // URL), and one video has at most one save in flight.
  const savingUrl = useRef<string | null>(null);
  const saveOutput = async (url: string, { bytes, metadata }: Encoded) => {
    if (savingUrl.current === url) return;
    savingUrl.current = url;
    const land = (save: SaveState) => setExp((e) => (e.kind === "done" && e.url === url ? { ...e, save } : e));
    try {
      land({ kind: "saving" });
      let upload: FilmVideoOutputRequest;
      try {
        upload = { ...metadata, mp4Base64: bytesToBase64(bytes), sha256: await sha256Hex(bytes) };
      } catch {
        // nothing was sent: a local failure, so trying again is safe
        if (alive.current) land({ kind: "error", category: "preparation-failed" });
        return;
      }
      if (!alive.current) return;
      const r = await saveFilmOutput(conn.endpoint, conn.code, filmId, upload);
      if (!alive.current) return;
      land(r.kind === "ok" ? { kind: "saved", output: r.value } : r.kind === "unknown" ? { kind: "unknown" } : { kind: "error", category: r.kind === "error" ? r.category : r.kind });
      void loadOutputs();
    } finally {
      if (savingUrl.current === url) savingUrl.current = null;
    }
  };
  const openOutput = async (o: FilmVideoOutputSummary) => {
    const r = await readFilmOutputFile(conn.endpoint, conn.code, filmId, o.outputNumber);
    if (!alive.current) return;
    if (r.kind === "ok") setReplay({ n: o.outputNumber, url: keep(URL.createObjectURL(r.value)), fileName: o.fileName });
    else setFileError(t(`${o.fileName} could not be read from the workspace.`, `Không đọc được ${o.fileName} từ không gian phim.`));
  };

  // choosing the scene a shot uses (or explicitly the drawn default), and undoing such a choice
  const settle = (p: Pending, op: ResourceOperation) => {
    setPending(null);
    setLastBind(p.kind === "bind" ? op : null);
    void loadLibrary();
  };
  const sendWrite = async (p: Pending) => {
    setWriteError(null);
    setPending({ ...p, state: "sending" });
    const r = p.kind === "bind" ? await bindShotScene(conn.endpoint, conn.code, filmId, p.body) : await undoResourceOperation(conn.endpoint, conn.code, p.target, p.operationId);
    if (!alive.current) return;
    if (r.kind === "ok") settle(p, r.value);
    else if (r.kind === "error") {
      // a named refusal: nothing was recorded, so a new choice may be made
      setPending(null);
      setWriteError(bindRefusal(r.category));
      void loadLibrary();
    } else setPending({ ...p, state: "unknown" });
  };
  const checkWrite = async () => {
    if (!pending) return;
    const r = await readResourceOperation(conn.endpoint, conn.code, pending.kind === "bind" ? pending.body.operationId : pending.operationId);
    if (!alive.current) return;
    if (r.kind === "ok") settle(pending, r.value);
    else setWriteError(r.kind === "error" && r.category === "operation-unknown" ? t("It was not recorded when asked. Send the same request again, or check later.", "Chưa được ghi lại khi hỏi. Gửi lại đúng yêu cầu này, hoặc kiểm tra sau.") : t("The companion did not answer.", "Trình đồng hành không trả lời."));
  };
  const undoBind = () => lastBind && void sendWrite({ kind: "undo", target: lastBind.operationId, operationId: crypto.randomUUID(), state: "sending" });
  const bindRefusal = (category: string) =>
    ({
      stale: t("The shot's scene changed since you looked. Look again.", "Cảnh của shot đã đổi kể từ lúc bạn xem. Hãy xem lại."),
      "plan-changed": t("This film no longer uses this shot plan revision.", "Phim không còn dùng bản kế hoạch này."),
      "plan-unavailable": t("The shot plan revision cannot be read safely.", "Không đọc an toàn được bản kế hoạch."),
      "script-unavailable": t("The script this plan was made from cannot be read safely, so no scene was chosen.", "Không đọc an toàn được kịch bản của kế hoạch, nên chưa chọn cảnh."),
      "plan-without-script": t("This shot plan was written by hand and names no script, so scene work that needs the plan's script is not offered for it.", "Kế hoạch này được tự viết và không gắn với kịch bản nào, nên không có thao tác cảnh cần kịch bản của kế hoạch."),
      "pin-unavailable": t("A resource this scene needs is unavailable.", "Một tài nguyên cảnh này cần không dùng được."),
      "undo-conflict": t("The shot's scene changed after that choice, so it was not undone.", "Cảnh của shot đã đổi sau lựa chọn đó, nên không hoàn tác."),
      "read-only": t("The library is read-only here.", "Thư viện chỉ đọc ở đây."),
    })[category] ?? t(`Not saved (${category}).`, `Chưa lưu (${category}).`);

  // the production settings draft of what the page shows now: editing values and attachment slots, no media
  const draft = useMemo((): ProductionDraft | null => {
    if (!parsed) return null;
    const out: Record<string, DraftShot> = {};
    for (const s of parsed.shots) {
      const k = s.id;
      const visual = visuals[k]?.slot ?? missing.visual[k];
      const voice = narration[k]?.slot ?? missing.narration[k];
      const e: DraftShot = {
        ...(durations[k] !== undefined ? { duration: durations[k] } : {}),
        ...(settings[k] !== undefined ? { setting: settings[k] } : {}),
        ...(captionOverrides[k] !== undefined ? { caption: captionOverrides[k] } : {}),
        ...(fit[k] ? { fit: true as const } : {}),
        ...(visual ? { visual } : {}),
        ...(voice ? { narration: voice } : {}),
      };
      if (Object.keys(e).length) out[String(s.shotNumber)] = e;
    }
    const lane = (l: keyof MixLanes) => ({ muted: lanes[l].muted, gain: lanes[l].gain });
    return { aspect, captions, look: { style: look.style, palette: look.palette }, lanes: { narration: lane("narration"), music: lane("music"), cues: lane("cues") }, shots: out, music: music?.slot ?? missing.music };
  }, [parsed, visuals, narration, music, missing, durations, settings, captionOverrides, fit, lanes, aspect, captions, look]);
  const draftKey = draft ? canonical(draft) : null;
  const saved = server && server !== "error" ? server.saved : null;
  const dirty = !saved || canonical(saved.draft) !== draftKey;
  const draftIssues = draft && parsed ? draftProblems(draft, parsed.shots.length) : [];
  // every slot restored without its file, on any shot and in any lane (muted or not): export waits for all of them
  const missingSlots = [...(parsed?.shots ?? []).flatMap((s) => [missing.visual[s.id], missing.narration[s.id]].filter((x): x is DraftSlot => !!x)), ...(missing.music ? [missing.music] : [])];
  const canSaveDraft = !!dPath && !!draft && server !== null && server !== "error" && (server.state === "ok" || server.state === "absent") && server.writable && !draftPending && attaching === 0 && draftIssues.length === 0 && exp.kind !== "running";

  // Restore: the saved values exactly, by explicit action only. A file already attached with the saved bytes stays;
  // every other saved slot is shown as missing until the same file is attached again or the slot is removed.
  const restoreDraft = () => {
    if (!saved || !parsed || draftPending || draftProblems(saved.draft, parsed.shots.length).length) return;
    const d = saved.draft;
    epoch.current++;
    const at = (n: string) => `shot-${n}`;
    const pick = <T,>(f: (e: DraftShot) => T | undefined) => Object.fromEntries(Object.entries(d.shots).flatMap(([n, e]) => (f(e) === undefined ? [] : [[at(n), f(e) as T]])));
    setAspect(d.aspect);
    setCaptions(d.captions);
    setLook(d.look as FilmLook);
    setLanes({ narration: { ...d.lanes.narration }, music: { ...d.lanes.music }, cues: { ...d.lanes.cues } });
    setDurations(pick((e) => e.duration));
    setSettings(pick((e) => e.setting));
    setCaptionOverrides(pick((e) => e.caption));
    setFit(pick((e) => e.fit));
    const keepOrMiss = <T,>(have: Record<string, Attached<T>>, f: (e: DraftShot) => DraftSlot | undefined) => {
      const kept: Record<string, Attached<T>> = {}, miss: Record<string, DraftSlot> = {};
      for (const [n, e] of Object.entries(d.shots)) {
        const want = f(e);
        if (!want) continue;
        const a = have[at(n)];
        if (a && sameBytes(a.slot, want)) kept[at(n)] = { ...a, slot: want };
        else miss[at(n)] = want;
      }
      return [kept, miss] as const;
    };
    const [v, mv] = keepOrMiss(visuals, (e) => e.visual);
    const [n, mn] = keepOrMiss(narration, (e) => e.narration);
    setVisuals(v);
    setNarration(n);
    const keepMusic = !!d.music && !!music && sameBytes(music.slot, d.music);
    setMusic(keepMusic ? { ...music!, slot: d.music! } : null);
    setMissing({ visual: mv, narration: mn, music: d.music && !keepMusic ? d.music : null });
    setDraftNote(t(`Restored saved settings r${saved.revision}.`, `Đã khôi phục thiết lập đã lưu r${saved.revision}.`));
  };
  const removeMissing = (kind: "visual" | "narration" | "music", shotId?: string) => {
    claimSlot(slotKey(kind, shotId));
    setMissing((m) => (kind === "music" ? { ...m, music: null } : { ...m, [kind]: Object.fromEntries(Object.entries(m[kind]).filter(([k]) => k !== shotId)) }));
  };
  const draftRefusal = (category: string) =>
    ({
      stale: t("Different settings were saved for this plan and script since you looked. Your edits are kept here: Restore the saved ones (this replaces your edits) or Save to put yours over them.", "Đã có thiết lập khác được lưu cho kế hoạch và kịch bản này kể từ lúc bạn xem. Chỉnh sửa của bạn vẫn còn ở đây: Khôi phục bản đã lưu (thay chỉnh sửa của bạn) hoặc Lưu để ghi đè bằng bản của bạn."),
      "read-only": t("Settings are read-only here: this companion does not hold the shot-plans writer lock.", "Thiết lập chỉ đọc ở đây: trình đồng hành này không giữ khoá ghi kế hoạch cảnh quay."),
      "plan-changed": t("The film no longer uses this shot plan revision; nothing was saved.", "Phim không còn dùng bản kế hoạch này; chưa lưu gì."),
      "script-changed": t("The film's selected script changed; nothing was saved.", "Kịch bản đã chọn của phim đã đổi; chưa lưu gì."),
      "draft-invalid": t("These settings are outside the supported values; nothing was saved.", "Thiết lập nằm ngoài giá trị được hỗ trợ; chưa lưu gì."),
      "write-failed": t("Saving failed before it was published; the saved settings are unchanged.", "Lưu thất bại trước khi ghi; thiết lập đã lưu không đổi."),
    })[category] ?? t(`Not saved (${category}); the saved settings are unchanged.`, `Chưa lưu (${category}); thiết lập đã lưu không đổi.`);
  const sendDraft = async (p: DraftPending) => {
    if (!dPath) return;
    setDraftNote(null);
    setDraftPending({ ...p, state: "sending" });
    const r = await saveProductionDraft(conn.endpoint, conn.code, dPath, p.body);
    if (!alive.current) return;
    if (r.kind === "unknown") return setDraftPending({ ...p, state: "unknown" });
    setDraftPending(null);
    if (r.kind === "ok") {
      setDraftNote(r.value.current === r.value.revision ? t(`Settings saved as r${r.value.revision}.`, `Đã lưu thiết lập thành r${r.value.revision}.`) : t(`This save was recorded as r${r.value.revision}, then newer settings r${r.value.current} were saved over it. Your edits are still here.`, `Lần lưu này đã ghi thành r${r.value.revision}, rồi thiết lập mới hơn r${r.value.current} được lưu đè. Chỉnh sửa của bạn vẫn còn ở đây.`));
    } else setDraftNote(r.kind === "error" ? draftRefusal(r.category) : t("The companion refused or did not answer; nothing was saved.", "Trình đồng hành từ chối hoặc không trả lời; chưa lưu gì."));
    void loadDraft();
  };
  const saveDraft = () => {
    if (!canSaveDraft || !draft || !drafts || scriptPin === undefined || !server) return;
    const expected: Expected = server.saved ? { revision: server.saved.revision, sha256: server.saved.sha256 } : null;
    const operationId = crypto.randomUUID();
    void sendDraft({ operationId, expected, body: JSON.stringify({ operationId, expected, identity: { workspaceId: drafts.workspaceId, plan: planPin, script: scriptPin }, draft }), state: "sending" });
  };
  // after a lost answer: read the saved draft by this identity and look for the operation
  const checkDraft = async () => {
    const p = draftPending;
    if (!p) return;
    const r = await loadDraft();
    if (!alive.current) return;
    if (!r) return setDraftNote(t("The companion did not answer. Check again later.", "Trình đồng hành không trả lời. Hãy kiểm tra lại sau."));
    const op = r.operations.find((o) => o.operationId === p.operationId);
    const cur = r.saved ? { revision: r.saved.revision, sha256: r.saved.sha256 } : null;
    if (op) {
      setDraftPending(null);
      setDraftNote(op.revision === cur?.revision ? t(`Settings saved as r${op.revision}.`, `Đã lưu thiết lập thành r${op.revision}.`) : t(`This save was recorded as r${op.revision}, then newer settings r${cur?.revision} were saved over it. Your edits are still here.`, `Lần lưu này đã ghi thành r${op.revision}, rồi thiết lập mới hơn r${cur?.revision} được lưu đè. Chỉnh sửa của bạn vẫn còn ở đây.`));
    } else if ((cur === null && p.expected === null) || (cur && p.expected && cur.revision === p.expected.revision && cur.sha256 === p.expected.sha256)) {
      setDraftNote(t("It was not recorded when asked. Send the same request again, or check later.", "Chưa được ghi lại khi hỏi. Gửi lại đúng yêu cầu này, hoặc kiểm tra sau."));
    } else {
      setDraftPending(null);
      setDraftNote(draftRefusal("stale"));
    }
  };

  if (loadError) return <p className="proto-warn">{t("The film's shot plan text could not be read.", "Không đọc được văn bản kế hoạch cảnh quay của phim.")}</p>;
  // after every hook: the timeline stage replaces the procedural UI, whose hooks still run (and stay idle) above
  if (timelineDoc) return <TimelineStage conn={conn} filmId={filmId} plan={plan} scriptRevision={scriptRevision} film={timelineDoc.film} issues={timelineDoc.issues} encoder={encoder} canEncode={canEncode} />;
  if (!parsed) return <p className="muted">{t("Reading the shot plan…", "Đang đọc kế hoạch cảnh quay…")}</p>;
  if (shots.length === 0) return <p className="proto-empty">{t("This shot plan has no text to preview.", "Kế hoạch cảnh quay này không có nội dung để xem trước.")}</p>;
  const current = shots[Math.min(selected, shots.length - 1)]!;
  const running = exp.kind === "running";
  const saving = exp.kind === "done" && exp.save.kind === "saving";
  const lane = (key: keyof MixLanes, label: string) => (
    <fieldset className="studio-lane" key={key}>
      <legend>{label}</legend>
      <label>
        <input type="checkbox" checked={lanes[key].muted} onChange={(e) => setLanes({ ...lanes, [key]: { ...lanes[key], muted: e.target.checked } })} /> {t("Mute", "Tắt tiếng")}
      </label>
      <label>
        <span className="visually-hidden">{t(`${label} gain`, `Âm lượng ${label}`)}</span>
        <input type="range" min={0} max={1.5} step={0.05} value={lanes[key].gain} aria-label={t(`${label} gain`, `Âm lượng ${label}`)} onChange={(e) => setLanes({ ...lanes, [key]: { ...lanes[key], gain: Number(e.target.value) } })} />
      </label>
    </fieldset>
  );

  return (
    <section className="film-studio" aria-labelledby={`${id}-h`} data-film-preview-stage>
      <div className="film-studio-head">
        <h4 id={`${id}-h`}>{t("Preview & export video", "Xem trước & xuất video")}</h4>
        <p className="muted">
          {t(`From shot plan ${plan.title} · r${plan.revision}`, `Từ kế hoạch ${plan.title} · r${plan.revision}`)}
          {scriptRevision !== null && ` · ${t("script", "kịch bản")} r${scriptRevision}`} · {t(`${shots.length} shots`, `${shots.length} cảnh`)} · {fmt(tl.duration)}
        </p>
      </div>
      <div className="film-studio-convert" data-convert-timeline>
        <button type="button" className="btn-small" onClick={convert} disabled={convertSave?.kind === "saving" || convertSave?.kind === "unknown"}>
          {t("Convert to scene timeline", "Chuyển thành dòng thời gian cảnh")}
        </button>
        {converted && (
          <div className="film-studio-convert-preview">
            <p className="muted">{t("A best-effort conversion; the film is not changed. Check what was guessed:", "Chuyển đổi gần đúng; phim không đổi. Hãy kiểm tra những gì đã đoán:")}</p>
            <ul data-convert-unknowns>
              {converted.unknowns.map((u) => (
                <li key={u}>{u}</li>
              ))}
            </ul>
            <textarea readOnly rows={8} value={converted.text} aria-label={t("Converted plan text", "Văn bản kế hoạch đã chuyển")} />
            <div className="action-row">
              <button type="button" className="btn-small" onClick={async () => setConvertCopied(await navigator.clipboard?.writeText(converted.text).then(() => true, () => false) ?? false)}>
                {t("Copy", "Sao chép")}
              </button>
              {conn.manualShotPlans && (
                <button type="button" className="btn-small" onClick={() => void saveConverted()} disabled={convertSave?.kind === "saving" || convertSave?.kind === "saved"}>
                  {convertSave?.kind === "unknown" ? t("Save again (same request)", "Lưu lại (cùng yêu cầu)") : t("Save as new plan", "Lưu thành kế hoạch mới")}
                </button>
              )}
              <button type="button" className="btn-small" onClick={() => setConverted(null)} disabled={convertSave?.kind === "saving" || convertSave?.kind === "unknown"}>
                {t("Close", "Đóng")}
              </button>
            </div>
            <p className="muted" aria-live="polite">
              {convertCopied === true && t("Copied.", "Đã sao chép.")}
              {convertCopied === false && t("The browser refused the clipboard; select the text and copy it.", "Trình duyệt không cho dùng bộ nhớ tạm; hãy chọn văn bản và sao chép.")}
              {convertSave?.kind === "saving" && t(" Saving…", " Đang lưu…")}
              {convertSave?.kind === "unknown" && t(" The answer was lost; it may already be saved. Saving again sends the same request.", " Mất phản hồi; có thể đã được lưu. Lưu lại sẽ gửi cùng yêu cầu.")}
              {convertSave?.kind === "saved" && t(` Saved as the plan “${converted.title}”. Choose it in “Use another shot plan revision” to open it as a timeline film.`, ` Đã lưu thành kế hoạch “${converted.title}”. Chọn nó ở “Dùng phiên bản kế hoạch khác” để mở như phim dòng thời gian.`)}
              {convertSave?.kind === "error" &&
                (convertSave.category === "upgrade-required"
                  ? t(" This workspace's shot plans must be upgraded first: copy the text and save it once with “Write a shot plan”.", " Cần nâng cấp kế hoạch cảnh quay của không gian này trước: sao chép văn bản và lưu một lần bằng “Tự viết kế hoạch cảnh quay”.")
                  : t(` Not saved (${convertSave.category}).`, ` Chưa lưu (${convertSave.category}).`))}
            </p>
          </div>
        )}
      </div>
      <div className="film-studio-options action-row">
        <label>
          {t("Aspect ratio", "Tỉ lệ khung")}{" "}
          <select value={aspect} onChange={(e) => setAspect(e.target.value as AspectRatio)} disabled={running}>
            <option value="16:9">16:9 · 1280×720</option>
            <option value="9:16">9:16 · 720×1280</option>
          </select>
        </label>
        <label>
          <input type="checkbox" checked={captions} onChange={(e) => setCaptions(e.target.checked)} disabled={running} /> {t("Burn-in captions", "Ghi phụ đề vào hình")}
        </label>
      </div>
      <div className="film-studio-viewer">
        <div className="film-studio-shot-heading"><strong>{t(`Shot ${current.shotNumber} of ${shots.length}`, `Cảnh ${current.shotNumber} / ${shots.length}`)}</strong><span>{current.action}</span></div>
        <div className={`film-studio-screen is-${aspect === "16:9" ? "landscape" : "portrait"}`}>
          <canvas ref={canvas} width={width} height={height} aria-label={t(`Preview frame: shot ${current.shotNumber}`, `Khung xem trước: cảnh ${current.shotNumber}`)} role="img" />
        </div>
        <div className="film-studio-transport action-row">
          <button type="button" className="btn-primary" onClick={() => (playing ? pause() : play(time))} disabled={running}>
            {playing ? t("Pause", "Tạm dừng") : t("Play", "Phát")}
          </button>
          <button type="button" onClick={() => seekTo(0)} disabled={running}>
            {t("Restart", "Phát lại từ đầu")}
          </button>
          <input type="range" className="film-studio-scrub" min={0} max={tl.duration} step={1 / VIDEO_FPS} value={Math.min(time, tl.duration)} aria-label={t("Timeline", "Dòng thời gian")} onChange={(e) => seekTo(Number(e.target.value))} disabled={running} />
          <span className="proto-version" aria-live="off">
            {fmt(time)} / {fmt(tl.duration)}
          </span>
        </div>
        <div className="film-studio-strip" role="group" aria-label={t("Shots", "Các cảnh")}>
          {tl.shots.map((s) => (
            <button key={s.shot.id} type="button" className="btn-small" aria-pressed={s.shot.shotNumber - 1 === selected} onClick={() => seekTo(s.start)}>
              {t(`Shot ${s.shot.shotNumber}`, `Cảnh ${s.shot.shotNumber}`)} · {s.duration.toFixed(1)}s
            </button>
          ))}
        </div>

      </div>
      <div className="film-studio-draft" data-production-draft>
        {!drafts ? (
          <p className="muted" data-draft-state="page-only">{t("This companion cannot keep production settings: they stay in this page only and are gone after a reload.", "Trình đồng hành này không lưu được thiết lập dựng phim: chúng chỉ ở trong trang này và mất khi tải lại.")}</p>
        ) : (
          <>
            <p className="muted" data-draft-state={scriptPin === undefined ? "waiting" : server === null ? "loading" : server === "error" ? "read-error" : draftPending ? (draftPending.state === "unknown" ? "unknown" : "saving") : server.state === "ok" ? (dirty ? "dirty" : "saved") : server.state}>
              {scriptPin === undefined
                ? t("Waiting for the film's script selection before saved settings can be found.", "Đang chờ kịch bản đã chọn của phim để tìm thiết lập đã lưu.")
                : server === null
                  ? t("Reading saved settings…", "Đang đọc thiết lập đã lưu…")
                  : server === "error"
                    ? t("Saved settings cannot be read now.", "Hiện không đọc được thiết lập đã lưu.")
                    : server.state === "absent"
                      ? t("No settings saved for this plan revision and script yet.", "Chưa có thiết lập nào được lưu cho bản kế hoạch và kịch bản này.")
                      : server.state === "ok"
                        ? `${t(`Saved settings r${server.saved!.revision} · ${new Date(server.saved!.savedAt).toLocaleString()}`, `Thiết lập đã lưu r${server.saved!.revision} · ${new Date(server.saved!.savedAt).toLocaleString()}`)} · ${dirty ? t("this page has unsaved changes", "trang này có thay đổi chưa lưu") : t("this page matches them", "trang này khớp với bản đã lưu")}`
                        : server.state === "unsupported"
                          ? t("The saved settings were written by a newer or different version; they are kept unchanged and cannot be used here.", "Thiết lập đã lưu do phiên bản mới hơn hoặc khác ghi; được giữ nguyên và không dùng được ở đây.")
                          : t("The saved settings file cannot be used safely (damaged, a link, or not made by this app); it is kept unchanged and nothing is saved over it.", "Tệp thiết lập đã lưu không dùng an toàn được (hỏng, là liên kết, hoặc không do ứng dụng tạo); được giữ nguyên và không lưu đè.")}
              {server && server !== "error" && !server.writable && t(" Read-only here.", " Chỉ đọc ở đây.")}
            </p>
            {server && server !== "error" && (
              <p className="muted" data-draft-identity>
                {t(`For shot plan ${plan.title} r${plan.revision} and ${scriptPin ? `the selected script ${selectedScript?.title ?? ""} r${scriptPin.revision}` : "no selected script"}`, `Cho kế hoạch ${plan.title} r${plan.revision} và ${scriptPin ? `kịch bản đã chọn ${selectedScript?.title ?? ""} r${scriptPin.revision}` : "không có kịch bản đã chọn"}`)}
                {server.identity.planSourceScript && !samePin(server.identity.planSourceScript, scriptPin ?? null) &&
                  (server.identity.planSourceScript.materialId === scriptPin?.materialId
                    ? t(` (the plan was made from r${server.identity.planSourceScript.revision} of this script)`, ` (kế hoạch được lập từ bản r${server.identity.planSourceScript.revision} của kịch bản này)`)
                    : t(` (the plan was made from a different script, r${server.identity.planSourceScript.revision})`, ` (kế hoạch được lập từ một kịch bản khác, r${server.identity.planSourceScript.revision})`))}
                .
                {server.others > 0 && t(` ${server.others} other saved setting(s) of this film, for other plan or script revisions, are kept and not applied here.`, ` ${server.others} bản thiết lập khác của phim, cho bản kế hoạch hoặc kịch bản khác, được giữ và không áp dụng ở đây.`)}
              </p>
            )}
            <div className="action-row">
              <button type="button" className="btn-small" disabled={!canSaveDraft} onClick={saveDraft}>
                {t("Save settings", "Lưu thiết lập")}
              </button>
              <button type="button" className="btn-small" disabled={!saved || !dirty || !!draftPending || running} onClick={restoreDraft}>
                {t("Restore saved settings", "Khôi phục thiết lập đã lưu")}
              </button>
              {server === "error" && (
                <button type="button" className="btn-small" onClick={() => void loadDraft()}>
                  {t("Check again", "Kiểm tra lại")}
                </button>
              )}
            </div>
            <p className="muted">{t("Saves settings only (aspect, captions, look, mix, shot lengths and captions, and the names and fingerprints of attached files). Audio, image and video files are not saved: after a restore, attach the same files again.", "Chỉ lưu thiết lập (tỉ lệ, phụ đề, phong cách, phối âm, độ dài và phụ đề từng cảnh, cùng tên và dấu vân tay của tệp đã gắn). Không lưu tệp âm thanh, hình ảnh hay video: sau khi khôi phục, hãy gắn lại đúng các tệp đó.")}</p>
            {attaching > 0 && <p className="muted" role="status">{t("Reading attached files… Save waits until they are read.", "Đang đọc tệp đã gắn… Lưu chờ đến khi đọc xong.")}</p>}
            {draftIssues.length > 0 && <p className="proto-warn" role="alert">{t(`These settings cannot be saved: ${draftIssues[0]}.`, `Không lưu được thiết lập này: ${draftIssues[0]}.`)}</p>}
            {draftPending?.state === "unknown" && (
              <p className="proto-warn" role="alert" data-draft-unknown>
                {t("No answer that can be trusted came back: the settings may have been saved. Saving and restoring wait until this is known. ", "Không có câu trả lời đáng tin: thiết lập có thể đã được lưu. Lưu và khôi phục chờ đến khi biết rõ. ")}
                <button type="button" className="btn-small" onClick={() => void checkDraft()}>
                  {t("Check", "Kiểm tra")}
                </button>{" "}
                <button type="button" className="btn-small" onClick={() => void sendDraft(draftPending)}>
                  {t("Send the same request again", "Gửi lại đúng yêu cầu này")}
                </button>
              </p>
            )}
            {draftNote && <p className="muted" role="status" data-draft-note>{draftNote}</p>}
          </>
        )}
      </div>
      <AttributeDiagram
        shots={shots}
        current={current.shotNumber}
        look={look}
        onLook={setLook}
        onSelectShot={(n) => {
          const s = tl.shots[n - 1];
          if (s) seekTo(s.start);
        }}
        script={{ title: scriptTitle, revision: scriptRevision }}
        durationSeconds={tl.duration}
        disabled={running}
      />

      <div className="film-studio-shot" data-shot={current.id}>
        <h5>
          {t(`Shot ${current.shotNumber}`, `Cảnh ${current.shotNumber}`)}: {current.title}
        </h5>
        {current.sceneHeading && (
          <p className="muted" data-shot-scene>
            {t("Scene:", "Phân cảnh:")} {current.sceneHeading}
          </p>
        )}
        <p>
          <span className="chip">{current.framing}</span> {current.action}
        </p>
        {resources && library && library !== "unavailable" && (
          <SceneChoice
            shotNumber={current.shotNumber}
            library={library}
            binding={bindings[String(current.shotNumber)]}
            applies={applies(bindings[String(current.shotNumber)])}
            blocked={rigOf[current.id]?.blocked}
            choice={sceneChoice[String(current.shotNumber)]}
            onChoice={(v) => setSceneChoice({ ...sceneChoice, [String(current.shotNumber)]: v })}
            busy={running || !!pending}
            onAsk={onAskScene && (() => onAskScene(current.shotNumber))}
            onUse={(scene) => {
              const b = bindings[String(current.shotNumber)];
              void sendWrite({ kind: "bind", body: { shotNumber: current.shotNumber, scene, plan: planPin, expected: b?.operationId ?? null, operationId: crypto.randomUUID() }, state: "sending" });
            }}
          />
        )}
        {held && (
          <p className="proto-warn" role="status" data-resources-held>
            {library === null
              ? t("Reading this film's accepted scenes… Preview and export wait until they are known.", "Đang đọc các cảnh đã duyệt của phim… Xem trước và xuất phim chờ đến khi biết rõ.")
              : t("The resource library cannot be read, so this film's accepted scenes are unknown. Preview and export are held; nothing is drawn in their place.", "Không đọc được thư viện tài nguyên, nên chưa biết các cảnh đã duyệt của phim. Xem trước và xuất phim tạm dừng; không vẽ gì thay thế.")}{" "}
            {library === "unavailable" && (
              <button type="button" className="btn-small" onClick={() => void loadLibrary()}>
                {t("Check again", "Kiểm tra lại")}
              </button>
            )}
          </p>
        )}
        {pending?.state === "unknown" && (
          <p className="proto-warn" role="alert" data-write-unknown>
            {t("No answer that can be trusted came back: it may have been saved. Nothing else can be changed until this is known. ", "Không có câu trả lời đáng tin: có thể đã lưu. Không đổi được gì khác cho đến khi biết rõ. ")}
            <button type="button" className="btn-small" onClick={() => void checkWrite()}>
              {t("Check", "Kiểm tra")}
            </button>{" "}
            <button type="button" className="btn-small" onClick={() => void sendWrite(pending)}>
              {t("Send the same request again", "Gửi lại đúng yêu cầu này")}
            </button>
          </p>
        )}
        {writeError && <p className="proto-warn" role="alert">{writeError}</p>}
        {lastBind && (
          <p className="muted" role="status">
            {t(`Shot ${lastBind.outcome.shotNumber}'s scene choice was saved.`, `Đã lưu lựa chọn cảnh cho shot ${lastBind.outcome.shotNumber}.`)}{" "}
            <button type="button" className="btn-small" disabled={!!pending} onClick={undoBind}>
              {t("Undo", "Hoàn tác")}
            </button>
          </p>
        )}
        <div className="film-studio-materials" data-shot-materials>
          {current.setting && <span className="chip">{t("setting", "bối cảnh")}: {current.setting}</span>}
          {current.pose && current.pose !== "standing" && <span className="chip">{t("pose", "tư thế")}: {current.pose}</span>}
          {current.props?.map((prop) => (
            <span key={prop} className="chip">
              {t("prop", "đạo cụ")}: {prop}
            </span>
          ))}
        </div>
        {current.scriptExcerpt && (
          <p className="muted film-studio-excerpt" data-shot-script-excerpt>
            {t("Script / brief material:", "Chất liệu kịch bản / tóm tắt:")} {current.scriptExcerpt}
          </p>
        )}
        {current.continuity && <p className="muted">{t("Continuity:", "Liên tục:")} {current.continuity}</p>}
        <p className="muted">
          {t("Sound:", "Âm thanh:")} {current.soundCue || t("room tone", "tiếng nền")}
          {isSilenceCue(current.soundCue) && <span className="chip chip-warn">{t("silence", "im lặng")}</span>}
        </p>
        <div className="film-studio-shot-fields action-row">
          <label>
            {t("Scene setting", "Bối cảnh hình ảnh")}{" "}
            <select
              aria-label={t("Scene setting", "Bối cảnh hình ảnh")}
              value={current.setting ?? "nature"}
              disabled={running}
              onChange={(e) => setSettings({ ...settings, [current.id]: e.target.value as SceneSetting })}
            >
              <option value="interior">{t("Interior room", "Nội thất / Trong phòng")}</option>
              <option value="porch">{t("Porch / Courtyard", "Hiên nhà / Sân vườn")}</option>
              <option value="water">{t("Waterfront / River / Sea", "Sông nước / Biển")}</option>
              <option value="street">{t("Street / Town", "Đường phố / Phố thị")}</option>
              <option value="workspace">{t("Desk / Study", "Bàn làm việc / Phòng học")}</option>
              <option value="nature">{t("Open landscape", "Ngoài trời / Thiên nhiên")}</option>
            </select>
          </label>
          <label className="film-studio-caption-field">
            {t("Shot caption", "Phụ đề cảnh này")}{" "}
            <input
              type="text"
              aria-label={t("Shot caption", "Phụ đề cảnh này")}
              value={current.caption}
              maxLength={DRAFT_LIMITS.captionChars}
              disabled={running}
              onChange={(e) => setCaptionOverrides({ ...captionOverrides, [current.id]: e.target.value })}
            />
          </label>
        </div>
        {rigOf[current.id] && <p className="muted">{t("Its accepted scene sets this shot's length and picture.", "Cảnh đã duyệt quyết định độ dài và hình của shot này.")}</p>}
        <div className="action-row" hidden={!!rigOf[current.id]}>
          <span>{t("Duration", "Thời lượng")}</span>
          <button type="button" className="btn-small" aria-label={t("Shorter", "Ngắn hơn")} disabled={running || !!(fit[current.id] && narration[current.id]) || current.durationSeconds <= MIN_SHOT_SECONDS} onClick={() => setDurations({ ...durations, [current.id]: clampDuration(current.durationSeconds - 0.5) })}>
            −
          </button>
          <output aria-label={t(`Shot ${current.shotNumber} duration`, `Thời lượng cảnh ${current.shotNumber}`)}>{current.durationSeconds.toFixed(1)}s</output>
          <button type="button" className="btn-small" aria-label={t("Longer", "Dài hơn")} disabled={running || !!(fit[current.id] && narration[current.id]) || current.durationSeconds >= MAX_SHOT_SECONDS} onClick={() => setDurations({ ...durations, [current.id]: clampDuration(current.durationSeconds + 0.5) })}>
            +
          </button>
        </div>
        <div className="action-row" hidden={!!rigOf[current.id]}>
          <label>
            {t("Picture or clip for this shot", "Hình hoặc clip cho cảnh này")}{" "}
            <input type="file" accept=".png,.jpg,.jpeg,.webp,.mp4,.webm,image/png,image/jpeg,image/webp,video/mp4,video/webm" disabled={running} onChange={(e) => void attachFile(e.target.files?.[0], "visual", loadVisual, (v, k) => { if (v.url) keep(v.url); setVisuals((m) => ({ ...m, [k]: v })); })} />
          </label>
          {missing.visual[current.id] && <MissingSlot slot={missing.visual[current.id]!} what={t("picture or clip", "hình hoặc clip")} onRemove={() => removeMissing("visual", current.id)} />}
          {visuals[current.id] && (
            <button type="button" className="btn-small" onClick={() => { claimSlot(slotKey("visual", current.id)); setVisuals((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== current.id))); }}>
              {t(`Remove ${visuals[current.id]!.name}`, `Bỏ ${visuals[current.id]!.name}`)}
            </button>
          )}
        </div>
        <div className="action-row">
          <label>
            {t("Narration for this shot", "Lời kể cho cảnh này")}{" "}
            <input type="file" accept=".mp3,.wav,.m4a,.aac,.ogg,audio/*" disabled={running} onChange={(e) => void attachFile(e.target.files?.[0], "narration", async (f) => ({ value: await decodeAudio(f), name: f.name }), (v, k) => setNarration((m) => ({ ...m, [k]: v })))} />
          </label>
          {missing.narration[current.id] && <MissingSlot slot={missing.narration[current.id]!} what={t("narration", "lời kể")} onRemove={() => removeMissing("narration", current.id)} />}
          {narration[current.id] && (
            <>
              <span className="chip">{narration[current.id]!.name} · {narration[current.id]!.value.duration.toFixed(1)}s</span>
              <label>
                <input type="checkbox" checked={!!fit[current.id]} onChange={(e) => setFit({ ...fit, [current.id]: e.target.checked })} disabled={running} /> {t("Fit the shot to the narration", "Khớp cảnh với lời kể")}
              </label>
              <button type="button" className="btn-small" onClick={() => { claimSlot(slotKey("narration", current.id)); setNarration((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== current.id))); }}>
                {t("Remove narration", "Bỏ lời kể")}
              </button>
            </>
          )}
        </div>
      </div>

      <div className="film-studio-mixer">
        <h5>{t("Sound", "Âm thanh")}</h5>
        <p className="muted">{t("48 kHz stereo: a score and sound cues are made from the plan; attach narration per shot and one music track.", "Stereo 48 kHz: nhạc nền và hiệu ứng được tạo từ kế hoạch; gắn lời kể cho từng cảnh và một bản nhạc.")}</p>
        {lane("narration", t("Narration", "Lời kể"))}
        {lane("music", t("Music / Score", "Nhạc / Nhạc nền"))}
        {lane("cues", t("Sound cues", "Hiệu ứng âm thanh"))}
        <div className="action-row">
          <label>
            {t("Music track for the whole film", "Bản nhạc cho cả phim")}{" "}
            <input type="file" accept=".mp3,.wav,.m4a,.aac,.ogg,audio/*" disabled={running} onChange={(e) => void attachFile(e.target.files?.[0], "music", async (f) => ({ value: await decodeAudio(f), name: f.name }), (v) => setMusic(v))} />
          </label>
          {missing.music && <MissingSlot slot={missing.music} what={t("music track", "bản nhạc")} onRemove={() => removeMissing("music")} />}
          {music && (
            <button type="button" className="btn-small" onClick={() => { claimSlot("music"); setMusic(null); }}>
              {t(`Remove ${music.name}`, `Bỏ ${music.name}`)}
            </button>
          )}
        </div>
      </div>
      {fileError && <p className="proto-warn" role="alert">{fileError}</p>}

      <div className="film-studio-export">
        <div className="action-row">
          <button type="button" className="btn-primary" onClick={() => void runExport()} disabled={running || saving || blocked.length > 0 || held || missingSlots.length > 0}>
            {t("Export MP4 video", "Xuất video MP4")}
          </button>
          {running && (
            <>
              <progress max={1} value={exp.fraction} aria-label={t("Export progress", "Tiến độ xuất")} />
              <span>{Math.round(exp.fraction * 100)}%</span>
              <button type="button" onClick={() => abort.current?.abort()}>
                {t("Cancel", "Huỷ")}
              </button>
            </>
          )}
        </div>
        {blocked.length > 0 && <p className="proto-warn">{t("Export waits until every chosen scene can be drawn, or the shot is set back to the drawn default.", "Xuất phim chờ đến khi mọi cảnh đã chọn vẽ được, hoặc shot được đặt lại về hình vẽ mặc định.")}</p>}
        {missingSlots.length > 0 && (
          <p className="proto-warn" data-missing-hold>
            {t(`Export waits for ${missingSlots.length} saved file(s) that are not attached: ${missingSlots.map((x) => x.name).join(", ")}. Attach the same files again, or remove them.`, `Xuất phim chờ ${missingSlots.length} tệp đã lưu chưa được gắn: ${missingSlots.map((x) => x.name).join(", ")}. Hãy gắn lại đúng các tệp đó, hoặc bỏ chúng.`)}
          </p>
        )}
        {exp.kind === "cancelled" && <p className="muted" role="status">{t("Export cancelled; nothing was saved.", "Đã huỷ xuất; không có gì được lưu.")}</p>}
        {exp.kind === "error" && <p className="proto-warn" role="alert">{exp.message}</p>}
        {exp.kind === "done" && (
          <div className="film-studio-result">
            <video controls src={exp.url} aria-label={t("Exported video", "Video đã xuất")} />
            <div className="action-row">
              <a className="btn-small" href={exp.url} download={exp.fileName}>
                {t("Download MP4", "Tải MP4")}
              </a>
              <span role="status">
                {exp.save.kind === "saving" && t("Saving to the workspace…", "Đang lưu vào không gian phim…")}
                {exp.save.kind === "saved" && t(`Saved as films/${filmId}/output/${exp.save.output.fileName}`, `Đã lưu thành films/${filmId}/output/${exp.save.output.fileName}`)}
                {exp.save.kind === "unknown" && t("No answer came back: it may have been saved. Check the list below.", "Không có câu trả lời: có thể đã lưu. Hãy xem danh sách bên dưới.")}
              </span>
              {exp.save.kind === "error" && (
                <>
                  <span className="proto-warn">{t(`Not saved to the workspace (${exp.save.category}).`, `Chưa lưu vào không gian phim (${exp.save.category}).`)}</span>
                  <button type="button" className="btn-small" onClick={() => void saveOutput(exp.url, exp.video)}>
                    {t("Try saving again", "Thử lưu lại")}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="film-studio-outputs">
        <h5>{t("Saved videos", "Video đã lưu")}</h5>
        {outputs === "unavailable" && <p className="muted">{t("This companion cannot list saved videos.", "Trình đồng hành này không liệt kê được video đã lưu.")}</p>}
        {Array.isArray(outputs) && outputs.length === 0 && <p className="muted">{t("No video saved for this film yet.", "Phim này chưa có video nào được lưu.")}</p>}
        {Array.isArray(outputs) && outputs.length > 0 && (
          <ul className="film-studio-output-list">
            {outputs.map((o) => (
              <li key={o.outputNumber} data-output={o.fileName}>
                <strong>{o.fileName}</strong>{" "}
                <span className="chip">{t("Shot plan", "Kế hoạch")} r{o.shotPlanRevision}</span>
                {o.scriptRevision !== null && <span className="chip">{t("Script", "Kịch bản")} r{o.scriptRevision}</span>}
                <span className="chip">{o.aspectRatio}</span>
                <span className="chip">{fmt(o.durationSeconds)}</span>
                <span className="chip">
                  {[o.audio.hasNarration && t("narration", "lời kể"), o.audio.hasMusicTrack && t("music", "nhạc"), o.audio.hasProceduralSound && t("score & cues", "nhạc nền & hiệu ứng")].filter(Boolean).join(" + ") || t("no sound", "không tiếng")}
                </span>
                <code title={o.sha256}>{o.sha256.slice(0, 12)}</code>{" "}
                <button type="button" className="btn-small" onClick={() => void openOutput(o)}>
                  {t(`Open ${o.fileName}`, `Mở ${o.fileName}`)}
                </button>
              </li>
            ))}
          </ul>
        )}
        {replay && (
          <div className="film-studio-result">
            <video controls src={replay.url} aria-label={replay.fileName} />
            <a className="btn-small" href={replay.url} download={replay.fileName}>
              {t(`Download ${replay.fileName}`, `Tải ${replay.fileName}`)}
            </a>
          </div>
        )}
      </div>
    </section>
  );
}

// The scene a shot uses: the drawn default, or one accepted scene revision of the library. A choice made for another
// plan revision is shown as such and not used.
function SceneChoice({ shotNumber, library, binding, applies, blocked, choice, onChoice, busy, onUse, onAsk }: {
  readonly shotNumber: number;
  readonly library: ResourceLibrary;
  readonly binding: ShotBinding | undefined;
  readonly applies: boolean;
  readonly blocked: string | undefined;
  readonly choice: string | undefined;
  readonly onChoice: (v: string) => void;
  readonly busy: boolean;
  readonly onUse: (scene: { readonly itemId: string; readonly revision: number } | null) => void;
  readonly onAsk?: (() => void) | undefined;
}) {
  const { t } = useUi();
  const scenes = library.items.filter((i) => i.kind === "scene");
  const current = isSceneBinding(binding) && applies ? `${binding.itemId}@${binding.revision}` : "none";
  const value = choice ?? current;
  const titleOf = (b: SceneBinding) => `${library.items.find((i) => i.id === b.itemId)?.title ?? b.itemId.slice(0, 8)} · r${b.revision}`;
  return (
    <div className="film-studio-motion" data-shot-motion={shotNumber}>
      <p className="muted" data-shot-motion-state>
        {isSceneBinding(binding) && applies ? t(`Uses the accepted scene ${titleOf(binding)}.`, `Dùng cảnh đã duyệt ${titleOf(binding)}.`) : t("Uses the drawn default.", "Dùng hình vẽ mặc định.")}
        {isSceneBinding(binding) && !applies && t(` A scene (${titleOf(binding)}) was chosen for another shot plan revision and is not used here.`, ` Một cảnh (${titleOf(binding)}) được chọn cho bản kế hoạch khác và không dùng ở đây.`)}
        {blocked && <span className="chip chip-warn">{t("unavailable", "không dùng được")}</span>}
      </p>
      {library.writable ? (
        <div className="action-row">
          <label>
            {t("Motion for this shot", "Chuyển động cho shot này")}{" "}
            <select value={value} onChange={(e) => onChoice(e.target.value)} disabled={busy}>
              <option value="none">{t("Drawn default (no resource)", "Hình vẽ mặc định (không tài nguyên)")}</option>
              {scenes.flatMap((it) =>
                it.revisions.map((r) => (
                  <option key={`${it.id}@${r.n}`} value={`${it.id}@${r.n}`} disabled={!r.available}>
                    {it.title} · r{r.n}
                    {r.available ? "" : t(" (unavailable)", " (không dùng được)")}
                  </option>
                )),
              )}
            </select>
          </label>
          <button
            type="button"
            className="btn-small"
            disabled={busy || value === current}
            onClick={() => {
              const [itemId, n] = value.split("@");
              onUse(value === "none" ? null : { itemId: itemId!, revision: Number(n) });
            }}
          >
            {t("Use for this shot", "Dùng cho shot này")}
          </button>
          {onAsk && (
            <button type="button" className="btn-small" disabled={busy} onClick={onAsk}>
              {t("Ask the agent for this shot's motion", "Nhờ trợ lý đề xuất chuyển động shot này")}
            </button>
          )}
        </div>
      ) : (
        <p className="muted">{t("The library is read-only here, so the scene cannot be changed.", "Thư viện chỉ đọc ở đây, nên không đổi được cảnh.")}</p>
      )}
    </div>
  );
}

// A saved attachment slot whose file is not in this page: shown as missing (never as loaded) with what to attach.
function MissingSlot({ slot, what, onRemove }: { readonly slot: DraftSlot; readonly what: string; readonly onRemove: () => void }) {
  const { t } = useUi();
  return (
    <span className="chip chip-warn" data-missing-slot={slot.name}>
      {t(`Missing ${what}: ${slot.name} (${slot.byteLength} bytes). Attach the same file again, or `, `Thiếu ${what}: ${slot.name} (${slot.byteLength} byte). Hãy gắn lại đúng tệp đó, hoặc `)}
      <button type="button" className="btn-small" onClick={onRemove}>
        {t(`Remove missing ${slot.name}`, `Bỏ tệp thiếu ${slot.name}`)}
      </button>
    </span>
  );
}
