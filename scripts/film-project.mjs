#!/usr/bin/env node
// Film working directories (docs/FILM_PROJECTS.md): create a workspace, add films, inspect read-only.
//   node scripts/film-project.mjs init <new-folder>
//   node scripts/film-project.mjs create <workspace> (--title <text> | --title-file <file>) [--brief-file <file>]
//   node scripts/film-project.mjs inspect <workspace> [--json]
//   node scripts/film-project.mjs materials-inspect <workspace> [--store scripts|shot-plans|film-resources] [--json]
//   node scripts/film-project.mjs materials-unlock <workspace> [--store scripts|shot-plans|film-resources] --token <token>   (after a crash)
// Exit codes: 0 ok · 1 invalid or refused · 2 usage.
import { readFileSync } from "node:fs";
import { createFilm, FilmProjectError, initWorkspace, inspectWorkspace } from "./lib/film-project.mjs";
import { inspectMaterials, PLANS, SCRIPTS, unlock } from "./lib/script-materials.mjs";
import { inspectResources, RESOURCES } from "./lib/film-resources.mjs";

const USAGE = "usage: film-project.mjs init <new-folder> | create <workspace> (--title <text> | --title-file <file>) [--brief-file <file>] | inspect <workspace> [--json] | materials-inspect <workspace> [--store scripts|shot-plans|film-resources] [--json] | materials-unlock <workspace> [--store scripts|shot-plans|film-resources] --token <token>";
const [command, target, ...rest] = process.argv.slice(2);
const opt = (name) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : undefined;
};
const usage = (why) => {
  if (why) console.error(why);
  console.error(USAGE);
  process.exit(2);
};

try {
  if (!target) usage();
  if (command === "init") {
    const { id, path } = initWorkspace(target);
    console.log(`workspace ${id}\n${path}`);
  } else if (command === "create") {
    const titleArg = opt("--title"), titleFile = opt("--title-file"), briefFile = opt("--brief-file");
    if ((titleArg === undefined) === (titleFile === undefined)) usage("give exactly one of --title or --title-file");
    // A title file is taken exactly as written (line endings and a byte-order mark included); it must be UTF-8.
    let title = titleArg;
    if (title === undefined) {
      const raw = readFileSync(titleFile);
      try {
        title = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
      } catch {
        console.error("the title file is not valid UTF-8; nothing was created");
        process.exit(1);
      }
    }
    const brief = briefFile ? readFileSync(briefFile) : new Uint8Array();
    const { id, path } = createFilm(target, { title, brief });
    console.log(`film ${id}\n${path}`);
  } else if (command === "inspect") {
    const r = inspectWorkspace(target);
    if (rest.includes("--json")) console.log(JSON.stringify({ ok: r.ok, path: r.path, problems: r.problems, warnings: r.warnings, skillPack: r.workspace && { name: r.workspace.skillPack.name, version: r.workspace.skillPack.version }, skills: r.skills, films: r.films.map(({ id, title, briefEdited, ok }) => ({ id, title, briefEdited, ok })) }, null, 2));
    else {
      console.log(`${r.ok ? "valid" : "NOT valid"} workspace: ${r.path}`);
      if (r.workspace) console.log(`skill pack ${r.workspace.skillPack.name}@${r.workspace.skillPack.version} (${Object.keys(r.workspace.skillPack.files).length} files): ${r.skills.join(", ")}`);
      for (const f of r.films) console.log(`film ${f.id}${f.ok ? "" : " (problems)"}: ${f.title ?? "?"}`);
      for (const p of r.problems) console.log(`problem: ${p}`);
      for (const w of r.warnings) console.log(`note: ${w}`);
    }
    process.exit(r.ok ? 0 : 1);
  } else if (command === "materials-inspect" || command === "materials-unlock") {
    // which store: scripts (default) or shot plans; anything else is refused before anything is read or removed
    // a --store with no value is an error, not the default: unlocking the wrong store cannot be undone
    const storeName = rest.includes("--store") ? opt("--store") : "scripts";
    if (storeName === undefined) usage("give a value for --store: scripts or shot-plans");
    if (!["scripts", "shot-plans", "film-resources"].includes(storeName)) usage(`unknown store: ${storeName} (use scripts, shot-plans or film-resources)`);
    const store = storeName === "shot-plans" ? PLANS : storeName === "film-resources" ? RESOURCES : SCRIPTS;
    if (command === "materials-unlock") {
      const token = opt("--token");
      if (!token) usage(`give --token <token> from ${store.dir}/.lock`);
      const r = unlock(target, token, { store });
      console.log(r.ok ? "removed the lock of a companion that is no longer running" : `not unlocked: ${r.reason}`);
      process.exit(r.ok ? 0 : 1);
    }
    if (store === RESOURCES) {
      const r = inspectResources(target);
      const items = r.ledger?.items ?? [];
      if (rest.includes("--json")) console.log(JSON.stringify({ state: r.state, path: r.path, problems: r.problems, warnings: r.warnings, items: items.map((i) => ({ id: i.id, kind: i.kind, key: i.key, revisions: i.revisions.length })), bindings: r.ledger?.bindings ?? {} }, null, 2));
      else {
        console.log(`film resources: ${r.state} (${r.path})`);
        for (const i of items) console.log(`${i.kind} ${i.id} ${i.key}: ${i.title} (${i.revisions.length} revision${i.revisions.length === 1 ? "" : "s"})`);
        for (const p of r.problems) console.log(`problem: ${p}`);
        for (const w of r.warnings) console.log(`note: ${w}`);
      }
      process.exit(r.state === "ok" || r.state === "absent" ? 0 : 1);
    }
    const r = inspectMaterials(target, { store });
    const materials = r.ledger?.materials ?? [];
    if (rest.includes("--json")) console.log(JSON.stringify({ state: r.state, path: r.path, problems: r.problems, warnings: r.warnings, materials: materials.map((m) => ({ id: m.id, title: m.title, revisions: m.revisions.length })), adoptions: r.ledger?.adoptions ?? {} }, null, 2));
    else {
      console.log(`${storeName === "shot-plans" ? "shot plans" : "script materials"}: ${r.state} (${r.path})`);
      for (const m of materials) console.log(`material ${m.id}: ${m.title} (${m.revisions.length} revision${m.revisions.length === 1 ? "" : "s"})`);
      for (const [film, a] of Object.entries(r.ledger?.adoptions ?? {})) console.log(`film ${film} uses ${a.materialId} revision ${a.revision}`);
      for (const p of r.problems) console.log(`problem: ${p}`);
      for (const w of r.warnings) console.log(`note: ${w}`);
    }
    process.exit(r.state === "ok" || r.state === "absent" ? 0 : 1);
  } else usage(`unknown command: ${command ?? ""}`);
} catch (e) {
  if (e instanceof FilmProjectError) {
    console.error(e.message);
    for (const p of e.problems) console.error(`problem: ${p}`);
    process.exit(1);
  }
  if (e && e.code) {
    console.error(`${e.code}: ${e.message}`);
    process.exit(1);
  }
  throw e;
}
