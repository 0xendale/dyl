// Film working directories, format 1 (see docs/FILM_PROJECTS.md): a workspace holding one immutable, versioned copy
// of the shared film skill pack and any number of films, each with its own generated id, exact title and brief, and
// links to the pack for Codex (.agents/skills) and Claude (.claude/skills). Node built-ins only.
//
// Writes are staged under owned, identifiable paths and published by one rename; a failure removes only that staging
// path. Inspection is read-only: it uses lstat, reads link targets as strings and never follows or executes anything.
import { createHash, randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeSync } from "node:fs";
import { dirname, isAbsolute, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isEpisodeFormat } from "../../apps/web/src/lib/episode-format.mjs";

export const WORKSPACE_FILE = "dyl-workspace.json";
export const FILM_FILE = "dyl-film.json";
// New workspaces copy the newest pack version; a workspace keeps the version it was created with (its files are
// checked against the hashes it recorded), so older pack folders stay in resources unchanged.
export const PACK_SOURCE = fileURLToPath(new URL("../../resources/film-skills/dyl-film-skills/1.1.0/", import.meta.url));
const FILM_PATHS = { brief: "brief.md", shots: "shots", output: "output" };
const ALIAS_DIRS = [".agents/skills", ".claude/skills"];
const STAGING_FILM = ".dyl-staging-";
const STAGING_WS = ".dyl-workspace-staging-";
const MAX_JSON = 1024 * 1024;
const MAX_BRIEF = 1024 * 1024;
const MAX_TITLE = 500;
const EPISODE_FILE = "dyl-episode.json";
const EPISODE_PLAN = "dyl-episode-plan.md";
export const MAX_EPISODE_PLAN = 12_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;

export class FilmProjectError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.problems = problems;
  }
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const exists = (p) => {
  try {
    lstatSync(p);
    return true;
  } catch (e) {
    if (e.code === "ENOENT") return false;
    throw e;
  }
};
// A relative path in a manifest: posix, normalized, no parent steps, nothing absolute; it stays inside its root.
export function safeRelative(p) {
  return typeof p === "string" && p !== "" && !isAbsolute(p) && !p.includes("\\") && !p.includes("\0") && posix.normalize(p) === p && !p.split("/").includes("..") && p !== ".";
}
// Creates a new file and writes every byte: a short write continues where it stopped, and a write that makes no
// progress fails (the caller then removes its staging folder).
function writeNew(path, data, mode) {
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const fd = openSync(path, "wx", mode);
  try {
    for (let done = 0; done < bytes.length; ) {
      const n = writeSync(fd, bytes, done, bytes.length - done);
      if (!(n > 0)) throw new FilmProjectError(`could not write ${path}: the write made no progress`);
      done += n;
    }
  } finally {
    closeSync(fd);
  }
}
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

// The bundled pack's files (posix relative path → sha256), read from the repository's resources.
export function readPackSource(source = PACK_SOURCE) {
  const manifest = JSON.parse(readFileSync(join(source, "pack.json"), "utf8"));
  const files = {};
  const walk = (dir, rel) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name), r = rel ? `${rel}/${name}` : name, st = lstatSync(full);
      if (st.isDirectory()) walk(full, r);
      else if (st.isFile()) files[r] = sha256(readFileSync(full));
      else throw new FilmProjectError(`the bundled skill pack contains a non-file entry: ${r}`);
    }
  };
  walk(source, "");
  return { name: manifest.name, version: manifest.version, skills: manifest.skills, files, source };
}

// ---- init -----------------------------------------------------------------------------------------------------------

