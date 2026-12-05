#!/usr/bin/env node
// film-bench: run the v0.2.0 benchmarks (A–E) on the agent engines the studio uses, then score them blind.
// Every run is a real sandboxed video job (scripts/lib/film-jobs.mjs) and costs agent quota: run only when approved.
//
//   node scripts/film-bench.mjs run <A|B|C|D|E> --lib <lemo-opuscar> --out <dir> [--engine claude|codex] [--effort high] [--runs 3]
//   node scripts/film-bench.mjs blind <out>     copies every film under a random name, with a score sheet (scores.csv)
//   node scripts/film-bench.mjs report <out>    joins the filled score sheet with the runs: weighted score per engine
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkVideo } from "./dyl-film.mjs";
import { castCandidates, readMember } from "./lib/film-cast.mjs";
import { lemoEngine } from "./lib/film-jobs.mjs";

const BRIEF = (title, seconds, story) => `# Video job: ${title}\n\nLength: about ${seconds} seconds. Frame: 16:9. Language for any words on screen or spoken: English.\n\n## The film's brief\n\n${story}\n`;
// The five benchmarks of the v0.2.0 report (§14). Each is one job, except D (two episodes, the second reusing the cast)
// and E (the same beat in four looks).
export const BENCHMARKS = {
  A: { name: "Atmosphere", jobs: [{ style: "watercolor", brief: BRIEF("Fog", 20, "Night. Two people meet under a single street lamp on a foggy cobbled street. One arrives late; they stand apart, then share the lamp's light. The fog, the lamp and the depth of the street carry the mood. No words.") }] },
  B: { name: "Emotional acting", jobs: [{ style: "impasto", brief: BRIEF("The Letter", 15, "An old clockmaker at his bench opens a watch and finds a folded note in his late wife's handwriting. We watch his face as he reads it: the moment he recognises the hand, the hold, and what he does next. No dialogue; the acting must carry it.") }] },
  C: { name: "Physical action", jobs: [{ style: "ink-wash", brief: BRIEF("The Kite", 15, "A child chases a runaway kite along a windy hilltop, leaps for its string, misses, tumbles in the grass, and catches it as it dips. Weight, arcs and contact must read clearly. No words.") }] },
  D: { name: "Continuity", jobs: [
    { style: "paper-popup", brief: BRIEF("Lighthouse, part 1", 15, "A lighthouse keeper and her small dog climb the tower stairs at dusk and light the lamp. Episode 1 of 2: design the keeper, the dog and the lighthouse so they can return.") },
    { style: "paper-popup", brief: BRIEF("Lighthouse, part 2", 15, "Episode 2 of 2: the same keeper and dog at dawn, putting the lamp out and walking down to the shore. They and the lighthouse must look exactly as in episode 1."), reuseCast: true },
  ] },
  E: { name: "Artistic diversity", jobs: ["watercolor", "paper-popup", "impasto", "ink-wash"].map((style) => ({ style, brief: BRIEF("First Snow", 10, "A child at a window sees the first snowflake of the year land on the glass, and presses a hand to it. No words.") })) },
};
// The rubric and weights of the report (§13): 95 points scored by the owner, 5 for passing dyl-film's technical gate.
export const RUBRIC = { design: 15, acting: 20, mechanics: 10, composition: 15, lighting: 10, style: 10, continuity: 10, sound: 5 };
export const GATE_POINTS = 5;

