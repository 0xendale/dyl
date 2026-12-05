// Tests for scripts/film-companion.mjs and scripts/lib/film-companion.mjs against temporary workspaces.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCompanion, MAX_BODY_BYTES, newConnectionCode, validOrigin } from "../lib/film-companion.mjs";
import { createFilm, initWorkspace, readPackSource } from "../lib/film-project.mjs";
import { createDraftStore } from "../lib/production-drafts.mjs";
import { createJobHost } from "../lib/film-jobs.mjs";
import { createMaterialsStore, PLANS } from "../lib/script-materials.mjs";
import { seedWorkspace } from "./resource-fixtures.mjs";

const PACK = `skill-packs/dyl-film-skills@${readPackSource().version}`;

const ORIGIN = "http://127.0.0.1:3293";
const CANARY = "CANARY-story-text-9f3e";
const digest = (text) => createHash("sha256").update(text).digest("hex");

function freePort() {
  return new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}
async function start(setup = () => {}, services = () => ({})) {
  const dir = mkdtempSync(join(tmpdir(), "film-companion-"));
  const ws = join(dir, "ws");
  initWorkspace(ws);
  setup(ws, dir);
  const port = await freePort();
  const { server, code } = createCompanion({ workspace: ws, port, origins: [ORIGIN], ...services(ws) });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const stop = () => new Promise((r) => server.close(() => (rmSync(dir, { recursive: true, force: true }), r())));
  return { dir, ws, port, code, stop };
}

test("live Codex enable uses the authenticated connection and a fixed engine", async () => {
  const claude = { id: "lemo-opuscar", label: "Claude Code", runsOn: "local", styles: () => [] };
  const codex = { ...claude, id: "lemo-opuscar-codex", label: "Codex" };
  const s = await start(undefined, (workspace) => {
    const jobs = createJobHost({ workspace, engines: [claude] });
    return { jobs, enableCodex: () => { jobs.enableEngine(codex); return null; } };
  });
  try {
    const path = "/v1/engines/lemo-opuscar-codex/enable";
    const request = { path, method: "POST", body: "{}" };
    assert.equal((await call(s.port, { path: "/v1/film-companion" })).json.liveCodexRender, true);
    assert.equal((await call(s.port, request)).status, 401);
    assert.equal((await call(s.port, { ...request, origin: "http://untrusted.example", code: s.code })).status, 403);
    assert.equal((await call(s.port, { ...request, code: s.code, body: '{"binary":"/tmp/alternate"}' })).status, 400);
    assert.deepEqual((await call(s.port, { code: s.code, path: "/v1/engines" })).json.engines.map(({ id }) => id), [claude.id]);
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await call(s.port, { ...request, code: s.code });
      assert.equal(response.status, 200);
      assert.deepEqual(response.json.engines.map(({ id }) => id), [claude.id, codex.id]);
    }
    assert.equal((await call(s.port, { path: "/v1/workspace", code: s.code })).status, 200);
  } finally {
    await s.stop();
  }
});
// One raw request with full control of Host, Origin and body bytes.
function call(port, { method = "GET", path = "/", host = `127.0.0.1:${port}`, origin = ORIGIN, code, body, type = "application/json", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const h = { host, ...headers };
    if (origin) h.origin = origin;
    if (code) h.authorization = `Bearer ${code}`;
    if (body !== undefined) h["content-type"] = type;
    const req = request({ host: "127.0.0.1", port, method, path, headers: h }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode, headers: res.headers, text, json: text ? JSON.parse(text) : undefined });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.end(body);
    else req.end();
  });
}
const create = (port, code, value) => call(port, { method: "POST", path: "/v1/films", code, body: JSON.stringify(value) });

