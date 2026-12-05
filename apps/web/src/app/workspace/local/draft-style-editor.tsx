"use client";

import { useId, useState } from "react";
import { useUi } from "../../../lib/language";
import { validateStylePlan, type StyleEntry, type StylePlan } from "../../../lib/style-plan.mjs";
import styles from "./video-jobs.module.css";

export function useStyleIssue() {
  const { t } = useUi();
  const messages: Record<string, string> = {
    "style-plan-unknown": t("A style ID is missing from the current catalog. Choose a listed style.", "Một mã phong cách không có trong danh mục hiện tại. Hãy chọn phong cách trong danh mục."),
    "style-plan-timing": t("The styled sections must cover the selected duration. Update the timed plan or restore its original duration.", "Các đoạn có phong cách phải phủ hết thời lượng. Hãy cập nhật kế hoạch hoặc khôi phục thời lượng gốc."),
    "style-plan-rationale": t("Explain the main choice and each override. Add shared continuity for a mixed-style plan.", "Giải thích phong cách chính và từng thay đổi. Thêm quy tắc nhất quán cho kế hoạch nhiều phong cách."),
    "style-plan-invalid": t("The style plan could not be read. Restore it or replace it with a valid draft.", "Không đọc được kế hoạch phong cách. Hãy khôi phục hoặc thay bằng bản nháp hợp lệ."),
    "style-plan-mixed": t("Mixed styles are saved in the plan. Rendering multiple styles in one video is not supported yet. Set every section to inherit the main style to render.", "Đã giữ các phong cách trong kế hoạch. Chưa hỗ trợ dựng nhiều phong cách trong một video. Hãy cho mọi đoạn dùng phong cách chính để dựng."),
    "style-plan-planning-only": t("This Kaomei style is for planning only. No local renderer is connected for it.", "Phong cách Kaomei này chỉ dùng để lập kế hoạch. Chưa có trình dựng cục bộ cho phong cách này."),
    "style-plan-runtime": t("The selected style’s runtime is unavailable.", "Môi trường dựng cho phong cách đã chọn chưa khả dụng."),
    "style-plan-format": t("Kaomei B1 renders only English portrait (9:16), 10–60 seconds.", "Kaomei B1 chỉ dựng tiếng Anh, khung dọc 9:16, từ 10 đến 60 giây."),
    "style-plan-selection": t("The active engine does not match the saved main style. Choose a compatible engine and style before rendering.", "Công cụ dựng không khớp phong cách chính đã lưu. Hãy chọn công cụ và phong cách tương thích."),
    "style-plan-too-long": t("The combined notes and style plan are too long to save. Shorten the notes.", "Ghi chú và kế hoạch phong cách quá dài để lưu. Hãy rút gọn ghi chú."),
    "style-plan-unsaved": t("Save the episode’s style decisions before preparing a render.", "Hãy lưu lựa chọn phong cách của tập trước khi chuẩn bị dựng."),
  };
  return (issue: string | null) => issue ? messages[issue] : null;
}

function StyleOptions({ catalog, value }: { readonly catalog: readonly StyleEntry[]; readonly value: string }) {
  const { t } = useUi();
  return <>
    {value && !catalog.some((entry) => entry.id === value) && <option value={value}>{value} · {t("Unavailable in catalog", "Không có trong danh mục")}</option>}
    {(["Lemo", "Kaomei"] as const).map((collection) => (
      <optgroup key={collection} label={collection === "Lemo" ? "Lemo-Opuscar" : "Kaomei B1–B9"}>
        {catalog.filter((entry) => entry.collection === collection).map((entry) => (
          <option key={entry.id} value={entry.id}>{entry.collection === "Kaomei" ? `${entry.id} · ` : ""}{entry.name}</option>
        ))}
      </optgroup>
    ))}
  </>;
}

