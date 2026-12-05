// Tests for scripts/film-bench.mjs: runs, the cast hand-off of benchmark D, blind scoring and the report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BENCHMARKS, blind, GATE_POINTS, report, RUBRIC, runBench } from "../film-bench.mjs";
import { lemoEngine } from "../lib/film-jobs.mjs";

// an engine that "makes" each film by leaving a broken final.mp4 (no ffmpeg needed) and, on episode 1, a cast member
function fakeEngine(seen) {
  return () => ({
    start({ dir, style, done }) {
      seen.push({ dir, style: style.id, brief: readFileSync(join(dir, "JOB.md"), "utf8") });
      writeFileSync(join(dir, "final.mp4"), "not a video");
      const member = join(dir, "cast", "keeper");
      mkdirSync(join(member, "code"), { recursive: true });
      writeFileSync(join(member, "design.md"), "# keeper\nYellow coat.");
      writeFileSync(join(member, "sheet.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
      writeFileSync(join(member, "code", "keeper.js"), "export const keeper = 1;");
      setImmediate(() => done(true));
    },
  });
}

test("every benchmark has jobs with a style and a brief, and the rubric weighs 100", () => {
  assert.deepEqual(Object.keys(BENCHMARKS), ["A", "B", "C", "D", "E"]);
  for (const b of Object.values(BENCHMARKS)) for (const j of b.jobs) assert.ok(j.style && j.brief.startsWith("# Video job:"));
  assert.equal(Object.values(RUBRIC).reduce((a, b) => a + b, 0) + GATE_POINTS, 100);
  assert.throws(() => lemoEngine({ lib: "/lib", effort: "high" }), /Codex setting/);
  assert.throws(() => lemoEngine({ lib: "/lib", codexBin: "codex", effort: "max; rm" }), /Codex setting/);
  let args = null;
  lemoEngine({ lib: "/lib", codexBin: "codex", effort: "high", spawn: (_bin, a) => { args = a; return { on: () => undefined, stdout: { on: () => undefined } }; } }).start({ dir: "/tmp", style: { id: "s", name: "S" }, log: () => undefined, done: () => undefined });
  assert.deepEqual(args.slice(0, 5), ["-a", "never", "-c", "model_reasoning_effort=high", "exec"]);
});

test("benchmark D hands episode 1's cast to episode 2; blind names hide the engine; the report weighs the scores", async () => {
  const out = mkdtempSync(join(tmpdir(), "film-bench-"));
  try {
    const seen = [];
    const results = await runBench("D", { lib: "/lib", out, runs: 1, makeEngine: fakeEngine(seen) });
    assert.deepEqual(results.map((r) => [r.job, r.ok, r.gate]), [[1, true, false], [2, true, false]]);
    assert.equal(readFileSync(join(results[1].dir, "cast", "keeper", "design.md"), "utf8"), "# keeper\nYellow coat.");
    assert.match(seen[1].brief, /Episode 2 of 2/);
    const names = blind(out, (() => { let n = 0; return () => `film${++n}`; })());
    assert.deepEqual(names, ["film1", "film2"]);
    assert.equal(readFileSync(join(out, "blind", "film1.mp4"), "utf8"), "not a video");
    const sheet = readFileSync(join(out, "blind", "scores.csv"), "utf8");
    assert.ok(!sheet.includes("claude"));
    writeFileSync(join(out, "blind", "scores.csv"), `film,${Object.keys(RUBRIC).join(",")}\nfilm1,5,5,5,5,5,5,5,5\nfilm2,3,3,3,3,3,3,3,\n`);
    // film1 failed the technical gate, so it scores 0; film2 is not fully scored, so it is left out
    assert.deepEqual(report(out), { "D/claude": { films: 1, meanScore: 0, gatePass: 0, meanSeconds: 0 } });
    // with the gate passed, all 5s is 100
    const r1 = JSON.parse(readFileSync(join(results[0].dir, "result.json"), "utf8"));
    writeFileSync(join(results[0].dir, "result.json"), JSON.stringify({ ...r1, gate: true }));
    assert.equal(report(out)["D/claude"].meanScore, 100);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