test("identity probe is content-free; the boundary checks Host, Origin and the code", async () => {
  const { ws, port, code, stop } = await start((w) => createFilm(w, { title: CANARY, brief: Buffer.from(CANARY) }));
  try {
    const probe = await call(port, { path: "/v1/film-companion" });
    assert.equal(probe.status, 200);
    assert.deepEqual(probe.json, { companion: "dyl-film-companion", version: 1, chat: false, execution: false, jobs: [], materials: false, scriptContext: false, shotPlans: false, shotPlanStore: false, scriptTask: false, providers: [], defaultProvider: null, resources: false, sceneTask: false, sceneCast: false, productionDrafts: false, manualShotPlans: false, episodes: true, renameFilms: true });
    assert.equal(probe.headers["access-control-allow-origin"], ORIGIN);
    assert.equal((await call(port, { path: "/v1/film-companion", host: `evil.example:${port}` })).status, 421);
    assert.equal((await call(port, { path: "/v1/film-companion", host: `127.0.0.1:${port + 1}` })).status, 421);
    assert.equal((await call(port, { path: "/v1/film-companion", origin: "http://evil.example" })).status, 403);
    assert.equal((await call(port, { path: "/v1/film-companion", origin: null })).status, 403);
    const pre = await call(port, { method: "OPTIONS", path: "/v1/films", headers: { "access-control-request-method": "POST" } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers["access-control-allow-headers"], "authorization, content-type");
    // every content route needs the code; a wrong or missing one reveals nothing
    for (const [method, path] of [["GET", "/v1/workspace"], ["GET", `/v1/films/${readdirSync(join(ws, "films"))[0]}`], ["POST", "/v1/films"]]) {
      for (const given of [undefined, "wrong-code", `${code}x`]) {
        const r = await call(port, { method, path, code: given, body: method === "POST" ? "{}" : undefined });
        assert.equal(r.status, 401, `${method} ${path} ${given}`);
        assert.equal(r.json.error, "unauthorized");
        assert.ok(!r.text.includes(CANARY) && !r.text.includes(code));
      }
    }
    assert.equal((await call(port, { path: "/v1/other", code })).status, 404);
    assert.equal((await call(port, { method: "DELETE", path: "/v1/workspace", code })).status, 405);
  } finally {
    await stop();
  }
});

test("lists, creates and reads films with exact text", async () => {
  const { ws, port, code, stop } = await start();
  try {
    const empty = await call(port, { path: "/v1/workspace", code });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.json.films, []);
    assert.equal(empty.json.workspace.skillPack.name, "dyl-film-skills");
    const title = "﻿ Chiếc phong bì đỏ \r\n";
    const brief = "Dòng một\r\nLine two   \n\n\tindented 🎬 é";
    const made = await create(port, code, { title, brief });
    assert.equal(made.status, 201);
    assert.equal(made.json.film.title, title);
    const id = made.json.film.id;
    assert.deepEqual(readFileSync(join(ws, "films", id, "brief.md")), Buffer.from(brief, "utf8"));
    const listed = await call(port, { path: "/v1/workspace", code });
    assert.deepEqual(listed.json.films, [{ id, title }]);
    const read = await call(port, { path: `/v1/films/${id}`, code });
    assert.deepEqual(read.json.film, { id, title, brief, briefRevision: digest(brief) });
  } finally {
    await stop();
  }
});

test("persists an explicit episode format and still reads episodes without one", async () => {
  const { ws, port, code, stop } = await start();
  try {
    const parentId = (await create(port, code, { title: "Paper stories", brief: "A paper world.", kind: "collection" })).json.film.id;
    const legacy = (await create(port, code, { title: "Legacy", brief: "30s vertical is story text here.", parentId })).json.film;
    const made = await create(port, code, { title: "Shorts", brief: "A wide pond.", parentId, outputFormat: "shorts" });
    assert.equal(made.status, 201);
    const { id } = made.json.film;
    assert.deepEqual(JSON.parse(readFileSync(join(ws, "films", id, "dyl-episode.json"), "utf8")), { version: 1, parentId, outputFormat: "shorts" });
    assert.equal((await call(port, { path: `/v1/films/${id}`, code })).json.film.outputFormat, "shorts");
    assert.equal((await call(port, { path: `/v1/films/${legacy.id}`, code })).json.film.outputFormat, undefined);
    assert.equal((await call(port, { path: "/v1/workspace", code })).json.films.find((film) => film.id === id).outputFormat, "shorts");
    assert.equal((await create(port, code, { title: "Invalid", brief: "", parentId, outputFormat: "toString" })).status, 400);
    assert.equal((await create(port, code, { title: "Invalid", brief: "", outputFormat: "shorts" })).status, 400);
  } finally {
    await stop();
  }
});

