// Tests for scripts/lib/script-materials.mjs and its companion routes. A fake chat host supplies completed replies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import * as nodeFs from "node:fs";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatError } from "../lib/codex-chat.mjs";
import { createCompanion } from "../lib/film-companion.mjs";
import { createFilm, initWorkspace, inspectWorkspace } from "../lib/film-project.mjs";
import { acquireLock, createMaterialsStore, inspectMaterials, LIMITS, releaseLock, unlock } from "../lib/script-materials.mjs";

// exact text: BOM, CRLF, trailing spaces, blank lines, Vietnamese
const REPLY = "﻿CẢNH 1 — Mưa  \r\n\r\nBà kể:\t“Ngày xưa…”\n\n";
const sha = (b) => createHash("sha256").update(b).digest("hex");

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "script-materials-"));
  const ws = join(dir, "ws");
  initWorkspace(ws);
  const a = createFilm(ws, { title: "A", brief: Buffer.from("Brief A\r\n") });
  const b = createFilm(ws, { title: "B", brief: Buffer.from("Brief B") });
  return { dir, ws, a: a.id, b: b.id };
}
// A fake chat host: turn 0 completed for `filmId`; other turns are not completed.
const fakeChat = (filmId, text = REPLY) => ({
  completedReply(chatId, index) {
    if (chatId !== "chat_abcdefghijklmnopqrs") throw new ChatError("chat-not-found", 404);
    if (index !== 0) throw new ChatError("source-unavailable", 409);
    return { text, filmId, responseLanguage: "vi", completedAt: "2026-11-04T00:00:00.000Z" };
  },
});
const CHAT = "chat_abcdefghijklmnopqrs";
const open = (ws, filmId, opts = {}) => {
  const lock = opts.token === undefined ? acquireLock(ws) : { token: opts.token };
  return { store: createMaterialsStore({ workspace: ws, token: lock.token ?? null, chat: fakeChat(filmId, opts.text), fs: opts.fs, limits: opts.limits }), token: lock.token };
};
const newScript = (title = "Kịch bản mưa", adopt = true, expectedAdoption = null) => ({ destination: { kind: "new", title }, adopt, expectedAdoption });
// every byte a format-1 reader or the browser depends on, outside the sidecar
const legacyBytes = (ws) => {
  const out = {};
  const walk = (d, rel) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (r === "script-materials") continue;
      if (e.isSymbolicLink()) out[r] = `link:${nodeFs.readlinkSync(join(d, e.name))}`;
      else if (e.isDirectory()) walk(join(d, e.name), r);
      else out[r] = sha(readFileSync(join(d, e.name)));
    }
  };
  walk(ws, "");
  return out;
};

