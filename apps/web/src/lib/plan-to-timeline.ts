// Best-effort compiler from today's prose shot plan (parseShotPlanDocument) to the canonical scene timeline. It is
// deterministic and conservative: it writes only what the plan's parsed fields imply, records every guess in
// `unknowns`, and drops any guessed event the timeline's own checks reject, so the result always validates.
import { FilmTimeline, TIMELINE_FORMAT, motionIssues, validateTimeline, type Emotion, type Hand, type Scene, type Shot, type TimelineEvent } from "@dyl/timeline";
import { moodOf, settingOf, shotText, type ParsedShotPlan, type ParsedWorkspaceShot, type SceneProp, type SceneSetting } from "./workspace-video";

type Props = Scene["props"][number];
type Light = FilmTimeline["sets"][number]["light"];

const ACTORS = ["lead", "second", "third"] as const;
const NAMES: Record<string, string> = { lead: "Lead", second: "Second", third: "Third" };
// starting places by cast size, inside the set span [-1, 1]
const PLACES: Record<number, readonly (readonly [number, 1 | -1])[]> = { 1: [[-0.3, 1]], 2: [[-0.25, 1], [0.25, -1]], 3: [[-0.4, 1], [0, 1], [0.4, -1]] };
const SPAN: readonly [number, number] = [-1, 1];
const MAX_FILM_SECONDS = 120;
const LIGHT: Record<string, Light> = {
  warm: { key: "left", warmth: 0.6, level: 0.7 },
  dawn: { key: "left", warmth: 0.3, level: 0.65 },
  cool: { key: "left", warmth: -0.4, level: 0.65 },
  rain: { key: "top", warmth: -0.3, level: 0.55 },
  night: { key: "back", warmth: -0.5, level: 0.4 },
  neutral: { key: "left", warmth: 0, level: 0.7 },
};
const KINDS: Partial<Record<SceneProp, FilmTimeline["props"][number]["kind"]>> = { letter: "letter", photo: "photo", cup: "cup", book: "book", umbrella: "umbrella", table: "table", door: "door" };
const HOLDABLE = new Set<SceneProp>(["letter", "cup", "photo"]);
const EMOTIONS: readonly [Emotion, RegExp][] = [
  ["sad", /\b(sad|grief|griev\w*|tears?|cry|cries|crying|weep\w*|mourn\w*|sorrow\w*)\b|buồn|khóc/iu],
  ["surprised", /\b(surprise[sd]?|startled?|shock\w*|gasps?)\b|ngạc nhiên|giật mình/iu],
  ["tense", /\b(tense|anxious|nervous|fear\w*|afraid|worr\w*|uneasy)\b|lo lắng|sợ/iu],
  ["happy", /\b(happy|joy\w*|laugh\w*|smil\w*|delight\w*)\b|vui|cười/iu],
  ["relieved", /\b(reliev\w*|relief|sighs?)\b|nhẹ nhõm/iu],
  ["longing", /\b(longing|miss(es)?|nostalgi\w*|remember\w*)\b|nhớ/iu],
  ["warm", /\b(warm|tender\w*|gentl\w*|love\w*|embrac\w*|hugs?)\b|ấm áp|âu yếm/iu],
  ["curious", /\b(curious\w*|wonder\w*)\b|tò mò/iu],
];
const HOLDING = /\b(hold|holds|holding|held|grips?|clutch\w*|carr(y|ies|ying)|in (his|her|their) hands?)\b|cầm|nắm/iu;
const PICKING = /\b(picks? up|picked up|picking up|lifts?|takes?|took)\b|nhặt|cầm lên/iu;
const READING = /\b(reads?|reading|examin\w*|looks? at|stares? at|studies)\b|đọc|nhìn/iu;
const GESTURE = /\b(reach\w*|points?|pointing|wav(e|es|ing)|gestur\w*)\b|chỉ tay|vẫy/iu;
const GROUP = /\b(both|together|they|each other)\b|cả hai|cùng nhau/iu;

export type CompiledTimeline = { readonly film: FilmTimeline; readonly unknowns: string[] };

