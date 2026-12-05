"use client";

import { useEffect, useId, useState } from "react";
import { approveB1Job, readB1Review, readJobFile, type VideoJob } from "../../../lib/film-companion";
import { useUi } from "../../../lib/language";
import styles from "./video-jobs.module.css";

export function KaomeiReview({ conn, filmId, job, plan, disabled, onChange }: {
  readonly conn: { endpoint: string; code: string };
  readonly filmId: string;
  readonly job: VideoJob;
  readonly plan: string;
  readonly disabled: boolean;
  readonly onChange: (job: VideoJob) => void;
}) {
  const { t } = useUi();
  const id = useId();
  const [video, setVideo] = useState<string | null>(null);
  const [review, setReview] = useState("");
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => { if (video) URL.revokeObjectURL(video); }, [video]);

  const load = async () => {
    setLoading(true);
    setError("");
    const [preview, template] = await Promise.all([
      readJobFile(conn.endpoint, conn.code, filmId, job.id, "preview-video"),
      readB1Review(conn.endpoint, conn.code, filmId, job.id),
    ]);
    setLoading(false);
    if (preview.kind !== "ok" || template.kind !== "ok") {
      setError(t("Could not read the current preview and review template.", "Không đọc được bản xem trước và mẫu đánh giá hiện tại."));
      return;
    }
    setVideo(URL.createObjectURL(preview.value));
    setReview(template.value);
  };

  const approve = async () => {
    if (!job.approval || loading || disabled || !plan.trim() || !note.trim()) return;
    let result;
    try { result = JSON.parse(review); } catch {
      setError(t("Enter a valid visual review JSON document.", "Nhập tài liệu JSON đánh giá hình ảnh hợp lệ."));
      return;
    }
    setError("");
    setLoading(true);
    const response = await approveB1Job(conn.endpoint, conn.code, filmId, job.id, {
      previewSha256: job.approval.previewSha256, plan, review: result, note,
    });
    setLoading(false);
    if (response.kind === "ok") onChange(response.value);
    else setError(response.kind === "error" && response.category === "b1-preview-changed"
      ? t("The original plan, assets, runtime or preview changed. Prepare a new preview.", "Kế hoạch, tư liệu, môi trường dựng hoặc bản xem trước đã đổi. Hãy tạo lại bản xem trước.")
      : t("The companion did not confirm approval. Check the current job and review details.", "Trình đồng hành chưa xác nhận phê duyệt. Hãy kiểm tra công việc và phần đánh giá."));
  };

  return <div className={styles.player}>
    <p>{t(
      "Watch this preview and complete the independent upstream visual review against the local B1 references. Then record your approval to start the final render.",
      "Xem bản dựng thử và hoàn thành đánh giá hình ảnh độc lập theo tư liệu B1 cục bộ. Sau đó ghi nhận phê duyệt để bắt đầu dựng bản cuối.",
    )}</p>
    {!video && <button type="button" className="btn-small" disabled={loading} onClick={() => void load()}>{t("Open B1 preview and review", "Mở bản dựng thử và đánh giá B1")}</button>}
    {video && <>
      <video src={video} controls playsInline width={320} aria-label={t("Kaomei B1 preview", "Bản dựng thử Kaomei B1")} />
      <div className="field">
        <label htmlFor={`${id}-review`}>{t("Independent visual review JSON", "JSON đánh giá hình ảnh độc lập")}</label>
        <textarea id={`${id}-review`} rows={8} maxLength={48000} value={review} onChange={(event) => setReview(event.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-approval`}>{t("Owner approval note", "Ghi chú phê duyệt của chủ phim")}</label>
        <input id={`${id}-approval`} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
      </div>
      {!plan.trim() && <p>{t("Restore the original B1 production plan above to approve this preview.", "Khôi phục kế hoạch sản xuất B1 gốc ở trên để phê duyệt bản dựng thử.")}</p>}
      <button type="button" className="btn-small btn-primary" disabled={loading || disabled || !plan.trim() || !note.trim() || !review.trim()} onClick={() => void approve()}>
        {t("Approve this preview and render", "Phê duyệt bản dựng thử này và dựng bản cuối")}
      </button>
    </>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
