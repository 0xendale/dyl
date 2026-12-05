// Tests for scripts/film-project.mjs and scripts/lib/film-project.mjs on temporary directories.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { createFilm, FilmProjectError, initWorkspace, inspectWorkspace, PACK_SOURCE, readFilm, readPackSource } from "../lib/film-project.mjs";

const CLI = "scripts/film-project.mjs";
const PACK = `skill-packs/dyl-film-skills@${readPackSource().version}`;
const LEGACY_SOURCE = join(PACK_SOURCE, "..", "1.0.0");
const temp = () => mkdtempSync(join(tmpdir(), "film-project-"));
const bytes = (s) => new TextEncoder().encode(s);
// A UUID-shaped id made of one repeated hex digit, built at runtime.
const fakeId = (d) => [8, 4, 4, 4, 12].map((n) => d.repeat(n)).join("-");
const cleanup = (dir) => {
  // pack files are read-only; their folders are writable, so removal works as is
  rmSync(dir, { recursive: true, force: true });
};
// Everything under a root, for "nothing changed" checks: type, mode, content hash or link target.
function snapshot(root) {
  const out = {};
  const walk = (dir, rel) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name), r = rel ? `${rel}/${name}` : name, st = lstatSync(p);
      if (st.isSymbolicLink()) out[r] = `link ${readlinkSync(p)}`;
      else if (st.isDirectory()) {
        out[r] = `dir ${st.mode & 0o777}`;
        walk(p, r);
      } else out[r] = `file ${st.mode & 0o777} ${createHash("sha256").update(readFileSync(p)).digest("hex")}`;
    }
  };
  walk(root, "");
  return out;
}
function workspace() {
  const dir = temp();
  const ws = join(dir, "ws");
  initWorkspace(ws);
  return { dir, ws };
}
const films = (ws) => readdirSync(join(ws, "films"));

test("two films share one pack but keep their own identity and exact text", () => {
  const { dir, ws } = workspace();
  try {
    const briefA = bytes("Dòng một — tiếng Việt\r\nLine two with trailing spaces   \n\n  indented\tTAB");
    const briefB = bytes("No final newline, emoji 🎬, combining é");
    const a = createFilm(ws, { title: "  Chiếc phong bì đỏ  ", brief: briefA });
    const b = createFilm(ws, { title: "Second film\nwith a newline", brief: briefB });
    assert.notEqual(a.id, b.id);
    assert.deepEqual(readFileSync(join(a.path, "brief.md")), Buffer.from(briefA));
    assert.deepEqual(readFileSync(join(b.path, "brief.md")), Buffer.from(briefB));
    assert.equal(JSON.parse(readFileSync(join(a.path, "dyl-film.json"), "utf8")).title, "  Chiếc phong bì đỏ  ");
    assert.equal(JSON.parse(readFileSync(join(b.path, "dyl-film.json"), "utf8")).title, "Second film\nwith a newline");
    // folders are named by generated ids only
    assert.deepEqual(films(ws).sort(), [a.id, b.id].sort());
    // both films' Codex and Claude aliases point at the same shared pack
    for (const f of [a, b])
      for (const alias of [".agents/skills", ".claude/skills"]) {
        assert.equal(readlinkSync(join(f.path, alias, "dyl-shot-plan")), `../../../../${PACK}/dyl-shot-plan`);
        assert.match(readFileSync(join(f.path, alias, "dyl-shot-plan", "SKILL.md"), "utf8"), /^---\nname: dyl-shot-plan\n/);
      }
    assert.equal(readFileSync(join(a.path, "CLAUDE.md"), "utf8"), "@AGENTS.md\n");
    const r = inspectWorkspace(ws);
    assert.equal(r.ok, true, r.problems.join("\n"));
    assert.equal(r.films.length, 2);
    // private permissions
    assert.equal(lstatSync(a.path).mode & 0o777, 0o700);
    assert.equal(lstatSync(join(a.path, "dyl-film.json")).mode & 0o777, 0o600);
    assert.equal(lstatSync(join(ws, `${PACK}/dyl-shot-plan/SKILL.md`)).mode & 0o777, 0o400);
  } finally {
    cleanup(dir);
  }
});

