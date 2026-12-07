// Tests for scripts/lib/film-jobs.mjs (the video-job host and its engines) and its routes in film-companion.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { B1_ID, checkB1Snapshot, kaomeiB1Engine, prepareB1, readB1PreviewBinding } from "../lib/kaomei-b1.mjs";
import { createCompanion } from "../lib/film-companion.mjs";
import { createFilm, episodePlan, initWorkspace } from "../lib/film-project.mjs";
import { writeStylePlan } from "../../apps/web/src/lib/style-plan.mjs";
import { BLOBS_DIR, createResourceStore, inspectResources, RESOURCES } from "../lib/film-resources.mjs";
import { acquireLock, releaseLock } from "../lib/script-materials.mjs";
import { castCandidates, createCastStore } from "../lib/film-cast.mjs";
import { PAINTED_CRAFT, PAINTED_STYLE, SATISFYING_STYLE, findWhisper, paintedPrompt, createJobHost, JOB_LIMITS, JOB_LOCK, JOBS_DIR, jobEnv, lemoClaudeSettings, lemoEngine, lemoStyles, readCodexJobFrame, readLemoFrame } from "../lib/film-jobs.mjs";

const ORIGIN = "http://127.0.0.1:3293";
const mp4 = (size = 64) => {
  const b = Buffer.alloc(size, 7);
  b.writeUInt32BE(24, 0);
  b.write("ftypisom", 4, "latin1");
  return b;
};
let ids = 0;
const newId = () => `${String(++ids).padStart(8, "0")}-0000-4000-8000-000000000000`;
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "film-jobs-"));
  const ws = join(dir, "ws");
  initWorkspace(ws);
  const film = createFilm(ws, { title: "Windless", brief: Buffer.from("A paper kid tries to fly a kite.") }).id;
  return { dir, ws, film, done: () => rmSync(dir, { recursive: true, force: true }) };
}
// an engine the test drives by hand: it records each start and lets the test finish it
function fakeEngine() {
  const runs = [];
  return {
    runs,
    id: "fake",
    label: "Fake",
    runsOn: "this test",
    styles: () => [{ id: "paper", name: "Paper Pop-up Book", group: "3D", line: "" }],
    start(ctx) {
      const run = { ...ctx, stopped: false };
      runs.push(run);
      return { stop: () => (run.stopped = true) };
    },
  };
}
const request0 = { engine: "fake", style: "paper", seconds: 30, aspect: "16:9", language: "en", notes: "Make it funny." };

test("saved style decisions gate production and are checked again before start", () => {
  const t = setup(), engine = { ...fakeEngine(), id: "lemo-opuscar", capabilities: { inputs: ["plan"] } };
  const b1 = { ...fakeEngine(), id: "kaomei-b1", styles: () => [{ id: "b1", name: "Minimal Line Art" }] };
  const single = { main: "paper", rationale: "The kite is folded paper.", continuity: "", sections: [
    { start: 0, end: 10, beat: "The kite leaves the hand." }, { start: 10, end: 30, beat: "Wind lifts the tail." },
  ] };
  const input = { ...request0, engine: engine.id };
  const save = (plan) => episodePlan(t.ws, t.film, { text: writeStylePlan("Track the tail.", plan), expected: episodePlan(t.ws, t.film).revision });
  const hasCategory = (category) => (error) => error.category === category;
  try {
    const host = createJobHost({ probe: () => true, workspace: t.ws, engines: [engine, b1], newId });
    assert.doesNotMatch(host.preview(t.film, input).text, /Saved style direction/);
    assert.throws(() => host.preview(t.film, { ...input, stylePlan: { ...single, main: "B10" } }), hasCategory("style-plan-unknown"));
    assert.throws(() => host.preview(t.film, { ...input, stylePlan: single }), hasCategory("style-plan-unsaved"));
    save(single);
    const preview = host.preview(t.film, { ...input, stylePlan: single });
    assert.match(preview.text, /Saved style direction[\s\S]*Main style: paper[\s\S]*Wind lifts the tail/);
    assert.throws(() => host.preview(t.film, { ...input, seconds: 31 }), hasCategory("style-plan-timing"));
    const mixed = { ...single, continuity: "Same kite, ink, captions and narrator.", sections: [single.sections[0], { ...single.sections[1], style: "B9", reason: "Diagram the wind." }] };
    save(mixed);
    assert.throws(() => host.preview(t.film, input), hasCategory("style-plan-mixed"));
    assert.throws(() => host.start(t.film, { contextId: preview.contextId }), hasCategory("style-plan-unsaved"));
    assert.throws(() => host.preview(t.film, { ...input, stylePlan: mixed, inputs: { plan: writeStylePlan("Different in payload.", single) } }), hasCategory("style-plan-unsaved"));
    save({ ...single, main: "B9" });
    assert.throws(() => host.preview(t.film, input), hasCategory("style-plan-planning-only"));
    save({ ...single, main: "B1" });
    assert.throws(() => host.preview(t.film, input), hasCategory("style-plan-format"));
    assert.throws(() => host.preview(t.film, { ...input, aspect: "9:16" }), hasCategory("style-plan-selection"));
    const withoutB1 = createJobHost({ probe: () => true, workspace: t.ws, engines: [engine], newId });
    assert.throws(() => withoutB1.preview(t.film, { ...input, aspect: "9:16" }), hasCategory("style-plan-runtime"));
    assert.equal(engine.runs.length + b1.runs.length, 0);
  } finally {
    t.done();
  }
});

