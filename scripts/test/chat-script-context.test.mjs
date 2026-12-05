// Issue #83: an opted-in chat carries the film's selected script revision. Real script-materials store, real chat
// host with a fake `codex app-server` (no model), real companion routes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatError, createChatHost, LIMITS } from "../lib/codex-chat.mjs";
import { createCompanion } from "../lib/film-companion.mjs";
import { createFilm, initWorkspace } from "../lib/film-project.mjs";
import { acquireLock, createMaterialsStore, releaseLock } from "../lib/script-materials.mjs";

const SCRIPT = "﻿CẢNH 1 — Mưa  \r\n\r\nBà kể:\t“Ngày xưa…”\n";
const SCRIPT2 = "CẢNH 1 (bản 2)\n";
const BRIEF = "Brief A\r\n";
const sha = (s) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");
const SRC_CHAT = "srcchat_abcdefghijklmnop";
const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
};

// A fake app-server: answers the start sequence and completes each turn with a fixed reply.
function fakeNative() {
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
          emit({ method: "item/agentMessage/delta", params: { threadId: "thr-1", turnId: id, itemId: "m1", delta: "ok" } });
          emit({ method: "turn/completed", params: { threadId: "thr-1", turn: { id, status: "completed", error: null, items: [] } } });
        } else emit({ id: m.id, error: { code: -32601, message: "unexpected" } });
        return true;
      },
    });
    return child;
  };
  return { spawn, sent, turns: () => sent.filter((m) => m.method === "turn/start").map((m) => m.params.input[0].text) };
}

// Workspace with films A and B; `importText(text, filmId, adopt)` imports a reply through the real store.
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "chat-script-context-"));
  const ws = join(dir, "ws");
  initWorkspace(ws);
  const a = createFilm(ws, { title: "A", brief: Buffer.from(BRIEF) }).id;
  const b = createFilm(ws, { title: "B", brief: Buffer.from("B") }).id;
  const home = join(dir, "home");
  mkdirSync(home);
  const { token } = acquireLock(ws);
  let sourceText = "";
  const source = { completedReply: (id, i) => (id === SRC_CHAT && i === 0 ? { text: sourceText, filmId: a, responseLanguage: "vi", completedAt: "t" } : (() => { throw new ChatError("source-unavailable", 409); })()) };
  const store = createMaterialsStore({ workspace: ws, token, chat: source });
  const native = fakeNative();
  const chat = createChatHost({ home, workspace: ws, spawn: native.spawn, preflight: async () => ({ ok: true }), limits: { ...LIMITS, rpcMs: 500, killMs: 20 } });
  const importText = (text, destination, adopt) => {
    sourceText = text;
    const current = store.summary().adoptions[a] ?? null;
    const p = store.preview(SRC_CHAT, 0, { destination, adopt, expectedAdoption: adopt ? current : null });
    return store.commit({ candidateId: p.candidateId, operationId: randomUUID() }).outcome;
  };
  const optIn = (filmId = a) => chat.create(filmId, { snapshot: store.selectedScript(filmId), recheck: () => store.selectedScript(filmId) });
  const done = () => {
    chat.closeAll();
    releaseLock(ws, token);
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, ws, a, b, store, chat, native, importText, optIn, done };
}
const ready = (chat, id) => until(() => chat.get(id).status === "ready");
const say = (chat, id, message = "Cảnh mở đầu?", responseLanguage = "en") => {
  const p = chat.preview(id, { message, responseLanguage });
  chat.send(id, { contextId: p.contextId, message, responseLanguage });
  return p;
};

test("brief only stays the default and works without any script store", async () => {
  const t = setup();
  try {
    // a damaged store does not matter to a brief-only chat
    writeFileSync(join(t.ws, "script-materials", "ledger.json"), "{damaged");
    const c = t.chat.create(t.a);
    await ready(t.chat, c.id);
    assert.equal(t.chat.get(c.id).script, null);
    const p = say(t.chat, c.id);
    assert.doesNotMatch(p.input, /Selected script/);
    assert.throws(() => t.store.selectedScript(t.a), (e) => e.category === "script-unavailable");
  } finally {
    t.done();
  }
});

