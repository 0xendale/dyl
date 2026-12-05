// Tests for scripts/lib/provider-chat.mjs and the Antigravity / Claude Code paths of the chat host and companion,
// against fake CLIs (no model, no sign-in, no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn as realSpawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createChatHost, INSTRUCTIONS, LIMITS } from "../lib/codex-chat.mjs";
import { createCompanion } from "../lib/film-companion.mjs";
import { createFilm, initWorkspace } from "../lib/film-project.mjs";
import { probeAntigravity, probeClaude, probeProviders, readAgyFrame, readClaudeFrame } from "../lib/provider-chat.mjs";

const BRIEF = "A SYNTHETIC brief about a flood season.\n";
const SECRET = "SECRET-person@example.invalid";
const FAST = { ...LIMITS, stopMs: 300, killMs: 50, turnMs: 5000 };
const AUTH = `{\n  "loggedIn": true,\n  "authMethod": "claude.ai",\n  "email": "${SECRET}",\n  "orgId": "org-SECRET",\n  "orgName": "SECRET org"\n}\nextra trailing text`;
const MODELS = "Fetching available models...\ngemini-4-argon-medium\tGemini 4 Argon (Medium)\ngemini-4-argon-high\tGemini 4 Argon (High)\n";

// A fake `run` for the probes: answers by "<bin> <args>".
const runner = (answers) => async (bin, args) => answers[`${basename(bin)} ${args.join(" ")}`] ?? { ok: false, stdout: "", missing: true };

test("probes: agy needs a recent version and a model; claude only reports that it is signed in", async () => {
  const agyOk = runner({ "agy --version": { ok: true, stdout: "1.5.3\n" }, "agy models": { ok: true, stdout: MODELS } });
  assert.deepEqual(await probeAntigravity({ run: agyOk }), { ok: true, bin: "agy", model: "gemini-4-argon-high" });
  const other = runner({ "agy --version": { ok: true, stdout: "agy 1.1.15" }, "agy models": { ok: true, stdout: "x-model\tX\n" } });
  assert.deepEqual(await probeAntigravity({ run: other }), { ok: true, bin: "agy", model: "x-model" });
  assert.equal((await probeAntigravity({ run: runner({ "agy --version": { ok: true, stdout: "1.1.14" }, "agy models": { ok: true, stdout: MODELS } }) })).ok, false);
  assert.equal((await probeAntigravity({ run: runner({ "agy --version": { ok: true, stdout: "1.5.3" }, "agy models": { ok: true, stdout: "Fetching available models...\n" } }) })).ok, false);
  // not on PATH: the per-user install folder is tried
  const seen = [];
  await probeAntigravity({ run: async (bin, args) => (seen.push(bin), { ok: false, stdout: "", missing: true }) });
  assert.equal(seen[0], "agy");
  assert.match(seen[1], /\.local\/bin\/agy$/);

  const claude = await probeClaude({ run: runner({ "claude auth status": { ok: true, stdout: AUTH } }) });
  assert.deepEqual(claude, { ok: true, bin: "claude" });
  assert.ok(!JSON.stringify(claude).includes("SECRET"));
  assert.equal((await probeClaude({ run: runner({ "claude auth status": { ok: false, stdout: '{"loggedIn": false}' } }) })).ok, false);
  assert.equal((await probeClaude({ run: runner({ "claude auth status": { ok: true, stdout: "not json" } }) })).ok, false);
});

test("providers come back in priority order: antigravity, claude, codex", async () => {
  const all = runner({ "agy --version": { ok: true, stdout: "1.5.3" }, "agy models": { ok: true, stdout: MODELS }, "claude auth status": { ok: true, stdout: AUTH } });
  const found = await probeProviders({ codex: true, run: all });
  assert.deepEqual(found.providers, ["antigravity", "claude", "codex"]);
  assert.ok(!JSON.stringify(found).includes("SECRET"));
  assert.deepEqual((await probeProviders({ codex: true, run: runner({ "claude auth status": { ok: true, stdout: AUTH } }) })).providers, ["claude", "codex"]);
  assert.deepEqual((await probeProviders({ codex: false, run: runner({}) })).providers, []);
});

