// Shared synthetic fixtures for the film-resources and scene-data tests (not a test file itself).
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, initWorkspace } from "../lib/film-project.mjs";
import { acquireLock, createMaterialsStore, PLANS } from "../lib/script-materials.mjs";

// A workspace with film A using a script and a shot plan made from it (synthetic text), plus film B with nothing.
export function seedWorkspace(dir = mkdtempSync(join(tmpdir(), "film-resources-"))) {
  const ws = join(dir, "ws");
  initWorkspace(ws);
  const a = createFilm(ws, { title: "Synthetic letter film", brief: Buffer.from("A synthetic brief.\n") }).id;
  const b = createFilm(ws, { title: "Other", brief: Buffer.from("Other.\n") }).id;
  const reply = { script: null, task: null, text: "" };
  const chat = { completedReply: () => ({ filmId: a, text: reply.text, responseLanguage: "en", completedAt: "2026-11-11T00:00:00.000Z", task: reply.task, script: reply.script }) };
  const sLock = acquireLock(ws).token, pLock = acquireLock(ws, { store: PLANS }).token;
  const scripts = createMaterialsStore({ workspace: ws, token: sLock, chat });
  const plans = createMaterialsStore({ workspace: ws, token: pLock, chat, store: PLANS });
  reply.text = "SCENE 1 — A synthetic evening room. She receives a letter and reads it.\n";
  const sp = scripts.preview("c".repeat(24), 0, { destination: { kind: "new", title: "Synthetic script" }, adopt: true, expectedAdoption: null });
  scripts.commit({ candidateId: sp.candidateId, operationId: randomUUID() });
  const sel = scripts.selectedScript(a);
  Object.assign(reply, { task: "shot-plan@1", script: { materialId: sel.materialId, revision: sel.revision, sha256: sel.sha256, operationId: sel.operationId }, text: "Shot 1 · 6s\nAction: she takes the letter.\n\nShot 2 · 6s\nAction: she opens it.\n\nShot 3 · 6s\nAction: she reads it.\n\nShot 4 · 6s\nAction: she looks up.\n" });
  const pp = plans.preview("c".repeat(24), 1, { destination: { kind: "new", title: "Synthetic plan" }, adopt: true, expectedAdoption: null });
  plans.commit({ candidateId: pp.candidateId, operationId: randomUUID() });
  const planRev = plans.summary().materials[0];
  const plan = { materialId: planRev.id, revision: 1, sha256: planRev.revisions[0].sha256 };
  return { dir, ws, a, b, plan, scripts, plans, reply, locks: { scripts: sLock, plans: pLock } };
}
