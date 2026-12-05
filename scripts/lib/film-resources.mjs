// Film resources (docs/FILM_RESOURCES.md): a workspace-local library of approved rig resources (character, setting,
// prop) and rig scenes, and which accepted scene revision each shot of a film uses. A sidecar store of the same kind as
// script-materials/ with its own ledger, lock and immutable content; format-1 manifests and the script and shot-plan
// stores are never changed (they are only read, to pin a binding to the plan and script it was made for).
//
//   <workspace>/film-resources/ledger.json          metadata, replaced by one rename (the publication point)
//   <workspace>/film-resources/blobs/<sha256>.json   canonical JSON of one resource or scene revision, written once
//   <workspace>/film-resources/.lock                 the running companion's writer lock
import { createHash, randomUUID } from "node:crypto";
import * as nodeFs from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectWorkspace } from "./film-project.mjs";
import { canonical, exact, fsyncDir, inspectMaterials, isObject, kind, MaterialsError, PLANS, publishRevision, readRevision, SCRIPTS, writeTemp } from "./script-materials.mjs";
import { planDrafts } from "../../apps/web/src/lib/plan-shots.mjs";
import { canonicalJson, castProblems, composeDesign, KEY, kitProblems, LIMITS as KIT, motionDiagnostics, resourceProblems, ROLES, sceneProblems, stillScene } from "../../apps/web/src/lib/rig-kit.mjs";

export const RESOURCES = Object.freeze({ dir: "film-resources", format: "dyl-film-resources", lockFormat: "dyl-film-resources-lock", source: "resource" });
export const LEDGER_FILE = "ledger.json";
export const BLOBS_DIR = "blobs";
export const LOCK_FILE = ".lock";
export const LIMITS = { ledgerBytes: 4 * 1024 * 1024, entries: KIT.kitResources + KIT.kitScenes, shots: 60, candidates: 8, candidateMs: 15 * 60_000 };
// The built-in kit ships with the app; a released file is never edited (a new version is a new file).
export const BUILTIN_KIT = Object.freeze({ id: "sample-paper-room@1", path: fileURLToPath(new URL("../../resources/rig-kits/sample-paper-room-v1.json", import.meta.url)) });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;
const TMP = /^\.tmp-[0-9a-f-]{36}$/;
const LEDGER_TMP = /^ledger\.json\.tmp-[0-9a-f-]{36}$/;
const KINDS = ["character", "setting", "prop", "scene"];
export const ROLE_KIND = { character: "character", setting: "setting", sheet: "prop", arm: "prop" };
// A shot's cast as the browser chooses it: role -> exact {itemId, revision}; character, setting and sheet required, arm
// optional. Only references: the kind, rig, hash and content are resolved here from the approved revision.
const REQUIRED_ROLES = ["character", "setting", "sheet"];
export function castRefs(v) {
  if (!isObject(v) || !Object.keys(v).every((k) => Object.hasOwn(ROLE_KIND, k)) || !REQUIRED_ROLES.every((k) => Object.hasOwn(v, k))) return null;
  const out = {};
  for (const role of Object.keys(ROLE_KIND)) {
    if (!Object.hasOwn(v, role)) continue;
    const x = v[role];
    if (!exact(x, ["itemId", "revision"]) || typeof x.itemId !== "string" || !UUID.test(x.itemId) || !Number.isInteger(x.revision) || x.revision < 1 || x.revision > 1_000_000) return null;
    out[role] = { itemId: x.itemId, revision: x.revision };
  }
  return out;
}
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const decode = (bytes) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
const titleOk = (t) => typeof t === "string" && t.isWellFormed() && /\S/.test(t) && t.length <= KIT.titleChars;
const shotOk = (n) => Number.isInteger(n) && n >= 1 && n <= LIMITS.shots;
const pinOk = (p) => exact(p, ["role", "itemId", "revision", "sha256"]) && Object.hasOwn(ROLE_KIND, p.role) && UUID.test(p.itemId) && Number.isInteger(p.revision) && p.revision >= 1 && SHA.test(p.sha256);
const textPinOk = (p) => exact(p, ["materialId", "revision", "sha256"]) && UUID.test(p.materialId) && Number.isInteger(p.revision) && p.revision >= 1 && SHA.test(p.sha256);
const bindingOk = (b) => exact(b, ["itemId", "revision", "sha256", "plan", "script", "operationId"]) && UUID.test(b.itemId) && Number.isInteger(b.revision) && b.revision >= 1 && SHA.test(b.sha256) && textPinOk(b.plan) && textPinOk(b.script) && UUID.test(b.operationId);
// The drawn default chosen explicitly (or restored by Undo): a recorded choice with its own identity, so "never chosen"
// (no entry) and every later choice can be told apart (no ABA through null).
const defaultOk = (b) => exact(b, ["default", "plan", "operationId"]) && b.default === true && textPinOk(b.plan) && UUID.test(b.operationId);
// What Undo of a bind records: the bind's previous choice (or the drawn default for a first choice), as a new choice
// made by the undo operation itself.
const restored = (bindOutcome, operationId) => (bindOutcome.from && !bindOutcome.from.default ? { ...bindOutcome.from, operationId } : { default: true, plan: (bindOutcome.from ?? bindOutcome.to).plan, operationId });
const sameBinding = (a, b) => ((a ?? null) === null ? (b ?? null) === null : !!b && canonical(a) === canonical(b));
// Where approved content came from: the app's own kit file, or a kit file the owner chose (same format only).
// A scene proposed by an assistant: the completed scene-data turn it came from, as the chat host recorded it. Only
// scene revisions can have this source; approved resources stay kit-import/upload.
export const SCENE_TASK = "scene-data@1";
const chatSourceOk = (s) => exact(s, ["kind", "filmId", "chatId", "turnIndex", "responseLanguage", "replySha256", "completedAt", "task"]) && s.kind === "chat-reply" && UUID.test(s.filmId) && typeof s.chatId === "string" && /^[A-Za-z0-9_-]{24}$/.test(s.chatId) && Number.isInteger(s.turnIndex) && s.turnIndex >= 0 && ["en", "vi"].includes(s.responseLanguage) && SHA.test(s.replySha256) && typeof s.completedAt === "string" && s.task === SCENE_TASK;
// A script or plan as a film selected it: content and the selecting operation (so choosing it again is a change).
const selectionPinOk = (p) => exact(p, ["materialId", "revision", "sha256", "operationId"]) && UUID.test(p.materialId) && Number.isInteger(p.revision) && p.revision >= 1 && SHA.test(p.sha256) && UUID.test(p.operationId);
const sourceOk = (s) => (exact(s, ["kind", "kit", "kitSha256"]) && s.kind === "kit-import" && typeof s.kit === "string" && /^[a-z0-9-]{1,40}@[0-9]{1,4}$/.test(s.kit) && SHA.test(s.kitSha256)) || (exact(s, ["kind", "kitSha256"]) && s.kind === "upload" && SHA.test(s.kitSha256));

// ---- reading (never writes, never follows links) -------------------------------------------------------------------

