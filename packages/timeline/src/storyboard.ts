import { z } from "zod";
import { FilmTimeline, TIMELINE_FORMAT, TIMELINE_VERSION, type Emotion, type TimelineEvent } from "./schema";
import { THROUGH_SECONDS, WALK_SPEED } from "./state";

// A drawn storyboard as a film: each panel is read (by a person or a vision model) into a few facts — where it is,
// how tight it is framed, who is where doing what — and this file turns those facts into a timeline
// deterministically. The solver then fills in all motion between the panels. Facts are untrusted input: parse them
// with `StoryboardFacts` first.

export const SETTINGS = ["street", "doorway", "room"] as const;
export const PANEL_ACTIONS = ["stand", "walk", "sit", "give", "read", "look", "go-in", "come-out"] as const;
const Label = z.string().trim().toLowerCase().min(1).max(40);
export const PanelFacts = z.object({
  setting: z.enum(SETTINGS),
  framing: z.enum(["wide", "medium", "close", "insert"]),
  people: z.array(z.object({
    who: Label,
    // where across the panel, 0 left … 1 right
    x: z.number().min(0).max(1),
    facing: z.enum(["left", "right", "camera", "away"]),
    action: z.enum(PANEL_ACTIONS),
    // who the action is aimed at (giving to, looking at, walking towards)
    toward: Label.optional(),
    // what they hold or hand over, if anything
    holds: z.enum(["umbrella", "letter", "book", "cup"]).optional(),
    feeling: z.enum(["neutral", "happy", "sad", "surprised", "warm", "tense", "curious"]).optional(),
  })).max(4),
});
export type PanelFacts = z.infer<typeof PanelFacts>;
export const StoryboardFacts = z.object({ title: z.string().max(120), panels: z.array(PanelFacts).min(1).max(40) });
export type StoryboardFacts = z.infer<typeof StoryboardFacts>;

const PLATES = { street: "riverside-street", doorway: "doorway-street", room: "window-room" } as const;
const SHEETS = ["traveler", "friend"] as const;
// how much of the set a panel of each framing shows across, to place what is drawn at panel x
const ACROSS = { wide: 1.2, medium: 0.6, close: 0.3, insert: 0.2 } as const;
const HOLD = { wide: 3.2, medium: 3, close: 2.6, insert: 2 } as const; // seconds a panel stays on screen at least
const DOOR = { at: 0, width: 0.15 } as const; // the doorway painted on the doorway plate
const DOOR_CENTRE = DOOR.at + DOOR.width / 2;
const key = (s: string) => s.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "someone";
const VERB = { stand: "stands", walk: "walks", sit: "sits down", give: "hands over", read: "reads", look: "looks", "go-in": "goes in through the door", "come-out": "comes out of the door" } as const;
const walkSeconds = (d: number) => Math.abs(d) / WALK_SPEED + 0.35;

