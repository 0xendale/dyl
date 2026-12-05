// Issue #93 (slice 2): the scene-data@1 chat task, scene candidates from completed task turns, and accepting one for
// a shot. Real chat host, real script/plan/resource stores; the "model" is a FAKE Claude Code process injected through
// the host's spawn hook that answers with fixed synthetic scene JSON. It proves the data path, not model quality.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import * as nodeFs from "node:fs";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { createChatHost, INSTRUCTIONS, turnInput } from "../lib/codex-chat.mjs";
import { claudeArgs } from "../lib/provider-chat.mjs";
import { castProblems } from "../../apps/web/src/lib/rig-kit.mjs";
import { acquireLock } from "../lib/script-materials.mjs";
import { BUILTIN_KIT, createResourceStore, inspectResources, RESOURCES } from "../lib/film-resources.mjs";
import { createCompanion } from "../lib/film-companion.mjs";
import { seedWorkspace } from "./resource-fixtures.mjs";

const KIT = JSON.parse(readFileSync(BUILTIN_KIT.path, "utf8"));
const tree = (d) => {
  const out = {};
  const walk = (x, rel) => {
    for (const e of readdirSync(x, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (r.endsWith(".lock")) continue;
      if (e.isSymbolicLink()) out[r] = `link:${nodeFs.readlinkSync(join(x, e.name))}`;
      else if (e.isDirectory()) walk(join(x, e.name), r);
      else out[r] = createHash("sha256").update(readFileSync(join(x, e.name))).digest("hex");
    }
  };
  walk(d, "");
  return out;
};
const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
};
const refusal = async (fn, category) => {
  try {
    await fn();
  } catch (e) {
    assert.equal(e.category ?? e.error, category, e.message);
    return e;
  }
  assert.fail(`expected ${category}`);
};

// FAKE model: a Claude Code stand-in speaking its stream-json; the reply is `reply(input)`.
function fakeClaude(reply) {
  const inputs = [], argv = [];
  const spawn = (bin, args) => {
    argv.push(args);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => setImmediate(() => child.emit("exit", 0));
    child.stdin = Object.assign(new EventEmitter(), {
      end: (line) => {
        const input = JSON.parse(line).message.content;
        inputs.push(input);
        const text = reply(input);
        const out = [{ type: "system", subtype: "init", tools: [], mcp_servers: [] }, { type: "assistant", message: { content: [{ type: "text", text }] } }, { type: "result", subtype: "success", result: text }];
        setImmediate(() => {
          child.stdout.emit("data", Buffer.from(out.map((x) => JSON.stringify(x)).join("\n") + "\n"));
          child.stdout.readableEnded = true;
          child.emit("exit", 0);
        });
      },
    });
    return child;
  };
  return { spawn, inputs, argv };
}
// The sample motion of the kit, under a new key, as a fenced JSON reply (what a cooperative model would answer).
const sceneReply = (key, base = KIT.scenes[1], edit = (s) => s) => `Here is the scene.\n\`\`\`json\n${JSON.stringify(edit({ ...structuredClone(base), key, title: `Shot motion ${key}` }))}\n\`\`\`\n`;

async function setup(reply = (input) => sceneReply(`ep-shot-${/Selected shot: (\d+)/.exec(input)?.[1] ?? "x"}`)) {
  const seed = seedWorkspace();
  const lock = acquireLock(seed.ws, { store: RESOURCES, inspect: inspectResources });
  const fake = fakeClaude(reply);
  const chat = createChatHost({ workspace: seed.ws, providers: ["claude"], spawn: fake.spawn, claude: { bin: "fake-claude" } });
  const resources = createResourceStore({ workspace: seed.ws, token: lock.token, chat });
  const p = resources.previewBuiltinKit({});
  resources.commit({ candidateId: p.candidateId, operationId: randomUUID() });
  const open = (filmId = seed.a) => chat.create(filmId, { snapshot: seed.scripts.selectedScript(filmId), recheck: () => seed.scripts.selectedScript(filmId) }, "claude");
  // exactly what the companion does for a scene-data turn: context resolved on the server at Preview and at Send
  const ask = async (c, shotNumber, message = "Motion for this shot, please.") => {
    const body = { message, responseLanguage: "en", task: "scene-data" };
    const pv = chat.preview(c.id, body, resources.sceneContext(c.filmId, shotNumber));
    chat.send(c.id, { ...body, contextId: pv.contextId }, resources.sceneContext(c.filmId, shotNumber));
    await until(() => chat.get(c.id).turns.at(-1).outcome !== "running");
    return chat.get(c.id).turns.length - 1;
  };
  return { ...seed, chat, resources, fake, open, ask, token: lock.token };
}

