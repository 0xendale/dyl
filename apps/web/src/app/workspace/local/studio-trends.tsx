"use client";

import { useState } from "react";
import { readTrends, type TrendList, type TrendSource } from "../../../lib/film-companion";
import { useUi } from "../../../lib/language";
import styles from "./publish-panel.module.css";

export function StudioTrends({ endpoint, code, disabled, onTopic, expanded = false }: {
  readonly endpoint: string;
  readonly code: string;
  readonly disabled: boolean;
  readonly onTopic?: ((title: string) => void) | undefined;
  readonly expanded?: boolean;
}) {
  const { t, lang } = useUi();
  const [source, setSource] = useState<TrendSource>("wikipedia");
  const [edition, setEdition] = useState(lang);
  const [region, setRegion] = useState(lang === "vi" ? "VN" : "US");
  const [loading, setLoading] = useState(false);
  const [list, setList] = useState<TrendList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wiki = source === "wikipedia";
  const sourceName = wiki ? "Wikipedia" : "YouTube";
  const reset = () => {
    setList(null);
    setError(null);
  };
  async function load() {
    if (loading) return;
    setLoading(true);
    reset();
    const r = await readTrends(endpoint, code, source, wiki ? edition : region);
    setLoading(false);
    if (r.kind === "ok") setList(r.value);
    else if (r.kind === "error" && r.category === "trends-key-required") setError(t("YouTube needs DYL_YOUTUBE_API_KEY in the companion’s environment.", "YouTube cần DYL_YOUTUBE_API_KEY trong môi trường của trình đồng hành."));
    else if (r.kind === "refused") setError(t("Reconnect with the current code from the companion terminal.", "Kết nối lại bằng mã hiện tại trong terminal."));
    else if (r.kind === "error" && r.status === 404) setError(t("Restart the companion from the updated project to load trends.", "Chạy lại trình đồng hành từ dự án đã cập nhật để tải xu hướng."));
    else setError(t("This source is unavailable. Try again later.", "Nguồn này chưa dùng được. Hãy thử lại sau."));
  }

  return (
    <details className={styles.panel} open={expanded || undefined}>
      <summary>{t("Browse trends", "Xem chủ đề thịnh hành")}</summary>
      <div className={styles.actions}>
        <label className="field">
          {t("Source", "Nguồn")}
          <select value={source} disabled={loading} onChange={(e) => { setSource(e.target.value === "youtube" ? "youtube" : "wikipedia"); reset(); }}>
            <option value="wikipedia">Wikipedia</option>
            <option value="youtube">{t("YouTube charts (optional API key)", "Bảng xếp hạng YouTube (khóa API tùy chọn)")}</option>
          </select>
        </label>
        {wiki ? (
          <label className="field">
            {t("Wikipedia language", "Ngôn ngữ Wikipedia")}
            <select value={edition} disabled={loading} onChange={(e) => { setEdition(e.target.value === "vi" ? "vi" : "en"); reset(); }}>
              <option value="en">English</option>
              <option value="vi">Tiếng Việt</option>
            </select>
          </label>
        ) : (
          <label className="field">
            {t("Chart region", "Khu vực bảng xếp hạng")}
            <select value={region} disabled={loading} onChange={(e) => { setRegion(e.target.value); reset(); }}>
              <option value="US">{t("United States", "Hoa Kỳ")}</option>
              <option value="VN">Việt Nam</option>
            </select>
          </label>
        )}
        <button type="button" className="btn-small" disabled={loading} onClick={() => void load()}>
          {loading ? t("Loading…", "Đang tải…") : t("Load trends", "Tải chủ đề")}
        </button>
      </div>
      <p className="muted">{wiki
        ? t("Wikipedia shows most-viewed articles. It does not measure what’s trending in short video.", "Wikipedia hiển thị các bài được xem nhiều nhất. Số liệu này không đo xu hướng video ngắn.")
        : t("YouTube’s chart covers music, movies and gaming. It includes videos of different lengths.", "Bảng xếp hạng YouTube gồm âm nhạc, phim và trò chơi, với video có nhiều độ dài.")}</p>
      {error && <p role="alert">{error}</p>}
      {list && (
        <div aria-live="polite">
          {list.day && <p className="muted">{list.day} UTC</p>}
          {list.items.length === 0 && <p>{t("No topics found.", "Không tìm thấy chủ đề.")}</p>}
          <ul className={styles.trends}>
            {list.items.map((item) => (
              <li key={item.id}>
                <span className="chip">{sourceName}</span>{" "}
                <a href={wiki ? `https://${edition}.wikipedia.org/wiki/${encodeURIComponent(item.id)}` : `https://www.youtube.com/watch?v=${encodeURIComponent(item.id)}`} target="_blank" rel="noreferrer">{item.title}</a>
                <p className={item.sensitive ? undefined : "muted"}>{item.sensitive
                  ? t("Possibly sensitive news. Review before using.", "Có thể là tin nhạy cảm. Hãy kiểm tra trước khi dùng.")
                  : t("Unclassified. Check for real people, tragedies or politics.", "Chưa phân loại. Hãy kiểm tra xem có liên quan đến người thật, bi kịch hoặc chính trị không.")}</p>
                {onTopic && <button type="button" className="btn-small" disabled={disabled} onClick={() => onTopic(item.title)}>
                  {t("Turn into ideas", "Chuyển thành ý tưởng")}
                </button>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </details>
  );
}