export function storyboardToTimeline(input: StoryboardFacts): FilmTimeline {
  const facts = StoryboardFacts.parse(input);
  const names = [...new Set(facts.panels.flatMap((p) => p.people.map((q) => q.who)))];
  const id = new Map(names.map((n, i) => [n, `${key(n)}-${i + 1}`.slice(0, 40)]));
  const characters = names.map((n, i) => ({ id: id.get(n)!, name: n, ...(SHEETS[i] ? { art: SHEETS[i] } : {}) }));
  const propKinds = new Set(facts.panels.flatMap((p) => p.people.flatMap((q) => (q.holds ? [q.holds] : []))));
  const props: FilmTimeline["props"] = [...propKinds].map((k) => ({ id: k, kind: k, ...(k === "letter" ? { art: "folded-letter" } : {}) }));

  // consecutive panels in one setting are one scene
  const groups: PanelFacts[][] = [];
  for (const p of facts.panels) {
    const last = groups[groups.length - 1];
    if (last && last[0]!.setting === p.setting) last.push(p);
    else groups.push([p]);
  }
  const usedSets = new Set<string>();
  const scenes: FilmTimeline["scenes"] = [];
  const shots: FilmTimeline["shots"] = [];
  let needsDoor = false, needsChair = false;

  groups.forEach((panels, gi) => {
    const setting = panels[0]!.setting;
    usedSets.add(setting);
    const sceneId = `scene-${gi + 1}`;
    const events: TimelineEvent[] = [];
    const cast = new Map<string, { x: number; facing: 1 | -1; emotion?: Emotion; inside: boolean }>();
    const where = new Map<string, number>(); // where each person is (set x) as the panels go by
    const seated = new Set<string>();
    const free = new Map<string, number>(); // when each person has finished their last action
    const sceneProps: FilmTimeline["scenes"][number]["props"] = [];
    let chairX: number | null = null, doorOpen = false;
    let t = 0;

    const openDoor = (who: string, at: number) => {
      if (doorOpen) return;
      doorOpen = true;
      needsDoor = true;
      events.push({ do: "open", actor: who, prop: "door", at: Math.max(0, at) });
    };
    panels.forEach((panel, pi) => {
      const start = t;
      let end = start + HOLD[panel.framing];
      const place = (px: number) => (px - 0.5) * ACROSS[panel.framing];
      // where the drawing puts someone: beside whoever they walk or give to (within reach), else at the panel x
      const goalOf = (p: PanelFacts["people"][number]): number => {
        const towards = p.toward ? id.get(p.toward) : undefined;
        const goal = place(p.x);
        if (!towards || !where.has(towards) || (p.action !== "walk" && p.action !== "give")) return goal;
        return where.get(towards)! + (goal >= where.get(towards)! ? 0.2 : -0.2);
      };
      // who is first seen walking comes in from just outside the shot behind them; everyone else starts where drawn
      for (const p of panel.people) {
        const a = id.get(p.who)!;
        const facing: 1 | -1 = p.facing === "left" ? -1 : 1;
        if (!cast.has(a)) {
          const comesOut = p.action === "come-out";
          const x = comesOut ? DOOR_CENTRE : p.action === "walk" ? goalOf(p) - facing * 0.45 : place(p.x);
          // waiting behind the door, they face its handle (on the latch side, to the right) to open it
          cast.set(a, { x, facing: comesOut ? 1 : facing, inside: comesOut, ...(p.feeling && p.feeling !== "neutral" ? { emotion: p.feeling } : {}) });
          where.set(a, x);
          free.set(a, 0);
          // a prop drawn in two people's hands is given to the first only
          if (p.holds && !sceneProps.some((s) => s.prop === p.holds)) sceneProps.push({ prop: p.holds, holder: { actor: a, hand: "front" } });
        }
      }
      for (const p of panel.people) {
        const a = id.get(p.who)!;
        let at = Math.max(start + (pi === 0 ? 0.4 : 0.2), free.get(a)!);
        const towards = p.toward ? id.get(p.toward) : undefined;
        const hold = (s: number) => { at += s; };
        let goal = goalOf(p);
        if (p.action === "sit") goal = chairX ??= goal;
        if (p.action === "go-in") goal = DOOR_CENTRE - 0.01;
        if (p.action === "come-out") {
          if (cast.get(a)!.inside) {
            // the door opens in this panel (from inside), then they step out
            if (!doorOpen) openDoor(a, at), hold(0.8);
            events.push({ do: "through", actor: a, prop: "door", at, way: "out" });
            cast.get(a)!.inside = false;
            at += THROUGH_SECONDS;
          }
          goal = where.get(a)!;
        }
        // a close-up crops the scene, so where someone is drawn in it says nothing about where they stand; nobody walks
        // from a seat
        const moves = p.action === "walk" || p.action === "go-in" || p.action === "sit" || panel.framing === "wide" || panel.framing === "medium";
        if (moves && !seated.has(a) && Math.abs(goal - where.get(a)!) > 0.06 && p.action !== "come-out") {
          events.push({ do: "walk", actor: a, at, to: goal });
          at += walkSeconds(goal - where.get(a)!);
          where.set(a, goal);
        }
        if (p.action === "sit" && !seated.has(a)) {
          seated.add(a);
          needsChair = true;
          events.push({ do: "sit", actor: a, at: at + 0.1, seat: "chair" });
          hold(1.1);
        } else if (p.action === "give" && towards && p.holds) {
          events.push({ do: "give", from: a, to: towards, prop: p.holds, at: at + 0.6 });
          hold(1.4);
        } else if (p.action === "read" && p.holds) {
          events.push({ do: "examine", actor: a, prop: p.holds, at: at + 0.2, until: at + 2.4 });
          hold(2.6);
        } else if (p.action === "look" && towards && where.has(towards)) {
          events.push({ do: "look", actor: a, at, until: at + 2, target: { actor: towards, part: "head" } });
        } else if (p.action === "go-in") {
          // at the door: open it if it is still shut (within reach now), then step through
          if (!doorOpen) hold(0.1), openDoor(a, at), hold(0.7);
          events.push({ do: "through", actor: a, prop: "door", at: at + 0.1, way: "in" });
          hold(THROUGH_SECONDS + 0.2);
        }
        if (p.feeling && p.feeling !== "neutral") events.push({ do: "feel", actor: a, at: Math.max(start, at - 0.5), emotion: p.feeling });
        free.set(a, at);
        end = Math.max(end, at + 0.6);
      }
      // one person in the panel is its subject; several are framed together
      const only = panel.people.length === 1 ? id.get(panel.people[0]!.who) : undefined;
      // a panel framed like the one before it continues that shot (cutting between the two would be a jump cut)
      const prev = shots[shots.length - 1];
      if (prev && pi > 0 && prev.framing === panel.framing && (prev.subject && "actor" in prev.subject ? prev.subject.actor : undefined) === only && end - prev.from <= 15) prev.to = +end.toFixed(2);
      else shots.push({ id: `shot-${shots.length + 1}`, scene: sceneId, from: +start.toFixed(2), to: +end.toFixed(2), framing: panel.framing, ...(only ? { subject: { actor: only } } : {}) });
      t = end;
    });
    if (chairX !== null) sceneProps.push({ prop: "chair", at: [chairX, 0] }, { prop: "table", at: [chairX + 0.19, 0] });
    if (setting === "doorway" && (needsDoor || events.some((e) => e.do === "through"))) sceneProps.push({ prop: "door", at: [DOOR.at, 0] });
    scenes.push({
      id: sceneId, set: setting, duration: +(t + 0.4).toFixed(2),
      cast: [...cast].map(([actor, c]) => ({ actor, x: c.x, facing: c.facing, ...(c.emotion ? { emotion: c.emotion } : {}) })),
      props: sceneProps, events,
    });
  });
  if (needsDoor) props.push({ id: "door", kind: "door", size: [DOOR.width, 0.37] });
  if (needsChair) props.push({ id: "chair", kind: "chair" }, { id: "table", kind: "table" });
  const LIGHT = { street: { key: "left", warmth: 0.3, level: 0.66 }, doorway: { key: "right", warmth: 0.6, level: 0.75 }, room: { key: "left", warmth: 0.6, level: 0.8 } } as const;
  const sets: FilmTimeline["sets"] = [...usedSets].map((s) => ({ id: s, plate: PLATES[s as keyof typeof PLATES], interior: s === "room", span: [-1.1, 1.1], light: { ...LIGHT[s as keyof typeof LIGHT] } }));
  return FilmTimeline.parse({ format: TIMELINE_FORMAT, version: TIMELINE_VERSION, title: facts.title, characters, props, sets, scenes, shots });
}