test("the scene-data task shows its exact server context before Send; ordinary chat is unchanged", async () => {
  const s = await setup();
  try {
    const c = s.open();
    const ctx = s.resources.sceneContext(s.a, 2);
    const pv = s.chat.preview(c.id, { message: "Go.", responseLanguage: "en", task: "scene-data" }, ctx);
    const planAdoption = s.plans.summary().adoptions[s.a];
    for (const needle of ["Task (scene data", "Selected shot: 2", "Shot 2 · 6s", planAdoption.operationId, s.scripts.selectedScript(s.a).sha256, "odile", KIT.resources[0].parts ? "paper-biped@1" : "", "gripA", "seated", "cannot see"]) assert.ok(pv.input.includes(needle), needle);
    assert.ok(!pv.input.includes("<svg"), "no art is sent");
    // an ordinary message is exactly the earlier text
    const plain = s.chat.preview(c.id, { message: "Hello", responseLanguage: "en" });
    assert.equal(plain.input, turnInput({ filmId: s.a, brief: "A synthetic brief.\n", withBrief: true, responseLanguage: "en", message: "Hello", script: { ...s.scripts.selectedScript(s.a) }, history: [] }));
    // the task needs the context, a chat that shares the script and a film with a plan
    await refusal(() => s.chat.preview(c.id, { message: "Go.", responseLanguage: "en", task: "scene-data" }), "scene-context-required");
    await refusal(() => s.resources.sceneContext(s.b, 1), "plan-not-selected");
    await refusal(() => s.resources.sceneContext(s.a, 61), "bad-request");
    const briefOnly = s.chat.create(s.a, null, "claude");
    await refusal(() => s.chat.preview(briefOnly.id, { message: "Go.", responseLanguage: "en", task: "scene-data" }, ctx), "script-required");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("Send refuses a changed context: plan re-selected (A→B→A), a new resource revision, a changed shot choice", async () => {
  const s = await setup();
  try {
    const c = s.open();
    const body = { message: "Go.", responseLanguage: "en", task: "scene-data" };
    const stale = async (change) => {
      const pv = s.chat.preview(c.id, body, s.resources.sceneContext(s.a, 1));
      change();
      await refusal(() => s.chat.send(c.id, { ...body, contextId: pv.contextId }, s.resources.sceneContext(s.a, 1)), "context-changed");
    };
    // the same plan revision chosen again is a new selection (operation id): refused
    const plan = s.plans.summary().materials[0];
    await stale(() => s.plans.adopt(s.a, { materialId: plan.id, revision: 1, expectedAdoption: s.plans.summary().adoptions[s.a], operationId: randomUUID() }));
    // a newer approved revision of the letter
    const k = structuredClone(KIT);
    k.resources[2].title = "Letter, revised";
    await stale(() => s.resources.commit({ candidateId: s.resources.previewUpload({ kit: { ...k, scenes: [] } }).candidateId, operationId: randomUUID() }));
    // the shot's own choice changed (drawn default recorded)
    await stale(() => s.resources.bind(s.a, { shotNumber: 1, scene: null, plan: { materialId: plan.id, revision: 1, sha256: plan.revisions[0].sha256 }, expected: null, operationId: randomUUID() }));
    assert.equal(s.fake.inputs.length, 0, "nothing reached the model");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("candidates come only from completed scene-data turns; malformed replies are refused with zero writes", async () => {
  let next = "";
  const s = await setup(() => next);
  try {
    const c = s.open();
    // an ordinary turn cannot become a scene
    next = sceneReply("ep-a");
    const body = { message: "Hi", responseLanguage: "en" };
    s.chat.send(c.id, { ...body, contextId: s.chat.preview(c.id, body).contextId });
    await until(() => s.chat.get(c.id).turns[0].outcome === "completed");
    await refusal(() => s.resources.previewScene(c.id, 0), "source-unavailable");
    await refusal(() => s.resources.previewScene(c.id, 9), "source-unavailable");
    const before = tree(s.ws);
    const bad = {
      prose: "I would have her open the letter slowly.",
      twoObjects: `${sceneReply("ep-b")}\n${sceneReply("ep-c")}`,
      brokenJson: "```json\n{\"format\": \"dyl-rig-scene\",\n```",
      unknownTrack: sceneReply("ep-d", undefined, (x) => ({ ...x, tracks: { ...x.tracks, teleport: [[0, 1]] } })),
      foreignCast: sceneReply("ep-e", undefined, (x) => ({ ...x, cast: { ...x.cast, sheet: { key: "letter", sha256: "0".repeat(64) } } })),
      brokenContact: sceneReply("ep-f", undefined, (x) => ({ ...x, tracks: { ...x.tracks, handBack: [[0, [400, 400]]] } })),
      resourceKey: sceneReply("odile"),
      svgInside: sceneReply("ep-g", undefined, (x) => ({ ...x, title: "<svg onload=x>" })),
      huge: sceneReply("ep-h", undefined, (x) => ({ ...x, title: "é".repeat(40_000) })),
    };
    for (const [name, text] of Object.entries(bad)) {
      next = text;
      const i = await s.ask(c, 2);
      const e = await refusal(() => s.resources.previewScene(c.id, i), name === "resourceKey" ? "key-conflict" : "scene-invalid");
      if (name !== "resourceKey") assert.ok(Array.isArray(e.problems) && e.problems.length, name);
    }
    assert.deepEqual(tree(s.ws), before, "no write for any refused reply");
    // a good reply previews with diagnostics and writes nothing either
    next = sceneReply("ep-good");
    const i = await s.ask(c, 2);
    const pv = s.resources.previewScene(c.id, i);
    assert.equal(pv.scene.key, "ep-good");
    assert.equal(pv.shotNumber, 2);
    assert.equal(pv.diagnostics.contact.maxGapPx, 0);
    assert.deepEqual(tree(s.ws), before);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("accepting pins exact scene, resources, script, plan and the shot version; other shots are untouched; replay, Undo, restart", async () => {
  const s = await setup();
  try {
    const c = s.open();
    const one = s.resources.previewScene(c.id, await s.ask(c, 1));
    const op1 = s.resources.acceptScene({ candidateId: one.candidateId, operationId: randomUUID() });
    const two = s.resources.previewScene(c.id, await s.ask(c, 2));
    const before = tree(join(s.ws, "film-resources", "blobs"));
    const opId = randomUUID();
    const op2 = s.resources.acceptScene({ candidateId: two.candidateId, operationId: opId });
    assert.equal(op2.kind, "accept");
    // lost answer: the same request replays; reading the operation tells
    assert.equal(s.resources.acceptScene({ candidateId: two.candidateId, operationId: opId }).replayed, true);
    assert.equal(s.resources.operation(opId).kind, "accept");
    await refusal(() => s.resources.acceptScene({ candidateId: one.candidateId, operationId: opId }), "operation-conflict");
    const sum = s.resources.summary();
    const b1 = sum.bindings[s.a][1], b2 = sum.bindings[s.a][2];
    assert.equal(b1.operationId, op1.operationId, "shot 1 untouched by shot 2's acceptance");
    assert.equal(b2.operationId, opId);
    const item = sum.items.find((x) => x.id === b2.itemId);
    assert.equal(item.key, "ep-shot-2");
    const rev = item.revisions[0];
    assert.equal(rev.source.kind, "chat-reply");
    assert.equal(rev.source.task, "scene-data@1");
    assert.equal(rev.source.chatId, c.id);
    assert.equal(rev.source.replySha256, createHash("sha256").update(s.chat.completedReply(c.id, rev.source.turnIndex).text).digest("hex"));
    assert.deepEqual(rev.pins.map((p) => p.role), ["character", "setting", "sheet"]);
    for (const p of rev.pins) assert.equal(sum.items.find((x) => x.id === p.itemId).revisions[p.revision - 1].sha256, p.sha256);
    // existing blobs (resources, shot 1) are byte-identical; the kit's own provenance stays kit-import
    const after = tree(join(s.ws, "film-resources", "blobs"));
    for (const [k, v] of Object.entries(before)) assert.equal(after[k], v);
    assert.ok(sum.items.filter((x) => x.kind !== "scene").every((x) => x.revisions.every((r) => r.source.kind === "kit-import")));
    // Undo puts back the shot's previous choice (the drawn default: never chosen before) as a new choice
    const u = s.resources.undo(opId, { operationId: randomUUID() });
    assert.equal(u.outcome.to.default, true);
    await refusal(() => s.resources.undo(opId, { operationId: randomUUID() }), "undo-conflict");
    // restart: a new store reads and validates the same history
    const again = createResourceStore({ workspace: s.ws, token: s.token, chat: s.chat });
    assert.equal(inspectResources(s.ws).state, "ok", inspectResources(s.ws).problems.join("; "));
    assert.equal(again.operation(op1.operationId).kind, "accept");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("acceptance refuses selection changes after the turn (incl. A→B→A) and unavailable pins, with zero writes", async () => {
  const s = await setup();
  try {
    const c = s.open();
    const plan = s.plans.summary().materials[0];
    const ledger = join(s.ws, "film-resources", "ledger.json");
    const check = async (change, category) => {
      const pv = s.resources.previewScene(c.id, await s.ask(c, 3));
      change();
      const bytes = readFileSync(ledger);
      await refusal(() => s.resources.acceptScene({ candidateId: pv.candidateId, operationId: randomUUID() }), category);
      assert.deepEqual(readFileSync(ledger), bytes);
    };
    await check(() => s.plans.adopt(s.a, { materialId: plan.id, revision: 1, expectedAdoption: s.plans.summary().adoptions[s.a], operationId: randomUUID() }), "plan-changed");
    const sel = s.scripts.selectedScript(s.a);
    const c2 = s.chat; // the chat's script check would refuse a new turn; acceptance checks the film's current script itself
    await check(() => s.scripts.adopt(s.a, { materialId: sel.materialId, revision: sel.revision, expectedAdoption: { materialId: sel.materialId, revision: sel.revision, operationId: sel.operationId }, operationId: randomUUID() }), "script-changed");
    void c2;
    const c3 = s.open();
    const pv = s.resources.previewScene(c3.id, await s.ask(c3, 3));
    const planNow = s.plans.summary();
    s.resources.bind(s.a, { shotNumber: 3, scene: null, plan: { materialId: plan.id, revision: planNow.adoptions[s.a].revision, sha256: plan.revisions[0].sha256 }, expected: null, operationId: randomUUID() });
    await refusal(() => s.resources.acceptScene({ candidateId: pv.candidateId, operationId: randomUUID() }), "stale");
    const pv2 = s.resources.previewScene(c3.id, await s.ask(c3, 4));
    const letter = s.resources.summary().items.find((x) => x.key === "letter").revisions[0];
    const blob = join(s.ws, "film-resources", "blobs", `${letter.sha256}.json`);
    nodeFs.chmodSync(blob, 0o600);
    writeFileSync(blob, "{}");
    await refusal(() => s.resources.acceptScene({ candidateId: pv2.candidateId, operationId: randomUUID() }), "pin-unavailable");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a chat-reply source is only valid on a scene revision; a damaged ledger saying otherwise is corrupt", async () => {
  const s = await setup();
  try {
    const c = s.open();
    s.resources.acceptScene({ candidateId: s.resources.previewScene(c.id, await s.ask(c, 1)).candidateId, operationId: randomUUID() });
    const ledger = join(s.ws, "film-resources", "ledger.json");
    const l = JSON.parse(readFileSync(ledger, "utf8"));
    const chatSource = l.items.find((x) => x.kind === "scene" && x.revisions[0].source.kind === "chat-reply").revisions[0].source;
    l.items.find((x) => x.key === "odile").revisions[0].source = chatSource;
    writeFileSync(ledger, JSON.stringify(l));
    assert.equal(inspectResources(s.ws).state, "corrupt");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("companion: sceneTask capability, shot number only with the task, and the candidate routes", async () => {
  const s = await setup();
  const port = await new Promise((resolve) => {
    const t = createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = t.address();
      t.close(() => resolve(p));
    });
  });
  const { server, code } = createCompanion({ workspace: s.ws, port, chat: s.chat, materials: s.scripts, plans: s.plans, resources: s.resources });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const call = async (path, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: body === undefined ? "GET" : "POST", headers: { origin: "http://localhost:3000", authorization: `Bearer ${code}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  try {
    assert.equal((await call("/v1/film-companion")).body.sceneTask, true);
    const c = (await call(`/v1/films/${s.a}/chats`, { includeScript: true, provider: "claude" })).body.chat;
    assert.equal((await call(`/v1/chats/${c.id}/preview`, { message: "Go", responseLanguage: "en", task: "scene-data" })).status, 400);
    assert.equal((await call(`/v1/chats/${c.id}/preview`, { message: "Go", responseLanguage: "en", shotNumber: "1" })).status, 400);
    assert.equal((await call(`/v1/chats/${c.id}/preview`, { message: "Go", responseLanguage: "en", task: "scene-data", shotNumber: "0" })).status, 400);
    const pv = await call(`/v1/chats/${c.id}/preview`, { message: "Go", responseLanguage: "en", task: "scene-data", shotNumber: "1" });
    assert.equal(pv.status, 200, JSON.stringify(pv.body));
    assert.ok(pv.body.preview.input.includes("Selected shot: 1"));
    const sent = await call(`/v1/chats/${c.id}/turns`, { contextId: pv.body.preview.contextId, message: "Go", responseLanguage: "en", task: "scene-data", shotNumber: "1" });
    assert.equal(sent.status, 202, JSON.stringify(sent.body));
    await until(() => s.chat.get(c.id).turns[0].outcome === "completed");
    assert.equal((await call(`/v1/chats/${c.id}`)).body.chat.turns[0].task, "scene-data");
    const cand = await call(`/v1/chats/${c.id}/turns/0/scene-preview`, {});
    assert.equal(cand.status, 200, JSON.stringify(cand.body));
    const acc = await call("/v1/film-resources/scene-accept", { candidateId: cand.body.preview.candidateId, operationId: randomUUID() });
    assert.equal(acc.status, 200, JSON.stringify(acc.body));
    assert.equal(acc.body.operation.kind, "accept");
    const bad = await call("/v1/film-resources/scene-accept", { candidateId: randomUUID(), operationId: randomUUID() });
    assert.equal(bad.body.error, "candidate-unknown");
  } finally {
    server.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a scene-data shot must exist in the plan as the app splits it: refused before Send and before any write", async () => {
  const s = await setup();
  try {
    const c = s.open();
    const ledger = join(s.ws, "film-resources", "ledger.json");
    const bytes = readFileSync(ledger);
    for (const n of [5, 60]) await refusal(() => s.resources.sceneContext(s.a, n), "shot-not-in-plan");
    const plan = s.plans.summary().materials[0];
    await refusal(() => s.resources.bind(s.a, { shotNumber: 5, scene: { itemId: s.resources.summary().items.find((x) => x.kind === "scene").id, revision: 1 }, plan: { materialId: plan.id, revision: 1, sha256: plan.revisions[0].sha256 }, expected: null, operationId: randomUUID() }), "shot-not-in-plan");
    assert.equal(s.fake.inputs.length, 0, "nothing reached the model");
    assert.deepEqual(readFileSync(ledger), bytes);
    assert.ok(s.resources.sceneContext(s.a, 4).text.includes("Selected shot: 4"));
    void c;
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("shot numbering is the app parser's: headers, numbered lists, paragraphs, gaps and empty plans", async () => {
  const { planDrafts } = await import("../../apps/web/src/lib/plan-shots.mjs");
  const count = (t) => planDrafts(t).drafts.length;
  assert.equal(count("Shot 1 · 4s\nA.\n\nShot 7 · 4s\nB.\n"), 2, "header numbers are labels; shots are counted in order");
  assert.equal(count("Shot 7\nOnly one.\n"), 1);
  assert.equal(count("1. First.\n2. Second.\n3. Third.\n"), 3);
  assert.equal(count("A paragraph.\n\nAnother paragraph.\n"), 2);
  assert.equal(count("One. Two. Three. Four. Five. Six. Seven."), 4);
  assert.equal(count("   \n"), 0);
  assert.equal(count(Array.from({ length: 70 }, (_, i) => `Shot ${i + 1}\nx`).join("\n")), 60);
});

// ---- scene-data replies that are prose (owner report): the instructions the provider actually gets, and recovery ----

const systemPrompt = (args) => args[args.indexOf("--system-prompt") + 1];
// SYNTHETIC prose shaped like a script answer (scene heading, visuals, props, actions, dialogue, sound sections)
const PROSE = ["CẢNH 1 — PHÒNG TỔNG HỢP (TỔNG HỢP GIẢ LẬP)", "Hình ảnh: một căn phòng giả lập.", "Đạo cụ: một lá thư giả lập.", "Hành động: nhân vật giả lập mở thư.", "Lời thoại: \"Câu thoại giả lập.\"", "Âm thanh: tiếng nền giả lập.", "", "CẢNH 2 — HÀNH LANG GIẢ LẬP", "Hình ảnh: …"].join("\n");

test("a scene-data turn gets scene-data system instructions in the real Claude call, shown in the preview; ordinary turns are unchanged", async () => {
  const s = await setup();
  try {
    const c = s.open();
    const body = { message: "Hi", responseLanguage: "vi" };
    const plain = s.chat.preview(c.id, body);
    assert.equal(plain.instructions, INSTRUCTIONS);
    s.chat.send(c.id, { ...body, contextId: plain.contextId });
    await until(() => s.chat.get(c.id).turns[0].outcome !== "running");
    assert.deepEqual(s.fake.argv[0], claudeArgs(INSTRUCTIONS), "ordinary chat: byte-identical arguments");
    const i = await s.ask(c, 2);
    const sent = s.fake.argv[1], stdin = s.fake.inputs[1];
    const ctx = s.resources.sceneContext(s.a, 2);
    const pv = s.chat.preview(c.id, { message: "Motion for this shot, please.", responseLanguage: "en", task: "scene-data" }, ctx);
    assert.notEqual(systemPrompt(sent), INSTRUCTIONS);
    assert.equal(systemPrompt(sent), pv.instructions, "the preview shows the system instructions the provider gets");
    for (const needle of ["scene data", "```json", "not a script"]) assert.ok(systemPrompt(sent).includes(needle), needle);
    assert.ok(!/script and shot-plan writer/.test(systemPrompt(sent)));
    assert.deepEqual(sent, claudeArgs(systemPrompt(sent)), "same no-tools arguments otherwise");
    // the shared script and plan are marked as story material; the motion task comes last and governs the format
    assert.ok(stdin.indexOf("Selected script") < stdin.indexOf("Task (scene data"));
    assert.ok(/story material/i.test(stdin));
    assert.ok(stdin.includes("Reply language for the title: English"));
    assert.equal(s.chat.get(c.id).turns[i].outcome, "completed");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("the context gives an exact minimal example built from the approved resources, and it is a valid scene", async () => {
  const s = await setup();
  try {
    const text = s.resources.sceneContext(s.a, 1).text;
    const m = /Minimal valid example[^\n]*\n(\{.*\})$/m.exec(text);
    assert.ok(m, "example present");
    // the exact bytes of the example before the still scene became a shared helper (#100)
    assert.equal(m[1], '{"format":"dyl-rig-scene","version":1,"key":"example-still","title":"Example","cast":{"character":{"key":"odile","sha256":"28259fea44651e49f0676bb3f8476eafe4737d20a535e05c81a2641fac14e2ef"},"setting":{"key":"evening-room","sha256":"d067db09072d938cd68af8732965597aa6cbfb6449e163a051730d89db74761a"},"sheet":{"key":"letter","sha256":"d38749e0a38749ae488bfca80d9e49428f69be912f19288ecc592a57b2c0990a"}},"duration":4,"stance":"standing","attach":[{"t":0,"to":"handFront","anchor":"gripA"}],"tracks":{"camera":[[0,[1190,540]]],"zoom":[[0,1.5]],"root":[[0,[1190,610]]],"handFront":[[0,[60,-60]]],"handBack":[[0,[30,30]]]},"steps":{}}');
    const ex = JSON.parse(m[1]);
    const lib = s.resources.summary().items;
    const cast = {};
    for (const [role, ref] of Object.entries(ex.cast)) {
      const it = lib.find((x) => x.key === ref.key);
      cast[role] = s.resources.revision(it.id, it.revisions.findIndex((r) => r.sha256 === ref.sha256) + 1);
    }
    assert.deepEqual(castProblems(ex, cast), []);
    assert.ok(/only these resources/i.test(text) && text.includes('"unsupported"'));
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("prose and 'unsupported' answers are refused with actionable problems and zero writes; CRLF and uppercase fences parse", async () => {
  let next = "";
  const s = await setup(() => next);
  try {
    const c = s.open();
    const before = tree(s.ws);
    next = PROSE;
    let e = await refusal(async () => s.resources.previewScene(c.id, await s.ask(c, 1)), "scene-invalid");
    assert.match(e.problems[0], /prose/);
    next = 'Không thể.\n```json\n{"unsupported": "a second person and a rooftop"}\n```';
    e = await refusal(async () => s.resources.previewScene(c.id, await s.ask(c, 1)), "scene-unsupported");
    assert.deepEqual(e.problems, ["a second person and a rooftop"]);
    next = '```json\n{"unsupported": 5}\n```';
    await refusal(async () => s.resources.previewScene(c.id, await s.ask(c, 1)), "scene-invalid");
    assert.deepEqual(tree(s.ws), before);
    next = sceneReply("ep-crlf").replace(/\n/g, "\r\n").replace("```json", "```JSON");
    assert.equal(s.resources.previewScene(c.id, await s.ask(c, 1)).scene.key, "ep-crlf");
    next = `${sceneReply("ep-two")}\n\`\`\`JSON\n{}\n\`\`\``;
    await refusal(async () => s.resources.previewScene(c.id, await s.ask(c, 1)), "scene-invalid");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

// ---- review: Antigravity keeps one instruction set per conversation; the recorded shot of a scene-data turn ------

// FAKE Antigravity transport: answers each turn and keeps one conversation id after the first.
function fakeAgy(reply) {
  const stdin = [];
  const spawn = (bin, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => setImmediate(() => child.emit("exit", 0));
    child.stdin = Object.assign(new EventEmitter(), {
      end: (line) => {
        if (typeof line !== "string") return;
        const text = JSON.parse(line).message.content;
        stdin.push({ text, resumed: args.includes("--conversation") });
        const answer = reply(text);
        const out = [{ event: "init", conversation_id: "conv-1", init: { permission_mode: "request-review" } }, { event: "step_update", step_update: { step_type: "agent_response", text_delta: answer } }, { event: "result", result: { status: "SUCCESS", response: answer } }];
        setImmediate(() => {
          child.stdout.emit("data", Buffer.from(out.map((x) => JSON.stringify(x)).join("\n") + "\n"));
          child.stdout.readableEnded = true;
          child.emit("exit", 0);
        });
      },
    });
    return child;
  };
  return { spawn, stdin };
}
const prefixOf = (text) => /^<SYSTEM_INSTRUCTIONS>\n([\s\S]*?)\n<\/SYSTEM_INSTRUCTIONS>/.exec(text)?.[1] ?? null;

for (const order of [["chat", "scene-data"], ["scene-data", "chat"]]) {
  test(`Antigravity (${order.join(" then ")}): every preview shows the instructions its conversation actually has`, async () => {
    const seed = seedWorkspace();
    const lock = acquireLock(seed.ws, { store: RESOURCES, inspect: inspectResources });
    const agy = fakeAgy(() => sceneReply("ep-agy"));
    const chat = createChatHost({ workspace: seed.ws, providers: ["antigravity"], spawn: agy.spawn, agy: { bin: "fake-agy", model: "m" } });
    const resources = createResourceStore({ workspace: seed.ws, token: lock.token, chat });
    resources.commit({ candidateId: resources.previewBuiltinKit({}).candidateId, operationId: randomUUID() });
    try {
      const c = chat.create(seed.a, { snapshot: seed.scripts.selectedScript(seed.a), recheck: () => seed.scripts.selectedScript(seed.a) }, "antigravity");
      const previews = [];
      for (const task of order) {
        const body = { message: "Go.", responseLanguage: "en", ...(task === "scene-data" ? { task } : {}) };
        const ctx = task === "scene-data" ? resources.sceneContext(seed.a, 1) : null;
        const pv = chat.preview(c.id, body, ctx);
        previews.push(pv);
        chat.send(c.id, { ...body, contextId: pv.contextId }, ctx);
        await until(() => chat.get(c.id).turns.at(-1).outcome !== "running");
      }
      // the first process gets the instructions once; the continued conversation keeps them
      assert.equal(prefixOf(agy.stdin[0].text), INSTRUCTIONS);
      assert.equal(prefixOf(agy.stdin[1].text), null);
      assert.equal(agy.stdin[1].resumed, true);
      for (const pv of previews) assert.equal(pv.instructions, INSTRUCTIONS, "the preview claims what the conversation has");
      assert.equal(agy.stdin[0].text, `<SYSTEM_INSTRUCTIONS>\n${INSTRUCTIONS}\n</SYSTEM_INSTRUCTIONS>\n\n${previews[0].input}`);
      assert.equal(agy.stdin[1].text, previews[1].input);
      // the scene task's precedence still reaches the model in the turn text
      const sceneTurn = agy.stdin[order.indexOf("scene-data")].text;
      assert.ok(sceneTurn.includes("This task replaces writing script or shot-plan text for this turn"));
    } finally {
      rmSync(seed.dir, { recursive: true, force: true });
    }
  });
}

test("a scene-data turn's view names the shot it was asked for (recorded at Send); other turns name none", async () => {
  const s = await setup();
  try {
    const c = s.open();
    const body = { message: "Hi", responseLanguage: "en" };
    s.chat.send(c.id, { ...body, contextId: s.chat.preview(c.id, body).contextId });
    await until(() => s.chat.get(c.id).turns[0].outcome !== "running");
    await s.ask(c, 3);
    const [plain, scene] = s.chat.get(c.id).turns;
    assert.equal(plain.shotNumber, undefined);
    assert.equal(scene.shotNumber, 3);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("the unsupported answer is shown in the exact fenced syntax the parser accepts", async () => {
  const s = await setup();
  try {
    const text = s.resources.sceneContext(s.a, 1).text;
    assert.ok(text.includes('```json\n{"unsupported": "<what is missing, under 300 characters>"}\n```'));
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

// ---- issue #98: an explicit shot cast ({role: {itemId, revision}}) ------------------------------------------------
// A second synthetic kit beside the sample: same rigs, other keys (so other hashes), no scenes.
const archiveKit = (title = "Archivist · synthetic") => ({ ...structuredClone(KIT), title: "Synthetic archive kit", scenes: [], resources: KIT.resources.slice(0, 3).map((r, i) => ({ ...structuredClone(r), key: ["archivist", "archive-desk", "ledger-page"][i], title: [title, "Archive desk · synthetic", "Ledger page · synthetic"][i] })) });
async function castSetup(reply) {
  const s = await setup(reply);
  s.resources.commit({ candidateId: s.resources.previewUpload({ kit: archiveKit() }).candidateId, operationId: randomUUID() });
  const sum = () => s.resources.summary();
  const ref = (key, n = 1) => ({ itemId: sum().items.find((x) => x.key === key).id, revision: n });
  const archive = () => ({ character: ref("archivist"), setting: ref("archive-desk"), sheet: ref("ledger-page") });
  const askCast = async (c, shotNumber, cast, message = "Motion for this shot, please.") => {
    const body = { message, responseLanguage: "en", task: "scene-data" };
    const pv = s.chat.preview(c.id, body, s.resources.sceneContext(c.filmId, shotNumber, cast));
    s.chat.send(c.id, { ...body, contextId: pv.contextId }, s.resources.sceneContext(c.filmId, shotNumber, cast));
    await until(() => s.chat.get(c.id).turns.at(-1).outcome !== "running");
    return s.chat.get(c.id).turns.length - 1;
  };
  return { ...s, sum, ref, archive, askCast };
}
// the sample's open-letter motion, cast with the given keys at their first revision
const castReply = (s, key, keys) => sceneReply(key, KIT.scenes[1], (x) => ({ ...x, cast: Object.fromEntries(Object.entries(keys).map(([role, k]) => [role, { key: k, sha256: s.sum().items.find((i) => i.key === k).revisions[0].sha256 }])) }));

test("castRefs: exact roles and {itemId, revision} only; empty, malformed, unknown-role and non-scalar refusals", async () => {
  const { castRefs } = await import("../lib/film-resources.mjs");
  const id = randomUUID(), ok = { itemId: id, revision: 1 };
  assert.deepEqual(castRefs({ character: ok, setting: ok, sheet: ok }), { character: ok, setting: ok, sheet: ok });
  assert.deepEqual(castRefs({ arm: { itemId: id, revision: 2 }, character: ok, setting: ok, sheet: ok }).arm, { itemId: id, revision: 2 });
  for (const bad of [null, [], "x", {}, { character: ok, setting: ok }, { character: ok, setting: ok, sheet: ok, extra: ok }, { character: ok, setting: ok, sheet: { ...ok, sha256: "0".repeat(64) } }, { character: ok, setting: ok, sheet: { itemId: id } }, { character: ok, setting: ok, sheet: { itemId: id, revision: "1" } }, { character: ok, setting: ok, sheet: { itemId: id, revision: 0 } }, { character: ok, setting: ok, sheet: { itemId: id, revision: 1.5 } }, { character: ok, setting: ok, sheet: { itemId: id, revision: [1] } }, { character: ok, setting: ok, sheet: { itemId: [id], revision: 1 } }, { character: ok, setting: ok, sheet: { itemId: "odile", revision: 1 } }, { character: ok, setting: ok, sheet: [ok] }, { character: ok, setting: ok, sheet: null }])
    assert.equal(castRefs(bad), null, JSON.stringify(bad));
  assert.equal(castRefs(JSON.parse(`{"character":${JSON.stringify(ok)},"setting":${JSON.stringify(ok)},"sheet":${JSON.stringify(ok)},"__proto__":${JSON.stringify(ok)}}`)), null);
});

test("an explicit cast shares only the chosen revisions; a reply naming another character is refused with zero writes; the right one is accepted with those pins", async () => {
  let next = "";
  const s = await castSetup(() => next);
  try {
    const c = s.open();
    const cast = s.archive();
    const ctx = s.resources.sceneContext(s.a, 1, cast);
    for (const needle of ["archivist", "archive-desk", "ledger-page", "Cast chosen by the owner", "(no courier arm)"]) assert.ok(ctx.text.includes(needle), needle);
    for (const other of ["odile", "evening-room", "\"letter\"", "courier-arm"]) assert.ok(!ctx.text.includes(other), `${other} is not shared`);
    const example = JSON.parse(ctx.text.split("\n").at(-1));
    assert.deepEqual(Object.keys(example.cast).sort(), ["character", "setting", "sheet"]);
    assert.equal(example.cast.character.key, "archivist");
    assert.deepEqual(ctx.ref.cast, cast);
    assert.deepEqual(ctx.ref.resources.map((x) => x.role), ["character", "setting", "sheet"]);
    // the turn records the cast it was asked with (shown for retry)
    next = castReply(s, "ep-wrong", { character: "odile", setting: "archive-desk", sheet: "ledger-page" });
    const wrong = await s.askCast(c, 1, cast);
    assert.deepEqual(s.chat.get(c.id).turns[wrong].cast, cast);
    assert.equal(s.chat.get(c.id).turns[wrong].shotNumber, 1);
    const before = tree(s.ws);
    const e = await refusal(() => s.resources.previewScene(c.id, wrong), "scene-invalid");
    assert.match(e.problems[0], /not the character chosen/);
    // a prop of the right kind in the wrong role is refused too (the sheet role is the chosen ledger page only)
    next = castReply(s, "ep-wrong2", { character: "archivist", setting: "archive-desk", sheet: "letter" });
    await refusal(async () => s.resources.previewScene(c.id, await s.askCast(c, 1, cast)), "scene-invalid");
    assert.deepEqual(tree(s.ws), before, "no write for a refused reply");
    next = castReply(s, "ep-archive", { character: "archivist", setting: "archive-desk", sheet: "ledger-page" });
    const pv = s.resources.previewScene(c.id, await s.askCast(c, 1, cast));
    assert.deepEqual(Object.fromEntries(pv.pins.map((p) => [p.role, { itemId: p.itemId, revision: p.revision }])), cast);
    const op = s.resources.acceptScene({ candidateId: pv.candidateId, operationId: randomUUID() });
    const b = s.sum().bindings[s.a][1];
    assert.equal(b.operationId, op.operationId);
    assert.deepEqual(s.sum().items.find((x) => x.id === b.itemId).revisions[0].pins.map((p) => p.itemId), [cast.character.itemId, cast.setting.itemId, cast.sheet.itemId]);
    // the derived-default source: the film's most recent scene binding, by the ledger's record order
    assert.deepEqual(s.sum().recentScene, { [s.a]: op.operationId });
    assert.equal(s.sum().items.find((x) => x.key === "ledger-page").revisions[0].rig, "folded-sheet@1");
    assert.equal(s.sum().items.find((x) => x.id === b.itemId).revisions[0].rig, null);
    assert.equal(inspectResources(s.ws).state, "ok");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a newer unselected revision never changes a chosen cast's context; wrong role, unknown and unavailable picks are refused", async () => {
  const s = await castSetup();
  try {
    const c = s.open();
    const cast = s.archive();
    const body = { message: "Go.", responseLanguage: "en", task: "scene-data" };
    const pv = s.chat.preview(c.id, body, s.resources.sceneContext(s.a, 1, cast));
    // a newer archivist revision and a newer sample letter: neither was chosen
    s.resources.commit({ candidateId: s.resources.previewUpload({ kit: archiveKit("Archivist · revised") }).candidateId, operationId: randomUUID() });
    const k = structuredClone(KIT);
    k.resources[2].title = "Letter, revised";
    s.resources.commit({ candidateId: s.resources.previewUpload({ kit: { ...k, scenes: [] } }).candidateId, operationId: randomUUID() });
    assert.equal(s.sum().items.find((x) => x.key === "archivist").revisions.length, 2);
    assert.equal(s.resources.sceneContext(s.a, 1, cast).text, s.resources.sceneContext(s.a, 1, cast).text);
    s.chat.send(c.id, { ...body, contextId: pv.contextId }, s.resources.sceneContext(s.a, 1, cast));
    assert.equal(s.chat.get(c.id).turns.length, 1, "the earlier preview is still current");
    // choosing the newer revision is a different context
    assert.notEqual(s.resources.sceneContext(s.a, 1, { ...cast, character: s.ref("archivist", 2) }).text, s.resources.sceneContext(s.a, 1, cast).text);
    await refusal(() => s.resources.sceneContext(s.a, 1, { ...cast, character: cast.setting }), "cast-invalid");
    await refusal(() => s.resources.sceneContext(s.a, 1, { ...cast, sheet: s.ref("courier-arm") }), "cast-invalid");
    await refusal(() => s.resources.sceneContext(s.a, 1, { ...cast, arm: s.ref("letter") }), "cast-invalid");
    await refusal(() => s.resources.sceneContext(s.a, 1, { ...cast, character: { itemId: randomUUID(), revision: 1 } }), "cast-invalid");
    await refusal(() => s.resources.sceneContext(s.a, 1, { ...cast, character: s.ref("archivist", 3) }), "cast-invalid");
    assert.ok(s.resources.sceneContext(s.a, 1, { ...cast, arm: s.ref("courier-arm") }).text.includes("courier-arm"));
    const page = s.sum().items.find((x) => x.key === "ledger-page").revisions[0];
    const blob = join(s.ws, "film-resources", "blobs", `${page.sha256}.json`);
    nodeFs.chmodSync(blob, 0o600);
    writeFileSync(blob, "{}");
    await refusal(() => s.resources.sceneContext(s.a, 1, cast), "pin-unavailable");
    assert.equal(s.fake.inputs.length, 1);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("companion: sceneCast capability and exact cast body (nested keys, types, roles); legacy body without cast unchanged", async () => {
  const s = await castSetup();
  const port = await new Promise((resolve) => {
    const t = createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = t.address();
      t.close(() => resolve(p));
    });
  });
  const { server, code } = createCompanion({ workspace: s.ws, port, chat: s.chat, materials: s.scripts, plans: s.plans, resources: s.resources });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const call = async (path, body, raw) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: body === undefined && raw === undefined ? "GET" : "POST", headers: { origin: "http://localhost:3000", authorization: `Bearer ${code}`, "content-type": "application/json" }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    return { status: res.status, body: await res.json() };
  };
  try {
    assert.equal((await call("/v1/film-companion")).body.sceneCast, true);
    const c = (await call(`/v1/films/${s.a}/chats`, { includeScript: true, provider: "claude" })).body.chat;
    const cast = s.archive();
    const base = { message: "Go", responseLanguage: "en", task: "scene-data", shotNumber: "1" };
    for (const bad of [{ ...base, cast: [] }, { ...base, cast: "x" }, { ...base, cast: null }, { ...base, cast: {} }, { ...base, cast: { ...cast, sheet: { ...cast.sheet, revision: "1" } } }, { ...base, cast: { ...cast, prop: cast.sheet } }, { message: "Go", responseLanguage: "en", task: "chat", cast }, { message: "Go", responseLanguage: "en", cast }, { ...base, cast, extra: "x" }])
      assert.equal((await call(`/v1/chats/${c.id}/preview`, bad)).status, 400, JSON.stringify(bad));
    const wrong = await call(`/v1/chats/${c.id}/preview`, { ...base, cast: { ...cast, character: cast.setting } });
    assert.equal(wrong.body.error, "cast-invalid");
    assert.ok(wrong.body.problems[0].startsWith("character:"));
    const pv = await call(`/v1/chats/${c.id}/preview`, { ...base, cast });
    assert.equal(pv.status, 200, JSON.stringify(pv.body));
    assert.ok(!pv.body.preview.input.includes("odile"));
    // a different cast at Send is a different context
    assert.equal((await call(`/v1/chats/${c.id}/turns`, { ...base, contextId: pv.body.preview.contextId, cast: { ...cast, arm: s.ref("courier-arm") } })).body.error, "context-changed");
    assert.equal((await call(`/v1/chats/${c.id}/turns`, { ...base, contextId: pv.body.preview.contextId })).body.error, "context-changed", "no cast = the whole library: not the previewed context");
    const sent = await call(`/v1/chats/${c.id}/turns`, { ...base, contextId: pv.body.preview.contextId, cast });
    assert.equal(sent.status, 202, JSON.stringify(sent.body));
    assert.deepEqual(sent.body.chat.turns[0].cast, cast);
    // an older web app: no cast, the whole library as before
    const legacy = await call(`/v1/chats/${c.id}/preview`, base);
    assert.ok(legacy.body.preview.input.includes("odile") && legacy.body.preview.input.includes("archivist"));
  } finally {
    server.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});