function StyleFacts({ entry }: { readonly entry: StyleEntry }) {
  const { t } = useUi();
  const usable = entry.targets.filter((target) => !target.unavailable);
  const format = entry.id === "B1" ? t("9:16 · English · 10–60s", "9:16 · Tiếng Anh · 10–60 giây")
    : entry.collection === "Kaomei" ? t("9:16 or 16:9 planning", "Lập kế hoạch 9:16 hoặc 16:9") : "9:16 · 16:9";
  const status = entry.id === "B1" && !usable.length ? t("Planning only · local runtime unavailable", "Chỉ lập kế hoạch · môi trường dựng cục bộ chưa khả dụng")
    : !entry.targets.length ? t("Planning only", "Chỉ lập kế hoạch")
    : !usable.length ? t("Runtime unavailable", "Môi trường dựng chưa khả dụng")
      : entry.id === "B1" ? t("Local runtime ready · requires authored B1 assets and preview approval", "Môi trường cục bộ sẵn sàng · cần tư liệu B1 và phê duyệt bản dựng thử")
        : t("Offered by the installed Lemo engine", "Có trong công cụ Lemo đã cài");
  const requirements = [...new Set(usable.map((target) => target.needs).filter(Boolean))];
  return <>
    <strong>{entry.name}</strong>
    <span>{entry.line}</span>
    <span>{t("Good for", "Hợp với")} · {entry.uses?.length ? entry.uses.join(", ") : t("See the installed style reference", "Xem tư liệu phong cách đã cài")}</span>
    <span>{format} · {status}{requirements.length ? ` · ${t("Requires", "Cần")} ${requirements.join(", ")}` : ""}</span>
    {entry.link ? <a href={entry.link} target="_blank" rel="noreferrer">{t("Style reference", "Tư liệu phong cách")} ↗</a>
      : <span>{t("Installed reference", "Tư liệu đã cài")} · {entry.id}</span>}
  </>;
}