test("an opted-in chat shares the pinned revision exactly, once, and only on Send", async () => {
  const t = setup();
  try {
    const m = t.importText(SCRIPT, { kind: "new", title: "Kịch bản mưa" }, true).materialId;
    const c = t.optIn();
    await ready(t.chat, c.id);
    assert.deepEqual(t.chat.get(c.id).script, { materialId: m, title: "Kịch bản mưa", revision: 1, sha256: sha(SCRIPT) });
    assert.deepEqual(t.native.turns(), [], "nothing sent before Send");
    const p = t.chat.preview(c.id, { message: "Cảnh mở đầu?", responseLanguage: "vi" });
    assert.equal(p.input, `Film brief (from films/${t.a}/brief.md, exactly as stored):\n<<<\n${BRIEF}\n>>>\n\nSelected script (material “Kịch bản mưa”, revision 1, sha256 ${sha(SCRIPT)}; pinned for this film, exactly as stored):\n<<<\n${SCRIPT}\n>>>\n\nReply in Vietnamese (tiếng Việt).\n\nCảnh mở đầu?`);
    assert.deepEqual(t.native.turns(), [], "a preview sends nothing");
    t.chat.send(c.id, { contextId: p.contextId, message: "Cảnh mở đầu?", responseLanguage: "vi" });
    await ready(t.chat, c.id);
    assert.deepEqual(t.native.turns(), [p.input]);
    const second = say(t.chat, c.id, "Tiếp?");
    assert.equal(second.input, "Reply in English.\n\nTiếp?");
    await ready(t.chat, c.id);
    // the chat keeps naming the script it shares even though later turns do not resend it
    assert.deepEqual(t.chat.get(c.id).script, { materialId: m, title: "Kịch bản mưa", revision: 1, sha256: sha(SCRIPT) });
    assert.equal(t.native.turns().filter((x) => x.includes(SCRIPT)).length, 1, "the script goes exactly once");
  } finally {
    t.done();
  }
});

test("opting in without a usable selection refuses before any chat starts", async () => {
  const t = setup();
  try {
    assert.throws(() => t.optIn(), (e) => e.category === "script-not-selected");
    const m = t.importText(SCRIPT, { kind: "new", title: "T" }, true).materialId;
    rmSync(join(t.ws, "script-materials", "revisions", `${sha(SCRIPT)}.txt`));
    assert.throws(() => t.optIn(), (e) => e.category === "script-unavailable");
    assert.equal(t.native.sent.length, 0, "no Codex process was asked anything");
    assert.ok(m);
  } finally {
    t.done();
  }
});

test("a changed, ABA-reselected or unavailable selection refuses preview and Send; a newer unselected revision does not", async () => {
  const cases = {
    "another revision selected": (t, m) => {
      t.importText(SCRIPT2, { kind: "revise", materialId: m, expectedLatest: 1 }, false);
      t.store.adopt(t.a, { materialId: m, revision: 2, expectedAdoption: t.store.summary().adoptions[t.a], operationId: randomUUID() });
    },
    // same material and revision chosen again by a later operation: not the snapshot the chat was started with
    "same revision reselected (ABA)": (t, m) => {
      const cur = t.store.summary().adoptions[t.a];
      t.store.undo(cur.operationId, { operationId: randomUUID() });
      t.store.adopt(t.a, { materialId: m, revision: 1, expectedAdoption: null, operationId: randomUUID() });
    },
    "selection undone": (t) => t.store.undo(t.store.summary().adoptions[t.a].operationId, { operationId: randomUUID() }),
    "text file removed": (t) => rmSync(join(t.ws, "script-materials", "revisions", `${sha(SCRIPT)}.txt`)),
    "store damaged": (t) => writeFileSync(join(t.ws, "script-materials", "ledger.json"), "{damaged"),
  };
  for (const [name, change] of Object.entries(cases)) {
    const t = setup();
    try {
      const m = t.importText(SCRIPT, { kind: "new", title: "T" }, true).materialId;
      const c = t.optIn();
      await ready(t.chat, c.id);
      const p = t.chat.preview(c.id, { message: "x", responseLanguage: "en" });
      change(t, m);
      assert.throws(() => t.chat.preview(c.id, { message: "x", responseLanguage: "en" }), (e) => e.error === "script-changed", name);
      assert.throws(() => t.chat.send(c.id, { contextId: p.contextId, message: "x", responseLanguage: "en" }), (e) => e.error === "script-changed", name);
      assert.deepEqual(t.native.turns(), [], `${name}: nothing sent`);
    } finally {
      t.done();
    }
  }
  // a newer revision that film A does not use, and film B's own choices, leave A's chat valid
  const t = setup();
  try {
    const m = t.importText(SCRIPT, { kind: "new", title: "T" }, true).materialId;
    const c = t.optIn();
    await ready(t.chat, c.id);
    t.importText(SCRIPT2, { kind: "revise", materialId: m, expectedLatest: 1 }, false);
    t.store.adopt(t.b, { materialId: m, revision: 2, expectedAdoption: null, operationId: randomUUID() });
    say(t.chat, c.id);
    await ready(t.chat, c.id);
    assert.equal(t.native.turns().length, 1);
    assert.ok(t.native.turns()[0].includes(SCRIPT) && !t.native.turns()[0].includes(SCRIPT2));
    // later Sends still recheck
    t.store.undo(t.store.summary().adoptions[t.a].operationId, { operationId: randomUUID() });
    assert.throws(() => say(t.chat, c.id, "again"), (e) => e.error === "script-changed");
  } finally {
    t.done();
  }
});