export function compilePlanToTimeline(plan: ParsedShotPlan, opts: { readonly title?: string } = {}): CompiledTimeline {
  const unknowns: string[] = [];
  const note = (s: string) => void (unknowns.includes(s) || unknowns.push(s));
  const shotOf = new Map<TimelineEvent, number>();

  // ---- shots within the film length limit, grouped into scenes by consecutive setting --------------------------------
  let total = 0;
  const groups: { setting: SceneSetting; heading: string | undefined; shots: ParsedWorkspaceShot[] }[] = [];
  for (const s of plan.shots) {
    if (total + s.durationSeconds > MAX_FILM_SECONDS + 1e-9) {
      note(`Shot ${s.shotNumber} and later shots were left out: a timeline film runs at most ${MAX_FILM_SECONDS} s.`);
      break;
    }
    total += s.durationSeconds;
    const setting = s.setting ?? settingOf(shotText(s));
    const heading = s.sceneHeading;
    const last = groups[groups.length - 1];
    // a new scene starts at a new scene heading or a named change of place; a shot naming no place ("nature" is the
    // parser's fallback) stays in the current scene
    if (last && (heading ? heading === last.heading : setting === last.setting || setting === "nature")) last.shots.push(s);
    else groups.push({ setting, heading, shots: [s] });
  }
  note("Characters are unnamed (lead, second, third): the plan does not say who they are.");

  const sets: FilmTimeline["sets"] = [];
  const scenes: Scene[] = [];
  const shots: Shot[] = [];
  const propIds = new Set<string>();
  const castIds = new Set<string>();
  let heldAtEnd = new Map<string, Hand>(); // the lead's props at the end of the previous scene

  groups.forEach((g, gi) => {
    const sceneId = `scene-${gi + 1}`;
    const first = g.shots[0]!;
    if (!sets.some((s) => s.id === g.setting)) {
      const mood = moodOf(shotText(first));
      sets.push({ id: g.setting, interior: g.setting === "interior" || g.setting === "workspace", span: [SPAN[0], SPAN[1]], light: LIGHT[mood] ?? LIGHT.neutral! });
      note(`Set "${g.setting}" is drawn procedurally; no painted plate was chosen for it. Its light is guessed from the mood of shot ${first.shotNumber}.`);
    }
    const counts = g.shots.map((s) => s.characterCount ?? 1);
    const size = Math.min(3, Math.max(...counts));
    if (new Set(counts).size > 1) note(`Scene ${gi + 1}: the plan's character count changes between shots; all ${size} characters stay on set for the whole scene.`);
    const cast: Scene["cast"] = (PLACES[size] ?? []).map(([x, facing], i) => ({ actor: ACTORS[i]!, x, facing }));
    cast.forEach((c) => castIds.add(c.actor));
    const x = new Map(cast.map((c) => [c.actor, c.x]));
    const facing = new Map(cast.map((c) => [c.actor, c.facing]));
    const emotion = new Map<string, Emotion>();
    const props: Props[] = [];
    const events: TimelineEvent[] = [];
    const held = new Map<string, Hand>(); // prop → the lead's hand holding it
    const push = (n: number, e: TimelineEvent) => {
      events.push(e);
      shotOf.set(e, n);
    };
    const hasLead = cast.length > 0;
    let seated = false;
    let walkUntil = 0;
    let talks = 0;
    let tableUsed = false;
    let restX = 0.75;
    const restAt = (): [number, number] => {
      const p: [number, number] = [restX, 0];
      restX = Math.max(SPAN[0] + 0.1, restX - 0.2);
      return p;
    };
    const freeHand = (): Hand | null => (![...held.values()].includes("front") ? "front" : ![...held.values()].includes("back") ? "back" : null);

    let t0 = 0;
    for (const s of g.shots) {
      const n = s.shotNumber;
      const d = s.durationSeconds;
      const end = t0 + d;
      const text = shotText(s);
      const shot: Shot = { id: `shot-${n}`, scene: sceneId, from: t0, to: end, framing: s.framing };
      if (hasLead) shot.subject = { actor: "lead" };
      if (s.title) shot.title = s.title.slice(0, 120);
      if (s.caption) shot.caption = s.caption.slice(0, 240);
      const motion = s.cameraMotion ?? "static";
      if (motion === "push-in" || motion === "pull-out") shot.move = motion;
      else if (motion !== "static") note(`Shot ${n}: the camera ${motion} is shown as a static camera.`);
      if (s.choreography) note(`Shot ${n}: the choreography line is not translated beat by beat.`);

      // props: declared once per kind; a holdable prop the text holds goes to a free hand of the lead
      for (const p of s.props ?? []) {
        const kind = KINDS[p];
        if (!kind) {
          note(`Shot ${n}: the ${p} has no timeline prop and is left out.`);
          continue;
        }
        propIds.add(p);
        if (held.has(p)) continue;
        const existing = props.find((q) => q.prop === p);
        const carried = heldAtEnd.get(p);
        const hand = hasLead && HOLDABLE.has(p) && HOLDING.test(text) ? freeHand() : null;
        if (!existing && carried && hasLead && ![...held.values()].includes(carried)) {
          // still in hand from the previous scene
          props.push({ prop: p, holder: { actor: "lead", hand: carried } });
          held.set(p, carried);
        } else if (!existing && hand && t0 === 0 && !PICKING.test(text)) {
          props.push({ prop: p, holder: { actor: "lead", hand } });
          held.set(p, hand);
          note(`Shot ${n}: the lead holds the ${p} (${hand} hand) from the start of scene ${gi + 1}.`);
        } else if (hand) {
          // it rests on a table beside the lead until picked up in this shot; a prop never moves before an event
          // moves it, so the rest place can be chosen here. shortcut: one table per scene, later picks use its place.
          let table = props.find((q) => q.prop === "table");
          const lx = Math.round((x.get("lead")! + 0.08 * facing.get("lead")!) * 1000) / 1000;
          if (!table) props.push((table = { prop: "table", at: [lx, 0] }));
          else if (!tableUsed) table.at = [lx, 0];
          tableUsed = true;
          propIds.add("table");
          const on: [number, number] = [table.at?.[0] ?? lx, -0.112];
          if (existing) existing.at = on;
          else props.push({ prop: p, at: on });
          const at = Math.max(t0 + 0.6, walkUntil + 0.1);
          if (at < end - 0.1) {
            push(n, { do: "pick", actor: "lead", prop: p, at, hand });
            held.set(p, hand);
            note(`Shot ${n}: the lead picks the ${p} up from a table beside them (position guessed).`);
          } else note(`Shot ${n}: no time to pick up the ${p}; it stays on the table.`);
        } else if (!existing) {
          props.push({ prop: p, at: restAt() });
          note(`Shot ${n}: the ${p} is placed in the set at a guessed position.`);
        }
      }

      if (hasLead) {
        // pose
        if (s.pose === "walking") {
          let at = Math.max(t0 + 0.2, walkUntil + 0.1);
          if (seated) {
            push(n, { do: "stand", actor: "lead", at });
            seated = false;
            at += 1;
          }
          const lx = x.get("lead")!;
          const dir = lx <= 0 ? 1 : -1;
          const dist = Math.min(0.8, (end - at - 0.35 - 0.24 - 0.1) * 0.22);
          if (dist >= 0.1) {
            const to = Math.round((lx + dir * dist) * 1000) / 1000;
            push(n, { do: "walk", actor: "lead", at, to });
            x.set("lead", to);
            facing.set("lead", dir);
            walkUntil = at + 0.24 + Math.abs(to - lx) / 0.22 + 0.35;
            if (!shot.move) shot.move = "follow";
            note(`Shot ${n}: the lead walks ${dir > 0 ? "right" : "left"} ${dist.toFixed(2)} set units (distance guessed).`);
          } else note(`Shot ${n}: the shot is too short for the walk; the lead stays in place.`);
        } else if (s.pose === "sitting" && !seated) {
          const at = Math.max(t0 + 0.2, walkUntil + 0.1);
          const chair = `chair-${gi + 1}`;
          if (at < end - 0.1 && !props.some((q) => q.prop === chair)) {
            props.push({ prop: chair, at: [x.get("lead")!, 0] });
            propIds.add(chair);
            push(n, { do: "sit", actor: "lead", at, seat: chair });
            seated = true;
            note(`Shot ${n}: a chair is placed where the lead sits.`);
          } else note(`Shot ${n}: the lead cannot sit here (no time or chair); they stay standing.`);
        } else if (s.pose === "talking") {
          const speaker = cast.length > 1 && talks % 2 === 1 ? "second" : "lead";
          const listener = cast.length > 1 ? (speaker === "lead" ? "second" : "lead") : null;
          talks++;
          const line = /"([^"]{1,400})"|“([^”]{1,400})”/u.exec(s.action);
          if (d >= 1) push(n, { do: "say", actor: speaker, at: t0 + 0.3, until: end - 0.3, ...(line ? { line: line[1] ?? line[2]! } : {}) });
          if (listener) {
            push(n, { do: "look", actor: listener, at: t0 + 0.1, until: end, target: { actor: speaker, part: "head" } });
            shot.subject = { actor: speaker };
            if (s.framing !== "wide") shot.ots = listener;
          }
          note(`Shot ${n}: ${speaker} is guessed to be the one speaking${line ? "" : "; the plan gives no line"}.`);
        } else if (s.pose === "hands") note(`Shot ${n}: the hand action is not translated; only held props are shown.`);

        // a gesture becomes a look at a prop of this shot, or at a point in front of the lead
        if (GESTURE.test(text)) {
          const target = (s.props ?? []).find((p) => props.some((q) => q.prop === p && !q.holder) && !held.has(p));
          const f = facing.get("lead")!;
          push(n, { do: "look", actor: "lead", at: t0 + 0.2, until: end, target: target ? { prop: target } : { point: [Math.round((x.get("lead")! + 0.4 * f) * 1000) / 1000, -0.2] } });
          note(`Shot ${n}: the gesture is shown as the lead looking ${target ? `at the ${target}` : "ahead"}.`);
        }
        // reading a held prop
        const readProp = (s.props ?? []).find((p) => held.has(p));
        if (readProp && READING.test(text) && d >= 1.2) push(n, { do: "examine", actor: "lead", prop: readProp, at: t0 + 0.6, until: end - 0.3 });

        // emotions from mood words
        const feel = EMOTIONS.find(([, re]) => re.test(text))?.[0];
        if (feel) {
          for (const a of GROUP.test(text) ? cast.map((c) => c.actor) : ["lead"]) {
            if (emotion.get(a) === feel) continue;
            emotion.set(a, feel);
            push(n, { do: "feel", actor: a, at: t0 + 0.2, emotion: feel });
          }
          note(`Shot ${n}: the emotion "${feel}" is read from mood words.`);
        }
      }
      shots.push(shot);
      t0 = end;
    }
    const exterior = g.setting !== "interior" && g.setting !== "workspace";
    const rain = exterior && g.shots.some((s) => moodOf(shotText(s)) === "rain");
    scenes.push({ id: sceneId, set: g.setting, duration: Math.max(0.5, t0), cast, props, ...(rain ? { conditions: { rain: 0.6 } } : {}), events });
    heldAtEnd = held;
  });
  if (plan.soundNotes || plan.shots.some((s) => s.soundCue)) note("Sound cues and notes are not part of the scene timeline.");

  const KIND_OF = (id: string) => (id.startsWith("chair-") ? "chair" : KINDS[id as SceneProp]!);
  const film: FilmTimeline = {
    format: TIMELINE_FORMAT,
    version: 1,
    title: (opts.title ?? "Converted shot plan").slice(0, 200),
    characters: ACTORS.filter((a) => castIds.has(a)).map((id) => ({ id, name: NAMES[id]! })),
    props: [...propIds].sort().map((id) => ({ id, kind: KIND_OF(id) })),
    sets,
    scenes,
    shots,
  };
  selfCheck(film, shotOf, note);
  return { film: FilmTimeline.parse(film), unknowns };
}