// Reads that cannot be right, for the person confirming them to fix: one person drawn twice, an action aimed at
// nobody in the storyboard, a door where the setting has none, something read or handed over that nobody holds.
export function storyboardIssues(input: StoryboardFacts): string[] {
  const facts = StoryboardFacts.parse(input);
  const people = new Set(facts.panels.flatMap((p) => p.people.map((q) => q.who)));
  const out: string[] = [];
  facts.panels.forEach((p, i) => {
    const n = i + 1;
    const seen = new Set<string>();
    for (const q of p.people) {
      if (seen.has(q.who)) out.push(`panel ${n}: two people are both called "${q.who}"; give each person their own name`);
      seen.add(q.who);
      if (q.toward && !people.has(q.toward)) out.push(`panel ${n}: ${q.who} ${VERB[q.action]} towards "${q.toward}", who is nobody in the storyboard`);
      if ((q.action === "go-in" || q.action === "come-out") && p.setting !== "doorway") out.push(`panel ${n}: ${q.who} uses a door, but the setting is a ${p.setting}`);
      if ((q.action === "read" || q.action === "give") && !q.holds) out.push(`panel ${n}: ${q.who} ${q.action === "read" ? "reads" : "hands over"} something, but holds nothing`);
      if (q.action === "give" && !q.toward) out.push(`panel ${n}: ${q.who} hands something over to nobody`);
    }
  });
  return out;
}

// What was read, one line per panel, for the person to confirm or correct before anything is solved.
export function describeStoryboard(input: StoryboardFacts): string[] {
  const facts = StoryboardFacts.parse(input);
  const side = (x: number) => (x < 0.36 ? "on the left" : x > 0.64 ? "on the right" : "in the middle");
  const people = new Set(facts.panels.flatMap((p) => p.people.map((q) => q.who)));
  return facts.panels.map((p, i) => `${i + 1}. ${p.framing} shot, ${p.setting}: ` + (p.people.length ? p.people.map((q) => `${q.who} ${side(q.x)} ${VERB[q.action]}${q.toward && people.has(q.toward) ? ` towards ${q.toward}` : ""}${q.holds ? ` with the ${q.holds}` : ""}${q.feeling && q.feeling !== "neutral" ? ` (${q.feeling})` : ""}`).join("; ") : "nobody"));
}
