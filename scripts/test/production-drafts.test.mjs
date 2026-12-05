// Tests for scripts/lib/production-drafts.mjs (issue #102) and its companion route. Synthetic content only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import * as nodeFs from "node:fs";
import { mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCompanion } from "../lib/film-companion.mjs";
import { FILM_FILE, WORKSPACE_FILE, inspectWorkspace } from "../lib/film-project.mjs";
import { createMaterialsStore, PLANS, SCRIPTS } from "../lib/script-materials.mjs";
import { createDraftStore, draftFileName } from "../lib/production-drafts.mjs";
import { seedWorkspace } from "./resource-fixtures.mjs";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const hex = (s) => createHash("sha256").update(s).digest("hex");
const slot = (seed, mediaType = "audio/wav", byteLength = 1234) => ({ name: `synthetic-${seed}.bin`, byteLength, sha256: hex(seed), mediaType });
const DRAFT = Object.freeze({
  aspect: "9:16",
  captions: false,
  look: { style: "ink-and-wash", palette: "sea-glass" },
  lanes: { narration: { muted: true, gain: 0.5 }, music: { muted: false, gain: 1.2 }, cues: { muted: false, gain: 0 } },
  shots: { 1: { duration: 3.5, caption: "Synthetic caption", setting: "water", fit: true, narration: slot("n1") }, 4: { visual: slot("v4", "image/png", 99) } },
  music: slot("m", null),
});
// every file of the workspace (path → sha256 or link target), locks excluded
const tree = (d) => {
  const out = {};
  const walk = (x, rel) => {
    for (const e of readdirSync(x, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (r.endsWith(".lock")) continue;
      if (e.isSymbolicLink()) out[r] = `link:${nodeFs.readlinkSync(join(x, e.name))}`;
      else if (e.isDirectory()) walk(join(x, e.name), r);
      else out[r] = hex(readFileSync(join(x, e.name)));
    }
  };
  walk(d, "");
  return out;
};
const refusal = (fn, category) => {
  try {
    fn();
  } catch (e) {
    assert.equal(e.category, category, e.message);
    return e;
  }
  assert.fail(`expected ${category}`);
};

function setup(fs) {
  const s = seedWorkspace(mkdtempSync(join(tmpdir(), "production-drafts-")));
  const script = (({ materialId, revision, sha256 }) => ({ materialId, revision, sha256 }))(s.scripts.selectedScript(s.a));
  const workspaceId = inspectWorkspace(s.ws).workspace.id;
  const drafts = createDraftStore({ workspace: s.ws, plans: s.plans, scripts: s.scripts, ...(fs ? { fs } : {}) });
  const ids = (plan = s.plan, sc = script) => [s.a, plan.materialId, plan.revision, sc?.materialId ?? null, sc?.revision ?? 0];
  const body = (over = {}) => ({ operationId: randomUUID(), expected: null, identity: { workspaceId, plan: s.plan, script }, draft: structuredClone(DRAFT), ...over });
  const file = join(s.ws, "films", s.a, "shots", draftFileName(s.plan, script));
  return { ...s, script, workspaceId, drafts, ids, body, file };
}

test("save then read returns exactly the values and slots; only the one sidecar is added", () => {
  const s = setup();
  const before = tree(s.ws);
  assert.equal(s.drafts.get(...s.ids()).state, "absent");
  const b = s.body();
  const r = s.drafts.save(...s.ids(), b);
  assert.deepEqual([r.revision, r.replayed], [1, false]);
  const g = s.drafts.get(...s.ids());
  assert.equal(g.state, "ok");
  assert.deepEqual(g.saved.draft, DRAFT);
  assert.deepEqual(g.identity, { workspaceId: s.workspaceId, filmId: s.a, plan: s.plan, script: s.script, planSourceScript: s.script, shotCount: 4 });
  assert.deepEqual(g.operations, [{ operationId: b.operationId, revision: 1 }]);
  const after = tree(s.ws);
  const added = Object.keys(after).filter((k) => !(k in before));
  assert.deepEqual(added, [`films/${s.a}/shots/${draftFileName(s.plan, s.script)}`]);
  for (const k of Object.keys(before)) assert.equal(after[k], before[k], k);
  // no media bytes: the file is small JSON holding slot metadata only
  assert.ok(readFileSync(s.file).length < 4096);
});

test("the same request replays without writing; a reused operation id with another request is refused", () => {
  const s = setup();
  const b = s.body();
  s.drafts.save(...s.ids(), b);
  const bytes = readFileSync(s.file);
  const again = s.drafts.save(...s.ids(), structuredClone(b));
  assert.deepEqual([again.revision, again.current, again.replayed], [1, 1, true]);
  assert.ok(readFileSync(s.file).equals(bytes));
  refusal(() => s.drafts.save(...s.ids(), { ...b, draft: { ...b.draft, captions: true } }), "operation-conflict");
  assert.ok(readFileSync(s.file).equals(bytes));
});

test("conditional saves: stale expectations are refused, never rebased; a lost answer after a newer save replays as superseded", () => {
  const s = setup();
  const a = s.body();
  s.drafts.save(...s.ids(), a);
  const cur = s.drafts.get(...s.ids()).saved;
  const bytes = readFileSync(s.file);
  const e = refusal(() => s.drafts.save(...s.ids(), s.body()), "stale");
  assert.deepEqual(e.current, { revision: 1, sha256: cur.sha256 });
  refusal(() => s.drafts.save(...s.ids(), s.body({ expected: { revision: 1, sha256: "0".repeat(64) } })), "stale");
  refusal(() => s.drafts.save(...s.ids(), s.body({ expected: { revision: 2, sha256: cur.sha256 } })), "stale");
  assert.ok(readFileSync(s.file).equals(bytes));
  // another client saves on top; then the first client's lost request arrives again
  const b = s.body({ expected: { revision: 1, sha256: cur.sha256 }, draft: { ...structuredClone(DRAFT), aspect: "16:9" } });
  assert.equal(s.drafts.save(...s.ids(), b).revision, 2);
  const after = readFileSync(s.file);
  const replay = s.drafts.save(...s.ids(), a);
  assert.deepEqual([replay.revision, replay.current, replay.replayed], [1, 2, true]);
  assert.ok(readFileSync(s.file).equals(after));
  assert.equal(s.drafts.get(...s.ids()).saved.draft.aspect, "16:9");
});

test("malformed drafts, unknown shots and scalar coercions are refused without a write", () => {
  const s = setup();
  const before = tree(s.ws);
  const bad = [
    { shots: { 5: { duration: 2 } } },
    { shots: { 0: { duration: 2 } } },
    { shots: { "01": { duration: 2 } } },
    { shots: { 1: {} } },
    { shots: { 1: { duration: "3.5" } } },
    { shots: { 1: { duration: 3.55 } } },
    { shots: { 1: { duration: 16 } } },
    { shots: { 1: { fit: false } } },
    { shots: { 1: { setting: "space" } } },
    { shots: { 1: { caption: "x".repeat(1001) } } },
    { shots: { 1: { narration: { ...slot("x"), sha256: "A".repeat(64) } } } },
    { shots: { 1: { narration: slot("x", "audio/wav", 50 * 1024 * 1024 + 1) } } },
    { shots: { 1: { visual: { ...slot("x"), extra: 1 } } } },
    { shots: { 1: { surprise: 1 } } },
    { captions: "true" },
    { aspect: "4:3" },
    { look: { style: "cel-cartoon", palette: "neon" } },
    { lanes: { ...DRAFT.lanes, music: { muted: false, gain: "1" } } },
    { lanes: { ...DRAFT.lanes, cues: { muted: false, gain: 1.6 } } },
    { music: { ...slot("m"), mediaType: "Audio/WAV" } },
  ];
  for (const over of bad) refusal(() => s.drafts.save(...s.ids(), s.body({ draft: { ...structuredClone(DRAFT), ...over } })), "draft-invalid");
  refusal(() => s.drafts.save(...s.ids(), s.body({ draft: { ...structuredClone(DRAFT), playbackTime: 3 } })), "draft-invalid");
  refusal(() => s.drafts.save(...s.ids(), { ...s.body(), extra: true }), "bad-request");
  refusal(() => s.drafts.save(...s.ids(), s.body({ operationId: "not-a-uuid" })), "bad-request");
  refusal(() => s.drafts.save(...s.ids(), s.body({ expected: { revision: "1", sha256: "0".repeat(64) } })), "bad-request");
  assert.deepEqual(tree(s.ws), before);
});

test("non-string ids, hashes and expectations are refused, never coerced, with zero writes", () => {
  const s = setup();
  const before = tree(s.ws);
  const id = randomUUID();
  const bad = [
    { operationId: [id] },
    { operationId: { id } },
    { operationId: 1 },
    { expected: { revision: 1, sha256: ["0".repeat(64)] } },
    { identity: { workspaceId: [s.workspaceId], plan: s.plan, script: s.script } },
    { identity: { workspaceId: s.workspaceId, plan: { ...s.plan, materialId: [s.plan.materialId] }, script: s.script } },
    { identity: { workspaceId: s.workspaceId, plan: { ...s.plan, sha256: [s.plan.sha256] }, script: s.script } },
    { identity: { workspaceId: s.workspaceId, plan: s.plan, script: { ...s.script, materialId: [s.script.materialId] } } },
  ];
  for (const over of bad) refusal(() => s.drafts.save(...s.ids(), s.body(over)), "bad-request");
  refusal(() => s.drafts.get([s.a], s.plan.materialId, 1, null, 0), "bad-request");
  refusal(() => s.drafts.get(s.a, [s.plan.materialId], 1, null, 0), "bad-request");
  refusal(() => s.drafts.get(s.a, s.plan.materialId, 1, [s.script.materialId], 1), "bad-request");
  assert.deepEqual(tree(s.ws), before);
});

test("stored metadata with non-string ids or hashes reads as corrupt and is never rewritten", () => {
  const s = setup();
  s.drafts.save(...s.ids(), s.body());
  const f = JSON.parse(readFileSync(s.file, "utf8"));
  const damaged = [
    { ...f, operations: [{ ...f.operations[0], operationId: [f.operations[0].operationId] }] },
    { ...f, operations: [{ ...f.operations[0], requestSha256: [f.operations[0].requestSha256] }] },
    { ...f, operations: [7] },
    { ...f, draftSha256: [f.draftSha256] },
    { ...f, workspaceId: [f.workspaceId] },
    { ...f, filmId: { id: f.filmId } },
    { ...f, plan: { ...f.plan, sha256: [f.plan.sha256] } },
    { ...f, script: { ...f.script, materialId: [f.script.materialId] } },
  ];
  for (const d of damaged) {
    const text = JSON.stringify(d);
    writeFileSync(s.file, text);
    const g = s.drafts.get(...s.ids());
    assert.deepEqual([g.state, g.saved, g.operations], ["corrupt", null, []], text.slice(0, 80));
    refusal(() => s.drafts.save(...s.ids(), s.body({ expected: { revision: 1, sha256: f.draftSha256 } })), "draft-corrupt");
    refusal(() => s.drafts.save(...s.ids(), s.body({ operationId: f.operations[0].operationId })), "draft-corrupt");
    assert.equal(readFileSync(s.file, "utf8"), text);
  }
});

test("identities come from the stores: unknown, stale or mismatched plans and scripts are refused without a write", () => {
  const s = setup();
  const before = tree(s.ws);
  refusal(() => s.drafts.get(s.a, s.plan.materialId, 9, s.script.materialId, s.script.revision), "plan-unknown");
  refusal(() => s.drafts.get(s.a, randomUUID(), 1, null, 0), "plan-unknown");
  refusal(() => s.drafts.get(s.a, s.plan.materialId, 1, randomUUID(), 1), "script-unknown");
  refusal(() => s.drafts.get(randomUUID(), s.plan.materialId, 1, null, 0), "film-not-found");
  // the film selects a script, so a draft "without a script" is not its current identity
  refusal(() => s.drafts.save(...s.ids(s.plan, null), s.body({ identity: { workspaceId: s.workspaceId, plan: s.plan, script: null } })), "script-changed");
  // film B uses no plan
  refusal(() => s.drafts.save(s.b, s.plan.materialId, 1, s.script.materialId, s.script.revision, s.body()), "plan-changed");
  refusal(() => s.drafts.save(...s.ids(), s.body({ identity: { workspaceId: s.workspaceId, plan: { ...s.plan, sha256: "0".repeat(64) }, script: s.script } })), "identity-mismatch");
  refusal(() => s.drafts.save(...s.ids(), s.body({ identity: { workspaceId: s.workspaceId, plan: s.plan, script: { ...s.script, sha256: "0".repeat(64) } } })), "identity-mismatch");
  refusal(() => s.drafts.save(...s.ids(), s.body({ identity: { workspaceId: randomUUID(), plan: s.plan, script: s.script } })), "identity-mismatch");
  refusal(() => s.drafts.get(s.a, s.plan.materialId, 1, null, 1), "bad-request");
  assert.deepEqual(tree(s.ws), before);
});

test("a new plan revision or another selected script starts empty; the earlier draft's bytes stay readable and untouched", () => {
  const s = setup();
  s.drafts.save(...s.ids(), s.body());
  const bytes = readFileSync(s.file);
  // the film now selects no script: the old draft is not applied, a new one is separate
  s.scripts.undo(s.scripts.summary().adoptions[s.a].operationId, { operationId: randomUUID() });
  const none = s.drafts.get(...s.ids(s.plan, null));
  assert.deepEqual([none.state, none.others, none.identity.script, none.identity.planSourceScript], ["absent", 1, null, s.script]);
  s.drafts.save(...s.ids(s.plan, null), s.body({ identity: { workspaceId: s.workspaceId, plan: s.plan, script: null } }));
  assert.ok(readFileSync(s.file).equals(bytes));
  assert.equal(s.drafts.get(...s.ids()).state, "ok");
  // the old identity can still be read, but no longer saved
  refusal(() => s.drafts.save(...s.ids(), s.body({ expected: { revision: 1, sha256: s.drafts.get(...s.ids()).saved.sha256 } })), "script-changed");
  assert.ok(readFileSync(s.file).equals(bytes));
});

test("a new plan revision starts without the old positional overrides; the old draft stays", () => {
  const s = setup();
  s.drafts.save(...s.ids(), s.body());
  const bytes = readFileSync(s.file);
  s.reply.text = "Shot 1 · 4s\nAction: a different synthetic first shot.\n\nShot 2 · 4s\nAction: a second.\n";
  const pa = s.plans.summary().adoptions[s.a];
  const pp = s.plans.preview("c".repeat(24), 2, { destination: { kind: "revise", materialId: s.plan.materialId, expectedLatest: 1 }, adopt: true, expectedAdoption: pa });
  s.plans.commit({ candidateId: pp.candidateId, operationId: randomUUID() });
  const rev2 = s.plans.summary().materials[0].revisions[1];
  const plan2 = { materialId: s.plan.materialId, revision: 2, sha256: rev2.sha256 };
  const g = s.drafts.get(...s.ids(plan2));
  assert.deepEqual([g.state, g.saved, g.others, g.identity.shotCount], ["absent", null, 1, 2]);
  // the old draft's shot 4 does not exist in the new plan: it is never mapped onto it
  refusal(() => s.drafts.save(...s.ids(plan2), s.body({ identity: { workspaceId: s.workspaceId, plan: plan2, script: s.script } })), "draft-invalid");
  refusal(() => s.drafts.save(...s.ids(), s.body({ expected: { revision: 1, sha256: s.drafts.get(...s.ids()).saved.sha256 } })), "plan-changed");
  assert.ok(readFileSync(s.file).equals(bytes));
  assert.equal(s.drafts.get(...s.ids()).state, "ok");
});

test("links, damaged, unsupported and foreign files are reported and never rewritten", () => {
  const s = setup();
  const outside = join(s.dir, "outside.json");
  writeFileSync(outside, "{}");
  symlinkSync(outside, s.file);
  assert.equal(s.drafts.get(...s.ids()).state, "foreign");
  refusal(() => s.drafts.save(...s.ids(), s.body()), "draft-foreign");
  assert.equal(readFileSync(outside, "utf8"), "{}");
  nodeFs.rmSync(s.file);
  const cases = [
    ["not json", "corrupt"],
    [JSON.stringify({ format: "something-else" }), "foreign"],
    [JSON.stringify({ format: "dyl-production-draft", version: 2 }), "unsupported"],
    [JSON.stringify({ format: "dyl-production-draft", version: 1 }), "corrupt"],
  ];
  for (const [content, state] of cases) {
    writeFileSync(s.file, content);
    assert.equal(s.drafts.get(...s.ids()).state, state, content);
    refusal(() => s.drafts.save(...s.ids(), s.body()), `draft-${state}`);
    assert.equal(readFileSync(s.file, "utf8"), content);
  }
  // a valid file of another workspace, copied in
  nodeFs.rmSync(s.file);
  s.drafts.save(...s.ids(), s.body());
  const f = JSON.parse(readFileSync(s.file, "utf8"));
  const copied = JSON.stringify({ ...f, workspaceId: randomUUID() });
  writeFileSync(s.file, copied);
  assert.equal(s.drafts.get(...s.ids()).state, "foreign");
  refusal(() => s.drafts.save(...s.ids(), s.body({ expected: { revision: 1, sha256: f.draftSha256 } })), "draft-foreign");
  assert.equal(readFileSync(s.file, "utf8"), copied);
});

test("a failure before publication keeps the saved draft; after publication it is reported and replays", () => {
  let mode = null;
  const fs = {
    ...nodeFs,
    renameSync: (...a) => (mode === "rename" ? (() => { throw Object.assign(new Error("EIO"), { code: "EIO" }); })() : nodeFs.renameSync(...a)),
    fsyncSync: (fd) => (mode === "fsync" && nodeFs.fstatSync(fd).isDirectory() ? (() => { throw Object.assign(new Error("EIO"), { code: "EIO" }); })() : nodeFs.fsyncSync(fd)),
  };
  const s = setup(fs);
  s.drafts.save(...s.ids(), s.body());
  const saved = s.drafts.get(...s.ids()).saved;
  const bytes = readFileSync(s.file);
  mode = "rename";
  refusal(() => s.drafts.save(...s.ids(), s.body({ expected: { revision: 1, sha256: saved.sha256 }, draft: { ...structuredClone(DRAFT), captions: true } })), "write-failed");
  assert.ok(readFileSync(s.file).equals(bytes));
  assert.deepEqual(readdirSync(join(s.ws, "films", s.a, "shots")), [draftFileName(s.plan, s.script)]);
  mode = "fsync";
  const b = s.body({ expected: { revision: 1, sha256: saved.sha256 }, draft: { ...structuredClone(DRAFT), captions: true } });
  const e = refusal(() => s.drafts.save(...s.ids(), b), "durability-unknown");
  assert.equal(e.operationId, b.operationId);
  mode = null;
  const g = s.drafts.get(...s.ids());
  assert.ok(g.operations.some((o) => o.operationId === b.operationId && o.revision === 2));
  assert.deepEqual([s.drafts.save(...s.ids(), b).replayed, g.saved.draft.captions], [true, true]);
});

test("another process without the shot-plans lock cannot save, even when this one is idle", () => {
  const s = setup();
  s.drafts.save(...s.ids(), s.body());
  const bytes = readFileSync(s.file);
  const g = s.drafts.get(...s.ids());
  // a real second process: it tries to take the lock, then tries a save
  const child = `
    import { acquireLock, createMaterialsStore, PLANS } from ${JSON.stringify(join(REPO, "scripts/lib/script-materials.mjs"))};
    import { createDraftStore } from ${JSON.stringify(join(REPO, "scripts/lib/production-drafts.mjs"))};
    const [ws, film, body] = [process.argv[1], process.argv[2], JSON.parse(process.argv[3])];
    const lock = acquireLock(ws, { store: PLANS });
    const plans = createMaterialsStore({ workspace: ws, token: lock.token ?? null, store: PLANS });
    const scripts = createMaterialsStore({ workspace: ws, token: null });
    const drafts = createDraftStore({ workspace: ws, plans, scripts });
    let out;
    try { out = drafts.save(film, body.identity.plan.materialId, body.identity.plan.revision, body.identity.script.materialId, body.identity.script.revision, body); } catch (e) { out = { error: e.category }; }
    console.log(JSON.stringify({ held: lock.held ?? null, out }));
  `;
  const b = s.body({ expected: { revision: 1, sha256: g.saved.sha256 }, draft: { ...structuredClone(DRAFT), captions: true } });
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", child, s.ws, s.a, JSON.stringify(b)], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { held: "present", out: { error: "read-only" } });
  assert.ok(readFileSync(s.file).equals(bytes));
});

test("read-only here: replay still answers, new saves are refused", () => {
  const s = setup();
  const b = s.body();
  s.drafts.save(...s.ids(), b);
  const ro = createDraftStore({ workspace: s.ws, plans: createMaterialsStore({ workspace: s.ws, token: null, store: PLANS }), scripts: createMaterialsStore({ workspace: s.ws, token: null, store: SCRIPTS }) });
  assert.equal(ro.get(...s.ids()).writable, false);
  assert.equal(ro.save(...s.ids(), b).replayed, true);
  refusal(() => ro.save(...s.ids(), s.body({ expected: { revision: 1, sha256: ro.get(...s.ids()).saved.sha256 } })), "read-only");
});

test("draft storage leaves format-1 workspace and film manifests byte-identical", () => {
  const s = setup();
  const manifestPaths = [join(s.ws, WORKSPACE_FILE), join(s.ws, "films", s.a, FILM_FILE)];
  const before = manifestPaths.map((path) => readFileSync(path));
  assert.deepEqual(before.map((bytes) => JSON.parse(bytes).version), [1, 1]);

  s.drafts.save(...s.ids(), s.body());

  assert.deepEqual(manifestPaths.map((path) => readFileSync(path)), before);
  const { ok, problems, warnings } = inspectWorkspace(s.ws);
  assert.deepEqual([ok, problems, warnings], [true, [], []]);
});

// ---- route --------------------------------------------------------------------------------------------------------

const ORIGIN = "http://127.0.0.1:3000";
const call = (port, { method = "GET", path, body, code }) =>
  new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
    const req = request({ host: "127.0.0.1", port, method, path, headers: { host: `127.0.0.1:${port}`, origin: ORIGIN, ...(code ? { authorization: `Bearer ${code}` } : {}), ...(data !== undefined ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) } }, (res) => {
      let raw = "";
      res.on("data", (c) => (raw += c));
      res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(raw) }));
    });
    req.on("error", reject);
    if (data !== undefined) req.write(data);
    req.end();
  });

