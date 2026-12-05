// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { canonicalJson, type RigKit } from "../src/lib/rig-kit.mjs";
import type { ResourceLibrary } from "../src/lib/film-companion";
import { KitRequestPanel } from "../src/app/workspace/local/kit-request-panel";
import { withLanguagePreferences } from "./ui-language";

// The external kit-authoring request (#100) in the Resources tab: exact chosen revisions read through the existing
// reader, two deterministic downloads, refusals that keep the owner's choices, and no writes. Fake companion,
// synthetic kit and description.
withLanguagePreferences("en");
const KIT = JSON.parse(readFileSync(join(__dirname, "../../../resources/rig-kits/sample-paper-room-v1.json"), "utf8")) as RigKit;
const [character, setting, sheet] = KIT.resources as [RigKit["resources"][0], RigKit["resources"][0], RigKit["resources"][0]];
const uuid = (d: string) => `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
const IDS = { character: uuid("1"), setting: uuid("2"), sheet: uuid("3") };
const sha = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");
const CHAR2 = { ...character, title: "Synthetic revision two" };
const CONN = { endpoint: "http://127.0.0.1:47999", code: "abcde-fghij-kmnpq-rstuv" };
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const rev = (n: number, content: unknown, rig: string) => ({ n, sha256: sha(content), bytes: 10, createdAt: "t", available: true, source: { kind: "upload" as const }, pins: [], rig });
const LIB: ResourceLibrary = {
  state: "ok",
  writable: true,
  bindings: {},
  recentScene: {},
  items: [
    { id: IDS.character, kind: "character", key: character.key, title: character.title, revisions: [rev(1, character, "paper-biped@1"), rev(2, CHAR2, "paper-biped@1")] },
    { id: IDS.setting, kind: "setting", key: setting.key, title: setting.title, revisions: [rev(1, setting, "paper-room@1")] },
    { id: IDS.sheet, kind: "prop", key: sheet.key, title: sheet.title, revisions: [rev(1, sheet, "folded-sheet@1")] },
  ],
};

function companion() {
  const s = { reads: [] as string[], calls: [] as { method: string; path: string }[], content: { [`${IDS.character}/1`]: character, [`${IDS.character}/2`]: CHAR2, [`${IDS.setting}/1`]: setting, [`${IDS.sheet}/1`]: sheet } as Record<string, unknown>, fail: false, hold: null as Promise<void> | null };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const p = new URL(input).pathname;
      s.calls.push({ method: init.method ?? "GET", path: p });
      const m = /^\/v1\/film-resources\/([0-9a-f-]+)\/revisions\/(\d+)$/.exec(p);
      if (m) {
        s.reads.push(`${m[1]}/${m[2]}`);
        if (s.hold) await s.hold;
        if (s.fail) return new Response(JSON.stringify({ companion: "dyl-film-companion", error: "revision-unavailable" }), { status: 409, headers: { "content-type": "application/json" } });
        return new Response(JSON.stringify({ companion: "dyl-film-companion", content: s.content[`${m[1]}/${m[2]}`] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    }),
  );
  const blobs: Blob[] = [];
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (b: Blob) => (blobs.push(b), "blob:x"), revokeObjectURL: () => {} }));
  return { s, blobs };
}

function fill(target: "character" | "setting", description: string, character = `${IDS.character}:1`) {
  fireEvent.click(screen.getByRole("button", { name: /Prepare a request for an external coding CLI/ }));
  fireEvent.click(screen.getByRole("radio", { name: target === "character" ? /A new character/ : /A new setting/ }));
  fireEvent.change(screen.getByRole("textbox", { name: /Your description/ }), { target: { value: description } });
  fireEvent.change(screen.getByRole("combobox", { name: "Character" }), { target: { value: character } });
  fireEvent.change(screen.getByRole("combobox", { name: "Setting" }), { target: { value: `${IDS.setting}:1` } });
  fireEvent.change(screen.getByRole("combobox", { name: "Held sheet" }), { target: { value: `${IDS.sheet}:1` } });
}
const prepare = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Prepare the two files" }));
  for (let i = 0; i < 20 && screen.queryByRole("button", { name: /Reading the chosen revisions/ }); i++) await flush();
};
async function downloads(blobs: Blob[]) {
  blobs.length = 0;
  fireEvent.click(screen.getByRole("button", { name: "Download kit-request.md" }));
  fireEvent.click(screen.getByRole("button", { name: /Download starter-kit.json/ }));
  return Promise.all(blobs.map((b) => b.text()));
}

describe("kit request", () => {
  it("a fresh library explains the next step and offers no form", () => {
    companion();
    render(<KitRequestPanel conn={CONN} library={{ ...LIB, items: [] }} />);
    fireEvent.click(screen.getByRole("button", { name: /Prepare a request/ }));
    expect(document.querySelector("[data-kit-request-empty]")?.textContent).toMatch(/Preview the built-in sample kit/);
    expect(screen.queryByRole("button", { name: "Prepare the two files" })).toBeNull();
  });

  it("nothing is chosen for the owner; the exact chosen r1 is read and downloaded deterministically; no write", async () => {
    const { s, blobs } = companion();
    render(<KitRequestPanel conn={CONN} library={LIB} />);
    fireEvent.click(screen.getByRole("button", { name: /Prepare a request/ }));
    expect((screen.getByRole("combobox", { name: "Character" }) as HTMLSelectElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Prepare the two files" })).toHaveProperty("disabled", true);
    cleanup();
    render(<KitRequestPanel conn={CONN} library={LIB} />);
    fill("character", "A synthetic figure in a green coat.");
    await prepare();
    expect(s.reads).toEqual([`${IDS.character}/1`, `${IDS.setting}/1`, `${IDS.sheet}/1`]);
    expect(s.calls.every((c) => c.method === "GET")).toBe(true);
    const [md, starter] = await downloads(blobs);
    expect(md).toContain("A synthetic figure in a green coat.");
    expect(md).not.toContain(CONN.endpoint);
    expect(md).not.toContain(CONN.code);
    const kit = JSON.parse(starter!);
    expect(kit.resources[0]).toEqual(character);
    expect(kit.scenes[0].cast.character).toEqual({ key: character.key, sha256: sha(character) });
    // prepared again from the same inputs: the same bytes
    await prepare();
    expect(await downloads(blobs)).toEqual([md, starter]);
  });

  it("a failed or changed read refuses with a recovery step and keeps every choice; a late read is not offered", async () => {
    const { s } = companion();
    const view = render(<KitRequestPanel conn={CONN} library={LIB} />);
    fill("setting", "A synthetic attic room.");
    s.fail = true;
    await prepare();
    expect(screen.getByRole("alert").textContent).toMatch(/could not be read.*choices are kept/);
    expect(screen.queryByRole("button", { name: "Download kit-request.md" })).toBeNull();
    expect((screen.getByRole("textbox", { name: /Your description/ }) as HTMLTextAreaElement).value).toBe("A synthetic attic room.");
    expect((screen.getByRole("combobox", { name: "Character" }) as HTMLSelectElement).value).toBe(`${IDS.character}:1`);
    expect((screen.getByRole("radio", { name: /A new setting/ }) as HTMLInputElement).checked).toBe(true);
    // the companion answers r1 with other content: refused as changed
    s.fail = false;
    s.content[`${IDS.character}/1`] = CHAR2;
    await prepare();
    expect(screen.getByRole("alert").textContent).toMatch(/does not match the revision you chose/);
    expect(screen.queryByRole("button", { name: "Download kit-request.md" })).toBeNull();
    // a read that finishes after the library was re-read is not offered
    s.content[`${IDS.character}/1`] = character;
    let release = () => {};
    s.hold = new Promise((r) => (release = r));
    fireEvent.click(screen.getByRole("button", { name: "Prepare the two files" }));
    await flush();
    view.rerender(<KitRequestPanel conn={CONN} library={{ ...LIB }} />);
    s.hold = null;
    release();
    await flush();
    await flush();
    expect(screen.getByRole("alert").textContent).toMatch(/changed while the revisions were being read/);
    expect(screen.queryByRole("button", { name: "Download kit-request.md" })).toBeNull();
    // and the same choices then prepare normally
    await prepare();
    expect(screen.getByRole("button", { name: "Download kit-request.md" })).toBeTruthy();
  });

  it("r1 chosen stays r1 when r2 exists", async () => {
    const { s, blobs } = companion();
    render(<KitRequestPanel conn={CONN} library={LIB} />);
    fill("character", "Synthetic.");
    await prepare();
    expect(s.reads[0]).toBe(`${IDS.character}/1`);
    const [, starter] = await downloads(blobs);
    expect(JSON.parse(starter!).resources[0].title).toBe(character.title);
  });

  it("a library re-read clears prepared files with a message and keeps the description and exact choices", async () => {
    companion();
    const view = render(<KitRequestPanel conn={CONN} library={LIB} />);
    fill("character", "Synthetic kept text.");
    await prepare();
    expect(screen.getByRole("button", { name: "Download kit-request.md" })).toBeTruthy();
    view.rerender(<KitRequestPanel conn={CONN} library={{ ...LIB }} />);
    await flush();
    expect(screen.queryByRole("button", { name: "Download kit-request.md" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/prepared files were cleared/);
    expect((screen.getByRole("textbox", { name: /Your description/ }) as HTMLTextAreaElement).value).toBe("Synthetic kept text.");
    expect((screen.getByRole("combobox", { name: "Character" }) as HTMLSelectElement).value).toBe(`${IDS.character}:1`);
    expect(screen.getByText(/always in English/)).toBeTruthy();
  });
});