test("frame readers accept text only", () => {
  assert.deepEqual(readAgyFrame({ event: "init", conversation_id: "c1", init: { permission_mode: "request-review" } }), { kind: "session", id: "c1" });
  assert.equal(readAgyFrame({ event: "init", conversation_id: "c1", init: { permission_mode: "auto" } }).kind, "unsupported");
  assert.deepEqual(readAgyFrame({ event: "step_update", step_update: { step_type: "agent_response", text_delta: "hi" } }), { kind: "delta", text: "hi" });
  assert.equal(readAgyFrame({ event: "step_update", step_update: { step_type: "thinking", text_delta: "hm" } }).kind, "ignore");
  assert.equal(readAgyFrame({ event: "step_update", step_update: { step_type: "system_message", text_delta: "resumed" } }).kind, "ignore");
  for (const s of [{ step_type: "run_command" }, { step_type: "agent_response", tool_name: "view_file" }, { step_type: "agent_response", subagent_info: {} }, { step_type: "agent_response", tool_info: {} }]) assert.equal(readAgyFrame({ event: "step_update", step_update: s }).kind, "unsupported");
  assert.equal(readAgyFrame({ event: "permission_request" }).kind, "unsupported");
  assert.deepEqual(readAgyFrame({ event: "result", result: { status: "SUCCESS", response: "ok" } }), { kind: "result", ok: true, text: "ok" });

  assert.equal(readClaudeFrame({ type: "system", subtype: "init", tools: [], mcp_servers: [] }).kind, "ignore");
  assert.equal(readClaudeFrame({ type: "system", subtype: "init", tools: ["Bash"], mcp_servers: [] }).kind, "unsupported");
  assert.equal(readClaudeFrame({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use" } } }).kind, "unsupported");
  assert.equal(readClaudeFrame({ type: "assistant", message: { content: [{ type: "text", text: "a" }, { type: "tool_use" }] } }).kind, "unsupported");
  assert.equal(readClaudeFrame({ type: "user", message: { content: [{ type: "tool_result" }] } }).kind, "unsupported");
  assert.deepEqual(readClaudeFrame({ type: "result", subtype: "success", is_error: false, result: "x" }), { kind: "result", ok: true, text: "x" });
  assert.equal(readClaudeFrame({ type: "result", is_error: true }).ok, false);
});

// ---- the chat host with fake CLI processes ------------------------------------------------------------------------

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "provider-chat-"));
  const ws = join(dir, "ws");
  initWorkspace(ws);
  const film = createFilm(ws, { title: "Synthetic", brief: Buffer.from(BRIEF) });
  return { dir, ws, film };
}
// `play(ctl, n, stdinText)` emits frames for turn n after stdin is closed.
function fakeCli(play) {
  const calls = { spawned: [], stdin: [], killed: [] };
  let n = 0;
  const spawn = (cmd, args, opts) => {
    calls.spawned.push({ cmd, args, cwd: opts.cwd, detached: opts.detached });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    let exited = false;
    const exit = () => {
      if (exited) return;
      exited = true;
      setImmediate(() => child.emit("exit", 0));
    };
    child.kill = (sig) => (calls.killed.push(sig), exit());
    const turn = ++n;
    const ctl = { frame: (f) => setImmediate(() => !exited && child.stdout.emit("data", Buffer.from(`${JSON.stringify(f)}\n`))), exit: () => setImmediate(exit) };
    child.stdin = Object.assign(new EventEmitter(), {
      write: () => true,
      end: (data) => {
        if (data === undefined) return; // the host closing stdin when it stops the chat
        calls.stdin.push(JSON.parse(data));
        play(ctl, turn, data);
      },
    });
    return child;
  };
  return { spawn, calls };
}
const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
};
const say = (host, id, message = "Gợi ý?") => {
  const p = host.preview(id, { message, responseLanguage: "vi" });
  return { preview: p, chat: host.send(id, { message, responseLanguage: "vi", contextId: p.contextId }) };
};
const agyTurn = (text) => (ctl, n) => {
  ctl.frame({ event: "init", conversation_id: "conv-1", init: { permission_mode: "request-review" } });
  ctl.frame({ event: "step_update", step_update: { step_type: "user_input" } });
  ctl.frame({ event: "step_update", step_update: { step_type: "agent_response", text_delta: `${text} ` } });
  ctl.frame({ event: "step_update", step_update: { step_type: "agent_response", text_delta: `${n}` } });
  ctl.frame({ event: "result", result: { status: "SUCCESS", response: `${text} ${n}` } });
  ctl.exit();
};

