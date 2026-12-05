import { useEffect, useId, useRef, useState } from "react";
import { useUi } from "../../../lib/language";
import { DRAFT_FIELDS, DRAFT_TEXT_LIMIT, readStudioDraft, readStudioDraftObject, type DraftField, type DraftParts } from "../../../lib/studio-draft";
import { parseStylePlan, readStylePlan, stylePlanDisplayText, validateStylePlan, writeStylePlan, type StyleEntry } from "../../../lib/style-plan.mjs";
import { DraftStyleEditor, useStyleIssue } from "./draft-style-editor";
import styles from "./video-jobs.module.css";

const EPISODE_FIELDS = ["script", "productionNotes"] as const;

export function StudioDraftReply({ reply, current, disabled, onApply, editableEpisodeDraft = false, catalog = [], seconds = 60 }: {
  readonly reply: string;
  readonly current: DraftParts;
  readonly disabled: boolean;
  readonly editableEpisodeDraft?: boolean;
  readonly catalog?: readonly StyleEntry[];
  readonly seconds?: number;
  readonly onApply: (parts: DraftParts) => Promise<string | null>;
}) {
  const { t } = useUi();
  const id = useId();
  const [review, setReview] = useState<{ fields: DraftField[]; previous: DraftParts } | null>(null);
  const reviewPanel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (review) reviewPanel.current?.focus(); }, [review]);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const fields = editableEpisodeDraft ? EPISODE_FIELDS : DRAFT_FIELDS;
  const parts = readStudioDraft(reply, fields);
  const [edits, setEdits] = useState<DraftParts>({});
  const rawStyle = editableEpisodeDraft ? readStudioDraftObject(reply)?.stylePlan : undefined;
  const [stylePlan, setStylePlan] = useState(() => parseStylePlan(rawStyle));
  const [skipStyle, setSkipStyle] = useState(false);

  const labels = {
    title: t("Title", "Tên phim"),
    brief: t("Film brief", "Tóm tắt phim"),
    script: t("Script for this render", "Kịch bản cho bản dựng"),
    productionNotes: editableEpisodeDraft ? t("Shot plan", "Kế hoạch cảnh quay") : t("Production notes", "Ghi chú sản xuất"),
  };
  const available = fields.filter((field) => parts?.[field] !== undefined && current[field] !== undefined);
  const editable = (field: DraftField) => edits[field] ?? parts?.[field] ?? reply;
  const proposed = (field: DraftField) => {
    const text = editable(field);
    if (field !== "productionNotes") return text;
    if (stylePlan && !skipStyle) return writeStylePlan(text, stylePlan);
    const previous = readStylePlan(current.productionNotes ?? "");
    return previous.kind === "styled" ? writeStylePlan(text, previous.plan) : text;
  };
  const display = (field: DraftField, text: string) => field === "productionNotes" ? stylePlanDisplayText(text, { main: t("Main style", "Phong cách chính"), continuity: t("Continuity", "Tính nhất quán") }) : text;
  const styleError = !skipStyle && (stylePlan
    ? validateStylePlan(stylePlan, catalog, seconds) ?? (proposed("productionNotes").length > DRAFT_TEXT_LIMIT ? "style-plan-too-long" : null)
    : rawStyle !== undefined ? "style-plan-invalid" : null);
  const styleMessage = useStyleIssue()(styleError || null);
  const changed = (field: DraftField) => {
    const text = proposed(field);
    return current[field] !== undefined && current[field] !== text && text.length <= DRAFT_TEXT_LIMIT && (field !== "productionNotes" || !styleError) && Boolean(text.trim()) && !/[\uD800-\uDFFF]/u.test(text);
  };

  async function apply(fields: DraftField[]) {
    setReview(null);
    const updates: DraftParts = {};
    for (const field of fields) updates[field] = proposed(field);
    const error = await onApply(updates);
    setStatus({
      text: error ?? t(`Applied: ${fields.map((field) => labels[field]).join(", ")}`, `Đã áp dụng: ${fields.map((field) => labels[field]).join(", ")}`),
      error: error !== null,
    });
  }

  function choose(fields: DraftField[]) {
    const updates = fields.filter(changed);
    setStatus(null);
    if (updates.some((field) => current[field])) setReview({ fields: updates, previous: { ...current } });
    else if (updates.length) void apply(updates);
  }

  const stale = review?.fields.some((field) => review.previous[field] !== current[field]);
  return (
    <section className={styles.draftReply} aria-label={editableEpisodeDraft ? t("Suggested script and shot plan", "Kịch bản và kế hoạch cảnh quay đề xuất") : t("Suggested film draft", "Bản nháp phim đề xuất")}>
      {parts ? <>
        {fields.map((field) => parts[field] !== undefined && <div key={field}>
          {editableEpisodeDraft ? <div className="field">
            <label htmlFor={`${id}-${field}`}>{field === "script" ? t("Proposed script", "Kịch bản đề xuất") : t("Proposed shot plan", "Kế hoạch cảnh quay đề xuất")}</label>
            <textarea id={`${id}-${field}`} rows={5} maxLength={DRAFT_TEXT_LIMIT} value={editable(field)} disabled={disabled || review !== null}
              onChange={(event) => setEdits((previous) => ({ ...previous, [field]: event.target.value }))} />
          </div> : <details open>
            <summary><strong>{labels[field]}</strong></summary>
            <pre className="local-film-brief">{parts[field]}</pre>
          </details>}
          {current[field] !== undefined && <button type="button" className="btn-small" disabled={disabled || review !== null || !changed(field)} onClick={() => choose([field])}>
            {t(`Apply ${labels[field].toLowerCase()}`, `Áp dụng ${labels[field].toLowerCase()}`)}
          </button>}
        </div>)}
        {stylePlan && !skipStyle && <DraftStyleEditor plan={stylePlan} catalog={catalog} seconds={seconds}
          disabled={disabled || review !== null} onChange={setStylePlan} />}
        {styleMessage && (!stylePlan || styleError === "style-plan-too-long") && <p role="alert">{styleMessage}</p>}
        {rawStyle !== undefined && <button type="button" className="btn-small" disabled={disabled || review !== null} onClick={() => setSkipStyle(!skipStyle)}>
          {skipStyle ? t("Restore suggested styles", "Khôi phục phong cách đề xuất") : t("Skip suggested styles", "Bỏ qua phong cách đề xuất")}
        </button>}
        {available.length < Object.keys(parts).length && <p className="muted">{t("Some fields are read-only on this connection.", "Một số trường chỉ đọc trên kết nối này.")}</p>}
        {available.length > 1 && <button type="button" className="btn-small btn-primary" disabled={disabled || review !== null || Boolean(styleError) || !available.some(changed)} onClick={() => choose(available)}>
          {editableEpisodeDraft ? t("Apply script & shot plan", "Áp dụng kịch bản và kế hoạch cảnh quay")
            : available.length === Object.keys(parts).length ? t("Apply all", "Áp dụng tất cả") : t("Apply available parts", "Áp dụng các phần có thể sửa")}
        </button>}
        {editableEpisodeDraft && <p className="muted">{t(
          "Applied text goes into this episode’s production draft. Use Save plan to keep the shot plan.",
          "Nội dung áp dụng sẽ vào bản nháp sản xuất của tập. Dùng Lưu kế hoạch để giữ kế hoạch cảnh quay.",
        )}</p>}
      </> : <details open>
        <summary>{t("Read the full reply", "Đọc toàn bộ phản hồi")}</summary>
        <p className="muted">{t("This reply could not be split into draft fields. Copy the parts you want, or use the whole reply below.", "Không thể tách phản hồi thành các phần của bản nháp. Hãy sao chép phần bạn cần hoặc dùng toàn bộ phản hồi bên dưới.")}</p>
        <pre className="local-film-brief">{reply}</pre>
        <div className="action-row">
          <button type="button" className="btn-small" disabled={disabled || reply.length > DRAFT_TEXT_LIMIT || !changed("script")} onClick={() => choose(["script"])}>{t("Use whole reply as script", "Dùng toàn bộ phản hồi làm kịch bản")}</button>
          <button type="button" className="btn-small" disabled={disabled || reply.length > DRAFT_TEXT_LIMIT || !changed("productionNotes")} onClick={() => choose(["productionNotes"])}>{t("Use whole reply as production notes", "Dùng toàn bộ phản hồi làm ghi chú sản xuất")}</button>
        </div>
      </details>}
      {review && <div ref={reviewPanel} className={styles.draftReview} role="group" tabIndex={-1} aria-label={t("Review draft replacements", "Xem lại các phần thay thế")}>
        <p role="status">{stale
          ? t("A field changed during review. Cancel and review it again.", "Một trường đã thay đổi trong lúc xem lại. Hãy hủy và xem lại.")
          : t("Review the current and proposed text before replacing it.", "Xem lại nội dung hiện tại và đề xuất trước khi thay thế.")}</p>
        {review.fields.map((field) => <div key={field}>
          <strong>{labels[field]}</strong>
          <div className={styles.draftComparison}>
            <div>{t("Current", "Hiện tại")}<pre className="local-film-brief">{display(field, review.previous[field] ?? "") || t("Empty", "Trống")}</pre></div>
            <div>{t("Proposed", "Đề xuất")}<pre className="local-film-brief">{display(field, proposed(field))}</pre></div>
          </div>
        </div>)}
        <div className="action-row">
          <button type="button" className="btn-small btn-primary" disabled={disabled || stale || (review.fields.includes("productionNotes") && Boolean(styleError))} onClick={() => void apply(review.fields)}>{t("Confirm changes", "Xác nhận thay đổi")}</button>
          <button type="button" className="btn-small" onClick={() => setReview(null)}>{t("Cancel", "Hủy")}</button>
        </div>
      </div>}
      {status && <p role={status.error ? "alert" : "status"}>{status.text}</p>}
    </section>
  );
}