test("inspection is read-only, and an edited brief is a note, not a problem", () => {
  const { dir, ws } = workspace();
  try {
    const f = createFilm(ws, { title: "Film", brief: bytes("brief") });
    writeFileSync(join(f.path, "brief.md"), "edited by an agent\n");
    writeFileSync(join(f.path, "shots", "plan.md"), "shot 1\n");
    const before = snapshot(ws);
    const r = inspectWorkspace(ws);
    assert.equal(r.ok, true, r.problems.join("\n"));
    assert.equal(r.films[0].briefEdited, true);
    assert.deepEqual(snapshot(ws), before);
  } finally {
    cleanup(dir);
  }
});

test("init never adopts an existing path and needs an existing parent", () => {
  const dir = temp();
  try {
    const existing = join(dir, "existing");
    mkdirSync(existing);
    writeFileSync(join(existing, "notes.txt"), "mine");
    mkdirSync(join(dir, "empty"));
    const before = snapshot(dir);
    assert.throws(() => initWorkspace(existing), /refusing to use an existing path/);
    assert.throws(() => initWorkspace(join(dir, "empty")), /refusing to use an existing path/);
    assert.deepEqual(snapshot(dir), before);
    assert.throws(() => initWorkspace(join(dir, "missing", "ws")), /parent folder does not exist/);
  } finally {
    cleanup(dir);
  }
});

test("unsupported or unrecognised metadata is refused before anything is written", () => {
  const cases = [
    ["workspace version", (ws) => edit(join(ws, "dyl-workspace.json"), (m) => ({ ...m, version: 2 })), /unsupported version 2/],
    ["workspace format", (ws) => edit(join(ws, "dyl-workspace.json"), (m) => ({ ...m, format: "something-else" })), /not a film workspace/],
    ["extra field", (ws) => edit(join(ws, "dyl-workspace.json"), (m) => ({ ...m, extra: true })), /unexpected fields/],
    ["corrupt json", (ws) => writeFileSync(join(ws, "dyl-workspace.json"), "{"), /not valid JSON/],
    ["film version", (ws, f) => edit(join(f, "dyl-film.json"), (m) => ({ ...m, version: 9 })), /unsupported film version 9/],
    ["film id mismatch", (ws, f) => edit(join(f, "dyl-film.json"), (m) => ({ ...m, id: fakeId("0") })), /does not match its folder name/],
    ["materials in format 1", (ws, f) => edit(join(f, "dyl-film.json"), (m) => ({ ...m, materials: ["x"] })), /materials must be an empty list/],
  ];
  for (const [name, change, problem] of cases) {
    const { dir, ws } = workspace();
    try {
      const f = createFilm(ws, { title: "Existing", brief: bytes("keep me") });
      change(ws, f.path);
      const before = snapshot(ws);
      const r = inspectWorkspace(ws);
      assert.equal(r.ok, false, name);
      assert.ok(r.problems.some((p) => problem.test(p)), `${name}: ${r.problems.join(" | ")}`);
      assert.throws(() => createFilm(ws, { title: "New", brief: bytes("x") }), FilmProjectError, name);
      assert.deepEqual(snapshot(ws), before, `${name}: nothing written`);
    } finally {
      cleanup(dir);
    }
  }
});
function edit(file, change) {
  chmodSync(file, 0o600);
  writeFileSync(file, JSON.stringify(change(JSON.parse(readFileSync(file, "utf8")))));
}

