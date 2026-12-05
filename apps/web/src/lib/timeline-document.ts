// A plan text whose body is a fenced ```dyl-film-timeline block is a scene-timeline film (the canonical format); any
// other text is a prose plan read by the procedural path. Everything that makes the film unusable is returned as an
// issue with its path, never thrown.
import { FilmTimeline, TIMELINE_FORMAT, motionIssues, validateTimeline, type Issue } from "@dyl/timeline";
import { PICTURES, PLATES, SHEETS } from "./film-art";

export type TimelineDocument = { readonly film: FilmTimeline; readonly issues: Issue[] } | { readonly film: null; readonly issues: Issue[] };

const FENCE = new RegExp("^```" + TIMELINE_FORMAT + "[ \\t]*\\r?\\n([\\s\\S]*?)^```[ \\t]*$", "gm");

export function readTimelineDocument(text: string): TimelineDocument | null {
  const blocks = [...text.matchAll(FENCE)];
  if (blocks.length === 0) return null;
  if (blocks.length > 1) return { film: null, issues: [{ path: "", code: "multiple-timelines", message: `The plan has ${blocks.length} \`\`\`${TIMELINE_FORMAT} blocks; keep exactly one.` }] };
  let json: unknown;
  try {
    json = JSON.parse(blocks[0]![1]!);
  } catch (e) {
    return { film: null, issues: [{ path: "", code: "json", message: `The timeline block is not valid JSON: ${e instanceof Error ? e.message : String(e)}` }] };
  }
  const parsed = FilmTimeline.safeParse(json);
  if (!parsed.success) return { film: null, issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), code: "schema", message: i.message })) };
  const film = parsed.data;
  const issues = [...validateTimeline(film), ...artIssues(film)];
  // the solver assumes a semantically valid film, so motion is checked only then
  return { film, issues: issues.length ? issues : motionIssues(film) };
}

// Art is referenced by key; a key the studio has no registered art for is a typo, not a request for a procedural look.
function artIssues(film: FilmTimeline): Issue[] {
  const unknown = (key: string | undefined, registry: Readonly<Record<string, unknown>>, path: string, what: string): Issue[] =>
    key !== undefined && !Object.hasOwn(registry, key) ? [{ path, code: "unknown-art", message: `${what} "${key}" is not registered art (known: ${Object.keys(registry).join(", ")})` }] : [];
  return [
    ...film.characters.flatMap((c, i) => unknown(c.art, SHEETS, `characters.${i}.art`, "character sheet")),
    ...film.sets.flatMap((s, i) => unknown(s.plate, PLATES, `sets.${i}.plate`, "set plate")),
    ...film.props.flatMap((p, i) => unknown(p.art, PICTURES, `props.${i}.art`, "prop picture")),
  ];
}