// Runs one benchmark `runs` times. `engine` is injectable for tests; by default it is the studio's sandboxed runner.
export async function runBench(id, { lib, out, engine: name = "claude", effort, runs = 1, makeEngine = lemoEngine, now = () => Date.now() }) {
  const bench = BENCHMARKS[id];
  if (!bench) throw new Error(`unknown benchmark ${id}`);
  const engine = makeEngine({ lib, ...(name === "codex" ? { codexBin: "codex", ...(effort ? { effort } : {}) } : {}) });
  const results = [];
  for (let r = 1; r <= runs; r++) {
    let previous = null;
    for (const [j, job] of bench.jobs.entries()) {
      const dir = join(out, `${id}-${name}${effort ? `-${effort}` : ""}-run${r}-job${j + 1}-${job.style}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "JOB.md"), job.brief);
      // D's second episode gets the first one's cast, the way an approved cast is staged in the studio
      if (job.reuseCast && previous) for (const key of castCandidates(previous)) for (const { path, bytes } of readMember(join(previous, "cast", key))) {
        mkdirSync(join(dir, "cast", key, "code"), { recursive: true });
        writeFileSync(join(dir, "cast", key, ...path.split("/")), bytes);
      }
      const started = now(), log = [];
      const outcome = await new Promise((done) => engine.start({ dir, style: { id: job.style, name: job.style }, log: (l) => log.push(l), done: (ok, why) => done({ ok, why: why ?? null }) }));
      const video = existsSync(join(dir, "final.mp4")) ? checkVideo(join(dir, "final.mp4"), { sheet: join(dir, "contact.jpg") }) : { ok: false, problems: ["no final.mp4"] };
      const result = { bench: id, engine: name, effort: effort ?? null, run: r, job: j + 1, style: job.style, dir, seconds: Math.round((now() - started) / 1000), ...outcome, gate: video.ok, video, cast: castCandidates(dir), log: log.slice(-5) };
      writeFileSync(join(dir, "result.json"), `${JSON.stringify(result, null, 1)}\n`);
      results.push(result);
      previous = dir;
    }
  }
  return results;
}

const resultsIn = (out) => readdirSync(out).filter((n) => existsSync(join(out, n, "result.json"))).sort().map((n) => JSON.parse(readFileSync(join(out, n, "result.json"), "utf8")));

// Copies each finished film under a random name so the scorer cannot tell the engine; the key stays in blind/key.json.
export function blind(out, rand = () => randomBytes(4).toString("hex")) {
  const dir = join(out, "blind");
  mkdirSync(dir, { recursive: true });
  const key = {};
  for (const r of resultsIn(out).filter((x) => existsSync(join(x.dir, "final.mp4")))) {
    const name = rand();
    key[name] = r.dir;
    copyFileSync(join(r.dir, "final.mp4"), join(dir, `${name}.mp4`));
  }
  const names = Object.keys(key).sort();
  writeFileSync(join(dir, "key.json"), `${JSON.stringify(key, null, 1)}\n`);
  writeFileSync(join(dir, "scores.csv"), `${["film", ...Object.keys(RUBRIC)].join(",")}\n${names.map((n) => `${n}${",".repeat(Object.keys(RUBRIC).length)}`).join("\n")}\n`);
  return names;
}

// Each criterion is scored 1–5 by the owner; the weighted score is out of 100. A film that failed the gate scores 0.
export function report(out) {
  const dir = join(out, "blind"), key = JSON.parse(readFileSync(join(dir, "key.json"), "utf8"));
  const [head, ...rows] = readFileSync(join(dir, "scores.csv"), "utf8").trim().split("\n").map((l) => l.split(","));
  const byDir = new Map(resultsIn(out).map((r) => [r.dir, r]));
  const scored = rows.filter((row) => row.slice(1).every((v) => /^[1-5]$/.test(v.trim()))).map((row) => {
    const r = byDir.get(key[row[0]]);
    const weighted = r?.gate ? GATE_POINTS + head.slice(1).reduce((s, c, i) => s + ((Number(row[i + 1]) - 1) / 4) * (RUBRIC[c] ?? 0), 0) : 0;
    return { ...r, score: Math.round(weighted * 10) / 10 };
  });
  const groups = {};
  for (const s of scored) (groups[`${s.bench}/${s.engine}${s.effort ? `-${s.effort}` : ""}`] ??= []).push(s);
  return Object.fromEntries(Object.entries(groups).map(([k, list]) => [k, {
    films: list.length,
    meanScore: Math.round((list.reduce((a, s) => a + s.score, 0) / list.length) * 10) / 10,
    gatePass: list.filter((s) => s.gate).length,
    meanSeconds: Math.round(list.reduce((a, s) => a + s.seconds, 0) / list.length),
  }]));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, a, ...rest] = process.argv.slice(2);
  const opt = (k) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : undefined);
  if (cmd === "run" && a && opt("--lib") && opt("--out")) {
    const results = await runBench(a, { lib: opt("--lib"), out: opt("--out"), engine: opt("--engine") ?? "claude", effort: opt("--effort"), runs: Number(opt("--runs") ?? 1) });
    console.log(JSON.stringify(results.map(({ dir, ok, why, gate, seconds, cast }) => ({ dir, ok, why, gate, seconds, cast })), null, 1));
  } else if (cmd === "blind" && a) console.log(blind(a).join("\n"));
  else if (cmd === "report" && a) console.log(JSON.stringify(report(a), null, 1));
  else {
    console.error("usage: film-bench run <A|B|C|D|E> --lib <dir> --out <dir> [--engine claude|codex] [--effort high] [--runs 3] | blind <out> | report <out>");
    process.exitCode = 2;
  }
}