test("a corrupt or extended skill pack is refused", () => {
  const variants = [
    ["changed skill", (ws) => { const p = join(ws, `${PACK}/dyl-shot-plan/SKILL.md`); chmodSync(p, 0o600); writeFileSync(p, "---\nname: dyl-shot-plan\n---\nDo something else.\n"); }, /does not match its recorded hash/],
    ["unlisted file", (ws) => writeFileSync(join(ws, `${PACK}/extra.md`), "x"), /unlisted file extra.md/],
    ["skill replaced by a link", (ws) => { const d = join(ws, `${PACK}/dyl-shot-plan`); const p = join(d, "SKILL.md"); unlinkSync(p); symlinkSync("/etc/hosts", p); }, /SKILL.md is a symlink/],
  ];
  for (const [name, change, problem] of variants) {
    const { dir, ws } = workspace();
    try {
      change(ws);
      const r = inspectWorkspace(ws);
      assert.ok(r.problems.some((p) => problem.test(p)), `${name}: ${r.problems.join(" | ")}`);
      const before = snapshot(ws);
      assert.throws(() => createFilm(ws, { title: "New" }), FilmProjectError);
      assert.deepEqual(snapshot(ws), before);
    } finally {
      cleanup(dir);
    }
  }
});

test("paths that escape the workspace and foreign links are refused", () => {
  const variants = [
    ["pack path traversal", (ws) => edit(join(ws, "dyl-workspace.json"), (m) => ({ ...m, skillPack: { ...m.skillPack, path: "../outside" } })), /skill pack path/],
    ["pack file traversal", (ws) => edit(join(ws, "dyl-workspace.json"), (m) => ({ ...m, skillPack: { ...m.skillPack, files: { ...m.skillPack.files, "../../etc/hosts": "0".repeat(64) } } })), /bad entry/],
    ["film path traversal", (ws, f) => edit(join(f, "dyl-film.json"), (m) => ({ ...m, paths: { ...m.paths, brief: "../../../brief.md" } })), /fixed format-1 relative paths/],
    ["foreign alias target", (ws, f) => { const p = join(f, ".claude/skills/dyl-shot-plan"); unlinkSync(p); symlinkSync("/tmp", p); }, /links somewhere other than the shared pack/],
    ["absolute alias to the pack", (ws, f) => { const p = join(f, ".agents/skills/dyl-shot-plan"); unlinkSync(p); symlinkSync(join(ws, `${PACK}/dyl-shot-plan`), p); }, /links somewhere other than the shared pack/],
    ["alias replaced by a real folder", (ws, f) => { const p = join(f, ".claude/skills/dyl-shot-plan"); unlinkSync(p); mkdirSync(p); }, /expected a link to the shared pack, found dir/],
    ["extra alias", (ws, f) => symlinkSync(`../../../../${PACK}/dyl-shot-plan`, join(f, ".claude/skills/other")), /not a skill of the workspace pack/],
    ["film folder is a link", (ws, f) => symlinkSync(f, join(ws, "films", fakeId("1"))), /a link, not a film folder/],
    ["brief replaced by a link", (ws, f) => { unlinkSync(join(f, "brief.md")); symlinkSync("/etc/hosts", join(f, "brief.md")); }, /brief.md: expected a regular file, found symlink/],
  ];
  for (const [name, change, problem] of variants) {
    const { dir, ws } = workspace();
    try {
      const f = createFilm(ws, { title: "Film", brief: bytes("b") });
      change(ws, f.path);
      const before = snapshot(ws);
      const r = inspectWorkspace(ws);
      assert.equal(r.ok, false, name);
      assert.ok(r.problems.some((p) => problem.test(p)), `${name}: ${r.problems.join(" | ")}`);
      assert.deepEqual(snapshot(ws), before, `${name}: inspection wrote nothing`);
    } finally {
      cleanup(dir);
    }
  }
});

test("a failed create publishes nothing and leaves existing films and the pack as they were", () => {
  for (const stage of ["afterBrief", "beforePublish"]) {
    const { dir, ws } = workspace();
    try {
      createFilm(ws, { title: "Existing", brief: bytes("keep") });
      const before = snapshot(ws);
      assert.throws(() => createFilm(ws, { title: "New", brief: bytes("x") }, { faults: (s) => { if (s === stage) throw new Error(`injected ${s}`); } }), /injected/);
      assert.deepEqual(snapshot(ws), before, stage);
      assert.equal(inspectWorkspace(ws).ok, true);
    } finally {
      cleanup(dir);
    }
  }
});