// Drops, one at a time, each guessed event the timeline rejects, until validateTimeline and motionIssues are clean.
function selfCheck(film: FilmTimeline, shotOf: Map<TimelineEvent, number>, note: (s: string) => void) {
  for (;;) {
    const semantic = validateTimeline(film);
    const issues = semantic.length ? semantic : motionIssues(film);
    const issue = issues[0];
    if (!issue) return;
    const m = /^scenes\.(\d+)(?:\.events\.(\d+))?/.exec(issue.path);
    const scene = m ? film.scenes[Number(m[1])] : undefined;
    if (!scene) throw new Error(`plan-to-timeline produced an invalid film: ${issue.code} at ${issue.path}`);
    let index = m![2] !== undefined ? Number(m![2]) : -1;
    if (index < 0 && issue.code === "out-of-reach") {
      // "<actor>'s <hand> hand misses its <why> target at <t> s"
      const r = /^(\S+)'s \w+ hand misses its (\w+) target at ([\d.]+) s/.exec(issue.message);
      if (r) index = scene.events.findIndex((e) => e.do === r[2] && ("actor" in e ? e.actor : e.do === "give" ? e.from : "") === r[1] && "at" in e && Math.abs(e.at - Number(r[3])) < 0.01);
    }
    if (index < 0) {
      // not traceable to one event: the scene keeps its places and props but loses its guessed events
      if (scene.events.length === 0) throw new Error(`plan-to-timeline produced an invalid film: ${issue.code} at ${issue.path}`);
      note(`Scene ${scene.id}: its guessed actions were removed (${issue.code}).`);
      scene.events = [];
      continue;
    }
    const [e] = scene.events.splice(index, 1);
    note(`Shot ${shotOf.get(e!) ?? "?"}: the guessed "${e!.do}" was dropped (${issue.code}).`);
  }
}

// Plan text the studio opens as a timeline film: a short header, what was guessed, and the fenced timeline block.
export function planToTimelineDocument(plan: ParsedShotPlan, opts: { readonly title?: string } = {}): CompiledTimeline & { readonly text: string } {
  const { film, unknowns } = compilePlanToTimeline(plan, opts);
  const text = `# ${film.title} (scene timeline)

Converted from a prose shot plan. Check what the converter guessed:

${unknowns.map((u) => `- ${u}`).join("\n")}

\`\`\`${TIMELINE_FORMAT}
${JSON.stringify(film, null, 2)}
\`\`\`
`;
  return { film, unknowns, text };
}