// Creates a new workspace at a path that does not exist yet; never adopts an existing directory.
export function initWorkspace(target, { faults = () => {}, now = () => new Date(), source = PACK_SOURCE } = {}) {
  const root = resolve(target);
  const parent = dirname(root);
  if (!exists(parent) || !lstatSync(parent).isDirectory()) throw new FilmProjectError(`the parent folder does not exist: ${parent}`);
  if (exists(root)) throw new FilmProjectError(`refusing to use an existing path: ${root} (choose a new folder name)`);
  const pack = readPackSource(source);
  const id = randomUUID();
  const staging = join(parent, `${STAGING_WS}${id}`);
  mkdirSync(staging, { mode: 0o700 });
  try {
    const packRel = `skill-packs/${pack.name}@${pack.version}`;
    for (const rel of Object.keys(pack.files)) {
      const to = join(staging, packRel, rel);
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      writeNew(to, readFileSync(join(pack.source, rel)), 0o400);
    }
    faults("afterPack");
    mkdirSync(join(staging, "films"), { mode: 0o700 });
    const manifest = { format: "dyl-film-workspace", version: 1, id, createdAt: now().toISOString(), skillPack: { name: pack.name, version: pack.version, path: packRel, files: pack.files } };
    writeNew(join(staging, WORKSPACE_FILE), json(manifest), 0o600);
    faults("beforePublish");
    if (exists(root)) throw new FilmProjectError(`refusing to use an existing path: ${root}`);
    renameSync(staging, root);
    return { id, path: root };
  } catch (e) {
    rmSync(staging, { recursive: true, force: true });
    throw e;
  }
}

// ---- create ---------------------------------------------------------------------------------------------------------

// What each skill does, for the film's AGENTS.md; only the skills of the workspace's own pack are listed.
const SKILL_SUMMARY = {
  "dyl-shot-plan": "plans shots from the brief",
  "dyl-createvideo-handoff": "prepares a plan for a renderer that is actually available and checks a candidate",
  "dyl-attribute-graph": "lists each shot's setting, mood, pose, props and sound and the pipeline step each feeds",
  "dyl-animation-choreography": "times each shot's anticipation, action, contact and settle beats and its gesture",
};
const skillLines = (skills) => skills.map((s) => `  \`${s}\` ${SKILL_SUMMARY[s] ?? "(see its SKILL.md)"}`).join(";\n");
const filmAgents = (pack, skills) => `# Draw Your Life film

This folder is one film. Work only inside it.

- \`brief.md\` is the user's brief, written exactly as given. Read it; do not rewrite it unless asked.
- \`shots/\` and \`output/\` are working folders for plans, render inputs and candidate files.
- Do not edit \`dyl-film.json\`, this file, \`CLAUDE.md\`, or the skill links under \`.agents/skills\` and \`.claude/skills\`.
- Skills (shared pack ${pack.name}@${pack.version}):
${skillLines(skills)}.
- Skills and this file give no permission to use the network, install software or touch anything outside this film.
- Never invent facts about real people; ask when the brief does not say.
`;

function validText(title, brief) {
  const problems = [];
  if (typeof title !== "string" || !/\S/.test(title)) problems.push("the title must be non-empty text");
  else if (title.length > MAX_TITLE) problems.push(`the title is longer than ${MAX_TITLE} characters`);
  if (!(brief instanceof Uint8Array)) problems.push("the brief must be bytes");
  else if (brief.length > MAX_BRIEF) problems.push(`the brief is larger than ${MAX_BRIEF} bytes`);
  else {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(brief);
    } catch {
      problems.push("the brief is not valid UTF-8");
    }
  }
  return problems;
}