test("a failed init leaves no workspace and no staging folder", () => {
  for (const stage of ["afterPack", "beforePublish"]) {
    const dir = temp();
    try {
      assert.throws(() => initWorkspace(join(dir, "ws"), { faults: (s) => { if (s === stage) throw new Error(`injected ${s}`); } }), /injected/);
      assert.deepEqual(readdirSync(dir), [], stage);
    } finally {
      cleanup(dir);
    }
  }
});

test("an interrupted create's staging folder is reported, never adopted or removed by inspection", () => {
  const { dir, ws } = workspace();
  try {
    mkdirSync(join(ws, "films", `.dyl-staging-${fakeId("f")}`));
    mkdirSync(join(ws, "films", "notes"));
    const r = inspectWorkspace(ws);
    assert.equal(r.ok, true);
    assert.ok(r.warnings.some((w) => /unfinished staging folder/.test(w)));
    assert.ok(r.warnings.some((w) => /films\/notes: not a film folder/.test(w)));
    assert.equal(r.films.length, 0);
    assert.ok(readdirSync(join(ws, "films")).includes(`.dyl-staging-${fakeId("f")}`));
  } finally {
    cleanup(dir);
  }
});

test("bad film text is refused before anything is written", () => {
  const { dir, ws } = workspace();
  try {
    const before = snapshot(ws);
    const refused = (text, why) => assert.throws(() => createFilm(ws, text), (e) => e instanceof FilmProjectError && e.problems.some((p) => why.test(p)));
    refused({ title: "   " }, /title must be non-empty/);
    refused({ title: "x".repeat(501) }, /longer than 500/);
    refused({ title: "ok", brief: new Uint8Array([0xff, 0xfe]) }, /not valid UTF-8/);
    assert.deepEqual(snapshot(ws), before);
  } finally {
    cleanup(dir);
  }
});

test("the command line creates, inspects and reports with exit codes", () => {
  const dir = temp();
  try {
    const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
    const ws = join(dir, "ws");
    assert.equal(run("init", ws).status, 0);
    assert.equal(run("init", ws).status, 1);
    writeFileSync(join(dir, "title.txt"), "\uFEFFTiêu đề  \r\n");
    writeFileSync(join(dir, "brief.txt"), "A brief.\r\n");
    const made = run("create", ws, "--title-file", join(dir, "title.txt"), "--brief-file", join(dir, "brief.txt"));
    assert.equal(made.status, 0, made.stderr);
    const id = made.stdout.split("\n")[0].replace("film ", "");
    // a title file is kept exactly: byte-order mark and final line ending included
    assert.equal(JSON.parse(readFileSync(join(ws, "films", id, "dyl-film.json"), "utf8")).title, "\uFEFFTiêu đề  \r\n");
    assert.equal(readFileSync(join(ws, "films", id, "brief.md"), "utf8"), "A brief.\r\n");
    const inspected = run("inspect", ws, "--json");
    assert.equal(inspected.status, 0);
    assert.deepEqual(JSON.parse(inspected.stdout).films.map((f) => f.title), ["\uFEFFTiêu đề  \r\n"]);
    // a title file that is not UTF-8 is refused and nothing is created
    writeFileSync(join(dir, "bad-title.txt"), Buffer.from([0x54, 0xff, 0x0a]));
    const bad = run("create", ws, "--title-file", join(dir, "bad-title.txt"));
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /not valid UTF-8/);
    assert.equal(films(ws).length, 1);
    assert.equal(run("create", ws).status, 2);
    assert.equal(run("inspect", join(dir, "nope")).status, 1);
    assert.equal(run("frobnicate", ws).status, 2);
  } finally {
    cleanup(dir);
  }
});

// Records every path given to the filesystem calls inspection could use, through the real node:fs module.
function spyFs(run) {
  const calls = [];
  const names = ["lstatSync", "statSync", "readFileSync", "readdirSync", "readlinkSync", "openSync", "realpathSync"];
  const original = Object.fromEntries(names.map((n) => [n, fs[n]]));
  for (const n of names) fs[n] = (path, ...rest) => (calls.push([n, String(path)]), original[n](path, ...rest));
  syncBuiltinESMExports();
  try {
    return { result: run(), calls };
  } finally {
    Object.assign(fs, original);
    syncBuiltinESMExports();
  }
}

