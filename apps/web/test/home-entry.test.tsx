// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import HomePage from "../src/app/page";
import { LocalFilms } from "../src/app/workspace/local/local-films";
import { StudioSetup } from "../src/app/workspace/local/connect-setup";
import { DEFAULT_FOLDERS, setupCommands, shellPath } from "../src/lib/film-companion";
import { PREFERENCE_KEY } from "../src/lib/language";
import { withLanguagePreferences } from "./ui-language";

// The app opens directly into film setup.
withLanguagePreferences("en");
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("entry", () => {
  it.each([["48747", "http://127.0.0.1:48747"], ["https://example.com", "http://127.0.0.1:47617"]])(
    "uses only a loopback port hint from the launch URL (%s)",
    (port, expected) => {
      const before = window.location.href;
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      try {
        window.history.replaceState(null, "", `/?companionPort=${encodeURIComponent(port)}`);
        render(<LocalFilms />);
        const address = document.querySelector<HTMLInputElement>('input[id$="-endpoint"]');
        expect(address?.value).toBe(expected);
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        window.history.replaceState(null, "", before);
      }
    },
  );

  it("opens the workspace at /, with no competing choices", async () => {
    render(<HomePage />);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Local film workspace" })).toBeTruthy());
    expect(screen.getByText(/Run pnpm studio in the project folder/)).toBeTruthy();
    expect(document.querySelector("a.link-button.primary")).toBeNull();
    expect(document.querySelector(".proto-nav")).toBeNull();
  });

});

describe("setup guidance", () => {
  it("reports the installed studio and hides setup commands when both checks pass", () => {
    render(<StudioSetup studio={{ lemoInstalled: true, claudeReady: true }} providers={["claude"]} claudeEnabled codexEnabled={false} commands={setupCommands(DEFAULT_FOLDERS, window.location.origin)} />);
    expect(screen.getByText("The companion found Claude Code.")).toBeTruthy();
    expect(screen.getByText("The companion found the Lemo skill, guides and styles.")).toBeTruthy();
    expect(screen.getByText(/Claude rendering is enabled/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy: install the Lemo skill" })).toBeNull();
  });

  it("tells the film folder from the Codex sign-in folder and shows no bare placeholders", () => {
    render(<LocalFilms />);
    const setup = document.querySelector(".setup-steps")!;
    expect(setup.textContent).toContain("Run this from the project folder.");
    expect(setup.textContent).toContain("not film content; keep it separate");
    expect(setup.textContent).not.toMatch(/<workspace>|<home>/);
    expect(setup.textContent).toContain("pnpm studio ~/dyl-films");
    expect(setup.textContent).toContain(`pnpm film:companion ~/dyl-films --codex-home ~/dyl-codex-signin --origin ${window.location.origin}`);
  });

  it("offers one launcher and keeps manual connection modes collapsed", () => {
    render(<LocalFilms />);
    const o = window.location.origin;
    const setup = document.querySelector(".setup-steps")!;
    expect(screen.getByRole("button", { name: "Copy: start the studio and companion" })).toBeTruthy();
    expect(setup.textContent).toContain("pnpm studio ~/dyl-films");
    // the other ways to start stay closed until chosen, and keep the exact existing commands
    const other = document.querySelector(".setup-steps details.setup-first") as HTMLDetailsElement;
    expect(other.open).toBe(false);
    expect([...other.querySelectorAll("code")].map((c) => c.textContent)).toEqual([
      "pnpm film init ~/dyl-films",
      `pnpm film:companion ~/dyl-films --no-auto-providers --origin ${o}`,
      "pnpm film:codex-home prepare ~/dyl-codex-signin",
      "CODEX_HOME=~/dyl-codex-signin codex login",
      `pnpm film:companion ~/dyl-films --codex-home ~/dyl-codex-signin --origin ${o}`,
    ]);
  });

  it("says the local path in Vietnamese", () => {
    window.localStorage.setItem(PREFERENCE_KEY.ui, "vi");
    render(<LocalFilms />);
    const setup = document.querySelector(".setup-steps")!;
    expect(setup.textContent).toContain("pnpm studio ~/dyl-films");
    expect(setup.textContent).toContain("dán mã kết nối");
    expect(setup.textContent).toContain("Chỉ lưu phim");
    expect(screen.getByRole("button", { name: "Sao chép: chạy trình đồng hành không trò chuyện" })).toBeTruthy();
  });

  it("copies a command, and other folders only change the commands on screen", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    render(<LocalFilms />);
    fireEvent.change(screen.getAllByLabelText("Film folder")[0]!, { target: { value: "~/My Films" } });
    fireEvent.click(screen.getByRole("button", { name: "Copy: start the studio and companion" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("pnpm studio ~/'My Films'"));
    await waitFor(() => expect(screen.getByText("Copied")).toBeTruthy());
    expect(fetched).not.toHaveBeenCalled();
    expect(Object.keys(window.localStorage).some((k) => window.localStorage.getItem(k)?.includes("My Films"))).toBe(false);
  });

  it("quotes folders so a pasted command cannot be split or run anything else", () => {
    expect(shellPath("/tmp/a b")).toBe("'/tmp/a b'");
    expect(shellPath("~/x'; rm -rf y")).toBe(`~/'x'\\''; rm -rf y'`);
    expect(shellPath("$(whoami)")).toBe("'$(whoami)'");
    expect(setupCommands({ film: " ", signIn: "" }, "http://o").init).toBe(`pnpm film init ${DEFAULT_FOLDERS.film}`);
  });
});
