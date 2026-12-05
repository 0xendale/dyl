"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { readJobFile, readJobs, type CompanionFilm } from "../../../lib/film-companion";
import { useUi } from "../../../lib/language";
import styles from "./film-library.module.css";

type Conn = { readonly endpoint: string; readonly code: string; readonly jobHistory?: boolean; readonly jobs: readonly string[] };
type Project = CompanionFilm & { readonly brief: string };
const NO_EPISODES: readonly string[] = [];

function Mark({ kind }: { readonly kind: "add" | "rename" | "back" }) {
  return <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === "add" ? <path d="M12 5v14M5 12h14" />
      : kind === "rename" ? <path d="m15 5 4 4M4 20l4.5-1 11-11a2.1 2.1 0 0 0-3-3l-11 11z" />
        : <path d="m13 6-6 6 6 6M7 12h12" />}
  </svg>;
}

export function LibraryBack({ label, onClick }: { readonly label: string; readonly onClick: () => void }) {
  return <button type="button" className={styles.back} onClick={onClick}><Mark kind="back" />{label}</button>;
}

function IconAction({ label, kind, onClick }: { readonly label: string; readonly kind: "add" | "rename"; readonly onClick: () => void }) {
  return <button type="button" className={styles.iconAction} title={label} aria-label={label} onClick={onClick}><Mark kind={kind} /></button>;
}

function PosterArt({ conn, episodeId, episodeIds, fallback }: { readonly conn: Conn; readonly episodeId?: string; readonly episodeIds?: readonly string[]; readonly fallback: ReactNode }) {
  const frame = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [poster, setPoster] = useState<string | null>(null);
  const { endpoint, code } = conn;
  const canReadJobs = conn.jobHistory || conn.jobs.length > 0;

  useEffect(() => {
    if (!canReadJobs || visible || !frame.current) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
    }, { rootMargin: "160px" });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [canReadJobs, visible]);

  useEffect(() => {
    if (!visible || !canReadJobs) return;
    let live = true;
    let url: string | undefined;
    setPoster(null);
    void (async () => {
      for (const id of episodeIds ?? (episodeId ? [episodeId] : [])) {
        if (!live) return;
        const jobs = await readJobs(endpoint, code, id);
        if (!live) return;
        if (jobs.kind !== "ok") continue;
        for (const job of jobs.value) {
          if (job.status !== "done" || !job.poster) continue;
          const file = await readJobFile(endpoint, code, id, job.id, "poster").catch(() => null);
          if (!live) return;
          if (file?.kind !== "ok") continue;
          url = URL.createObjectURL(file.value);
          setPoster(url);
          return;
        }
      }
    })();
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [canReadJobs, visible, endpoint, code, episodeId, episodeIds]);

  return <span ref={frame} className={styles.art} aria-hidden="true">
    {poster ? <img src={poster} alt="" onError={() => setPoster(null)} /> : fallback}
  </span>;
}