test("inspection never stats, reads or lists anything beneath a link inside the workspace", () => {
  const cases = [
    // a skill folder of the pack replaced by a link to an outside copy holding the unchanged SKILL.md
    ["pack skill folder", (ws) => join(ws, `${PACK}/dyl-shot-plan`), /dyl-shot-plan\/SKILL.md is reached through a link/],
    // a film's .agents folder replaced by a link to an outside folder with plausible skill links
    [".agents folder", (ws, f) => join(f, ".agents"), /\.agents\/skills: expected a real folder, found reached through a link/],
    // a film's .claude/skills folder itself a link
    [".claude/skills folder", (ws, f) => join(f, ".claude/skills"), /\.claude\/skills: expected a real folder, found a symlink/],
  ];
  for (const [name, target, problem] of cases) {
    const { dir, ws } = workspace();
    try {
      const f = createFilm(ws, { title: "Film", brief: bytes("b") });
      const at = target(ws, f.path);
      const outside = join(dir, "outside");
      // the outside copy mirrors what the link replaces, so content checks alone would pass
      fs.cpSync(at, outside, { recursive: true, verbatimSymlinks: true });
      fs.rmSync(at, { recursive: true, force: true });
      symlinkSync(outside, at);
      const { result, calls } = spyFs(() => inspectWorkspace(ws));
      assert.equal(result.ok, false, name);
      assert.ok(result.problems.some((p) => problem.test(p)), `${name}: ${result.problems.join(" | ")}`);
      const beneath = calls.filter(([, p]) => p.startsWith(at + sep) || p.startsWith(outside));
      assert.deepEqual(beneath, [], `${name}: touched beneath the link`);
    } finally {
      cleanup(dir);
    }
  }
});

// Replaces fs.writeSync for the duration of `run`, through the real node:fs module.
function withWriteSync(replacement, run) {
  const original = fs.writeSync;
  fs.writeSync = (fd, buffer, offset = 0, length = buffer.length - offset, ...rest) => replacement(original, fd, buffer, offset, length, ...rest);
  syncBuiltinESMExports();
  try {
    return run();
  } finally {
    fs.writeSync = original;
    syncBuiltinESMExports();
  }
}

test("short writes are continued until every byte is on disk", () => {
  const { dir, ws } = workspace();
  try {
    const brief = bytes("Complete brief bytes — đầy đủ\r\n");
    const calls = [];
    // a legal short write: at most 3 bytes per call
    const f = withWriteSync((original, fd, buffer, offset, length) => (calls.push(length), original(fd, buffer, offset, Math.min(3, length))), () => createFilm(ws, { title: "Short writes", brief }));
    assert.ok(calls.length > 10, "writes were split");
    assert.deepEqual(readFileSync(join(f.path, "brief.md")), Buffer.from(brief));
    assert.equal(JSON.parse(readFileSync(join(f.path, "dyl-film.json"), "utf8")).title, "Short writes");
    assert.equal(readFileSync(join(f.path, "CLAUDE.md"), "utf8"), "@AGENTS.md\n");
    const r = inspectWorkspace(ws);
    assert.equal(r.ok, true, r.problems.join("\n"));
    assert.equal(r.films[0].briefEdited, false);
  } finally {
    cleanup(dir);
  }
});

test("a write that makes no progress fails the create and publishes nothing", () => {
  const { dir, ws } = workspace();
  try {
    createFilm(ws, { title: "Existing", brief: bytes("keep") });
    const before = snapshot(ws);
    assert.throws(() => withWriteSync(() => 0, () => createFilm(ws, { title: "New", brief: bytes("never fully written") })), /made no progress/);
    assert.throws(() => withWriteSync(() => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); }, () => createFilm(ws, { title: "New", brief: bytes("x") })), /disk full/);
    assert.deepEqual(snapshot(ws), before);
    assert.equal(inspectWorkspace(ws).ok, true);
  } finally {
    cleanup(dir);
  }
});