test("lemoStyles reads the operator's library and skips what is not a style", () => {
  const t = setup();
  try {
    const lib = join(t.dir, "lib");
    for (const [slug, json] of [["paper-popup", { en: "Paper Pop-up Book", category_en: "3D & Miniature", line: "A pop-up book.", uses: ["Children's books", 7] }], ["manga", { en: "Manga Panels", category_en: "Cartoons", needs: ["image-generation"] }], ["broken", "{"], ["_template", { en: "x" }]]) {
      mkdirSync(join(lib, "styles", slug), { recursive: true });
      writeFileSync(join(lib, "styles", slug, "style.json"), typeof json === "string" ? json : JSON.stringify(json));
    }
    writeFileSync(join(lib, "styles", "paper-popup", "poster.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]));
    assert.deepEqual(lemoStyles(lib), [
      { id: "paper-popup", name: "Paper Pop-up Book", group: "3D & Miniature", line: "A pop-up book.", uses: ["Children's books"], poster: true, link: "https://lemomo-ai.github.io/lemo-opuscar/styles/paper-popup/" },
      { id: "manga", name: "Manga Panels", group: "Cartoons", line: "", uses: [], poster: false, link: "https://lemomo-ai.github.io/lemo-opuscar/styles/manga/", needs: "image-generator" },
    ]);
    // posters: served only for a style of the engine, only as a JPEG; the fetch command is offered while some are missing
    const host = createJobHost({ probe: () => true, workspace: t.ws, engines: [lemoEngine({ lib })] });
    assert.deepEqual([...host.poster("lemo-opuscar", "paper-popup")], [0xff, 0xd8, 0xff, 0xe0, 1, 2]);
    assert.throws(() => host.poster("lemo-opuscar", "manga"), (e) => e.category === "output-unavailable");
    assert.throws(() => host.poster("lemo-opuscar", "../paper-popup"), (e) => e.category === "output-unavailable");
    assert.throws(() => host.poster("other", "paper-popup"), (e) => e.category === "output-unavailable");
    assert.match(host.engines()[0].postersCommand, /ls-files ':\(glob\)styles\/\*\/poster\.jpg'.*sparse-checkout add --stdin/);
    writeFileSync(join(lib, "styles", "manga", "poster.jpg"), "not a jpeg");
    assert.equal(host.engines()[0].postersCommand, undefined);
    assert.throws(() => host.poster("lemo-opuscar", "manga"), (e) => e.category === "output-unavailable");
    assert.deepEqual(lemoStyles(join(t.dir, "nothing")), []);
  } finally {
    t.done();
  }
});

test("a job: the exact brief is previewed, started once, finished with a served video", () => {
  const t = setup(), engine = fakeEngine();
  try {
    const host = createJobHost({ probe: () => true, workspace: t.ws, engines: [engine], newId, now: () => new Date("2026-11-27T10:00:00Z") });
    const p = host.preview(t.film, request0);
    assert.match(p.text, /# Video job: Windless/);
    assert.match(p.text, /Style: Paper Pop-up Book/);
    assert.match(p.text, /A paper kid tries to fly a kite\./);
    assert.match(p.text, /Make it funny\./);
    const job = host.start(t.film, { contextId: p.contextId });
    assert.equal(job.status, "running");
    const dir = join(t.ws, "films", t.film, JOBS_DIR, job.id);
    assert.equal(readFileSync(join(dir, "JOB.md"), "utf8"), `${p.text}\n`);
    assert.equal(engine.runs[0].brief, p.text);
    // one job at a time, and a preview is used once
    assert.throws(() => host.start(t.film, { contextId: p.contextId }), (e) => e.category === "preview-unknown");
    assert.throws(() => host.start(t.film, { contextId: host.preview(t.film, request0).contextId }), (e) => e.category === "job-running");
    engine.runs[0].log("Treatment written.");
    writeFileSync(join(dir, "final.mp4"), mp4());
    engine.runs[0].done(true);
    const done = host.get(t.film, job.id);
    assert.equal(done.status, "done");
    assert.equal(done.video, true);
    assert.deepEqual(done.log, ["Treatment written."]);
    assert.deepEqual(host.file(t.film, job.id, "video").bytes, mp4());
    assert.throws(() => host.file(t.film, job.id, "poster"), (e) => e.category === "output-unavailable");
    assert.deepEqual(host.list(t.film).map((j) => j.id), [job.id]);
    // the next job may start now
    assert.equal(host.start(t.film, { contextId: host.preview(t.film, request0).contextId }).status, "running");
  } finally {
    t.done();
  }
});

for (const id of ["lemo-opuscar", "lemo-opuscar-codex"]) test(`${id} previews pinned materials and refuses a changed snapshot before writing`, () => {
  const t = setup(), engine = { ...fakeEngine(), id, capabilities: { inputs: ["script", "plan", "resources", "cast"] } };
  const token = acquireLock(t.ws, { store: RESOURCES, inspect: inspectResources }).token;
  try {
    const resources = createResourceStore({ workspace: t.ws, token });
    const kit = resources.previewBuiltinKit({});
    resources.commit({ candidateId: kit.candidateId, operationId: randomUUID() });
    const character = resources.summary().items.find((item) => item.kind === "character");
    const { n, sha256 } = character.revisions[0];
    const pin = { itemId: character.id, revision: n, sha256 };
    const blob = join(t.ws, RESOURCES.dir, BLOBS_DIR, `${sha256}.json`);
    const approved = readFileSync(blob, "utf8");
    const host = createJobHost({ probe: () => true, workspace: t.ws, engines: [engine], resources, newId });
    const script = "NARRATOR: Follow the folded kite.";
    const input = { ...request0, engine: engine.id, inputs: { script, plan: "Animate the kite before the first cut.", resources: [pin] } };
    const p = host.preview(t.film, input);
    assert.match(p.text, /Animate the kite before the first cut\./);
    assert(p.text.includes(`## The owner's script\n\n${script}`));
    assert.match(p.text, /material-1\.json/);
    assert(p.text.includes(sha256));
    assert.deepEqual(p.files, [{ name: "material-1.json", text: approved }]);
    assert.throws(() => host.preview(t.film, { ...input, inputs: { resources: [{ ...pin, sha256: "0".repeat(64) }] } }), (e) => e.category === "material-unavailable");
    assert.throws(() => host.preview(t.film, { ...input, inputs: { resources: [{ ...pin, path: "/private" }] } }), (e) => e.category === "bad-request");
    assert.throws(() => host.preview(t.film, { ...input, inputs: { plan: "x".repeat(JOB_LIMITS.planChars + 1) } }), (e) => e.category === "bad-request");
    assert.throws(() => host.preview(t.film, { ...input, inputs: { script: "x".repeat(JOB_LIMITS.scriptChars + 1) } }), (e) => e.category === "bad-request");
    assert.throws(() => host.preview(t.film, { ...input, engine: "money-printer" }), (e) => e.category === "bad-request");
    chmodSync(blob, 0o600);
    writeFileSync(blob, "{}");
    assert.throws(() => host.start(t.film, { contextId: p.contextId }), (e) => e.category === "context-changed");
    assert.equal(existsSync(join(t.ws, "films", t.film, JOBS_DIR)), false);
    assert.equal(engine.runs.length, 0);
    writeFileSync(blob, approved);
    const job = host.start(t.film, { contextId: p.contextId });
    const handoff = { script: true, plan: true, materials: [{ title: character.title, revision: n }] };
    assert.deepEqual(job.handoff, handoff);
    const dir = join(t.ws, "films", t.film, JOBS_DIR, job.id);
    assert.equal(readFileSync(join(dir, "JOB.md"), "utf8"), `${p.text}\n`);
    assert.equal(readFileSync(join(dir, "material-1.json"), "utf8"), approved);
    writeFileSync(join(dir, "final.mp4"), mp4());
    engine.runs[0].done(true);
    const finished = createJobHost({ probe: () => true, workspace: t.ws, engines: [engine], resources, newId }).get(t.film, job.id);
    assert.equal(finished.status, "done");
    assert.deepEqual(finished.handoff, handoff);
    assert.deepEqual(host.file(t.film, job.id, "video").bytes, mp4());
  } finally {
    releaseLock(t.ws, token, { store: RESOURCES });
    t.done();
  }
});

test("a job: refused when the brief changed, failed without a video, final when stopped, interrupted after a restart", () => {
  const t = setup(), engine = fakeEngine();
  try {
    const host = createJobHost({ probe: () => true, workspace: t.ws, engines: [engine], newId });
    const stale = host.preview(t.film, request0);
    writeFileSync(join(t.ws, "films", t.film, "brief.md"), "Another story.");
    assert.throws(() => host.start(t.film, { contextId: stale.contextId }), (e) => e.category === "context-changed");
    assert.throws(() => host.preview(t.film, { ...request0, engine: "other" }), (e) => e.category === "engine-unavailable");
    assert.throws(() => host.preview(t.film, { ...request0, style: "other" }), (e) => e.category === "style-unknown");
    assert.throws(() => host.preview(t.film, { ...request0, seconds: 900 }), (e) => e.category === "bad-request");
    // an engine that claims success without leaving final.mp4 failed
    const a = host.start(t.film, { contextId: host.preview(t.film, request0).contextId });
    engine.runs.at(-1).done(true);
    assert.deepEqual([host.get(t.film, a.id).status, host.get(t.film, a.id).outcome], ["failed", "no-video"]);
    // a stop is final, and stops the engine
    const b = host.start(t.film, { contextId: host.preview(t.film, request0).contextId });
    assert.equal(host.stop(t.film, b.id).status, "stopped");
    assert.equal(engine.runs.at(-1).stopped, true);
    engine.runs.at(-1).done(true);
    assert.equal(host.get(t.film, b.id).status, "stopped");
    // a job still running when its companion went away reads as interrupted
    const c = host.start(t.film, { contextId: host.preview(t.film, request0).contextId });
    for (let i = 1; i <= 5; i++) engine.runs.at(-1).log(`step ${i}`);
    const after = createJobHost({ probe: () => true, workspace: t.ws, engines: [engine] }).get(t.film, c.id);
    assert.equal(after.status, "interrupted");
    assert.deepEqual(after.log, ["step 1", "step 2", "step 3", "step 4", "step 5"]);
  } finally {
    t.done();
  }
});

test("readLemoFrame turns Claude Code's stream into log lines and a result", () => {
  assert.deepEqual(readLemoFrame({ type: "assistant", message: { content: [{ type: "text", text: "Writing the treatment.\n\nThen the look." }, { type: "tool_use", name: "Bash", input: { description: "Render stills" } }] } }), { log: ["Writing the treatment.", "Then the look.", "… Bash: Render stills"] });
  assert.deepEqual(readLemoFrame({ type: "result", subtype: "success", is_error: false }), { result: { ok: true } });
  assert.deepEqual(readLemoFrame({ type: "result", subtype: "error_max_turns" }), { result: { ok: false } });
  assert.equal(readLemoFrame({ type: "system", subtype: "init" }), null);
});

test("lemoEngine runs Claude Code in the job folder and finishes on its result", async () => {
  const t = setup();
  try {
    const calls = [];
    const spawn = (bin, args, opts) => {
      calls.push({ bin, args, opts });
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.pid = 999999;
      setImmediate(() => {
        child.stdout.write(`${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Rendering." }] } })}\n`);
        child.stdout.end(`${JSON.stringify({ type: "result", subtype: "success", is_error: false })}\n`);
        setImmediate(() => child.emit("close", 0));
      });
      return child;
    };
    const lines = [];
    const outcome = await new Promise((resolve) => lemoEngine({ lib: "/lib", claudeBin: "claude-x", spawn }).start({ dir: t.dir, style: { id: "paper-popup", name: "Paper Pop-up Book" }, log: (l) => lines.push(l), done: (ok, why) => resolve({ ok, why }) }));
    assert.deepEqual(outcome, { ok: true, why: null });
    assert.equal(calls[0].bin, "claude-x");
    assert.equal(calls[0].opts.cwd, t.dir);
    const args = calls[0].args, flag = (name) => args[args.indexOf(name) + 1];
    assert.ok(!args.includes("bypassPermissions") && !args.includes("--add-dir") && !args.includes("--dangerously-skip-permissions"));
    assert.equal(flag("--permission-mode"), "acceptEdits");
    assert.equal(flag("--setting-sources"), "");
    assert.equal(flag("--model"), "opus");
    assert.equal(flag("--tools"), "Bash,Read,Write,Edit,Glob,Grep");
    assert.deepEqual(JSON.parse(flag("--settings")), lemoClaudeSettings("/lib"));
    assert.equal(calls[0].opts.env.LEMO_OPUSCAR_HOME, "/lib");
    assert.ok(Object.keys(calls[0].opts.env).every((k) => k === "LEMO_OPUSCAR_HOME" || k in process.env));
    assert.match(calls[0].args[1], /Paper Pop-up Book/);
    assert.match(calls[0].args[1], /\/lib\/plugin\/skills\/lemo-opuscar\/SKILL\.md/);
    assert.match(calls[0].args[1], /dyl-film\.mjs" video final\.mp4 --sheet contact\.jpg/);
    assert.deepEqual(lines.slice(1), ["Rendering."]);
  } finally {
    t.done();
  }
});

test("Painted Motion keeps its local voice queue while restoration uses the shared video check", async () => {
  const t = setup();
  try {
    const calls = [], served = [];
    const spawn = (_bin, args) => {
      calls.push(args);
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      setImmediate(() => {
        child.stdout.end('{"type":"turn.completed"}\n');
        setImmediate(() => child.emit("close", 0));
      });
      return child;
    };
    const serve = ({ dir }) => {
      const state = { dir, stopped: false };
      served.push(state);
      return { stop: () => { state.stopped = true; } };
    };
    const codex = lemoEngine({ lib: t.dir, codexBin: "codex-fixture", spawn, serve, whisper: { bin: "/w/whisper-cli", model: "/m/ggml-base.bin" } });
    assert.deepEqual(codex.styles().map((style) => style.id), [PAINTED_STYLE.id, SATISFYING_STYLE.id]);
    assert.deepEqual(lemoEngine({ lib: t.dir, spawn }).styles(), []);
    const run = (style) => new Promise((resolve) => codex.start({ dir: t.dir, style, log: () => {}, done: resolve }));
    assert.equal(await run(PAINTED_STYLE), true);
    assert.deepEqual(served, [{ dir: t.dir, stopped: true }]);
    assert.ok(calls[0].at(-1).includes(JSON.stringify(PAINTED_CRAFT)));
    assert.match(calls[0].at(-1), /dyl-voice\.mjs" say <voice>/);
    assert.match(calls[0].at(-1), /whisper-cli/);
    assert.doesNotMatch(paintedPrompt(), /whisper-cli/);
    assert.equal(await run(SATISFYING_STYLE), true);
    assert.equal(served.length, 1);
    assert.match(calls[1].at(-1), /dyl-film\.mjs" video final\.mp4/);
    assert.doesNotMatch(calls[1].at(-1), /capcut|blender|moneyprinter/i);
  } finally {
    t.done();
  }
});

test("Claude jobs are sandboxed: no network, writes in the job folder, only the library's browser tools outside", () => {
  const { sandbox, permissions } = lemoClaudeSettings("/lib");
  assert.equal(sandbox.enabled, true);
  assert.equal(sandbox.allowUnsandboxedCommands, false);
  assert.deepEqual(sandbox.network.allowedDomains, []);
  assert.deepEqual(sandbox.excludedCommands, ["still", "video", "events", "readcheck"].map((t) => `node /lib/core/render/${t}.mjs:*`));
  assert.deepEqual(permissions.allow.filter((r) => r.startsWith("Bash(")), sandbox.excludedCommands.map((c) => `Bash(${c})`));
  assert.ok(["WebFetch", "WebSearch", "Read(~/.ssh/**)"].every((r) => permissions.deny.includes(r)));
  assert.deepEqual(jobEnv({ PATH: "/bin", HOME: "/h", GITHUB_TOKEN: "x", AWS_SECRET_ACCESS_KEY: "y", CLAUDECODE: "1" }, { LEMO_OPUSCAR_HOME: "/lib" }), { PATH: "/bin", HOME: "/h", LEMO_OPUSCAR_HOME: "/lib" });
});

test("a finished video that ffprobe cannot read fails the job", () => {
  const t = setup(), engine = fakeEngine();
  try {
    const seen = [];
    const host = createJobHost({ probe: (path) => (seen.push(path), false), workspace: t.ws, engines: [engine], newId });
    const job = host.start(t.film, { contextId: host.preview(t.film, request0).contextId });
    writeFileSync(join(t.ws, "films", t.film, JOBS_DIR, job.id, "final.mp4"), mp4());
    engine.runs[0].done(true);
    assert.deepEqual([host.get(t.film, job.id).status, host.get(t.film, job.id).outcome], ["failed", "bad-video"]);
    assert.match(seen[0], /final\.mp4$/);
  } finally {
    t.done();
  }
});

test("one job per workspace across companions, and a job past its time limit is stopped", async () => {
  const t = setup(), a = fakeEngine(), b = fakeEngine();
  const limit = JOB_LIMITS.maxRunMs;
  try {
    const one = createJobHost({ probe: () => true, workspace: t.ws, engines: [a], newId }), two = createJobHost({ probe: () => true, workspace: t.ws, engines: [b], newId });
    const job = one.start(t.film, { contextId: one.preview(t.film, request0).contextId });
    assert.ok(existsSync(join(t.ws, JOB_LOCK)));
    assert.throws(() => two.start(t.film, { contextId: two.preview(t.film, request0).contextId }), (e) => e.category === "job-running");
    one.stop(t.film, job.id);
    assert.ok(!existsSync(join(t.ws, JOB_LOCK)));
    // a lock left by a companion that is gone is taken over
    writeFileSync(join(t.ws, JOB_LOCK), "999999999\n");
    JOB_LIMITS.maxRunMs = 5;
    const late = two.start(t.film, { contextId: two.preview(t.film, request0).contextId });
    await new Promise((r) => setTimeout(r, 30));
    const ended = two.get(t.film, late.id);
    assert.equal(ended.status, "failed");
    assert.equal(ended.outcome, "timed-out");
    assert.equal(b.runs[0].stopped, true);
    assert.ok(!existsSync(join(t.ws, JOB_LOCK)));
  } finally {
    JOB_LIMITS.maxRunMs = limit;
    t.done();
  }
});

test("the Codex engine reuses the style library and runs in a job workspace", async () => {
  const t = setup();
  try {
    const calls = [];
    const lines = [];
    const spawn = (bin, args, opts) => {
      calls.push({ bin, args, opts });
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      setImmediate(() => {
        child.stdout.write(`${JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Rendering." } })}\n`);
        child.stdout.end('{"type":"turn.completed"}\n');
        child.emit("close", 0);
      });
      return child;
    };
    const engine = lemoEngine({ lib: "/library with spaces", codexBin: "codex-x", spawn });
    assert.equal(engine.id, "lemo-opuscar-codex");
    const outcome = await new Promise((done) => engine.start({ dir: t.dir, style: { id: "paper-popup", name: "Paper Pop-up Book" }, log: (line) => lines.push(line), done: (ok, why) => done({ ok, why }) }));
    assert.deepEqual(outcome, { ok: true, why: null });
    const [{ bin, args, opts }] = calls;
    assert.equal(bin, "codex-x");
    assert.equal(opts.cwd, t.dir);
    assert.deepEqual(args.slice(0, 8), ["-a", "never", "exec", "--json", "--ephemeral", "--sandbox", "workspace-write", "--skip-git-repo-check"]);
    assert.match(args.at(-1), /library with spaces.*SKILL\.md/);
    assert.match(args.at(-1), /Paper Pop-up Book/);
    assert.deepEqual(lines.slice(1), ["Rendering."]);
    assert.deepEqual(readCodexJobFrame({ type: "turn.failed" }), { result: { ok: false } });
    assert.deepEqual(readCodexJobFrame({ type: "turn.failed", error: { message: "You've hit your usage limit." } }), { result: { ok: false }, log: ["Codex stopped: You've hit your usage limit."] });
    assert.equal(readCodexJobFrame({ type: "item.completed", item: { type: "command_execution", command: "anything" } }), null);
  } finally {
    t.done();
  }
});

test("retired requests have no executor while completed history remains readable", async () => {
  const t = setup();
  try {
    const lib = join(t.dir, "lib");
    for (const [id, metadata] of [
      ["paper", { en: "Paper" }], ["satisfying-3d", { en: "Old style" }], ["capcut-ai-shots", { en: "Old shot pack" }],
      ["stickman-external", { en: "Old stick-figure style" }],
      ["tool-a", { en: "External", needs: ["BLENDER"] }], ["tool-b", { en: "External", requires: ["CapCut"] }],
    ]) {
      const dir = join(lib, "styles", id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "style.json"), JSON.stringify(metadata));
    }
    const neverStart = () => assert.fail("retired requests must never spawn or fall back");
    const claude = lemoEngine({ lib, spawn: neverStart }), codex = lemoEngine({ lib, codexBin: "fixture", spawn: neverStart });
    const jobs = createJobHost({ workspace: t.ws, engines: [claude, codex] });
    const req = { ...request0, engine: codex.id };
    assert.deepEqual(claude.styles().map((s) => s.id), ["paper"]);
    assert.deepEqual(codex.styles().map((s) => s.id), ["paper", PAINTED_STYLE.id, SATISFYING_STYLE.id]);
    assert.match(jobs.preview(t.film, req).text, /Style: Paper/);
    const fixture = { ...fakeEngine(), id: "money-printer", start: neverStart };
    jobs.enableEngine(fixture);
    assert.deepEqual(jobs.engines().map((e) => e.id), [claude.id, codex.id]);
    assert.throws(() => jobs.preview(t.film, { ...req, engine: fixture.id }), { category: "engine-unavailable" });
    for (const id of ["blender-ink", "capcut-ai-shots", "satisfying-3d", "tool-a", "tool-b"]) {
      assert.throws(() => jobs.preview(t.film, { ...req, style: id }), { category: "style-unknown" });
    }
    for (const engine of [claude, codex]) {
      const style = { id: "stickman-external", name: "Old stick-figure style" };
      assert.throws(() => jobs.preview(t.film, { ...req, engine: engine.id, style: style.id }), { category: "style-unknown" });
      const outcome = await new Promise((resolve) => engine.start({ dir: t.dir, style, done: (ok, reason) => resolve({ ok, reason }) }));
      assert.deepEqual(outcome, { ok: false, reason: "style-unavailable" });
    }
    for (const flag of ["--blender-bin", "--money-printer", "--studio-stickman"]) {
      const cli = new URL("../film-companion.mjs", import.meta.url).pathname;
      const result = spawnSync(process.execPath, [cli, t.ws, "--no-auto-providers", flag, "disabled-fixture"], { encoding: "utf8" });
      assert.equal(result.status, 2);
      assert.ok(result.stderr.includes(`unknown option: ${flag}`));
    }
    for (const [engine, style] of [
      [codex.id, "capcut-ai-shots"], [claude.id, "blender-ink"], [fixture.id, "stock"], [claude.id, "stickman-external"],
    ]) {
      const id = newId(), dir = join(t.ws, "films", t.film, JOBS_DIR, id);
      mkdirSync(dir, { recursive: true });
      const job = JSON.stringify({ id, filmId: t.film, engine, style, styleName: "Legacy fixture", status: "done", startedAt: "2026-01-01T00:00:00Z", log: [], video: true, castCandidates: ["old-model"] });
      writeFileSync(join(dir, "job.json"), job);
      writeFileSync(join(dir, "final.mp4"), mp4());
      writeFileSync(join(dir, "post.md"), "# Saved caption");
      assert.equal(jobs.get(t.film, id).style, style);
      assert.deepEqual(jobs.get(t.film, id).castCandidates, []);
      assert.deepEqual(jobs.file(t.film, id, "video").bytes, mp4());
      assert.equal(jobs.publishingKit(t.film, id), "# Saved caption");
      assert.throws(() => jobs.start(t.film, { contextId: id }), { category: "preview-unknown" });
      assert.equal(readFileSync(join(dir, "job.json"), "utf8"), job);
    }
    assert.equal(jobs.list(t.film).length, 4);
  } finally {
    t.done();
  }
});

test("legacy Python cast sheets can be read but the code cannot be staged for another job", () => {
  const t = setup();
  try {
    const root = join(t.ws, "films", t.film, "output", "cast", "old-model", "1");
    mkdirSync(join(root, "code"), { recursive: true });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    const files = [
      ["sheet.jpg", jpeg], ["design.md", Buffer.from("Legacy model.")], ["code/model.py", Buffer.from("# historical only")],
    ].map(([path, bytes]) => {
      writeFileSync(join(root, path), bytes);
      return { path, sha256: createHash("sha256").update(bytes).digest("hex") };
    });
    writeFileSync(join(root, "cast.json"), JSON.stringify({ format: "dyl-film-cast", version: 1, key: "old-model", revision: 1, files, source: { style: "blender-ink" } }));
    const cast = createCastStore({ workspace: t.ws });
    assert.equal(cast.list(t.film)[0].revisions[0].reusable, false);
    assert.deepEqual(cast.sheet(t.film, "old-model", 1), jpeg);
    assert.throws(() => cast.pins(t.film, [{ key: "old-model", revision: 1 }]), { category: "cast-not-found" });
  } finally {
    t.done();
  }
});

function call(port, { method = "GET", path, code, body: b }) {
  return new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, origin: ORIGIN, ...(code ? { authorization: `Bearer ${code}` } : {}), ...(b !== undefined ? { "content-type": "application/json" } : {}) };
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, raw, json: res.headers["content-type"] === "application/json" ? JSON.parse(raw.toString("utf8")) : undefined });
      });
    });
    req.on("error", reject);
    req.end(b);
  });
}
const freePort = () => new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });

test("job routes: engines, preview, start, read, stop and the video, behind the connection code", async () => {
  const t = setup(), engine = fakeEngine(), port = await freePort();
  const jobs = createJobHost({ probe: () => true, workspace: t.ws, engines: [engine], newId });
  const trendCalls = [];
  const { server, code } = createCompanion({ workspace: t.ws, port, origins: [ORIGIN], jobs, trends: async (source, scope) => {
    trendCalls.push([source, scope]);
    return { source, scope, day: "2026-12-02", items: [] };
  } });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  try {
    const caps = (await call(port, { path: "/v1/film-companion" })).json;
    assert.deepEqual([caps.jobs, caps.execution], [["fake"], false]);
    const trendsPath = "/v1/trends/wikipedia/en";
    assert.equal((await call(port, { path: trendsPath })).status, 401);
    assert.equal((await call(port, { path: trendsPath, method: "POST", code, body: "{}" })).status, 405);
    assert.deepEqual(trendCalls, []);
    assert.equal((await call(port, { path: trendsPath, code })).json.trends.source, "wikipedia");
    assert.deepEqual(trendCalls, [["wikipedia", "en"]]);
    assert.equal((await call(port, { path: "/v1/engines" })).status, 401);
    assert.equal((await call(port, { path: "/v1/engines", code })).json.engines[0].styles[0].id, "paper");
    assert.equal((await call(port, { path: "/v1/engines/fake/styles/paper/poster" })).status, 401);
    assert.equal((await call(port, { path: "/v1/engines/fake/styles/paper/poster", code })).json.error, "output-unavailable");
    const base = `/v1/films/${t.film}/jobs`;
    const preview = (await call(port, { method: "POST", path: `${base}/preview`, code, body: JSON.stringify(request0) })).json.preview;
    const started = await call(port, { method: "POST", path: base, code, body: JSON.stringify({ contextId: preview.contextId }) });
    assert.equal(started.status, 201, started.raw.toString());
    const id = started.json.job.id;
    writeFileSync(join(t.ws, "films", t.film, JOBS_DIR, id, "final.mp4"), mp4());
    engine.runs[0].done(true);
    assert.equal((await call(port, { path: `${base}/${id}`, code })).json.job.status, "done");
    assert.deepEqual((await call(port, { path: base, code })).json.jobs.map((j) => j.id), [id]);
    const kit = `${base}/${id}/publishing-kit`, dir = join(t.ws, "films", t.film, JOBS_DIR, id);
    assert.equal((await call(port, { path: kit })).status, 401);
    assert.equal((await call(port, { path: kit, code })).json.text, null);
    mkdirSync(join(dir, "social"));
    writeFileSync(join(dir, "social", "post.md"), "# Legacy kit");
    assert.equal((await call(port, { path: kit, code })).json.text, "# Legacy kit");
    writeFileSync(join(dir, "post.md"), "New kit");
    assert.equal((await call(port, { path: kit, code })).json.text, "New kit");
    writeFileSync(join(dir, "post.md"), "x".repeat(64 * 1024 + 1));
    assert.equal((await call(port, { path: kit, code })).status, 413);
    rmSync(join(dir, "post.md"));
    symlinkSync("/h/someone/post.md", join(dir, "post.md"));
    assert.equal((await call(port, { path: kit, code })).status, 404);
    const video = await call(port, { path: `${base}/${id}/video`, code });
    assert.deepEqual([video.status, video.headers["content-type"], video.raw.equals(mp4())], [200, "video/mp4", true]);
    assert.equal((await call(port, { method: "POST", path: `${base}/${id}/stop`, code, body: "{}" })).json.job.status, "done");
    assert.equal((await call(port, { method: "POST", path: `${base}/${id}`, code, body: "{}" })).status, 405);
    assert.equal((await call(port, { method: "POST", path: base, code, body: JSON.stringify({ contextId: "nope" }) })).json.error, "preview-unknown");
  } finally {
    server.close();
    t.done();
  }
});