test("the brief check still applies to an opted-in chat", async () => {
  const t = setup();
  try {
    t.importText(SCRIPT, { kind: "new", title: "T" }, true);
    const c = t.optIn();
    await ready(t.chat, c.id);
    const p = t.chat.preview(c.id, { message: "x", responseLanguage: "en" });
    writeFileSync(join(t.ws, "films", t.a, "brief.md"), "edited");
    assert.throws(() => t.chat.send(c.id, { contextId: p.contextId, message: "x", responseLanguage: "en" }), (e) => e.error === "brief-changed");
  } finally {
    t.done();
  }
});

// ---- HTTP -------------------------------------------------------------------------------------------------------
const ORIGIN = "http://localhost:3000";
const freePort = () =>
  new Promise((r) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => r(port));
    });
  });
const call = (port, { method = "GET", path, code, body }) =>
  new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, origin: ORIGIN, ...(code ? { authorization: `Bearer ${code}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) };
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) }));
    });
    req.on("error", reject);
    req.end(body);
  });

test("the companion opts in only on an exact request and reports the capability truthfully", async () => {
  const t = setup();
  const port = await freePort();
  const { server, code } = createCompanion({ workspace: t.ws, port, origins: [ORIGIN], chat: t.chat, materials: t.store });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const chatOnly = createCompanion({ workspace: t.ws, port: port + 1, origins: [ORIGIN], chat: t.chat });
  await new Promise((r) => chatOnly.server.listen(port + 1, "127.0.0.1", r));
  try {
    assert.equal((await call(port, { path: "/v1/film-companion" })).json.scriptContext, true);
    assert.equal((await call(port + 1, { path: "/v1/film-companion" })).json.scriptContext, false);
    const create = (body, p = port, c = code) => call(p, { method: "POST", path: `/v1/films/${t.a}/chats`, code: c, body: JSON.stringify(body) });
    assert.equal((await create({ includeScript: true })).json.error, "script-not-selected");
    t.importText(SCRIPT, { kind: "new", title: "T" }, true);
    for (const bad of [{ includeScript: false }, { includeScript: "yes" }, { includeScript: true, text: "forged" }, { script: { materialId: "x" } }]) {
      const r = await create(bad);
      assert.deepEqual([r.status, r.json.error], [400, "bad-request"], JSON.stringify(bad));
    }
    assert.equal((await create({ includeScript: true }, port + 1, chatOnly.code)).json.error, "script-unavailable");
    const briefOnly = await create({});
    assert.deepEqual([briefOnly.status, briefOnly.json.chat.script], [202, null]);
    const opted = await create({ includeScript: true });
    assert.equal(opted.status, 202);
    assert.equal(opted.json.chat.script.sha256, sha(SCRIPT));
    assert.equal(JSON.stringify(opted.json).includes("CẢNH"), false, "the start answer carries identity, not text");
  } finally {
    await new Promise((r) => server.close(r));
    await new Promise((r) => chatOnly.server.close(r));
    t.done();
  }
});