test("antigravity: streams a text turn, resumes its conversation, and keeps everything in a scratch folder", async () => {
  const env = setup();
  const fake = fakeCli(agyTurn("Gợi ý"));
  const host = createChatHost({ workspace: env.ws, spawn: fake.spawn, providers: ["antigravity", "claude"], agy: { bin: "agy-test", model: "gemini-4-argon-high" }, limits: FAST });
  try {
    assert.deepEqual([host.providers, host.defaultProvider], [["antigravity", "claude"], "antigravity"]);
    const c = host.create(env.film.id);
    assert.equal(c.provider, "antigravity");
    assert.equal(c.status, "ready");
    say(host, c.id);
    await until(() => host.get(c.id).status === "ready" && host.get(c.id).turns[0]?.outcome === "completed");
    assert.equal(host.get(c.id).turns[0].reply, "Gợi ý 1", "the deltas, not the result again");
    const first = fake.calls.spawned[0];
    assert.equal(first.cmd, "agy-test");
    assert.equal(first.detached, true);
    assert.equal(dirname(first.cwd), tmpdir().replace(/\/$/, ""));
    assert.match(basename(first.cwd), /^dyl-agy-chat-/);
    assert.ok(!first.args.includes("--dangerously-skip-permissions"));
    assert.ok(!first.args.includes("--conversation"));
    assert.deepEqual(first.args.slice(first.args.indexOf("--model"), first.args.indexOf("--model") + 2), ["--model", "gemini-4-argon-high"]);
    const sent = fake.calls.stdin[0];
    assert.equal(sent.event, "user");
    assert.ok(sent.message.content.startsWith(`<SYSTEM_INSTRUCTIONS>\n${INSTRUCTIONS}\n</SYSTEM_INSTRUCTIONS>`));
    assert.ok(sent.message.content.includes(BRIEF));

    // the second turn continues the same agy conversation, without the brief or instructions again
    const { preview } = say(host, c.id, "Tiếp?");
    assert.ok(!preview.input.includes(BRIEF));
    await until(() => host.get(c.id).turns[1]?.outcome === "completed");
    assert.deepEqual(fake.calls.spawned[1].args.slice(-2), ["--conversation", "conv-1"]);
    assert.ok(!fake.calls.stdin[1].message.content.includes("SYSTEM_INSTRUCTIONS"));
    host.close(c.id);
    await until(() => !existsSync(first.cwd));
  } finally {
    host.closeAll();
    rmSync(env.dir, { recursive: true, force: true });
  }
});

test("antigravity: a tool step fails the chat closed and stops the process", async () => {
  const env = setup();
  const fake = fakeCli((ctl) => {
    ctl.frame({ event: "init", conversation_id: "conv-1" });
    ctl.frame({ event: "step_update", step_update: { step_type: "agent_response", text_delta: "Let me look" } });
    ctl.frame({ event: "step_update", step_update: { step_type: "run_command", tool_name: "run_command" } });
  });
  const host = createChatHost({ workspace: env.ws, spawn: fake.spawn, providers: ["antigravity"], limits: FAST });
  try {
    const c = host.create(env.film.id);
    say(host, c.id);
    await until(() => host.get(c.id).status === "ended");
    const v = host.get(c.id);
    assert.equal(v.problem, "unsupported-profile");
    assert.equal(v.turns[0].outcome, "failed");
    assert.ok(fake.calls.killed.includes("SIGTERM"));
  } finally {
    host.closeAll();
    rmSync(env.dir, { recursive: true, force: true });
  }
});

