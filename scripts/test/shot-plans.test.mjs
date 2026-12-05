// Issue #85: shot-plan task turns and the shot-plans store (a second instance of the script-materials code).
// Real stores, real chat host with a fake `codex app-server` (no model).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import * as nodeFs from "node:fs";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCRIPT_TASK, createChatHost, INSTRUCTIONS, instructionsFor, LIMITS, SHOT_PLAN_TASK, STORY_IDEAS_INSTRUCTIONS, STORY_IDEAS_TASK, TIMELINE_INSTRUCTIONS, TIMELINE_TASK, turnInput } from "../lib/codex-chat.mjs";
import { createFilm, initWorkspace, inspectWorkspace } from "../lib/film-project.mjs";
import { acquireLock, createMaterialsStore, inspectMaterials, PLANS, releaseLock, SCRIPTS } from "../lib/script-materials.mjs";

const SCRIPT = "﻿CẢNH 1 — Mưa  \r\n";
const PLAN = "Shot 1 · 3.0\r\nAction: bà ngồi.  \n";
const sha = (s) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");
const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
};
const tree = (d) => {
  const out = {};
  const walk = (x, rel) => {
    for (const e of readdirSync(x, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) out[r] = `link:${nodeFs.readlinkSync(join(x, e.name))}`;
      else if (e.isDirectory()) walk(join(x, e.name), r);
      else out[r] = createHash("sha256").update(readFileSync(join(x, e.name))).digest("hex");
    }
  };
  walk(d, "");
  return out;
};

// fake app-server: each turn's reply is `replies[n-1]` (or PLAN)
function fakeNative(replies = []) {
  const sent = [];
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    let n = 0;
    const emit = (m) => setImmediate(() => child.stdout.emit("data", Buffer.from(`${JSON.stringify(m)}\n`)));
    child.kill = () => setImmediate(() => child.emit("exit", 0));
    child.stdin = Object.assign(new EventEmitter(), {
      end: () => {},
      write: (line) => {
        const m = JSON.parse(line);
        if (m.id === undefined || !m.method) return true;
        sent.push(m);
        const reply = (result) => emit({ id: m.id, result });
        if (m.method === "initialize") reply({});
        else if (m.method === "config/read") reply({ config: { forced_login_method: "chatgpt", sandbox_mode: null, sandbox_workspace_write: null, mcp_servers: {}, model_provider: null, web_search: "disabled" } });
        else if (m.method === "account/read") reply({ account: { type: "chatgpt" } });
        else if (m.method === "thread/start") reply({ thread: { id: "thr-1" } });
        else if (m.method === "turn/start") {
          const id = `turn-${++n}`;
          reply({ turn: { id, status: "inProgress", items: [] } });
          emit({ method: "item/agentMessage/delta", params: { threadId: "thr-1", turnId: id, itemId: "m1", delta: replies[n - 1] ?? PLAN } });
          emit({ method: "turn/completed", params: { threadId: "thr-1", turn: { id, status: "completed", error: null, items: [] } } });
        } else emit({ id: m.id, error: { code: -32601, message: "unexpected" } });
        return true;
      },
    });
    return child;
  };
  return { spawn, turns: () => sent.filter((m) => m.method === "turn/start").map((m) => m.params.input[0].text) };
}

