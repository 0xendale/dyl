"use client";

import { useEffect } from "react";
import { LANGUAGES, LANGUAGE_NAME, setPreference, usePreference, useUi, type Language } from "../lib/language";

const TITLE = { en: "Draw Your Life — Film studio", vi: "Draw Your Life — Xưởng phim" };
const DESCRIPTION = {
  en: "Plan your story and make it into an animated film, right on your own computer.",
  vi: "Lên kế hoạch cho câu chuyện của bạn và làm thành phim hoạt hình, ngay trên máy của bạn.",
};

// Keeps the document's language, title and description in the UI language. The server renders English (see layout).
export function DocumentLanguage() {
  const { lang } = useUi();
  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = TITLE[lang];
    document.querySelector('meta[name="description"]')?.setAttribute("content", DESCRIPTION[lang]);
  }, [lang]);
  return null;
}

// A loading line for a browser-only page, in the UI language.
export function Loading({ en, vi, testId }: { readonly en: string; readonly vi: string; readonly testId?: string }) {
  const { t } = useUi();
  return (
    <p aria-live="polite" className="loading" data-testid={testId}>
      {t(en, vi)}
    </p>
  );
}

// A globe mark for the compact workspace header control; presentation only.
export function GlobeMark({ className }: { readonly className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.4} aria-hidden="true">
      <circle cx={10} cy={10} r={7.3} />
      <path d="M2.7 10h14.6M10 2.7c2.6 2 2.6 12.6 0 14.6M10 2.7c-2.6 2-2.6 12.6 0 14.6" />
    </svg>
  );
}

// The interface language as one compact, self-named control for thin workbench headers: a globe mark and the
// browser's native select (keyboard and target-size behaviour included by the platform). A choice this browser refuses to keep still applies to this tab.
// The full hint lives in the workspace's own expandable facts, so nothing is hover-only.
export function LanguageCompact({ hintId }: { readonly hintId?: string }) {
  const { t } = useUi();
  const { value, saved } = usePreference("ui");
  return (
    <span className="language-compact">
      <GlobeMark />
      <select
        aria-label={t("Interface language", "Ngôn ngữ giao diện")}
        aria-describedby={hintId}
        value={value}
        onChange={(event) => setPreference("ui", event.target.value as Language)}
      >
        {LANGUAGES.map((l) => (
          <option key={l} value={l} lang={l}>
            {LANGUAGE_NAME[l]}
          </option>
        ))}
      </select>
      {!saved && (
        <strong role="status" className="language-compact-unsaved">
          {t("tab only", "chỉ thẻ này")}
        </strong>
      )}
    </span>
  );
}
