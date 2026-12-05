// The look of a drawn film: a drawing style and a colour palette. "auto" keeps the palette that each shot's mood
// picks (night, rain, dawn …); any other palette replaces it for every shot. Pure data, no DOM.

export type FilmStyle = "ink-and-wash" | "cel-cartoon" | "cinematic-glow" | "watercolor" | "pastel";
export const FILM_STYLES: readonly FilmStyle[] = ["ink-and-wash", "cel-cartoon", "cinematic-glow", "watercolor", "pastel"];
export const isFilmStyle = (v: unknown): v is FilmStyle => typeof v === "string" && (FILM_STYLES as readonly string[]).includes(v);

export type FixedPaletteId = "porcelain-night" | "kitchen-morning" | "dusk-ember" | "sea-glass" | "paper-moon";
export type PaletteId = "auto" | FixedPaletteId;
export const PALETTE_IDS: readonly PaletteId[] = ["auto", "porcelain-night", "kitchen-morning", "dusk-ember", "sea-glass", "paper-moon"];
export const isPaletteId = (v: unknown): v is PaletteId => typeof v === "string" && (PALETTE_IDS as readonly string[]).includes(v);

export type FilmLook = { readonly style: FilmStyle; readonly palette: PaletteId };
export const DEFAULT_LOOK: FilmLook = { style: "cel-cartoon", palette: "auto" };

// Colours of one drawn scene. `figure` is the outline/ink colour of characters; skin, hair and coats fill them.
export type ScenePalette = {
  readonly sky: readonly [string, string];
  readonly hill: string;
  readonly ground: string;
  readonly figure: string;
  readonly accent: string;
  readonly light: string;
  readonly wall: string;
  readonly wood: string;
  readonly skin: string;
  readonly hair: string;
  readonly coat: string;
  readonly coat2: string;
};

export const FIXED_PALETTES: Readonly<Record<FixedPaletteId, ScenePalette>> = {
  "porcelain-night": { sky: ["#0f2350", "#1b3f8d"], hill: "#16306a", ground: "#121c38", figure: "#0b0f1c", accent: "#f2d9a0", light: "#f4f2ed", wall: "#1d2f5c", wood: "#6b5a44", skin: "#e9c9a8", hair: "#1a1a22", coat: "#bfa785", coat2: "#f4f2ed" },
  "kitchen-morning": { sky: ["#b9d8c6", "#f5ecd9"], hill: "#6f9a83", ground: "#4f6f5d", figure: "#22302a", accent: "#fff6dc", light: "#fffaf0", wall: "#d8cdb6", wood: "#8a6a4a", skin: "#f0cfae", hair: "#3b2a20", coat: "#24634b", coat2: "#c4c4c4" },
  "dusk-ember": { sky: ["#3d1f3a", "#e0794a"], hill: "#5e2c3a", ground: "#2e1620", figure: "#160a10", accent: "#ffc36b", light: "#ffe7c2", wall: "#4a2433", wood: "#5a3322", skin: "#e2b08c", hair: "#2a1410", coat: "#a8463a", coat2: "#e8b35a" },
  "sea-glass": { sky: ["#3f8ea0", "#d6efe9"], hill: "#4e8a8c", ground: "#2f5f66", figure: "#0e2a30", accent: "#ffffff", light: "#effaf8", wall: "#5d8f93", wood: "#6d5b48", skin: "#efd2b6", hair: "#2b2620", coat: "#e9e2c9", coat2: "#2f6f8f" },
  "paper-moon": { sky: ["#d9d4c7", "#f5f1e6"], hill: "#a9a395", ground: "#8a8476", figure: "#1c1b18", accent: "#2b2a26", light: "#fbf9f2", wall: "#cfc8b8", wood: "#7a7366", skin: "#ece4d4", hair: "#1c1b18", coat: "#4a4740", coat2: "#9a948a" },
};

// Four colours that stand for a palette in the UI (sky, accent, coat, wall).
export const paletteSwatch = (p: ScenePalette): readonly string[] => [p.sky[0], p.accent, p.coat, p.wall];

