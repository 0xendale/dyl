// Tests for scripts/dyl-film.mjs, the checks an agent runs on its own film work.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkTimeline, checkVideo, loadTs, readFilterLog } from "../dyl-film.mjs";

const CLI = new URL("../dyl-film.mjs", import.meta.url).pathname;
const hasFfmpeg = !spawnSync("ffmpeg", ["-version"]).error && !spawnSync("ffprobe", ["-version"]).error;

test("check: a sample film passes, with its metrics and no repair to make", async () => {
  const { SCENARIOS } = await loadTs("../packages/timeline/src/index.ts");
  const report = await checkTimeline(JSON.stringify(SCENARIOS[0].film));
  assert.equal(report.ok, true);
  assert.deepEqual(report.over, []);
  assert.ok(report.metrics.frames > 0);
});

test("check: schema problems, a plan without a timeline, and art that is not registered come back as issues", async () => {
  const bad = await checkTimeline('{"format":"dyl-film-timeline"}');
  assert.equal(bad.ok, false);
  assert.ok(bad.issues.some((i) => i.path === "title" && i.code === "schema"));
  assert.match(bad.repair, /Fix these problems/);
  assert.equal((await checkTimeline("Just prose.")).issues[0].code, "no-timeline");
  const { SCENARIOS } = await loadTs("../packages/timeline/src/index.ts");
  const film = structuredClone(SCENARIOS[0].film);
  film.characters[0].art = "no-such-sheet";
  const art = await checkTimeline(`Plan.\n\n\`\`\`dyl-film-timeline\n${JSON.stringify(film)}\n\`\`\`\n`);
  assert.deepEqual(art.issues.map((i) => i.code), ["unknown-art"]);
});

test("readFilterLog reads black stretches and the integrated loudness from ffmpeg's log", () => {
  const log = "[blackdetect @ 0x1] black_start:0 black_end:0.5 black_duration:0.5\n[blackdetect @ 0x1] black_start:9.2 black_end:12 black_duration:2.8\n[Parsed_ebur128_0 @ 0x2] Summary:\n\n  Integrated loudness:\n    I:         -14.2 LUFS\n";
  assert.deepEqual(readFilterLog(log), { black: [[0, 0.5], [9.2, 12]], cuts: [], loudness: -14.2 });
  assert.deepEqual(readFilterLog("Summary:\n    I:         -inf LUFS"), { black: [], cuts: [], loudness: -Infinity });
  assert.deepEqual(readFilterLog("[Parsed_scdet_1 @ 0x1] lavfi.scd.score: 11.2, lavfi.scd.time: 4.5\n[Parsed_scdet_1 @ 0x1] lavfi.scd.score: 25.6, lavfi.scd.time: 21\n").cuts, [4.5, 21]);
  assert.deepEqual(readFilterLog("Summary:\n    I:         -14.1 LUFS\n\n  True peak:\n    Peak:       -0.4 dBFS\n"), { black: [], cuts: [], loudness: -14.1, peak: -0.4 });
});

test("the command line: usage errors exit 2, a failing check exits 1", () => {
  assert.equal(spawnSync(process.execPath, [CLI, "nope"]).status, 2);
  const dir = mkdtempSync(join(tmpdir(), "dyl-film-"));
  try {
    writeFileSync(join(dir, "t.json"), "{}");
    const r = spawnSync(process.execPath, [CLI, "check", join(dir, "t.json")], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.equal(JSON.parse(r.stdout).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("video: decodes a real clip, flags long black and a broken file, writes a contact sheet", { skip: !hasFfmpeg && "ffmpeg is not installed" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "dyl-film-"));
  try {
    const clip = join(dir, "clip.mp4"), broken = join(dir, "broken.mp4"), sheet = join(dir, "sheet.jpg");
    const made = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=black:s=320x180:d=1,format=yuv420p", "-f", "lavfi", "-i", "testsrc=s=320x180:d=2,format=yuv420p", "-f", "lavfi", "-i", "sine=f=440:d=3", "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v]", "-map", "[v]", "-map", "2:a", "-shortest", clip]);
    assert.equal(made.status, 0, String(made.stderr));
    const ok = checkVideo(clip, { sheet });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(ok.width, 320);
    assert.ok(ok.frames > 0 && ok.audio && Number.isFinite(ok.loudness));
    assert.equal(ok.sheet, sheet);
    assert.ok(ok.black.length >= 1 && ok.black[0][0] === 0);
    writeFileSync(broken, Buffer.from("....ftypisom not a real video"));
    assert.equal(checkVideo(broken).ok, false);
    assert.deepEqual(checkVideo(join(dir, "missing.mp4")).problems, ["no such file"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("retired handoff commands return usage without reading a project", () => {
  for (const command of ["capcut", "shots"]) {
    const run = spawnSync(process.execPath, [CLI, command, "/unknown-fixture"], { encoding: "utf8" });
    assert.equal(run.status, 2, run.stderr);
    assert.doesNotMatch(run.stdout, /dyl-film (?:capcut|shots)/);
  }
});
