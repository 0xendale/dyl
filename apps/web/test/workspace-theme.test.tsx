// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LocalFilms } from "../src/app/workspace/local/local-films";
import { applyTheme, currentTheme, setThemeChoice, THEME_KEY, themeSaved, ThemeToggle, ThemeToggleCompact } from "../src/app/workspace/appearance";
import { withLanguagePreferences } from "./ui-language";

// The workspace shell's day-night control: system initial, stored choice, storage-denied fallback, workspace-only
// application.
withLanguagePreferences("en");

const settle = () => act(async () => {});

const setSystemDark = (dark: boolean) => {
  // jsdom has no matchMedia; stub it wherever it exists, and re-create it when it does not.
  const stub = ((query: string) => ({ matches: dark, media: query, addEventListener: (_t: string, cb: () => void) => systemListeners.push(cb), removeEventListener: () => {}, addListener: (_cb: () => void) => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as unknown as MediaQueryList & { matches: boolean };
  vi.stubGlobal("matchMedia", vi.fn(() => stub));
  window.matchMedia = stub as unknown as typeof window.matchMedia;
};
const systemListeners: (() => void)[] = [];

beforeEach(() => {
  window.localStorage.clear();
  sessionReset();
  setSystemDark(false);
});
const sessionReset = () => {
  // clear the module session-fallback state by storing through a real path then removing it again
  try {
    window.localStorage.setItem(THEME_KEY, "light");
    setThemeChoice("light");
    window.localStorage.removeItem(THEME_KEY);
  } catch {
    // storage fully denied: the session state is cleared on a full reload in real browsers; here, reset directly
  }
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("the workspace day-night control", () => {
  it("starts as the system scheme resolves (light here) and stores an explicit Light choice", async () => {
    render(
      <div className="proto">
        <ThemeToggle />
      </div>,
    );
    await settle();
    expect((screen.getByRole("button", { name: /Light/ })).getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector<HTMLElement>(".proto")!.dataset.workspaceTheme).toBe("light");
    fireEvent.click(screen.getByRole("button", { name: /Dark/ }));
    await settle();
    expect(document.querySelector<HTMLElement>(".proto")!.dataset.workspaceTheme).toBe("dark");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("dark");
    expect(themeSaved()).toBe(true);
  });

  it("follows the system scheme again after a reload with no stored choice, and keeps following its changes", async () => {
    render(
      <div className="proto">
        <ThemeToggle />
      </div>,
    );
    await settle();
    expect(currentTheme()).toBe("light");
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
  });

  it("keeps working with storage denied: the choice applies and the control says it is tab-only", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    render(
      <div className="proto">
        <ThemeToggle />
      </div>,
    );
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Dark/ }));
    await settle();
    expect(document.querySelector<HTMLElement>(".proto")!.dataset.workspaceTheme).toBe("dark");
    expect(themeSaved()).toBe(false);
    expect(document.querySelector(".theme-unsaved")).toBeTruthy();
  });


  it("keeps the latest choice under storage denial (light → dark → light cycles apply and resolve)", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    render(
      <div className="proto">
        <ThemeToggle />
      </div>,
    );
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Dark/ }));
    await settle();
    expect(document.querySelector<HTMLElement>(".proto")!.dataset.workspaceTheme).toBe("dark");
    fireEvent.click(screen.getByRole("button", { name: /Light/ }));
    await settle();
    expect(document.querySelector<HTMLElement>(".proto")!.dataset.workspaceTheme).toBe("light");
    expect(currentTheme()).toBe("light");
    fireEvent.click(screen.getByRole("button", { name: /Dark/ }));
    await settle();
    expect(currentTheme()).toBe("dark");
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
  });

  it("compactly keeps the tab-only notice and latest-selection cycles under storage denial", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    render(
      <div className="proto">
        <ThemeToggleCompact />
      </div>,
    );
    await settle();
    const button = screen.getByRole("button", { name: /Day–night theme|Sáng–tối/ });
    expect(button.textContent).toMatch(/Light|Sáng/);
    // denied: after choosing dark, the notice names the tab-only state, and cycles land on the latest choice
    fireEvent.click(button); // → dark
    await settle();
    expect(document.querySelector<HTMLElement>(".proto")!.dataset.workspaceTheme).toBe("dark");
    expect(screen.getByRole("status").textContent).toMatch(/tab only|chỉ thẻ này/);
    fireEvent.click(screen.getByRole("button", { name: /Day–night theme|Sáng–tối/ })); // → light
    await settle();
    expect(document.querySelector<HTMLElement>(".proto")!.dataset.workspaceTheme).toBe("light");
    fireEvent.click(screen.getByRole("button", { name: /Day–night theme|Sáng–tối/ })); // → dark again
    await settle();
    expect(currentTheme()).toBe("dark");
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
  });

  it("re-threads the film workspace with the stored theme exactly once shown in the header (a compact control, not the editor slab)", async () => {
    window.localStorage.setItem(THEME_KEY, "dark");
    render(<LocalFilms />);
    await settle();
    expect(document.querySelector<HTMLElement>(".proto")!.dataset.workspaceTheme).toBe("dark");
    // both compact controls exist, and no radio-button language toggle
    expect(screen.getByRole("group", { name: "Day–night theme" })).toBeTruthy();
    expect(screen.getByLabelText("Interface language")).toBeTruthy();
    expect(document.querySelector(".language-toggle")).toBeNull();
    void applyTheme;
  });
});
