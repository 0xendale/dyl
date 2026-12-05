// Tests for scripts/lib/codex-chat.mjs and its companion routes, against a fake `codex app-server` (no model, no
// sign-in, no native process).
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChatHost, INSTRUCTIONS, LIMITS } from "../lib/codex-chat.mjs";
import { createCompanion } from "../lib/film-companion.mjs";
import { createFilm, initWorkspace } from "../lib/film-project.mjs";

const BRIEF = "Bà ngoại kể chuyện mùa lũ.\nA SYNTHETIC brief.\n";
const GOOD_CONFIG = { forced_login_method: "chatgpt", sandbox_mode: null, sandbox_workspace_write: null, mcp_servers: {}, model_provider: null, web_search: "disabled" };
const FAST = { ...LIMITS, rpcMs: 300, stopMs: 300, killMs: 50, turnMs: 5000 };

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "codex-chat-"));
  const ws = join(dir, "ws");
  initWorkspace(ws);
  const film = createFilm(ws, { title: "Synthetic", brief: Buffer.from(BRIEF) });
  const home = join(dir, "home");
  mkdirSync(home);
  return { dir, ws, film, home };
}

// A fake app-server. `o.turn(ctl, n)` plays a turn after turn/start is answered; `ctl` emits native messages.
function fakeNative(o = {}) {
  const calls = { spawned: [], requests: [], responses: [], killed: [] };
  const children = [];
  const spawn = (cmd, args, opts) => {
    calls.spawned.push({ cmd, args, cwd: opts.cwd, env: opts.env });
    const child = new EventEmitter();
    children.push(child);
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    let exited = false;
    const exit = () => {
      if (exited) return;
      exited = true;
      setImmediate(() => child.emit("exit", 0));
    };
    child.kill = (sig) => {
      calls.killed.push(sig);
      exit();
    };
    if (o.enoent) {
      setImmediate(() => child.emit("error", Object.assign(new Error("spawn codex ENOENT"), { code: "ENOENT" })));
      child.stdin = Object.assign(new EventEmitter(), { write: () => true, end: () => {} });
      return child;
    }
    const raw = (data) => setImmediate(() => !exited && child.stdout.emit("data", typeof data === "string" ? Buffer.from(data) : data));
    const emit = (m) => raw(`${JSON.stringify(m)}\n`);
    const ctl = {
      raw,
      exit,
      notify: (method, params) => emit({ method, params }),
      ask: (method, params = {}) => emit({ id: "srv-1", method, params }),
      delta: (turnId, itemId, delta) => emit({ method: "item/agentMessage/delta", params: { threadId: "thr-1", turnId, itemId, delta } }),
      item: (turnId, item, done = true) => emit({ method: done ? "item/completed" : "item/started", params: { threadId: "thr-1", turnId, item } }),
      complete: (turnId, status = "completed", error = null) => emit({ method: "turn/completed", params: { threadId: "thr-1", turn: { id: turnId, status, error, items: [] } } }),
    };
    child.ctl = ctl;
    let turns = 0;
    child.stdin = Object.assign(new EventEmitter(), {
      end: () => {},
      write: (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined && !m.method) return calls.responses.push(m), true;
        if (m.id === undefined) return true;
        calls.requests.push(m);
        const reply = (result) => emit({ id: m.id, result });
        if (o.silentOn === m.method) return true;
        if (m.method === "initialize") reply({});
        else if (m.method === "config/read") reply({ config: { ...GOOD_CONFIG, ...o.config } });
        else if (m.method === "account/read") reply({ account: o.account === undefined ? { type: "chatgpt", email: "SECRET@example.invalid" } : o.account, requiresOpenaiAuth: true });
        else if (m.method === "thread/start") reply({ thread: { id: "thr-1" } });
        else if (m.method === "turn/start") {
          const id = `turn-${++turns}`;
          if (o.turnStartError) return emit({ id: m.id, error: { code: -32000, message: "refused" } }), true;
          reply({ turn: { id, status: "inProgress", items: [] } });
          (o.turn ?? defaultTurn)(ctl, id, turns);
        } else if (m.method === "turn/interrupt") {
          reply({});
          if (o.interrupt !== "silent") ctl.complete(m.params.turnId, "interrupted");
        } else emit({ id: m.id, error: { code: -32601, message: "unexpected" } });
        return true;
      },
    });
    return child;
  };
  return { spawn, calls, children, methods: () => calls.requests.map((r) => r.method) };
}
const defaultTurn = (ctl, id) => {
  ctl.notify("turn/started", { threadId: "thr-1", turn: { id, status: "inProgress", items: [] } });
  ctl.item(id, { type: "agentMessage", id: "m1", text: "" }, false);
  ctl.delta(id, "m1", "Gợi ");
  ctl.delta(id, "m1", "ý.");
  ctl.item(id, { type: "agentMessage", id: "m1", text: "Gợi ý." });
  ctl.complete(id);
};

