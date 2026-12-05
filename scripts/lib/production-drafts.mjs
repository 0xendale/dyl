// Production settings drafts (issue #102; docs/SHOT_PLANS.md "Production settings drafts"): one small JSON file per
// exact film + shot plan revision + selected script revision, kept in films/<film>/shots/ beside the plan work. It holds
// the Preview's editing values and attachment slots (name, size, sha256, reported type), never media bytes. Node
// built-ins only.
//
// The companion builds every path from validated UUIDs and revision numbers; the browser sends none. Identities are
// checked against the shot-plans and script-materials stores. Only the companion holding the shot-plans writer lock
// writes drafts (the lock of script-materials.mjs, held for the process's life), so two companions never race; within
// it each save is synchronous from check to rename. A save is conditional on the revision and sha256 it expects; the
// file remembers its last operations so a resent request replays instead of applying twice. Anything this store did
// not write exactly (a link, another format or version, another workspace, a damaged file) is reported and never
// rewritten. Workspace and film manifests, material ledgers, resource and output files are not touched.
import { createHash, randomUUID } from "node:crypto";
import * as nodeFs from "node:fs";
import { join, resolve } from "node:path";
import { inspectWorkspace } from "./film-project.mjs";
import { exact, fsyncDir, isObject, kind, MaterialsError, writeTemp } from "./script-materials.mjs";
import { planDrafts } from "../../apps/web/src/lib/plan-shots.mjs";
import { canonical, DRAFT_FORMAT, DRAFT_LIMITS, DRAFT_VERSION, draftProblems } from "../../apps/web/src/lib/production-draft.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;
// strings only: RegExp.test would coerce ["<uuid>"] or other non-strings to text that matches
const isUuid = (v) => typeof v === "string" && UUID.test(v);
const isSha = (v) => typeof v === "string" && SHA.test(v);
const DRAFT_FILE = /^production-draft-[0-9a-f-]{36}-r[1-9][0-9]*-(?:[0-9a-f-]{36}-r[1-9][0-9]*|no-script)\.json$/;
const sha256 = (s) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");
const decode = (bytes) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
const pinOk = (p) => exact(p, ["materialId", "revision", "sha256"]) && isUuid(p.materialId) && Number.isInteger(p.revision) && p.revision >= 1 && isSha(p.sha256);
const samePin = (a, b) => (a === null || b === null ? a === b : a.materialId === b.materialId && a.revision === b.revision && a.sha256 === b.sha256);

// The file name for one identity: UUIDs and revision numbers only.
export const draftFileName = (plan, script) => `production-draft-${plan.materialId}-r${plan.revision}-${script ? `${script.materialId}-r${script.revision}` : "no-script"}.json`;

// The structural problems of a stored file for this identity (empty when valid).
export function fileProblems(f, id) {
  if (!exact(f, ["format", "version", "workspaceId", "filmId", "plan", "script", "revision", "savedAt", "draft", "draftSha256", "operations"])) return ["unexpected fields"];
  const p = [];
  if (!isUuid(f.workspaceId) || !isUuid(f.filmId)) p.push("bad workspace or film id");
  if (!pinOk(f.plan) || !(f.script === null || pinOk(f.script))) p.push("bad identity");
  if (!Number.isInteger(f.revision) || f.revision < 1 || typeof f.savedAt !== "string" || Number.isNaN(Date.parse(f.savedAt))) p.push("bad revision or savedAt");
  p.push(...draftProblems(f.draft, id.shotCount).map((x) => `draft: ${x}`));
  if (!isSha(f.draftSha256) || (isObject(f.draft) && sha256(canonical(f.draft)) !== f.draftSha256)) p.push("draftSha256 does not match the draft");
  const ops = f.operations;
  if (!Array.isArray(ops) || ops.length < 1 || ops.length > DRAFT_LIMITS.operations) return [...p, "bad operations"];
  const seen = new Set();
  for (const op of ops) {
    if (!exact(op, ["operationId", "requestSha256", "revision"]) || !isUuid(op.operationId) || seen.has(op.operationId) || !isSha(op.requestSha256) || !Number.isInteger(op.revision) || op.revision < 1 || op.revision > f.revision) p.push("bad operation");
    seen.add(op?.operationId);
  }
  if (ops.at(-1)?.revision !== f.revision) p.push("the last operation is not the current revision");
  return p;
}

