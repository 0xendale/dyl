// Issue #93 (slice 1): the film-resources store, the strict rig-kit format and the companion routes. Real stores on
// temporary workspaces; the plan and script are seeded through the real script/plan stores with a stub reply source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import * as nodeFs from "node:fs";
import { mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync, mkdirSync, rmSync, chmodSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, initWorkspace, inspectWorkspace } from "../lib/film-project.mjs";
import { acquireLock, createMaterialsStore, PLANS, SCRIPTS } from "../lib/script-materials.mjs";
import { BUILTIN_KIT, createResourceStore, inspectResources, RESOURCES } from "../lib/film-resources.mjs";
import { createCompanion } from "../lib/film-companion.mjs";
import { seedWorkspace } from "./resource-fixtures.mjs";
import { canonicalJson, kitProblems, LIMITS, svgProblems } from "../../apps/web/src/lib/rig-kit.mjs";

const KIT = JSON.parse(readFileSync(BUILTIN_KIT.path, "utf8"));
const clone = (v) => structuredClone(v);
const tree = (d, skip = () => false) => {
  const out = {};
  const walk = (x, rel) => {
    for (const e of readdirSync(x, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (skip(r)) continue;
      if (e.isSymbolicLink()) out[r] = `link:${nodeFs.readlinkSync(join(x, e.name))}`;
      else if (e.isDirectory()) walk(join(x, e.name), r);
      else out[r] = createHash("sha256").update(readFileSync(join(x, e.name))).digest("hex");
    }
  };
  walk(d, "");
  return out;
};
const notResources = (r) => r.startsWith("film-resources");

const opened = (ws) => {
  const lock = acquireLock(ws, { store: RESOURCES, inspect: inspectResources });
  return { token: lock.token, store: createResourceStore({ workspace: ws, token: lock.token }) };
};
const publishKit = (store, kit = null) => {
  const p = kit ? store.previewUpload({ kit }) : store.previewBuiltinKit({});
  return { preview: p, op: store.commit({ candidateId: p.candidateId, operationId: randomUUID() }) };
};
const sceneOf = (store, key) => store.summary().items.find((i) => i.key === key);
const refusal = (fn, category) => assert.throws(fn, (e) => e.category === category, `expected ${category}`);

// ---- strict SVG subset -------------------------------------------------------------------------------------------

const OK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="10" height="10"><defs><radialGradient id="g"><stop offset="0" stop-color="#fff"/></radialGradient></defs><rect width="10" height="10" fill="url(#g)"/></svg>';
test("the SVG subset accepts the kit's passive shapes and internal paint references", () => {
  assert.deepEqual(svgProblems(OK_SVG), []);
  for (const r of KIT.resources) for (const p of Object.values(r.parts)) assert.deepEqual(svgProblems(p.svg), []);
});
test("the SVG subset refuses active, external, entity and malformed content", () => {
  const wrap = (inner, root = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="10" height="10"') => `<svg ${root}>${inner}</svg>`;
  const bad = {
    script: wrap("<script>alert(1)</script>"),
    event: wrap('<rect width="1" height="1" onload="x()"/>'),
    externalHref: wrap('<image href="http://x/a.png"/>'),
    xlink: wrap('<use xlink:href="#a"/>'),
    foreignObject: wrap("<foreignObject/>"),
    style: wrap('<rect style="fill:red"/>'),
    styleEl: wrap("<style>rect{}</style>"),
    externalUrl: wrap('<rect fill="url(http://x/#a)"/>'),
    missingRef: wrap('<rect fill="url(#nope)"/>'),
    jsUrl: wrap('<rect fill="javascript:x"/>'),
    doctype: '<!DOCTYPE svg [<!ENTITY a "b">]>' + wrap(""),
    entity: wrap('<rect fill="&a;"/>'),
    pi: '<?xml-stylesheet href="x.css"?>' + wrap(""),
    cdata: wrap("<![CDATA[x]]>"),
    text: wrap("hello"),
    unclosed: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" width="1" height="1"><g>',
    twoRoots: wrap("") + wrap(""),
    noNamespace: wrap("", 'viewBox="0 0 10 10" width="10" height="10"'),
    otherNamespace: wrap('<rect xmlns="http://www.w3.org/1999/xhtml"/>'),
    duplicateId: wrap('<g id="a"/><g id="a"/>'),
    octaves: wrap('<filter id="f"><feTurbulence numOctaves="9"/></filter>'),
    tooDeep: wrap("<g>".repeat(20) + "</g>".repeat(20)),
    tooMany: wrap('<rect/>'.repeat(LIMITS.svgElements + 1)),
    tooLarge: wrap(`<path d="${"M0 0 ".repeat(14000)}"/>`),
    transformCall: wrap('<g transform="url(#a)"/>'),
  };
  for (const [name, svg] of Object.entries(bad)) assert.notDeepEqual(svgProblems(svg), [], name);
});

test("kit format: the built-in kit is valid; unknown fields, bad motion and broken contact are refused", () => {
  assert.deepEqual(kitProblems(KIT, Buffer.byteLength(canonicalJson(KIT))), []);
  const k1 = clone(KIT);
  k1.extra = 1;
  assert.notDeepEqual(kitProblems(k1, 10), []);
  const k2 = clone(KIT);
  k2.scenes[0].tracks.lean = [[1, 0], [0.5, 1]]; // not increasing
  assert.notDeepEqual(kitProblems(k2, 10), []);
  const k3 = clone(KIT);
  k3.scenes[0].tracks.teleport = [[0, 1]];
  assert.notDeepEqual(kitProblems(k3, 10), []);
  const k4 = clone(KIT);
  k4.scenes[0].tracks.root[0][1] = [1e9, 0];
  assert.notDeepEqual(kitProblems(k4, 10), []);
  const k5 = clone(KIT);
  k5.resources[0].parts.extraPart = clone(k5.resources[0].parts.head); // the biped rig has a closed part list
  assert.notDeepEqual(kitProblems(k5, 10), []);
  assert.notDeepEqual(kitProblems(KIT, LIMITS.kitBytes + 1), []);
});

// ---- store -------------------------------------------------------------------------------------------------------

test("absent store: reading creates nothing; old inspect accepts the workspace with the sidecar", () => {
  const { ws, dir } = seedWorkspace();
  const before = tree(ws);
  const store = createResourceStore({ workspace: ws, token: null });
  assert.equal(inspectResources(ws).state, "absent");
  assert.deepEqual(store.summary().items, []);
  refusal(() => store.revision(randomUUID(), 1), "not-found");
  assert.deepEqual(tree(ws), before);
  const { store: w } = opened(ws);
  publishKit(w);
  assert.equal(inspectWorkspace(ws).ok, true);
  const r = spawnSync(process.execPath, ["scripts/film-project.mjs", "inspect", ws], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  rmSync(dir, { recursive: true, force: true });
});

test("kit preview shows exactly what approval saves; approval publishes every item at once; other files byte-identical", () => {
  const { ws, dir } = seedWorkspace();
  const { store } = opened(ws);
  const before = tree(ws, notResources);
  const p = store.previewBuiltinKit({});
  assert.equal(p.entries.length, 6);
  assert.ok(p.entries.every((e) => e.effect === "created" && e.revision === 1));
  assert.deepEqual(p.kit, KIT);
  assert.equal(store.summary().items.length, 0, "a preview writes nothing");
  const opId = randomUUID();
  const op = store.commit({ candidateId: p.candidateId, operationId: opId });
  assert.equal(op.replayed, false);
  const s = store.summary();
  assert.equal(s.items.length, 6);
  for (const e of p.entries) assert.equal(s.items.find((i) => i.key === e.key).revisions[0].sha256, e.sha256);
  const receive = s.items.find((i) => i.key === "sample-receive-letter").revisions[0];
  assert.deepEqual(receive.pins.map((x) => x.role), ["arm", "character", "setting", "sheet"]);
  assert.deepEqual(receive.source, { kind: "kit-import", kit: BUILTIN_KIT.id, kitSha256: createHash("sha256").update(canonicalJson(KIT)).digest("hex") });
  assert.deepEqual(store.revision(receive.pins[1].itemId, 1), KIT.resources[0]);
  // replay, conflict and re-import
  assert.equal(store.commit({ candidateId: p.candidateId, operationId: opId }).replayed, true);
  refusal(() => store.commit({ candidateId: randomUUID(), operationId: opId }), "operation-conflict");
  const again = publishKit(store);
  assert.ok(again.preview.entries.every((e) => e.effect === "unchanged"));
  assert.equal(store.summary().items.every((i) => i.revisions.length === 1), true);
  assert.deepEqual(tree(ws, notResources), before, "manifests, brief, pack, scripts and plans are unchanged");
  rmSync(dir, { recursive: true, force: true });
});

test("an imported kit of the same format revises by key; refused kits and missing pins write nothing", () => {
  const { ws, dir } = seedWorkspace();
  const { store } = opened(ws);
  publishKit(store);
  const k = clone(KIT);
  k.resources[2].title = "Letter · synthetic sample prop, revised";
  const sha = createHash("sha256").update(canonicalJson(k.resources[2])).digest("hex");
  for (const s of k.scenes) s.cast.sheet.sha256 = sha;
  const up = store.previewUpload({ kit: k });
  assert.deepEqual(up.entries.map((e) => e.effect), ["unchanged", "unchanged", "revised", "unchanged", "revised", "revised"]);
  const before = tree(ws);
  // refused: active SVG, a scene pinning content that is nowhere, a key used by another kind
  const active = clone(KIT);
  active.resources[2].parts.panel.svg = active.resources[2].parts.panel.svg.replace("<svg ", '<svg onload="x()" ');
  refusal(() => store.previewUpload({ kit: active }), "kit-invalid");
  const orphan = { ...clone(KIT), resources: [], scenes: [clone(KIT.scenes[1])] };
  orphan.scenes[0].cast.sheet.sha256 = "0".repeat(64);
  refusal(() => store.previewUpload({ kit: orphan }), "pin-unavailable");
  const clash = clone(KIT);
  clash.scenes[0].key = "odile";
  refusal(() => store.previewUpload({ kit: { ...clash, resources: [] } }), "key-conflict");
  refusal(() => store.previewUpload({ kit: [] }), "bad-request");
  // a stale preview (the library moved on) is refused at approval
  store.commit({ candidateId: up.candidateId, operationId: randomUUID() });
  const after = tree(ws);
  assert.notDeepEqual(after, before);
  const stale = store.previewUpload({ kit: KIT }); // reverts the letter: "revised" against r2
  const k3 = clone(k);
  k3.resources[2].title = "Third";
  const sha3 = createHash("sha256").update(canonicalJson(k3.resources[2])).digest("hex");
  for (const s of k3.scenes) s.cast.sheet.sha256 = sha3;
  publishKit(store, k3);
  const mid = tree(ws);
  refusal(() => store.commit({ candidateId: stale.candidateId, operationId: randomUUID() }), "stale");
  assert.deepEqual(tree(ws), mid);
  // the earlier scene revisions still pin the first letter: nothing moved to the newer one
  const scene = sceneOf(store, "sample-open-letter");
  assert.equal(scene.revisions.length, 3);
  assert.equal(scene.revisions[0].pins.find((x) => x.role === "sheet").revision, 1);
  assert.equal(scene.revisions[2].pins.find((x) => x.role === "sheet").revision, 3);
  rmSync(dir, { recursive: true, force: true });
});

test("binding a shot pins the plan, its script and the scene; stale, plan changes, undo and unbind", () => {
  const { ws, dir, a, b, plan } = seedWorkspace();
  const { store } = opened(ws);
  publishKit(store);
  const scene = sceneOf(store, "sample-receive-letter");
  const req = (extra = {}) => ({ shotNumber: 1, scene: { itemId: scene.id, revision: 1 }, plan, expected: null, operationId: randomUUID(), ...extra });
  refusal(() => store.bind(b, req()), "plan-changed"); // film B uses no plan
  refusal(() => store.bind(a, req({ plan: { ...plan, revision: 2 } })), "plan-changed");
  refusal(() => store.bind(a, req({ plan: { ...plan, sha256: "f".repeat(64) } })), "plan-unavailable");
  refusal(() => store.bind(a, req({ scene: { itemId: sceneOf(store, "odile").id, revision: 1 } })), "not-found");
  refusal(() => store.bind(randomUUID(), req()), "film-not-found");
  const r1 = req();
  const op1 = store.bind(a, r1);
  assert.equal(op1.outcome.to.sha256, scene.revisions[0].sha256);
  assert.equal(op1.outcome.to.script.revision, 1);
  assert.deepEqual(store.bind(a, r1).replayed, true);
  refusal(() => store.bind(a, { ...r1, shotNumber: 2 }), "operation-conflict");
  refusal(() => store.bind(a, req()), "stale"); // expected is still null
  const other = sceneOf(store, "sample-open-letter");
  const op2 = store.bind(a, req({ shotNumber: 2, scene: { itemId: other.id, revision: 1 } }));
  // one shot's edit leaves the other untouched
  const op3 = store.bind(a, req({ shotNumber: 1, scene: null, expected: op1.operationId }));
  assert.equal(store.summary().bindings[a][2].operationId, op2.operationId);
  assert.deepEqual(store.summary().bindings[a][1], { default: true, plan, operationId: op3.operationId });
  refusal(() => store.undo(op1.operationId, { operationId: randomUUID() }), "undo-conflict");
  const u = store.undo(op3.operationId, { operationId: randomUUID() });
  assert.equal(u.outcome.to.itemId, scene.id);
  assert.equal(u.outcome.to.operationId, u.operationId);
  assert.equal(store.summary().bindings[a][1].operationId, u.operationId);
  // a lost answer: the same request again replays; reading the operation tells
  assert.equal(store.operation(op2.operationId).outcome.shotNumber, 2);
  refusal(() => store.operation(randomUUID()), "operation-unknown");
  assert.equal(inspectResources(ws).state, "ok");
  rmSync(dir, { recursive: true, force: true });
});

test("a changed blob makes its revision unavailable and refuses binds to scenes that pin it", () => {
  const { ws, dir, a, plan } = seedWorkspace();
  const { store } = opened(ws);
  publishKit(store);
  const letter = sceneOf(store, "letter").revisions[0];
  const file = join(ws, "film-resources", "blobs", `${letter.sha256}.json`);
  chmodSync(file, 0o600);
  writeFileSync(file, "{}");
  const scene = sceneOf(store, "sample-open-letter");
  assert.equal(sceneOf(store, "letter").revisions[0].available, false);
  refusal(() => store.bind(a, { shotNumber: 1, scene: { itemId: scene.id, revision: 1 }, plan, expected: null, operationId: randomUUID() }), "pin-unavailable");
  refusal(() => store.revision(sceneOf(store, "letter").id, 1), "revision-unavailable");
  rmSync(dir, { recursive: true, force: true });
});

test("write faults before publication keep the accepted ledger; after it they are durability-unknown", () => {
  const { ws, dir, a, plan } = seedWorkspace();
  const { token } = opened(ws);
  const fail = (name, from = 0) => {
    let n = 0;
    return new Proxy(nodeFs, { get: (t, k) => (k === name ? (...x) => (n++ >= from ? (() => { throw Object.assign(new Error("fault"), { code: "EIO" }); })() : t[k](...x)) : t[k]) });
  };
  for (const name of ["linkSync", "writeSync", "fsyncSync", "renameSync"]) {
    const s = createResourceStore({ workspace: ws, token, fs: fail(name) });
    const p = s.previewBuiltinKit({});
    const before = readFileSyncMaybe(join(ws, "film-resources", "ledger.json"));
    assert.throws(() => s.commit({ candidateId: p.candidateId, operationId: randomUUID() }), (e) => e.category === "write-failed", name);
    assert.equal(readFileSyncMaybe(join(ws, "film-resources", "ledger.json")), before, name);
    assert.equal(inspectResources(ws).state, "ok", name);
  }
  // short writes
  const shortFs = new Proxy(nodeFs, { get: (t, k) => (k === "writeSync" ? () => 0 : t[k]) });
  const s1 = createResourceStore({ workspace: ws, token, fs: shortFs });
  refusal(() => s1.commit({ candidateId: s1.previewBuiltinKit({}).candidateId, operationId: randomUUID() }), "write-failed");
  // folder fsync after the rename: published, durability not confirmed; the operation can be read and replayed
  let renamed = false;
  const late = new Proxy(nodeFs, {
    get: (t, k) => (k === "renameSync" ? (...x) => ((renamed = true), t.renameSync(...x)) : k === "openSync" ? (p, f, m) => { if (renamed && f === "r" && p.endsWith("film-resources")) throw Object.assign(new Error("fault"), { code: "EIO" }); return t.openSync(p, f, m); } : t[k]),
  });
  const s2 = createResourceStore({ workspace: ws, token, fs: late });
  const p2 = s2.previewBuiltinKit({});
  const opId = randomUUID();
  assert.throws(() => s2.commit({ candidateId: p2.candidateId, operationId: opId }), (e) => e.category === "durability-unknown" && e.operationId === opId);
  const s3 = createResourceStore({ workspace: ws, token });
  assert.equal(s3.operation(opId).kind, "publish");
  assert.equal(s3.commit({ candidateId: p2.candidateId, operationId: opId }).replayed, true);
  assert.equal(s3.summary().items.length, 6);
  // restart: a new store object (same lock) sees the same state; a bind still works
  const scene = sceneOf(s3, "sample-receive-letter");
  assert.equal(s3.bind(a, { shotNumber: 1, scene: { itemId: scene.id, revision: 1 }, plan, expected: null, operationId: randomUUID() }).replayed, false);
  rmSync(dir, { recursive: true, force: true });
});
const readFileSyncMaybe = (f) => {
  try {
    return readFileSync(f, "utf8");
  } catch {
    return null;
  }
};

test("lock, link, foreign, corrupt and unsupported stores are read-only and never repaired", () => {
  const { ws, dir } = seedWorkspace();
  const { store } = opened(ws);
  publishKit(store);
  // a second companion: read-only
  const second = acquireLock(ws, { store: RESOURCES, inspect: inspectResources });
  assert.equal(second.held, "present");
  const ro = createResourceStore({ workspace: ws, token: null });
  refusal(() => ro.commit({ candidateId: ro.previewBuiltinKit({}).candidateId, operationId: randomUUID() }), "read-only");
  const ledger = join(ws, "film-resources", "ledger.json");
  const good = readFileSync(ledger);
  const cases = [
    ["corrupt", () => writeFileSync(ledger, "{not json")],
    ["unsupported", () => writeFileSync(ledger, JSON.stringify({ ...JSON.parse(good), version: 2 }))],
    ["corrupt", () => writeFileSync(ledger, JSON.stringify({ ...JSON.parse(good), extra: 1 }))],
    ["corrupt", () => { const l = JSON.parse(good); l.items[0].revisions[0].sha256 = "a".repeat(64); writeFileSync(ledger, JSON.stringify(l)); }],
    ["foreign", () => writeFileSync(join(ws, "film-resources", "stray.txt"), "x")],
  ];
  for (const [state, damage] of cases) {
    damage();
    const bytes = tree(join(ws, "film-resources"));
    assert.equal(inspectResources(ws).state, state);
    assert.equal(store.summary().state, state);
    assert.throws(() => store.previewBuiltinKit({}), (e) => e.category.startsWith("store-"));
    assert.deepEqual(tree(join(ws, "film-resources")), bytes, "never repaired");
    rmSync(join(ws, "film-resources", "stray.txt"), { force: true });
    writeFileSync(ledger, good);
  }
  // the store folder as a link
  const ws2 = seedWorkspace().ws;
  mkdirSync(join(dir, "elsewhere"));
  symlinkSync(join(dir, "elsewhere"), join(ws2, "film-resources"));
  assert.equal(inspectResources(ws2).state, "foreign");
  assert.equal(acquireLock(ws2, { store: RESOURCES, inspect: inspectResources }).held, "foreign");
  assert.deepEqual(readdirSync(join(dir, "elsewhere")), []);
  rmSync(dir, { recursive: true, force: true });
});

test("companion routes: capability without chat, auth and bounded bodies", async () => {
  const { ws, dir, a, plan } = seedWorkspace();
  const { store } = opened(ws);
  const p2 = await new Promise((resolve) => {
    const t = createServer().listen(0, "127.0.0.1", () => {
      const { port } = t.address();
      t.close(() => resolve(port));
    });
  });
  const origin = "http://localhost:3000";
  const again = createCompanion({ workspace: ws, port: p2, resources: store });
  const c2 = again.code;
  const call2 = async (path, body, auth = true) => {
    const res = await fetch(`http://127.0.0.1:${p2}${path}`, { method: body === undefined ? "GET" : "POST", headers: { origin, ...(auth ? { authorization: `Bearer ${c2}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  await new Promise((r) => again.server.listen(p2, "127.0.0.1", r));
  {
    try {
      const id = await call2("/v1/film-companion");
      assert.equal(id.body.resources, true);
      assert.equal(id.body.chat, false);
      assert.equal((await call2("/v1/film-resources", undefined, false)).status, 401);
      assert.equal((await call2("/v1/film-resources")).body.resources.state, "ok");
      assert.equal((await call2("/v1/film-resources/kit-preview", { x: 1 })).status, 400);
      const big = await call2("/v1/film-resources/upload-preview", JSON.stringify({ kit: { pad: "x".repeat(300 * 1024) } }));
      assert.equal(big.status, 413);
      const bad = await call2("/v1/film-resources/upload-preview", { kit: { format: "dyl-rig-kit" } });
      assert.equal(bad.status, 422);
      assert.equal(bad.body.error, "kit-invalid");
      const pv = await call2("/v1/film-resources/kit-preview", {});
      assert.equal(pv.status, 200);
      const cm = await call2("/v1/film-resources/commit", { candidateId: pv.body.preview.candidateId, operationId: randomUUID() });
      assert.equal(cm.status, 200);
      const scene = cm.body.operation.outcome.items[4];
      const content = await call2(`/v1/film-resources/${scene.itemId}/revisions/1`);
      assert.equal(content.body.content.key, "sample-receive-letter");
      const bind = await call2(`/v1/films/${a}/shot-scenes`, { shotNumber: 1, scene: { itemId: scene.itemId, revision: 1 }, plan, expected: null, operationId: randomUUID() });
      assert.equal(bind.status, 200, JSON.stringify(bind.body));
      const stale = await call2(`/v1/films/${a}/shot-scenes`, { shotNumber: 1, scene: null, plan, expected: null, operationId: randomUUID() });
      assert.equal(stale.body.error, "stale");
      assert.match(stale.body.message, /shot's scene/);
      assert.equal((await call2(`/v1/resource-operations/${bind.body.operation.operationId}`)).body.operation.kind, "bind");
      assert.equal((await call2("/v1/film-resources/../../etc/passwd")).status, 404);
    } finally {
      again.server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

// ---- review regressions -----------------------------------------------------------------------------------------

test("damaged publish metadata reads as corrupt (never a crash); writes refuse and leave the ledger as it was", () => {
  const { ws, dir, a, plan } = seedWorkspace();
  const { store } = opened(ws);
  publishKit(store);
  const ledger = join(ws, "film-resources", "ledger.json");
  const good = readFileSync(ledger);
  const first = Object.keys(JSON.parse(good).operations)[0];
  const variants = [null, {}, [null], [1], "x", [{ itemId: null }]];
  for (const items of variants) {
    const l = JSON.parse(good);
    l.operations[first].outcome.items = items;
    writeFileSync(ledger, JSON.stringify(l));
    const bytes = readFileSync(ledger);
    assert.equal(inspectResources(ws).state, "corrupt", JSON.stringify(items));
    assert.equal(store.summary().state, "corrupt");
    refusal(() => store.previewBuiltinKit({}), "store-corrupt");
    refusal(() => store.bind(a, { shotNumber: 1, scene: null, plan, expected: null, operationId: randomUUID() }), "store-corrupt");
    assert.deepEqual(readFileSync(ledger), bytes);
  }
  // other damaged shapes of each operation kind
  const l2 = JSON.parse(good);
  l2.operations[first] = { kind: "bind", at: "t", request: {}, outcome: { filmId: null, shotNumber: 1, from: 5, to: [] } };
  writeFileSync(ledger, JSON.stringify(l2));
  assert.equal(inspectResources(ws).state, "corrupt");
  writeFileSync(ledger, good);
  assert.equal(inspectResources(ws).state, "ok");
  rmSync(dir, { recursive: true, force: true });
});

test("the drawn default is a recorded choice: stale unbinds, ABA undo and restored choices are refused by identity", () => {
  const { ws, dir, a, plan } = seedWorkspace();
  const { token, store } = opened(ws);
  publishKit(store);
  const [sa, sb] = store.summary().items.filter((x) => x.kind === "scene");
  const bind = (scene, expected, shotNumber = 1) => store.bind(a, { shotNumber, scene: scene ? { itemId: scene.id, revision: 1 } : null, plan, expected, operationId: randomUUID() });
  const first = bind(sa, null);
  const u1 = bind(null, first.operationId);
  assert.equal(u1.outcome.to.default, true);
  assert.equal(u1.outcome.to.operationId, u1.operationId);
  refusal(() => bind(sb, null), "stale"); // the drawn default chosen by u1 is not "never chosen"
  const second = bind(sb, u1.operationId);
  const u2 = bind(null, second.operationId);
  refusal(() => store.undo(u1.operationId, { operationId: randomUUID() }), "undo-conflict"); // ABA: u2 is not u1
  assert.equal(store.summary().bindings[a][1].operationId, u2.operationId);
  // undo gives the restored choice its own identity, so a client that saw it before cannot act on it again
  const back = store.undo(u2.operationId, { operationId: randomUUID() });
  assert.equal(back.outcome.to.itemId, sb.id);
  assert.equal(back.outcome.to.operationId, back.operationId);
  refusal(() => bind(null, second.operationId), "stale");
  refusal(() => store.undo(second.operationId, { operationId: randomUUID() }), "undo-conflict");
  // undoing the very first choice records the drawn default, not "never chosen"
  const other = bind(sa, null, 2);
  const undone = store.undo(other.operationId, { operationId: randomUUID() });
  assert.equal(undone.outcome.to.default, true);
  refusal(() => bind(sb, null, 2), "stale");
  // restart: a new store object reads, validates and replays the same history
  const again = createResourceStore({ workspace: ws, token });
  assert.equal(inspectResources(ws).state, "ok", inspectResources(ws).problems.join("; "));
  assert.equal(again.operation(u2.operationId).outcome.to.default, true);
  assert.equal(again.summary().bindings[a][1].operationId, back.operationId);
  rmSync(dir, { recursive: true, force: true });
});

test("SVG numbers, lists, transforms, paths and filter regions are parsed and bounded", () => {
  const wrap = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="10" height="10">${inner}</svg>`;
  const bad = [
    '<g transform="scale(1e999)"/>',
    '<g transform="scale(1000000)"/>',
    '<g transform="rotate()"/>',
    '<g transform="translate(1 2 3 4)"/>',
    '<rect width="999999999999999999999999999999999" height="1"/>',
    '<rect width="1e999" height="1"/>',
    '<rect width="-1" height="1"/>',
    '<rect width="1px1" height="1"/>',
    '<filter id="f" width="999999999%" height="999999999%"/>',
    '<filter id="f"><feTurbulence baseFrequency="999999999"/></filter>',
    '<filter id="f"><feTurbulence baseFrequency="0.5 0.5 0.5"/></filter>',
    '<filter id="f"><feColorMatrix values="1e300"/></filter>',
    '<filter id="f"><feGaussianBlur stdDeviation="51"/></filter>',
    '<path d="M0 0 L 1e999 0"/>',
    '<path d="M0 0 X 1 1"/>',
    '<path d="M0 0 L 999999 0"/>',
    '<polygon points="0 0 1e999 1"/>',
    '<rect width="1" height="1" opacity="2"/>',
    '<rect width="1" height="1" stroke-linecap="weird"/>',
    '<rect width="1" height="1" stroke-dasharray="1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17"/>',
    '<filter id="f"><feBlend mode="hack"/></filter>',
    '<filter id="f"><feTurbulence numOctaves="2.5"/></filter>',
  ];
  for (const inner of bad) assert.notDeepEqual(svgProblems(wrap(inner)), [], inner);
  const ok = ['<g transform="translate(1,2) rotate(-30 5 5) scale(0.5)"/>', '<rect x="-1.5" width="10%" height="2e1"/>', '<filter id="f" x="-10%" y="-10%" width="120%" height="120%"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="11"/><feColorMatrix values="0 0 0 0 .45  0 0 0 0 .36  0 0 0 0 .28  0 0 0 .55 -.14"/></filter>', '<path d="M10 20 Q 3.5-2 .5.5 a2 2 0 1 0 4 4z"/>'];
  for (const inner of ok) assert.deepEqual(svgProblems(wrap(inner)), [], inner);
  for (const r of KIT.resources) for (const p of Object.values(r.parts)) assert.deepEqual(svgProblems(p.svg), []);
});
