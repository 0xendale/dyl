// Manual shot plans: the owner types a plan in the film room, no chat involved (docs/SHOT_PLANS.md "Writing a plan by
// hand"). These tests exercise real stores over synthetic workspaces.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import * as nodeFs from "node:fs";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, initWorkspace } from "../lib/film-project.mjs";
import { createOutputStore } from "../lib/film-output.mjs";
import { createDraftStore } from "../lib/production-drafts.mjs";
import { acquireLock, createMaterialsStore, inspectMaterials, PLANS, releaseLock } from "../lib/script-materials.mjs";
import { createResourceStore, inspectResources, RESOURCES } from "../lib/film-resources.mjs";
import { seedWorkspace } from "./resource-fixtures.mjs";

const TEXT = "Shot 1 · 4s · wide\nAction: a synthetic kite rises.\r\n\nShot 2 · 3s · close\nAction: the string tightens.  \n";
const sha = (s) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");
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
const body = (filmId, extra = {}) => ({ operationId: randomUUID(), filmId, title: "My plan", text: TEXT, upgradeAcknowledged: true, ...extra });
// a tiny MP4-shaped payload: an ftyp box is all the output store checks
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from("ftypisom"), Buffer.alloc(4)]);
const output = (planId, scriptRevision) => ({ mp4Base64: MP4.toString("base64"), shotPlanId: planId, shotPlanRevision: 1, ...(scriptRevision === undefined ? {} : { scriptRevision }), aspectRatio: "16:9", durationSeconds: 7, shotCount: 2, audio: { channels: 2, sampleRate: 48000, hasNarration: false, hasMusicTrack: false, hasProceduralSound: true }, captionsBurnedIn: false });

