import { useSyncExternalStore } from "react";

// The app's two supported languages (issue #60), for the app's own words: labels, help, errors, date and number
// formatting. Stories are never translated. The choice lives in this browser's localStorage.
export type Language = "en" | "vi";
export const LANGUAGES: readonly Language[] = ["en", "vi"];
export const isLanguage = (v: unknown): v is Language => v === "en" || v === "vi";

// A message the app wrote in both languages, kept as data so it follows a later UI switch.
export type Text = { readonly en: string; readonly vi: string };
export const tx = (en: string, vi: string): Text => ({ en, vi });
export const LOCALE: Record<Language, string> = { en: "en-US", vi: "vi-VN" };
// Each language named in itself, so a reader of either can find their own in the list.
export const LANGUAGE_NAME: Record<Language, string> = { en: "English", vi: "Tiếng Việt" };

export type Preference = "ui";
export const PREFERENCE_KEY: Record<Preference, string> = { ui: "dyl.ui-language.v1" };

// A choice this tab could not store (storage blocked, full or not reading back): it applies to this tab only.
const sessionOnly: Partial<Record<Preference, Language>> = {};
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

function stored(pref: Preference): Language | undefined {
  try {
    const value = window.localStorage.getItem(PREFERENCE_KEY[pref]);
    return isLanguage(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

// Missing, unsupported or unreadable means English. An unsupported stored value is left as it is, not erased.
export function readPreference(pref: Preference): Language {
  if (typeof window === "undefined") return "en";
  return sessionOnly[pref] ?? stored(pref) ?? "en";
}
export const preferenceSaved = (pref: Preference) => sessionOnly[pref] === undefined;

// Stores a choice and reads it back. On failure the choice still applies in this tab, reported as not saved.
export function setPreference(pref: Preference, value: Language): boolean {
  try {
    window.localStorage.setItem(PREFERENCE_KEY[pref], value);
    if (window.localStorage.getItem(PREFERENCE_KEY[pref]) !== value) throw new Error("readback");
    delete sessionOnly[pref];
  } catch {
    sessionOnly[pref] = value;
  }
  emit();
  return preferenceSaved(pref);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another tab's change arrives as a storage event; a tab coming back re-reads in case one was missed.
  const onStorage = (event: StorageEvent) => {
    const pref = (Object.keys(PREFERENCE_KEY) as Preference[]).find((p) => PREFERENCE_KEY[p] === event.key);
    if (event.key !== null && pref === undefined) return;
    // A value another tab managed to store supersedes this tab's unsaved one.
    if (pref && isLanguage(event.newValue)) delete sessionOnly[pref];
    listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener("focus", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("focus", listener);
    document.removeEventListener("visibilitychange", listener);
  };
}

// The server and the first hydration always render English, so the markup never depends on this browser; a saved
// Vietnamese choice applies right after (the page may show English for a moment).
export function usePreference(pref: Preference): { readonly value: Language; readonly saved: boolean } {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => `${readPreference(pref)}:${preferenceSaved(pref)}`,
    () => "en:true",
  );
  const [value, saved] = snapshot.split(":");
  return { value: value as Language, saved: saved === "true" };
}

export type Translate = {
  (en: string, vi: string): string;
  (text: Text): string;
};
export function translator(lang: Language): Translate {
  return ((a: string | Text, b?: string) => (typeof a === "string" ? (lang === "en" ? a : b!) : a[lang])) as Translate;
}

// The UI language and its helpers. `t("English", "Tiếng Việt")` keeps both wordings side by side in the component.
export function useUi() {
  const { value: lang } = usePreference("ui");
  return { lang, locale: LOCALE[lang], t: translator(lang) };
}
