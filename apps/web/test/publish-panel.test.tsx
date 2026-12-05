// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PublishPanel } from "../src/app/workspace/local/publish-panel";
import type { VideoJob } from "../src/lib/film-companion";
import { withLanguagePreferences } from "./ui-language";

withLanguagePreferences("en");
const conn = { endpoint: "http://127.0.0.1:47617", code: "abcde-fghij-kmnpq-rstuv", providers: ["claude"] as const };
const job: VideoJob = {
  id: "j1", filmId: "f1", engine: "fake", style: "paper", styleName: "Paper film",
  seconds: 30, aspect: "9:16", status: "done", outcome: null, startedAt: "", endedAt: "", video: true, poster: false, log: [],
};
const platform = { title: "One Little Kite", caption: "A paper kite catches a gust.", hashtags: ["#PaperKite"] };
const kit = {
  version: 1, tiktok: platform, reels: platform, shorts: { ...platform, title: "A".repeat(101) }, aiLabel: "Review disclosure.",
  cover: { frameSeconds: 0, text: "One Last Gust", reason: "A clear silhouette." },
};
const showPanel = (text: string | null) => {
  const fetch = vi.fn(async () => Response.json({ companion: "dyl-film-companion", text }));
  vi.stubGlobal("fetch", fetch);
  render(<PublishPanel conn={conn} filmId="f1" job={job} />);
  expect(fetch).not.toHaveBeenCalled();
  const details = screen.getByText("Publish").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  return fetch;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("switches platform fields, warns at the actual length and copies the exact paste text", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const old = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    showPanel("\`\`\`dyl-publishing-kit\n" + JSON.stringify(kit) + "\n\`\`\`");
    const tab = await screen.findByRole("tab", { name: "YouTube Shorts" });
    fireEvent.click(tab);
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Over by 1.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy Description with hashtags" }));
    expect(writeText).toHaveBeenCalledWith("A paper kite catches a gust.\n\n#PaperKite");
    expect(await screen.findByText("Copied Description with hashtags.")).toBeTruthy();
    expect(screen.getByText("One Last Gust")).toBeTruthy();
  } finally {
    if (old) Object.defineProperty(navigator, "clipboard", old);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("renders legacy markdown literally", async () => {
  showPanel("# Legacy kit\n<img src=x>");
  const legacy = await screen.findByText(/# Legacy kit/);
  expect(legacy.textContent).toBe("# Legacy kit\n<img src=x>");
  expect(legacy.querySelector("img")).toBeNull();
});

it("opens the existing chat composer when the kit is absent", async () => {
  const fetch = showPanel(null);
  fireEvent.click(await screen.findByRole("button", { name: "Make a publishing kit" }));
  expect(screen.getByRole("button", { name: "Start chat" })).toBeTruthy();
  expect(fetch.mock.calls).toHaveLength(1);
});