// a cast member as a job leaves it: <job>/cast/<key>/{design.md, sheet.jpg, code/…}
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
function member(jobDir, key, { design = `# ${key}\nRed coat, #c0392b.`, code = { "kid.js": "export const kid = 1;" } } = {}) {
  const dir = join(jobDir, "cast", key);
  mkdirSync(join(dir, "code"), { recursive: true });
  writeFileSync(join(dir, "design.md"), design);
  writeFileSync(join(dir, "sheet.jpg"), JPEG);
  for (const [name, text] of Object.entries(code)) writeFileSync(join(dir, "code", name), text);
  return dir;
}

test("cast candidates: only well-formed folders with a key, a design, a JPEG sheet and code count", () => {
  const t = setup();
  try {
    const job = join(t.dir, "job");
    member(job, "paper-kid");
    member(job, "series-identity", { code: { "titles.swift": "import CoreText", "score.mjs": "export {};" } });
    member(job, "Bad_Key");
    writeFileSync(join(member(job, "extra"), "notes.txt"), "x");
    writeFileSync(join(member(job, "not-jpeg"), "sheet.jpg"), "png?");
    member(job, "bad-code", { code: { "run.sh": "rm -rf ~" } });
    symlinkSync("/etc/hosts", join(member(job, "linked"), "code", "hosts.json"));
    member(job, "empty-design", { design: "" });
    assert.deepEqual(castCandidates(job), ["paper-kid", "series-identity"]);
    assert.deepEqual(castCandidates(join(t.dir, "nowhere")), []);
  } finally {
    t.done();
  }
});