test("groups episodes and saves a separate plan per episode with revision checks", async () => {
  const { port, code, stop } = await start();
  try {
    const project = (await create(port, code, { title: "Film", brief: "Concept", kind: "collection" })).json.film;
    assert.equal(project.collection, true);
    const first = (await create(port, code, { title: "First", brief: "Start", parentId: project.id })).json.film;
    const second = (await create(port, code, { title: "Second", brief: "Continue", parentId: project.id })).json.film;
    assert.equal(first.parentId, project.id);
    assert.equal((await create(port, code, { title: "Nested", brief: "", parentId: first.id })).status, 400);
    assert.deepEqual((await call(port, { path: "/v1/workspace", code })).json.films, [project, first, second]);
    const path = `/v1/films/${first.id}/episode-plan`;
    assert.equal((await call(port, { path })).status, 401);
    const initial = (await call(port, { path, code })).json.plan;
    assert.equal(initial.text, "");
    const save = (text, expected = initial.revision) => call(port, { path, code, method: "POST", body: JSON.stringify({ text, expected }) });
    const saved = (await save("Act 1\n\nAct 2 🎬")).json.plan;
    assert.deepEqual((await save(saved.text)).json.plan, saved);
    assert.equal((await save("Outdated draft")).status, 409);
    assert.deepEqual((await call(port, { path, code })).json.plan, saved);
    assert.equal((await call(port, { path: `/v1/films/${second.id}/episode-plan`, code })).json.plan.text, "");
    assert.equal((await call(port, { path: `/v1/films/${project.id}/episode-plan`, code })).status, 404);
    const rename = (id, title, expected, token = code) => call(port, { method: "POST", path: `/v1/films/${id}/title`, code: token, body: JSON.stringify({ title, expected }) });
    assert.equal((await rename(first.id, "Pilot", first.title, "")).status, 401);
    assert.equal((await rename(first.id, " ", first.title)).status, 400);
    assert.deepEqual((await rename(first.id, "Pilot", first.title)).json.film, { ...first, title: "Pilot" });
    assert.equal((await rename(first.id, "Pilot", first.title)).status, 200);
    assert.equal((await rename(first.id, "Other", first.title)).status, 409);
    assert.deepEqual((await call(port, { path, code })).json.plan, saved);
    assert.deepEqual((await call(port, { path: `/v1/films/${first.id}`, code })).json.film, { ...first, title: "Pilot", brief: "Start", briefRevision: digest("Start") });
  } finally {
    await stop();
  }
});

test("writes reviewed brief text through the authenticated writer with revision checks", async () => {
  const { ws, port, code, stop } = await start();
  const readOnly = await start(undefined, () => ({ episodePlansWritable: false }));
  try {
    const original = "An old paper boat.\r\n";
    const { id } = (await create(port, code, { title: "Boat", brief: original })).json.film;
    const path = `/v1/films/${id}`;
    const before = (await call(port, { path, code })).json.film;
    const briefPath = join(ws, "films", id, "brief.md");
    const manifestPath = join(ws, "films", id, "dyl-film.json");
    const manifest = readFileSync(manifestPath);
    const update = (brief, options = {}) => call(port, { path, method: "POST", code, body: JSON.stringify({ brief, expected: before.briefRevision }), ...options });
    assert.equal((await update("Not authorized", { code: undefined })).status, 401);
    assert.equal((await update("Bad revision", { body: '{"brief":"Bad revision","expected":"bad"}' })).status, 400);
    const brief = "Bateau en papier 🌊\nA new setting.\n";
    const updated = { ...before, brief, briefRevision: digest(brief) };
    assert.deepEqual((await update(brief)).json.film, updated);
    assert.deepEqual((await update(brief)).json.film, updated);
    assert.equal((await update("Stale draft")).json.error, "brief-conflict");
    assert.deepEqual((await call(port, { path, code })).json.film, updated);
    assert.equal(readFileSync(briefPath, "utf8"), brief);
    assert.deepEqual(readFileSync(manifestPath), manifest);

    const locked = (await create(readOnly.port, readOnly.code, { title: "Boat", brief: original })).json.film;
    const lockedPath = `/v1/films/${locked.id}`;
    assert.equal((await call(readOnly.port, { path: lockedPath, code: readOnly.code })).json.film.briefRevision, undefined);
    assert.equal((await call(readOnly.port, { path: lockedPath, method: "POST", code: readOnly.code, body: JSON.stringify({ brief, expected: digest(original) }) })).json.error, "brief-read-only");
  } finally {
    await Promise.all([stop(), readOnly.stop()]);
  }
});

