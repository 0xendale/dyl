import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Issue #63: a filled primary control keeps readable text on hover in every theme (the Graphite theme's light
// --accent-ink once became the hover background under white text, at 1.74:1).
const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
const luminance = (hex: string) => {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const expand = (hex: string) => (hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex);

it("keeps the film desk themes readable on their themed surfaces", () => {
  const desk = readFileSync(new URL("../src/app/workspace/local/film-desk.module.css", import.meta.url), "utf8");
  const themes = [...desk.matchAll(/^\.desk:global\(\.proto-desk\)(?:\[data-workspace-theme="dark"\])? \{\n  --paper:[\s\S]*?\n\}/gm)];
  expect(themes).toHaveLength(2);
  for (const [theme] of themes) {
    const token = (name: string) => expand(new RegExp(`--${name}: #([0-9a-f]{3,6});`, "i").exec(theme)?.[1] ?? "");
    for (const surface of ["paper", "paper-raised", "paper-sunk", "field", "accent-wash"]) {
      for (const ink of ["ink", "ink-soft", "ink-faint", "accent-ink"]) {
        expect(contrast(token(ink), token(surface)), `${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const fill of ["accent", "accent-hover"]) {
      expect(contrast(token("on-accent"), token(fill))).toBeGreaterThanOrEqual(4.5);
    }
  }
});

describe("primary control hover contrast", () => {
  it("fills a hovered primary control with the theme's hover colour, never the link/selection ink", () => {
    for (const rule of css.match(/[^}]*btn-primary:hover[^{]*\{[^}]*\}/g) ?? []) {
      expect(rule).toContain("var(--accent-hover)");
      expect(rule).not.toContain("--accent-ink");
    }
    expect(css.match(/btn-primary:hover/g)?.length).toBeGreaterThan(0);
  });

  it("keeps white button text at 4.5:1 or more on every theme's hover colour", () => {
    const hovers = [...css.matchAll(/--accent-hover:\s*#([0-9a-f]{3,6})/gi)].map((m) => expand(m[1]!));
    const onAccent = [...css.matchAll(/--on-accent:\s*#([0-9a-f]{3,6})/gi)].map((m) => expand(m[1]!));
    // The root and the workspace's day and night materials each set their own. The text colour is white everywhere.
    expect(hovers).toHaveLength(3);
    expect(new Set(onAccent)).toEqual(new Set(["ffffff"]));
    for (const hover of hovers) expect(contrast(hover, "ffffff")).toBeGreaterThanOrEqual(4.5);
  });
});

// The workspace's two material sets: every text role stays readable on every surface it can sit on, and the filled
// primary (at rest and hovered) on white text. Colours are read from the actual theme blocks, not restated here.
describe("workspace materials", () => {
  const block = (selector: string) => {
    const at = css.search(new RegExp(`^${selector.replace(/[[\]".=-]/g, "\\$&")} \\{\\n  (/\\*|--|color-scheme)`, "m"));
    expect(at).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf("\n}", at));
  };
  const token = (theme: string, name: string) => expand(new RegExp(`--${name}:\\s*#([0-9a-f]{3,6})`, "i").exec(theme)?.[1] ?? "");

  it.each([
    ["day", ".proto"],
    ["night", '.proto[data-workspace-theme="dark"]'],
  ])("keeps %s text at 4.5:1 on every surface", (_name, selector) => {
    const theme = block(selector);
    const surfaces = ["paper", "paper-raised", "paper-sunk", "field", "accent-wash"].map((n) => token(theme, n));
    for (const role of ["ink", "ink-soft", "ink-faint", "accent-ink", "story", "chosen", "missing", "danger"]) {
      for (const surface of surfaces) expect(contrast(token(theme, role), surface), `${role} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const fill of ["accent", "accent-hover"]) expect(contrast(token(theme, fill), "ffffff"), fill).toBeGreaterThanOrEqual(4.5);
  });
});
