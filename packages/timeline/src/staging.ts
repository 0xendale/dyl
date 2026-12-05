import { cameraAt } from "./camera";
import type { FilmTimeline, Shot } from "./schema";
import { solveScene } from "./solve";
import type { Issue } from "./state";

// Staging advice: legal films that read badly. Not errors (a director may break any of these on purpose), but each is
// a common reason a film reads as a slideshow: cutting between two identical framings, losing the subject, or a key
// action (a catch, a hand-over, an opening door, a flight) happening outside the picture.
export function stagingWarnings(film: FilmTimeline, aspect = 9 / 16): Issue[] {
  const out: Issue[] = [];
  const key = (s: Shot) => JSON.stringify([s.scene, s.framing, s.subject ?? null, s.ots ?? null]);
  film.shots.forEach((shot, i) => {
    const prev = film.shots[i - 1];
    if (prev && prev.scene === shot.scene && Math.abs(shot.from - prev.to) < 1 / 30 && key(prev) === key(shot)) {
      out.push({ path: `shots.${i}`, code: "jump-cut", message: `shot ${shot.id} repeats the framing and subject of ${prev.id} across a continuous cut; change the framing, the subject or the angle (over-the-shoulder), or merge the two shots` });
    }
    const scene = film.scenes.find((s) => s.id === shot.scene);
    if (!scene) return;
    const inFrame = (t: number, x: number, y: number) => {
      const cam = cameraAt(film, shot, t, aspect);
      return Math.abs(x - cam.cx) <= (cam.height * aspect) / 2 && Math.abs(y - cam.cy) <= cam.height / 2;
    };
    const subject = shot.subject && "actor" in shot.subject ? shot.subject.actor : null;
    if (subject) {
      const lost = [0.1, 0.5, 0.9].map((k) => shot.from + (shot.to - shot.from) * k).filter((t) => {
        const a = solveScene(film, shot.scene, t).actors.find((x) => x.actor === subject);
        return a && !inFrame(t, a.head[0], a.head[1] + (shot.framing === "wide" ? 0.15 : 0));
      });
      if (lost.length) out.push({ path: `shots.${i}`, code: "subject-off-frame", message: `in shot ${shot.id} ${subject} is out of the picture at ${lost.map((t) => t.toFixed(1)).join(", ")} s` });
    }
    for (const e of scene.events) {
      const t = "at" in e ? e.at : null;
      if (t === null || t < shot.from || t > shot.to) continue;
      const f = solveScene(film, shot.scene, t);
      const where = (): [number, number] | null => {
        if (e.do === "fly" || e.do === "catch" || e.do === "pick" || e.do === "give" || e.do === "open" || e.do === "place") {
          const p = f.props.find((x) => x.prop === e.prop);
          return p ? [p.x, p.y] : null;
        }
        return null;
      };
      const at = where();
      if (at && shot.framing !== "close" && !inFrame(t, at[0], at[1])) {
        out.push({ path: `shots.${i}`, code: "action-off-frame", message: `the ${e.do} of ${"prop" in e ? e.prop : "a prop"} at ${t.toFixed(2)} s happens outside shot ${shot.id}; make it the subject or frame it` });
      }
    }
  });
  return out;
}
