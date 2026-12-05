// Script materials (docs/SCRIPT_MATERIALS.md): reusable script texts imported from completed film-chat replies, kept in
// a sidecar of a format-1 film workspace that format-1 readers do not look at. Node built-ins only.
//
//   <workspace>/script-materials/ledger.json             metadata, replaced by one rename (the publication point)
//   <workspace>/script-materials/revisions/<sha256>.txt  exact text of one revision, written once, never changed
//   <workspace>/script-materials/.lock                   the running companion's writer lock
//
// The film and workspace manifests are never changed; `materials: []` in format 1 stays as it is.
import { createHash, randomUUID } from "node:crypto";
import * as nodeFs from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { inspectWorkspace } from "./film-project.mjs";

// The two stores this code serves, as closed constants: scripts (unchanged since #82) and shot plans (#85).
export const SCRIPTS = Object.freeze({ dir: "script-materials", format: "dyl-script-materials", lockFormat: "dyl-script-materials-lock", source: "script" });
export const PLANS = Object.freeze({ dir: "shot-plans", format: "dyl-shot-plans", lockFormat: "dyl-shot-plans-lock", source: "plan" });
export const STORE_DIR = SCRIPTS.dir;
export const LEDGER_FILE = "ledger.json";
export const REVISIONS_DIR = "revisions";
export const LOCK_FILE = ".lock";
export const LIMITS = { ledgerBytes: 4 * 1024 * 1024, textBytes: 256 * 1024, textChars: 64000, titleChars: 200, lockBytes: 4096, candidates: 16, candidateMs: 15 * 60_000 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;
const TMP = /^\.tmp-[0-9a-f-]{36}$/;
const LEDGER_TMP = /^ledger\.json\.tmp-[0-9a-f-]{36}$/;

// A refusal or failure with a category for the companion. `status` is the HTTP status.
export class MaterialsError extends Error {
  constructor(category, status = 409, extra = {}) {
    super(category);
    this.category = category;
    this.status = status;
    Object.assign(this, extra);
  }
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const kind = (fs, path) => {
  try {
    const st = fs.lstatSync(path);
    return st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
  } catch (e) {
    if (e.code === "ENOENT") return "missing";
    throw e;
  }
};
export const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
export const exact = (v, keys) => isObject(v) && Object.keys(v).sort().join(",") === [...keys].sort().join(",");
export const canonical = (v) => JSON.stringify(v, (k, x) => (isObject(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));
const sameAdoption = (a, b) => (a ?? null) === null ? (b ?? null) === null : !!b && a.materialId === b.materialId && a.revision === b.revision && a.operationId === b.operationId;
const decode = (bytes) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

// ---- reading (never writes, never follows links) -----------------------------------------------------------------

// Plain script text as stored: exact, strict UTF-8, within the limits, not blank. Returns problems.
export function textProblems(text) {
  if (typeof text !== "string" || !text.isWellFormed()) return ["the text is not well-formed"];
  if (!/\S/.test(text)) return ["the text is blank"];
  if (text.length > LIMITS.textChars) return [`the text is longer than ${LIMITS.textChars} characters`];
  if (Buffer.byteLength(text, "utf8") > LIMITS.textBytes) return [`the text is larger than ${LIMITS.textBytes} bytes`];
  return [];
}
const titleOk = (t) => typeof t === "string" && t.isWellFormed() && /\S/.test(t) && t.length <= LIMITS.titleChars;
const adoptionOk = (a) => exact(a, ["materialId", "revision", "operationId"]) && UUID.test(a.materialId) && Number.isInteger(a.revision) && a.revision >= 1 && UUID.test(a.operationId);
const replyOk = (s) => s.kind === "codex-chat-reply" && UUID.test(s.filmId) && typeof s.chatId === "string" && Number.isInteger(s.turnIndex) && ["en", "vi"].includes(s.responseLanguage) && SHA.test(s.replySha256) && typeof s.completedAt === "string";
const REPLY_KEYS = ["kind", "filmId", "chatId", "turnIndex", "responseLanguage", "replySha256", "completedAt"];
// A plan the owner typed in the film room: no chat, no task and no script it was planned from. Only in a version-2 plan
// ledger, so a version-1 reader refuses the whole ledger as unsupported instead of misreading it.
const manualOk = (s) => exact(s, ["kind", "filmId"]) && s.kind === "manual" && UUID.test(s.filmId);
// A revision's provenance. Scripts keep their exact #82 shape; a plan also names its task and the script it planned.
const sourceOk = (s, store, version = 1) =>
  store === PLANS
    ? (version === 2 && manualOk(s)) || (exact(s, [...REPLY_KEYS, "task", "script"]) && replyOk(s) && PLAN_TASKS.includes(s.task) && exact(s.script, ["materialId", "revision", "sha256", "operationId"]) && UUID.test(s.script.materialId) && Number.isInteger(s.script.revision) && s.script.revision >= 1 && SHA.test(s.script.sha256) && UUID.test(s.script.operationId))
    : exact(s, REPLY_KEYS) && replyOk(s);
// The tasks a plan can come from (codex-chat.mjs SHOT_PLAN_TASK_ID and TIMELINE_TASK_ID: a film timeline is a plan too).
export const PLAN_TASK = "shot-plan@1";
export const PLAN_TASKS = [PLAN_TASK, "timeline@1"];
// The ledger versions each store reads. Plans: 1 (chat plans only) and 2 (also manual plans, written on the first one).
const VERSIONS = (store) => (store === PLANS ? [1, 2] : [1]);

// The structural problems of a parsed ledger (empty when it is a valid version-1 ledger of this workspace).
function ledgerProblems(l, workspaceId, store) {
  const p = [];
  if (!exact(l, ["format", "version", "workspaceId", "seq", "materials", "adoptions", "operations"])) return ["ledger: unexpected fields"];
  if (l.workspaceId !== workspaceId) p.push("ledger: belongs to another workspace");
  if (!Number.isInteger(l.seq) || l.seq < 1) p.push("ledger: bad seq");
  if (!Array.isArray(l.materials) || !isObject(l.adoptions) || !isObject(l.operations)) return [...p, "ledger: bad collections"];
  const ids = new Set();
  for (const m of l.materials) {
    if (!exact(m, ["id", "title", "createdAt", "revisions"]) || !UUID.test(m.id) || ids.has(m.id) || !titleOk(m.title) || !Array.isArray(m.revisions) || !m.revisions.length) {
      p.push("ledger: bad material");
      continue;
    }
    ids.add(m.id);
    m.revisions.forEach((r, i) => {
      if (!exact(r, ["n", "sha256", "bytes", "createdAt", "operationId", "source"]) || r.n !== i + 1 || !SHA.test(r.sha256) || !Number.isInteger(r.bytes) || r.bytes < 1 || r.bytes > LIMITS.textBytes || !UUID.test(r.operationId) || !sourceOk(r.source, store, l.version)) p.push(`ledger: bad revision ${m.id}/${i + 1}`);
    });
  }
  // cross-references below rely on these shapes: stop here when any of them is wrong
  for (const [id, op] of Object.entries(l.operations)) if (!exact(op, ["kind", "at", "request", "outcome"]) || !isObject(op.request) || !isObject(op.outcome)) p.push(`ledger: bad operation ${id}`);
  if (p.length) return p;
  const material = (id) => l.materials.find((m) => m.id === id);
  for (const [film, a] of Object.entries(l.adoptions)) {
    if (!UUID.test(film) || !adoptionOk(a) || !material(a.materialId) || a.revision > material(a.materialId).revisions.length || !Object.hasOwn(l.operations, a.operationId)) p.push(`ledger: bad adoption for ${film}`);
  }
  for (const [id, op] of Object.entries(l.operations)) if (!UUID.test(id) || !operationOk(l, id, op, store)) p.push(`ledger: bad operation ${id}`);
  // every revision was made by a recorded import of that material and revision
  for (const m of l.materials) for (const r of m.revisions) {
    const op = l.operations[r.operationId];
    if (!op || (op.kind !== "import" && op.kind !== "manual") || (op.kind === "manual") !== (r.source.kind === "manual") || op.outcome.materialId !== m.id || op.outcome.revision !== r.n) p.push(`ledger: revision ${m.id}/${r.n} has no matching import`);
  }
  return p;
}

// A recorded operation: exact request and outcome for its kind, and references that exist (needed for replay and Undo).
function operationOk(l, id, op, store) {
  if (!exact(op, ["kind", "at", "request", "outcome"]) || typeof op.at !== "string") return false;
  const ref = (a) => {
    if (a === null) return true;
    if (!adoptionOk(a)) return false;
    const m = l.materials.find((x) => x.id === a.materialId);
    return !!m && a.revision <= m.revisions.length && Object.hasOwn(l.operations, a.operationId);
  };
  const o = op.outcome, q = op.request;
  if (!exact(o, ["materialId", "revision", "material", "adoption"])) return false;
  if (o.adoption !== null && (!exact(o.adoption, ["filmId", "from", "to"]) || !UUID.test(o.adoption.filmId) || !ref(o.adoption.from) || !ref(o.adoption.to))) return false;
  const pinned = (materialId, revision) => ref({ materialId, revision, operationId: id });
  if (op.kind === "import") {
    if (!exact(q, ["candidateId", "source", "destination", "adopt", "expectedAdoption"]) || !UUID.test(q.candidateId) || !sourceOk(q.source, store) || typeof q.adopt !== "boolean") return false;
    const d = q.destination;
    const dOk = (exact(d, ["kind", "title"]) && d.kind === "new" && titleOk(d.title)) || (exact(d, ["kind", "materialId", "expectedLatest"]) && d.kind === "revise" && UUID.test(d.materialId) && Number.isInteger(d.expectedLatest));
    if (!dOk || !(q.expectedAdoption === null || adoptionOk(q.expectedAdoption))) return false;
    if (!["created", "revised", "unchanged"].includes(o.material) || !pinned(o.materialId, o.revision)) return false;
    if (q.adopt !== (o.adoption !== null)) return false;
    return o.adoption === null || (o.adoption.filmId === q.source.filmId && sameAdoption(o.adoption.to, { materialId: o.materialId, revision: o.revision, operationId: id }));
  }
  if (op.kind === "manual") {
    if (store !== PLANS || l.version !== 2 || !exact(q, ["filmId", "title", "sha256", "bytes"]) || !UUID.test(q.filmId) || !titleOk(q.title) || !SHA.test(q.sha256) || !Number.isInteger(q.bytes)) return false;
    const m = l.materials.find((x) => x.id === o.materialId);
    const r = m?.revisions[0];
    return o.material === "created" && o.revision === 1 && o.adoption === null && !!r && m.title === q.title && r.operationId === id && r.sha256 === q.sha256 && r.bytes === q.bytes && r.source.filmId === q.filmId;
  }
  if (op.kind === "adopt") {
    if (!exact(q, ["filmId", "materialId", "revision", "expectedAdoption"]) || !UUID.test(q.filmId) || !(q.expectedAdoption === null || adoptionOk(q.expectedAdoption))) return false;
    return o.material === null && o.materialId === q.materialId && o.revision === q.revision && pinned(q.materialId, q.revision) && o.adoption !== null && o.adoption.filmId === q.filmId && sameAdoption(o.adoption.to, { materialId: q.materialId, revision: q.revision, operationId: id });
  }
  if (op.kind === "undo") {
    if (!exact(q, ["target"]) || !UUID.test(q.target)) return false;
    const target = l.operations[q.target];
    if (!target || target.kind === "undo" || !isObject(target.outcome) || !target.outcome.adoption) return false;
    const t = target.outcome.adoption;
    return o.materialId === null && o.revision === null && o.material === null && o.adoption !== null && o.adoption.filmId === t.filmId && sameAdoption(o.adoption.from, t.to) && sameAdoption(o.adoption.to, t.from);
  }
  return false;
}

// The store's state: absent | ok | foreign | unsupported | corrupt, with the ledger when ok.
export function inspectMaterials(workspace, { fs = nodeFs, store = SCRIPTS } = {}) {
  const root = resolve(workspace);
  const dir = join(root, store.dir);
  const out = { state: "absent", problems: [], warnings: [], ledger: null, revisions: {}, path: dir };
  const ws = inspectWorkspace(root);
  if (!ws.ok) return { ...out, state: "corrupt", problems: ["the film workspace is not valid"] };
  out.workspaceId = ws.workspace.id;
  out.films = new Set(ws.films.map((f) => f.id));
  const k = kind(fs, dir);
  if (k === "missing") return out;
  if (k !== "dir") return { ...out, state: "foreign", problems: [`${store.dir} is a ${k}, not a folder (links are not followed)`] };
  const names = fs.readdirSync(dir);
  const unknown = names.filter((n) => ![LEDGER_FILE, REVISIONS_DIR, LOCK_FILE].includes(n) && !TMP.test(n) && !LEDGER_TMP.test(n));
  if (unknown.length) return { ...out, state: "foreign", problems: [`${store.dir} contains entries this store did not make: ${unknown.slice(0, 5).join(", ")}`] };
  for (const n of names.filter((x) => TMP.test(x) || LEDGER_TMP.test(x))) out.warnings.push(`${store.dir}/${n}: unfinished write (kept)`);
  const lk = kind(fs, join(dir, LEDGER_FILE));
  if (lk === "missing") {
    if (names.includes(REVISIONS_DIR) && kind(fs, join(dir, REVISIONS_DIR)) === "dir" && fs.readdirSync(join(dir, REVISIONS_DIR)).length) out.warnings.push("revisions without a ledger (unpublished)");
    return { ...out, state: "ok", ledger: emptyLedger(out.workspaceId, store) };
  }
  if (lk !== "file") return { ...out, state: "corrupt", problems: [`${LEDGER_FILE} is a ${lk}`] };
  const size = fs.lstatSync(join(dir, LEDGER_FILE)).size;
  if (size > LIMITS.ledgerBytes) return { ...out, state: "corrupt", problems: [`${LEDGER_FILE} is larger than ${LIMITS.ledgerBytes} bytes`] };
  let l;
  try {
    l = JSON.parse(decode(fs.readFileSync(join(dir, LEDGER_FILE))));
  } catch {
    return { ...out, state: "corrupt", problems: [`${LEDGER_FILE} is not valid UTF-8 JSON`] };
  }
  if (!isObject(l) || l.format !== store.format || !VERSIONS(store).includes(l.version)) return { ...out, state: "unsupported", problems: [`${LEDGER_FILE} has format ${JSON.stringify(l?.format)} version ${JSON.stringify(l?.version)}`] };
  const problems = ledgerProblems(l, out.workspaceId, store);
  if (problems.length) return { ...out, state: "corrupt", problems };
  // each revision file: a regular file in a real folder, the recorded size and hash
  const revDir = join(dir, REVISIONS_DIR);
  const revKind = kind(fs, revDir);
  for (const m of l.materials) {
    for (const r of m.revisions) {
      const file = join(revDir, `${r.sha256}.txt`);
      let ok = false;
      if (revKind === "dir" && kind(fs, file) === "file" && fs.lstatSync(file).size === r.bytes) ok = sha256(fs.readFileSync(file)) === r.sha256;
      out.revisions[`${m.id}/${r.n}`] = ok;
      if (!ok) out.warnings.push(`revision ${m.id}/${r.n} is unavailable (missing or changed)`);
    }
  }
  for (const film of Object.keys(l.adoptions)) if (!out.films.has(film)) out.warnings.push(`a ${store.source} is selected for film ${film}, which is not in the workspace`);
  return { ...out, state: "ok", ledger: l };
}
const emptyLedger = (workspaceId, store) => ({ format: store.format, version: 1, workspaceId, seq: 0, materials: [], adoptions: {}, operations: {} });

// The exact text of one available revision, read with bounds and checked against its hash.
export function readRevision(workspace, materialId, n, { fs = nodeFs, store = SCRIPTS } = {}) {
  const r = inspectMaterials(workspace, { fs, store });
  if (r.state !== "ok") throw new MaterialsError("store-unavailable");
  const rev = r.ledger.materials.find((m) => m.id === materialId)?.revisions[n - 1];
  if (!rev) throw new MaterialsError("not-found", 404);
  if (!r.revisions[`${materialId}/${n}`]) throw new MaterialsError("revision-unavailable");
  const bytes = fs.readFileSync(join(r.path, REVISIONS_DIR, `${rev.sha256}.txt`));
  if (bytes.length !== rev.bytes || sha256(bytes) !== rev.sha256) throw new MaterialsError("revision-unavailable");
  return decode(bytes);
}

// ---- transitions (pure: ledger in, new ledger + outcome out) -------------------------------------------------------

function latest(ledger, materialId) {
  const m = ledger.materials.find((x) => x.id === materialId);
  return m ? m.revisions.length : 0;
}
function changeAdoption(next, filmId, to) {
  const from = next.adoptions[filmId] ?? null;
  if (to) next.adoptions[filmId] = to;
  else delete next.adoptions[filmId];
  return { filmId, from, to };
}

// import: a candidate's text becomes a new material or a new revision; optionally the source film uses it.
export function applyImport(ledger, operationId, request, text, at, available = () => true) {
  const next = structuredClone(ledger);
  const textSha = sha256(Buffer.from(text, "utf8"));
  const bytes = Buffer.byteLength(text, "utf8");
  const d = request.destination;
  let material, effect;
  if (d.kind === "new") {
    material = { id: randomUUID(), title: d.title, createdAt: at, revisions: [] };
    next.materials.push(material);
    effect = "created";
  } else {
    material = next.materials.find((m) => m.id === d.materialId);
    if (!material) throw new MaterialsError("not-found", 404);
    if (material.revisions.length !== d.expectedLatest) throw new MaterialsError("stale");
    effect = material.revisions.at(-1).sha256 === textSha ? "unchanged" : "revised";
    // "unchanged" points at the existing file: it must still be there, exactly
    if (effect === "unchanged" && !available(material.id, material.revisions.length)) throw new MaterialsError("revision-unavailable");
  }
  if (request.adopt && !sameAdoption(next.adoptions[request.source.filmId], request.expectedAdoption)) throw new MaterialsError("stale");
  if (effect !== "unchanged") material.revisions.push({ n: material.revisions.length + 1, sha256: textSha, bytes, createdAt: at, operationId, source: request.source });
  const revision = material.revisions.length;
  const adoption = request.adopt ? changeAdoption(next, request.source.filmId, { materialId: material.id, revision, operationId }) : null;
  return { next, outcome: { materialId: material.id, revision, material: effect, adoption }, textSha, bytes, writeText: effect !== "unchanged" };
}

// manual: the owner's own text becomes a new plan (revision 1). No film changes; choosing it is a separate adopt.
export function applyManual(ledger, operationId, request, at) {
  const next = structuredClone(ledger);
  // the first manual plan moves the ledger to version 2 for good; until then a version-1 ledger stays as it is
  next.version = 2;
  const material = { id: randomUUID(), title: request.title, createdAt: at, revisions: [{ n: 1, sha256: request.sha256, bytes: request.bytes, createdAt: at, operationId, source: { kind: "manual", filmId: request.filmId } }] };
  next.materials.push(material);
  return { next, outcome: { materialId: material.id, revision: 1, material: "created", adoption: null } };
}

// adopt: a film uses exactly this revision of a material.
export function applyAdopt(ledger, operationId, request, available) {
  const next = structuredClone(ledger);
  if (!next.materials.some((m) => m.id === request.materialId)) throw new MaterialsError("not-found", 404);
  if (request.revision > latest(next, request.materialId) || !available(request.materialId, request.revision)) throw new MaterialsError("revision-unavailable");
  if (!sameAdoption(next.adoptions[request.filmId], request.expectedAdoption)) throw new MaterialsError("stale");
  const adoption = changeAdoption(next, request.filmId, { materialId: request.materialId, revision: request.revision, operationId });
  return { next, outcome: { materialId: request.materialId, revision: request.revision, material: null, adoption } };
}

// undo: put back what a film used before an operation, only while that operation's choice is still current.
export function applyUndo(ledger, operationId, request, available = () => true) {
  const next = structuredClone(ledger);
  const target = next.operations[request.target];
  if (!target) throw new MaterialsError("not-found", 404);
  const change = target.outcome.adoption;
  if (target.kind === "undo" || !change) throw new MaterialsError("undo-conflict");
  if (!sameAdoption(next.adoptions[change.filmId], change.to)) throw new MaterialsError("undo-conflict");
  if (change.from && !available(change.from.materialId, change.from.revision)) throw new MaterialsError("revision-unavailable");
  const adoption = changeAdoption(next, change.filmId, change.from);
  return { next, outcome: { materialId: null, revision: null, material: null, adoption } };
}

// ---- durable writes ------------------------------------------------------------------------------------------------

// Writes bytes to a new temporary file in `dir` (every byte, then fsync). Returns its path; removes it on failure.
export function writeTemp(fs, dir, name, bytes, mode) {
  const tmp = join(dir, name);
  let fd;
  try {
    fd = fs.openSync(tmp, "wx", mode);
    for (let done = 0; done < bytes.length; ) {
      const n = fs.writeSync(fd, bytes, done, bytes.length - done);
      if (!(n > 0)) throw new MaterialsError("write-failed", 500);
      done += n;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    return tmp;
  } catch (e) {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
    throw e instanceof MaterialsError ? e : new MaterialsError("write-failed", 500);
  }
}
export const fsyncDir = (fs, dir) => {
  const fd = fs.openSync(dir, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};

// Publishes a revision text under its hash; an existing file must already hold exactly these bytes. `sub`/`ext` let
// the film-resources store publish its content blobs the same way.
export function publishRevision(fs, dir, textSha, bytes, { sub = REVISIONS_DIR, ext = ".txt" } = {}) {
  const revDir = join(dir, sub);
  const k = kind(fs, revDir);
  if (k === "missing") {
    fs.mkdirSync(revDir, { mode: 0o700 });
    fsyncDir(fs, dir);
  } else if (k !== "dir") throw new MaterialsError("store-unavailable");
  const final = join(revDir, `${textSha}${ext}`);
  const fk = kind(fs, final);
  if (fk === "file") {
    if (fs.lstatSync(final).size !== bytes.length || sha256(fs.readFileSync(final)) !== textSha) throw new MaterialsError("store-corrupt");
    return;
  }
  if (fk !== "missing") throw new MaterialsError("store-corrupt");
  const tmp = writeTemp(fs, revDir, `.tmp-${randomUUID()}`, bytes, 0o400);
  try {
    fs.linkSync(tmp, final); // never replaces an existing file
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    if (e.code === "EEXIST") return publishRevision(fs, dir, textSha, bytes, { sub, ext });
    throw new MaterialsError("write-failed", 500);
  }
  fs.rmSync(tmp, { force: true });
  fsyncDir(fs, revDir);
}

// ---- lock -------------------------------------------------------------------------------------------------------

const lockOk = (l, store) => exact(l, ["format", "version", "pid", "host", "startedAt", "token"]) && l.format === store.lockFormat && l.version === 1 && Number.isInteger(l.pid) && l.pid > 0 && typeof l.host === "string" && typeof l.token === "string" && /^[0-9a-f-]{36}$/.test(l.token);
function readLock(fs, dir, store) {
  const file = join(dir, LOCK_FILE);
  const k = kind(fs, file);
  if (k === "missing") return { state: "missing" };
  if (k !== "file" || fs.lstatSync(file).size > LIMITS.lockBytes) return { state: "invalid" };
  const raw = fs.readFileSync(file);
  try {
    const lock = JSON.parse(decode(raw));
    return lockOk(lock, store) ? { state: "present", lock, raw } : { state: "invalid", raw };
  } catch {
    return { state: "invalid", raw };
  }
}

// Takes the writer lock for this process. Returns { token } or { held: "present"|"invalid"|"foreign"|..., lock? }.
// The store folder is made here (empty, plus the lock) only when it is absent. `inspect` reads another store's state
// (film-resources.mjs), with the same states.
export function acquireLock(workspace, { fs = nodeFs, pid = process.pid, host = hostname(), now = () => new Date(), store = SCRIPTS, inspect = inspectMaterials } = {}) {
  const r = inspect(workspace, { fs, store });
  if (r.state === "foreign" || r.state === "unsupported" || r.state === "corrupt") return { held: r.state, problems: r.problems };
  const dir = r.path;
  if (kind(fs, dir) === "missing") {
    fs.mkdirSync(dir, { mode: 0o700 });
    fsyncDir(fs, resolve(dir, ".."));
  }
  const lock = { format: store.lockFormat, version: 1, pid, host, startedAt: now().toISOString(), token: randomUUID() };
  try {
    const tmp = writeTemp(fs, dir, `.tmp-${randomUUID()}`, Buffer.from(`${JSON.stringify(lock)}\n`), 0o600);
    try {
      fs.linkSync(tmp, join(dir, LOCK_FILE)); // fails if any lock exists
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    fsyncDir(fs, dir);
  } catch (e) {
    const existing = readLock(fs, dir, store);
    if (existing.state === "missing") throw e;
    return { held: existing.state, lock: existing.lock };
  }
  return { token: lock.token };
}

// True when the lock file is still ours.
const holds = (fs, dir, token, store) => {
  const l = readLock(fs, dir, store);
  return l.state === "present" && l.lock.token === token;
};

// Removes our own lock (clean shutdown). A lock that is no longer ours is left alone.
export function releaseLock(workspace, token, { fs = nodeFs, store = SCRIPTS } = {}) {
  const dir = join(resolve(workspace), store.dir);
  if (token && holds(fs, dir, token, store)) fs.rmSync(join(dir, LOCK_FILE));
}

// Recovery after a crash: removes a lock only when it names this host, its process is positively gone (ESRCH), the
// given token matches and the file has not changed meanwhile. Everything else is refused with a reason.
export function unlock(workspace, token, { fs = nodeFs, host = hostname(), probe = (pid) => process.kill(pid, 0), store = SCRIPTS } = {}) {
  const dir = join(resolve(workspace), store.dir);
  if (kind(fs, dir) !== "dir") return { ok: false, reason: "no store folder" };
  const l = readLock(fs, dir, store);
  if (l.state === "missing") return { ok: false, reason: "there is no lock" };
  if (l.state === "invalid") return { ok: false, reason: "the lock file is not a valid lock; inspect it and remove it by hand only if no companion uses this workspace" };
  if (l.lock.host !== host) return { ok: false, reason: `the lock belongs to another computer (${l.lock.host}); recover it there` };
  if (l.lock.token !== token) return { ok: false, reason: "the token does not match the lock" };
  try {
    probe(l.lock.pid);
    return { ok: false, reason: `process ${l.lock.pid} is still running` };
  } catch (e) {
    if (e.code !== "ESRCH") return { ok: false, reason: `cannot tell whether process ${l.lock.pid} is running (${e.code ?? "unknown"})` };
  }
  const again = readLock(fs, dir, store);
  if (again.state !== "present" || !again.raw.equals(l.raw)) return { ok: false, reason: "the lock changed while checking" };
  fs.rmSync(join(dir, LOCK_FILE));
  return { ok: true };
}

// ---- the companion's store -----------------------------------------------------------------------------------------

// One store for the companion: in-memory preview candidates and serialized commits. `token` is the held lock or null.
export function createMaterialsStore({ workspace, token, chat = null, fs = nodeFs, now = () => new Date(), limits = LIMITS, store = SCRIPTS }) {
  if (store !== SCRIPTS && store !== PLANS) throw new Error("unknown store");
  const root = resolve(workspace);
  const dir = join(root, store.dir);
  const candidates = new Map();

  const state = () => inspectMaterials(root, { fs, store });
  const usable = () => {
    const r = state();
    if (r.state !== "ok" && r.state !== "absent") throw new MaterialsError(r.state === "foreign" ? "store-foreign" : r.state === "unsupported" ? "store-unsupported" : "store-corrupt");
    return r;
  };
  const writable = () => !!token && holds(fs, dir, token, store);

  // Records one operation durably, or replays it. `run(ledger)` returns { next, outcome, text? }.
  const record = (operationId, kindName, request, run) => {
    if (!UUID.test(operationId)) throw new MaterialsError("bad-request", 400);
    const r = usable();
    const known = r.ledger.operations[operationId];
    if (known) {
      if (known.kind !== kindName || canonical(known.request) !== canonical(request)) throw new MaterialsError("operation-conflict");
      return { operationId, kind: known.kind, at: known.at, outcome: known.outcome, replayed: true };
    }
    if (!writable()) throw new MaterialsError("read-only");
    const at = now().toISOString();
    const avail = (m, n) => !!r.revisions[`${m}/${n}`];
    const result = run(r.ledger, at, avail);
    const next = result.next;
    next.seq = r.ledger.seq + 1;
    next.operations[operationId] = { kind: kindName, at, request, outcome: result.outcome };
    // the ledger to publish must itself read back as valid
    if (ledgerProblems(next, r.workspaceId, store).length) throw new MaterialsError("store-corrupt");
    const bytes = Buffer.from(`${JSON.stringify(next, null, 2)}\n`, "utf8");
    if (bytes.length > limits.ledgerBytes) throw new MaterialsError("ledger-full");
    if (kind(fs, dir) !== "dir") throw new MaterialsError("store-unavailable");
    // before the ledger rename nothing is published: a failure leaves the accepted ledger as it was
    if (result.text !== undefined) {
      try {
        publishRevision(fs, dir, result.textSha, Buffer.from(result.text, "utf8"));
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
    // published: from here on a failure cannot be undone, only reported
    try {
      fsyncDir(fs, dir);
    } catch {
      throw new MaterialsError("durability-unknown", 500, { operationId });
    }
    return { operationId, kind: kindName, at, outcome: result.outcome, replayed: false };
  };

  const film = (filmId) => {
    if (!UUID.test(filmId) || !state().films?.has(filmId)) throw new MaterialsError("film-not-found", 404);
  };
  const expectedAdoption = (v) => {
    if (v === null) return null;
    if (!adoptionOk(v)) throw new MaterialsError("bad-request", 400);
    return { materialId: v.materialId, revision: v.revision, operationId: v.operationId };
  };
  const sweep = () => {
    const t = now().getTime();
    for (const [id, c] of candidates) if (t - c.made > limits.candidateMs) candidates.delete(id);
  };

  return {
    summary() {
      const r = state();
      if (r.state !== "ok" && r.state !== "absent") return { state: r.state, writable: false, problemCount: r.problems.length, materials: [], adoptions: {} };
      return {
        state: "ok",
        writable: writable(),
        materials: r.ledger.materials.map((m) => ({ id: m.id, title: m.title, createdAt: m.createdAt, revisions: m.revisions.map((x) => ({ n: x.n, sha256: x.sha256, bytes: x.bytes, createdAt: x.createdAt, available: !!r.revisions[`${m.id}/${x.n}`], source: x.source.kind === "manual" ? { kind: "manual", filmId: x.source.filmId } : { filmId: x.source.filmId, turnIndex: x.source.turnIndex, responseLanguage: x.source.responseLanguage, ...(store === PLANS ? { script: x.source.script } : {}) } })) })),
        adoptions: r.ledger.adoptions,
        // plans only: whether saving a plan by hand would first move this ledger to version 2 (see manual)
        ...(store === PLANS ? { upgradeNeeded: r.ledger.version !== 2 } : {}),
      };
    },
    revision(materialId, n) {
      if (!UUID.test(materialId) || !Number.isInteger(n) || n < 1) throw new MaterialsError("not-found", 404);
      return readRevision(root, materialId, n, { fs, store });
    },
    // The script a film uses now, with its exact text, for an opted-in chat. Read-only.
    selectedScript(filmId) {
      if (store !== SCRIPTS) throw new Error("selectedScript is for the scripts store");
      if (!UUID.test(filmId)) throw new MaterialsError("film-not-found", 404);
      const r = state();
      if (r.state === "absent") throw new MaterialsError("script-not-selected");
      if (r.state !== "ok") throw new MaterialsError("script-unavailable");
      const a = r.ledger.adoptions[filmId];
      if (!a) throw new MaterialsError("script-not-selected");
      const m = r.ledger.materials.find((x) => x.id === a.materialId);
      const rev = m?.revisions[a.revision - 1];
      if (!rev || !r.revisions[`${a.materialId}/${a.revision}`]) throw new MaterialsError("script-unavailable");
      let text;
      try {
        text = readRevision(root, a.materialId, a.revision, { fs, store });
      } catch {
        throw new MaterialsError("script-unavailable");
      }
      // the text must belong to the ledger snapshot read above, not to one written meanwhile
      if (createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex") !== rev.sha256) throw new MaterialsError("script-unavailable");
      return { materialId: a.materialId, title: m.title, revision: a.revision, operationId: a.operationId, sha256: rev.sha256, bytes: rev.bytes, text };
    },
    // Snapshots a completed reply with the chosen destination; nothing is written.
    preview(chatId, turnIndex, body) {
      if (!exact(body, ["destination", "adopt", "expectedAdoption"]) || typeof body.adopt !== "boolean") throw new MaterialsError("bad-request", 400);
      const d = body.destination;
      let destination;
      if (exact(d, ["kind", "title"]) && d.kind === "new" && titleOk(d.title)) destination = { kind: "new", title: d.title };
      else if (exact(d, ["kind", "materialId", "expectedLatest"]) && d.kind === "revise" && UUID.test(d.materialId) && Number.isInteger(d.expectedLatest)) destination = { kind: "revise", materialId: d.materialId, expectedLatest: d.expectedLatest };
      else throw new MaterialsError("bad-request", 400);
      const expected = expectedAdoption(body.expectedAdoption);
      if (!chat) throw new MaterialsError("source-unavailable");
      const src = chat.completedReply(chatId, turnIndex);
      if (textProblems(src.text).length) throw new MaterialsError("text-invalid");
      const replySha256 = sha256(Buffer.from(src.text, "utf8"));
      // scripts keep exactly their #82 source fields; a plan only comes from a turn sent with the shot-plan or timeline task
      const source = { kind: "codex-chat-reply", filmId: src.filmId, chatId, turnIndex, responseLanguage: src.responseLanguage, replySha256, completedAt: src.completedAt };
      if (store === PLANS) {
        const ref = src.script;
        if (!PLAN_TASKS.includes(src.task) || !ref) throw new MaterialsError("source-unavailable");
        Object.assign(source, { task: src.task, script: { materialId: ref.materialId, revision: ref.revision, sha256: ref.sha256, operationId: ref.operationId } });
        if (!sourceOk(source, store)) throw new MaterialsError("source-unavailable");
      }
      const request = { candidateId: randomUUID(), source, destination, adopt: body.adopt, expectedAdoption: body.adopt ? expected : null };
      // the effect as it would be now (the commit checks again)
      const r = usable();
      const effect = applyImport(r.ledger, randomUUID(), request, src.text, now().toISOString(), (m, n) => !!r.revisions[`${m}/${n}`]).outcome;
      sweep();
      while (candidates.size >= limits.candidates) candidates.delete(candidates.keys().next().value);
      candidates.set(request.candidateId, { request, text: src.text, made: now().getTime() });
      return { candidateId: request.candidateId, text: src.text, sha256: replySha256, bytes: Buffer.byteLength(src.text, "utf8"), source: { filmId: source.filmId, turnIndex, responseLanguage: source.responseLanguage }, effect: { material: effect.material, revision: effect.revision, materialId: destination.kind === "revise" ? destination.materialId : null, adoption: effect.adoption && { filmId: effect.adoption.filmId, from: effect.adoption.from, to: { materialId: destination.kind === "revise" ? destination.materialId : null, revision: effect.revision } } } };
    },
    // Commits a previewed candidate. A known operation replays from the ledger before any candidate lookup.
    commit(body) {
      if (!exact(body, ["candidateId", "operationId"]) || !UUID.test(body.candidateId) || !UUID.test(body.operationId)) throw new MaterialsError("bad-request", 400);
      const known = usable().ledger.operations[body.operationId];
      if (known) {
        if (known.kind !== "import" || known.request.candidateId !== body.candidateId) throw new MaterialsError("operation-conflict");
        return { operationId: body.operationId, kind: known.kind, at: known.at, outcome: known.outcome, replayed: true };
      }
      sweep();
      const c = candidates.get(body.candidateId);
      if (!c) throw new MaterialsError("candidate-unknown");
      const text = c.text;
      const result = record(body.operationId, "import", c.request, (ledger, at, avail) => {
        const x = applyImport(ledger, body.operationId, c.request, text, at, avail);
        return { next: x.next, outcome: x.outcome, ...(x.writeText ? { text, textSha: x.textSha } : {}) };
      });
      candidates.delete(body.candidateId);
      return result;
    },
    // A plan the owner typed: exact text, kept byte-exact like an import. Plans only; never adopts by itself.
    // `upgradeAcknowledged`: the owner's explicit agreement that this first manual plan moves the ledger to version 2
    // (older apps and companions then cannot open any plan). Required, and checked against the ledger actually on
    // disk, only while it is version 1 or absent. Not part of the recorded request: a replay never depends on it.
    manual(body) {
      if (store !== PLANS) throw new MaterialsError("not-found", 404);
      const keys = ["operationId", "filmId", "title", "text"];
      if (!(exact(body, keys) || (exact(body, [...keys, "upgradeAcknowledged"]) && typeof body.upgradeAcknowledged === "boolean")) || typeof body.operationId !== "string" || !UUID.test(body.operationId) || typeof body.filmId !== "string" || !UUID.test(body.filmId) || !titleOk(body.title) || typeof body.text !== "string") throw new MaterialsError("bad-request", 400);
      if (textProblems(body.text).length) throw new MaterialsError("text-invalid");
      film(body.filmId);
      const bytes = Buffer.from(body.text, "utf8");
      const request = { filmId: body.filmId, title: body.title, sha256: sha256(bytes), bytes: bytes.length };
      return record(body.operationId, "manual", request, (ledger, at) => {
        if (ledger.version !== 2 && body.upgradeAcknowledged !== true) throw new MaterialsError("upgrade-required");
        return { ...applyManual(ledger, body.operationId, request, at), text: body.text, textSha: request.sha256 };
      });
    },
    adopt(filmId, body) {
      film(filmId);
      if (!exact(body, ["materialId", "revision", "expectedAdoption", "operationId"]) || !UUID.test(body.materialId) || !Number.isInteger(body.revision) || body.revision < 1) throw new MaterialsError("bad-request", 400);
      const request = { filmId, materialId: body.materialId, revision: body.revision, expectedAdoption: expectedAdoption(body.expectedAdoption) };
      return record(body.operationId, "adopt", request, (ledger, at, avail) => applyAdopt(ledger, body.operationId, request, avail));
    },
    undo(target, body) {
      if (!UUID.test(target) || !exact(body, ["operationId"])) throw new MaterialsError("bad-request", 400);
      const request = { target };
      return record(body.operationId, "undo", request, (ledger, at, avail) => applyUndo(ledger, body.operationId, request, avail));
    },
    // An operation as recorded now. Missing means "not recorded when asked", not that it can never be recorded.
    operation(operationId) {
      if (!UUID.test(operationId)) throw new MaterialsError("not-found", 404);
      const op = usable().ledger.operations[operationId];
      if (!op) throw new MaterialsError("operation-unknown", 404);
      return { operationId, kind: op.kind, at: op.at, outcome: op.outcome, replayed: true };
    },
  };
}