// Adds one film to a valid workspace. The title is kept exactly in the manifest; the brief's bytes exactly in brief.md.
export function createFilm(workspace, { title, brief = new Uint8Array(), collection = false, parentId, outputFormat }, { faults = () => {}, now = () => new Date() } = {}) {
  const root = resolve(workspace);
  const report = inspectWorkspace(root);
  if (!report.ok) throw new FilmProjectError("the workspace is not valid; nothing was created", report.problems);
  if (parentId !== undefined && (collection || !report.films.some((film) => film.id === parentId && !film.parentId))) {
    throw Object.assign(new FilmProjectError("select a film to hold this episode"), { kind: "bad-parent" });
  }
  if (outputFormat !== undefined && (!parentId || !isEpisodeFormat(outputFormat))) {
    throw Object.assign(new FilmProjectError("invalid episode output format"), { kind: "bad-output-format" });
  }
  const textProblems = validText(title, brief);
  if (textProblems.length) throw new FilmProjectError("the film text is not valid; nothing was created", textProblems);
  const pack = report.workspace.skillPack;
  const id = randomUUID();
  const films = join(root, "films");
  const final = join(films, id);
  const staging = join(films, `${STAGING_FILM}${id}`);
  mkdirSync(staging, { mode: 0o700 });
  try {
    writeNew(join(staging, FILM_PATHS.brief), brief, 0o600);
    faults("afterBrief");
    writeNew(join(staging, "AGENTS.md"), filmAgents(pack, report.skills), 0o600);
    writeNew(join(staging, "CLAUDE.md"), "@AGENTS.md\n", 0o600);
    mkdirSync(join(staging, FILM_PATHS.shots), { mode: 0o700 });
    mkdirSync(join(staging, FILM_PATHS.output), { mode: 0o700 });
    for (const aliasDir of ALIAS_DIRS) {
      mkdirSync(join(staging, aliasDir), { recursive: true, mode: 0o700 });
      for (const skill of report.skills) symlinkSync(aliasTarget(pack, skill), join(staging, aliasDir, skill));
    }
    const manifest = { format: "dyl-film", version: 1, id, createdAt: now().toISOString(), title, skillPack: { name: pack.name, version: pack.version }, briefSha256: sha256(brief), paths: FILM_PATHS, materials: [] };
    writeNew(join(staging, FILM_FILE), json(manifest), 0o600);
    if (collection || parentId) writeNew(join(staging, EPISODE_FILE), json({ version: 1, parentId: parentId ?? null, ...(outputFormat ? { outputFormat } : {}) }), 0o600);
    faults("beforePublish");
    if (exists(final)) throw new FilmProjectError(`a film folder already exists: ${final}`);
    renameSync(staging, final);
    return { id, path: final };
  } catch (e) {
    rmSync(staging, { recursive: true, force: true });
    throw e;
  }
}

// From films/<id>/<.agents|.claude>/skills/<skill> up to the workspace, then into the pack.
const aliasTarget = (pack, skill) => `../../../../${pack.path}/${skill}`;

// ---- inspect (read-only) --------------------------------------------------------------------------------------------

function readJson(path, problems, where) {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    problems.push(`${where}: missing`);
    return undefined;
  }
  if (!st.isFile()) return void problems.push(`${where}: not a regular file`);
  if (st.size > MAX_JSON) return void problems.push(`${where}: larger than ${MAX_JSON} bytes`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    problems.push(`${where}: not valid JSON`);
    return undefined;
  }
}
function exactKeys(value, keys, problems, where) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return problems.push(`${where}: must be an object`), false;
  const have = Object.keys(value).sort().join(","), want = [...keys].sort().join(",");
  if (have !== want) return problems.push(`${where}: unexpected fields (have ${have || "none"}; want ${want})`), false;
  return true;
}
const kind = (path) => {
  try {
    const st = lstatSync(path);
    return st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
  } catch {
    return "missing";
  }
};

// The kind of base/rel when every folder between them is a real folder; a link or file on the way is reported as
// "via-link"/"via-other" and nothing beneath it is touched (no stat, read or listing through it).
function kindWithin(base, rel) {
  const parts = rel.split("/");
  for (let i = 1; i < parts.length; i++) {
    const k = kind(join(base, ...parts.slice(0, i)));
    if (k !== "dir") return k === "symlink" ? "via-link" : k === "missing" ? "missing" : "via-other";
  }
  return kind(join(base, rel));
}
const describeKind = (k) => (k === "via-link" ? "reached through a link" : k === "via-other" ? "reached through something that is not a folder" : k === "missing" ? "missing" : `a ${k}`);

