import { afterEach, beforeEach } from "vitest";
import { PREFERENCE_KEY, type Language } from "../src/lib/language";

// Sets this browser's interface language for every test in the file. Suites written before English became the
// default run in Vietnamese, so they stay the regression coverage of the Vietnamese interface.
export function withLanguagePreferences(ui: Language) {
  beforeEach(() => window.localStorage.setItem(PREFERENCE_KEY.ui, ui));
  afterEach(() => window.localStorage.clear());
}
