// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { VideoJobs } from "../src/app/workspace/local/video-jobs";
import { StyleGallery } from "../src/app/workspace/local/style-gallery";
import { withLanguagePreferences } from "./ui-language";

// The Make video tab against a fake companion with one engine.
withLanguagePreferences("en");
const conn = { endpoint: "http://127.0.0.1:47617", code: "abcde-fghij-kmnpq-rstuv" };
const FILM = "f1";
function companion({ beforePreview, extraEngine = false, missingPoster = false, cast, doneJob }: { readonly beforePreview?: () => Promise<void>; readonly extraEngine?: boolean; readonly missingPoster?: boolean; readonly cast?: object[]; readonly doneJob?: object } = {}) {
  const calls: { url: string; method: string; body: string | null }[] = [];
  const jobs: object[] = doneJob ? [doneJob] : [];
  const json = (status: number, body: object) => new Response(JSON.stringify({ companion: "dyl-film-companion", ...body }), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const call = { url: url.replace(conn.endpoint, ""), method: init.method ?? "GET", body: (init.body as string) ?? null };
    calls.push(call);
    if (call.url === "/v1/engines") return json(200, { engines: [...(extraEngine ? [{ id: "other", label: "Other renderer", runsOn: "this computer", styles: [{ id: "simple", name: "Simple", group: "Other", line: "Basic." }] }] : []), { id: "lemo-opuscar", label: "Lemo-Opuscar (Claude Code)", runsOn: "this computer: your Claude Code", postersCommand: "git -C '/lib' sparse-checkout add --stdin", styles: [{ id: "watercolor", name: "Watercolor Brush", group: "Painting", line: "A journal that paints itself.", uses: ["Travel"], poster: missingPoster, link: "https://lemomo-ai.github.io/lemo-opuscar/styles/watercolor/" }, { id: "paper-popup", name: "Paper Pop-up Book", group: "3D & Miniature", line: "A pop-up book on a desk.", uses: ["Children's books"], poster: true, link: "https://lemomo-ai.github.io/lemo-opuscar/styles/paper-popup/" }] }] });
    if (call.url === "/v1/engines/lemo-opuscar/styles/paper-popup/poster") return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), { status: 200, headers: { "content-type": "image/jpeg" } });
    if (call.url === `/v1/films/${FILM}/jobs` && call.method === "GET") return json(200, { jobs });
    if (cast && call.url === `/v1/films/${FILM}/cast`) return json(200, { cast });
    if (/\/sheet$/.test(call.url)) return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), { status: 200, headers: { "content-type": "image/jpeg" } });
    if (cast && call.url === `/v1/films/${FILM}/jobs/j0/cast/paper-kid/approve`) {
      cast.push({ key: "paper-kid", design: "Red coat.", revisions: [{ revision: 1, sha256: "a".repeat(64), approvedAt: "2026-12-01T00:00:00Z", source: { jobId: "j0", engine: "lemo-opuscar", style: "paper-popup" } }] });
      return json(201, { member: { key: "paper-kid", revision: 1 } });
    }
    if (call.url === `/v1/films/${FILM}/jobs/preview`) {
      await beforePreview?.();
      const body = JSON.parse(call.body!);
      return json(200, { preview: { contextId: "ctx1", text: "# Video job: Windless\n\nStyle: Paper Pop-up Book.", engine: "lemo-opuscar", runsOn: "this computer: your Claude Code", ...(body.inputs?.resources?.length ? { files: [{ name: "materials/wind-kite.json", text: '{"kind":"prop"}' }] } : {}) } });
    }
    if (call.url === `/v1/films/${FILM}/jobs` && call.method === "POST") {
      const job = { id: "j1", filmId: FILM, engine: "lemo-opuscar", style: "paper-popup", styleName: "Paper Pop-up Book", seconds: 45, aspect: "16:9", status: "running", outcome: null, startedAt: "2026-11-27T10:00:00Z", endedAt: null, video: false, poster: false, log: ["Started Claude Code in the job folder."] };
      jobs.push(job);
      return json(201, { job });
    }
    return json(404, { error: "not-found" });
  });
  return calls;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("VideoJobs", () => {
  it("reuses the film's approved cast by default, lets it be left out, and keeps a finished job's cast", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:sheet", revokeObjectURL: () => undefined }));
    const cast: object[] = [{ key: "lamp-street", design: "Wet cobbles.", revisions: [1, 2].map((revision) => ({ revision, sha256: "b".repeat(64), approvedAt: "2026-12-01T00:00:00Z", source: { jobId: "jx", engine: "lemo-opuscar", style: "paper-popup" } })) }];
    const doneJob = { id: "j0", filmId: FILM, engine: "lemo-opuscar", style: "paper-popup", styleName: "Paper Pop-up Book", seconds: 45, aspect: "16:9", status: "done", outcome: null, startedAt: "2026-11-27T10:00:00Z", endedAt: "2026-11-27T10:20:00Z", video: true, poster: true, log: [], castCandidates: ["paper-kid"] };
    const calls = companion({ cast, doneJob });
    render(<VideoJobs conn={conn} filmId={FILM} />);
    const use = await screen.findByRole("checkbox", { name: /lamp-street/ });
    expect((use as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Paper Pop-up Book/ }));
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be sent" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/preview"))).toBe(true));
    expect(JSON.parse(calls.filter((c) => c.url.endsWith("/preview")).at(-1)!.body!).inputs).toEqual({ cast: [{ key: "lamp-street", revision: 2 }] });
    fireEvent.click(use);
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be sent" }));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith("/preview"))).toHaveLength(2));
    expect(JSON.parse(calls.filter((c) => c.url.endsWith("/preview")).at(-1)!.body!).inputs).toBeUndefined();
    fireEvent.click(await screen.findByRole("button", { name: "Keep in film cast" }));
    expect(await screen.findByText("Kept · revision 1")).toBeTruthy();
    expect(screen.getByRole("img", { name: "paper-kid model sheet" })).toBeTruthy();
  });

  it("pages the gallery and returns to page one for a new filter", () => {
    const styles = Array.from({ length: 100 }, (_, index) => ({
      id: `style-${index}`, name: `Look ${index + 1}`, group: index < 99 ? "Paper" : "Ink", line: "Hand drawn.",
    }));
    const onChange = vi.fn();
    render(<StyleGallery conn={conn} engine={{ id: "lemo-opuscar", label: "Lemo", runsOn: "local", styles }} value="style-0" onChange={onChange} />);
    expect(screen.getByText("Page 1 of 17")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Paper" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Look 100/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: /Look 8/ }));
    expect(onChange).toHaveBeenCalledWith("style-7");
    fireEvent.change(screen.getByLabelText("Style category"), { target: { value: "Paper" } });
    expect(screen.getByText("Page 1 of 17")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Look 1/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Style category"), { target: { value: "Ink" } });
    expect(screen.getByRole("heading", { name: "Ink" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Look 100/ })).toBeTruthy();
  });

  it("puts posterless DYL styles on the first page and keeps their requirements visible", () => {
    const onChange = vi.fn();
    const dyl = [
      { id: "painted-motion", name: "Painted motion", group: "Painted", line: "Move painted layers.", needs: "image-generator" },
      { id: "satisfying-restoration", name: "Restoration", group: "Real look", line: "Restore an object.", needs: "image-generator" },
    ];
    const library = Array.from({ length: 80 }, (_, index) => ({ id: `library-${index}`, name: `Library ${index}`, group: "Paper", line: "Cut paper." }));
    const styles = [...library, ...dyl.map((style) => ({ ...style, source: "dyl" as const }))];
    render(<StyleGallery conn={conn} engine={{ id: "lemo-opuscar-codex", label: "Lemo (Codex)", runsOn: "local", styles }} value="library-0" onChange={onChange} />);
    expect(screen.getAllByRole("heading").map((el) => el.textContent)).toEqual(["Draw Your Life", "Paper"]);
    for (const style of dyl) {
      const card = screen.getByRole("button", { name: new RegExp(style.name) });
      expect(card.textContent).toContain("No preview image");
      expect(card.textContent).toContain(style.line);
      expect(card.textContent).toContain("Needs Codex · Image generator");
      expect(card.querySelector("img")).toBeNull();
      fireEvent.click(card);
      expect(onChange).toHaveBeenLastCalledWith(style.id);
    }
    fireEvent.change(screen.getByLabelText("Search styles"), { target: { value: "satisfying-restoration" } });
    expect(screen.queryByRole("heading", { name: "Paper" })).toBeNull();
    expect(screen.getByRole("button", { name: /Restoration/ })).toBeTruthy();
  });

  it("hides retired engines and styles from a stale companion and keeps the remaining selectors", async () => {
    const style = (id: string, name: string) => ({ id, name, group: "Fixture", line: "Fixture style." });
    const engine = (id: string, label: string, styles: object[]) => ({ id, label, runsOn: "fixture", styles });
    vi.stubGlobal("fetch", async (url: string) => new Response(JSON.stringify({ companion: "dyl-film-companion",
      ...(url.endsWith("/v1/engines") ? { engines: [
        engine("money-printer", "Retired server", [style("stock", "Stock footage")]),
        engine("lemo-opuscar", "Lemo (Claude)", [style("paper", "Paper"), style("blender-ink", "Old Ink"), { ...style("remote-style", "Remote"), needs: "CapCut" }]),
        engine("lemo-opuscar-codex", "Lemo (Codex)", [style("painted-motion", "Painted Motion"), style("satisfying-3d", "Old loops")]),
        engine("kaomei-b1", "Kaomei B1", [style("b1", "Minimal Line Art")]),
      ] } : { jobs: [], cast: [] }),
    }), { headers: { "content-type": "application/json" } }));
    render(<VideoJobs conn={conn} filmId={FILM} />);
    expect(await screen.findByRole("button", { name: /Paper/ })).toBeTruthy();
    const picker = screen.getByLabelText("Engine");
    expect(picker).toHaveProperty("value", "lemo-opuscar");
    expect(screen.queryByRole("option", { name: "Retired server" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Old Ink|Remote/ })).toBeNull();
    fireEvent.change(picker, { target: { value: "lemo-opuscar-codex" } });
    expect(screen.getByRole("button", { name: /Painted Motion/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Old loops/ })).toBeNull();
    fireEvent.change(picker, { target: { value: "kaomei-b1" } });
    expect(screen.getByRole("button", { name: /Minimal Line Art/ })).toBeTruthy();
  });

  it("offers the engine's styles as a gallery, shows the exact brief and where it runs, and starts only from that preview", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:poster", revokeObjectURL: () => undefined }));
    const calls = companion();
    render(<VideoJobs conn={conn} filmId={FILM} />);
    const card = await screen.findByRole("button", { name: /Paper Pop-up Book/ });
    // the first style is chosen; posters are fetched only for styles that have one
    expect(screen.getByRole("button", { name: /Watercolor Brush/ }).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/paper-popup/poster"))).toBe(true));
    expect(calls.some((c) => c.url.endsWith("/watercolor/poster"))).toBe(false);
    expect(screen.getByText("Download missing style previews")).toBeTruthy();
    expect(screen.getByText(/git -C '\/lib' sparse-checkout add/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /Watch the demo/ })[0]!.getAttribute("href")).toBe("https://lemomo-ai.github.io/lemo-opuscar/styles/watercolor/");
    // search and the category filter narrow the cards
    fireEvent.change(screen.getByLabelText("Search styles"), { target: { value: "children" } });
    expect(screen.queryByRole("button", { name: /Watercolor Brush/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("Search styles"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Style category"), { target: { value: "Painting" } });
    expect(screen.queryByRole("button", { name: /Paper Pop-up Book/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("Style category"), { target: { value: "" } });
    fireEvent.click(card.isConnected ? card : screen.getByRole("button", { name: /Paper Pop-up Book/ }));
    expect(screen.getByRole("button", { name: /Paper Pop-up Book/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(screen.getByLabelText("Notes for this video (optional)"), { target: { value: "Make it funny." } });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be sent" }));
    await screen.findByText(/Runs on/);
    expect(screen.getByText(/# Video job: Windless/)).toBeTruthy();
    expect(JSON.parse(calls.find((c) => c.url.endsWith("/preview"))!.body!)).toEqual({ engine: "lemo-opuscar", style: "paper-popup", seconds: 45, aspect: "16:9", language: "en", notes: "Make it funny." });
    fireEvent.click(screen.getByRole("button", { name: "Start making the video" }));
    await waitFor(() => expect(screen.getByText("Making…")).toBeTruthy());
    expect(JSON.parse(calls.find((c) => c.url === `/v1/films/${FILM}/jobs` && c.method === "POST")!.body!)).toEqual({ contextId: "ctx1" });
    const log = screen.getByRole("region", { name: "Render log" });
    expect(log.tabIndex).toBe(0);
    expect(log.textContent).toBe("Started Claude Code in the job folder.");
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  });

  it("shows the style description when a listed poster cannot load and keeps loading other previews", async () => {
    const calls = companion({ missingPoster: true });
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:poster", revokeObjectURL: () => undefined }));
    render(<VideoJobs conn={conn} filmId={FILM} />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Watercolor Brush/ }).textContent).toContain("A journal that paints itself.");
      expect(screen.getByRole("button", { name: /Watercolor Brush/ }).textContent).toContain("No preview image");
      expect(screen.getByRole("button", { name: /Paper Pop-up Book/ }).querySelector("img")?.getAttribute("src")).toBe("blob:poster");
    });
    expect(calls.filter((c) => c.url.endsWith("/watercolor/poster"))).toHaveLength(1);
  });

  it("sends the script, plan and material through the 60-second Claude flow only after preview", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:poster", revokeObjectURL: () => undefined }));
    const calls = companion({ extraEngine: true });
    const inputs = { script: "KITE: Let go of the string.", plan: "A paper kite tangles on a branch.", resources: [{ itemId: "kite", revision: 3, sha256: "e".repeat(64) }] };
    render(<VideoJobs conn={conn} filmId={FILM} planning={<div>Plan with Claude</div>} materials={<div>Selected kite revision</div>} inputs={inputs} preferredEngine="lemo-opuscar" lemoOnly />);

    expect(await screen.findByRole("heading", { name: "Plan your film" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Preview what will be sent" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue to style & materials" }));
    expect(screen.getByText("Selected kite revision")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Engine" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Paper Pop-up Book/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to review" }));
    expect(screen.getByRole("spinbutton", { name: "Length (seconds)" })).toHaveProperty("value", "60");
    expect(screen.getByText("Script included")).toBeTruthy();
    expect(screen.getByText("Selected materials: 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be sent" }));
    await screen.findByText("materials/wind-kite.json");
    expect(JSON.parse(calls.find((c) => c.url.endsWith("/preview"))!.body!)).toMatchObject({ engine: "lemo-opuscar", style: "paper-popup", seconds: 60, inputs });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Start making the video" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Render with Claude" }));
    await screen.findByText("Making…");
    expect(JSON.parse(calls.find((c) => c.method === "POST" && c.url.endsWith("/jobs"))!.body!)).toEqual({ contextId: "ctx1" });
  });

  it("discards an in-flight preview when the approved plan changes and then changes back", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:poster", revokeObjectURL: () => undefined }));
    let deliver!: () => void;
    const pending = new Promise<void>((resolve) => { deliver = resolve; });
    const calls = companion({ beforePreview: () => pending });
    const studio = (plan: string) => <VideoJobs conn={conn} filmId={FILM} materials={<p>Choose a revision</p>} inputs={{ plan }} />;
    const app = render(studio("First plan"));
    await screen.findByRole("button", { name: /Paper Pop-up Book/ });
    fireEvent.click(screen.getByRole("button", { name: "Continue to review" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be sent" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/preview"))).toBe(true));
    app.rerender(studio("Second plan"));
    app.rerender(studio("First plan"));
    await act(async () => { deliver(); });
    await waitFor(() => expect(screen.getByRole("button", { name: "Preview what will be sent" })).toHaveProperty("disabled", false));
    expect(screen.queryByRole("button", { name: "Start making the video" })).toBeNull();
  });

  it("prefers Claude and omits production inputs when the operator selects another engine", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:poster", revokeObjectURL: () => undefined }));
    const calls = companion({ extraEngine: true });
    render(<VideoJobs conn={conn} filmId={FILM} materials={<p>Choose a revision</p>} inputs={{ plan: "Keep this plan with Claude." }} preferredEngine="lemo-opuscar" />);
    const engine = await screen.findByRole("combobox", { name: "Engine" });
    expect(engine).toHaveProperty("value", "lemo-opuscar");
    fireEvent.change(engine, { target: { value: "other" } });
    expect(screen.getByText(/Plans and selected materials are used with Lemo-Opuscar/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue to review" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview what will be sent" }));
    await screen.findByRole("button", { name: "Start making the video" });
    expect(JSON.parse(calls.find((c) => c.url.endsWith("/preview"))!.body!)).toEqual({ engine: "other", style: "simple", seconds: 60, aspect: "16:9", language: "en", notes: "" });
  });
});

