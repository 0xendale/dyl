// A film's cast (docs/FILM_PROJECTS.md, "Cast"): the characters and sets a video job designed, kept once the owner
// approves them so later episodes reuse them instead of redrawing them. Node built-ins only.
//
// A finished job may leave candidates in its folder:
//   <job>/cast/<key>/design.md     what must stay the same (look, proportions, palette, costume)
//   <job>/cast/<key>/sheet.jpg     a model sheet rendered from the code
//   <job>/cast/<key>/code/…        the self-contained modules that draw it (.js .mjs .json, .swift for titles)
// Approving one copies it, unchanged, to the top-level film (episodes share their parent's cast):
//   films/<film>/output/cast/<key>/<n>/              written once, published by one rename
//   films/<film>/output/cast/<key>/<n>/cast.json     its files with SHA-256 and where it came from (job, engine, style)
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isRetiredEngine, isRetiredStyle } from "../../apps/web/src/lib/style-plan.mjs";
import { readFilm } from "./film-project.mjs";

export const CAST_LIMITS = { members: 6, files: 24, codeBytes: 512 * 1024, designBytes: 16 * 1024, sheetBytes: 4 * 1024 * 1024 };
export const CAST_DIR = join("output", "cast");
const KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
const CODE_FILE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}\.(?:js|mjs|json|swift)$/;
const LEGACY_CODE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}\.py$/;
const reusable = (manifest) => !isRetiredEngine(manifest.source?.engine) && !isRetiredStyle(manifest.source?.style)
  && !manifest.files.some(({ path }) => LEGACY_CODE.test(path.split("/").at(-1)));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isFile = (p) => existsSync(p) && lstatSync(p).isFile();
const isDir = (p) => existsSync(p) && lstatSync(p).isDirectory();
const isJpeg = (b) => b.length >= 4 && b[0] === 0xff && b[1] === 0xd8;

export class CastError extends Error {
  constructor(category, status) {
    super(category);
    this.category = category;
    this.status = status;
  }
}

// One candidate folder as files [{path, bytes}], or null when it is not a well-formed cast member. Links are never
// followed and anything unexpected disqualifies it, so what is approved is exactly what the owner saw.
export function readMember(dir, { historical = false } = {}) {
  if (!isDir(dir)) return null;
  const names = readdirSync(dir).sort();
  if (names.join() !== "code,design.md,sheet.jpg" || !isFile(join(dir, "design.md")) || !isFile(join(dir, "sheet.jpg")) || !isDir(join(dir, "code"))) return null;
  const design = readFileSync(join(dir, "design.md")), sheet = readFileSync(join(dir, "sheet.jpg"));
  if (design.length === 0 || design.length > CAST_LIMITS.designBytes || !Buffer.from(design).toString("utf8").isWellFormed() || !isJpeg(sheet) || sheet.length > CAST_LIMITS.sheetBytes) return null;
  const code = readdirSync(join(dir, "code")).sort();
  if (!code.length || code.length > CAST_LIMITS.files || !code.every((n) => (CODE_FILE.test(n) || (historical && LEGACY_CODE.test(n))) && isFile(join(dir, "code", n)))) return null;
  const files = code.map((n) => ({ path: `code/${n}`, bytes: readFileSync(join(dir, "code", n)) }));
  if (files.reduce((s, f) => s + f.bytes.length, 0) > CAST_LIMITS.codeBytes) return null;
  return [{ path: "design.md", bytes: design }, { path: "sheet.jpg", bytes: sheet }, ...files];
}

// The keys of a job's well-formed candidates (at most CAST_LIMITS.members, in name order).
export function castCandidates(jobDir) {
  const dir = join(jobDir, "cast");
  if (!isDir(dir)) return [];
  return readdirSync(dir).sort().filter((k) => KEY.test(k) && readMember(join(dir, k))).slice(0, CAST_LIMITS.members);
}