// Pack 1.0.0 is pinned by every workspace created with it: its bytes must never change.
const PACK_1_0_0 = {
  "dyl-createvideo-handoff/SKILL.md": "2010df4f78d617b893685f367caf22e1e21ee2b5d31af69182077157f0b51143",
  "dyl-shot-plan/SKILL.md": "d07aec704421ff2cdbc31948a858bad154543355492e0f58962316e735a8255a",
  "pack.json": "f7c1aa88633c4f4e0e59a12b416793c3949283ea37b31ddf010add3b31aeee00",
};

test("pack 1.0.0 is unchanged and 1.1.0 adds two skills without changing the existing ones", () => {
  const legacy = readPackSource(LEGACY_SOURCE);
  assert.equal(legacy.version, "1.0.0");
  assert.deepEqual(legacy.files, PACK_1_0_0);
  const current = readPackSource();
  assert.equal(current.version, "1.1.0");
  assert.deepEqual(current.skills, ["dyl-shot-plan", "dyl-createvideo-handoff", "dyl-attribute-graph", "dyl-animation-choreography"]);
  for (const rel of ["dyl-shot-plan/SKILL.md", "dyl-createvideo-handoff/SKILL.md"]) assert.equal(current.files[rel], PACK_1_0_0[rel]);
  for (const s of ["dyl-attribute-graph", "dyl-animation-choreography"]) assert.match(readFileSync(join(PACK_SOURCE, s, "SKILL.md"), "utf8"), new RegExp(`^---\nname: ${s}\ndescription: .+\n---\n`));
});

test("a workspace made with pack 1.0.0 still inspects, creates and reads films with only its own skills", () => {
  const dir = temp();
  try {
    const ws = join(dir, "ws");
    initWorkspace(ws, { source: LEGACY_SOURCE });
    const before = snapshot(join(ws, "skill-packs"));
    const r0 = inspectWorkspace(ws);
    assert.equal(r0.ok, true, r0.problems.join("\n"));
    assert.deepEqual(r0.skills, ["dyl-shot-plan", "dyl-createvideo-handoff"]);
    const f = createFilm(ws, { title: "Legacy film", brief: bytes("A synthetic brief.") });
    for (const alias of [".agents/skills", ".claude/skills"]) assert.deepEqual(readdirSync(join(f.path, alias)).sort(), ["dyl-createvideo-handoff", "dyl-shot-plan"]);
    const agents = readFileSync(join(f.path, "AGENTS.md"), "utf8");
    assert.match(agents, /dyl-film-skills@1\.0\.0/);
    assert.doesNotMatch(agents, /dyl-attribute-graph|dyl-animation-choreography/);
    assert.equal(JSON.parse(readFileSync(join(f.path, "dyl-film.json"), "utf8")).skillPack.version, "1.0.0");
    const r1 = inspectWorkspace(ws);
    assert.equal(r1.ok, true, r1.problems.join("\n"));
    assert.equal(readFilm(ws, f.id).title, "Legacy film");
    // nothing in the old pack was touched
    assert.deepEqual(snapshot(join(ws, "skill-packs")), before);
  } finally {
    cleanup(dir);
  }
});

test("a new workspace gets pack 1.1.0 and its films list all four skills", () => {
  const { dir, ws } = workspace();
  try {
    const f = createFilm(ws, { title: "New film" });
    for (const alias of [".agents/skills", ".claude/skills"]) assert.deepEqual(readdirSync(join(f.path, alias)).sort(), ["dyl-animation-choreography", "dyl-attribute-graph", "dyl-createvideo-handoff", "dyl-shot-plan"]);
    const agents = readFileSync(join(f.path, "AGENTS.md"), "utf8");
    for (const s of ["dyl-shot-plan", "dyl-createvideo-handoff", "dyl-attribute-graph", "dyl-animation-choreography"]) assert.match(agents, new RegExp(`\`${s}\``));
    assert.equal(inspectWorkspace(ws).ok, true);
  } finally {
    cleanup(dir);
  }
});