// `plans` and `scripts` are the companion's shot-plans and script-materials stores (createMaterialsStore).
export function createDraftStore({ workspace, plans, scripts, fs = nodeFs, now = () => new Date() }) {
  const root = resolve(workspace);

  // The identity as the stores know it. `current`: the film must use exactly this plan and script now (for a save).
  const identity = (filmId, planId, planRevision, scriptId, scriptRevision, current) => {
    if (!isUuid(filmId) || !isUuid(planId) || !Number.isInteger(planRevision) || planRevision < 1) throw new MaterialsError("bad-request", 400);
    if (scriptId === null ? scriptRevision !== 0 : !isUuid(scriptId) || !Number.isInteger(scriptRevision) || scriptRevision < 1) throw new MaterialsError("bad-request", 400);
    const ws = inspectWorkspace(root);
    if (!ws.ok) throw new MaterialsError("workspace-invalid", 409);
    const film = ws.films.find((f) => f.id === filmId && f.ok);
    if (!film) throw new MaterialsError("film-not-found", 404);
    const p = plans.summary();
    if (p.state !== "ok") throw new MaterialsError("plan-unavailable");
    const planRev = p.materials.find((m) => m.id === planId)?.revisions.find((r) => r.n === planRevision);
    if (!planRev) throw new MaterialsError("plan-unknown", 404);
    if (!planRev.available) throw new MaterialsError("plan-unavailable");
    let script = null;
    const s = scripts.summary();
    if (scriptId !== null) {
      if (s.state !== "ok") throw new MaterialsError("script-unavailable");
      const rev = s.materials.find((m) => m.id === scriptId)?.revisions.find((r) => r.n === scriptRevision);
      if (!rev) throw new MaterialsError("script-unknown", 404);
      if (!rev.available) throw new MaterialsError("script-unavailable");
      script = { materialId: scriptId, revision: scriptRevision, sha256: rev.sha256 };
    }
    if (current) {
      const pa = p.adoptions[filmId];
      if (!pa || pa.materialId !== planId || pa.revision !== planRevision) throw new MaterialsError("plan-changed");
      if (s.state !== "ok" && scriptId === null) throw new MaterialsError("script-unavailable");
      const sa = s.adoptions[filmId] ?? null;
      if (scriptId === null ? sa !== null : !sa || sa.materialId !== scriptId || sa.revision !== scriptRevision) throw new MaterialsError("script-changed");
    }
    let planText;
    try {
      planText = plans.revision(planId, planRevision);
    } catch {
      throw new MaterialsError("plan-unavailable");
    }
    if (sha256(planText) !== planRev.sha256) throw new MaterialsError("plan-unavailable");
    const src = planRev.source.script;
    const plan = { materialId: planId, revision: planRevision, sha256: planRev.sha256 };
    return {
      workspaceId: ws.workspace.id,
      filmId,
      plan,
      script,
      // the script the plan was made from, as the plan recorded it; it may differ from the film's selected script
      planSourceScript: src ? { materialId: src.materialId, revision: src.revision, sha256: src.sha256 } : null,
      shotCount: planDrafts(planText).drafts.length,
      writable: !!p.writable,
      shots: join(film.path, "shots"),
      name: draftFileName(plan, script),
    };
  };

  // The stored draft: absent | ok | foreign | unsupported | corrupt. Never follows a link, never writes.
  const read = (id) => {
    if (kind(fs, id.shots) !== "dir") return { state: "foreign", problems: ["shots is not a real folder"] };
    const path = join(id.shots, id.name);
    const k = kind(fs, path);
    if (k === "missing") return { state: "absent" };
    if (k !== "file") return { state: "foreign", problems: [`the draft is a ${k}, not a regular file (links are not followed)`] };
    if (fs.lstatSync(path).size > DRAFT_LIMITS.fileBytes) return { state: "corrupt", problems: [`larger than ${DRAFT_LIMITS.fileBytes} bytes`] };
    let f;
    try {
      f = JSON.parse(decode(fs.readFileSync(path)));
    } catch {
      return { state: "corrupt", problems: ["not valid UTF-8 JSON"] };
    }
    if (!isObject(f) || f.format !== DRAFT_FORMAT) return { state: "foreign", problems: ["not a production draft"] };
    if (f.version !== DRAFT_VERSION) return { state: "unsupported", problems: [`version ${JSON.stringify(f.version)}`] };
    const problems = fileProblems(f, id);
    if (problems.length) return { state: "corrupt", problems: problems.slice(0, 10) };
    if (f.workspaceId !== id.workspaceId || f.filmId !== id.filmId || !samePin(f.plan, id.plan) || !samePin(f.script, id.script)) return { state: "foreign", problems: ["the draft names another workspace, film, plan or script"] };
    return { state: "ok", file: f };
  };
  const others = (id) => (kind(fs, id.shots) === "dir" ? fs.readdirSync(id.shots).filter((n) => DRAFT_FILE.test(n) && n !== id.name).length : 0);
  const publicIdentity = (id) => ({ workspaceId: id.workspaceId, filmId: id.filmId, plan: id.plan, script: id.script, planSourceScript: id.planSourceScript, shotCount: id.shotCount });

  return {
    // GET: the draft saved for this identity, its recent operations (for Check) and how many other drafts the film has.
    get(filmId, planId, planRevision, scriptId, scriptRevision) {
      const id = identity(filmId, planId, planRevision, scriptId, scriptRevision, false);
      const r = read(id);
      const f = r.state === "ok" ? r.file : null;
      return {
        state: r.state,
        writable: id.writable,
        identity: publicIdentity(id),
        saved: f && { revision: f.revision, sha256: f.draftSha256, savedAt: f.savedAt, draft: f.draft },
        operations: f ? f.operations.map((o) => ({ operationId: o.operationId, revision: o.revision })) : [],
        others: others(id),
        ...(r.problems ? { problems: r.problems } : {}),
      };
    },
    // POST { operationId, expected: null | { revision, sha256 }, identity: { workspaceId, plan, script }, draft }.
    save(filmId, planId, planRevision, scriptId, scriptRevision, body) {
      if (!exact(body, ["operationId", "expected", "identity", "draft"]) || !isUuid(body.operationId)) throw new MaterialsError("bad-request", 400);
      const e = body.expected;
      if (!(e === null || (exact(e, ["revision", "sha256"]) && Number.isInteger(e.revision) && e.revision >= 1 && isSha(e.sha256)))) throw new MaterialsError("bad-request", 400);
      const q = body.identity;
      if (!exact(q, ["workspaceId", "plan", "script"]) || typeof q.workspaceId !== "string" || !pinOk(q.plan) || !(q.script === null || pinOk(q.script))) throw new MaterialsError("bad-request", 400);
      const id = identity(filmId, planId, planRevision, scriptId, scriptRevision, true);
      // the browser's identity must be the stores' identity exactly: never mapped onto another plan or script
      if (q.workspaceId !== id.workspaceId || !samePin(q.plan, id.plan) || !samePin(q.script, id.script)) throw new MaterialsError("identity-mismatch");
      const problems = draftProblems(body.draft, id.shotCount);
      if (problems.length) throw new MaterialsError("draft-invalid", 400, { problems: problems.slice(0, 10) });
      const requestSha256 = sha256(canonical({ operationId: body.operationId, expected: e, identity: q, draft: body.draft }));
      const r = read(id);
      if (r.state !== "ok" && r.state !== "absent") throw new MaterialsError(`draft-${r.state}`, 409, { problems: r.problems });
      const cur = r.state === "ok" ? r.file : null;
      const known = cur?.operations.find((o) => o.operationId === body.operationId);
      if (known) {
        if (known.requestSha256 !== requestSha256) throw new MaterialsError("operation-conflict");
        return { operationId: body.operationId, revision: known.revision, current: cur.revision, savedAt: cur.savedAt, replayed: true };
      }
      // a save names the draft it replaces; anything newer is a conflict, never rebased
      if (cur ? !e || e.revision !== cur.revision || e.sha256 !== cur.draftSha256 : e !== null) throw new MaterialsError("stale", 409, { current: cur && { revision: cur.revision, sha256: cur.draftSha256 } });
      if (!id.writable) throw new MaterialsError("read-only");
      const revision = (cur?.revision ?? 0) + 1;
      const savedAt = now().toISOString();
      const file = { format: DRAFT_FORMAT, version: DRAFT_VERSION, workspaceId: id.workspaceId, filmId, plan: id.plan, script: id.script, revision, savedAt, draft: body.draft, draftSha256: sha256(canonical(body.draft)), operations: [...(cur?.operations ?? []), { operationId: body.operationId, requestSha256, revision }].slice(-DRAFT_LIMITS.operations) };
      if (fileProblems(file, id).length) throw new MaterialsError("draft-invalid", 400);
      const bytes = Buffer.from(`${JSON.stringify(file, null, 2)}\n`, "utf8");
      if (bytes.length > DRAFT_LIMITS.fileBytes) throw new MaterialsError("draft-too-large", 413);
      // before the rename nothing is published: a failure leaves the saved draft as it was
      const tmp = writeTemp(fs, id.shots, `.${id.name}.tmp-${randomUUID()}`, bytes, 0o600);
      try {
        fs.renameSync(tmp, join(id.shots, id.name));
      } catch {
        fs.rmSync(tmp, { force: true });
        throw new MaterialsError("write-failed", 500);
      }
      // published: from here on a failure cannot be undone, only reported
      try {
        fsyncDir(fs, id.shots);
      } catch {
        throw new MaterialsError("durability-unknown", 500, { operationId: body.operationId });
      }
      return { operationId: body.operationId, revision, current: revision, savedAt, replayed: false };
    },
  };
}