// Never throws: a ledger damaged in a way the checks did not foresee is reported as corrupt, not as a crash.
function ledgerProblems(l, workspaceId) {
  try {
    return ledgerProblemsUnguarded(l, workspaceId);
  } catch {
    return ["ledger: unreadable structure"];
  }
}
function ledgerProblemsUnguarded(l, workspaceId) {
  const p = [];
  if (!exact(l, ["format", "version", "workspaceId", "seq", "items", "bindings", "operations"])) return ["ledger: unexpected fields"];
  if (l.workspaceId !== workspaceId) p.push("ledger: belongs to another workspace");
  if (!Number.isInteger(l.seq) || l.seq < 1) p.push("ledger: bad seq");
  if (!Array.isArray(l.items) || !isObject(l.bindings) || !isObject(l.operations)) return [...p, "ledger: bad collections"];
  const ids = new Set(), keys = new Set();
  for (const it of l.items) {
    if (!exact(it, ["id", "kind", "key", "title", "createdAt", "revisions"]) || !UUID.test(it.id) || ids.has(it.id) || !KINDS.includes(it.kind) || typeof it.key !== "string" || !KEY.test(it.key) || keys.has(it.key) || !titleOk(it.title) || typeof it.createdAt !== "string" || !Array.isArray(it.revisions) || !it.revisions.length) {
      p.push("ledger: bad item");
      continue;
    }
    ids.add(it.id);
    keys.add(it.key);
    const max = it.kind === "scene" ? KIT.sceneBytes : KIT.resourceBytes;
    it.revisions.forEach((r, i) => {
      const pins = it.kind === "scene" ? Array.isArray(r?.pins) && r.pins.length >= 3 && r.pins.length <= 4 && r.pins.every(pinOk) && new Set(r.pins.map((x) => x.role)).size === r.pins.length && ["character", "setting", "sheet"].every((role) => r.pins.some((x) => x.role === role)) : Array.isArray(r?.pins) && r.pins.length === 0;
      if (!exact(r, ["n", "sha256", "bytes", "createdAt", "operationId", "source", "pins"]) || r.n !== i + 1 || !SHA.test(r.sha256) || !Number.isInteger(r.bytes) || r.bytes < 1 || r.bytes > max || typeof r.createdAt !== "string" || !UUID.test(r.operationId) || !(sourceOk(r.source) || (it.kind === "scene" && chatSourceOk(r.source))) || !pins) p.push(`ledger: bad revision ${it.id}/${i + 1}`);
    });
  }
  for (const [id, op] of Object.entries(l.operations)) if (!UUID.test(id) || !exact(op, ["kind", "at", "request", "outcome"]) || !isObject(op.request) || !isObject(op.outcome)) p.push(`ledger: bad operation ${id}`);
  // cross-references below rely on these shapes
  if (p.length) return p;
  const item = (id) => l.items.find((x) => x.id === id);
  const rev = (id, n) => item(id)?.revisions[n - 1];
  for (const it of l.items) for (const r of it.revisions) for (const pin of r.pins) if (item(pin.itemId)?.kind !== ROLE_KIND[pin.role] || rev(pin.itemId, pin.revision)?.sha256 !== pin.sha256) p.push(`ledger: revision ${it.id}/${r.n} pins a missing resource`);
  const bindingRef = (b) => b === null || ((defaultOk(b) || (bindingOk(b) && item(b.itemId)?.kind === "scene" && rev(b.itemId, b.revision)?.sha256 === b.sha256)) && Object.hasOwn(l.operations, b.operationId));
  for (const [film, shots] of Object.entries(l.bindings)) {
    if (!UUID.test(film) || !isObject(shots) || !Object.keys(shots).length) {
      p.push(`ledger: bad bindings for ${film}`);
      continue;
    }
    for (const [n, b] of Object.entries(shots)) if (!/^[1-9][0-9]?$/.test(n) || !shotOk(Number(n)) || b === null || !bindingRef(b)) p.push(`ledger: bad binding ${film}/${n}`);
  }
  for (const [id, op] of Object.entries(l.operations)) if (!operationOk(l, id, op, item, bindingRef)) p.push(`ledger: bad operation ${id}`);
  // the cross-check below reads operation outcomes: only once every operation has its exact shape
  if (p.length) return p;
  // every revision was made by the recorded publish that names it
  for (const it of l.items)
    for (const r of it.revisions) {
      const op = l.operations[r.operationId];
      const made = op?.kind === "publish" ? r.source.kind !== "chat-reply" && op.outcome.items.some((x) => x.itemId === it.id && x.revision === r.n && x.effect !== "unchanged") : op?.kind === "accept" && r.source.kind === "chat-reply" && op.outcome.itemId === it.id && op.outcome.revision === r.n && op.outcome.effect !== "unchanged";
      if (!made) p.push(`ledger: revision ${it.id}/${r.n} has no matching publish`);
    }
  return p;
}

function operationOk(l, id, op, item, bindingRef) {
  if (typeof op.at !== "string") return false;
  const q = op.request, o = op.outcome;
  if (op.kind === "publish") {
    if (!exact(q, ["candidateId", "source", "entries"]) || !UUID.test(q.candidateId) || !sourceOk(q.source) || !Array.isArray(q.entries) || !q.entries.length || q.entries.length > LIMITS.entries) return false;
    if (!exact(o, ["items"]) || !Array.isArray(o.items) || o.items.length !== q.entries.length) return false;
    return q.entries.every((e, i) => {
      const x = o.items[i];
      if (!exact(e, ["kind", "key", "title", "sha256", "bytes", "expectedLatest"]) || !KINDS.includes(e.kind) || typeof e.key !== "string" || !KEY.test(e.key) || !titleOk(e.title) || !SHA.test(e.sha256) || !Number.isInteger(e.bytes) || !Number.isInteger(e.expectedLatest) || e.expectedLatest < 0) return false;
      if (!exact(x, ["itemId", "revision", "effect"]) || !["created", "revised", "unchanged"].includes(x.effect)) return false;
      const it = item(x.itemId), r = it?.revisions[x.revision - 1];
      return !!r && it.key === e.key && it.kind === e.kind && r.sha256 === e.sha256 && (x.effect === "unchanged") === (r.operationId !== id);
    });
  }
  if (op.kind === "accept") {
    const e = q.entry;
    if (!exact(q, ["candidateId", "source", "entry", "filmId", "shotNumber", "plan", "script", "expected"]) || !UUID.test(q.candidateId) || !chatSourceOk(q.source) || !UUID.test(q.filmId) || q.source.filmId !== q.filmId || !shotOk(q.shotNumber) || !selectionPinOk(q.plan) || !selectionPinOk(q.script) || !(q.expected === null || UUID.test(q.expected))) return false;
    if (!exact(e, ["key", "title", "sha256", "bytes", "expectedLatest"]) || typeof e.key !== "string" || !KEY.test(e.key) || !titleOk(e.title) || !SHA.test(e.sha256) || !Number.isInteger(e.bytes) || !Number.isInteger(e.expectedLatest) || e.expectedLatest < 0) return false;
    if (!exact(o, ["itemId", "revision", "effect", "filmId", "shotNumber", "from", "to"]) || !["created", "revised", "unchanged"].includes(o.effect) || !bindingRef(o.from) || !bindingRef(o.to)) return false;
    const it = item(o.itemId), r = it?.revisions[o.revision - 1];
    if (!r || it.kind !== "scene" || it.key !== e.key || r.sha256 !== e.sha256 || (o.effect === "unchanged") !== (r.operationId !== id)) return false;
    return o.filmId === q.filmId && o.shotNumber === q.shotNumber && !!o.to && !o.to.default && o.to.itemId === o.itemId && o.to.revision === o.revision && o.to.operationId === id && canonical(o.to.plan) === canonical({ materialId: q.plan.materialId, revision: q.plan.revision, sha256: q.plan.sha256 });
  }
  if (!exact(o, ["filmId", "shotNumber", "from", "to"]) || !bindingRef(o.from) || !bindingRef(o.to)) return false;
  if (op.kind === "bind") {
    const sceneOk = q.scene === null || (exact(q.scene, ["itemId", "revision"]) && UUID.test(q.scene.itemId) && Number.isInteger(q.scene.revision));
    if (!exact(q, ["filmId", "shotNumber", "scene", "plan", "expected"]) || !UUID.test(q.filmId) || !shotOk(q.shotNumber) || !sceneOk || !textPinOk(q.plan) || !(q.expected === null || UUID.test(q.expected))) return false;
    if (o.filmId !== q.filmId || o.shotNumber !== q.shotNumber) return false;
    if (o.to === null || o.to.operationId !== id || canonical(o.to.plan) !== canonical(q.plan)) return false;
    return q.scene === null ? o.to.default === true : !o.to.default && o.to.itemId === q.scene.itemId && o.to.revision === q.scene.revision && o.to.operationId === id && canonical(o.to.plan) === canonical(q.plan);
  }
  if (op.kind === "undo") {
    if (!exact(q, ["target"]) || !UUID.test(q.target)) return false;
    const t = l.operations[q.target];
    if (!t || (t.kind !== "bind" && t.kind !== "accept") || !isObject(t.outcome) || !isObject(t.outcome.to)) return false;
    return o.filmId === t.outcome.filmId && o.shotNumber === t.outcome.shotNumber && sameBinding(o.from, t.outcome.to) && sameBinding(o.to, restored(t.outcome, id));
  }
  return false;
}