const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
};
async function ready(o = {}, hostOptions = {}) {
  const env = setup();
  const fake = fakeNative(o);
  const preflights = [];
  const host = createChatHost({ home: env.home, workspace: env.ws, spawn: fake.spawn, preflight: async (a) => (preflights.push(a), hostOptions.preflight ?? { ok: true }), limits: { ...FAST, ...hostOptions.limits } });
  const chat = host.create(env.film.id);
  await until(() => host.get(chat.id).status !== "starting");
  return { ...env, fake, host, id: chat.id, preflights };
}
const say = (host, id, message = "Ý tưởng mở đầu?", responseLanguage = "en") => {
  const { contextId, input } = host.preview(id, { message, responseLanguage });
  return { chat: host.send(id, { contextId, message, responseLanguage }), input };
};

test("a chat starts one ephemeral thread on the reviewed profile, after the preflight and a ChatGPT account check", async () => {
  const prev = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "sk-should-not-pass";
  const { dir, host, id, fake, film, home, ws, preflights } = await ready();
  try {
    assert.equal(host.get(id).status, "ready");
    assert.deepEqual(fake.methods(), ["initialize", "config/read", "account/read", "thread/start"]);
    const start = fake.calls.requests.find((r) => r.method === "thread/start").params;
    assert.deepEqual(start, { cwd: film.path, approvalPolicy: "never", ephemeral: true, developerInstructions: INSTRUCTIONS });
    const { args, cwd, env } = fake.calls.spawned[0];
    assert.equal(args[0], "app-server");
    assert.ok(args.includes('default_permissions="dyl-film-chat"'));
    assert.ok(!args.some((a) => /sandbox_mode/.test(a)));
    assert.equal(cwd, film.path);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.CODEX_HOME, home);
    assert.deepEqual(preflights, [{ home, workspace: ws, filmId: film.id }]);
    assert.ok(!JSON.stringify(host.get(id)).includes("SECRET"), "no account details leave the adapter");
  } finally {
    if (prev === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prev;
    host.closeAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the preview is exactly what is sent; the brief goes once; the reply language is explicit and independent", async () => {
  const { dir, host, id, fake, film } = await ready();
  try {
    const first = host.preview(id, { message: "Ý tưởng mở đầu?", responseLanguage: "vi" });
    assert.equal(first.instructions, INSTRUCTIONS);
    assert.equal(first.input, `Film brief (from films/${film.id}/brief.md, exactly as stored):\n<<<\n${BRIEF}\n>>>\n\nReply in Vietnamese (tiếng Việt).\n\nÝ tưởng mở đầu?`);
    // anything different from the preview is refused, not sent
    assert.throws(() => host.send(id, { contextId: first.contextId, message: "Ý tưởng mở đầu?", responseLanguage: "en" }), (e) => e.error === "context-changed");
    assert.throws(() => host.send(id, { contextId: first.contextId, message: "other", responseLanguage: "vi" }), (e) => e.error === "context-changed");
    host.send(id, { contextId: first.contextId, message: "Ý tưởng mở đầu?", responseLanguage: "vi" });
    await until(() => host.get(id).status === "ready");
    const sent = fake.calls.requests.filter((r) => r.method === "turn/start").map((r) => r.params);
    assert.deepEqual(sent, [{ threadId: "thr-1", input: [{ type: "text", text: first.input, text_elements: [] }] }]);
    assert.deepEqual(host.get(id).turns[0], { index: 0, message: "Ý tưởng mở đầu?", responseLanguage: "vi", reply: "Gợi ý.", outcome: "completed", problem: null });
    const second = say(host, id, "And the ending?", "en");
    assert.equal(second.input, "Reply in English.\n\nAnd the ending?");
    await until(() => host.get(id).status === "ready");
    assert.equal(host.get(id).turns[1].outcome, "completed");
    assert.ok(!fake.methods().some((m) => /thread\/(list|resume|read|fork)|history/.test(m)), "no personal sessions or history");
  } finally {
    host.closeAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bad messages, a busy chat, a changed brief and the turn limit are refused before anything is sent", async () => {
  const { dir, host, id, fake, film } = await ready({ turn: () => {} }, { limits: { turns: 1 } });
  try {
    for (const body of [{ message: "  ", responseLanguage: "en" }, { message: "x".repeat(LIMITS.messageChars + 1), responseLanguage: "en" }, { message: "hi", responseLanguage: "fr" }, { message: "\ud800", responseLanguage: "en" }]) {
      assert.throws(() => host.preview(id, body), (e) => e.error === "bad-request");
    }
    const p = host.preview(id, { message: "hi", responseLanguage: "en" });
    writeFileSync(join(film.path, "brief.md"), `${BRIEF}edited\n`);
    assert.throws(() => host.send(id, { ...p, message: "hi", responseLanguage: "en" }), (e) => e.error === "brief-changed");
    writeFileSync(join(film.path, "brief.md"), BRIEF);
    host.send(id, { contextId: p.contextId, message: "hi", responseLanguage: "en" });
    assert.throws(() => say(host, id), (e) => e.error === "busy");
    assert.equal(fake.methods().filter((m) => m === "turn/start").length, 1);
    assert.throws(() => host.get("nope"), (e) => e.error === "chat-not-found");
  } finally {
    host.closeAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("text split inside a UTF-8 character, noise and duplicate completions are handled", async () => {
  const turn = (ctl, id) => {
    const line = Buffer.from(`${JSON.stringify({ method: "item/agentMessage/delta", params: { threadId: "thr-1", turnId: id, itemId: "m1", delta: "Cảnh 🎬 mở" } })}\n`);
    const cut = line.indexOf(Buffer.from("🎬")) + 2;
    ctl.raw("not json\n[1]\n");
    ctl.raw(line.subarray(0, cut));
    ctl.raw(line.subarray(cut));
    ctl.delta("turn-other", "m9", "LATE FROM ANOTHER TURN");
    ctl.complete(id);
    ctl.complete(id, "failed", { message: "late" });
    ctl.delta(id, "m1", " AFTER");
  };
  const { dir, host, id } = await ready({ turn });
  try {
    say(host, id);
    await until(() => host.get(id).status === "ready");
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(host.get(id).turns[0], { index: 0, message: "Ý tưởng mở đầu?", responseLanguage: "en", reply: "Cảnh 🎬 mở", outcome: "completed", problem: null });
  } finally {
    host.closeAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stop is confirmed only by Codex; no confirmation is unknown and ends the chat", async () => {
  const slow = (ctl, id) => ctl.delta(id, "m1", "Đang ");
  const a = await ready({ turn: slow });
  try {
    say(a.host, a.id);
    await until(() => a.host.get(a.id).turns[0].reply === "Đang ");
    assert.equal(a.host.stop(a.id).status, "stopping");
    assert.equal(a.host.get(a.id).turns[0].outcome, "stopping");
    await until(() => a.host.get(a.id).status === "ready");
    assert.deepEqual(a.fake.calls.requests.find((r) => r.method === "turn/interrupt").params, { threadId: "thr-1", turnId: "turn-1" });
    assert.equal(a.host.get(a.id).turns[0].outcome, "interrupted");
  } finally {
    a.host.closeAll();
    rmSync(a.dir, { recursive: true, force: true });
  }
  const b = await ready({ turn: slow, interrupt: "silent" });
  try {
    say(b.host, b.id);
    b.host.stop(b.id);
    await until(() => b.host.get(b.id).status === "ended");
    assert.deepEqual(b.host.get(b.id).turns[0], { index: 0, message: "Ý tưởng mở đầu?", responseLanguage: "en", reply: "Đang ", outcome: "unknown", problem: "unknown" });
    assert.equal(b.host.get(b.id).problem, "unknown");
    assert.deepEqual(b.fake.calls.killed, ["SIGTERM"]);
  } finally {
    b.host.closeAll();
    rmSync(b.dir, { recursive: true, force: true });
  }
});

test("any approval or tool request, or any non-text item, is refused and stops the chat", async () => {
  const cases = [
    (ctl) => ctl.ask("item/commandExecution/requestApproval", { command: "cat /etc/passwd" }),
    (ctl) => ctl.ask("item/tool/call", {}),
    (ctl) => ctl.ask("account/chatgptAuthTokens/refresh", {}),
    (ctl, id) => ctl.item(id, { type: "commandExecution", id: "c1", command: "ls" }, false),
    (ctl, id) => ctl.item(id, { type: "webSearch", id: "w1" }, false),
    (ctl, id) => ctl.item(id, { type: "mcpToolCall", id: "t1" }),
  ];
  for (const turn of cases) {
    const { dir, host, id, fake } = await ready({ turn });
    try {
      say(host, id);
      await until(() => host.get(id).status === "ended");
      assert.equal(host.get(id).problem, "unsupported-profile");
      assert.equal(host.get(id).turns[0].outcome, "failed");
      assert.deepEqual(fake.calls.killed, ["SIGTERM"]);
      for (const r of fake.calls.responses) assert.ok(r.error && !r.result, "never approved");
    } finally {
      host.closeAll();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("start failures are named: missing runtime, sign-in, unsupported profile, failed preflight", async () => {
  const expect = async (o, hostOptions, problem) => {
    const { dir, host, id, fake } = await ready(o, hostOptions);
    try {
      assert.equal(host.get(id).status, "ended");
      assert.equal(host.get(id).problem, problem, JSON.stringify(o));
      assert.ok(!fake.methods().includes("thread/start"));
    } finally {
      host.closeAll();
      rmSync(dir, { recursive: true, force: true });
    }
  };
  await expect({ enoent: true }, {}, "missing-runtime");
  await expect({ account: null }, {}, "sign-in-needed");
  await expect({ account: { type: "apiKey" } }, {}, "unsupported-profile");
  await expect({ config: { sandbox_mode: "read-only" } }, {}, "unsupported-profile");
  await expect({ config: { mcp_servers: { personal: {} } } }, {}, "unsupported-profile");
  await expect({}, { preflight: { ok: false, category: "policy-not-enforced" } }, "unsupported-profile");
  await expect({ silentOn: "initialize" }, {}, "failed");
});

test("limits, failures, oversized output, early exit and a lost turn/start answer end truthfully", async () => {
  const limited = await ready({ turn: (ctl, id) => ctl.complete(id, "failed", { message: "x", codexErrorInfo: "usageLimitExceeded" }) });
  try {
    say(limited.host, limited.id);
    await until(() => limited.host.get(limited.id).status === "ready");
    assert.deepEqual([limited.host.get(limited.id).turns[0].outcome, limited.host.get(limited.id).turns[0].problem], ["failed", "limit"]);
  } finally {
    limited.host.closeAll();
    rmSync(limited.dir, { recursive: true, force: true });
  }
  const long = await ready({ turn: (ctl, id) => ctl.delta(id, "m1", "y".repeat(50)) }, { limits: { replyChars: 20 } });
  try {
    say(long.host, long.id);
    await until(() => long.host.get(long.id).status === "ready");
    const t = long.host.get(long.id).turns[0];
    assert.deepEqual([t.outcome, t.problem, t.reply.length], ["failed", "failed", 20]);
  } finally {
    long.host.closeAll();
    rmSync(long.dir, { recursive: true, force: true });
  }
  for (const [turn, opts] of [[(ctl) => ctl.raw("z".repeat(2000)), { limits: { lineChars: 1024 } }], [(ctl) => ctl.exit(), {}]]) {
    const r = await ready({ turn }, opts);
    try {
      say(r.host, r.id);
      await until(() => r.host.get(r.id).status === "ended");
      assert.deepEqual([r.host.get(r.id).turns[0].outcome, r.host.get(r.id).problem], ["unknown", "unknown"]);
    } finally {
      r.host.closeAll();
      rmSync(r.dir, { recursive: true, force: true });
    }
  }
  const lost = await ready({ silentOn: "turn/start" });
  try {
    say(lost.host, lost.id);
    await until(() => lost.host.get(lost.id).status === "ended");
    assert.equal(lost.host.get(lost.id).turns[0].outcome, "unknown");
  } finally {
    lost.host.closeAll();
    rmSync(lost.dir, { recursive: true, force: true });
  }
  const refused = await ready({ turnStartError: true });
  try {
    say(refused.host, refused.id);
    await until(() => refused.host.get(refused.id).status === "ready");
    assert.equal(refused.host.get(refused.id).turns[0].outcome, "failed");
    // the brief was never accepted, so the next preview still shares it
    assert.match(refused.host.preview(refused.id, { message: "again", responseLanguage: "en" }).input, /^Film brief/);
  } finally {
    refused.host.closeAll();
    rmSync(refused.dir, { recursive: true, force: true });
  }
});

test("each output frame is bounded on its own: complete, split and many legal frames", async () => {
  const lineChars = 1024;
  const pad = (turnId) => `${JSON.stringify({ method: "warning", params: { threadId: "thr-1", turnId, message: "p".repeat(3000) } })}\n`;
  const oversized = [
    // a complete, valid oversized line is refused even though its newline arrived in the same chunk
    (ctl, id) => {
      ctl.raw(pad(id));
      ctl.complete(id);
    },
    // the same line split into chunks that are each under the limit
    (ctl, id) => {
      const line = pad(id);
      for (let i = 0; i < line.length; i += 700) ctl.raw(line.slice(i, i + 700));
      ctl.complete(id);
    },
  ];
  for (const turn of oversized) {
    const r = await ready({ turn }, { limits: { lineChars } });
    try {
      say(r.host, r.id);
      await until(() => r.host.get(r.id).status === "ended");
      assert.deepEqual([r.host.get(r.id).turns[0].outcome, r.host.get(r.id).problem], ["unknown", "unknown"]);
    } finally {
      r.host.closeAll();
      rmSync(r.dir, { recursive: true, force: true });
    }
  }
  // many frames in one chunk, together far over the limit, each within it
  const many = (ctl, id) => {
    const frames = Array.from({ length: 40 }, (_, i) => `${JSON.stringify({ method: "item/agentMessage/delta", params: { threadId: "thr-1", turnId: id, itemId: "m1", delta: `${i};` } })}\n`).join("");
    ctl.raw(`${frames}${JSON.stringify({ method: "turn/completed", params: { threadId: "thr-1", turn: { id, status: "completed", error: null, items: [] } } })}\n`);
  };
  const ok = await ready({ turn: many }, { limits: { lineChars } });
  try {
    say(ok.host, ok.id);
    await until(() => ok.host.get(ok.id).status !== "running");
    const t = ok.host.get(ok.id).turns[0];
    assert.deepEqual([ok.host.get(ok.id).status, t.outcome, t.reply.split(";").length], ["ready", "completed", 41]);
  } finally {
    ok.host.closeAll();
    rmSync(ok.dir, { recursive: true, force: true });
  }
});

test("only a completed turn's reply, exactly as shown, is offered for import", async () => {
  const { dir, host, id, film } = await ready({ turn: (ctl, tid, n) => (n === 1 ? defaultTurn(ctl, tid) : ctl.delta(tid, "m1", "đang")) });
  try {
    say(host, id);
    await until(() => host.get(id).status === "ready");
    const r = host.completedReply(id, 0);
    assert.deepEqual([r.text, r.filmId, r.responseLanguage, typeof r.completedAt], ["Gợi ý.", film.id, "en", "string"]);
    say(host, id, "again");
    assert.throws(() => host.completedReply(id, 1), (e) => e.error === "source-unavailable");
    assert.throws(() => host.completedReply(id, 7), (e) => e.error === "source-unavailable");
    assert.throws(() => host.completedReply("nope", 0), (e) => e.error === "chat-not-found");
  } finally {
    host.closeAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one chat at a time: a new chat, close or shutdown retires the old one and removes its scratch", async () => {
  const { dir, host, id, fake, film, home } = await ready();
  try {
    assert.equal(readdirSync(home).filter((n) => n.startsWith(".dyl-chat-")).length, 1);
    const next = host.create(film.id);
    assert.throws(() => host.get(id), (e) => e.error === "chat-not-found");
    await until(() => host.get(next.id).status === "ready");
    assert.equal(fake.calls.killed.length, 1);
    host.close(next.id);
    assert.throws(() => host.get(next.id), (e) => e.error === "chat-not-found");
    await until(() => readdirSync(home).filter((n) => n.startsWith(".dyl-chat-")).length === 0);
    const third = host.create(film.id);
    await until(() => host.get(third.id).status === "ready");
    host.closeAll();
    assert.equal(readdirSync(home).length, 0);
    assert.equal(fake.calls.killed.length, 3);
    assert.ok(existsSync(join(film.path, "brief.md")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- through the companion's HTTP boundary -----------------------------------------------------------------------

const ORIGIN = "http://localhost:3000";
const freePort = () => new Promise((r) => {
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

test("the companion serves chat behind its code, reports capabilities truthfully and refuses extra fields", async () => {
  const env = setup();
  const fake = fakeNative();
  const chat = createChatHost({ home: env.home, workspace: env.ws, spawn: fake.spawn, preflight: async () => ({ ok: true }), limits: FAST });
  const port = await freePort();
  const { server, code } = createCompanion({ workspace: env.ws, port, origins: [ORIGIN], chat });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const off = createCompanion({ workspace: env.ws, port: port + 1, origins: [ORIGIN] });
  try {
    assert.deepEqual((await call(port, { path: "/v1/film-companion" })).json, { companion: "dyl-film-companion", version: 1, chat: true, execution: false, jobs: [], materials: false, scriptContext: false, shotPlans: false, shotPlanStore: false, scriptTask: false, providers: ["codex"], defaultProvider: "codex", resources: false, sceneTask: false, sceneCast: false, productionDrafts: false, manualShotPlans: false, episodes: true, renameFilms: true });
    assert.equal((await call(port, { method: "POST", path: `/v1/films/${env.film.id}/chats`, body: "{}" })).status, 401);
    const made = await call(port, { method: "POST", path: `/v1/films/${env.film.id}/chats`, code, body: "{}" });
    assert.equal(made.status, 202);
    const id = made.json.chat.id;
    await until(() => chat.get(id).status === "ready");
    const bad = await call(port, { method: "POST", path: `/v1/chats/${id}/preview`, code, body: JSON.stringify({ message: "hi", responseLanguage: "en", model: "x" }) });
    assert.deepEqual([bad.status, bad.json.error], [400, "bad-request"]);
    const pv = await call(port, { method: "POST", path: `/v1/chats/${id}/preview`, code, body: JSON.stringify({ message: "hi", responseLanguage: "en" }) });
    const sent = await call(port, { method: "POST", path: `/v1/chats/${id}/turns`, code, body: JSON.stringify({ contextId: pv.json.preview.contextId, message: "hi", responseLanguage: "en" }) });
    assert.equal(sent.status, 202);
    await until(() => chat.get(id).status === "ready");
    const read = await call(port, { path: `/v1/chats/${id}`, code });
    assert.equal(read.json.chat.turns[0].reply, "Gợi ý.");
    assert.equal((await call(port, { method: "POST", path: `/v1/chats/${id}/close`, code, body: "{}" })).json.closed, true);
    assert.deepEqual((await call(port, { path: `/v1/chats/${id}`, code })).json.error, "chat-not-found");
    assert.equal((await call(port, { method: "POST", path: `/v1/films/not-a-film/chats`, code, body: "{}" })).json.error, "film-not-found");
    await new Promise((r) => off.server.listen(port + 1, "127.0.0.1", r));
    assert.deepEqual((await call(port + 1, { path: "/v1/film-companion" })).json.chat, false);
    assert.equal((await call(port + 1, { method: "POST", path: `/v1/films/${env.film.id}/chats`, code: off.code, body: "{}" })).json.error, "chat-unavailable");
  } finally {
    chat.closeAll();
    await new Promise((r) => server.close(r));
    if (off.server.listening) await new Promise((r) => off.server.close(r));
    rmSync(env.dir, { recursive: true, force: true });
  }
});