export function createCastStore({ workspace, now = () => new Date() }) {
  const root = (filmId) => {
    let film;
    try {
      film = readFilm(workspace, filmId);
    } catch {
      throw new CastError("film-not-found", 404);
    }
    return film.parentId ?? film.id;
  };
  const castDir = (filmId) => join(workspace, "films", root(filmId), CAST_DIR);
  const readRevision = (dir) => {
    try {
      const m = JSON.parse(readFileSync(join(dir, "cast.json"), "utf8"));
      return m.format === "dyl-film-cast" && m.version === 1 && Array.isArray(m.files)
        && m.files.every(({ path }) => typeof path === "string" && (path === "sheet.jpg" || path === "design.md"
          || (path.startsWith("code/") && (CODE_FILE.test(path.slice(5)) || LEGACY_CODE.test(path.slice(5)))))) ? m : null;
    } catch {
      return null;
    }
  };
  const revisionsOf = (dir) =>
    (isDir(dir) ? readdirSync(dir) : []).filter((n) => /^[1-9][0-9]{0,5}$/.test(n)).map(Number).sort((a, b) => a - b).flatMap((n) => {
      const m = readRevision(join(dir, String(n)));
      return m && m.revision === n ? [m] : [];
    });
  const revision = (filmId, key, n) => {
    if (!KEY.test(key) || !Number.isSafeInteger(n) || n < 1) throw new CastError("cast-not-found", 404);
    const dir = join(castDir(filmId), key, String(n)), m = readRevision(dir);
    if (!m || m.key !== key || m.revision !== n) throw new CastError("cast-not-found", 404);
    return { dir, manifest: m };
  };
  // the files of one approved revision, checked against its manifest
  const filesOf = ({ dir, manifest }, select = () => true) => {
    return manifest.files.filter(select).map(({ path, sha256: want }) => {
      const p = join(dir, ...path.split("/"));
      const bytes = isFile(p) ? readFileSync(p) : null;
      if (!bytes || sha256(bytes) !== want) throw new CastError("cast-changed", 409);
      return { path, bytes };
    });
  };

  return {
    list(filmId) {
      const dir = castDir(filmId);
      return (isDir(dir) ? readdirSync(dir) : []).filter((k) => KEY.test(k)).sort().flatMap((key) => {
        const revisions = revisionsOf(join(dir, key));
        if (!revisions.length) return [];
        const latest = revisions.at(-1);
        const design = readFileSync(join(dir, key, String(latest.revision), "design.md"), "utf8");
        return [{ key, revisions: revisions.map((entry) => ({ revision: entry.revision, sha256: entry.sha256, approvedAt: entry.approvedAt, source: entry.source, ...(!reusable(entry) && { reusable: false }) })), design }];
      });
    },
    // Copies a job's candidate, exactly as it is now, into the film's cast as the key's next revision.
    approve(filmId, { jobId, jobDir, engine, style, filmId: madeFor }, key) {
      if (!KEY.test(key)) throw new CastError("cast-not-found", 404);
      const files = readMember(join(jobDir, "cast", key));
      if (!files) throw new CastError("cast-not-found", 404);
      const dir = join(castDir(filmId), key);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const latest = revisionsOf(dir).at(-1);
      const list = files.map(({ path, bytes }) => ({ path, sha256: sha256(bytes), bytes: bytes.length }));
      const id = sha256(Buffer.from(JSON.stringify(list.map(({ path, sha256 }) => [path, sha256]))));
      if (latest?.sha256 === id) return { key, ...latest };
      const n = (latest?.revision ?? 0) + 1;
      const manifest = { format: "dyl-film-cast", version: 1, key, revision: n, sha256: id, approvedAt: now().toISOString(), source: { kind: "video-job", filmId: madeFor, jobId, engine, style }, files: list };
      const staging = join(dir, `.staging-${randomBytes(6).toString("hex")}`);
      try {
        mkdirSync(join(staging, "code"), { recursive: true, mode: 0o700 });
        for (const { path, bytes } of files) writeFileSync(join(staging, ...path.split("/")), bytes, { mode: 0o600, flag: "wx" });
        writeFileSync(join(staging, "cast.json"), `${JSON.stringify(manifest, null, 1)}\n`, { mode: 0o600, flag: "wx" });
        // a revision folder is published once; another companion that took this number first wins
        renameSync(staging, join(dir, String(n)));
      } catch (error) {
        rmSync(staging, { recursive: true, force: true });
        if (["EEXIST", "ENOTEMPTY"].includes(error.code)) throw new CastError("cast-changed", 409);
        throw error;
      }
      const { files: _, ...summary } = manifest;
      return summary;
    },
    sheet(filmId, key, n) {
      const [sheet] = filesOf(revision(filmId, key, n), (f) => f.path === "sheet.jpg");
      if (!sheet) throw new CastError("cast-not-found", 404);
      return sheet.bytes;
    },
    // pinned revisions for a job: what the brief lists (and the preview hashes), and a copy into the job folder
    pins(filmId, pins) {
      return pins.map(({ key, revision: n }) => {
        const approved = revision(filmId, key, n);
        if (!reusable(approved.manifest)) throw new CastError("cast-not-found", 404);
        return { key, revision: n, sha256: approved.manifest.sha256, files: filesOf(approved) };
      });
    },
  };
}

// Copies pinned cast into a job folder as <job>/cast/<key>/…, the layout the job is asked to keep.
export function stageCast(jobDir, pinned) {
  for (const { key, files } of pinned) {
    for (const { path, bytes } of files) {
      const p = join(jobDir, "cast", key, ...path.split("/"));
      mkdirSync(join(p, ".."), { recursive: true, mode: 0o700 });
      writeFileSync(p, bytes, { mode: 0o600, flag: "wx" });
    }
  }
}