const emptyLedger = (workspaceId) => ({ format: RESOURCES.format, version: 1, workspaceId, seq: 0, items: [], bindings: {}, operations: {} });

// The store's state: absent | ok | foreign | unsupported | corrupt, with the ledger when ok and, per revision
// ("<itemId>/<n>"), whether its blob is there with the recorded size and hash.
export function inspectResources(workspace, { fs = nodeFs } = {}) {
  const root = resolve(workspace);
  const dir = join(root, RESOURCES.dir);
  const out = { state: "absent", problems: [], warnings: [], ledger: null, blobs: {}, path: dir };
  const ws = inspectWorkspace(root);
  if (!ws.ok) return { ...out, state: "corrupt", problems: ["the film workspace is not valid"] };
  out.workspaceId = ws.workspace.id;
  out.films = new Set(ws.films.map((f) => f.id));
  const k = kind(fs, dir);
  if (k === "missing") return { ...out, ledger: emptyLedger(out.workspaceId) };
  if (k !== "dir") return { ...out, state: "foreign", problems: [`${RESOURCES.dir} is a ${k}, not a folder (links are not followed)`] };
  const names = fs.readdirSync(dir);
  const unknown = names.filter((n) => ![LEDGER_FILE, BLOBS_DIR, LOCK_FILE].includes(n) && !TMP.test(n) && !LEDGER_TMP.test(n));
  if (unknown.length) return { ...out, state: "foreign", problems: [`${RESOURCES.dir} contains entries this store did not make: ${unknown.slice(0, 5).join(", ")}`] };
  for (const n of names.filter((x) => TMP.test(x) || LEDGER_TMP.test(x))) out.warnings.push(`${RESOURCES.dir}/${n}: unfinished write (kept)`);
  const blobDir = join(dir, BLOBS_DIR);
  const bk = kind(fs, blobDir);
  if (bk !== "missing" && bk !== "dir") return { ...out, state: "foreign", problems: [`${BLOBS_DIR} is a ${bk}, not a folder`] };
  const lk = kind(fs, join(dir, LEDGER_FILE));
  if (lk === "missing") return { ...out, state: "ok", ledger: emptyLedger(out.workspaceId) };
  if (lk !== "file") return { ...out, state: "corrupt", problems: [`${LEDGER_FILE} is a ${lk}`] };
  if (fs.lstatSync(join(dir, LEDGER_FILE)).size > LIMITS.ledgerBytes) return { ...out, state: "corrupt", problems: [`${LEDGER_FILE} is larger than ${LIMITS.ledgerBytes} bytes`] };
  let l;
  try {
    l = JSON.parse(decode(fs.readFileSync(join(dir, LEDGER_FILE))));
  } catch {
    return { ...out, state: "corrupt", problems: [`${LEDGER_FILE} is not valid UTF-8 JSON`] };
  }
  if (!isObject(l) || l.format !== RESOURCES.format || l.version !== 1) return { ...out, state: "unsupported", problems: [`${LEDGER_FILE} has format ${JSON.stringify(l?.format)} version ${JSON.stringify(l?.version)}`] };
  const problems = ledgerProblems(l, out.workspaceId);
  if (problems.length) return { ...out, state: "corrupt", problems };
  for (const it of l.items)
    for (const r of it.revisions) {
      const file = join(blobDir, `${r.sha256}.json`);
      const ok = bk === "dir" && kind(fs, file) === "file" && fs.lstatSync(file).size === r.bytes && sha256(fs.readFileSync(file)) === r.sha256;
      out.blobs[`${it.id}/${r.n}`] = ok;
      if (!ok) out.warnings.push(`revision ${it.id}/${r.n} is unavailable (missing or changed)`);
    }
  for (const film of Object.keys(l.bindings)) if (!out.films.has(film)) out.warnings.push(`scenes are chosen for film ${film}, which is not in the workspace`);
  return { ...out, state: "ok", ledger: l };
}

// The content of one available revision: read with bounds, checked against its hash, parsed and validated again.
function readContent(r, itemId, n, fs) {
  const it = r.ledger.items.find((x) => x.id === itemId);
  const rev = it?.revisions[n - 1];
  if (!rev) throw new MaterialsError("not-found", 404);
  if (!r.blobs[`${itemId}/${n}`]) throw new MaterialsError("revision-unavailable");
  const file = join(r.path, BLOBS_DIR, `${rev.sha256}.json`);
  if (kind(fs, file) !== "file" || fs.lstatSync(file).size !== rev.bytes) throw new MaterialsError("revision-unavailable");
  const bytes = fs.readFileSync(file);
  if (bytes.length !== rev.bytes || sha256(bytes) !== rev.sha256) throw new MaterialsError("revision-unavailable");
  let v;
  try {
    v = JSON.parse(decode(bytes));
  } catch {
    throw new MaterialsError("revision-unavailable");
  }
  const bad = it.kind === "scene" ? sceneProblems(v) : resourceProblems(v);
  if (bad.length || v.key !== it.key || (it.kind !== "scene" && v.kind !== it.kind)) throw new MaterialsError("revision-unavailable");
  return v;
}

// ---- kits: validation and the effect of publishing them ----------------------------------------------------------