test("import keeps the reply byte-exact, pins it for a film, reuses it in a second film and leaves format 1 untouched", () => {
  const { dir, ws, a, b } = setup();
  const before = legacyBytes(ws);
  const { store, token } = open(ws, a);
  try {
    const p = store.preview(CHAT, 0, newScript());
    assert.equal(p.text, REPLY);
    assert.deepEqual(p.effect.adoption, { filmId: a, from: null, to: { materialId: null, revision: 1 } });
    const op1 = randomUUID();
    const r = store.commit({ candidateId: p.candidateId, operationId: op1 });
    assert.equal(r.outcome.material, "created");
    const m = r.outcome.materialId;
    assert.equal(store.revision(m, 1), REPLY);
    const file = join(ws, "script-materials", "revisions", `${sha(Buffer.from(REPLY))}.txt`);
    assert.deepEqual(readFileSync(file), Buffer.from(REPLY, "utf8"));
    assert.equal(statSync(file).mode & 0o777, 0o400);
    const s = store.summary();
    assert.deepEqual(s.adoptions[a], { materialId: m, revision: 1, operationId: op1 });
    assert.equal(s.materials[0].revisions[0].source.responseLanguage, "vi");
    // a second film selects the same revision; no copy is made
    const op2 = randomUUID();
    store.adopt(b, { materialId: m, revision: 1, expectedAdoption: null, operationId: op2 });
    assert.deepEqual(store.summary().adoptions[b], { materialId: m, revision: 1, operationId: op2 });
    assert.equal(readdirSync(join(ws, "script-materials", "revisions")).length, 1);
    // format-1 readers see exactly the same workspace
    assert.equal(inspectWorkspace(ws).ok, true);
    assert.deepEqual(legacyBytes(ws), before);
    for (const id of [a, b]) assert.deepEqual(JSON.parse(readFileSync(join(ws, "films", id, "dyl-film.json"), "utf8")).materials, []);
  } finally {
    releaseLock(ws, token);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a new revision moves no film; undo restores only a still-current choice; stale and unchanged are honest", () => {
  const { dir, ws, a, b } = setup();
  const { store, token } = open(ws, a);
  try {
    const op1 = randomUUID();
    const m = store.commit({ candidateId: store.preview(CHAT, 0, newScript()).candidateId, operationId: op1 }).outcome.materialId;
    const opB = randomUUID();
    store.adopt(b, { materialId: m, revision: 1, expectedAdoption: null, operationId: opB });
    // revise with different text: revision 2, both films still on 1
    const v2 = createMaterialsStore({ workspace: ws, token, chat: fakeChat(a, "Bản 2\n") });
    assert.throws(() => v2.commit({ candidateId: v2.preview(CHAT, 0, { destination: { kind: "revise", materialId: m, expectedLatest: 0 }, adopt: false, expectedAdoption: null }).candidateId, operationId: randomUUID() }), (e) => e.category === "stale");
    const r2 = v2.commit({ candidateId: v2.preview(CHAT, 0, { destination: { kind: "revise", materialId: m, expectedLatest: 1 }, adopt: false, expectedAdoption: null }).candidateId, operationId: randomUUID() });
    assert.deepEqual([r2.outcome.material, r2.outcome.revision], ["revised", 2]);
    assert.deepEqual([store.summary().adoptions[a].revision, store.summary().adoptions[b].revision], [1, 1]);
    // the same text again is "unchanged"
    const same = v2.commit({ candidateId: v2.preview(CHAT, 0, { destination: { kind: "revise", materialId: m, expectedLatest: 2 }, adopt: false, expectedAdoption: null }).candidateId, operationId: randomUUID() });
    assert.deepEqual([same.outcome.material, same.outcome.revision], ["unchanged", 2]);
    // film B moves to revision 2, then undo puts it back to its earlier choice
    const cur = store.summary().adoptions[b];
    const opB2 = randomUUID();
    store.adopt(b, { materialId: m, revision: 2, expectedAdoption: cur, operationId: opB2 });
    assert.throws(() => store.adopt(b, { materialId: m, revision: 1, expectedAdoption: cur, operationId: randomUUID() }), (e) => e.category === "stale");
    const u = store.undo(opB2, { operationId: randomUUID() });
    assert.deepEqual(u.outcome.adoption.to, { materialId: m, revision: 1, operationId: opB });
    assert.deepEqual(store.summary().adoptions[b], { materialId: m, revision: 1, operationId: opB });
    // undoing again conflicts (no longer current); film A is untouched; revisions all remain
    assert.throws(() => store.undo(opB2, { operationId: randomUUID() }), (e) => e.category === "undo-conflict");
    assert.equal(store.summary().adoptions[a].operationId, op1);
    assert.equal(store.summary().materials[0].revisions.length, 2);
    // undo of the first import clears film A's choice and keeps the material
    store.undo(op1, { operationId: randomUUID() });
    assert.equal(store.summary().adoptions[a], undefined);
    assert.equal(store.revision(m, 1), REPLY);
    // an undo that matches nothing current: ABA — same material/revision chosen again by a later op
    const opA2 = randomUUID();
    store.adopt(a, { materialId: m, revision: 1, expectedAdoption: null, operationId: opA2 });
    assert.throws(() => store.undo(op1, { operationId: randomUUID() }), (e) => e.category === "undo-conflict");
  } finally {
    releaseLock(ws, token);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("operations replay from the ledger before any candidate lookup, also after a restart; changed requests conflict", () => {
  const { dir, ws, a } = setup();
  let { store, token } = open(ws, a);
  try {
    const p = store.preview(CHAT, 0, newScript());
    const op = randomUUID();
    const first = store.commit({ candidateId: p.candidateId, operationId: op });
    const seq = inspectMaterials(ws).ledger.seq;
    const again = store.commit({ candidateId: p.candidateId, operationId: op });
    assert.deepEqual([again.replayed, again.outcome], [true, first.outcome]);
    assert.throws(() => store.commit({ candidateId: randomUUID(), operationId: op }), (e) => e.category === "operation-conflict");
    assert.throws(() => store.adopt(a, { materialId: first.outcome.materialId, revision: 1, expectedAdoption: null, operationId: op }), (e) => e.category === "operation-conflict");
    // restart: a new store has no candidates, the committed operation still replays
    releaseLock(ws, token);
    ({ store, token } = open(ws, a));
    assert.deepEqual(store.commit({ candidateId: p.candidateId, operationId: op }).outcome, first.outcome);
    assert.equal(inspectMaterials(ws).ledger.seq, seq);
    assert.deepEqual(store.operation(op).outcome, first.outcome);
    // an unrecorded operation is "unknown" now; an expired candidate cannot be committed
    assert.throws(() => store.operation(randomUUID()), (e) => e.category === "operation-unknown");
    assert.throws(() => store.commit({ candidateId: p.candidateId, operationId: randomUUID() }), (e) => e.category === "candidate-unknown");
    // a read-only store still replays and reads, but records nothing new
    const ro = createMaterialsStore({ workspace: ws, token: null, chat: fakeChat(a) });
    assert.equal(ro.commit({ candidateId: p.candidateId, operationId: op }).replayed, true);
    assert.throws(() => ro.commit({ candidateId: ro.preview(CHAT, 0, newScript("x", false)).candidateId, operationId: randomUUID() }), (e) => e.category === "read-only");
  } finally {
    releaseLock(ws, token);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only a completed reply with storable text is admitted; requests are shape-checked", () => {
  const { dir, ws, a } = setup();
  const { store, token } = open(ws, a);
  try {
    assert.throws(() => store.preview(CHAT, 1, newScript()), (e) => e.error === "source-unavailable");
    assert.throws(() => store.preview("chat_zzzzzzzzzzzzzzzzzzz", 0, newScript()), (e) => e.error === "chat-not-found");
    for (const text of [" \n\t ", "x".repeat(LIMITS.textChars + 1)]) {
      const s = createMaterialsStore({ workspace: ws, token, chat: fakeChat(a, text) });
      assert.throws(() => s.preview(CHAT, 0, newScript()), (e) => e.category === "text-invalid");
    }
    for (const body of [{ ...newScript(), text: "forged" }, { destination: { kind: "new", title: " " }, adopt: false, expectedAdoption: null }, { destination: { kind: "new", title: "t", path: "/etc" }, adopt: false, expectedAdoption: null }, { ...newScript(), adopt: "yes" }]) {
      assert.throws(() => store.preview(CHAT, 0, body), (e) => e.category === "bad-request", JSON.stringify(body));
    }
    assert.throws(() => store.adopt("not-a-film", { materialId: randomUUID(), revision: 1, expectedAdoption: null, operationId: randomUUID() }), (e) => e.category === "film-not-found");
    assert.equal(inspectMaterials(ws).ledger.seq, 0);
  } finally {
    releaseLock(ws, token);
    rmSync(dir, { recursive: true, force: true });
  }
});

// fs with one failure injected at the n-th matching call
const failing = (name, match, error) => {
  let armed = true;
  return {
    ...nodeFs,
    [name]: (...args) => {
      if (armed && match(...args)) {
        armed = false;
        if (error === "short") return 0;
        throw Object.assign(new Error(error), { code: error });
      }
      return nodeFs[name](...args);
    },
  };
};

test("failures before the ledger rename leave the accepted ledger; a failure after it is reported as unknown", () => {
  const { dir, ws, a } = setup();
  const { store, token } = open(ws, a);
  const ledger = join(ws, "script-materials", "ledger.json");
  try {
    store.commit({ candidateId: store.preview(CHAT, 0, newScript("first", false)).candidateId, operationId: randomUUID() });
    const accepted = readFileSync(ledger);
    const cases = [
      ["writeSync", () => true, "short"],
      ["writeSync", () => true, "ENOSPC"],
      ["fsyncSync", () => true, "EIO"],
      ["linkSync", () => true, "EIO"],
      ["renameSync", () => true, "EIO"],
    ];
    for (const [fn, match, error] of cases) {
      const s = createMaterialsStore({ workspace: ws, token, chat: fakeChat(a, `text for ${fn} ${error}\n`), fs: failing(fn, match, error) });
      const op = randomUUID();
      assert.throws(() => s.commit({ candidateId: s.preview(CHAT, 0, newScript(`${fn}-${error}`, false)).candidateId, operationId: op }), (e) => e.category === "write-failed", `${fn} ${error}`);
      assert.deepEqual(readFileSync(ledger), accepted, `${fn} ${error}: ledger unchanged`);
      assert.throws(() => store.operation(op), (e) => e.category === "operation-unknown");
      assert.deepEqual(readdirSync(join(ws, "script-materials")).filter((n) => n.includes(".tmp-")), [], "no temporary files left");
    }
    // after the rename: the directory fsync fails => unknown, and the operation is found on disk
    let renamed = false;
    const fsAfter = { ...nodeFs, renameSync: (...x) => ((renamed = true), nodeFs.renameSync(...x)), openSync: (p, flags, ...rest) => (renamed && flags === "r" ? (() => { throw Object.assign(new Error("EIO"), { code: "EIO" }); })() : nodeFs.openSync(p, flags, ...rest)) };
    const s = createMaterialsStore({ workspace: ws, token, chat: fakeChat(a, "after rename\n"), fs: fsAfter });
    const p = s.preview(CHAT, 0, newScript("after", true));
    const op = randomUUID();
    assert.throws(() => s.commit({ candidateId: p.candidateId, operationId: op }), (e) => e.category === "durability-unknown" && e.operationId === op);
    assert.notDeepEqual(readFileSync(ledger), accepted);
    assert.equal(store.operation(op).outcome.material, "created");
    assert.equal(store.commit({ candidateId: p.candidateId, operationId: op }).replayed, true);
  } finally {
    releaseLock(ws, token);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the reader refuses links, foreign entries, other versions, oversize and changed revisions without writing", () => {
  const { dir, ws, a } = setup();
  const store_ = join(ws, "script-materials");
  try {
    let { store, token } = open(ws, a);
    const m = store.commit({ candidateId: store.preview(CHAT, 0, newScript()).candidateId, operationId: randomUUID() }).outcome.materialId;
    releaseLock(ws, token);
    const ledger = readFileSync(join(store_, "ledger.json"));
    // a changed revision file is unavailable; the rest stays readable
    const rev = join(store_, "revisions", `${sha(Buffer.from(REPLY))}.txt`);
    nodeFs.chmodSync(rev, 0o600);
    writeFileSync(rev, "tampered");
    ({ store, token } = open(ws, a));
    assert.equal(store.summary().materials[0].revisions[0].available, false);
    assert.throws(() => store.revision(m, 1), (e) => e.category === "revision-unavailable");
    assert.throws(() => store.adopt(a, { materialId: m, revision: 1, expectedAdoption: store.summary().adoptions[a], operationId: randomUUID() }), (e) => e.category === "revision-unavailable");
    releaseLock(ws, token);
    // other version / unknown key / corrupt / oversize / foreign entry / link: refused, nothing written
    const variants = [
      ["unsupported", () => writeFileSync(join(store_, "ledger.json"), JSON.stringify({ ...JSON.parse(ledger), version: 2 }))],
      ["corrupt", () => writeFileSync(join(store_, "ledger.json"), JSON.stringify({ ...JSON.parse(ledger), extra: 1 }))],
      ["corrupt", () => writeFileSync(join(store_, "ledger.json"), "{not json")],
      ["corrupt", () => writeFileSync(join(store_, "ledger.json"), Buffer.alloc(LIMITS.ledgerBytes + 1, 32))],
      ["foreign", () => writeFileSync(join(store_, "notes.txt"), "mine")],
    ];
    for (const [state, damage] of variants) {
      writeFileSync(join(store_, "ledger.json"), ledger);
      rmSync(join(store_, "notes.txt"), { force: true });
      damage();
      const snapshot = readFileSync(join(store_, "ledger.json"));
      assert.equal(inspectMaterials(ws).state, state);
      const lock = acquireLock(ws);
      assert.equal(lock.token, undefined, `${state}: no lock taken`);
      const ro = createMaterialsStore({ workspace: ws, token: null, chat: fakeChat(a) });
      assert.equal(ro.summary().state, state);
      assert.throws(() => ro.preview(CHAT, 0, newScript()), (e) => e.category.startsWith("store-"));
      assert.deepEqual(readFileSync(join(store_, "ledger.json")), snapshot);
    }
    // the sidecar folder as a link is never followed
    const other = join(dir, "elsewhere");
    mkdirSync(other);
    rmSync(store_, { recursive: true });
    symlinkSync(other, store_);
    assert.equal(inspectMaterials(ws).state, "foreign");
    assert.equal(acquireLock(ws).token, undefined);
    assert.deepEqual(readdirSync(other), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("operation metadata is validated per kind with its references; a broken one makes the store read-only", () => {
  const { dir, ws, a, b } = setup();
  const file = join(ws, "script-materials", "ledger.json");
  try {
    const { store, token } = open(ws, a);
    const op = randomUUID();
    const m = store.commit({ candidateId: store.preview(CHAT, 0, newScript()).candidateId, operationId: op }).outcome.materialId;
    store.adopt(b, { materialId: m, revision: 1, expectedAdoption: null, operationId: randomUUID() });
    releaseLock(ws, token);
    const good = readFileSync(file);
    const damage = [
      // a valid-shaped reference to a material that does not exist
      (l) => (l.operations[op].outcome.adoption.from = { materialId: randomUUID(), revision: 1, operationId: op }),
      (l) => (l.operations[op].request.extra = 1),
      (l) => (l.operations[op].request.destination = { kind: "elsewhere" }),
      (l) => (l.operations[op].outcome.material = "deleted"),
      (l) => (l.operations[op].kind = "adopt"),
      (l) => (l.materials[0].revisions[0].operationId = randomUUID()),
      (l) => (l.operations[op].outcome.adoption.to.revision = 2),
      // wrong types where later passes look inside: corrupt, never a crash
      (l) => (l.materials[0].revisions = null),
      (l) => (l.materials[0].revisions = "r1"),
      (l) => (l.materials[0] = null),
      (l) => (l.operations[op].outcome = null),
      (l) => (l.operations[op].request = []),
      (l) => (l.operations[op] = 7),
      (l) => (l.adoptions[b] = null),
    ];
    for (const d of damage) {
      const l = JSON.parse(good);
      d(l);
      writeFileSync(file, JSON.stringify(l));
      const bytes = readFileSync(file);
      assert.equal(inspectMaterials(ws).state, "corrupt", d.toString());
      const s = createMaterialsStore({ workspace: ws, token: acquireLock(ws).token ?? null, chat: fakeChat(a) });
      assert.throws(() => s.undo(op, { operationId: randomUUID() }), (e) => e.category === "store-corrupt");
      assert.deepEqual(readFileSync(file), bytes, "nothing written");
      rmSync(join(ws, "script-materials", ".lock"), { force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unchanged import or an undo never points a film at an unavailable revision", () => {
  const { dir, ws, a, b } = setup();
  const { store, token } = open(ws, a);
  const file = join(ws, "script-materials", "ledger.json");
  try {
    const m = store.commit({ candidateId: store.preview(CHAT, 0, newScript("T", false)).candidateId, operationId: randomUUID() }).outcome.materialId;
    const same = { destination: { kind: "revise", materialId: m, expectedLatest: 1 }, adopt: true, expectedAdoption: null };
    const before = store.preview(CHAT, 0, same); // taken while the text is still there
    // film B uses revision 1, then moves to revision 2; revision 1's text then disappears
    const opB1 = randomUUID();
    store.adopt(b, { materialId: m, revision: 1, expectedAdoption: null, operationId: opB1 });
    const v2 = createMaterialsStore({ workspace: ws, token, chat: fakeChat(a, "Bản 2\n") });
    v2.commit({ candidateId: v2.preview(CHAT, 0, { destination: { kind: "revise", materialId: m, expectedLatest: 1 }, adopt: false, expectedAdoption: null }).candidateId, operationId: randomUUID() });
    const opB2 = randomUUID();
    store.adopt(b, { materialId: m, revision: 2, expectedAdoption: store.summary().adoptions[b], operationId: opB2 });
    const rev1 = inspectMaterials(ws).ledger.materials[0].revisions[0];
    rmSync(join(ws, "script-materials", "revisions", `${rev1.sha256}.txt`));
    const ledger = readFileSync(file);
    assert.throws(() => store.undo(opB2, { operationId: randomUUID() }), (e) => e.category === "revision-unavailable");
    assert.deepEqual(readFileSync(file), ledger, "nothing written");
    // an identical revise is "unchanged" and points at the latest revision's file: missing => refused
    const v3 = createMaterialsStore({ workspace: ws, token, chat: fakeChat(a, "Lone\n") });
    const lone = v3.commit({ candidateId: v3.preview(CHAT, 0, newScript("Lone", false)).candidateId, operationId: randomUUID() }).outcome.materialId;
    const pending = v3.preview(CHAT, 0, { destination: { kind: "revise", materialId: lone, expectedLatest: 1 }, adopt: true, expectedAdoption: null });
    assert.equal(pending.effect.material, "unchanged");
    rmSync(join(ws, "script-materials", "revisions", `${sha(Buffer.from("Lone\n"))}.txt`));
    const ledger2 = readFileSync(file);
    assert.throws(() => v3.commit({ candidateId: pending.candidateId, operationId: randomUUID() }), (e) => e.category === "revision-unavailable");
    assert.throws(() => v3.preview(CHAT, 0, { destination: { kind: "revise", materialId: lone, expectedLatest: 1 }, adopt: true, expectedAdoption: null }), (e) => e.category === "revision-unavailable");
    assert.deepEqual(readFileSync(file), ledger2, "nothing written");
    assert.equal(store.summary().adoptions[a], undefined);
    assert.equal(before.effect.material, "unchanged");
  } finally {
    releaseLock(ws, token);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one writer: the lock is exclusive, released only by its owner, and recovered only for a dead local process", () => {
  const { dir, ws } = setup();
  try {
    const first = acquireLock(ws);
    assert.ok(first.token);
    const second = acquireLock(ws);
    assert.equal(second.held, "present");
    releaseLock(ws, "not-ours");
    assert.equal(acquireLock(ws).held, "present");
    const dead = () => {
      throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    };
    assert.equal(unlock(ws, first.token).ok, false, "this process is alive");
    assert.match(unlock(ws, first.token, { probe: () => { throw Object.assign(new Error(), { code: "EPERM" }); } }).reason, /cannot tell/);
    assert.match(unlock(ws, first.token, { probe: dead, host: "other-host" }).reason, /another computer/);
    assert.match(unlock(ws, "wrong", { probe: dead }).reason, /token/);
    assert.equal(unlock(ws, first.token, { probe: dead }).ok, true);
    assert.ok(acquireLock(ws).token);
    // an unreadable lock is never guessed dead
    writeFileSync(join(ws, "script-materials", ".lock"), "garbage");
    assert.equal(acquireLock(ws).held, "invalid");
    assert.match(unlock(ws, first.token, { probe: dead }).reason, /not a valid lock/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a full ledger refuses new operations but still replays", () => {
  const { dir, ws, a } = setup();
  const { store, token } = open(ws, a);
  try {
    const p = store.preview(CHAT, 0, newScript());
    const op = randomUUID();
    store.commit({ candidateId: p.candidateId, operationId: op });
    const size = statSync(join(ws, "script-materials", "ledger.json")).size;
    const small = createMaterialsStore({ workspace: ws, token, chat: fakeChat(a, "more\n"), limits: { ...LIMITS, ledgerBytes: size + 10 } });
    const before = readFileSync(join(ws, "script-materials", "ledger.json"));
    assert.throws(() => small.commit({ candidateId: small.preview(CHAT, 0, newScript("y", false)).candidateId, operationId: randomUUID() }), (e) => e.category === "ledger-full");
    assert.deepEqual(readFileSync(join(ws, "script-materials", "ledger.json")), before);
    assert.equal(small.commit({ candidateId: p.candidateId, operationId: op }).replayed, true);
  } finally {
    releaseLock(ws, token);
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- HTTP ------------------------------------------------------------------------------------------------------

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

test("the companion serves materials behind its code with ids only", async () => {
  const { dir, ws, a, b } = setup();
  const { store, token } = open(ws, a);
  const port = await freePort();
  const { server, code } = createCompanion({ workspace: ws, port, origins: [ORIGIN], materials: store });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  try {
    assert.equal((await call(port, { path: "/v1/film-companion" })).json.materials, true);
    assert.equal((await call(port, { path: "/v1/script-materials" })).status, 401);
    const empty = await call(port, { path: "/v1/script-materials", code });
    assert.deepEqual([empty.json.materials.state, empty.json.materials.writable], ["ok", true]);
    const pv = await call(port, { method: "POST", path: `/v1/chats/${CHAT}/turns/0/import-preview`, code, body: JSON.stringify(newScript()) });
    assert.equal(pv.json.preview?.text, REPLY, JSON.stringify(pv.json));
    const op = randomUUID();
    const done = await call(port, { method: "POST", path: "/v1/script-materials/commit", code, body: JSON.stringify({ candidateId: pv.json.preview.candidateId, operationId: op }) });
    const m = done.json.operation.outcome.materialId;
    assert.equal((await call(port, { path: `/v1/script-materials/${m}/revisions/1`, code })).json.text, REPLY);
    const adopt = await call(port, { method: "POST", path: `/v1/films/${b}/script`, code, body: JSON.stringify({ materialId: m, revision: 1, expectedAdoption: null, operationId: randomUUID() }) });
    assert.equal(adopt.json.operation.outcome.adoption.filmId, b);
    assert.equal((await call(port, { path: `/v1/script-operations/${op}`, code })).json.operation.outcome.materialId, m);
    assert.equal((await call(port, { path: `/v1/script-operations/${randomUUID()}`, code })).json.error, "operation-unknown");
    const undo = await call(port, { method: "POST", path: `/v1/script-operations/${op}/undo`, code, body: JSON.stringify({ operationId: randomUUID() }) });
    assert.equal(undo.json.operation.outcome.adoption.to, null);
    for (const [path, body] of [["/v1/script-materials/commit", { candidateId: pv.json.preview.candidateId, operationId: randomUUID(), text: "forged" }], [`/v1/chats/${CHAT}/turns/0/import-preview`, { ...newScript(), source: { filmId: a } }], ["/v1/script-materials/commit", "[1]"]]) {
      const r = await call(port, { method: "POST", path, code, body: typeof body === "string" ? body : JSON.stringify(body) });
      assert.deepEqual([r.status, r.json.error], [400, "bad-request"]);
    }
    assert.equal((await call(port, { path: "/v1/script-materials/../ledger.json", code })).status, 404);
  } finally {
    await new Promise((r) => server.close(r));
    releaseLock(ws, token);
    rmSync(dir, { recursive: true, force: true });
  }
});