test("fresh storage-only workspace: a typed plan is saved, chosen explicitly, read, drafted and exported with no script", () => {
  const dir = mkdtempSync(join(tmpdir(), "manual-plans-"));
  const ws = join(dir, "ws");
  try {
    initWorkspace(ws);
    const film = createFilm(ws, { title: "First film", brief: Buffer.from("A synthetic brief.\n") }).id;
    const lock = acquireLock(ws, { store: PLANS }).token;
    const sLock = acquireLock(ws).token;
    const plans = createMaterialsStore({ workspace: ws, token: lock, chat: null, store: PLANS });
    const scripts = createMaterialsStore({ workspace: ws, token: sLock, chat: null });
    const b = body(film);
    const op = plans.manual(b);
    assert.deepEqual([op.kind, op.replayed, op.outcome.material, op.outcome.revision, op.outcome.adoption], ["manual", false, "created", 1, null]);
    const ledger = JSON.parse(readFileSync(join(ws, "shot-plans", "ledger.json"), "utf8"));
    assert.equal(ledger.version, 2);
    assert.deepEqual(ledger.materials[0].revisions[0].source, { kind: "manual", filmId: film });
    // byte-exact, like an import; nothing adopted until the owner chooses it
    assert.equal(plans.revision(op.outcome.materialId, 1), TEXT);
    assert.deepEqual(plans.summary().adoptions, {});
    assert.deepEqual(plans.summary().materials[0].revisions[0].source, { kind: "manual", filmId: film });
    plans.adopt(film, { materialId: op.outcome.materialId, revision: 1, expectedAdoption: null, operationId: randomUUID() });
    // production settings: the plan names no source script, the film has none selected
    const drafts = createDraftStore({ workspace: ws, plans, scripts });
    const d = drafts.get(film, op.outcome.materialId, 1, null, 0);
    assert.deepEqual([d.state, d.identity.planSourceScript, d.identity.script, d.identity.shotCount], ["absent", null, null, 2]);
    // export: no script is recorded, and a script revision sent for it is refused rather than invented
    const outputs = createOutputStore({ workspace: ws, plans });
    assert.throws(() => outputs.save(film, output(op.outcome.materialId, 1)), (e) => e.category === "script-mismatch");
    const m = outputs.save(film, output(op.outcome.materialId, null));
    assert.deepEqual([m.script, m.scriptRevision, m.shotPlan.sha256], [null, null, sha(TEXT)]);
    assert.equal(inspectMaterials(ws).state, "ok", "the script store is untouched");
    releaseLock(ws, lock, { store: PLANS });
    releaseLock(ws, sLock);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a v1 ledger stays byte-identical until the first manual write, which keeps every chat plan, choice and operation", () => {
  const s = seedWorkspace(mkdtempSync(join(tmpdir(), "manual-plans-")));
  try {
    const file = join(s.ws, "shot-plans", "ledger.json");
    // chat-plan operations keep version 1
    s.plans.adopt(s.b, { materialId: s.plan.materialId, revision: 1, expectedAdoption: null, operationId: randomUUID() });
    const v1 = readFileSync(file);
    assert.equal(JSON.parse(v1).version, 1);
    const revBefore = readFileSync(join(s.ws, "shot-plans", "revisions", `${s.plan.sha256}.txt`));
    const scriptsBefore = tree(join(s.ws, "script-materials"));
    const filmsBefore = tree(join(s.ws, "films"));
    const plans = createMaterialsStore({ workspace: s.ws, token: s.locks.plans, chat: null, store: PLANS });
    const op = plans.manual(body(s.a));
    const old = JSON.parse(v1), now = JSON.parse(readFileSync(file));
    assert.equal(now.version, 2);
    assert.deepEqual(now.materials.slice(0, old.materials.length), old.materials, "chat plans and their provenance unchanged");
    assert.deepEqual(now.adoptions, old.adoptions, "no film moved");
    for (const [id, o] of Object.entries(old.operations)) assert.deepEqual(now.operations[id], o);
    assert.deepEqual(readFileSync(join(s.ws, "shot-plans", "revisions", `${s.plan.sha256}.txt`)), revBefore);
    assert.deepEqual(tree(join(s.ws, "script-materials")), scriptsBefore);
    assert.deepEqual(tree(join(s.ws, "films")), filmsBefore);
    // the chat plan still reads, shows its script and can still be chosen; the manual one shows none
    const sum = plans.summary();
    assert.equal(sum.materials[0].revisions[0].source.script.materialId, s.scripts.summary().materials[0].id);
    assert.equal(sum.materials[1].revisions[0].source.script, undefined);
    assert.equal(plans.revision(s.plan.materialId, 1).startsWith("Shot 1 · 6s"), true);
    const cur = sum.adoptions[s.a];
    plans.adopt(s.a, { materialId: op.outcome.materialId, revision: 1, expectedAdoption: cur, operationId: randomUUID() });
    plans.adopt(s.a, { materialId: s.plan.materialId, revision: 1, expectedAdoption: plans.summary().adoptions[s.a], operationId: randomUUID() });
    assert.equal(JSON.parse(readFileSync(file)).version, 2, "never goes back to version 1");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("invalid, unknown-film and write-denied requests write nothing; the ledger stays version 1", () => {
  const s = seedWorkspace(mkdtempSync(join(tmpdir(), "manual-plans-")));
  try {
    const before = tree(join(s.ws, "shot-plans"));
    const plans = createMaterialsStore({ workspace: s.ws, token: s.locks.plans, chat: null, store: PLANS });
    const bad = [
      [{ ...body(s.a), extra: 1 }, "bad-request"],
      [{ ...body(s.a), operationId: "nope" }, "bad-request"],
      [body(s.a, { operationId: [randomUUID()] }), "bad-request"],
      [body([s.a]), "bad-request"],
      [body(s.a, { title: " " }), "bad-request"],
      [body(s.a, { title: "x".repeat(201) }), "bad-request"],
      [body(s.a, { title: 7 }), "bad-request"],
      [body(s.a, { text: ["Shot 1"] }), "bad-request"],
      [body(s.a, { text: " \n\t" }), "text-invalid"],
      [body(s.a, { text: "x".repeat(64001) }), "text-invalid"],
      [body(s.a, { text: "\ud800" }), "text-invalid"],
      [body(randomUUID()), "film-not-found"],
      [body("../etc"), "bad-request"],
    ];
    for (const [b, category] of bad) assert.throws(() => plans.manual(b), (e) => e.category === category, JSON.stringify(b).slice(0, 80));
    // another companion holds the lock: read-only
    const readOnly = createMaterialsStore({ workspace: s.ws, token: null, chat: null, store: PLANS });
    assert.throws(() => readOnly.manual(body(s.a)), (e) => e.category === "read-only");
    // the script store has no manual plans
    assert.throws(() => s.scripts.manual(body(s.a)), (e) => e.category === "not-found");
    assert.deepEqual(tree(join(s.ws, "shot-plans")), before);
    assert.equal(JSON.parse(readFileSync(join(s.ws, "shot-plans", "ledger.json"))).version, 1);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

const failing = (name, code) => {
  let armed = true;
  return { ...nodeFs, [name]: (...args) => (armed ? ((armed = false), (() => { throw Object.assign(new Error(code), { code }); })()) : nodeFs[name](...args)) };
};

test("replay and conflicts by operation id; failures before publication change nothing, after it are unknown and checkable", () => {
  const s = seedWorkspace(mkdtempSync(join(tmpdir(), "manual-plans-")));
  try {
    const file = join(s.ws, "shot-plans", "ledger.json");
    const plans = createMaterialsStore({ workspace: s.ws, token: s.locks.plans, chat: null, store: PLANS });
    for (const [fn, code] of [["writeSync", "ENOSPC"], ["renameSync", "EIO"], ["linkSync", "EIO"]]) {
      const accepted = readFileSync(file);
      const f = createMaterialsStore({ workspace: s.ws, token: s.locks.plans, chat: null, store: PLANS, fs: failing(fn, code) });
      assert.throws(() => f.manual(body(s.a, { text: `${TEXT}${fn}` })), (e) => e.category === "write-failed");
      assert.deepEqual(readFileSync(file), accepted, `${fn}: ledger unchanged`);
      assert.equal(JSON.parse(accepted).version, 1);
    }
    // published, then the folder fsync fails: unknown, and the operation reads back
    let renamed = false;
    const after = { ...nodeFs, renameSync: (...x) => ((renamed = true), nodeFs.renameSync(...x)), openSync: (p, fl, ...r) => (renamed && fl === "r" ? (() => { throw Object.assign(new Error("EIO"), { code: "EIO" }); })() : nodeFs.openSync(p, fl, ...r)) };
    const b = body(s.a);
    assert.throws(() => createMaterialsStore({ workspace: s.ws, token: s.locks.plans, chat: null, store: PLANS, fs: after }).manual(b), (e) => e.category === "durability-unknown" && e.operationId === b.operationId);
    assert.equal(plans.operation(b.operationId).outcome.material, "created");
    // the same request again (also after a restart, even read-only) replays and writes nothing
    const snap = tree(join(s.ws, "shot-plans"));
    const restarted = createMaterialsStore({ workspace: s.ws, token: null, chat: null, store: PLANS });
    const r = restarted.manual(b);
    assert.equal(r.replayed, true);
    assert.equal(r.outcome.materialId, plans.operation(b.operationId).outcome.materialId);
    assert.throws(() => plans.manual({ ...b, text: `${TEXT}changed` }), (e) => e.category === "operation-conflict");
    assert.throws(() => plans.manual({ ...b, title: "Other" }), (e) => e.category === "operation-conflict");
    assert.deepEqual(tree(join(s.ws, "shot-plans")), snap);
    assert.equal(plans.summary().materials.filter((m) => m.revisions[0].source.kind === "manual").length, 1);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("the version-2 shape is closed: manual entries in a version-1 ledger, tampered manual records, or version 3 are refused", () => {
  const s = seedWorkspace(mkdtempSync(join(tmpdir(), "manual-plans-")));
  try {
    const plans = createMaterialsStore({ workspace: s.ws, token: s.locks.plans, chat: null, store: PLANS });
    const op = plans.manual(body(s.a));
    const file = join(s.ws, "shot-plans", "ledger.json");
    const good = readFileSync(file, "utf8");
    const m = (l) => l.materials.find((x) => x.id === op.outcome.materialId);
    const damage = [
      [(l) => (l.version = 1), "corrupt"],
      [(l) => (l.version = 3), "unsupported"],
      [(l) => (m(l).revisions[0].source.script = s.plan), "corrupt"],
      [(l) => (m(l).revisions[0].source.kind = "codex-chat-reply"), "corrupt"],
      [(l) => (m(l).revisions[0].source.filmId = "x"), "corrupt"],
      [(l) => (l.operations[op.operationId].request.sha256 = "0".repeat(64)), "corrupt"],
      [(l) => (l.operations[op.operationId].request.title = "Other"), "corrupt"],
      [(l) => (l.operations[op.operationId].outcome.adoption = { filmId: s.a, from: null, to: null }), "corrupt"],
      [(l) => (l.operations[op.operationId].kind = "import"), "corrupt"],
    ];
    for (const [d, state] of damage) {
      const l = JSON.parse(good);
      d(l);
      writeFileSync(file, JSON.stringify(l));
      assert.equal(inspectMaterials(s.ws, { store: PLANS }).state, state, d.toString());
    }
    // a script ledger never accepts version 2
    const sf = join(s.ws, "script-materials", "ledger.json");
    const sl = JSON.parse(readFileSync(sf, "utf8"));
    writeFileSync(sf, JSON.stringify({ ...sl, version: 2 }));
    assert.equal(inspectMaterials(s.ws).state, "unsupported");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("an unsupported plan ledger version is read-only across companion services", () => {
  const s = seedWorkspace(mkdtempSync(join(tmpdir(), "manual-plans-")));
  try {
    const file = join(s.ws, "shot-plans", "ledger.json");
    const versionOne = readFileSync(file);
    const plans = createMaterialsStore({ workspace: s.ws, token: s.locks.plans, chat: null, store: PLANS });
    plans.manual(body(s.a));
    releaseLock(s.ws, s.locks.plans, { store: PLANS });
    const versionTwo = readFileSync(file);
    const future = { ...JSON.parse(versionTwo), version: 3 };
    writeFileSync(file, JSON.stringify(future));
    const before = tree(s.ws);

    assert.equal(inspectMaterials(s.ws, { store: PLANS }).state, "unsupported");
    assert.equal(acquireLock(s.ws, { store: PLANS }).held, "unsupported");
    const readOnlyPlans = createMaterialsStore({ workspace: s.ws, token: null, store: PLANS });
    const scripts = createMaterialsStore({ workspace: s.ws, token: null });
    assert.equal(readOnlyPlans.summary().state, "unsupported");
    assert.throws(() => readOnlyPlans.revision(s.plan.materialId, 1), (e) => e.category === "store-unavailable");
    assert.throws(() => readOnlyPlans.adopt(s.b, { materialId: s.plan.materialId, revision: 1, expectedAdoption: null, operationId: randomUUID() }), (e) => e.category === "store-unsupported");
    const outputs = createOutputStore({ workspace: s.ws, plans: readOnlyPlans });
    assert.throws(() => outputs.save(s.a, output(s.plan.materialId, null)), (e) => e.category === "plan-unknown");
    const drafts = createDraftStore({ workspace: s.ws, plans: readOnlyPlans, scripts });
    assert.throws(() => drafts.get(s.a, s.plan.materialId, 1, null, 0), (e) => e.category === "plan-unavailable");
    const resources = createResourceStore({ workspace: s.ws, token: null });
    assert.throws(() => resources.sceneContext(s.a, 1), (e) => e.category === "plan-not-selected");
    assert.equal(scripts.summary().state, "ok");
    assert.deepEqual(tree(s.ws), before);

    for (const supported of [versionOne, versionTwo]) {
      writeFileSync(file, supported);
      assert.equal(inspectMaterials(s.ws, { store: PLANS }).state, "ok");
    }
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("script-bound scene work is refused explicitly for a manual plan; the drawn default stays available", () => {
  const s = seedWorkspace(mkdtempSync(join(tmpdir(), "manual-plans-")));
  try {
    const plans = createMaterialsStore({ workspace: s.ws, token: s.locks.plans, chat: null, store: PLANS });
    const op = plans.manual(body(s.b));
    const pin = { materialId: op.outcome.materialId, revision: 1, sha256: sha(TEXT) };
    plans.adopt(s.b, { materialId: pin.materialId, revision: 1, expectedAdoption: null, operationId: randomUUID() });
    const rl = acquireLock(s.ws, { store: RESOURCES, inspect: inspectResources }).token;
    const resources = createResourceStore({ workspace: s.ws, token: rl });
    resources.commit({ candidateId: resources.previewBuiltinKit({}).candidateId, operationId: randomUUID() });
    const scene = resources.summary().items.find((i) => i.kind === "scene");
    assert.throws(() => resources.sceneContext(s.b, 1), (e) => e.category === "plan-without-script");
    assert.throws(() => resources.bind(s.b, { shotNumber: 1, scene: { itemId: scene.id, revision: 1 }, plan: pin, expected: null, operationId: randomUUID() }), (e) => e.category === "plan-without-script");
    const d = resources.bind(s.b, { shotNumber: 1, scene: null, plan: pin, expected: null, operationId: randomUUID() });
    assert.equal(d.outcome.to.default, true);
    // the chat plan of film A keeps its scene access
    assert.equal(resources.sceneContext(s.a, 1).ref.plan.materialId, s.plan.materialId);
    releaseLock(s.ws, rl, { store: RESOURCES });
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("the first manual plan needs explicit agreement to the version-2 upgrade, checked against the ledger on disk", () => {
  const s = seedWorkspace(mkdtempSync(join(tmpdir(), "manual-plans-")));
  try {
    const dir = join(s.ws, "shot-plans");
    const plans = createMaterialsStore({ workspace: s.ws, token: s.locks.plans, chat: null, store: PLANS });
    assert.equal(plans.summary().upgradeNeeded, true);
    assert.equal(s.scripts.summary().upgradeNeeded, undefined, "the script store reports no upgrade");
    const before = tree(dir);
    const { upgradeAcknowledged: _, ...oldUi } = body(s.a);
    // missing (as an app from before the agreement sends) or false: refused; malformed: bad request; nothing written
    for (const [b, category] of [[oldUi, "upgrade-required"], [body(s.a, { upgradeAcknowledged: false }), "upgrade-required"], [body(s.a, { upgradeAcknowledged: "true" }), "bad-request"], [body(s.a, { upgradeAcknowledged: 1 }), "bad-request"], [body(s.a, { upgradeAcknowledged: null }), "bad-request"]]) {
      assert.throws(() => plans.manual(b), (e) => e.category === category, JSON.stringify(b.upgradeAcknowledged));
      assert.deepEqual(tree(dir), before);
      // a refused id was not recorded, so a later valid request with it is not a conflict
      assert.throws(() => plans.operation(b.operationId), (e) => e.category === "operation-unknown");
    }
    // the refused request again, now agreed: the same id and identity, recorded once
    const first = plans.manual({ ...oldUi, upgradeAcknowledged: true });
    assert.equal(first.replayed, false);
    assert.equal(JSON.parse(readFileSync(join(dir, "ledger.json"))).version, 2);
    assert.equal(plans.summary().upgradeNeeded, false);
    // its replay does not depend on the agreement: the recorded request has no such field
    assert.equal(plans.manual(oldUi).replayed, true);
    assert.equal(plans.manual({ ...oldUi, upgradeAcknowledged: false }).replayed, true);
    assert.equal("upgradeAcknowledged" in plans.operation(oldUi.operationId), false);
    assert.equal(JSON.stringify(JSON.parse(readFileSync(join(dir, "ledger.json"))).operations).includes("upgradeAcknowledged"), false);
    // version 2: later plans need no agreement again, from any app
    const { upgradeAcknowledged: __, ...later } = body(s.a, { text: `${TEXT}2` });
    assert.equal(plans.manual(later).outcome.material, "created");
    assert.equal(plans.manual(body(s.a, { text: `${TEXT}3`, upgradeAcknowledged: false })).outcome.material, "created");
    assert.throws(() => plans.manual(body(s.a, { text: `${TEXT}4`, upgradeAcknowledged: "no" })), (e) => e.category === "bad-request");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("the gate holds for an absent store, and a lost answer to the agreed upgrade replays the identical request", () => {
  const dir = mkdtempSync(join(tmpdir(), "manual-plans-"));
  const ws = join(dir, "ws");
  try {
    initWorkspace(ws);
    const film = createFilm(ws, { title: "First film", brief: Buffer.from("A synthetic brief.\n") }).id;
    const lock = acquireLock(ws, { store: PLANS }).token;
    const plans = createMaterialsStore({ workspace: ws, token: lock, chat: null, store: PLANS });
    assert.equal(plans.summary().upgradeNeeded, true);
    const before = tree(join(ws, "shot-plans"));
    assert.throws(() => plans.manual(body(film, { upgradeAcknowledged: false })), (e) => e.category === "upgrade-required");
    assert.deepEqual(tree(join(ws, "shot-plans")), before, "no ledger is made by a refusal");
    let renamed = false;
    const after = { ...nodeFs, renameSync: (...x) => ((renamed = true), nodeFs.renameSync(...x)), openSync: (p, fl, ...r) => (renamed && fl === "r" ? (() => { throw Object.assign(new Error("EIO"), { code: "EIO" }); })() : nodeFs.openSync(p, fl, ...r)) };
    const b = body(film);
    assert.throws(() => createMaterialsStore({ workspace: ws, token: lock, chat: null, store: PLANS, fs: after }).manual(b), (e) => e.category === "durability-unknown");
    const again = plans.manual(b);
    assert.equal(again.replayed, true);
    assert.equal(plans.summary().materials.length, 1);
    releaseLock(ws, lock, { store: PLANS });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ordinary version-1 flows and lookups never upgrade the ledger", () => {
  const s = seedWorkspace(mkdtempSync(join(tmpdir(), "manual-plans-")));
  try {
    const file = join(s.ws, "shot-plans", "ledger.json");
    const v = () => JSON.parse(readFileSync(file)).version;
    const plans = s.plans;
    plans.summary();
    plans.revision(s.plan.materialId, 1);
    const opA = randomUUID();
    plans.adopt(s.b, { materialId: s.plan.materialId, revision: 1, expectedAdoption: null, operationId: opA });
    plans.adopt(s.b, { materialId: s.plan.materialId, revision: 1, expectedAdoption: null, operationId: opA });
    plans.operation(opA);
    plans.undo(opA, { operationId: randomUUID() });
    // another chat plan import
    s.reply.text = "Shot 1 · 3s\nAction: a second synthetic plan.\n";
    plans.commit({ candidateId: plans.preview("c".repeat(24), 2, { destination: { kind: "new", title: "Second" }, adopt: false, expectedAdoption: null }).candidateId, operationId: randomUUID() });
    assert.throws(() => plans.manual(body(s.a, { upgradeAcknowledged: false })), (e) => e.category === "upgrade-required");
    assert.equal(v(), 1);
    assert.equal(inspectMaterials(s.ws, { store: PLANS }).ledger.version, 1);
    assert.equal(plans.summary().upgradeNeeded, true);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});
