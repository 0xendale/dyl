"use client";

import { useEffect, useState } from "react";
import { useUi } from "../../lib/language";

export type WorkspaceTheme = "light" | "dark";
export const THEME_KEY = "dyl.ui-theme.v1";

// A choice this tab could not store (storage blocked, full or not reading back): it applies to this tab only.
const sessionOnly: { light?: WorkspaceTheme | true; dark?: WorkspaceTheme | true } = {};
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

function stored(): WorkspaceTheme | undefined {
  try {
    const value = window.localStorage.getItem(THEME_KEY);
    return value === "dark" || value === "light" ? value : undefined;
  } catch {
    return undefined;
  }
}

// What the shell resolves to: a stored or session choice, else this moment's system scheme.
export function currentTheme(): WorkspaceTheme {
  if (sessionOnly.light) return "light";
  if (sessionOnly.dark) return "dark";
  const pref = stored();
  if (pref) return pref;
  try {
    if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) return "dark";
  } catch {
    // matchMedia unavailable: stay light.
  }
  return "light";
}

// Applies the resolved theme to each `.proto` workspace root; the editor and studio roots are never touched.
export function applyTheme(theme: WorkspaceTheme) {
  if (typeof document === "undefined") return;
  for (const root of document.querySelectorAll<HTMLElement>(".proto")) {
    root.dataset.workspaceTheme = theme;
  }
}

export const themeSaved = () => !sessionOnly.light && !sessionOnly.dark;

// Stores a day/night choice and reads it back; the latest choice wins. On failure the choice still applies in this
// tab (session-only), reported as unsaved by the control.
export function setThemeChoice(choice: WorkspaceTheme): boolean {
  try {
    window.localStorage.setItem(THEME_KEY, choice);
    if (window.localStorage.getItem(THEME_KEY) !== choice) throw new Error("readback");
    delete sessionOnly.light;
    delete sessionOnly.dark;
  } catch {
    // Latest selection wins: undo any previous session-only choice before recording this one.
    delete sessionOnly.light;
    delete sessionOnly.dark;
    sessionOnly[choice] = true;
  }
  const now = currentTheme();
  applyTheme(now);
  notify();
  return themeSaved();
}

// The workspace shell's day/night control. With no stored choice it follows the system scheme (and keeps following
// it if the system changes); an explicit Light/Dark click stores one non-sensitive UI preference. Nothing outside
// the workspace shell is themed.
export function ThemeToggle() {
  const { t } = useUi();
  const [theme, setTheme] = useState<WorkspaceTheme>("light");

  useEffect(() => {
    const react = () => {
      const now = currentTheme();
      setTheme(now);
      applyTheme(now);
    };
    react();
    listeners.add(react);
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onSystem = () => {
      if (!stored() && !sessionOnly.light && !sessionOnly.dark) react();
    };
    media?.addEventListener?.("change", onSystem);
    return () => {
      listeners.delete(react);
      media?.removeEventListener?.("change", onSystem);
      // The shell keeps the last applied theme until this page reloads: resetting other views is not ours to do.
    };
  }, []);

  const choose = (next: WorkspaceTheme) => setThemeChoice(next);

  return (
    <div className="theme-toggle" role="group" aria-label={t("Day–night theme", "Sáng–tối")}>
      <button type="button" aria-pressed={theme === "light"} title={t("Light (day)", "Sáng (ban ngày)")} onClick={() => choose("light")}>
        <SunMark />
        <span>{t("Light", "Sáng")}</span>
      </button>
      <button type="button" aria-pressed={theme === "dark"} title={t("Dark (night)", "Tối (ban đêm)")} onClick={() => choose("dark")}>
        <MoonMark />
        <span>{t("Dark", "Tối")}</span>
      </button>
      {!themeSaved() && (
        <strong role="status" className="theme-unsaved">
          {t("tab only", "chỉ thẻ này")}
        </strong>
      )}
    </div>
  );
}

function SunMark() {
  return (
    <svg viewBox="0 0 20 20" width={15} height={15} fill="none" stroke="currentColor" strokeWidth={1.35} aria-hidden="true">
      <circle cx={10} cy={10} r={3.6} />
      <path d="M10 2v2.1M10 15.9V18M18 10h-2.1M4.1 10H2M15.7 4.3l-1.5 1.5M5.8 14.2l-1.5 1.5M15.7 15.7l-1.5-1.5M5.8 5.8L4.3 4.3" />
    </svg>
  );
}
function MoonMark() {
  return (
    <svg viewBox="0 0 20 20" width={15} height={15} fill="none" stroke="currentColor" strokeWidth={1.35} aria-hidden="true">
      <path d="M16.3 12.2A6.8 6.8 0 0 1 7.8 3.7a6.8 6.8 0 1 0 8.5 8.5Z" />
    </svg>
  );
}

// The header's compact day-night control (mobile widths): one button whose accessible name carries the current
// state; pressing it switches to the other scheme and stores exactly like the full control.
export function ThemeToggleCompact() {
  const { t } = useUi();
  const [theme, setTheme] = useState<WorkspaceTheme>("light");
  useEffect(() => {
    const react = () => {
      const now = currentTheme();
      setTheme(now);
      applyTheme(now);
    };
    react();
    listeners.add(react);
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onSystem = () => {
      if (!stored() && !sessionOnly.light && !sessionOnly.dark) react();
    };
    media?.addEventListener?.("change", onSystem);
    return () => {
      listeners.delete(react);
      media?.removeEventListener?.("change", onSystem);
    };
  }, []);
  const next = theme === "light" ? "dark" : "light";
  return (
    <div className="theme-toggle theme-toggle-compact" role="group" aria-label={t("Day–night theme", "Sáng–tối")}>
      <button
        type="button"
        onClick={() => setThemeChoice(next)}
        aria-label={theme === "light" ? t("Day–night theme: light (switch to dark)", "Sáng–tối: đang sáng (chuyển sang tối)") : t("Day–night theme: dark (switch to light)", "Sáng–tối: đang tối (chuyển sang sáng)")}
      >
        {theme === "light" ? <SunMark /> : <MoonMark />}
        <span>{theme === "light" ? t("Light", "Sáng") : t("Dark", "Tối")}</span>
      </button>
      {!themeSaved() && (
        <strong role="status" className="theme-unsaved">
          {t("tab only", "chỉ thẻ này")}
        </strong>
      )}
    </div>
  );
}
