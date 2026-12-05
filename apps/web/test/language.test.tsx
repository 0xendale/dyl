// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PREFERENCE_KEY, preferenceSaved, readPreference, setPreference } from "../src/lib/language";
import { DocumentLanguage, LanguageCompact } from "../src/app/language-settings";

// English-first interface, Vietnamese selectable, kept in this browser only.

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // A choice a test left as session-only is cleared by storing one successfully.
  if (!preferenceSaved("ui")) setPreference("ui", "en");
  window.localStorage.clear();
});

describe("interface language", () => {
  it("falls back to English when absent or unsupported, without erasing what is stored", () => {
    expect(readPreference("ui")).toBe("en");
    window.localStorage.setItem(PREFERENCE_KEY.ui, "fr");
    expect(readPreference("ui")).toBe("en");
    expect(window.localStorage.getItem(PREFERENCE_KEY.ui)).toBe("fr");
  });

  it("switches the interface, the document language and the title, and follows another tab", () => {
    render(
      <>
        <DocumentLanguage />
        <LanguageCompact />
      </>,
    );
    expect(document.documentElement.lang).toBe("en");
    fireEvent.change(screen.getByLabelText("Interface language"), { target: { value: "vi" } });
    expect(screen.getByLabelText("Ngôn ngữ giao diện")).toBeTruthy();
    expect(document.documentElement.lang).toBe("vi");
    expect(document.title).toBe("Draw Your Life — Xưởng phim");
    expect(window.localStorage.getItem(PREFERENCE_KEY.ui)).toBe("vi");

    // Another tab stores English: this one follows through the storage event.
    window.localStorage.setItem(PREFERENCE_KEY.ui, "en");
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: PREFERENCE_KEY.ui, newValue: "en" })));
    expect(screen.getByLabelText("Interface language")).toBeTruthy();
    expect(document.documentElement.lang).toBe("en");
  });

  it("says when the browser refuses to store the choice, and still applies it to this tab only", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    render(<LanguageCompact />);
    fireEvent.change(screen.getByLabelText("Interface language"), { target: { value: "vi" } });
    expect(screen.getByLabelText("Ngôn ngữ giao diện")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("chỉ thẻ này");
    expect(window.localStorage.getItem(PREFERENCE_KEY.ui)).toBeNull();
  });
});