// A kit's entries, each with its canonical bytes and hash. Nothing outside the subset gets this far.
export function kitEntries(kit) {
  const bytes = Buffer.from(canonicalJson(kit), "utf8");
  const problems = kitProblems(kit, bytes.length);
  if (problems.length) throw new MaterialsError("kit-invalid", 422, { problems: problems.slice(0, 10) });
  const entry = (kindName, content, max) => {
    const b = Buffer.from(canonicalJson(content), "utf8");
    if (b.length > max) throw new MaterialsError("kit-invalid", 422, { problems: [`${content.key}: larger than ${max} bytes`] });
    return { kind: kindName, key: content.key, title: content.title, content, bytes: b, sha256: sha256(b) };
  };
  return { kitSha256: sha256(bytes), entries: [...kit.resources.map((x) => entry(x.kind, x, KIT.resourceBytes)), ...kit.scenes.map((x) => entry("scene", x, KIT.sceneBytes))] };
}

// What publishing these entries would do against a store snapshot: each entry's effect, and each scene's cast resolved
// to exact pins (in the same kit or among available library revisions) and checked frame by frame. `expected` (the
// latest revision numbers seen at preview) turns any change since into `stale`.
function planEntries(r, entries, fs, expected = null) {
  const ledger = r.ledger;
  const planned = entries.map((e) => {
    const it = ledger.items.find((x) => x.key === e.key);
    if (!it) return { ...e, effect: "created", itemId: null, latest: 0 };
    if (it.kind !== e.kind) throw new MaterialsError("key-conflict");
    const last = it.revisions.at(-1);
    if (last.sha256 !== e.sha256) return { ...e, effect: "revised", itemId: it.id, latest: it.revisions.length };
    // "unchanged" points at the existing revision: it must still be there, exactly
    if (!r.blobs[`${it.id}/${last.n}`]) throw new MaterialsError("revision-unavailable");
    return { ...e, effect: "unchanged", itemId: it.id, latest: it.revisions.length };
  });
  if (expected && planned.some((e, i) => e.latest !== expected[i])) throw new MaterialsError("stale");
  for (const e of planned.filter((x) => x.kind === "scene")) {
    const cast = {}, pins = [];
    for (const [role, ref] of Object.entries(e.content.cast)) {
      const index = planned.findIndex((x) => x.kind === ROLE_KIND[role] && x.key === ref.key && x.sha256 === ref.sha256);
      if (index >= 0) {
        cast[role] = planned[index].content;
        pins.push({ role, index });
        continue;
      }
      const it = ledger.items.find((x) => x.key === ref.key && x.kind === ROLE_KIND[role]);
      const rv = it?.revisions.find((x) => x.sha256 === ref.sha256 && r.blobs[`${it.id}/${x.n}`]);
      if (!rv) throw new MaterialsError("pin-unavailable");
      cast[role] = readContent(r, it.id, rv.n, fs);
      pins.push({ role, itemId: it.id, revision: rv.n, sha256: rv.sha256 });
    }
    const problems = castProblems(e.content, cast);
    if (problems.length) throw new MaterialsError("kit-invalid", 422, { problems: problems.slice(0, 10) });
    e.pins = pins.sort((a, b) => a.role.localeCompare(b.role));
  }
  return planned;
}

// publish: every entry of one kit becomes a new item or revision in ONE ledger change, or nothing does.
function applyPublish(ledger, operationId, source, planned, at) {
  const next = structuredClone(ledger);
  const items = planned.map((e) => {
    if (e.effect === "unchanged") return { itemId: e.itemId, revision: e.latest, effect: e.effect };
    let it = e.itemId && next.items.find((x) => x.id === e.itemId);
    if (!it) {
      it = { id: randomUUID(), kind: e.kind, key: e.key, title: e.title, createdAt: at, revisions: [] };
      next.items.push(it);
    }
    it.revisions.push({ n: it.revisions.length + 1, sha256: e.sha256, bytes: e.bytes.length, createdAt: at, operationId, source, pins: [] });
    return { itemId: it.id, revision: it.revisions.length, effect: e.effect };
  });
  planned.forEach((e, i) => {
    if (e.kind !== "scene" || e.effect === "unchanged") return;
    const rev = next.items.find((x) => x.id === items[i].itemId).revisions[items[i].revision - 1];
    rev.pins = e.pins.map((p) => (p.index === undefined ? p : { role: p.role, itemId: items[p.index].itemId, revision: items[p.index].revision, sha256: planned[p.index].sha256 }));
  });
  return { next, outcome: { items } };
}

function setBinding(next, filmId, shotNumber, to) {
  const shots = { ...(next.bindings[filmId] ?? {}) };
  if (to) shots[shotNumber] = to;
  else delete shots[shotNumber];
  if (Object.keys(shots).length) next.bindings[filmId] = shots;
  else delete next.bindings[filmId];
}
const usableBinding = (r, b) => !b || b.default === true || (!!r.blobs[`${b.itemId}/${b.revision}`] && r.ledger.items.find((x) => x.id === b.itemId).revisions[b.revision - 1].pins.every((p) => r.blobs[`${p.itemId}/${p.revision}`]));

// The rig of an available resource revision (what the cast picker filters by); null for scenes and unreadable content.
function rigOf(r, it, n, fs = nodeFs) {
  if (it.kind === "scene" || !r.blobs[`${it.id}/${n}`]) return null;
  try {
    return readContent(r, it.id, n, fs).rig;
  } catch {
    return null;
  }
}
// Per film, the operation of its most recently recorded binding that still holds a scene (a derived cast default,
// read-only). Recency is the ledger's own record order: operations are only ever appended to that object.
function recentScenes(ledger) {
  const order = Object.keys(ledger.operations);
  const out = {};
  for (const [film, shots] of Object.entries(ledger.bindings)) {
    let best = -1;
    for (const b of Object.values(shots)) {
      const i = b.default ? -1 : order.indexOf(b.operationId);
      if (i > best) [best, out[film]] = [i, b.operationId];
    }
  }
  return out;
}

// ---- the companion's store -----------------------------------------------------------------------------------------

// ---- scene data from a chat turn ------------------------------------------------------------------------------------

// What a film uses now, read-only from the script and plan stores: each with the operation that selected it, the
// plan's exact text, and the script the plan was made from (pinned into a binding as in `bind`).
function selection(root, fs, filmId) {
  const plans = inspectMaterials(root, { fs, store: PLANS });
  const a = plans.state === "ok" ? plans.ledger.adoptions[filmId] : null;
  if (!a) throw new MaterialsError("plan-not-selected");
  const planRev = plans.ledger.materials.find((m) => m.id === a.materialId).revisions[a.revision - 1];
  // a plan the owner typed names no script: scene work pinned to a script is refused, never given a stand-in script
  if (planRev.source.kind === "manual") throw new MaterialsError("plan-without-script");
  let planText;
  try {
    planText = readRevision(root, a.materialId, a.revision, { fs, store: PLANS });
  } catch {
    throw new MaterialsError("plan-unavailable");
  }
  const scripts = inspectMaterials(root, { fs, store: SCRIPTS });
  const sa = scripts.state === "ok" ? scripts.ledger.adoptions[filmId] : null;
  const sr = sa && scripts.ledger.materials.find((m) => m.id === sa.materialId).revisions[sa.revision - 1];
  if (!sa || !scripts.revisions[`${sa.materialId}/${sa.revision}`]) throw new MaterialsError("script-unavailable");
  return {
    plan: { materialId: a.materialId, revision: a.revision, sha256: planRev.sha256, operationId: a.operationId },
    planText,
    planScript: { materialId: planRev.source.script.materialId, revision: planRev.source.script.revision, sha256: planRev.source.script.sha256 },
    script: { materialId: sa.materialId, revision: sa.revision, sha256: sr.sha256, operationId: sa.operationId },
  };
}
const samePin = (a, b) => canonical(a) === canonical(b);