test("claude: no tools or session, earlier turns travel with each turn, and tool_use fails closed", async () => {
  const env = setup();
  const fake = fakeCli((ctl, n) => {
    ctl.frame({ type: "system", subtype: "init", tools: [], mcp_servers: [] });
    if (n === 1) {
      ctl.frame({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Một " } } });
      ctl.frame({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "ý." } } });
      ctl.frame({ type: "assistant", message: { content: [{ type: "text", text: "Một ý." }] } });
    } else if (n === 2) ctl.frame({ type: "assistant", message: { content: [{ type: "thinking", thinking: "" }, { type: "text", text: "Hai ý." }] } });
    else return ctl.frame({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash" }] } });
    ctl.frame({ type: "result", subtype: "success", is_error: false, result: n === 1 ? "Một ý." : "Hai ý." });
    ctl.exit();
  });
  const host = createChatHost({ workspace: env.ws, spawn: fake.spawn, providers: ["antigravity", "claude"], claude: { bin: "claude-test" }, limits: FAST });
  try {
    const c = host.create(env.film.id, null, "claude");
    assert.equal(c.provider, "claude");
    say(host, c.id, "Lượt một");
    await until(() => host.get(c.id).turns[0]?.outcome === "completed");
    assert.equal(host.get(c.id).turns[0].reply, "Một ý.");
    const args = fake.calls.spawned[0].args;
    for (const flag of ["-p", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]) assert.ok(args.includes(flag), flag);
    assert.equal(args[args.indexOf("--tools") + 1], "");
    assert.equal(args[args.indexOf("--system-prompt") + 1], INSTRUCTIONS);
    assert.match(basename(fake.calls.spawned[0].cwd), /^dyl-claude-chat-/);
    assert.deepEqual(Object.keys(fake.calls.stdin[0]), ["type", "message"]);

    const { preview } = say(host, c.id, "Lượt hai");
    assert.ok(preview.input.includes(BRIEF), "the brief again");
    assert.ok(preview.input.includes("Owner:\nLượt một\n\nYou replied:\nMột ý."), "the earlier turn, as previewed");
    assert.equal(fake.calls.stdin[1].message.content, preview.input, "exactly the preview is sent");
    await until(() => host.get(c.id).turns[1]?.outcome === "completed");
    assert.equal(host.get(c.id).turns[1].reply, "Hai ý.", "the whole message when no delta came");

    say(host, c.id, "Lượt ba");
    await until(() => host.get(c.id).status === "ended");
    assert.equal(host.get(c.id).problem, "unsupported-profile");
  } finally {
    host.closeAll();
    rmSync(env.dir, { recursive: true, force: true });
  }
});

test("a stopped CLI turn is interrupted; a missing CLI is missing-runtime; an unknown provider is refused", async () => {
  const env = setup();
  const silent = fakeCli(() => {});
  const host = createChatHost({ workspace: env.ws, spawn: silent.spawn, providers: ["claude"], limits: FAST });
  try {
    assert.throws(() => host.create(env.film.id, null, "codex"), (e) => e.error === "invalid-chat-provider" && e.status === 400);
    const c = host.create(env.film.id);
    say(host, c.id);
    host.stop(c.id);
    await until(() => host.get(c.id).turns[0]?.outcome === "interrupted");
    assert.equal(host.get(c.id).status, "ready");

    const missing = createChatHost({
      workspace: env.ws,
      providers: ["claude"],
      limits: FAST,
      spawn: () => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.kill = () => {};
        child.stdin = Object.assign(new EventEmitter(), { end: () => setImmediate(() => child.emit("error", Object.assign(new Error("ENOENT"), { code: "ENOENT" }))) });
        return child;
      },
    });
    const m = missing.create(env.film.id);
    say(missing, m.id);
    await until(() => missing.get(m.id).status === "ended");
    assert.equal(missing.get(m.id).problem, "missing-runtime");
    missing.closeAll();
  } finally {
    host.closeAll();
    rmSync(env.dir, { recursive: true, force: true });
  }
});

// ---- companion routes and the command line ------------------------------------------------------------------------

const ORIGIN = "http://127.0.0.1:3293";
const freePort = () => new Promise((resolve) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
function call(port, { method = "GET", path, code, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, origin: ORIGIN, ...(code ? { authorization: `Bearer ${code}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) };
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

test("the companion reports its providers and creates a chat with the chosen or default one", async () => {
  const env = setup();
  const host = createChatHost({ workspace: env.ws, spawn: fakeCli(() => {}).spawn, providers: ["antigravity", "claude"], limits: FAST });
  const port = await freePort();
  const { server, code } = createCompanion({ workspace: env.ws, port, origins: [ORIGIN], chat: host });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  try {
    const info = (await call(port, { path: "/v1/film-companion" })).json;
    assert.equal(info.chat, true);
    assert.deepEqual([info.providers, info.defaultProvider], [["antigravity", "claude"], "antigravity"]);
    const path = `/v1/films/${env.film.id}/chats`;
    assert.equal((await call(port, { method: "POST", path, code, body: "{}" })).json.chat.provider, "antigravity");
    const chosen = await call(port, { method: "POST", path, code, body: JSON.stringify({ provider: "claude" }) });
    assert.equal(chosen.status, 202);
    assert.equal(chosen.json.chat.provider, "claude");
    for (const provider of ["codex", "gemini", 3]) {
      const r = await call(port, { method: "POST", path, code, body: JSON.stringify({ provider }) });
      assert.equal(r.status, 400);
      assert.equal(r.json.error, provider === 3 ? "bad-request" : "invalid-chat-provider");
    }
    assert.equal((await call(port, { method: "POST", path, code, body: JSON.stringify({ provider: "claude", other: 1 }) })).json.error, "bad-request");
  } finally {
    host.closeAll();
    await new Promise((r) => server.close(r));
    rmSync(env.dir, { recursive: true, force: true });
  }
});

test("the command line starts chat without --codex-home when agy or claude is signed in, and never prints the account", async () => {
  const env = setup();
  const bin = (name, body) => {
    const p = join(env.dir, name);
    writeFileSync(p, `#!/bin/sh\n${body}\n`);
    chmodSync(p, 0o755);
    return p;
  };
  const agy = bin("agy", `case "$1" in --version) echo 1.5.3;; models) printf 'gemini-4-argon-high\\tGemini 4 Argon (High)\\n';; esac`);
  const claude = bin("claude", `cat <<'EOF'\n${AUTH}\nEOF`);
  const port = await freePort();
  const child = realSpawn(process.execPath, ["scripts/film-companion.mjs", env.ws, "--port", String(port), "--origin", ORIGIN, "--agy-bin", agy, "--claude-bin", claude], { stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  try {
    const code = await new Promise((resolve, reject) => {
      child.stderr.on("data", (c) => {
        err += c;
        const m = /Connection code[^:]*: (\S+)/.exec(err);
        if (m) resolve(m[1]);
      });
      child.on("exit", () => reject(new Error(err)));
    });
    assert.match(err, /Active chat providers: antigravity \(default\), claude/);
    assert.ok(!err.includes("SECRET"), "no account details in the log");
    const info = (await call(port, { path: "/v1/film-companion" })).json;
    assert.deepEqual([info.chat, info.providers, info.defaultProvider], [true, ["antigravity", "claude"], "antigravity"]);
    assert.ok(code);
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => (child.exitCode !== null ? r() : child.on("exit", r)));
    rmSync(env.dir, { recursive: true, force: true });
  }
});