// Validates a workspace and every film in it without changing anything. Returns { ok, problems, warnings, ... }.
// The workspace path is taken as given, including any links among its parent folders (the caller chose it); the
// workspace folder itself must not be a link, and nothing inside it is followed.
export function inspectWorkspace(workspace) {
  const root = resolve(workspace);
  const problems = [], warnings = [], films = [];
  const out = { ok: false, path: root, problems, warnings, films, workspace: undefined, skills: [] };
  if (kind(root) !== "dir") return problems.push(`${root}: not a directory (links are not followed)`), out;
  const ws = readJson(join(root, WORKSPACE_FILE), problems, WORKSPACE_FILE);
  if (!ws || !exactKeys(ws, ["format", "version", "id", "createdAt", "skillPack"], problems, WORKSPACE_FILE)) return out;
  if (ws.format !== "dyl-film-workspace") problems.push(`${WORKSPACE_FILE}: not a film workspace (format ${JSON.stringify(ws.format)})`);
  if (ws.version !== 1) problems.push(`${WORKSPACE_FILE}: unsupported version ${JSON.stringify(ws.version)}`);
  if (!UUID.test(String(ws.id))) problems.push(`${WORKSPACE_FILE}: id is not a UUID`);
  if (problems.length) return out;
  const pack = ws.skillPack;
  if (!exactKeys(pack, ["name", "version", "path", "files"], problems, `${WORKSPACE_FILE} skillPack`)) return out;
  if (!safeRelative(pack.path) || pack.path !== `skill-packs/${pack.name}@${pack.version}`) return problems.push(`${WORKSPACE_FILE}: skill pack path is not the expected relative path`), out;
  out.workspace = ws;
  // pack: every listed file a regular file with the recorded hash, and nothing unlisted
  const packRoot = join(root, pack.path);
  if (kindWithin(root, pack.path) !== "dir") return problems.push(`skill pack folder ${pack.path} is missing or not a real folder`), out;
  const listed = typeof pack.files === "object" && pack.files ? pack.files : {};
  for (const [rel, hash] of Object.entries(listed)) {
    if (!safeRelative(rel) || !SHA.test(String(hash))) {
      problems.push(`skill pack: bad entry ${JSON.stringify(rel)}`);
      continue;
    }
    const k = kindWithin(packRoot, rel);
    if (k !== "file") problems.push(`skill pack: ${rel} is ${describeKind(k)}, not a regular file`);
    else if (sha256(readFileSync(join(packRoot, rel))) !== hash) problems.push(`skill pack: ${rel} does not match its recorded hash`);
  }
  const walk = (dir, rel) => {
    for (const name of readdirSync(dir)) {
      const r = rel ? `${rel}/${name}` : name, k = kind(join(dir, name));
      if (k === "dir") walk(join(dir, name), r);
      else if (!Object.hasOwn(listed, r)) problems.push(`skill pack: unlisted ${k} ${r}`);
    }
  };
  walk(packRoot, "");
  const packManifest = Object.hasOwn(listed, "pack.json") && kind(join(packRoot, "pack.json")) === "file" ? readJson(join(packRoot, "pack.json"), problems, "skill pack pack.json") : undefined;
  if (!packManifest || packManifest.name !== pack.name || packManifest.version !== pack.version || !Array.isArray(packManifest.skills)) problems.push("skill pack: pack.json is missing or does not match the workspace");
  else {
    out.skills = packManifest.skills.filter((s) => typeof s === "string" && /^[a-z0-9-]+$/.test(s));
    for (const s of out.skills) if (!Object.hasOwn(listed, `${s}/SKILL.md`)) problems.push(`skill pack: ${s}/SKILL.md is not listed`);
  }
  // films
  const filmsDir = join(root, "films");
  if (kind(filmsDir) !== "dir") return problems.push("films: missing or not a real folder"), out;
  for (const name of readdirSync(filmsDir).sort()) {
    const path = join(filmsDir, name), k = kind(path);
    if (name.startsWith(STAGING_FILM)) warnings.push(`films/${name}: unfinished staging folder from an interrupted create (not a film)`);
    else if (k === "symlink") problems.push(`films/${name}: a link, not a film folder`);
    else if (!UUID.test(name) || k !== "dir") warnings.push(`films/${name}: not a film folder; ignored`);
    else films.push(inspectFilm(path, name, pack, out.skills, problems, warnings));
  }
  const roots = new Set(films.filter((film) => !film.parentId).map((film) => film.id));
  for (const { id, parentId } of films) {
    if (parentId && !roots.has(parentId)) problems.push(`films/${id}/${EPISODE_FILE}: episode parent must be a top-level film`);
  }
  out.ok = problems.length === 0;
  return out;
}

