const KAOMEI_ROOT = "https://github.com/kaomei/stickman-video-director/blob/c39778a8cb77a30fe83b57db23711d1ba4850ab8/skills/directing-stickman-videos/references/";
export const KAOMEI_STYLES = [
  ["B1", "Minimal Line Art", "Sparse ink figures and handwritten captions.", "Everyday stories and clear diagrams", "b1-minimal-handdrawn.md"],
  ["B2", "Colorful Hand-Drawn", "Layered illustrated scenes with warm color.", "Personal stories and gentle explainers", "b2-colorful-handdrawn.md"],
  ["B3", "Retro TV", "Dark television framing and graphic overlays.", "Mystery, signals and retro technical stories", "b3-television.md"],
  ["B4", "Survival Thriller", "Atmospheric scenes with deliberate reveals.", "Suspense and survival scenarios", "b4-survival-storytelling.md"],
  ["B5", "Avatar Explainer", "An on-screen presenter with supporting graphics.", "Guided explanations and lessons", "b5-character-explainer.md"],
  ["B6", "Meme Story Animation", "Painted worlds, expressive acting and comic timing.", "Visual jokes and short narrative turns", "b6-dynamic-meme.md"],
  ["B7", "Pixel Theater", "Pixel-art staging and sprite movement.", "Game-like scenes and small dramatic beats", "b7-pixel-theater.md"],
  ["B8", "Greek Mythology", "Illustrated mythic characters and layered scenes.", "Myths and legendary journeys", "b8-greek-mythology.md"],
  ["B9", "Whiteboard Animation", "A drawing builds the explanation in visible steps.", "Mechanisms, comparisons and process inserts", "b9-live-sketch.md"],
].map(([id, name, line, use, reference]) => ({ id, name, line, uses: [use], link: KAOMEI_ROOT + reference }));

const B1 = "kaomei-b1";
const marker = "<!-- dyl-style-plan:v1 -->";
const object = (v) => v && typeof v === "object" && !Array.isArray(v);
const short = (v, max) => typeof v === "string" && v.isWellFormed() && v.length <= max;
const styleId = (v) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(v);

export function makeStyleCatalog(engines) {
  const entries = new Map();
  for (const engine of engines) {
    for (const style of engine.styles) {
      if (!styleId(style.id) || /^B(?:[1-9]|10)$/i.test(style.id)) continue;
      if (engine.id === B1) continue;
      if (!["lemo-opuscar", "lemo-opuscar-codex"].includes(engine.id)) continue;
      if (!entries.has(style.id)) entries.set(style.id, { ...style, collection: "Lemo", targets: [] });
      entries.get(style.id).targets.push({ engine: engine.id, style: style.id, unavailable: Boolean(style.unavailable), needs: style.needs });
    }
  }
  const runtime = engines.find((e) => e.id === B1)?.styles.find((s) => s.id === "b1");
  return [...entries.values(), ...KAOMEI_STYLES.map((style) => ({
    ...style, collection: "Kaomei",
    targets: style.id === "B1" && runtime ? [{ engine: B1, style: "b1", unavailable: Boolean(runtime.unavailable) }] : [],
  }))];
}

export function parseStylePlan(raw) {
  if (!object(raw) || !styleId(raw.main) || !short(raw.rationale, 420) || !short(raw.continuity ?? "", 640)
    || !Array.isArray(raw.sections) || raw.sections.length > 24 || !raw.sections.length) return null;
  const { main, rationale, sections } = raw;
  const continuity = raw.continuity ?? "";
  let end = 0;
  const normalized = [];
  for (const row of sections) {
    if (!object(row) || !Number.isFinite(row.start) || !Number.isFinite(row.end) || Math.abs(row.start - end) > 0.001
      || row.end <= row.start || row.end > 180 || !short(row.beat, 320) || !row.beat.trim()
      || (row.style !== undefined && !styleId(row.style)) || !short(row.reason ?? "", 320)) return null;
    const { start, end: stop, beat, style, reason = "" } = row;
    end = stop;
    normalized.push({ start, end, beat, ...(style === undefined ? {} : { style }), ...(reason ? { reason } : {}) });
  }
  return { main, rationale, continuity, sections: normalized };
}