test("malformed, oversized and unsupported requests are refused and create nothing", async () => {
  const { ws, port, code, stop } = await start();
  try {
    const bad = [
      ["not JSON", "{", 400],
      ["array", "[]", 400],
      ["extra key", JSON.stringify({ title: "t", brief: "b", path: "../x" }), 400],
      ["missing brief", JSON.stringify({ title: "t" }), 400],
      ["wrong type", JSON.stringify({ title: 5, brief: "b" }), 400],
      ["blank title", JSON.stringify({ title: "   ", brief: "b" }), 400],
      ["lone surrogate", '{"title":"t","brief":"\\ud800"}', 400],
      ["invalid UTF-8", Buffer.concat([Buffer.from('{"title":"t","brief":"'), Buffer.from([0xff]), Buffer.from('"}')]), 400],
    ];
    for (const [name, body, status] of bad) {
      const r = await call(port, { method: "POST", path: "/v1/films", code, body });
      assert.equal(r.status, status, name);
      assert.equal(r.json.error, "bad-request", name);
    }
    assert.equal((await call(port, { method: "POST", path: "/v1/films", code, body: "{}", type: "text/plain" })).status, 415);
    const big = await call(port, { method: "POST", path: "/v1/films", code, body: JSON.stringify({ title: "t", brief: "x".repeat(MAX_BODY_BYTES) }) });
    assert.equal(big.status, 413);
    assert.equal(big.headers.connection, "close");
    for (const path of ["/v1/films/..%2F..%2Fdyl-workspace.json", "/v1/films/not-a-uuid", `/v1/films/${"0".repeat(8)}-${"0".repeat(4)}-${"0".repeat(4)}-${"0".repeat(4)}-${"0".repeat(12)}`]) {
      const r = await call(port, { path, code });
      assert.equal(r.status, 404, path);
    }
    assert.equal((await call(port, { path: "/v1/films/../workspace", code })).status, 404);
    assert.deepEqual(readdirSync(join(ws, "films")), []);
  } finally {
    await stop();
  }
});

test("a corrupt or linked workspace is an error, never an empty list", async () => {
  const cases = [
    ["corrupt manifest", (ws) => { chmodSync(join(ws, "dyl-workspace.json"), 0o600); writeFileSync(join(ws, "dyl-workspace.json"), "{"); }],
    ["tampered pack", (ws) => { const p = join(ws, `${PACK}/dyl-shot-plan/SKILL.md`); chmodSync(p, 0o600); writeFileSync(p, "changed"); }],
    ["linked film folder", (ws, dir) => symlinkSync(dir, join(ws, "films", `${"1".repeat(8)}-${"1".repeat(4)}-${"1".repeat(4)}-${"1".repeat(4)}-${"1".repeat(12)}`))],
  ];
  for (const [name, corrupt] of cases) {
    let filmId;
    const { ws, dir, port, code, stop } = await start((w) => (filmId = createFilm(w, { title: CANARY, brief: Buffer.from(CANARY) }).id));
    try {
      corrupt(ws, dir);
      for (const r of [await call(port, { path: "/v1/workspace", code }), await call(port, { path: `/v1/films/${filmId}`, code }), await create(port, code, { title: "New", brief: "b" })]) {
        assert.equal(r.status, 409, name);
        assert.equal(r.json.error, "workspace-invalid", name);
        assert.ok(!r.text.includes(CANARY) && !r.text.includes(ws), `${name}: no story text or path`);
      }
      // nothing was created: only the original film and, in one case, the planted link remain
      assert.deepEqual(readdirSync(join(ws, "films")).filter((n) => n !== filmId && !n.startsWith("11111111")), [], name);
    } finally {
      await stop();
    }
  }
});

test("each start has its own connection code; an old one is refused", async () => {
  const a = await start();
  const b = await start();
  try {
    assert.notEqual(a.code, b.code);
    assert.match(a.code, /^[a-zA-Z0-9]{5}(-[a-zA-Z0-9]{5}){3}$/);
    assert.equal((await call(b.port, { path: "/v1/workspace", code: a.code })).status, 401);
    assert.equal((await call(b.port, { path: "/v1/workspace", code: b.code })).status, 200);
    assert.notEqual(newConnectionCode(), newConnectionCode());
  } finally {
    await a.stop();
    await b.stop();
  }
});

test("only loopback web origins are accepted as configuration", () => {
  for (const ok of ["http://localhost:3000", "http://127.0.0.1:3293", "https://localhost:8443"]) assert.equal(validOrigin(ok), true, ok);
  for (const bad of ["http://example.com", "http://localhost:3000/", "http://user@localhost:3000", "file:///tmp", "http://192.168.1.2:3000", "*"]) assert.equal(validOrigin(bad), false, bad);
});

