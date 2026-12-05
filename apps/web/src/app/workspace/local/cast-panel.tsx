"use client";

import { useEffect, useId, useState } from "react";
import { useUi } from "../../../lib/language";
import { approveCast, readCandidateSheet, readCastSheet, type CastMember, type CastPin, type Result, type VideoJob } from "../../../lib/film-companion";
import styles from "./video-jobs.module.css";

type Conn = { readonly endpoint: string; readonly code: string };

// A model sheet read from the companion, shown while mounted.
function Sheet({ load, alt }: { readonly load: () => Promise<Result<Blob>>; readonly alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true, made: string | null = null;
    void load().then((r) => {
      if (!live || r.kind !== "ok") return;
      made = URL.createObjectURL(r.value);
      setUrl(made);
    });
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
    // the loader is rebuilt every render; what it reads is named by alt
  }, [alt]);
  return url ? <img className={styles.castSheet} src={url} alt={alt} /> : <div className={styles.castSheet} aria-hidden="true" />;
}

// Which approved cast members this render reuses (latest revision of each).
export function CastPicker({ conn, filmId, cast, picked, onChange }: {
  readonly conn: Conn;
  readonly filmId: string;
  readonly cast: readonly CastMember[];
  readonly picked: readonly CastPin[];
  readonly onChange: (next: readonly CastPin[]) => void;
}) {
  const { t } = useUi();
  if (!cast.length) return null;
  return (
    <fieldset className={styles.cast}>
      <legend>{t("Film cast", "Dàn nhân vật của phim")}</legend>
      <p className="muted">{t("Reuse approved characters and sets so this episode matches the others.", "Dùng lại nhân vật và bối cảnh đã duyệt để tập này khớp với các tập khác.")}</p>
      <ul className={styles.castList}>
        {cast.map((m) => {
          const latest = m.revisions[m.revisions.length - 1]!;
          const on = picked.some((p) => p.key === m.key);
          return (
            <li key={m.key}>
              <label>
                <input type="checkbox" checked={on} onChange={() => onChange(on ? picked.filter((p) => p.key !== m.key) : [...picked, { key: m.key, revision: latest.revision }])} />
                <Sheet load={() => readCastSheet(conn.endpoint, conn.code, filmId, m.key, latest.revision)} alt={t(`${m.key} model sheet, revision ${latest.revision}`, `Bảng thiết kế ${m.key}, phiên bản ${latest.revision}`)} />
                <span><strong>{m.key}</strong> <span className="muted">{t(`revision ${latest.revision}`, `phiên bản ${latest.revision}`)}</span></span>
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

// The cast a finished job designed: look at each model sheet and keep the ones the film should reuse.
export function CastCandidates({ conn, filmId, job, cast, onKept }: {
  readonly conn: Conn;
  readonly filmId: string;
  readonly job: VideoJob;
  readonly cast: readonly CastMember[];
  readonly onKept: () => void;
}) {
  const { t } = useUi();
  const id = useId();
  const [busy, setBusy] = useState<string | null>(null);
  const [kept, setKept] = useState<Readonly<Record<string, number>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const keys = job.castCandidates ?? [];
  if (job.status !== "done" || !keys.length) return null;
  async function keep(key: string) {
    setBusy(key);
    setProblem(null);
    const r = await approveCast(conn.endpoint, conn.code, filmId, job.id, key);
    setBusy(null);
    if (r.kind === "ok") setKept((k) => ({ ...k, [key]: r.value.revision }));
    else setProblem(r.kind === "unknown" ? t("The answer was lost. Check the film cast before trying again.", "Mất câu trả lời. Hãy kiểm tra dàn nhân vật trước khi thử lại.") : t("That could not be kept.", "Không giữ lại được."));
    onKept();
  }
  return (
    <section className={styles.cast} aria-labelledby={`${id}-cast`}>
      <h4 id={`${id}-cast`}>{t("Cast this job designed", "Nhân vật và bối cảnh của lần dựng này")}</h4>
      <ul className={styles.castList}>
        {keys.map((key) => {
          const sameAs = cast.find((m) => m.key === key)?.revisions.find((r) => r.source.jobId === job.id)?.revision;
          const revision = kept[key] ?? sameAs;
          return (
            <li key={key}>
              <Sheet load={() => readCandidateSheet(conn.endpoint, conn.code, filmId, job.id, key)} alt={t(`${key} model sheet`, `Bảng thiết kế ${key}`)} />
              <span><strong>{key}</strong></span>
              {revision ? <span className="chip">{t(`Kept · revision ${revision}`, `Đã giữ · phiên bản ${revision}`)}</span>
                : <button type="button" className="btn-small" disabled={busy !== null} onClick={() => void keep(key)}>{t("Keep in film cast", "Giữ trong dàn nhân vật")}</button>}
            </li>
          );
        })}
      </ul>
      {problem && <p role="alert">{problem}</p>}
    </section>
  );
}