// Films A and B, the script SCRIPT selected for A (imported through the scripts store), both stores locked by us.
async function setup(replies) {
  const dir = mkdtempSync(join(tmpdir(), "shot-plans-"));
  const ws = join(dir, "ws");
  initWorkspace(ws);
  const a = createFilm(ws, { title: "A", brief: Buffer.from("Brief") }).id;
  const b = createFilm(ws, { title: "B", brief: Buffer.from("B") }).id;
  const home = join(dir, "home");
  mkdirSync(home);
  const native = fakeNative(replies);
  const chat = createChatHost({ home, workspace: ws, spawn: native.spawn, preflight: async () => ({ ok: true }), limits: { ...LIMITS, rpcMs: 500, killMs: 20 } });
  const sLock = acquireLock(ws).token, pLock = acquireLock(ws, { store: PLANS }).token;
  // a source of exactly one completed reply, for seeding the script
  const seed = { completedReply: () => ({ text: SCRIPT, filmId: a, responseLanguage: "vi", completedAt: "t", task: null, script: null }) };
  const seedStore = createMaterialsStore({ workspace: ws, token: sLock, chat: seed });
  const pv = seedStore.preview("seedchat_abcdefghijklmno", 0, { destination: { kind: "new", title: "Kịch bản" }, adopt: true, expectedAdoption: null });
  const scriptOp = seedStore.commit({ candidateId: pv.candidateId, operationId: randomUUID() });
  const scripts = createMaterialsStore({ workspace: ws, token: sLock, chat });
  const plans = createMaterialsStore({ workspace: ws, token: pLock, chat, store: PLANS });
  const optIn = (filmId = a) => chat.create(filmId, { snapshot: scripts.selectedScript(filmId), recheck: () => scripts.selectedScript(filmId) });
  const done = () => {
    chat.closeAll();
    releaseLock(ws, sLock);
    releaseLock(ws, pLock, { store: PLANS });
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, ws, a, b, chat, native, scripts, plans, optIn, scriptMaterial: scriptOp.outcome.materialId, scriptOpId: scriptOp.operationId, done };
}
const ready = (chat, id) => until(() => chat.get(id).status === "ready");
async function turn(t, id, message, task) {
  const body = { message, responseLanguage: "en", ...(task ? { task } : {}) };
  const p = t.chat.preview(id, body);
  t.chat.send(id, { ...body, contextId: p.contextId });
  await ready(t.chat, id);
  return p;
}
const savePlan = (t, chatId, index, title = "Kế hoạch", adopt = true, filmId = t.a) =>
  t.plans.commit({ candidateId: t.plans.preview(chatId, index, { destination: { kind: "new", title }, adopt, expectedAdoption: adopt ? t.plans.summary().adoptions[filmId] ?? null : null }).candidateId, operationId: randomUUID() });

test("chat task and reply language reject non-string values before preview or send", async () => {
  const t = await setup();
  try {
    const c = t.chat.create(t.b);
    await ready(t.chat, c.id);
    const invalid = [
      ...[["shot-plan"], ["script"], ["chat"], null, 1, {}].map((task) => ({ message: "Plan", responseLanguage: "en", task })),
      { message: "Plan", responseLanguage: ["en"] },
    ];
    for (const body of invalid) {
      assert.throws(() => t.chat.preview(c.id, body), (e) => e.error === "bad-request");
      assert.throws(() => t.chat.send(c.id, { ...body, contextId: "unused" }), (e) => e.error === "bad-request");
    }
    assert.deepEqual(t.native.turns(), []);
    assert.equal(t.chat.get(c.id).status, "ready");
  } finally {
    t.done();
  }
});

test("the script task works in a brief-only chat, is shown in full, and its reply can be a script but never a plan", async () => {
  const t = await setup(["SCENE 1\n"]);
  try {
    const c = t.chat.create(t.b);
    await ready(t.chat, c.id);
    const p = await turn(t, c.id, "Write it", "script");
    assert.ok(p.input.includes("Task (script, DYL guidance for this text chat):"));
    assert.ok(p.input.includes(SCRIPT_TASK));
    assert.equal(t.native.turns()[0], p.input);
    assert.equal(t.chat.get(c.id).turns[0].task, "script");
    const body = { destination: { kind: "new", title: "T" }, adopt: false, expectedAdoption: null };
    assert.throws(() => t.plans.preview(c.id, 0, body), (e) => e.category === "source-unavailable");
    const pv = t.scripts.preview(c.id, 0, body);
    const op = t.scripts.commit({ candidateId: pv.candidateId, operationId: randomUUID() });
    // the script store keeps exactly its earlier source fields: no task, no schema change
    const ledger = JSON.parse(readFileSync(join(t.ws, "script-materials", "ledger.json"), "utf8"));
    const source = ledger.materials.find((m) => m.id === op.outcome.materialId).revisions[0].source;
    assert.deepEqual(Object.keys(source).sort(), ["chatId", "completedAt", "filmId", "kind", "replySha256", "responseLanguage", "turnIndex"]);
  } finally {
    t.done();
  }
});

