"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useUi } from "../../../lib/language";
import { lemoProvider, readStylePoster, type JobEngine, type JobStyle } from "../../../lib/film-companion";
import { CopyCommand } from "./connect-setup";
import styles from "./video-jobs.module.css";

type Conn = { readonly endpoint: string; readonly code: string };
const PAGE_SIZE = 6;

// Posters illustrate the library's styles, independent of the operator's film jobs.
export function StyleGallery({ conn, engine, value, onChange }: { readonly conn: Conn; readonly engine: JobEngine; readonly value: string; readonly onChange: (style: string) => void }) {
  const { t } = useUi();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [page, setPage] = useState(0);
  const [posters, setPosters] = useState<Readonly<Record<string, string | null>>>({});
  const urls = useRef<string[]>([]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  const nativeGroup = t("Draw Your Life", "Draw Your Life");
  const groups = useMemo(() => {
    const categories = new Map<string, { label: string; styles: JobStyle[] }>();
    for (const style of engine.styles) {
      const key = style.source === "dyl" ? "dyl:studio" : style.group;
      const label = style.source === "dyl" ? nativeGroup : style.group;
      if (!categories.has(key)) categories.set(key, { label, styles: [] });
      categories.get(key)?.styles.push(style);
    }
    const featured = ["dyl:studio"];
    return [...featured, ...[...categories.keys()].filter((key) => !featured.includes(key))]
      .flatMap((key) => {
        const category = categories.get(key);
        return category ? [{ key, ...category }] : [];
      });
  }, [engine.styles, nativeGroup]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups.filter((category) => !group || category.key === group).flatMap((category) =>
      category.styles.filter((s) => !q || [s.id, s.name, category.label, s.group, s.line, ...(s.uses ?? [])]
        .some((x) => x.toLowerCase().includes(q))).map((style) => ({ category, style })),
    );
  }, [groups, group, query]);
  const pageCount = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = useMemo(() => shown.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE), [shown, currentPage]);

  // Load visible matches a few at a time. Remember refusals so they cannot stall later cards.
  useEffect(() => {
    const batch = visible.map(({ style }) => style).filter((s) => s.poster && posters[s.id] === undefined).slice(0, 4);
    if (!batch.length) return;
    let live = true;
    void Promise.all(batch.map(async (s) => [s.id, await readStylePoster(conn.endpoint, conn.code, engine.id, s.id)] as const)).then((results) => {
      if (!live) return;
      const add: Record<string, string | null> = {};
      for (const [id, result] of results) {
        if (result.kind === "ok") urls.current.push((add[id] = URL.createObjectURL(result.value)));
        else add[id] = null;
      }
      setPosters((p) => ({ ...p, ...add }));
    });
    return () => {
      live = false;
    };
  }, [visible, posters, conn.endpoint, conn.code, engine.id]);

  const runner = lemoProvider(engine.id);
  const requirements = (s: JobStyle) => [
    ...(s.source === "dyl" && runner ? [runner === "codex" ? "Codex" : "Claude Code"] : []),
    ...(s.needs ? [s.needs === "image-generator" ? t("Image generator", "Công cụ tạo ảnh") : s.needs] : []),
  ].join(" · ");
  const card = (s: JobStyle) => (
    <li key={s.id} className={styles.styleCard}>
      <button type="button" aria-pressed={s.id === value} onClick={() => onChange(s.id)}>
        <span className={styles.styleThumb}>
          {posters[s.id] ? (
            <img src={posters[s.id] ?? undefined} alt="" onError={() => setPosters((p) => ({ ...p, [s.id]: null }))} />
          ) : (
            <span>{s.poster && posters[s.id] === undefined
              ? t("Loading preview…", "Đang tải ảnh xem trước…")
              : t("No preview image", "Không có ảnh xem trước")}</span>
          )}
        </span>
        <strong>{s.name}</strong>
        <span className={styles.styleLine} title={s.line}>{s.line}</span>
        {requirements(s) && <span className={styles.styleNeeds}>{t("Needs", "Cần")} {requirements(s)}</span>}
      </button>
      {s.link && (
        <a href={s.link} target="_blank" rel="noreferrer noopener" aria-label={t(`Watch the demo for ${s.name}`, `Xem phim mẫu của ${s.name}`)}>
          {t("Watch the demo", "Xem phim mẫu")} ↗
        </a>
      )}
    </li>
  );
  const chosen = engine.styles.find((s) => s.id === value);
  return (
    <div className={styles.styleGallery} data-style-gallery>
      {chosen && <p className={styles.styleChoice} aria-live="polite">
        <strong>{t("Selected", "Đã chọn")} · {chosen.name}</strong>
        <span>{chosen.line}{chosen.uses?.length ? ` · ${t("Good for", "Hợp với")} ${chosen.uses.join(", ")}` : ""}</span>
        {requirements(chosen) && <span>{t("Needs", "Cần")} {requirements(chosen)}</span>}
      </p>}
      <div className={styles.galleryFilters}>
        <input type="search" aria-label={t("Search styles", "Tìm phong cách")} placeholder={t("Search styles", "Tìm phong cách")} value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} />
        <select aria-label={t("Style category", "Nhóm phong cách")} value={group} onChange={(e) => { setGroup(e.target.value); setPage(0); }}>
          <option value="">{t("All categories", "Tất cả nhóm")}</option>
          {groups.map((category) => <option key={category.key} value={category.key}>{category.label}</option>)}
        </select>
      </div>
      {pageCount > 1 && <div className={styles.galleryPages}>
        <button type="button" className="btn-small" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{t("Previous", "Trước")}</button>
        <span role="status">{t(`Page ${currentPage + 1} of ${pageCount}`, `Trang ${currentPage + 1}/${pageCount}`)}</span>
        <button type="button" className="btn-small" disabled={currentPage === pageCount - 1} onClick={() => setPage(currentPage + 1)}>{t("Next", "Sau")}</button>
      </div>}
      {shown.length === 0 && <p className="muted">{t("No style matches.", "Không có phong cách nào khớp.")}</p>}
      {groups.map(({ key, label }) => {
        const cards = visible.filter(({ category }) => category.key === key);
        return cards.length > 0 && <section className={styles.styleGroup} key={key}>
          <h4>{label}</h4>
          <ul className={styles.styleGrid}>{cards.map(({ style }) => card(style))}</ul>
        </section>;
      })}
      {engine.postersCommand && (
        <details>
          <summary>{t("Download missing style previews", "Tải ảnh xem trước còn thiếu")}</summary>
          <p className="muted">{t("Run this once in your terminal to download the library’s preview images. Then reopen production.", "Chạy lệnh này một lần trong terminal để tải ảnh xem trước của thư viện. Sau đó mở lại mục sản xuất.")}</p>
          <CopyCommand command={engine.postersCommand} label={t("download style previews", "tải ảnh xem trước phong cách")} />
        </details>
      )}
    </div>
  );
}