test("route: capability, read, conditional save and byte-identical resend", async () => {
  const s = setup();
  const listen = (drafts) => new Promise((res) => {
    const { server, code } = createCompanion({ workspace: s.ws, port: 0, origins: [ORIGIN], materials: s.scripts, plans: s.plans, drafts });
    server.listen(0, "127.0.0.1", () => res({ server, code, port: server.address().port }));
  });
  // createCompanion checks the Host header against its port: start on a fixed free port instead
  const probe = await listen(null);
  const port = probe.port;
  probe.server.close();
  const { server, code } = createCompanion({ workspace: s.ws, port, origins: [ORIGIN], materials: s.scripts, plans: s.plans, drafts: s.drafts });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  try {
    assert.equal((await call(port, { path: "/v1/film-companion" })).json.productionDrafts, true);
    const path = `/v1/films/${s.a}/production-drafts/${s.plan.materialId}/1/${s.script.materialId}/${s.script.revision}`;
    assert.equal((await call(port, { path })).status, 401);
    assert.equal((await call(port, { path, code })).json.draft.state, "absent");
    assert.equal((await call(port, { path: `/v1/films/${s.a}/production-drafts/${s.plan.materialId}/1/none/1`, code })).status, 404);
    assert.equal((await call(port, { path: `/v1/films/${s.a}/production-drafts/${s.plan.materialId}/1/../x`, code })).status, 404);
    const text = JSON.stringify(s.body());
    const first = await call(port, { method: "POST", path, body: text, code });
    assert.deepEqual([first.status, first.json.saved.revision, first.json.saved.replayed], [200, 1, false]);
    const again = await call(port, { method: "POST", path, body: text, code });
    assert.deepEqual([again.json.saved.revision, again.json.saved.replayed], [1, true]);
    const stale = await call(port, { method: "POST", path, body: s.body(), code });
    assert.deepEqual([stale.status, stale.json.error, stale.json.current.revision], [409, "stale", 1]);
    const invalid = await call(port, { method: "POST", path, body: s.body({ draft: { ...structuredClone(DRAFT), shots: { 9: { duration: 2 } } } }), code });
    assert.equal(invalid.json.error, "draft-invalid");
    assert.ok(invalid.json.problems.length > 0);
    for (const over of [{ operationId: [randomUUID()] }, { operationId: { a: 1 } }, { expected: { revision: 1, sha256: [first.json.saved.revision] } }, { identity: { workspaceId: [s.workspaceId], plan: s.plan, script: s.script } }]) {
      const r = await call(port, { method: "POST", path, body: s.body(over), code });
      assert.deepEqual([r.status, r.json.error], [400, "bad-request"], JSON.stringify(over));
    }
    assert.equal((await call(port, { path, code })).json.draft.saved.revision, 1);
    const big = await call(port, { method: "POST", path, body: JSON.stringify({ pad: "x".repeat(300 * 1024) }), code });
    assert.equal(big.status, 413);
  } finally {
    server.close();
  }
  // a companion without the store says so and answers nothing else
  const old = createCompanion({ workspace: s.ws, port, origins: [ORIGIN] });
  await new Promise((r) => old.server.listen(port, "127.0.0.1", r));
  try {
    assert.equal((await call(port, { path: "/v1/film-companion" })).json.productionDrafts, false);
  } finally {
    old.server.close();
  }
});