export function DraftStyleCatalog({ catalog, value, onChange, preference = false, disabled = false }: {
  readonly catalog: readonly StyleEntry[];
  readonly value: string;
  readonly onChange: (id: string) => void;
  readonly preference?: boolean;
  readonly disabled?: boolean;
}) {
  const { t } = useUi();
  const id = useId();
  const [look, setLook] = useState<string | null>(null);
  const [collection, setCollection] = useState<StyleEntry["collection"]>("Kaomei");
  const [query, setQuery] = useState("");
  const current = catalog.find((entry) => entry.id === value);
  const name = t("Browse style references", "Xem tư liệu phong cách");
  const described = catalog.find((entry) => entry.id === look) ?? current;
  const visible = catalog.filter((entry) => entry.collection === collection && `${entry.id} ${entry.name}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <div className={styles.draftStyleCatalog}>
    <div className="field">
      <label htmlFor={`${id}-main`}>{preference ? t("Style preference for this draft (optional)", "Phong cách ưu tiên cho bản nháp (không bắt buộc)") : t("Main style", "Phong cách chính")}</label>
      <select id={`${id}-main`} value={value} disabled={disabled} onChange={(event) => { setLook(null); onChange(event.target.value); }}>
        {preference && <option value="">{t("Let the agent recommend", "Để trợ lý đề xuất")}</option>}
        <StyleOptions catalog={catalog} value={value} />
      </select>
    </div>
    {current && <div className={styles.draftStyleFacts}><StyleFacts entry={current} /></div>}
    <details>
      <summary>{name}</summary>
      <div className="field">
        <label htmlFor={`${id}-collection`}>{t("Style collection", "Bộ phong cách")}</label>
        <select id={`${id}-collection`} value={collection} onChange={(event) => {
          setCollection(event.target.value === "Lemo" ? "Lemo" : "Kaomei"); setLook(null); setQuery("");
        }}>
          <option value="Kaomei">Kaomei B1–B9</option>
          <option value="Lemo">Lemo-Opuscar</option>
        </select>
      </div>
      {collection === "Lemo" && <div className="field">
        <label htmlFor={`${id}-query`}>{t("Find an installed style", "Tìm phong cách đã cài")}</label>
        <input id={`${id}-query`} value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>}
      <div className={styles.draftStyleChips} onPointerLeave={() => setLook(null)}>
        {visible.slice(0, 9).map((entry) => (
          <button key={entry.id} type="button" className="btn-small" aria-pressed={entry.id === value}
            aria-controls={`${id}-facts`} disabled={disabled} onPointerEnter={() => setLook(entry.id)} onFocus={() => setLook(entry.id)}
            onClick={() => { setLook(entry.id); onChange(entry.id); }}>{entry.collection === "Kaomei" ? `${entry.id} · ` : ""}{entry.name}</button>
        ))}
      </div>
      {visible.length > 9 && <p className="muted">{t("Search for more installed styles.", "Tìm để xem thêm phong cách đã cài.")}</p>}
      {visible.length === 0 && <p className="muted">{t("No matching installed styles.", "Không có phong cách đã cài phù hợp.")}</p>}
      <div id={`${id}-facts`} className={styles.draftStyleFacts} aria-live="polite">
        {described ? <StyleFacts entry={described} /> : t("Hover, focus or select a style for details.", "Di chuột, đặt tiêu điểm hoặc chọn phong cách để xem chi tiết.")}
      </div>
    </details>
  </div>;
}

export function DraftStyleEditor({ plan, catalog, seconds, disabled, onChange }: {
  readonly plan: StylePlan;
  readonly catalog: readonly StyleEntry[];
  readonly seconds: number;
  readonly disabled: boolean;
  readonly onChange: (plan: StylePlan) => void;
}) {
  const { t } = useUi();
  const id = useId();
  const current = catalog.find((entry) => entry.id === plan.main);
  const issue = useStyleIssue()(validateStylePlan(plan, catalog, seconds));
  const edit = (index: number, change: Partial<StylePlan["sections"][number]>) => onChange({
    ...plan, sections: plan.sections.map((row, i) => i === index ? { ...row, ...change } : row),
  });
  return <fieldset className={styles.draftStyle} disabled={disabled}>
    <legend>{t("Style decisions", "Lựa chọn phong cách")}</legend>
    <DraftStyleCatalog catalog={catalog} value={plan.main} onChange={(main) => onChange({ ...plan, main })} />
    <div className="field">
      <label htmlFor={`${id}-rationale`}>{t("Main style rationale", "Lý do chọn phong cách chính")}</label>
      <textarea id={`${id}-rationale`} rows={2} maxLength={420} value={plan.rationale} onChange={(event) => onChange({ ...plan, rationale: event.target.value })} />
    </div>
    <ol>
      {plan.sections.map((row, i) => (
        <li key={row.start}>
          <span>{row.start}–{row.end}s · {row.beat}</span>
          <div className="field">
            <label htmlFor={`${id}-section-${i}`}>{t(`Section ${i + 1} style`, `Phong cách đoạn ${i + 1}`)}</label>
            <select className={styles.draftStyleChip} id={`${id}-section-${i}`} value={row.style ?? ""} onChange={(event) => edit(i, { style: event.target.value || undefined, reason: "" })}>
              <option value="">{t("Inherit main style", "Dùng phong cách chính")} · {current?.name ?? plan.main}</option>
              <StyleOptions catalog={catalog} value={row.style ?? ""} />
            </select>
          </div>
          {row.style && row.style !== plan.main && <div className="field">
            <label htmlFor={`${id}-reason-${i}`}>{t(`Why section ${i + 1} changes style`, `Lý do đoạn ${i + 1} đổi phong cách`)}</label>
            <input id={`${id}-reason-${i}`} maxLength={320} value={row.reason ?? ""} onChange={(event) => edit(i, { reason: event.target.value })} />
          </div>}
        </li>
      ))}
    </ol>
    <div className="field">
      <label htmlFor={`${id}-continuity`}>{t("Shared character, palette, captions and one voice", "Nhân vật, bảng màu, phụ đề và một giọng chung")}</label>
      <textarea id={`${id}-continuity`} rows={2} maxLength={640} value={plan.continuity} onChange={(event) => onChange({ ...plan, continuity: event.target.value })} />
    </div>
    {issue && <p role="status">{issue}</p>}
  </fieldset>;
}
