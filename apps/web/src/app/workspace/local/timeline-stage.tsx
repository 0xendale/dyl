"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { cutAt, cutsOf, stagingWarnings, type FilmMetrics, type FilmTimeline, type Issue } from "@dyl/timeline";
import { useUi } from "../../../lib/language";
import { saveFilmOutput, type FilmVideoOutputRequest, type FilmVideoOutputSummary } from "../../../lib/film-companion";
import type { FilmArt } from "../../../lib/film-art";
import { mixTimelineAudio } from "../../../lib/timeline-audio";
import { drawTimelineFrame, exportTimelineFilm, loadTimelineArt, measureFilmInSteps } from "../../../lib/timeline-render";
import { ASPECTS, VIDEO_FPS, bytesToBase64, encoderSupport, sha256Hex, toAudioBuffer, type AspectRatio, type Ctx2D, type EncoderFactory, type StereoBuffer } from "../../../lib/workspace-video";
import type { StagePlan } from "./film-preview-stage";

// Preview & export of a film authored as a scene timeline: every frame is drawn from the timeline data alone, the
// soundtrack is mixed from it, and a finished MP4 is saved to the companion like the procedural stage's.

type Conn = { readonly endpoint: string; readonly code: string };
type SaveState = { readonly kind: "saving" | "unknown" } | { readonly kind: "saved"; readonly output: FilmVideoOutputSummary } | { readonly kind: "error"; readonly category: string };
// a finished video keeps the bytes and settings it was encoded with, so a retried save sends the same request
type Encoded = { readonly bytes: Uint8Array; readonly metadata: Omit<FilmVideoOutputRequest, "mp4Base64" | "sha256"> };
type ExportState =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly fraction: number }
  | { readonly kind: "cancelled" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "done"; readonly url: string; readonly fileName: string; readonly video: Encoded; readonly save: SaveState };

// one row of the contact sheet: a shot's first, middle and last instants (an image, or why it could not be drawn)
type SheetRow = { readonly index: number; readonly id: string; readonly title: string | undefined; readonly frames: readonly { readonly at: number; readonly src: string | null; readonly error: string | null }[]; readonly advice: readonly Issue[] };
type MetricsState = FilmMetrics | { readonly progress: number } | { readonly error: string } | null;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const fmt = (s: number) => `${Math.floor(s / 60)}:${(Math.floor(s) % 60).toString().padStart(2, "0")}`;