test("cast: a job's candidate is approved into the parent film, reused by an episode's job, and versioned on change", () => {
  const t = setup(), engine = { ...fakeEngine(), id: "lemo-opuscar", capabilities: { inputs: ["script", "plan", "resources", "cast"] } };
  try {
    const cast = createCastStore({ workspace: t.ws, now: () => new Date("2026-12-01T00:00:00Z") });
    const host = createJobHost({ probe: () => true, cast, workspace: t.ws, engines: [engine], newId });
    const lemo = { ...request0, engine: "lemo-opuscar" };
    const job = host.start(t.film, { contextId: host.preview(t.film, lemo).contextId });
    const dir = join(t.ws, "films", t.film, JOBS_DIR, job.id);
    writeFileSync(join(dir, "final.mp4"), mp4());
    member(dir, "paper-kid");
    engine.runs[0].done(true);
    assert.deepEqual(host.get(t.film, job.id).castCandidates, ["paper-kid"]);
    assert.deepEqual([...host.castSheet(t.film, job.id, "paper-kid")], [...JPEG]);
    assert.throws(() => host.approveCast(t.film, job.id, "ghost"), (e) => e.category === "cast-unavailable");
    const first = host.approveCast(t.film, job.id, "paper-kid");
    assert.deepEqual([first.key, first.revision, first.source], ["paper-kid", 1, { kind: "video-job", filmId: t.film, jobId: job.id, engine: "lemo-opuscar", style: "paper" }]);
    assert.equal(host.approveCast(t.film, job.id, "paper-kid").revision, 1); // the same content is not a new revision
    // an episode shares its parent film's cast
    const episode = createFilm(t.ws, { title: "Episode 2", brief: Buffer.from("The kite comes back."), parentId: t.film }).id;
    assert.deepEqual(cast.list(episode).map((m) => [m.key, m.revisions.length, m.design]), [["paper-kid", 1, "# paper-kid\nRed coat, #c0392b."]]);
    const p = host.preview(episode, { ...lemo, inputs: { cast: [{ key: "paper-kid", revision: 1 }] } });
    assert.match(p.text, /## Approved cast[\s\S]*`paper-kid` — revision 1, SHA-256 [0-9a-f]{64}/);
    const next = host.start(episode, { contextId: p.contextId });
    const nextDir = join(t.ws, "films", episode, JOBS_DIR, next.id);
    assert.equal(readFileSync(join(nextDir, "cast", "paper-kid", "code", "kid.js"), "utf8"), "export const kid = 1;");
    assert.deepEqual(next.handoff.cast, [{ key: "paper-kid", revision: 1 }]);
    // the episode's job changes the design: approving it makes revision 2, kept beside revision 1
    writeFileSync(join(nextDir, "cast", "paper-kid", "design.md"), "# paper-kid\nNow with a scarf.");
    writeFileSync(join(nextDir, "final.mp4"), mp4());
    engine.runs[1].done(true);
    assert.equal(host.approveCast(episode, next.id, "paper-kid").revision, 2);
    assert.deepEqual(cast.list(t.film)[0].revisions.map((r) => r.revision), [1, 2]);
    assert.throws(() => host.preview(episode, { ...lemo, inputs: { cast: [{ key: "paper-kid", revision: 9 }] } }), (e) => e.category === "cast-unavailable");
    // an approved file changed on disk is refused, never sent to a job
    writeFileSync(join(t.ws, "films", t.film, "output", "cast", "paper-kid", "1", "code", "kid.js"), "tampered");
    assert.throws(() => host.preview(episode, { ...lemo, inputs: { cast: [{ key: "paper-kid", revision: 1 }] } }), (e) => e.category === "cast-unavailable");
    assert.throws(() => host.preview(t.film, { ...request0, inputs: { cast: [{ key: "paper-kid", revision: 2 }] } }), (e) => e.category === "bad-request");
  } finally {
    t.done();
  }
});

test("cast routes: list, sheets and approving behind the connection code", async () => {
  const t = setup(), engine = { ...fakeEngine(), id: "lemo-opuscar", capabilities: { inputs: ["script", "plan", "resources", "cast"] } }, port = await freePort();
  const cast = createCastStore({ workspace: t.ws });
  const jobs = createJobHost({ probe: () => true, cast, workspace: t.ws, engines: [engine], newId });
  const { server, code } = createCompanion({ workspace: t.ws, port, origins: [ORIGIN], jobs, cast });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  try {
    const job = jobs.start(t.film, { contextId: jobs.preview(t.film, { ...request0, engine: "lemo-opuscar" }).contextId });
    const dir = join(t.ws, "films", t.film, JOBS_DIR, job.id);
    writeFileSync(join(dir, "final.mp4"), mp4());
    member(dir, "lamp-street");
    engine.runs[0].done(true);
    const base = `/v1/films/${t.film}`;
    assert.equal((await call(port, { path: `${base}/cast` })).status, 401);
    assert.deepEqual((await call(port, { path: `${base}/cast`, code })).json.cast, []);
    const sheet = await call(port, { path: `${base}/jobs/${job.id}/cast/lamp-street/sheet`, code });
    assert.deepEqual([sheet.status, sheet.headers["content-type"]], [200, "image/jpeg"]);
    assert.equal((await call(port, { path: `${base}/jobs/${job.id}/cast/lamp-street/approve`, code })).status, 405);
    const approved = await call(port, { method: "POST", path: `${base}/jobs/${job.id}/cast/lamp-street/approve`, code, body: "{}" });
    assert.deepEqual([approved.status, approved.json.member.revision], [201, 1]);
    assert.deepEqual((await call(port, { path: `${base}/cast`, code })).json.cast.map((m) => m.key), ["lamp-street"]);
    assert.ok((await call(port, { path: `${base}/cast/lamp-street/1/sheet`, code })).raw.equals(JPEG));
    assert.equal((await call(port, { path: `${base}/cast/lamp-street/2/sheet`, code })).json.error, "cast-not-found");
  } finally {
    server.close();
    t.done();
  }
});

test("without engines the job routes say so", async () => {
  const t = setup(), port = await freePort();
  const { server, code } = createCompanion({ workspace: t.ws, port, origins: [ORIGIN] });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  try {
    assert.deepEqual((await call(port, { path: "/v1/film-companion" })).json.jobs, []);
    const r = await call(port, { path: "/v1/engines", code });
    assert.deepEqual([r.status, r.json.error], [409, "engine-unavailable"]);
    assert.equal(existsSync(join(t.ws, "films", t.film, JOBS_DIR)), false);
  } finally {
    server.close();
    t.done();
  }
});

test("findWhisper: whisper-cli on the PATH and the owner's model, or nothing", () => {
  const root = mkdtempSync(join(tmpdir(), "dyl-whisper-"));
  try {
    const bin = join(root, "bin"), model = join(root, "ggml-base.bin");
    mkdirSync(bin);
    assert.equal(findWhisper(`/nowhere:${bin}`, model), null);
    writeFileSync(join(bin, "whisper-cli"), "");
    assert.equal(findWhisper(`/nowhere:${bin}`, model), null);
    writeFileSync(model, "");
    assert.deepEqual(findWhisper(`/nowhere:${bin}`, model), { bin: join(bin, "whisper-cli"), model });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("B1 validates local inputs and rechecks the preview before an explicit fixture approval", () => {
  const t = setup();
  try {
    const workspace = realpathSync(t.ws), filmPath = join(workspace, "films", t.film), input = join(filmPath, "b1-input");
    mkdirSync(input);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jv4QAAAAASUVORK5CYII=", "base64");
    const wav = Buffer.alloc(46);
    wav.write("RIFF", 0); wav.writeUInt32LE(38, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(2, 40);
    writeFileSync(join(input, "voice.wav"), wav);
    writeFileSync(join(input, "room.wav"), wav);
    writeFileSync(join(input, "draw.png"), png);
    const spec = { version: 1, narration: "voice.wav", ambience: "room.wav", captions: [{ start: 0, end: 10, text: "Fixture caption." }],
      shots: [{ start: 0, end: 10, intent: "A test line drawing fills the center of the portrait frame.", layers: [{ asset: "draw.png", x: 110, y: 200, w: 200, h: 200 }] }] };
    const plan = JSON.stringify(spec);
    const request = { engine: B1_ID, style: "b1", seconds: 10, language: "en", aspect: "9:16", inputs: { plan } };
    const prepare = (req, parent) => ({ ...prepareB1(req.inputs?.plan, req, join(parent, "b1-input")), runtimeHash: "fixture-runtime" });
    const staged = prepare(request, filmPath);
    assert.deepEqual(Object.values(JSON.parse(staged.project)).slice(1, 5), ["B1", 720, 1280, 24]);
    assert.throws(() => prepareB1(plan, { ...request, aspect: "16:9" }, input), { category: "b1-format-unsupported" });
    assert.throws(() => prepareB1(plan.replace("draw.png", "../draw.png"), request, input), { category: "b1-plan-invalid" });
    assert.throws(() => prepareB1(plan.replace("room.wav", "missing.wav"), request, input), { category: "b1-audio-unavailable" });
    symlinkSync(join(input, "draw.png"), join(input, "alias.png"));
    assert.throws(() => prepareB1(plan.replace("draw.png", "alias.png"), request, input), { category: "b1-assets-unavailable" });
    const unavailable = kaomeiB1Engine({ root: join(workspace, "missing") });
    assert.equal(unavailable.styles()[0].unavailable, "b1-runtime-unavailable");
    assert.throws(() => unavailable.prepare(request, filmPath), { category: "b1-runtime-unavailable" });

    let encode, render;
    const fixture = {
      id: B1_ID, label: "Fixture B1", runsOn: "test double", styles: () => [{ id: "b1", name: "Minimal Line Art" }],
      capabilities: { inputs: ["plan"], approval: true }, prepare,
      start({ dir, done, prepared }) {
        const p = join(dir, "b1-project"), o = join(p, "output");
        mkdirSync(join(o, "preview-reference"), { recursive: true });
        mkdirSync(join(p, "media"));
        writeFileSync(join(p, "project.json"), prepared.project);
        for (const [name, bytes] of prepared.files) writeFileSync(join(p, "media", name), bytes);
        writeFileSync(join(o, "preview-report.json"), "{}");
        writeFileSync(join(o, "preview-reference", "review-template.json"), "{}");
        writeFileSync(join(o, "preview.mp4"), mp4());
        encode = () => done(true, null, readB1PreviewBinding(dir, prepared, "fixture-fingerprint"));
      },
      checkApproval({ dir, rec, request: approved, filmPath, review }) {
        checkB1Snapshot(dir, rec.approval, prepare(approved, filmPath));
        if (review.fixture !== true) throw Object.assign(new Error("not a fixture review"), { category: "b1-review-rejected" });
        return { serialized: JSON.stringify(review), reviewSha256: "fixture-review" };
      },
      render({ dir, done }) {
        render = () => { writeFileSync(join(dir, "final.mp4"), mp4()); done(true); };
      },
    };
    const host = createJobHost({ workspace, engines: [fixture], newId, probe: () => true });
    const stylePlan = { main: "B1", rationale: "Minimal marks fit the test.", continuity: "", sections: [{ start: 0, end: 10, beat: "A line drawing fills the frame." }] };
    const saveStyle = (value) => episodePlan(workspace, t.film, { text: writeStylePlan("Production notes.", value), expected: episodePlan(workspace, t.film).revision });
    saveStyle(stylePlan);
    assert.throws(() => host.preview(t.film, { ...request, inputs: { ...request.inputs, script: "unsupported" } }), { category: "bad-request" });
    const preview = host.preview(t.film, { ...request, stylePlan });
    assert.match(preview.text, /Main style: B1/);
    const ctx = preview.contextId;
    const j = host.start(t.film, { contextId: ctx });
    assert.equal(host.start(t.film, { contextId: ctx }).id, j.id);
    assert.equal(existsSync(join(workspace, JOB_LOCK)), true);
    encode();
    const ready = host.get(t.film, j.id);
    assert.equal(ready.status, "awaiting-approval");
    assert.equal(ready.video, false);
    assert.equal(existsSync(join(workspace, JOB_LOCK)), false);
    const body = { previewSha256: ready.approval.previewSha256, note: "Fixture approval only", plan, review: { fixture: true } };
    const o = join(filmPath, JOBS_DIR, j.id, "b1-project", "output");
    saveStyle({ ...stylePlan, rationale: "An edited rationale." });
    assert.throws(() => host.approve(t.film, j.id, body), { category: "b1-preview-changed" });
    assert.equal(host.get(t.film, j.id).status, "awaiting-approval");
    saveStyle(stylePlan);
    assert.throws(() => host.approve(t.film, j.id, { ...body, plan: plan.replace("Fixture caption.", "Edited caption.") }), { category: "b1-preview-changed" });
    writeFileSync(join(o, "preview.mp4"), mp4(65));
    assert.throws(() => host.approve(t.film, j.id, body), { category: "b1-preview-changed" });
    writeFileSync(join(o, "preview.mp4"), mp4());
    writeFileSync(join(input, "draw.png"), Buffer.concat([png, Buffer.of(0)]));
    assert.throws(() => host.approve(t.film, j.id, body), { category: "b1-preview-changed" });
    writeFileSync(join(input, "draw.png"), png);
    assert.throws(() => host.approve(t.film, j.id, { ...body, note: "" }), { category: "bad-request" });
    assert.throws(() => host.approve(t.film, j.id, { ...body, review: {} }), { category: "b1-review-rejected" });
    // Approval survives a companion restart and acquires the same workspace lock as a regular job.
    const resumed = createJobHost({ workspace, engines: [fixture], probe: () => true });
    assert.equal(resumed.approve(t.film, j.id, body).status, "running");
    assert.equal(resumed.approve(t.film, j.id, body).status, "running");
    render();
    assert.equal(resumed.approve(t.film, j.id, body).status, "done");
    assert.deepEqual(resumed.file(t.film, j.id, "video").bytes, mp4());
  } finally {
    t.done();
  }
});