// The rig facts an assistant needs, as plain data: no art (SVG) is ever shared.
function rigFacts(content) {
  const d = content.data;
  if (content.rig === "paper-biped@1") return { scale: d.scale, stances: Object.keys(d.rig.stances), upperArm: d.rig.upperArm, forearm: d.rig.forearm, handGrip: d.rig.handGrip, shoulderFront: d.rig.shoulderFront, shoulderBack: d.rig.shoulderBack };
  if (content.rig === "paper-room@1") return { size: d.size, layers: d.layers.map((l) => ({ part: l.part, at: l.at, slot: l.slot })) };
  if (content.rig === "folded-sheet@1") return { scale: d.scale, anchors: d.anchors };
  return { scale: d.scale };
}

// A still, valid scene built from the approved resources: exact syntax and cast references, no story action. Shown
// only when it passes the same checks as any reply.
function exampleLines(contents) {
  const pick = (rig) => contents.find((x) => x.content.rig === rig);
  const example = stillScene({ character: pick("paper-biped@1"), setting: pick("paper-room@1"), sheet: pick("folded-sheet@1") });
  if (!example) return [];
  return ["Minimal valid example (syntax only: a still pose with no story; write this shot's own motion and key):", JSON.stringify(example)];
}

// The single JSON object of a reply: one ```json fenced block, or the whole reply as JSON. Anything else is refused.
// CRLF line ends and an upper-case JSON label are the same block; anything else stays refused.
function sceneJson(text) {
  const t = text.replace(/\r\n/g, "\n");
  const fences = [...t.matchAll(/```json[ \t]*\n([\s\S]*?)\n```/gi)];
  const raw = fences.length ? (fences.length === 1 ? fences[0][1] : null) : t.trim().startsWith("{") ? t.trim() : null;
  if (raw === null) throw new MaterialsError("scene-invalid", 422, { problems: [fences.length ? "reply: more than one ```json block" : "reply: this is prose (for example script text), not scene data: no ```json block with the scene"] });
  if (Buffer.byteLength(raw, "utf8") > KIT.sceneBytes) throw new MaterialsError("scene-invalid", 422, { problems: [`reply: the scene is larger than ${KIT.sceneBytes} bytes`] });
  try {
    const v = JSON.parse(raw);
    if (isObject(v)) return v;
  } catch {
    // reported below
  }
  throw new MaterialsError("scene-invalid", 422, { problems: ["reply: the block is not one valid JSON object"] });
}