function inspectFilm(path, id, pack, skills, problems, warnings) {
  const where = `films/${id}`;
  const before = problems.length;
  const m = readJson(join(path, FILM_FILE), problems, `${where}/${FILM_FILE}`);
  const film = { id, path, title: undefined, briefEdited: undefined, ok: false };
  if (m && exactKeys(m, ["format", "version", "id", "createdAt", "title", "skillPack", "briefSha256", "paths", "materials"], problems, `${where}/${FILM_FILE}`)) {
    if (m.format !== "dyl-film") problems.push(`${where}: not a film manifest (format ${JSON.stringify(m.format)})`);
    else if (m.version !== 1) problems.push(`${where}: unsupported film version ${JSON.stringify(m.version)}`);
    else {
      if (m.id !== id) problems.push(`${where}: manifest id does not match its folder name`);
      if (typeof m.title !== "string" || !/\S/.test(m.title)) problems.push(`${where}: title must be non-empty text`);
      if (!m.skillPack || m.skillPack.name !== pack.name || m.skillPack.version !== pack.version) problems.push(`${where}: refers to a different skill pack than the workspace`);
      if (!SHA.test(String(m.briefSha256))) problems.push(`${where}: briefSha256 is not a sha256`);
      if (!exactKeys(m.paths, Object.keys(FILM_PATHS), problems, `${where} paths`) || Object.entries(FILM_PATHS).some(([k, v]) => m.paths[k] !== v || !safeRelative(m.paths[k]))) problems.push(`${where}: paths must be the fixed format-1 relative paths`);
      if (!Array.isArray(m.materials) || m.materials.length) problems.push(`${where}: materials must be an empty list in format 1`);
      film.title = m.title;
      film.createdAt = m.createdAt;
    }
  }
  const episodePath = join(path, EPISODE_FILE);
  if (exists(episodePath)) {
    const metadata = readJson(episodePath, problems, `${where}/${EPISODE_FILE}`);
    if (metadata && exactKeys(metadata, metadata.outputFormat === undefined ? ["version", "parentId"] : ["version", "parentId", "outputFormat"], problems, `${where}/${EPISODE_FILE}`)) {
      if (metadata.version !== 1 || (metadata.parentId !== null && (typeof metadata.parentId !== "string" || !UUID.test(metadata.parentId)))) {
        problems.push(`${where}/${EPISODE_FILE}: invalid episode metadata`);
      } else if (metadata.outputFormat !== undefined && (metadata.parentId === null || !isEpisodeFormat(metadata.outputFormat))) {
        problems.push(`${where}/${EPISODE_FILE}: invalid episode output format`);
      } else if (metadata.parentId === null) film.collection = true;
      else {
        film.parentId = metadata.parentId;
        if (metadata.outputFormat !== undefined) film.outputFormat = metadata.outputFormat;
      }
    }
  }
  const expect = { [FILM_PATHS.brief]: "file", "AGENTS.md": "file", "CLAUDE.md": "file", [FILM_PATHS.shots]: "dir", [FILM_PATHS.output]: "dir", ".agents": "dir", ".claude": "dir" };
  for (const [rel, want] of Object.entries(expect)) {
    const k = kind(join(path, rel));
    if (k !== want) problems.push(`${where}/${rel}: expected a ${want === "dir" ? "real folder" : "regular file"}, found ${k}`);
  }
  for (const aliasDir of ALIAS_DIRS) {
    const dir = join(path, aliasDir);
    // both .agents (or .claude) and its skills folder must be real folders before anything inside is listed
    const k = kindWithin(path, aliasDir);
    if (k !== "dir") {
      problems.push(`${where}/${aliasDir}: expected a real folder, found ${describeKind(k)}`);
      continue;
    }
    const names = readdirSync(dir).sort();
    for (const n of names) if (!skills.includes(n)) problems.push(`${where}/${aliasDir}/${n}: not a skill of the workspace pack`);
    for (const s of skills) {
      const p = join(dir, s), k = kind(p);
      if (k !== "symlink") problems.push(`${where}/${aliasDir}/${s}: expected a link to the shared pack, found ${k}`);
      else if (readlinkSync(p) !== aliasTarget(pack, s)) problems.push(`${where}/${aliasDir}/${s}: links somewhere other than the shared pack`);
    }
  }
  if (kind(join(path, FILM_PATHS.brief)) === "file" && m && SHA.test(String(m.briefSha256))) film.briefEdited = sha256(readFileSync(join(path, FILM_PATHS.brief))) !== m.briefSha256;
  if (film.briefEdited) warnings.push(`${where}/brief.md: edited since the film was created (working data)`);
  film.ok = problems.length === before;
  return film;
}