it("keeps B1 in video history with an explicit owner action after a preview", async () => {
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:b1", revokeObjectURL: () => undefined }));
  const calls: { path: string; body?: Record<string, unknown> }[] = [];
  const job = { id: "b1-job", filmId: FILM, engine: "kaomei-b1", style: "b1", styleName: "Minimal Line Art", seconds: 16, aspect: "9:16",
    status: "awaiting-approval", video: false, poster: false, log: [], outcome: null, startedAt: "", approval: { previewSha256: "1".repeat(64) } };
  const json = (body: object) => Response.json({ companion: "dyl-film-companion", ...body });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    calls.push({ path, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (path === "/v1/engines") return json({ engines: [
      { id: "lemo-opuscar", label: "Lemo", runsOn: "local", styles: [{ id: "paper", name: "Paper", group: "Paper", line: "Folds." }] },
      { id: "kaomei-b1", label: "Kaomei B1", runsOn: "local", capabilities: { approval: true, inputs: ["plan"] }, styles: [{ id: "b1", name: "Minimal Line Art", group: "B1", line: "Line art." }] },
    ] });
    if (path.endsWith("/jobs")) return json({ jobs: [job] });
    if (path.endsWith("/preview-video")) return new Response("fixture", { headers: { "content-type": "video/mp4" } });
    if (path.endsWith("/review-template")) return json({ review: { status: "pending" } });
    if (path.endsWith("/approve")) return json({ job: { ...job, status: "running" } });
    return json({});
  });
  render(<VideoJobs conn={conn} filmId={FILM} preferredEngine="lemo-opuscar" />);
  const engine = await screen.findByLabelText("Engine");
  expect(engine).toHaveProperty("value", "lemo-opuscar");
  fireEvent.change(engine, { target: { value: "kaomei-b1" } });
  fireEvent.change(screen.getByLabelText("B1 production plan JSON"), { target: { value: '{"version":1}' } });
  fireEvent.click(await screen.findByRole("button", { name: "Open B1 preview and review" }));
  expect(await screen.findByLabelText("Kaomei B1 preview")).toBeTruthy();
  const approve = screen.getByRole("button", { name: "Approve this preview and render" });
  expect(approve).toHaveProperty("disabled", true);
  expect(calls.filter(({ path }) => path.endsWith("/approve"))).toHaveLength(0);
  fireEvent.change(screen.getByLabelText("Independent visual review JSON"), { target: { value: '{"fixture":true}' } });
  fireEvent.change(screen.getByLabelText("Owner approval note"), { target: { value: "Fixture approval only" } });
  fireEvent.click(approve);
  await waitFor(() => expect(calls.find(({ path }) => path.endsWith("/approve"))?.body).toEqual({
    previewSha256: "1".repeat(64), note: "Fixture approval only", plan: '{"version":1}', review: { fixture: true },
  }));
});