test("the shot-plan task is explicit, shown in full, needs a shared script, and leaves ordinary messages as before", async () => {
  const t = await setup();
  try {
    const plain = t.chat.create(t.a);
    await ready(t.chat, plain.id);
    assert.throws(() => t.chat.preview(plain.id, { message: "Plan", responseLanguage: "en", task: "shot-plan" }), (e) => e.error === "script-required");
    assert.throws(() => t.chat.preview(plain.id, { message: "Plan", responseLanguage: "en", task: "render" }), (e) => e.error === "bad-request");
    const c = t.optIn();
    await ready(t.chat, c.id);
    // no task (or "chat") = exactly the #84 composition
    const before = t.chat.preview(c.id, { message: "Hi", responseLanguage: "en" });
    assert.equal(t.chat.preview(c.id, { message: "Hi", responseLanguage: "en", task: "chat" }).input, before.input);
    assert.equal(before.input.includes("Task (shot plan"), false);
    const p = await turn(t, c.id, "Lập kế hoạch cảnh quay", "shot-plan");
    assert.ok(p.input.includes(`Selected script (material “Kịch bản”, revision 1, sha256 ${sha(SCRIPT)}`));
    assert.ok(p.input.includes(`Task (shot plan, DYL guidance adapted from dyl-shot-plan 1.0.0 for this text chat):\n<<<\n${SHOT_PLAN_TASK}\n>>>\n\nReply in English.\n\nLập kế hoạch cảnh quay`));
    assert.notEqual(p.contextId, before.contextId, "the task is part of the bound context");
    assert.deepEqual(t.native.turns(), [p.input], "the wire carries exactly the preview");
    assert.equal(t.chat.get(c.id).turns[0].task, "shot-plan");
    await turn(t, c.id, "Cảm ơn");
    assert.equal("task" in t.chat.get(c.id).turns[1], false, "an ordinary turn stays unlabelled");
    assert.equal(turnInput({ filmId: "f", brief: "b", withBrief: false, responseLanguage: "en", message: "m" }), "Reply in English.\n\nm");
  } finally {
    t.done();
  }
});

test("a plan keeps the per-turn provenance; a script import from the same turn keeps the exact #82 source shape", async () => {
  const t = await setup();
  try {
    const c = t.optIn();
    await ready(t.chat, c.id);
    await turn(t, c.id, "Plan", "shot-plan");
    await turn(t, c.id, "Just talk");
    // the film's script choice changes AFTER the turn: the plan still names the script it was planned from
    t.scripts.undo(t.scriptOpId, { operationId: randomUUID() });
    const op = savePlan(t, c.id, 0);
    const rev = inspectMaterials(t.ws, { store: PLANS }).ledger.materials[0].revisions[0];
    assert.deepEqual(rev.source, { kind: "codex-chat-reply", filmId: t.a, chatId: c.id, turnIndex: 0, responseLanguage: "en", replySha256: sha(PLAN), completedAt: rev.source.completedAt, task: "shot-plan@1", script: { materialId: t.scriptMaterial, revision: 1, sha256: sha(SCRIPT), operationId: t.scriptOpId } });
    assert.equal(t.plans.revision(op.outcome.materialId, 1), PLAN);
    // an ordinary reply can never become a plan
    assert.throws(() => t.plans.preview(c.id, 1, { destination: { kind: "new", title: "x" }, adopt: false, expectedAdoption: null }), (e) => e.category === "source-unavailable");
    // importing the plan turn as a SCRIPT keeps the script source exactly as before (no task/script fields)
    const asScript = t.scripts.commit({ candidateId: t.scripts.preview(c.id, 0, { destination: { kind: "new", title: "s" }, adopt: false, expectedAdoption: null }).candidateId, operationId: randomUUID() });
    const sRev = inspectMaterials(t.ws).ledger.materials.find((m) => m.id === asScript.outcome.materialId).revisions[0];
    assert.deepEqual(Object.keys(sRev.source).sort(), ["chatId", "completedAt", "filmId", "kind", "replySha256", "responseLanguage", "turnIndex"]);
  } finally {
    t.done();
  }
});