export function TimelineStage({
  conn,
  filmId,
  plan,
  scriptRevision,
  film,
  issues,
  encoder,
  canEncode = encoderSupport,
}: {
  readonly conn: Conn;
  readonly filmId: string;
  readonly plan: StagePlan;
  readonly scriptRevision: number | null;
  // null when the timeline block could not be read as a film at all
  readonly film: FilmTimeline | null;
  readonly issues: readonly Issue[];
  readonly encoder?: EncoderFactory | undefined;
  readonly canEncode?: (aspect: AspectRatio) => Promise<boolean>;
}) {
  const { t } = useUi();
  const id = useId();
  const [aspect, setAspect] = useState<AspectRatio>("16:9");
  const [captions, setCaptions] = useState(true);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [art, setArt] = useState<FilmArt | null>(null);
  const [metrics, setMetrics] = useState<MetricsState>(null);
  const [drawError, setDrawError] = useState<string | null>(null);
  const measureRun = useRef<object | null>(null);
  const [sheet, setSheet] = useState<{ readonly rows: readonly SheetRow[]; readonly total: number } | null>(null);
  const sheetRun = useRef<object | null>(null);
  const [exp, setExp] = useState<ExportState>({ kind: "idle" });
  const canvas = useRef<HTMLCanvasElement>(null);
  const alive = useRef(true);
  const abort = useRef<AbortController | null>(null);
  const urls = useRef(new Set<string>());
  const audio = useRef<{ ctx: AudioContext | null; node: AudioBufferSourceNode | null; startedAt: number; frame: number }>({ ctx: null, node: null, startedAt: 0, frame: 0 });
  const mixCache = useRef<{ film: FilmTimeline; aspect: number; value: StereoBuffer } | null>(null);
  const { width, height } = ASPECTS[aspect];
  // a film with problems is never solved: the solver assumes a valid film and may throw on one that is not
  const usable = issues.length ? null : film;
  const cuts = useMemo(() => (usable ? cutsOf(usable) : { cuts: [], duration: 0 }), [usable]);
  // advice only (a jump cut, someone out of frame): it never holds the preview or the export back
  const advice = useMemo(() => {
    try {
      return usable ? stagingWarnings(usable, width / height) : [];
    } catch {
      return [];
    }
  }, [usable, width, height]);
  const duration = cuts.duration;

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
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abort.current?.abort();
      stopAudio();
      void audio.current.ctx?.close?.().catch(() => {});
      for (const u of urls.current) URL.revokeObjectURL(u);
    };
  }, []);
  useEffect(() => {
    setArt(null);
    setMetrics(null);
    setDrawError(null);
    measureRun.current = null;
    if (!usable) return;
    let live = true;
    // art that fails to decode is simply absent (drawn procedurally), so this never rejects
    void loadTimelineArt(usable).then((a) => live && setArt(a));
    return () => {
      live = false;
    };
  }, [usable]);

  useEffect(() => {
    sheetRun.current = null;
    setSheet(null);
  }, [usable, art, aspect]);

  // Contact sheet: every shot's first, middle and last instants at a fifth of the size, one shot at a time with the
  // page given a turn between shots.
  const buildSheet = async () => {
    // drawn with the decoded art only (a change of art, aspect or film clears the sheet)
    if (!usable || !art) return;
    const run = {};
    sheetRun.current = run;
    const w = Math.round(width / 5), h = Math.round(height / 5);
    const rows: SheetRow[] = [];
    setSheet({ rows, total: cuts.cuts.length });
    for (const c of cuts.cuts) {
      await new Promise<void>((r) => setTimeout(r, 0));
      if (!alive.current || sheetRun.current !== run) return;
      const frames = [c.start, c.start + c.duration / 2, c.start + Math.max(0, c.duration - 1e-3)].map((at) => {
        try {
          const cv = Object.assign(document.createElement("canvas"), { width: w, height: h });
          const ctx = cv.getContext("2d") as Ctx2D | null;
          if (!ctx) return { at, src: null, error: t("no canvas here", "không có canvas") };
          drawTimelineFrame(ctx, usable, Math.min(at, duration - 1e-6), { width: w, height: h, art: art ?? undefined, captions: false });
          return { at, src: cv.toDataURL("image/jpeg", 0.8), error: null };
        } catch (e) {
          return { at, src: null, error: message(e) };
        }
      });
      const own = (path: string) => path === `shots.${c.index}` || path.startsWith(`shots.${c.index}.`);
      rows.push({ index: c.index, id: c.shot.id, title: c.shot.title, frames, advice: advice.filter((i) => own(i.path)) });
      setSheet({ rows: [...rows], total: cuts.cuts.length });
    }
    if (sheetRun.current === run) sheetRun.current = null;
  };
  const toggleSheet = () => {
    if (sheet) {
      sheetRun.current = null;
      setSheet(null);
    } else void buildSheet();
  };

  const mix = (f: FilmTimeline) => {
    // the Foley pans to where the subject sits in this picture shape
    const aspect = width / height;
    if (mixCache.current?.film !== f || mixCache.current.aspect !== aspect) mixCache.current = { film: f, aspect, value: mixTimelineAudio(f, { aspect }) };
    return mixCache.current.value;
  };
  // false when the frame could not be drawn; the reason is shown instead of a broken picture
  const draw = (at: number) => {
    const ctx = canvas.current?.getContext("2d") as Ctx2D | null | undefined;
    if (!ctx || !usable || duration <= 0) return true;
    try {
      drawTimelineFrame(ctx, usable, Math.min(at, duration - 1e-6), { width, height, art: art ?? undefined, captions });
      setDrawError(null);
      return true;
    } catch (e) {
      setDrawError(message(e));
      return false;
    }
  };
  useEffect(() => {
    if (!playing) draw(time);
  });

  // playback: WebAudio is the clock when there is one
  const now = () => (audio.current.ctx ? audio.current.ctx.currentTime : performance.now() / 1000);
  const play = (from: number) => {
    if (!usable) return;
    stopAudio();
    const start = from >= duration - 1e-3 ? 0 : from;
    const a = audio.current;
    const AC = typeof AudioContext === "undefined" ? null : AudioContext;
    if (AC && !a.ctx) a.ctx = new AC({ sampleRate: 48000 });
    if (a.ctx) {
      void a.ctx.resume();
      const node = a.ctx.createBufferSource();
      node.buffer = toAudioBuffer(mix(usable));
      node.connect(a.ctx.destination);
      node.start(0, start);
      a.node = node;
    }
    a.startedAt = now() - start;
    setPlaying(true);
    const tick = () => {
      const at = now() - a.startedAt;
      if (at >= duration) {
        stopAudio();
        setPlaying(false);
        setTime(duration);
        return;
      }
      if (!draw(at)) {
        stopAudio();
        setPlaying(false);
        return;
      }
      setTime(at);
      a.frame = requestAnimationFrame(tick);
    };
    a.frame = requestAnimationFrame(tick);
  };
  const pause = () => {
    stopAudio();
    setPlaying(false);
  };
  // a change to the picture while playing carries on from the same moment
  const restart = useRef(play);
  restart.current = play;
  useEffect(() => {
    if (playing) restart.current(now() - audio.current.startedAt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captions, aspect, art, usable]);
  const seekTo = (at: number) => {
    const v = Math.max(0, Math.min(duration, at));
    setTime(v);
    if (playing) play(v);
  };

  // scene by scene, yielding between scenes, so the page stays responsive and shows how far it got
  const measure = async () => {
    if (!usable || measureRun.current) return;
    const run = {};
    measureRun.current = run;
    const land = (m: MetricsState) => alive.current && measureRun.current === run && setMetrics(m);
    land({ progress: 0 });
    try {
      land(await measureFilmInSteps(usable, (done, total) => land({ progress: done / total }), { width, height }));
    } catch (e) {
      land({ error: message(e) });
    } finally {
      if (measureRun.current === run) measureRun.current = null;
    }
  };

  const runExport = async () => {
    if (!film || issues.length || !art || exp.kind === "running" || (exp.kind === "done" && exp.save.kind === "saving")) return;
    const ac = new AbortController();
    abort.current = ac;
    pause();
    const provenance = {
      shotPlanId: plan.materialId,
      shotPlanRevision: plan.revision,
      scriptRevision,
      aspectRatio: aspect,
      shotCount: film.shots.length,
      audio: { hasNarration: false, hasMusicTrack: false, hasProceduralSound: true, sampleRate: 48000 as const, channels: 2 as const },
      captionsBurnedIn: captions,
    };
    const fileName = `film-${filmId.slice(0, 8)}-${aspect === "16:9" ? "16x9" : "9x16"}.mp4`;
    setExp({ kind: "running", fraction: 0 });
    try {
      if (!encoder && !(await canEncode(aspect))) {
        setExp({ kind: "error", message: t("This browser has no H.264/AAC WebCodecs encoder, so it cannot export an MP4 here. Try a current Chrome or Edge.", "Trình duyệt này không có bộ mã hoá WebCodecs H.264/AAC nên không xuất được MP4 ở đây. Hãy thử Chrome hoặc Edge mới.") });
        return;
      }
      const r = await exportTimelineFilm({ film, aspect, captions, art, audio: mix(film), signal: ac.signal, encoder, onProgress: (p) => alive.current && setExp({ kind: "running", fraction: p.frame / p.totalFrames }) });
      if (!alive.current) return;
      const video: Encoded = { bytes: r.bytes, metadata: { ...provenance, durationSeconds: r.durationSeconds } };
      const url = URL.createObjectURL(new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: "video/mp4" }));
      urls.current.add(url);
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
  // one save in flight per video; its outcome lands only on that same video (by its URL)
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
        if (alive.current) land({ kind: "error", category: "preparation-failed" });
        return;
      }
      if (!alive.current) return;
      const r = await saveFilmOutput(conn.endpoint, conn.code, filmId, upload);
      if (!alive.current) return;
      land(r.kind === "ok" ? { kind: "saved", output: r.value } : r.kind === "unknown" ? { kind: "unknown" } : { kind: "error", category: r.kind === "error" ? r.category : r.kind });
    } finally {
      if (savingUrl.current === url) savingUrl.current = null;
    }
  };

  const running = exp.kind === "running";
  const saving = exp.kind === "done" && exp.save.kind === "saving";
  const current = usable && duration > 0 ? cutAt(usable, Math.min(time, duration - 1e-6)).cut : null;
  const m = metrics && "frames" in metrics ? metrics : null;
  const measuring = metrics && "progress" in metrics ? metrics.progress : null;

  return (
    <section className="film-studio" aria-labelledby={`${id}-h`} data-timeline-stage>
      <div className="film-studio-head">
        <h4 id={`${id}-h`}>{t("Preview & export video", "Xem trước & xuất video")}</h4>
        <p className="muted">
          {t(`Scene timeline ${film?.title ?? plan.title} · r${plan.revision}`, `Dòng thời gian cảnh ${film?.title ?? plan.title} · r${plan.revision}`)}
          {film && ` · ${t(`${film.shots.length} shots`, `${film.shots.length} cảnh`)} · ${fmt(duration)}`}
        </p>
      </div>

      {issues.length > 0 && (
        <div className="film-studio-issues" role="alert" data-timeline-issues>
          <p className="proto-warn">{t(`This timeline has ${issues.length} problem(s) to fix in the plan text before it can be exported:`, `Dòng thời gian này có ${issues.length} lỗi cần sửa trong văn bản kế hoạch trước khi xuất:`)}</p>
          <ul>
            {issues.map((i, k) => (
              <li key={k}>
                <code>{i.path || t("(whole plan)", "(cả kế hoạch)")}</code> {i.message} <span className="chip">{i.code}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {advice.length > 0 && (
        <div className="film-studio-issues" data-staging-advice>
          <p className="muted">{t(`Staging advice (${advice.length}); the film can still be previewed and exported:`, `Gợi ý dàn dựng (${advice.length}); phim vẫn xem trước và xuất được:`)}</p>
          <ul>
            {advice.map((i, k) => (
              <li key={k}>
                <code>{i.path}</code> {i.message} <span className="chip">{i.code}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {film && !usable && (
        <div className={`film-studio-screen is-${aspect === "16:9" ? "landscape" : "portrait"}`} data-timeline-placeholder>
          <p className="muted">{t("No preview until the problems above are fixed.", "Chưa xem trước được cho tới khi sửa xong các lỗi ở trên.")}</p>
        </div>
      )}

      {usable && (
        <>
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
            {current && (
              <div className="film-studio-shot-heading">
                <strong>{t(`Shot ${current.index + 1} of ${cuts.cuts.length}`, `Cảnh ${current.index + 1} / ${cuts.cuts.length}`)}</strong>
                <span>{current.shot.title}</span>
              </div>
            )}
            <div className={`film-studio-screen is-${aspect === "16:9" ? "landscape" : "portrait"}`}>
              <canvas ref={canvas} width={width} height={height} role="img" aria-label={t(`Preview frame: ${current?.shot.title ?? ""}`, `Khung xem trước: ${current?.shot.title ?? ""}`)} />
            </div>
            {drawError && (
              <p className="proto-warn" role="alert" data-draw-error>
                {t(`This frame could not be drawn: ${drawError}`, `Không vẽ được khung hình này: ${drawError}`)}
              </p>
            )}
            <div className="film-studio-transport action-row">
              <button type="button" className="btn-primary" onClick={() => (playing ? pause() : play(time))} disabled={running || duration <= 0}>
                {playing ? t("Pause", "Tạm dừng") : t("Play", "Phát")}
              </button>
              <button type="button" onClick={() => seekTo(0)} disabled={running}>
                {t("Restart", "Phát lại từ đầu")}
              </button>
              <input type="range" className="film-studio-scrub" min={0} max={duration} step={1 / VIDEO_FPS} value={Math.min(time, duration)} aria-label={t("Timeline", "Dòng thời gian")} onChange={(e) => seekTo(Number(e.target.value))} disabled={running} />
              <span className="proto-version" aria-live="off">
                {fmt(time)} / {fmt(duration)}
              </span>
            </div>
            <div className="film-studio-strip" role="group" aria-label={t("Shots", "Các cảnh")}>
              {cuts.cuts.map((c) => (
                <button key={c.shot.id} type="button" className="btn-small" aria-pressed={current?.index === c.index} onClick={() => seekTo(c.start)}>
                  {c.index + 1}. {c.shot.title ?? c.shot.id} · {c.duration.toFixed(1)}s
                </button>
              ))}
            </div>
          </div>

          <div className="film-studio-sheet" data-contact-sheet>
            <button type="button" className="btn-small" aria-pressed={sheet !== null} onClick={toggleSheet} disabled={running || !art}>
              {t("Contact sheet", "Bảng khung hình")}
            </button>
            {sheet && (
              <>
                {sheet.rows.length < sheet.total && (
                  <p className="muted" aria-live="polite">
                    {t(`Drawing shot ${sheet.rows.length + 1} of ${sheet.total}…`, `Đang vẽ cảnh ${sheet.rows.length + 1} / ${sheet.total}…`)}
                  </p>
                )}
                <ol style={{ listStyle: "none", padding: 0, display: "grid", gap: "0.75rem" }}>
                  {sheet.rows.map((row) => (
                    <li key={row.id} data-sheet-shot={row.id}>
                      <strong>
                        {row.index + 1}. {row.id}
                      </strong>
                      {row.title && ` · ${row.title}`}
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.25rem" }}>
                        {row.frames.map((f, k) => (
                          <figure key={k} style={{ margin: 0 }}>
                            {f.src ? <img src={f.src} alt={t(`${row.id} at ${f.at.toFixed(2)} s`, `${row.id} tại ${f.at.toFixed(2)} s`)} width={Math.round(width / 5)} height={Math.round(height / 5)} style={{ maxWidth: "100%", height: "auto" }} /> : <p className="proto-warn">{f.error}</p>}
                            <figcaption className="muted">{fmt(f.at)} ({f.at.toFixed(2)} s)</figcaption>
                          </figure>
                        ))}
                      </div>
                      {row.advice.length > 0 && (
                        <ul className="muted">
                          {row.advice.map((i, k) => (
                            <li key={k}>
                              {i.message} <span className="chip">{i.code}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ol>
              </>
            )}
          </div>

          <div className="film-studio-metrics" data-motion-checks>
            <h5>{t("Motion checks", "Kiểm tra chuyển động")}</h5>
            <button type="button" className="btn-small" onClick={() => void measure()} disabled={measuring !== null || running}>
              {t("Measure motion", "Đo chuyển động")}
            </button>
            <div aria-live="polite">
              {measuring !== null && <p className="muted">{t(`Measuring every frame… ${Math.round(measuring * 100)}%`, `Đang đo từng khung hình… ${Math.round(measuring * 100)}%`)}</p>}
              {metrics && "error" in metrics && <p className="proto-warn">{t(`Could not measure the motion: ${metrics.error}`, `Không đo được chuyển động: ${metrics.error}`)}</p>}
              {m && (
                <ul>
                  <li>{t(`Foot slide: ${m.footSlide.maxPerPlant.toFixed(4)} max per plant, ${m.footSlide.total.toFixed(4)} total`, `Trượt chân: tối đa ${m.footSlide.maxPerPlant.toFixed(4)} mỗi lần đặt, tổng ${m.footSlide.total.toFixed(4)}`)}</li>
                  <li>{t(`Feet pivoting in turns and seats: ${m.adjustSlide.maxPerPlant.toFixed(4)} max per plant`, `Chân xoay khi quay người và ngồi: tối đa ${m.adjustSlide.maxPerPlant.toFixed(4)} mỗi lần đặt`)}</li>
                  <li>{t(`Contact gap: ${m.contactGap.max.toFixed(4)} max over ${m.contactGap.samples} samples (${m.contactGapPx.max.toFixed(1)} px on screen)`, `Khoảng hở tiếp xúc: tối đa ${m.contactGap.max.toFixed(4)} trên ${m.contactGap.samples} mẫu (${m.contactGapPx.max.toFixed(1)} px trên màn hình)`)}</li>
                  <li>{t(`Cut continuity: ${m.cutJump.max.toFixed(4)} max jump over ${m.cutJump.cuts} cuts, ${m.facingFlipsAtCuts} facing flips, ${m.screenOrderBreaks} screen-side swaps`, `Liên tục khi cắt: nhảy tối đa ${m.cutJump.max.toFixed(4)} qua ${m.cutJump.cuts} lần cắt, ${m.facingFlipsAtCuts} lần đổi hướng, ${m.screenOrderBreaks} lần đổi bên khung hình`)}</li>
                  <li>{t(`Jerk: ${m.jerk.max.toFixed(4)} max at ${m.jerk.at.toFixed(2)} s`, `Giật: tối đa ${m.jerk.max.toFixed(4)} tại ${m.jerk.at.toFixed(2)} s`)}</li>
                  <li>{t(`Footstep sync: ${(m.footstepSync.maxOffset * 1000).toFixed(0)} ms max offset over ${m.footstepSync.steps} steps`, `Đồng bộ bước chân: lệch tối đa ${(m.footstepSync.maxOffset * 1000).toFixed(0)} ms trên ${m.footstepSync.steps} bước`)}</li>
                </ul>
              )}
            </div>
          </div>
        </>
      )}

      <div className="film-studio-export">
        <div className="action-row">
          <button type="button" className="btn-primary" onClick={() => void runExport()} disabled={!film || issues.length > 0 || !art || running || saving}>
            {t("Export MP4 video", "Xuất video MP4")}
          </button>
          {running && (
            <>
              <progress max={1} value={exp.fraction} aria-label={t("Export progress", "Tiến độ xuất")} />
              <span aria-live="polite">{Math.round(exp.fraction * 100)}%</span>
              <button type="button" onClick={() => abort.current?.abort()}>
                {t("Cancel", "Huỷ")}
              </button>
            </>
          )}
        </div>
        {usable && !art && <p className="muted">{t("Loading the film's art…", "Đang tải hình vẽ của phim…")}</p>}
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
                {exp.save.kind === "unknown" && t("No answer came back: it may have been saved.", "Không có câu trả lời: có thể đã lưu.")}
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
    </section>
  );
}