// Reads one film's title and brief after validating the whole workspace (the same checks as inspect): the film must
// be a valid film folder named by its UUID, and its brief must be valid UTF-8. Nothing is written.
export function readFilm(workspace, id) {
  const fail = (kind, message, problems) => Object.assign(new FilmProjectError(message, problems), { kind });
  if (typeof id !== "string" || !UUID.test(id)) throw fail("not-found", "not a film id", ["the film id is not a UUID"]);
  const report = inspectWorkspace(workspace);
  if (!report.ok) throw fail("workspace-invalid", "the workspace is not valid", report.problems);
  const film = report.films.find((f) => f.id === id);
  if (!film) throw fail("not-found", "no such film", [`films/${id}: not found`]);
  let brief;
  try {
    brief = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(join(film.path, FILM_PATHS.brief)));
  } catch {
    throw fail("unreadable", "the film's brief cannot be read as UTF-8 text", [`films/${id}/brief.md: not valid UTF-8`]);
  }
  return { ...filmSummary(film), brief };
}

export function filmSummary({ id, title, collection, parentId, outputFormat }) {
  return { id, title, ...(collection ? { collection } : {}), ...(parentId ? { parentId } : {}), ...(outputFormat ? { outputFormat } : {}) };
}

export const briefRevision = (brief) => sha256(Buffer.from(brief));

export function editFilmBrief(workspace, id, { brief, expected }) {
  const film = readFilm(workspace, id);
  if (typeof brief !== "string" || !brief.isWellFormed()) throw Object.assign(new FilmProjectError("invalid brief"), { kind: "bad-brief" });
  const bytes = Buffer.from(brief);
  if (bytes.length > MAX_BRIEF) throw Object.assign(new FilmProjectError("invalid brief"), { kind: "bad-brief" });
  if (film.brief !== brief) {
    if (briefRevision(film.brief) !== expected) throw Object.assign(new FilmProjectError("film brief changed"), { kind: "brief-conflict" });
    replaceFilmFile(join(resolve(workspace), "films", id, FILM_PATHS.brief), bytes);
  }
  return { ...film, brief, briefRevision: briefRevision(brief) };
}

export function renameFilm(workspace, id, { title, expected }) {
  const film = readFilm(workspace, id);
  if (validText(title, new Uint8Array()).length) throw Object.assign(new FilmProjectError("invalid title"), { kind: "bad-title" });
  if (film.title === title) return filmSummary(film);
  if (film.title !== expected) throw Object.assign(new FilmProjectError("film title changed"), { kind: "title-conflict" });
  const path = join(resolve(workspace), "films", id, FILM_FILE);
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  replaceFilmFile(path, json({ ...manifest, title }));
  return { ...filmSummary(film), title };
}

function replaceFilmFile(path, text) {
  const staging = `${path}.staging-${randomUUID()}`;
  try {
    writeNew(staging, text, 0o600);
    renameSync(staging, path);
  } finally {
    rmSync(staging, { force: true });
  }
}

export function episodePlan(workspace, id, edit) {
  const film = readFilm(workspace, id);
  if (film.collection) throw Object.assign(new FilmProjectError("select an episode"), { kind: "not-found" });
  const path = join(resolve(workspace), "films", id, EPISODE_PLAN);
  let text = "";
  if (exists(path)) {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > MAX_EPISODE_PLAN * 4) throw new FilmProjectError("invalid episode plan file");
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
    if (text.length > MAX_EPISODE_PLAN) throw new FilmProjectError("invalid episode plan length");
  }
  const revision = sha256(Buffer.from(text));
  if (!edit || edit.text === text) return { text, revision };
  if (edit.expected !== revision) throw Object.assign(new FilmProjectError("episode plan changed"), { kind: "plan-conflict" });
  // Check and replacement are synchronous within the companion.
  replaceFilmFile(path, edit.text);
  return { text: edit.text, revision: sha256(Buffer.from(edit.text)) };
}