test("plans are shared across films with independent selections and conditional undo; scripts are untouched", async () => {
  const t = await setup();
  try {
    const c = t.optIn();
    await ready(t.chat, c.id);
    await turn(t, c.id, "Plan", "shot-plan");
    const scriptsBefore = tree(join(t.ws, "script-materials"));
    const filmsBefore = tree(join(t.ws, "films"));
    const op1 = savePlan(t, c.id, 0);
    const p = op1.outcome.materialId;
    const opB = randomUUID();
    t.plans.adopt(t.b, { materialId: p, revision: 1, expectedAdoption: null, operationId: opB });
    assert.deepEqual([t.plans.summary().adoptions[t.a].revision, t.plans.summary().adoptions[t.b].revision], [1, 1]);
    // the film B has no script at all; its plan choice is independent of script choices
    assert.equal(t.scripts.summary().adoptions[t.b], undefined);
    t.plans.undo(opB, { operationId: randomUUID() });
    assert.equal(t.plans.summary().adoptions[t.b], undefined);
    assert.throws(() => t.plans.undo(opB, { operationId: randomUUID() }), (e) => e.category === "undo-conflict");
    assert.deepEqual(t.plans.summary().adoptions[t.a].operationId, op1.operationId);
    // summary names the planned script revision for display
    assert.deepEqual(t.plans.summary().materials[0].revisions[0].source.script, { materialId: t.scriptMaterial, revision: 1, sha256: sha(SCRIPT), operationId: t.scriptOpId });
    assert.deepEqual(tree(join(t.ws, "script-materials")), scriptsBefore, "plan operations write nothing in the script store");
    assert.deepEqual(tree(join(t.ws, "films")), filmsBefore);
    assert.equal(inspectWorkspace(t.ws).ok, true);
    // the source script becoming unavailable does not touch the plan
    rmSync(join(t.ws, "script-materials", "revisions", `${sha(SCRIPT)}.txt`));
    assert.equal(t.plans.revision(p, 1), PLAN);
  } finally {
    t.done();
  }
});

test("the two stores keep separate operations, candidates, locks and failure states", async () => {
  const t = await setup();
  try {
    const c = t.optIn();
    await ready(t.chat, c.id);
    await turn(t, c.id, "Plan", "shot-plan");
    const pv = t.plans.preview(c.id, 0, { destination: { kind: "new", title: "x" }, adopt: false, expectedAdoption: null });
    assert.throws(() => t.scripts.commit({ candidateId: pv.candidateId, operationId: randomUUID() }), (e) => e.category === "candidate-unknown");
    const op = t.plans.commit({ candidateId: pv.candidateId, operationId: randomUUID() });
    assert.throws(() => t.scripts.operation(op.operationId), (e) => e.category === "operation-unknown");
    assert.throws(() => t.scripts.undo(op.operationId, { operationId: randomUUID() }), (e) => e.category === "not-found");
    assert.equal(t.plans.operation(op.operationId).outcome.materialId, op.outcome.materialId);
    // a second companion: both locks held -> both read-only, independently reported
    assert.equal(acquireLock(t.ws).held, "present");
    assert.equal(acquireLock(t.ws, { store: PLANS }).held, "present");
    // a damaged plan store does not disable scripts, and the reverse
    const planLedger = join(t.ws, "shot-plans", "ledger.json");
    const good = readFileSync(planLedger);
    writeFileSync(planLedger, "{damaged");
    assert.equal(t.plans.summary().state, "corrupt");
    assert.equal(t.scripts.summary().writable, true);
    t.scripts.commit({ candidateId: t.scripts.preview(c.id, 0, { destination: { kind: "new", title: "still works" }, adopt: false, expectedAdoption: null }).candidateId, operationId: randomUUID() });
    writeFileSync(planLedger, good);
    const scriptLedger = join(t.ws, "script-materials", "ledger.json");
    writeFileSync(scriptLedger, "{damaged");
    assert.equal(t.scripts.summary().state, "corrupt");
    assert.equal(t.plans.summary().state, "ok");
  } finally {
    t.done();
  }
});

test("plan metadata is strict: wrong task, missing or malformed script reference, or a script source is corrupt", async () => {
  const t = await setup();
  try {
    const c = t.optIn();
    await ready(t.chat, c.id);
    await turn(t, c.id, "Plan", "shot-plan");
    const op = savePlan(t, c.id, 0, "x", false);
    const file = join(t.ws, "shot-plans", "ledger.json");
    const good = readFileSync(file);
    const damage = [
      (l) => (l.materials[0].revisions[0].source.task = "chat"),
      (l) => (l.materials[0].revisions[0].source.script = null),
      (l) => delete l.materials[0].revisions[0].source.script,
      (l) => (l.materials[0].revisions[0].source.script.revision = 0),
      (l) => (l.materials[0].revisions[0].source.script.extra = 1),
      (l) => (l.operations[op.operationId].request.source.task = undefined),
      (l) => (l.format = "dyl-script-materials"),
    ];
    for (const d of damage) {
      const l = JSON.parse(good);
      d(l);
      writeFileSync(file, JSON.stringify(l));
      assert.notEqual(inspectMaterials(t.ws, { store: PLANS }).state, "ok", d.toString());
      assert.equal(inspectMaterials(t.ws, { store: SCRIPTS }).state, "ok");
    }
  } finally {
    t.done();
  }
});