test("the command line rejects invalid setup and reports an installed Lemo library without enabling it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "film-companion-cli-"));
  try {
    const cli = "scripts/film-companion.mjs";
    assert.equal(spawnSync(process.execPath, [cli, join(dir, "missing")], { encoding: "utf8" }).status, 1);
    const ws = join(dir, "ws");
    initWorkspace(ws);
    symlinkSync(ws, join(dir, "link"));
    assert.equal(spawnSync(process.execPath, [cli, join(dir, "link")], { encoding: "utf8" }).status, 1, "a linked workspace folder is refused");
    assert.equal(spawnSync(process.execPath, [cli, ws, "--origin", "http://example.com"], { encoding: "utf8" }).status, 2);
    assert.equal(spawnSync(process.execPath, [cli, ws, "--port", "80"], { encoding: "utf8" }).status, 2);
    const library = join(dir, "lemo-opuscar");
    mkdirSync(join(library, "plugin", "skills", "lemo-opuscar"), { recursive: true });
    mkdirSync(join(library, "styles", "paper"), { recursive: true });
    for (const file of ["AGENTS.md", "TECHNIQUE.md", "DIRECTOR.md", "plugin/skills/lemo-opuscar/SKILL.md"]) {
      writeFileSync(join(library, file), "# Test library\n");
    }
    writeFileSync(join(library, "styles", "paper", "style.json"), '{"en":"Paper"}');
    const port = await freePort();
    const child = spawn(process.execPath, [cli, ws, "--port", String(port), "--origin", ORIGIN, "--no-auto-providers", "--studio-lib", library], {
      env: { ...process.env, HOME: dir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    const code = await new Promise((resolve, reject) => {
      child.stderr.on("data", (c) => {
        err += c;
        const m = /Connection code[^:]*: (\S+)/.exec(err);
        if (m) resolve(m[1]);
      });
      child.on("exit", () => reject(new Error(err)));
    });
    const r = await call(port, { path: "/v1/workspace", code });
    assert.equal(r.status, 200);
    const identity = await call(port, { path: "/v1/film-companion" });
    assert.deepEqual(identity.json.studio, { lemoInstalled: true, claudeReady: false });
    assert.deepEqual(identity.json.jobs, [], "an installed library without Claude does not enable jobs");
    assert.ok(!identity.text.includes(library));
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.kill("SIGTERM");
    await new Promise((r2) => child.on("exit", r2));
    assert.equal(err.split(code).length - 1, 1, "the code is printed once");
    assert.equal(out, "", "nothing on stdout");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("storage only (no chat): a plan typed by hand is saved over the guarded route, replayed, and never adopted by itself", async () => {
  const s = seedWorkspace(mkdtempSync(join(tmpdir(), "film-companion-")));
  const plans = createMaterialsStore({ workspace: s.ws, token: s.locks.plans, chat: null, store: PLANS });
  const port = await freePort();
  const { server, code } = createCompanion({ workspace: s.ws, port, origins: [ORIGIN], plans });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  try {
    assert.equal((await call(port, { path: "/v1/film-companion" })).json.manualShotPlans, true);
    const path = "/v1/shot-plans/manual";
    const ledger = () => readFileSync(join(s.ws, "shot-plans", "ledger.json"));
    const v1 = ledger();
    const req = { operationId: randomUUID(), filmId: s.b, title: "Hand plan", text: "Shot 1 · 4s\nAction: a synthetic door opens.\n", upgradeAcknowledged: true };
    const body = JSON.stringify(req);
    assert.equal((await call(port, { path: "/v1/shot-plans", code })).json.materials.upgradeNeeded, true);
    const { upgradeAcknowledged: _, ...oldUi } = req;
    // guards first: nothing is written on any refusal
    for (const [opts, status] of [[{ host: "evil.test" }, 421], [{ origin: "http://evil.test" }, 403], [{ code: undefined }, 401], [{ code: "wrong" }, 401], [{ method: "GET", body: undefined }, 405], [{ type: "text/plain" }, 415], [{ body: "x".repeat(MAX_BODY_BYTES + 1) }, 413], [{ body: "[]" }, 400], [{ body: JSON.stringify({ ...req, path: "/etc/passwd" }) }, 400], [{ body: JSON.stringify({ ...req, text: "  " }) }, 409], [{ body: JSON.stringify(oldUi) }, 409], [{ body: JSON.stringify({ ...req, upgradeAcknowledged: false }) }, 409], [{ body: JSON.stringify({ ...req, upgradeAcknowledged: "true" }) }, 400], [{ body: JSON.stringify({ ...req, upgradeAcknowledged: [true] }) }, 400]]) {
      const r = await call(port, { method: "POST", path, code, body, ...opts });
      assert.equal(r.status, status, JSON.stringify(opts).slice(0, 60));
      assert.deepEqual(ledger(), v1);
    }
    const refused = await call(port, { method: "POST", path, code, body: JSON.stringify(oldUi) });
    assert.deepEqual([refused.json.error, typeof refused.json.message], ["upgrade-required", "string"]);
    const r = await call(port, { method: "POST", path, code, body });
    assert.equal(r.status, 200);
    assert.equal((await call(port, { path: "/v1/shot-plans", code })).json.materials.upgradeNeeded, false);
    // version 2: a body without the agreement (an app from before it) saves
    assert.equal((await call(port, { method: "POST", path, code, body: JSON.stringify({ ...oldUi, operationId: randomUUID(), text: "Shot 1\nAction: another.\n" }) })).status, 200);
    assert.deepEqual([r.json.operation.kind, r.json.operation.outcome.material, r.json.operation.outcome.adoption, r.json.operation.replayed], ["manual", "created", null, false]);
    const again = await call(port, { method: "POST", path, code, body });
    assert.equal(again.json.operation.replayed, true);
    assert.equal((await call(port, { method: "POST", path, code, body: JSON.stringify({ ...req, text: "other" }) })).json.error, "operation-conflict");
    const summary = (await call(port, { path: "/v1/shot-plans", code })).json.materials;
    const hand = summary.materials.find((m) => m.id === r.json.operation.outcome.materialId);
    assert.deepEqual(hand.revisions[0].source, { kind: "manual", filmId: s.b });
    assert.equal(summary.adoptions[s.b], undefined, "saving never chooses it for the film");
    assert.equal((await call(port, { path: `/v1/shot-plan-operations/${req.operationId}`, code })).json.operation.outcome.materialId, hand.id);
    // the script store has no such route
    assert.equal((await call(port, { method: "POST", path: "/v1/script-materials/manual", code, body })).status, 404);
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("storage only (no chat): saved shot plans are offered, read and adopted; asking the agent for one stays refused", async () => {
  const s = seedWorkspace(mkdtempSync(join(tmpdir(), "film-companion-")));
  // fresh stores with no chat source at all, as `pnpm film companion` builds them when no provider is signed in
  const materials = createMaterialsStore({ workspace: s.ws, token: s.locks.scripts, chat: null });
  const plans = createMaterialsStore({ workspace: s.ws, token: s.locks.plans, chat: null, store: PLANS });
  const drafts = createDraftStore({ workspace: s.ws, plans, scripts: materials });
  const port = await freePort();
  const { server, code } = createCompanion({ workspace: s.ws, port, origins: [ORIGIN], materials, plans, drafts });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  try {
    const caps = (await call(port, { path: "/v1/film-companion" })).json;
    assert.deepEqual([caps.chat, caps.shotPlans, caps.scriptContext, caps.sceneTask, caps.shotPlanStore, caps.productionDrafts], [false, false, false, false, true, true]);
    const summary = (await call(port, { path: "/v1/shot-plans", code })).json.materials;
    assert.equal(summary.adoptions[s.a].materialId, s.plan.materialId);
    const text = await call(port, { path: `/v1/shot-plans/${s.plan.materialId}/revisions/1`, code });
    assert.match(text.json.text, /^Shot 1 · 6s/);
    const adopt = await call(port, { method: "POST", path: `/v1/films/${s.b}/shot-plan`, code, body: JSON.stringify({ materialId: s.plan.materialId, revision: 1, expectedAdoption: null, operationId: randomUUID() }) });
    assert.equal(adopt.status, 200);
    assert.equal((await call(port, { path: "/v1/shot-plans", code })).json.materials.adoptions[s.b].revision, 1);
    assert.equal((await call(port, { path: `/v1/films/${s.b}/outputs`, code })).status, 200);
    // AI entry points stay behind chat
    const before = readdirSync(join(s.ws, "shot-plans", "revisions")).length;
    assert.equal((await call(port, { method: "POST", path: `/v1/films/${s.a}/chats`, code, body: "{}" })).json.error, "chat-unavailable");
    const ask = await call(port, { method: "POST", path: `/v1/chats/${"c".repeat(24)}/turns/1/plan-preview`, code, body: JSON.stringify({ destination: { kind: "new", title: "x" }, adopt: false, expectedAdoption: null }) });
    assert.equal(ask.json.error, "source-unavailable");
    assert.equal(readdirSync(join(s.ws, "shot-plans", "revisions")).length, before);
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(s.dir, { recursive: true, force: true });
  }
});