export function readStylePlan(text) {
  const match = [...text.matchAll(/^<!-- dyl-style-plan:v1 -->\r?$/gm)].at(-1);
  const start = match?.index ?? -1;
  if (start < 0) return { kind: "legacy", notes: text };
  try {
    const plan = parseStylePlan(JSON.parse(text.slice(start + marker.length).trim()));
    if (plan) return { kind: "styled", notes: text.slice(0, start).trimEnd(), plan };
  } catch {}
  return { kind: "invalid", notes: text };
}

export function writeStylePlan(notes, plan) {
  return `${notes.trimEnd()}\n\n${marker}\n${JSON.stringify(plan)}`.trimStart();
}

export function validateStylePlan(plan, catalog, seconds) {
  if ([plan.main, ...plan.sections.map((s) => s.style ?? plan.main)].some((id) => !catalog.some((entry) => entry.id === id))) return "style-plan-unknown";
  if (Math.abs(plan.sections.at(-1).end - seconds) > 0.01) return "style-plan-timing";
  if (!plan.rationale.trim() || (plan.sections.some((s) => s.style && s.style !== plan.main)
    && (!plan.continuity.trim() || plan.sections.some((s) => s.style && s.style !== plan.main && !s.reason?.trim())))) return "style-plan-rationale";
  return null;
}

export function styleRenderIssue(plan, catalog, request) {
  const issue = validateStylePlan(plan, catalog, request.seconds);
  if (issue) return issue;
  if (plan.sections.some((s) => s.style && s.style !== plan.main)) return "style-plan-mixed";
  const entry = catalog.find((s) => s.id === plan.main);
  if (entry.collection === "Kaomei" && plan.main !== "B1") return "style-plan-planning-only";
  if (!entry.targets.length || entry.targets.every((target) => target.unavailable)) return "style-plan-runtime";
  if (plan.main === "B1" && (request.aspect !== "9:16" || request.language !== "en" || request.seconds < 10 || request.seconds > 60)) return "style-plan-format";
  const matching = entry.targets.find((target) => !target.unavailable && target.engine === request.engine && target.style === request.style);
  if (!matching) return "style-plan-selection";
  return null;
}

export function stylePlanRenderText(plan, labels = { main: "Main style", continuity: "Continuity" }) {
  return [
    `${labels.main}: ${plan.main}. ${plan.rationale}`,
    ...(plan.continuity ? [`${labels.continuity}: ${plan.continuity}`] : []),
    ...plan.sections.map((s) => `${s.start}–${s.end}s · ${s.style ?? plan.main} · ${s.beat}${s.style && s.style !== plan.main && s.reason ? ` (${s.reason})` : ""}`),
  ].join("\n");
}

export function stylePlanDisplayText(text, labels) {
  const saved = readStylePlan(text);
  return saved.kind === "styled" ? [saved.notes, stylePlanRenderText(saved.plan, labels)].filter(Boolean).join("\n\n") : text;
}
// A previous companion may still advertise these entries. Keep IDs out of active catalogs.
export const isRetiredEngine = (id) => id === "money-printer";
export const isRetiredStyle = (id) => id === "satisfying-3d" || id === "stickman-external" || retiredTool(id);
const retiredTool = (value) => typeof value === "string" && /\b(?:blender|cap[- ]?cut)\b/i.test(value.replaceAll("_", " "));
export function hasRetiredRequirement(style) {
  return style.needsBlender === true || [style.id, style.en, style.name, style.category_en, style.group, style.line, style.needs, style.requires, style.dependencies].flat().some(retiredTool);
}