// fs with one failure injected at the first matching call
const failing = (name, error) => {
  let armed = true;
  return { ...nodeFs, [name]: (...args) => (armed ? ((armed = false), error === "short" ? 0 : (() => { throw Object.assign(new Error(error), { code: error }); })()) : nodeFs[name](...args)) };
};

test("plan writes fail before publication without change, after it as unknown, and replay after a restart", async () => {
  const t = await setup();
  try {
    const c = t.optIn();
    await ready(t.chat, c.id);
    await turn(t, c.id, "Plan", "shot-plan");
    savePlan(t, c.id, 0, "first", false);
    const file = join(t.ws, "shot-plans", "ledger.json");
    const accepted = readFileSync(file);
    const token = JSON.parse(readFileSync(join(t.ws, "shot-plans", ".lock"), "utf8")).token;
    for (const [fn, err] of [["writeSync", "short"], ["writeSync", "ENOSPC"], ["renameSync", "EIO"]]) {
      const s = createMaterialsStore({ workspace: t.ws, token, chat: t.chat, store: PLANS, fs: failing(fn, err) });
      assert.throws(() => s.commit({ candidateId: s.preview(c.id, 0, { destination: { kind: "new", title: `${fn}${err}` }, adopt: false, expectedAdoption: null }).candidateId, operationId: randomUUID() }), (e) => e.category === "write-failed");
      assert.deepEqual(readFileSync(file), accepted);
    }
    let renamed = false;
    const after = { ...nodeFs, renameSync: (...x) => ((renamed = true), nodeFs.renameSync(...x)), openSync: (p, f, ...r) => (renamed && f === "r" ? (() => { throw Object.assign(new Error("EIO"), { code: "EIO" }); })() : nodeFs.openSync(p, f, ...r)) };
    const s = createMaterialsStore({ workspace: t.ws, token, chat: t.chat, store: PLANS, fs: after });
    const pv = s.preview(c.id, 0, { destination: { kind: "new", title: "late" }, adopt: true, expectedAdoption: null });
    const opId = randomUUID();
    assert.throws(() => s.commit({ candidateId: pv.candidateId, operationId: opId }), (e) => e.category === "durability-unknown" && e.operationId === opId);
    // a restarted store (no candidates) replays the recorded operation
    const restarted = createMaterialsStore({ workspace: t.ws, token, chat: null, store: PLANS });
    assert.equal(restarted.commit({ candidateId: pv.candidateId, operationId: opId }).replayed, true);
    assert.equal(restarted.operation(opId).outcome.adoption.filmId, t.a);
  } finally {
    t.done();
  }
});