export function FilmLibrary({ id, conn, films, project, episodes, notice, onHistory, onOpenFilm, onOpenEpisode, onCreate, onRename }: {
  readonly id: string;
  readonly conn: Conn;
  readonly films: readonly CompanionFilm[];
  readonly project: Project | null;
  readonly episodes: readonly CompanionFilm[];
  readonly notice: ReactNode;
  readonly onHistory: () => void;
  readonly onOpenFilm: (film: CompanionFilm) => void;
  readonly onOpenEpisode: (film: CompanionFilm) => void;
  readonly onCreate: (parentId?: string) => void;
  readonly onRename?: ((film: CompanionFilm) => void) | undefined;
}) {
  const { t, lang } = useUi();
  const countLabel = (n: number) => lang === "vi" ? `${n} tập` : `${n} ${n === 1 ? "episode" : "episodes"}`;
  const filmPosters = useMemo(() => {
    const byFilm = new Map<string, string[]>();
    for (const film of films) if (!film.parentId) byFilm.set(film.id, film.collection ? [] : [film.id]);
    for (const episode of films) if (episode.parentId) byFilm.get(episode.parentId)?.push(episode.id);
    // Browse the newest episodes first and stop at the first available render poster.
    for (const candidates of byFilm.values()) candidates.reverse();
    return byFilm;
  }, [films]);
  const posterFallback = <span className={styles.titleCardMark} />;
  return (
    <div className={styles.library}>
      {project && <LibraryBack label={t("Film history", "Lịch sử phim")} onClick={onHistory} />}
      {notice}
      {project ? (
        <>
          <div className={styles.marquee}>
            <PosterArt conn={conn} episodeIds={filmPosters.get(project.id) ?? NO_EPISODES} fallback={posterFallback} />
            <div className={styles.marqueeContent}>
              <div className={styles.heading}>
                <h2 id={id} tabIndex={-1}>{project.title}</h2>
                {onRename && <IconAction kind="rename" label={t(`Rename ${project.title}`, `Đổi tên ${project.title}`)} onClick={() => onRename(project)} />}
              </div>
              {project.brief && <details className={styles.concept}>
                <summary>{t("Film concept", "Ý tưởng phim")}</summary>
                <p>{project.brief}</p>
              </details>}
            </div>
          </div>
          <section aria-label={t("Episodes", "Các tập phim")}>
            <div className={styles.episodeHeading}>
              <h3>{t("Episodes", "Các tập phim")}</h3>
              <button type="button" className="btn-primary" onClick={() => onCreate(project.id)}>
                <Mark kind="add" />{t("New episode", "Tập mới")}
              </button>
            </div>
            {episodes.length === 0
              ? <p className={styles.empty}>{t("Add an episode to start planning.", "Thêm một tập để bắt đầu lập kế hoạch.")}</p>
              : <ol className={styles.grid}>
                {episodes.map((episode, index) => (
                  <li key={episode.id}>
                    <button type="button" className={styles.card} onClick={() => onOpenEpisode(episode)}>
                      <PosterArt conn={conn} episodeId={episode.id} fallback={posterFallback} />
                      <span className={styles.cardKicker}>{t(`Episode ${index + 1}`, `Tập ${index + 1}`)}</span>
                      <strong>{episode.title}</strong>
                    </button>
                    {onRename && <IconAction kind="rename" label={t(`Rename ${episode.title}`, `Đổi tên ${episode.title}`)} onClick={() => onRename(episode)} />}
                  </li>
                ))}
              </ol>}
          </section>
        </>
      ) : <>
        <div className={styles.heading}>
          <h2 id={id} tabIndex={-1}>{t("Film history", "Lịch sử phim")}</h2>
          <button type="button" className="btn-primary" onClick={() => onCreate()}><Mark kind="add" />{t("New film", "Phim mới")}</button>
        </div>
        {filmPosters.size === 0 ? <div className={styles.emptyLibrary}>
          <p>{t("Create a film to give your episodes a home.", "Tạo phim để lưu các tập của bạn.")}</p>
        </div> : <ul className={styles.history}>
          {films.filter((film) => !film.parentId).reverse().map((film, index) => (
            <li key={film.id} className={index === 0 ? styles.featured : undefined}>
              <button type="button" className={styles.posterCard} onClick={() => onOpenFilm(film)}>
                <PosterArt conn={conn} episodeIds={filmPosters.get(film.id) ?? NO_EPISODES} fallback={posterFallback} />
                <span className={styles.posterCaption}>
                  <strong>{film.title}</strong>
                  <span>{countLabel(filmPosters.get(film.id)?.length ?? 0)}</span>
                </span>
              </button>
              {onRename && <IconAction kind="rename" label={t(`Rename ${film.title}`, `Đổi tên ${film.title}`)} onClick={() => onRename(film)} />}
            </li>
          ))}
        </ul>}
      </>}
    </div>
  );
}