// `chat`: the chat host (createChatHost), the only source of scene-data replies; null without chat.
export function createResourceStore({ workspace, token, chat = null, fs = nodeFs, now = () => new Date(), limits = LIMITS, kitFile = BUILTIN_KIT }) {
  const root = resolve(workspace);
  const dir = join(root, RESOURCES.dir);
  const candidates = new Map();
  const state = () => inspectResources(root, { fs });
  const usable = () => {
    const r = state();
    if (r.state !== "ok" && r.state !== "absent") throw new MaterialsError(r.state === "foreign" ? "store-foreign" : r.state === "unsupported" ? "store-unsupported" : "store-corrupt");
    return r;
  };
  const holds = () => {
    const file = join(dir, LOCK_FILE);
    if (!token || kind(fs, file) !== "file" || fs.lstatSync(file).size > 4096) return false;
    try {
      const l = JSON.parse(decode(fs.readFileSync(file)));
      return isObject(l) && l.format === RESOURCES.lockFormat && l.token === token;
    } catch {
      return false;
    }
  };

  // Records one operation durably, or replays it (same id and request) from the ledger before anything else.
  const record = (operationId, kindName, request, run) => {
    if (!UUID.test(operationId)) throw new MaterialsError("bad-request", 400);
    const r = usable();
    const known = r.ledger.operations[operationId];
    if (known) {
      if (known.kind !== kindName || canonical(known.request) !== canonical(request)) throw new MaterialsError("operation-conflict");
      return { operationId, kind: known.kind, at: known.at, outcome: known.outcome, replayed: true };
    }
    if (!holds()) throw new MaterialsError("read-only");
    const at = now().toISOString();
    const result = run(r, at);
    const next = result.next;
    next.seq = r.ledger.seq + 1;
    next.operations[operationId] = { kind: kindName, at, request, outcome: result.outcome };
    if (ledgerProblems(next, r.workspaceId).length) throw new MaterialsError("store-corrupt");
    const bytes = Buffer.from(`${JSON.stringify(next, null, 2)}\n`, "utf8");
    if (bytes.length > limits.ledgerBytes) throw new MaterialsError("ledger-full");
    if (kind(fs, dir) !== "dir") throw new MaterialsError("store-unavailable");
    // content first; until the ledger rename nothing is published and a failure leaves the accepted ledger as it was
    for (const blob of result.blobs ?? []) {
      try {
        publishRevision(fs, dir, blob.sha256, blob.bytes, { sub: BLOBS_DIR, ext: ".json" });
      } catch (e) {
        throw e instanceof MaterialsError ? e : new MaterialsError("write-failed", 500);
      }
    }
    const tmp = writeTemp(fs, dir, `${LEDGER_FILE}.tmp-${randomUUID()}`, bytes, 0o600);
    try {
      fs.renameSync(tmp, join(dir, LEDGER_FILE));
    } catch {
      fs.rmSync(tmp, { force: true });
      throw new MaterialsError("write-failed", 500);
    }
    try {
      fsyncDir(fs, dir);
    } catch {
      throw new MaterialsError("durability-unknown", 500, { operationId });
    }
    return { operationId, kind: kindName, at, outcome: result.outcome, replayed: false };
  };

  const sweep = () => {
    const t = now().getTime();
    for (const [id, c] of candidates) if (t - c.made > limits.candidateMs) candidates.delete(id);
  };
  // Holds a validated kit as a candidate; nothing is written. The answer shows exactly what approval would save.
  const stage = (kit, sourceOf) => {
    const { kitSha256, entries } = kitEntries(kit);
    const r = usable();
    const planned = planEntries(r, entries, fs);
    const source = sourceOf(kitSha256);
    const request = { candidateId: randomUUID(), source, entries: planned.map((e) => ({ kind: e.kind, key: e.key, title: e.title, sha256: e.sha256, bytes: e.bytes.length, expectedLatest: e.latest })) };
    sweep();
    while (candidates.size >= limits.candidates) candidates.delete(candidates.keys().next().value);
    candidates.set(request.candidateId, { request, entries, made: now().getTime() });
    return {
      candidateId: request.candidateId,
      title: kit.title,
      source,
      kit,
      entries: planned.map((e) => ({ kind: e.kind, key: e.key, title: e.title, sha256: e.sha256, bytes: e.bytes.length, effect: e.effect, itemId: e.itemId, revision: e.effect === "unchanged" ? e.latest : e.latest + 1 })),
    };
  };
  const film = (filmId) => {
    if (!UUID.test(filmId) || !state().films?.has(filmId)) throw new MaterialsError("film-not-found", 404);
  };

  const castContext = (r, sel, filmId, shotNumber, cast) => {
    const chosen = [], contents = [];
    for (const [role, c] of Object.entries(cast)) {
      const it = r.ledger.items.find((x) => x.id === c.itemId);
      const rev = it?.revisions[c.revision - 1];
      if (!rev || it.kind !== ROLE_KIND[role]) throw new MaterialsError("cast-invalid", 422, { problems: [`${role}: no approved ${ROLE_KIND[role]} item ${c.itemId} revision ${c.revision}`] });
      if (!r.blobs[`${it.id}/${rev.n}`]) throw new MaterialsError("pin-unavailable", 409, { problems: [`${role}: ${it.title} r${rev.n} is missing or changed on disk`] });
      const content = readContent(r, it.id, rev.n, fs);
      if (content.rig !== ROLES[role]) throw new MaterialsError("cast-invalid", 422, { problems: [`${role}: ${it.title} r${rev.n} is a ${content.rig} resource, not ${ROLES[role]}`] });
      contents.push({ content, ref: { key: it.key, sha256: rev.sha256 } });
      chosen.push({ role, itemId: it.id, revision: rev.n, sha256: rev.sha256, key: it.key, kind: it.kind, rig: content.rig, title: it.title, facts: rigFacts(content) });
    }
    const expected = r.ledger.bindings[filmId]?.[shotNumber]?.operationId ?? null;
    const text = [
      `Selected shot: ${shotNumber}`,
      `Shot plan: material ${sel.plan.materialId}, revision ${sel.plan.revision}, sha256 ${sel.plan.sha256}, selected by operation ${sel.plan.operationId}. Its text, exactly as stored:`,
      sel.planText,
      `Script: material ${sel.script.materialId}, revision ${sel.script.revision}, sha256 ${sel.script.sha256}, selected by operation ${sel.script.operationId} (its text is shared above).`,
      `This shot's current choice: ${expected ? `operation ${expected}` : "none yet"}.`,
      "Cast chosen by the owner for this shot (copy each role's key and sha256 into cast under the same role; the view is 16:9, the camera centres camera [x,y] in room pixels at zoom):",
      JSON.stringify(chosen.map(({ itemId, ...x }) => x), null, 1),
      `Only this cast exists for this shot: ${chosen.map((x) => `${x.role} = ${x.key}`).join(", ")}${cast.arm ? "" : " (no courier arm)"}. Do not use any other person, place or object. If the shot needs something this cast cannot show, do not substitute: answer only`,
      "```json\n{\"unsupported\": \"<what is missing, under 300 characters>\"}\n```",
      ...exampleLines(contents),
    ].join("\n");
    const resources = chosen.map(({ role, itemId, revision, sha256: sha, key, kind: k }) => ({ role, itemId, revision, sha256: sha, key, kind: k }));
    return { text, ref: { shotNumber, plan: sel.plan, script: sel.script, resources, expected, cast: Object.fromEntries(chosen.map((x) => [x.role, { itemId: x.itemId, revision: x.revision }])) } };
  };

  return {
    summary() {
      const r = state();
      if (r.state !== "ok" && r.state !== "absent") return { state: r.state, writable: false, problemCount: r.problems.length, items: [], bindings: {} };
      return {
        state: "ok",
        writable: holds(),
        items: r.ledger.items.map((it) => ({ id: it.id, kind: it.kind, key: it.key, title: it.title, createdAt: it.createdAt, revisions: it.revisions.map((x) => ({ n: x.n, sha256: x.sha256, bytes: x.bytes, createdAt: x.createdAt, available: !!r.blobs[`${it.id}/${x.n}`], source: x.source, pins: x.pins, rig: rigOf(r, it, x.n, fs) })) })),
        bindings: r.ledger.bindings,
        recentScene: recentScenes(r.ledger),
      };
    },
    revision(itemId, n) {
      if (!UUID.test(itemId) || !Number.isInteger(n) || n < 1) throw new MaterialsError("not-found", 404);
      return readContent(usable(), itemId, n, fs);
    },
    // The app's own kit, read from its fixed file and validated like any other kit.
    previewBuiltinKit(body) {
      if (!exact(body, [])) throw new MaterialsError("bad-request", 400);
      let kit;
      try {
        if (kind(fs, kitFile.path) !== "file" || fs.lstatSync(kitFile.path).size > KIT.kitBytes) throw new Error("kit file");
        kit = JSON.parse(decode(fs.readFileSync(kitFile.path)));
      } catch {
        throw new MaterialsError("kit-unavailable", 500);
      }
      return stage(kit, (kitSha256) => ({ kind: "kit-import", kit: kitFile.id, kitSha256 }));
    },
    // A kit file the owner chose in the app: the same format and checks; it is never trusted for being chosen.
    previewUpload(body) {
      if (!exact(body, ["kit"]) || !isObject(body.kit)) throw new MaterialsError("bad-request", 400);
      return stage(body.kit, (kitSha256) => ({ kind: "upload", kitSha256 }));
    },
    // Approval: publishes a previewed kit. A known operation replays from the ledger before any candidate lookup.
    commit(body) {
      if (!exact(body, ["candidateId", "operationId"]) || !UUID.test(body.candidateId) || !UUID.test(body.operationId)) throw new MaterialsError("bad-request", 400);
      const known = usable().ledger.operations[body.operationId];
      if (known) {
        if (known.kind !== "publish" || known.request.candidateId !== body.candidateId) throw new MaterialsError("operation-conflict");
        return { operationId: body.operationId, kind: known.kind, at: known.at, outcome: known.outcome, replayed: true };
      }
      sweep();
      const c = candidates.get(body.candidateId);
      if (!c || c.scene) throw new MaterialsError("candidate-unknown");
      const result = record(body.operationId, "publish", c.request, (r, at) => {
        const planned = planEntries(r, c.entries, fs, c.request.entries.map((e) => e.expectedLatest));
        const x = applyPublish(r.ledger, body.operationId, c.request.source, planned, at);
        return { ...x, blobs: planned.filter((e) => e.effect !== "unchanged").map((e) => ({ sha256: e.sha256, bytes: e.bytes })) };
      });
      candidates.delete(body.candidateId);
      return result;
    },
    // A shot of a film uses exactly this scene revision (or, with scene null, explicitly the drawn default, recorded as a
    // choice of its own). The film must use exactly `plan` now; the plan, the script it was made from, the scene and its cast must be readable.
    bind(filmId, body) {
      film(filmId);
      const sceneOk = body?.scene === null || (exact(body?.scene, ["itemId", "revision"]) && UUID.test(body.scene.itemId) && Number.isInteger(body.scene.revision) && body.scene.revision >= 1);
      if (!exact(body, ["shotNumber", "scene", "plan", "expected", "operationId"]) || !shotOk(body.shotNumber) || !sceneOk || !textPinOk(body.plan) || !(body.expected === null || UUID.test(body.expected))) throw new MaterialsError("bad-request", 400);
      const request = { filmId, shotNumber: body.shotNumber, scene: body.scene && { itemId: body.scene.itemId, revision: body.scene.revision }, plan: { materialId: body.plan.materialId, revision: body.plan.revision, sha256: body.plan.sha256 }, expected: body.expected };
      return record(body.operationId, "bind", request, (r) => {
        const next = structuredClone(r.ledger);
        const from = next.bindings[filmId]?.[request.shotNumber] ?? null;
        if ((from?.operationId ?? null) !== request.expected) throw new MaterialsError("stale");
        let to = { default: true, plan: request.plan, operationId: body.operationId };
        if (request.scene) {
          const plans = inspectMaterials(root, { fs, store: PLANS });
          const a = plans.state === "ok" ? plans.ledger.adoptions[filmId] : null;
          if (!a || a.materialId !== request.plan.materialId || a.revision !== request.plan.revision) throw new MaterialsError("plan-changed");
          const planRev = plans.ledger.materials.find((m) => m.id === a.materialId).revisions[a.revision - 1];
          if (planRev.sha256 !== request.plan.sha256 || !plans.revisions[`${a.materialId}/${a.revision}`]) throw new MaterialsError("plan-unavailable");
          let planText;
          try {
            planText = readRevision(root, a.materialId, a.revision, { fs, store: PLANS });
          } catch {
            throw new MaterialsError("plan-unavailable");
          }
          if (request.shotNumber > planDrafts(planText).drafts.length) throw new MaterialsError("shot-not-in-plan");
          const s = planRev.source.script;
          if (!s) throw new MaterialsError("plan-without-script");
          const scripts = inspectMaterials(root, { fs, store: SCRIPTS });
          const sr = scripts.state === "ok" ? scripts.ledger.materials.find((m) => m.id === s.materialId)?.revisions[s.revision - 1] : null;
          if (!sr || sr.sha256 !== s.sha256 || !scripts.revisions[`${s.materialId}/${s.revision}`]) throw new MaterialsError("script-unavailable");
          const it = next.items.find((x) => x.id === request.scene.itemId && x.kind === "scene");
          const rv = it?.revisions[request.scene.revision - 1];
          if (!rv) throw new MaterialsError("not-found", 404);
          to = { itemId: it.id, revision: rv.n, sha256: rv.sha256, plan: request.plan, script: { materialId: s.materialId, revision: s.revision, sha256: s.sha256 }, operationId: body.operationId };
          if (!usableBinding(r, to)) throw new MaterialsError("pin-unavailable");
        }
        setBinding(next, filmId, request.shotNumber, to);
        return { next, outcome: { filmId, shotNumber: request.shotNumber, from, to } };
      });
    },
    // Puts back what a shot used before a bind, only while that bind's choice is still the shot's current one.
    undo(target, body) {
      if (!UUID.test(target) || !exact(body, ["operationId"])) throw new MaterialsError("bad-request", 400);
      return record(body.operationId, "undo", { target }, (r) => {
        const next = structuredClone(r.ledger);
        const t = next.operations[target];
        if (!t) throw new MaterialsError("not-found", 404);
        if (t.kind !== "bind" && t.kind !== "accept") throw new MaterialsError("undo-conflict");
        const { filmId, shotNumber, to } = t.outcome;
        const current = next.bindings[filmId]?.[shotNumber] ?? null;
        // identity, not content: every choice carries the operation that made it
        if (!sameBinding(current, to)) throw new MaterialsError("undo-conflict");
        const back = restored(t.outcome, body.operationId);
        if (!usableBinding(r, back)) throw new MaterialsError("revision-unavailable");
        setBinding(next, filmId, shotNumber, back);
        return { next, outcome: { filmId, shotNumber, from: current, to: back } };
      });
    },
    // The scene-data context of one shot, from the stores now: shown in the chat preview and rebuilt at Send, so any
    // change of script/plan selection, approved resources or the shot's own choice changes the context id.
    // `cast` (castRefs): the owner's exact choice; only those revisions are shared and the example uses only them, so
    // a newer revision nobody chose changes nothing here. null: the earlier whole-library context (older web apps).
    sceneContext(filmId, shotNumber, cast = null) {
      film(filmId);
      if (!shotOk(shotNumber)) throw new MaterialsError("bad-request", 400);
      const r = usable();
      const sel = selection(root, fs, filmId);
      // shot N exists only as the app splits this plan into shots (the same code as its parser)
      if (shotNumber > planDrafts(sel.planText).drafts.length) throw new MaterialsError("shot-not-in-plan");
      if (cast) return castContext(r, sel, filmId, shotNumber, cast);
      const resources = [], contents = [];
      for (const it of r.ledger.items.filter((x) => x.kind !== "scene")) {
        const rev = it.revisions.at(-1);
        if (!r.blobs[`${it.id}/${rev.n}`]) continue;
        const content = readContent(r, it.id, rev.n, fs);
        contents.push({ content, ref: { key: it.key, sha256: rev.sha256 } });
        resources.push({ itemId: it.id, revision: rev.n, sha256: rev.sha256, key: it.key, kind: it.kind, rig: content.rig, title: it.title, facts: rigFacts(content) });
      }
      const expected = r.ledger.bindings[filmId]?.[shotNumber]?.operationId ?? null;
      const text = [
        `Selected shot: ${shotNumber}`,
        `Shot plan: material ${sel.plan.materialId}, revision ${sel.plan.revision}, sha256 ${sel.plan.sha256}, selected by operation ${sel.plan.operationId}. Its text, exactly as stored:`,
        sel.planText,
        `Script: material ${sel.script.materialId}, revision ${sel.script.revision}, sha256 ${sel.script.sha256}, selected by operation ${sel.script.operationId} (its text is shared above).`,
        `This shot's current choice: ${expected ? `operation ${expected}` : "none yet"}.`,
        "Approved resources (copy key and sha256 into cast; the view is 16:9, the camera centres camera [x,y] in room pixels at zoom):",
        JSON.stringify(resources.map(({ itemId, revision, ...x }) => x), null, 1),
        "Only these resources exist. If the shot needs a person, place or object that is not listed, do not substitute: answer only",
        "```json\n{\"unsupported\": \"<what is missing, under 300 characters>\"}\n```",
        ...exampleLines(contents),
      ].join("\n");
      return { text, ref: { shotNumber, plan: sel.plan, script: sel.script, resources: resources.map(({ itemId, revision, sha256, key, kind: k }) => ({ itemId, revision, sha256, key, kind: k })), expected } };
    },
    // A completed scene-data turn as a candidate: looked up by ids in the chat host, never sent by the browser. The
    // scene must be valid, name only resources of the turn's recorded manifest that are still available, and pass
    // every frame. Nothing is written; the answer shows the scene, its numbers and what accepting it would change.
    previewScene(chatId, turnIndex) {
      if (!chat) throw new MaterialsError("source-unavailable");
      const src = chat.completedReply(chatId, turnIndex);
      const ref = src.scene;
      if (src.task !== SCENE_TASK || !ref) throw new MaterialsError("source-unavailable");
      const scene = sceneJson(src.text);
      // the assistant's own statement that the kit cannot show this shot (the task asks for it instead of substitutes)
      if (exact(scene, ["unsupported"]) && typeof scene.unsupported === "string" && /\S/.test(scene.unsupported) && scene.unsupported.length <= 300) throw new MaterialsError("scene-unsupported", 422, { problems: [scene.unsupported] });
      const problems = sceneProblems(scene);
      if (problems.length) throw new MaterialsError("scene-invalid", 422, { problems: problems.slice(0, 10) });
      const r = usable();
      const existing = r.ledger.items.find((x) => x.key === scene.key);
      if (existing && existing.kind !== "scene") throw new MaterialsError("key-conflict");
      const cast = {}, pins = [];
      for (const [role, c] of Object.entries(scene.cast)) {
        // a chosen cast is matched role by role; the earlier whole-library manifest by kind
        const pin = ref.resources.find((x) => (ref.cast ? x.role === role : x.kind === ROLE_KIND[role]) && x.key === c.key && x.sha256 === c.sha256);
        if (!pin) throw new MaterialsError("scene-invalid", 422, { problems: [ref.cast ? `cast ${role}: ${c.key} with that sha256 is not the ${role} chosen for this turn` : `cast ${role}: ${c.key} with that sha256 is not in the manifest this turn was given`] });
        if (!r.blobs[`${pin.itemId}/${pin.revision}`]) throw new MaterialsError("pin-unavailable");
        cast[role] = readContent(r, pin.itemId, pin.revision, fs);
        pins.push({ role, itemId: pin.itemId, revision: pin.revision, sha256: pin.sha256 });
      }
      const more = castProblems(scene, cast);
      if (more.length) throw new MaterialsError("scene-invalid", 422, { problems: more.slice(0, 10) });
      const bytes = Buffer.from(canonicalJson(scene), "utf8");
      if (bytes.length > KIT.sceneBytes) throw new MaterialsError("scene-invalid", 422, { problems: [`scene: larger than ${KIT.sceneBytes} bytes`] });
      const sceneSha = sha256(bytes);
      const latest = existing?.revisions.length ?? 0;
      const effect = !existing ? "created" : existing.revisions.at(-1).sha256 === sceneSha ? "unchanged" : "revised";
      const source = { kind: "chat-reply", filmId: src.filmId, chatId, turnIndex, responseLanguage: src.responseLanguage, replySha256: sha256(Buffer.from(src.text, "utf8")), completedAt: src.completedAt, task: SCENE_TASK };
      const request = { candidateId: randomUUID(), source, entry: { key: scene.key, title: scene.title, sha256: sceneSha, bytes: bytes.length, expectedLatest: latest }, filmId: src.filmId, shotNumber: ref.shotNumber, plan: ref.plan, script: ref.script, expected: ref.expected };
      sweep();
      while (candidates.size >= limits.candidates) candidates.delete(candidates.keys().next().value);
      candidates.set(request.candidateId, { scene: true, request, bytes, pins: pins.sort((a, b) => a.role.localeCompare(b.role)), made: now().getTime() });
      return { candidateId: request.candidateId, scene, sha256: sceneSha, bytes: bytes.length, effect, revision: effect === "unchanged" ? latest : latest + 1, filmId: src.filmId, shotNumber: ref.shotNumber, expected: ref.expected, current: r.ledger.bindings[src.filmId]?.[ref.shotNumber] ?? null, pins, diagnostics: motionDiagnostics(composeDesign(cast), scene), source: { filmId: src.filmId, turnIndex, responseLanguage: src.responseLanguage } };
    },
    // Accepting a candidate: the scene revision and the shot's choice in ONE ledger change, only while the film still
    // uses the same plan and script selections (by operation), the shot's choice is the one the turn saw, and every
    // pinned resource is available. A known operation replays from the ledger before any candidate lookup.
    acceptScene(body) {
      if (!exact(body, ["candidateId", "operationId"]) || !UUID.test(body.candidateId) || !UUID.test(body.operationId)) throw new MaterialsError("bad-request", 400);
      const known = usable().ledger.operations[body.operationId];
      if (known) {
        if (known.kind !== "accept" || known.request.candidateId !== body.candidateId) throw new MaterialsError("operation-conflict");
        return { operationId: body.operationId, kind: known.kind, at: known.at, outcome: known.outcome, replayed: true };
      }
      sweep();
      const c = candidates.get(body.candidateId);
      if (!c?.scene) throw new MaterialsError("candidate-unknown");
      const q = c.request;
      const result = record(body.operationId, "accept", q, (r, at) => {
        const sel = selection(root, fs, q.filmId);
        if (!samePin(sel.plan, q.plan)) throw new MaterialsError("plan-changed");
        if (!samePin(sel.script, q.script)) throw new MaterialsError("script-changed");
        const next = structuredClone(r.ledger);
        const from = next.bindings[q.filmId]?.[q.shotNumber] ?? null;
        if ((from?.operationId ?? null) !== q.expected) throw new MaterialsError("stale");
        if (!c.pins.every((p) => r.blobs[`${p.itemId}/${p.revision}`])) throw new MaterialsError("pin-unavailable");
        let it = next.items.find((x) => x.key === q.entry.key);
        if (it && it.kind !== "scene") throw new MaterialsError("key-conflict");
        if ((it?.revisions.length ?? 0) !== q.entry.expectedLatest) throw new MaterialsError("stale");
        const unchanged = !!it && it.revisions.at(-1).sha256 === q.entry.sha256;
        if (unchanged && !r.blobs[`${it.id}/${it.revisions.length}`]) throw new MaterialsError("revision-unavailable");
        if (!it) {
          it = { id: randomUUID(), kind: "scene", key: q.entry.key, title: q.entry.title, createdAt: at, revisions: [] };
          next.items.push(it);
        }
        if (!unchanged) it.revisions.push({ n: it.revisions.length + 1, sha256: q.entry.sha256, bytes: q.entry.bytes, createdAt: at, operationId: body.operationId, source: q.source, pins: c.pins });
        const rev = it.revisions.at(-1);
        const to = { itemId: it.id, revision: rev.n, sha256: rev.sha256, plan: { materialId: q.plan.materialId, revision: q.plan.revision, sha256: q.plan.sha256 }, script: sel.planScript, operationId: body.operationId };
        setBinding(next, q.filmId, q.shotNumber, to);
        return { next, outcome: { itemId: it.id, revision: rev.n, effect: unchanged ? "unchanged" : it.revisions.length === 1 ? "created" : "revised", filmId: q.filmId, shotNumber: q.shotNumber, from, to }, blobs: unchanged ? [] : [{ sha256: q.entry.sha256, bytes: c.bytes }] };
      });
      candidates.delete(body.candidateId);
      return result;
    },
    operation(operationId) {
      if (!UUID.test(operationId)) throw new MaterialsError("not-found", 404);
      const op = usable().ledger.operations[operationId];
      if (!op) throw new MaterialsError("operation-unknown", 404);
      return { operationId, kind: op.kind, at: op.at, outcome: op.outcome, replayed: true };
    },
  };
}