test("the film command refuses a --store without a valid value before touching anything", () => {
  const dir = mkdtempSync(join(tmpdir(), "shot-plans-cli-"));
  const ws = join(dir, "ws");
  initWorkspace(ws);
  try {
    // both locks left behind by a process that has exited, as after a crash
    const lib = new URL("../lib/script-materials.mjs", import.meta.url).href;
    const seeded = spawnSync(process.execPath, ["--input-type=module", "-e", `import { acquireLock, PLANS } from ${JSON.stringify(lib)}; console.log(JSON.stringify({ scripts: acquireLock(process.argv[1]).token, plans: acquireLock(process.argv[1], { store: PLANS }).token }));`, ws], { encoding: "utf8" });
    const tokens = JSON.parse(seeded.stdout);
    const film = (...args) => spawnSync(process.execPath, ["scripts/film-project.mjs", ...args], { encoding: "utf8" });
    const before = tree(ws);
    for (const args of [
      ["materials-unlock", ws, "--token", tokens.scripts, "--store"],
      ["materials-unlock", ws, "--store", "--token", tokens.scripts],
      ["materials-unlock", ws, "--token", tokens.scripts, "--store", "bogus"],
      ["materials-inspect", ws, "--store"],
      ["materials-inspect", ws, "--store", "--json"],
    ]) {
      const r = film(...args);
      assert.equal(r.status, 2, args.join(" "));
      assert.match(r.stderr, /--store|unknown store/);
      assert.equal(r.stdout, "");
      assert.deepEqual(tree(ws), before, `${args.join(" ")}: nothing changed`);
    }
    // given properly, it acts on exactly the named store; without the flag the default stays scripts
    assert.equal(film("materials-unlock", ws, "--store", "shot-plans", "--token", tokens.plans).status, 0);
    assert.deepEqual(Object.keys(before).filter((k) => !(k in tree(ws))), ["shot-plans/.lock"]);
    assert.equal(film("materials-unlock", ws, "--token", tokens.scripts).status, 0);
    assert.equal(Object.hasOwn(tree(ws), "script-materials/.lock"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The timeline task restates the TypeScript vocabulary (scripts cannot import it): it must not drift from the schema
// or the registered art.
test("the timeline task names every event kind, prop kind, emotion, framing and registered art key", () => {
  const root = new URL("../../", import.meta.url);
  const schema = readFileSync(new URL("packages/timeline/src/schema.ts", root), "utf8");
  const list = (name) => [...schema.match(new RegExp(`export const ${name} = \\[([^\\]]*)\\]`))[1].matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
  const events = [...schema.matchAll(/do: z\.literal\("([a-z-]+)"\)/g)].map((m) => m[1]);
  const art = readFileSync(new URL("apps/web/src/lib/film-art.ts", root), "utf8");
  const keys = (name) => [...art.slice(art.indexOf(`export const ${name}`)).split("\n};")[0].matchAll(/^ {2}"?([a-z0-9-]+)"?: \{/gm)].map((m) => m[1]);
  const vocab = { events, props: list("PROP_KINDS"), emotions: list("EMOTIONS"), framings: list("FRAMINGS"), plates: keys("PLATES"), sheets: keys("SHEETS"), pictures: keys("PICTURES") };
  assert.ok(events.length >= 16 && vocab.props.length >= 8 && vocab.emotions.length >= 9 && vocab.framings.length >= 4 && vocab.plates.length && vocab.sheets.length && vocab.pictures.length, JSON.stringify(vocab));
  for (const [what, words] of Object.entries(vocab)) for (const w of words) assert.match(TIMELINE_TASK, new RegExp(`(^|[^a-z-])${w}([^a-z-]|$)`, "m"), `${what}: ${w}`);
  for (const e of events) assert.match(TIMELINE_TASK, new RegExp(`^- (.*[ .] )?${e} \\{`, "m"), `event ${e} has its fields listed`);
  assert.equal(instructionsFor("timeline"), TIMELINE_INSTRUCTIONS);
  const input = turnInput({ filmId: "f", brief: "b", withBrief: false, responseLanguage: "vi", message: "Write the film.", task: "timeline" });
  assert.ok(input.startsWith(`Task (film timeline, DYL guidance for the scene timeline format v1 in this text chat):\n<<<\n${TIMELINE_TASK}\n>>>\n\nReply language for the title, names, titles, captions and lines: Vietnamese`));
});

test("the story-ideas task works in a brief-only chat, is shown in full, and its reply is never a plan", async () => {
  const reply = '```dyl-story-ideas\n{"ideas":[]}\n```\n';
  const t = await setup([reply]);
  try {
    const c = t.chat.create(t.b);
    await ready(t.chat, c.id);
    const p = await turn(t, c.id, "A paper boat", "story-ideas");
    assert.ok(p.input.includes(`Task (story ideas, DYL guidance for brainstorming a short animation in this text chat):\n<<<\n${STORY_IDEAS_TASK}\n>>>\n\nReply language for the idea texts: English.\n\nA paper boat`));
    // Codex keeps the instructions its conversation started with; Claude Code takes the task's own per turn
    assert.equal(p.instructions, INSTRUCTIONS);
    assert.equal(instructionsFor("story-ideas"), STORY_IDEAS_INSTRUCTIONS);
    assert.equal(t.native.turns()[0], p.input);
    assert.equal(t.chat.get(c.id).turns[0].task, "story-ideas");
    assert.equal(t.chat.get(c.id).turns[0].reply, reply);
    const body = { destination: { kind: "new", title: "T" }, adopt: false, expectedAdoption: null };
    assert.throws(() => t.plans.preview(c.id, 0, body), (e) => e.category === "source-unavailable");
  } finally {
    t.done();
  }
});

test("the story-ideas task asks for the playbook, original ideas and the exact block", () => {
  for (const w of ["```dyl-story-ideas", "6 to 8 ideas", "first 3 seconds", "three attempts", "beat of silence", "surprise failure", "cute recovery", "loops back to the opening", "original", '"score": 1…5']) assert.ok(STORY_IDEAS_TASK.includes(w), w);
  assert.ok(STORY_IDEAS_INSTRUCTIONS.includes("```dyl-story-ideas"));
});
