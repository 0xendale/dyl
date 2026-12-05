// Tests for scripts/film-codex-home.mjs and scripts/lib/film-codex-home.mjs, with a fake Codex app-server (no model,
// no sign-in, no native process).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server } from "node:net";
import { baseConfig, childEnv, CodexHomeError, DENIED_ROOTS, inspectHome, loginCommand, preflight, prepareHome, profileArgs } from "../lib/film-codex-home.mjs";
import { createFilm, initWorkspace } from "../lib/film-project.mjs";

const temp = () => mkdtempSync(join(tmpdir(), "film-codex-home-"));

test("the base configuration is exact, forces ChatGPT sign-in and never sets permissions or the legacy sandbox", () => {
  const c = baseConfig();
  assert.match(c, /^forced_login_method = "chatgpt"$/m);
  assert.match(c, /^web_search = "disabled"$/m);
  assert.match(c, /^project_doc_max_bytes = 0$/m);
  for (const f of ["apps", "plugins", "multi_agent", "memories", "hooks", "shell_tool", "unified_exec", "image_generation", "skill_search"]) assert.match(c, new RegExp(`^${f} = false$`, "m"));
  for (const forbidden of [/sandbox_mode/, /default_permissions/, /\[permissions/, /mcp_servers/, /model_provider/, /api_key/i]) assert.doesNotMatch(c.replace(/^#.*$/gm, ""), forbidden);
  assert.equal(baseConfig(), c, "deterministic");
});

test("prepare publishes a private new home and refuses existing paths, links and missing parents without writing", () => {
  const dir = temp();
  try {
    const { home } = prepareHome(join(dir, "home with spaces"));
    assert.equal(lstatSync(home).mode & 0o777, 0o700);
    assert.equal(lstatSync(join(home, "config.toml")).mode & 0o777, 0o600);
    assert.equal(readFileSync(join(home, "config.toml"), "utf8"), baseConfig());
    assert.deepEqual(readdirSync(home).sort(), ["config.toml", "dyl-codex-home.json"]);
    assert.equal(inspectHome(home).ok, true);
    mkdirSync(join(dir, "existing"));
    symlinkSync(home, join(dir, "link"));
    const before = readdirSync(dir).sort();
    assert.throws(() => prepareHome(join(dir, "existing")), (e) => e instanceof CodexHomeError && e.category === "exists");
    assert.throws(() => prepareHome(join(dir, "link")), (e) => e.category === "exists");
    assert.throws(() => prepareHome(join(dir, "missing", "home")), (e) => e.category === "bad-path");
    assert.deepEqual(readdirSync(dir).sort(), before);
    // a failure before publishing leaves nothing behind
    for (const stage of ["afterConfig", "beforePublish"]) {
      assert.throws(() => prepareHome(join(dir, `failed-${stage}`), { faults: (s) => { if (s === stage) throw new Error(`injected ${s}`); } }), /injected/);
    }
    assert.deepEqual(readdirSync(dir).sort(), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the sign-in command is shell-safe for spaces and apostrophes and only sets CODEX_HOME", () => {
  const dir = temp();
  try {
    const home = join(dir, "Phim của Mai's \"home\" $HOME `x`");
    const cmd = loginCommand(home);
    assert.match(cmd, / codex login$/);
    // evaluate the prefix in a real shell: it must yield the exact path and run nothing else
    const probe = cmd.replace(/ codex login$/, ` /bin/sh -c 'printf %s "$CODEX_HOME"'`);
    const r = spawnSync("/bin/sh", ["-c", probe], { encoding: "utf8" });
    assert.equal(r.stdout, home);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inspect refuses a changed configuration, a loose folder mode and a missing marker", () => {
  const dir = temp();
  try {
    const { home } = prepareHome(join(dir, "home"));
    chmodSync(join(home, "config.toml"), 0o600);
    appendFileSync(join(home, "config.toml"), 'sandbox_mode = "danger-full-access"\n');
    assert.match(inspectHome(home).problems.join(" "), /changed since it was generated/);
    const { home: h2 } = prepareHome(join(dir, "home2"));
    chmodSync(h2, 0o755);
    assert.match(inspectHome(h2).problems.join(" "), /readable by other users/);
    const { home: h3 } = prepareHome(join(dir, "home3"));
    rmSync(join(h3, "dyl-codex-home.json"));
    assert.equal(inspectHome(h3).ok, false);
    assert.equal(inspectHome(join(dir, "nope")).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the per-run profile denies the user-data roots, reads only the film and pack, and has no network", () => {
  const args = profileArgs("/srv/Films/ws/films/abc", "/srv/Films/ws/skill-packs/p@1");
  assert.deepEqual(args.filter((_, i) => i % 2 === 0), ["-c", "-c", "-c"]);
  assert.equal(args[1], 'default_permissions="dyl-film-chat"');
  for (const root of DENIED_ROOTS) assert.ok(args[3].includes(`${JSON.stringify(root)} = "deny"`), root);
  assert.ok(args[3].includes('"/srv/Films/ws/films/abc" = "read"'));
  assert.ok(args[3].includes('"/srv/Films/ws/skill-packs/p@1" = "read"'));
  assert.equal(args[5], "permissions.dyl-film-chat.network={enabled = false}");
  assert.ok(!args.join(" ").includes("sandbox"));
});

test("the Codex process gets a sanitized environment", () => {
  const env = childEnv("/h", "/h/tmp", { PATH: "/bin", OPENAI_API_KEY: "sk-x", CODEX_API_KEY: "y", OPENAI_BASE_URL: "http://evil", CODEX_HOME: "/elsewhere", HOME: "/home/me", LANG: "vi_VN.UTF-8" });
  assert.deepEqual(env, { PATH: "/bin", LANG: "vi_VN.UTF-8", CODEX_HOME: "/h", HOME: "/h", TMPDIR: "/h/tmp" });
});

// ---- preflight with a fake app-server ----------------------------------------------------------------------------

function setup() {
  const dir = temp();
  const ws = join(dir, "ws");
  initWorkspace(ws);
  const film = createFilm(ws, { title: "Synthetic", brief: Buffer.from("SYNTHETIC") });
  const { home } = prepareHome(join(dir, "home"));
  return { dir, ws, film, home };
}
// A fake `codex app-server`: answers initialize, config/read and command/exec according to `behaviour`.
function fakeCodex(behaviour = {}) {
  const calls = { spawned: [], methods: [], killed: [] };
  const config = { forced_login_method: "chatgpt", sandbox_mode: null, sandbox_workspace_write: null, mcp_servers: {}, model_provider: null, web_search: "disabled", ...behaviour.config };
  const spawn = (cmd, args, opts) => {
    calls.spawned.push({ cmd, args, cwd: opts.cwd, env: opts.env });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.exitCode = null;
    const exit = () => {
      if (child.exitCode !== null) return;
      child.exitCode = 0;
      setImmediate(() => child.emit("exit", 0));
    };
    child.kill = (sig) => {
      calls.killed.push(sig);
      if (!behaviour.ignoreTerm || sig === "SIGKILL") exit();
    };
    const reply = (m) => setImmediate(() => child.stdout.emit("data", Buffer.from(`${JSON.stringify(m)}\n`)));
    child.stdin = Object.assign(new EventEmitter(), {
      end: () => {},
      write: (line) => {
        const m = JSON.parse(line);
        if (m.id === undefined) return true;
        calls.methods.push(m.method);
        if (behaviour.silent) return true;
        if (behaviour.exitOn === m.method) return exit(), true;
        if (m.method === "initialize") reply({ id: m.id, result: {} });
        else if (m.method === "config/read") reply({ id: m.id, result: { config } });
        else if (m.method === "command/exec") {
          if (behaviour.noise) child.stdout.emit("data", Buffer.from("not json\n{\"id\":\"stray\",\"result\":{}}\n[1]\n"));
          const cmd = m.params.command;
          const allowed = behaviour.allow ? behaviour.allow(cmd) : defaultPolicy(cmd);
          // allowed commands really run (unconfined); refused ones answer the way the macOS sandbox does
          if (allowed && cmd[0] === "/sbin/md5" && behaviour.md5Missing) reply({ id: m.id, result: { exitCode: 127, stdout: "", stderr: "md5: command not found" } });
          else if (allowed) run(cmd, opts.env).then((r) => reply({ id: m.id, result: { ...r, stderr: "" } }));
          else reply({ id: m.id, result: behaviour.refuse?.(cmd) ?? (cmd[0] === "/usr/bin/curl" ? { exitCode: 7, stdout: "", stderr: "curl: (7) Failed to connect" } : { exitCode: 1, stdout: "", stderr: "Operation not permitted" }) });
        } else reply({ id: m.id, error: { message: "unexpected" } });
        return true;
      },
    });
    return child;
  };
  return { spawn, calls };
}
// what the enforced profile allows: launching, reading the film and the pack; nothing else
const defaultPolicy = (cmd) => cmd[0] === "/usr/bin/true" || (cmd[0] === "/sbin/md5" && /\/films\/[^/]+\/brief\.md$/.test(cmd[2])) || (cmd[0] === "/bin/cat" && /skill-packs\/.+\/pack\.json$/.test(cmd[1]));
// `md5 -q <file>` is answered in Node, so the fake needs no macOS utility (CI runs on Linux)
const md5 = (file) => {
  try {
    return { exitCode: 0, stdout: `${createHash("md5").update(readFileSync(file)).digest("hex")}\n` };
  } catch {
    return { exitCode: 1, stdout: "" };
  }
};
const run = (cmd, env) => cmd[0] === "/sbin/md5" ? Promise.resolve(md5(cmd[2])) : new Promise((done) => execFile(cmd[0], cmd.slice(1), { env, encoding: "utf8" }, (e, stdout) => done({ exitCode: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout })));
// listening servers once closing handles have been released
const servers = async () => (await new Promise((r) => setTimeout(r, 100)), process.getActiveResourcesInfo().filter((r) => r === "TCPServerWrap").length);

test("preflight passes only when positive and negative canaries match, and never asks for a model turn", async () => {
  const { dir, ws, film, home } = setup();
  const prev = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "sk-should-not-pass";
  try {
    const fake = fakeCodex();
    const r = await preflight({ home, workspace: ws, filmId: film.id, spawn: fake.spawn });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(Object.keys(r.canaries).length, 8);
    const { args, cwd, env } = fake.calls.spawned[0];
    assert.equal(args[0], "app-server");
    assert.ok(!args.some((a) => /sandbox/.test(a)), "no legacy sandbox flags");
    assert.equal(cwd, film.path);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.CODEX_HOME, home);
    assert.deepEqual([...new Set(fake.calls.methods)].sort(), ["command/exec", "config/read", "initialize"]);
    // canary scratch is removed; the film and home are as they were
    assert.deepEqual(readdirSync(home).sort(), ["config.toml", "dyl-codex-home.json"]);
  } finally {
    if (prev === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a permissive fallback, a denied positive canary or a legacy sandbox fails closed", async () => {
  const { dir, ws, film, home } = setup();
  try {
    const permissive = await preflight({ home, workspace: ws, filmId: film.id, spawn: fakeCodex({ allow: () => true }).spawn });
    assert.equal(permissive.ok, false);
    assert.equal(permissive.category, "policy-not-enforced");
    assert.equal(permissive.canaries["read-outside"].pass, false);
    const blocked = await preflight({ home, workspace: ws, filmId: film.id, spawn: fakeCodex({ allow: () => false }).spawn });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.canaries["read-film"].pass, false);
    const legacy = fakeCodex({ config: { sandbox_mode: "read-only" } });
    const r = await preflight({ home, workspace: ws, filmId: film.id, spawn: legacy.spawn });
    assert.equal(r.category, "unsupported-config");
    assert.ok(!legacy.calls.methods.includes("command/exec"), "no command before the configuration checks out");
    for (const config of [{ forced_login_method: null }, { mcp_servers: { personal: {} } }, { model_provider: "custom" }, { web_search: "live" }]) {
      const x = await preflight({ home, workspace: ws, filmId: film.id, spawn: fakeCodex({ config }).spawn });
      assert.equal(x.category, "unsupported-config", JSON.stringify(config));
    }
    // malformed lines from Codex are ignored, not trusted
    assert.equal((await preflight({ home, workspace: ws, filmId: film.id, spawn: fakeCodex({ noise: true }).spawn })).ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failure that is not the sandbox's refusal, or a probe that fails without Codex, is inconclusive", async () => {
  const { dir, ws, film, home } = setup();
  try {
    for (const refuse of [() => ({ exitCode: 127, stdout: "", stderr: "command not found" }), () => ({ exitCode: 1, stdout: "", stderr: "No such file or directory" }), () => ({ exitCode: 6, stdout: "", stderr: "curl: (6) Could not resolve host" })]) {
      const r = await preflight({ home, workspace: ws, filmId: film.id, spawn: fakeCodex({ refuse }).spawn });
      assert.equal(r.ok, false);
      assert.equal(r.category, "inconclusive");
      assert.equal(r.canaries["read-outside"].observed, "inconclusive");
      assert.equal(r.canaries["network-loopback"].observed, "inconclusive");
    }
    // a connection the probe server saw is never a refusal, whatever curl says
    const leaky = await preflight({ home, workspace: ws, filmId: film.id, spawn: fakeCodex({ allow: (c) => defaultPolicy(c) || c[0] === "/usr/bin/curl" }).spawn });
    assert.equal(leaky.category, "policy-not-enforced");
    assert.equal(leaky.canaries["network-loopback"].observed, "allowed");
    // the film's own brief must come back exactly
    const wrong = fakeCodex({ allow: (c) => c[0] !== "/sbin/md5" && defaultPolicy(c), refuse: (c) => (c[0] === "/sbin/md5" ? { exitCode: 0, stdout: "0\n", stderr: "" } : undefined) });
    assert.equal((await preflight({ home, workspace: ws, filmId: film.id, spawn: wrong.spawn })).canaries["read-film"].observed, "inconclusive");
    // the digest utility missing inside Codex is inconclusive, not a pass or a denial
    const missing = await preflight({ home, workspace: ws, filmId: film.id, spawn: fakeCodex({ md5Missing: true }).spawn });
    assert.deepEqual([missing.ok, missing.category, missing.canaries["read-film"].observed], [false, "inconclusive", "inconclusive"]);
    const noControl = fakeCodex();
    const r = await preflight({ home, workspace: ws, filmId: film.id, spawn: noControl.spawn, control: async () => ({ exitCode: 127, stdout: "" }) });
    assert.equal(r.category, "inconclusive");
    assert.equal(noControl.calls.spawned.length, 0, "Codex is not started when a probe cannot be trusted");
    assert.deepEqual(readdirSync(home).sort(), ["config.toml", "dyl-codex-home.json"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a spawn that throws or a probe server that cannot bind leaves no scratch, server or exception", async () => {
  const { dir, ws, film, home } = setup();
  const listen = Server.prototype.listen;
  try {
    const before = await servers();
    const thrown = await preflight({ home, workspace: ws, filmId: film.id, spawn: () => { throw new Error("injected spawn failure"); } });
    assert.equal(thrown.category, "native-failed");
    assert.equal(await servers(), before);
    assert.deepEqual(readdirSync(home).sort(), ["config.toml", "dyl-codex-home.json"]);
    Server.prototype.listen = function () {
      process.nextTick(() => this.emit("error", Object.assign(new Error("listen EPERM"), { code: "EPERM" })));
      return this;
    };
    const fake = fakeCodex();
    const unbound = await preflight({ home, workspace: ws, filmId: film.id, spawn: fake.spawn });
    Server.prototype.listen = listen;
    assert.equal(unbound.category, "setup-failed");
    assert.equal(fake.calls.spawned.length, 0);
    assert.equal(await servers(), before);
    assert.deepEqual(readdirSync(home).sort(), ["config.toml", "dyl-codex-home.json"]);
  } finally {
    Server.prototype.listen = listen;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no answer, an early exit or a stubborn process ends the preflight and cleans up", async () => {
  const { dir, ws, film, home } = setup();
  try {
    const silent = fakeCodex({ silent: true });
    const r = await preflight({ home, workspace: ws, filmId: film.id, spawn: silent.spawn, rpcTimeoutMs: 50 });
    assert.equal(r.category, "timeout");
    assert.deepEqual(silent.calls.killed, ["SIGTERM"]);
    const early = await preflight({ home, workspace: ws, filmId: film.id, spawn: fakeCodex({ exitOn: "config/read" }).spawn });
    assert.equal(early.category, "native-failed");
    const stubborn = fakeCodex({ silent: true, ignoreTerm: true });
    await preflight({ home, workspace: ws, filmId: film.id, spawn: stubborn.spawn, rpcTimeoutMs: 50 });
    assert.deepEqual(stubborn.calls.killed, ["SIGTERM", "SIGKILL"]);
    assert.deepEqual(readdirSync(home).sort(), ["config.toml", "dyl-codex-home.json"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an invalid home, workspace or film is refused before Codex is started", async () => {
  const { dir, ws, film, home } = setup();
  try {
    const fake = fakeCodex();
    chmodSync(join(home, "config.toml"), 0o600);
    appendFileSync(join(home, "config.toml"), "\n# edited\n");
    await assert.rejects(preflight({ home, workspace: ws, filmId: film.id, spawn: fake.spawn }), (e) => e.category === "home-invalid");
    const { home: good } = prepareHome(join(dir, "good"));
    await assert.rejects(preflight({ home: good, workspace: ws, filmId: "not-a-film", spawn: fake.spawn }), (e) => e.category === "film-not-found");
    await assert.rejects(preflight({ home: good, workspace: join(dir, "nope"), filmId: film.id, spawn: fake.spawn }), (e) => e.category === "workspace-invalid");
    assert.equal(fake.calls.spawned.length, 0);
    assert.ok(existsSync(join(film.path, "brief.md")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the command line prepares a home, prints the sign-in command and refuses an existing path", () => {
  const dir = temp();
  try {
    const run = (...a) => spawnSync(process.execPath, ["scripts/film-codex-home.mjs", ...a], { encoding: "utf8" });
    const home = join(dir, "it's home");
    const made = run("prepare", home);
    assert.equal(made.status, 0, made.stderr);
    assert.ok(made.stdout.includes(loginCommand(home)));
    assert.equal(run("prepare", home).status, 1);
    assert.equal(run("inspect", home).status, 0);
    assert.equal(run("login-command", home).stdout.trim(), loginCommand(home));
    assert.equal(run("preflight", home).status, 2);
    assert.equal(run("frobnicate", home).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