export type Mood = "night" | "rain" | "dawn" | "warm" | "cool" | "neutral";
// The palette each mood picks when the film's palette is "auto".
export const MOOD_PALETTES: Readonly<Record<Mood, ScenePalette>> = {
  night: { sky: ["#0b1026", "#2a2f5a"], hill: "#151a36", ground: "#10142a", figure: "#05060f", accent: "#f2e6b8", light: "#e8e4d0", wall: "#1a1f36", wood: "#2b211b", skin: "#c9a88c", hair: "#0d0d14", coat: "#4b5a8a", coat2: "#8a6f4a" },
  rain: { sky: ["#3a4552", "#6d7a86"], hill: "#2d3640", ground: "#252c33", figure: "#11161b", accent: "#9fb4c4", light: "#c9d4dc", wall: "#2e3640", wood: "#3d312a", skin: "#d8b89c", hair: "#1b1b1f", coat: "#5d6f7d", coat2: "#9a8a6a" },
  dawn: { sky: ["#f5b38a", "#fde3c4"], hill: "#a8806e", ground: "#7a5d52", figure: "#2b1f22", accent: "#fff2cf", light: "#fff7e6", wall: "#6e554c", wood: "#593e31", skin: "#f1cdb0", hair: "#3a2620", coat: "#c46a5a", coat2: "#6a8aa8" },
  warm: { sky: ["#c4513a", "#f2a65a"], hill: "#7d3a2f", ground: "#4f2620", figure: "#1f0f0c", accent: "#ffd58a", light: "#fff0d0", wall: "#573227", wood: "#422318", skin: "#e6b48e", hair: "#2a140e", coat: "#e0a050", coat2: "#6a3a5a" },
  cool: { sky: ["#5b8db8", "#cfe4f2"], hill: "#4a6f8f", ground: "#3a5670", figure: "#10202e", accent: "#ffffff", light: "#eef6fb", wall: "#334b61", wood: "#3d352e", skin: "#efd3bb", hair: "#2a2622", coat: "#d9e4ea", coat2: "#c46a5a" },
  neutral: { sky: ["#8fa7a0", "#e7e2cf"], hill: "#6f8478", ground: "#55665c", figure: "#1c2420", accent: "#f7efd9", light: "#fbf7ea", wall: "#4f5c54", wood: "#4a3b31", skin: "#ecc9a8", hair: "#2b2420", coat: "#3f6f8f", coat2: "#b0703a" },
};
export const paletteFor = (mood: Mood, look: FilmLook): ScenePalette => (look.palette === "auto" ? MOOD_PALETTES[mood] : FIXED_PALETTES[look.palette]);

// How a style draws characters: outline width (in units of the frame's short side), whether lines "boil" (jitter
// a little, re-seeded 8 times a second), whether a shadow side is filled, and whether a rim light is drawn.
export type StyleTraits = { readonly outline: number; readonly jitter: number; readonly shade: boolean; readonly rim: boolean; readonly fillAlpha: number };
export const STYLE_TRAITS: Readonly<Record<FilmStyle, StyleTraits>> = {
  "ink-and-wash": { outline: 0.0028, jitter: 0.0022, shade: false, rim: false, fillAlpha: 0.86 },
  "cel-cartoon": { outline: 0.0062, jitter: 0, shade: true, rim: false, fillAlpha: 1 },
  "cinematic-glow": { outline: 0, jitter: 0, shade: true, rim: true, fillAlpha: 1 },
  // timeline films paint watercolor with brush strokes (watercolor.ts); the procedural puppet takes a thin wash
  watercolor: { outline: 0.0018, jitter: 0.0016, shade: false, rim: false, fillAlpha: 0.8 },
  // timeline films draw pastel with p5.brush (pastel.ts); the procedural puppet takes a soft, slightly boiling line
  pastel: { outline: 0.0024, jitter: 0.0012, shade: true, rim: false, fillAlpha: 0.9 },
};

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const seeded = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const PAPER = "#efe6d2";

// The style's treatment of the whole frame, drawn over the scene (before the badge and captions):
// ink-and-wash — colour mostly drained, a paper wash and fixed paper grain; cel-cartoon — a light vignette only; cinematic-glow — a bloom
// around the key light, a warm/cool grade and a deeper vignette. `seed` fixes the grain per shot.
export function applyLookOverlay(ctx: Ctx, look: FilmLook, pal: ScenePalette, w: number, h: number, seed: number): void {
  const S = Math.min(w, h);
  ctx.save();
  if (look.style === "ink-and-wash") {
    // ink on paper: most colour drained, then a warm paper wash multiplied over everything
    ctx.globalCompositeOperation = "saturation";
    ctx.globalAlpha = 0.72;
    ctx.fillStyle = "#808080";
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "multiply";
    ctx.globalAlpha = 0.45;
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "source-over";
    const r = seeded(seed ^ 0x9e3779b9);
    ctx.fillStyle = "#3a2e22";
    for (let i = 0; i < 420; i++) {
      ctx.globalAlpha = 0.03 + r() * 0.05;
      const s = S * (0.0015 + r() * 0.003);
      ctx.fillRect(r() * w, r() * h, s, s);
    }
    ctx.globalAlpha = 0.1;
    for (let i = 0; i < 6; i++) {
      // soft wash blooms: uneven pigment
      const cx = r() * w, cy = r() * h, rad = S * (0.2 + r() * 0.3);
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
      g.addColorStop(0, PAPER);
      g.addColorStop(1, "rgba(239,230,210,0)");
      ctx.fillStyle = g;
      ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
    }
  } else if (look.style === "cinematic-glow") {
    ctx.globalCompositeOperation = "screen";
    const lx = w * 0.72, ly = h * 0.24;
    const bloom = ctx.createRadialGradient(lx, ly, 0, lx, ly, S * 0.75);
    bloom.addColorStop(0, pal.light);
    bloom.addColorStop(0.35, pal.accent);
    bloom.addColorStop(1, "rgba(0,0,0,0)");
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = bloom;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "overlay";
    const grade = ctx.createLinearGradient(0, 0, w, h);
    grade.addColorStop(0, "#ffb070");
    grade.addColorStop(1, "#2a5a8a");
    ctx.globalAlpha = 0.32;
    ctx.fillStyle = grade;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  const v = ctx.createRadialGradient(w / 2, h / 2, S * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, `rgba(0,0,0,${look.style === "cinematic-glow" ? 0.6 : look.style === "ink-and-wash" ? 0.25 : 0.38})`);
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}
