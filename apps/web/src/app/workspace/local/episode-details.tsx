"use client";

import { useEffect, useId, useRef, useState } from "react";
import { PROVIDER_NAMES, episodePlan, lemoProvider, readJobFile, readJobPublishingKit, readJobs, type VideoJob } from "../../../lib/film-companion";
import { EPISODE_FORMATS, type EpisodeFormat } from "../../../lib/episode-format.mjs";
import { useUi } from "../../../lib/language";
import { stylePlanDisplayText } from "../../../lib/style-plan.mjs";
import { PublishPanel, type PublishConnection } from "./publish-panel";
import type { ReactNode } from "react";
import styles from "./episode-details.module.css";

type Selection = { readonly title: string; readonly revision: number };
type Conn = PublishConnection & { readonly jobHistory?: boolean; readonly jobs: readonly string[] };
type Reader = "brief" | "production" | "inputs" | "ideas";

export function EpisodeDetails({ conn, episodeId, title, brief, outputFormat, script, shotPlan, onScript, onShotPlan, onProduction, ideas, onChat }: {
  readonly conn: Conn;
  readonly episodeId: string;
  readonly title: string;
  readonly brief: string;
  readonly outputFormat?: EpisodeFormat | undefined;
  readonly script: Selection | null | undefined;
  readonly shotPlan: Selection | null | undefined;
  readonly onScript?: (() => void) | undefined;
  readonly onShotPlan?: (() => void) | undefined;
  readonly ideas?: ReactNode;
  readonly onChat?: ((id: string | null) => void) | undefined;
  readonly onProduction?: (() => void) | undefined;
}) {
  const { t, lang } = useUi();
  const id = useId();
  const [jobs, setJobs] = useState<readonly VideoJob[] | null>();
  const [plan, setPlan] = useState<string | null>();
  const [poster, setPoster] = useState<string | null>(null);
  const [video, setVideo] = useState<string | null>(null);
  const [watching, setWatching] = useState(false);
  const [watchError, setWatchError] = useState(false);
  const [dimensions, setDimensions] = useState<{ width: number; height: number; duration: number } | null>(null);
  const [canPublish, setCanPublish] = useState(false);
  const [showPublishing, setShowPublishing] = useState(false);
  const publishDisclosure = useRef<HTMLDetailsElement>(null);
  const watchButton = useRef<HTMLButtonElement>(null);
  const [reader, setReader] = useState<Reader | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const readerHeading = useRef<HTMLHeadingElement>(null);
  const readerOpener = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  const mediaURL = useRef<string | null>(null);
  const player = useRef<HTMLVideoElement>(null);
  const { endpoint, code } = conn;
  const canReadJobs = conn.jobHistory || conn.jobs.length > 0;
  const finished = jobs?.filter((job) => job.status === "done" && job.video);
  const latest = finished?.[0];
  const renderer = latest && lemoProvider(latest.engine);
  const jobId = latest?.id;
  const canDraftKit = Boolean(conn.providers?.length);
  const ratio = dimensions ? dimensions.width / dimensions.height : latest?.aspect === "9:16" ? 9 / 16 : 16 / 9;
  const dateOf = (job: VideoJob) => new Date(job.endedAt ?? job.startedAt).toLocaleDateString(lang === "vi" ? "vi-VN" : "en");
  const stylesUsed = [...new Set(finished?.map((job) => job.styleName))];
  const logline = briefLogline(brief);
  const headings = {
    ideas: t("Ideas & trends", "Ý tưởng và xu hướng"),
    brief: t("Episode brief", "Tóm tắt tập"),
    production: t("Production details", "Chi tiết sản xuất"),
    inputs: t("Inputs sent for this render", "Đầu vào đã gửi cho bản dựng này"),
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (mediaURL.current) URL.revokeObjectURL(mediaURL.current);
      mediaURL.current = null;
    };
  }, []);

  useEffect(() => {
    let live = true;
    void episodePlan(endpoint, code, episodeId).then((result) => {
      if (live) setPlan(result.kind === "ok" ? result.value.text : null);
    });
    if (canReadJobs) {
      void readJobs(endpoint, code, episodeId).then((result) => {
        if (live) setJobs(result.kind === "ok" ? result.value : null);
      });
    }
    return () => { live = false; };
  }, [endpoint, code, episodeId, canReadJobs]);

  useEffect(() => {
    if (!jobId) return;
    let live = true;
    void readJobPublishingKit(endpoint, code, episodeId, jobId).then((result) => {
      if (live) setCanPublish(result.kind === "ok" && (Boolean(result.value) || (result.value === null && canDraftKit)));
    });
    return () => { live = false; };
  }, [endpoint, code, episodeId, jobId, canDraftKit]);

  function revealPublishing() {
    setShowPublishing(true);
    requestAnimationFrame(() => {
      const panel = publishDisclosure.current;
      if (!panel) return;
      panel.open = true;
      panel.querySelector("summary")?.focus();
    });
  }

  useEffect(() => {
    if (!latest?.poster) return;
    let live = true;
    let url: string | undefined;
    void readJobFile(endpoint, code, episodeId, latest.id, "poster").catch(() => null).then((result) => {
      if (!live || result?.kind !== "ok") return;
      url = URL.createObjectURL(result.value);
      setPoster(url);
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [endpoint, code, episodeId, latest]);

  useEffect(() => {
    if (video) player.current?.focus({ preventScroll: true });
  }, [video]);

  useEffect(() => {
    const panel = dialog.current;
    if (!reader || !panel) return;
    const opener = readerOpener.current;
    if (typeof panel.showModal === "function") panel.showModal();
    else panel.setAttribute("open", "");
    readerHeading.current?.focus();
    return () => {
      if (panel.open && typeof panel.close === "function") panel.close();
      else panel.removeAttribute("open");
      opener?.focus({ preventScroll: true });
    };
  }, [reader]);

  function openReader(section: Reader, opener: HTMLButtonElement) {
    readerOpener.current = opener;
    setReader(section);
  }

  async function watch() {
    if (!latest || watching) return;
    setWatching(true);
    setWatchError(false);
    const result = await readJobFile(endpoint, code, episodeId, latest.id, "video").catch(() => null);
    if (!mounted.current) return;
    setWatching(false);
    if (result?.kind === "ok") {
      mediaURL.current = URL.createObjectURL(result.value);
      setVideo(mediaURL.current);
    } else setWatchError(true);
  }

  function resetPlayer() {
    if (mediaURL.current) URL.revokeObjectURL(mediaURL.current);
    mediaURL.current = null;
    setVideo(null);
    setDimensions(null);
    setWatchError(true);
    requestAnimationFrame(() => watchButton.current?.focus({ preventScroll: true }));
  }

  const selectionText = (entry: Selection | null | undefined) => entry
    ? t(`${entry.title} · Revision ${entry.revision}`, `${entry.title} · Phiên bản ${entry.revision}`)
    : entry === undefined ? t("Selection not verified", "Chưa xác nhận lựa chọn") : t("None selected", "Chưa chọn");

  return (
    <div className={styles.details}>
      <div className={styles.columns}>
        <section aria-labelledby={`${id}-render`} className={styles.render}>
          <h4 id={`${id}-render`}>{t("Latest render", "Bản dựng mới nhất")}</h4>
          <div className={styles.screen} style={latest ? {
            aspectRatio: ratio,
            ...(ratio < 1 && { width: `min(100%, calc(min(62dvh, 34rem) * ${ratio}))` }),
          } : undefined}>
            {video ? <video ref={player} tabIndex={0} src={video} controls autoPlay playsInline onError={resetPlayer}
              onLoadedMetadata={(event) => {
                const { videoWidth: width, videoHeight: height, duration } = event.currentTarget;
                if (width && height) setDimensions({ width, height, duration });
              }} aria-label={t("Latest episode render", "Bản dựng mới nhất của tập")} />
              : latest ? <>
                {poster && <img src={poster} alt="" onError={() => setPoster(null)} />}
                <button ref={watchButton} type="button" className={styles.play} disabled={watching} aria-busy={watching} onClick={() => void watch()}>
                  {!watching && <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M5 2.5v11l8-5.5z" /></svg>}
                  {watching ? t("Loading video…", "Đang tải video…") : t("Watch render", "Xem bản dựng")}
                </button>
              </> : <div className={styles.empty}>
                <svg aria-hidden="true" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 4v16M17 4v16M3 9h4m-4 6h4m10-6h4m-4 6h4" />
                </svg>
                <p role="status">{!canReadJobs ? t("Rendering is unavailable in this workspace.", "Không thể dựng phim trong không gian này.")
                  : jobs === undefined ? t("Loading renders…", "Đang tải bản dựng…")
                    : jobs === null ? t("Could not load renders. Reopen the overview to try again.", "Không tải được bản dựng. Hãy mở lại tổng quan.")
                      : t("No finished render yet.", "Chưa có bản dựng hoàn chỉnh.")}</p>
              </div>}
          </div>
          {latest && <div className={styles.caption}>
            <div>
              <p className={styles.renderTitle}>{latest.styleName}</p>
              <p className={styles.metadata}>
                {renderer && <span>{PROVIDER_NAMES[renderer].label}</span>}
                <span>{t(`Target: ${latest.seconds}s · ${latest.aspect}`, `Mục tiêu: ${latest.seconds} giây · ${latest.aspect}`)}</span>
                <span>{dateOf(latest)}</span>
                {dimensions && <span>{dimensions.width} × {dimensions.height}{Number.isFinite(dimensions.duration) ? t(` · ${Math.round(dimensions.duration)}s playback`, ` · ${Math.round(dimensions.duration)} giây phát`) : ""}</span>}
              </p>
            </div>
            {video && <a href={video} download={`${title}.mp4`}>{t("Download MP4", "Tải MP4")}</a>}
            {watchError && <p className={styles.error} role="alert">{t("Could not open the video. Try again.", "Không mở được video. Hãy thử lại.")}</p>}
          </div>}
        </section>
        <aside className={styles.notes} aria-label={t("Episode details", "Chi tiết tập")}>
          <section className={styles.story} aria-labelledby={`${id}-brief`}>
            <h4 id={`${id}-brief`}>{headings.brief}</h4>
            {logline ? <p className={styles.excerpt}>{logline}</p>
              : <p className="muted">{t("No episode brief yet.", "Chưa có tóm tắt tập.")}</p>}
          </section>
          {(canPublish || onProduction) && <div className={styles.actions}>
            {canPublish && <button type="button" className="btn-primary" aria-controls={`${id}-publishing`} onClick={revealPublishing}>
              {t("Open publish kit", "Mở nội dung đăng")}
            </button>}
            {onProduction && <button type="button" className={latest ? "btn-small" : "btn-primary"} onClick={onProduction}>
              {t("Edit production", "Chỉnh sửa sản xuất")}
            </button>}
          </div>}
          <div className={styles.index}>
            {brief.trim() && <button type="button" aria-haspopup="dialog" onClick={(event) => openReader("brief", event.currentTarget)}>
              {t("Read full brief", "Đọc toàn bộ tóm tắt")} <Chevron />
            </button>}
            {ideas && <button type="button" aria-haspopup="dialog" onClick={(event) => openReader("ideas", event.currentTarget)}>{headings.ideas} <Chevron /></button>}
            <button type="button" aria-haspopup="dialog" onClick={(event) => openReader("production", event.currentTarget)}>
              {headings.production} <Chevron />
            </button>
            {latest && <button type="button" aria-haspopup="dialog" onClick={(event) => openReader("inputs", event.currentTarget)}>
              {headings.inputs} <Chevron />
            </button>}
          </div>
        </aside>
      </div>
      {latest && <div id={`${id}-publishing`} hidden={!showPublishing && canPublish}>
        <PublishPanel key={latest.id} conn={conn} filmId={episodeId} job={latest} onChat={onChat} disclosureRef={publishDisclosure} defaultPlatform={EPISODE_FORMATS[outputFormat ?? "standard"].platform} />
      </div>}
      {finished && finished.length > 1 && <details className={styles.history}>
        <summary>{t("Earlier renders", "Các bản dựng trước")}</summary>
        <ul>{finished.slice(1).map((job) => <li key={job.id}>{job.styleName} · {dateOf(job)} · {job.aspect}</li>)}</ul>
      </details>}
      {reader && (
        <dialog ref={dialog} className={styles.reader} aria-labelledby={`${id}-reader`} onCancel={(event) => {
          event.preventDefault();
          setReader(null);
        }}>
          <header className={styles.readerHead}>
            <div>
              <p>{title}</p>
              <h4 id={`${id}-reader`} ref={readerHeading} tabIndex={-1}>{headings[reader]}</h4>
            </div>
            <button className="btn-small" type="button" onClick={() => setReader(null)}>{t("Close", "Đóng")}</button>
          </header>
          <div className={styles.readerContent} tabIndex={0} role="region" aria-labelledby={`${id}-reader`}>
            {reader === "ideas" && ideas}
            {reader === "brief" && <p className={styles.readerText}>{brief}</p>}
            {reader === "production" && <>
              <dl className={styles.facts}>
                <div>
                  <dt>{t("Render styles", "Phong cách đã dựng")}</dt>
                  <dd>{stylesUsed.length ? stylesUsed.join(", ") : !canReadJobs || jobs === null ? t("Unavailable", "Không có sẵn")
                    : jobs === undefined ? t("Loading styles…", "Đang tải phong cách…")
                      : t("Available after a finished render", "Có sau khi dựng xong")}</dd>
                </div>
                {onScript && <div>
                  <dt>{t("Selected script", "Kịch bản đã chọn")}</dt>
                  <dd>{selectionText(script)} <button type="button" className="btn-small" onClick={onScript}>{t("Open scripts", "Mở kịch bản")}</button></dd>
                </div>}
                {onShotPlan && <div>
                  <dt>{t("Selected shot plan", "Kế hoạch cảnh quay đã chọn")}</dt>
                  <dd>{selectionText(shotPlan)} <button type="button" className="btn-small" onClick={onShotPlan}>{t("Open shot plans", "Mở kế hoạch cảnh quay")}</button></dd>
                </div>}
              </dl>
              <h5 className={styles.planHeading}>{t("Saved production plan", "Kế hoạch sản xuất đã lưu")}</h5>
              <p className={styles.readerText}>{plan?.trim() ? stylePlanDisplayText(plan, { main: t("Main style", "Phong cách chính"), continuity: t("Continuity", "Tính nhất quán") })
                : plan === undefined ? t("Loading plan…", "Đang tải kế hoạch…")
                  : plan === null ? t("Could not load the plan", "Không tải được kế hoạch")
                    : t("No saved plan", "Chưa có kế hoạch đã lưu")}</p>
            </>}
            {reader === "inputs" && (latest?.handoff ? <dl className={styles.facts}>
              <div>
                <dt>{t("Script", "Kịch bản")}</dt>
                <dd>{latest.handoff.script ? t("Included", "Đã kèm") : t("None", "Không có")}</dd>
              </div>
              <div>
                <dt>{t("Production plan", "Kế hoạch sản xuất")}</dt>
                <dd>{latest.handoff.plan ? t("Included", "Đã kèm") : t("None", "Không có")}</dd>
              </div>
              <div>
                <dt>{t("References", "Tư liệu")}</dt>
                <dd>{latest.handoff.materials.length ? <ul className={styles.materials}>
                  {latest.handoff.materials.map((item, index) => <li key={index}>{t(`${item.title} · Revision ${item.revision}`, `${item.title} · Phiên bản ${item.revision}`)}</li>)}
                </ul> : t("None", "Không có")}</dd>
              </div>
            </dl> : <p className="muted">{t("Input details are unavailable for this render.", "Thông tin đầu vào của bản dựng này không có sẵn.")}</p>)}
          </div>
        </dialog>
      )}
    </div>
  );
}

// A plain-text preview only. The reader keeps the complete source brief.
function briefLogline(brief: string): string {
  const body = brief.replace(/^ {0,3}#{1,6} +.*$|^ {0,3}([-*_])(?: *\1){2,} *$/gm, "").trim() || brief.trim();
  const first = body.split(/\r?\n[ \t]*\r?\n/).find((paragraph) => paragraph.trim()) ?? "";
  const logline = first
    .replace(/^\s*(?:#{1,6} |(?:>+|[-*+]|\d+[.)])\s+)/gm, "")
    .replace(/!?\[([^\]]*)\]\([^\r\n)]*\)/g, "$1")
    .replace(/(`+|\*{1,3}|_{1,3}|~~)([^\r\n]+?)\1/g, "$2")
    .replace(/\s+/gu, " ").trim();
  const excerpt = logline.match(/^.{0,220}/u)?.[0] ?? "";
  return excerpt.length < logline.length ? `${excerpt.trimEnd()}…` : excerpt;
}

function Chevron() {
  return <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="m6 4 4 4-4 4" />
  </svg>;
}
