// Issue #96: the read-only rig-kit checker. The real CLI runs in a child process under Node's permission model (reads
// only, no writes, no child processes) with a preload that fails the run on any network attempt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_KIT } from "../lib/film-resources.mjs";
import { canonicalJson, LIMITS } from "../../apps/web/src/lib/rig-kit.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CLI = join(ROOT, "scripts/check-rig-kit.mjs");
const KIT = JSON.parse(readFileSync(BUILTIN_KIT.path, "utf8"));
const sha = (v) => createHash("sha256").update(canonicalJson(v)).digest("hex");
const dir = realpathSync(mkdtempSync(join(tmpdir(), "check-rig-kit-")));
const NO_NET = join(dir, "no-net.mjs");
writeFileSync(NO_NET, `import net from "node:net"; import dgram from "node:dgram";
const stop = () => { process.stderr.write("network attempt\\n"); process.exit(99); };
net.Socket.prototype.connect = stop; dgram.Socket.prototype.send = stop; globalThis.fetch = stop;\n`);

const tree = (d) => readdirSync(d, { recursive: true }).sort().map((f) => [f, statSync(join(d, f)).mtimeMs, statSync(join(d, f)).size]);
function run(...args) {
  const before = tree(dir);
  const r = spawnSync(process.execPath, ["--permission", `--allow-fs-read=${ROOT}`, `--allow-fs-read=${dir}`, "--import", NO_NET, CLI, ...args], { encoding: "utf8" });
  assert.deepEqual(tree(dir), before, "the check wrote nothing");
  assert.notEqual(r.status, 99, "no network attempt");
  return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
}
let n = 0;
const file = (v) => {
  const p = join(dir, `kit-${n++}.json`);
  writeFileSync(p, typeof v === "string" || Buffer.isBuffer(v) ? v : JSON.stringify(v, null, 2));
  return p;
};
const clone = (v) => structuredClone(v);

test("the shipped kit is valid, with canonical hashes and diagnostics", () => {
  const r = run(BUILTIN_KIT.path);
  assert.equal(r.status, 0);
  assert.equal(r.out.ok, true);
  assert.equal(r.out.kitSha256, sha(KIT));
  assert.deepEqual(r.out.entries.map((e) => [e.key, e.sha256]), [...KIT.resources, ...KIT.scenes].map((e) => [e.key, sha(e)]));
  assert.deepEqual(r.out.scenes.map((s) => [s.key, s.diagnostics.contact.maxGapPx]), [["sample-receive-letter", 0], ["sample-open-letter", 0]]);
  // pretty-printed and canonical files give the same hashes
  assert.equal(run(file(canonicalJson(KIT))).out.kitSha256, r.out.kitSha256);
});

test("usage errors exit 2", () => {
  for (const args of [[], [BUILTIN_KIT.path, BUILTIN_KIT.path], ["--help"]]) {
    const r = run(...args);
    assert.equal(r.status, 2);
    assert.match(r.err, /usage/);
  }
});

test("missing, non-regular, linked and oversized inputs are refused", () => {
  assert.deepEqual([run(join(dir, "absent.json")).status, run(join(dir, "absent.json")).out.refused], [1, "unreadable"]);
  mkdirSync(join(dir, "a-dir"));
  assert.equal(run(join(dir, "a-dir")).out.refused, "unreadable");
  symlinkSync(BUILTIN_KIT.path, join(dir, "link.json"));
  assert.equal(run(join(dir, "link.json")).out.refused, "unreadable");
  assert.equal(run(file(Buffer.alloc(LIMITS.kitBytes + 1, 0x20))).out.refused, "too-large");
});

test("malformed kits and SVG outside the subset are refused", () => {
  const cases = {
    "not JSON": "{",
    "not UTF-8": Buffer.from([0x7b, 0xff, 0x7d]),
    "wrong format": { ...KIT, format: "dyl-rig-kit-2" },
    "extra field": { ...KIT, extra: 1 },
  };
  const svg = (s) => {
    const k = clone(KIT);
    k.resources[0].parts.head.svg = s;
    return k;
  };
  const head = KIT.resources[0].parts.head.svg;
  cases["script"] = svg(head.replace("</svg>", "<script>alert(1)</script></svg>"));
  cases["external href"] = svg(head.replace("</svg>", '<image href="https://example.invalid/x.png" width="1" height="1"/></svg>'));
  cases["external url"] = svg(head.replace(/fill="[^"]*"/, 'fill="url(https://example.invalid/p)"'));
  cases["event handler"] = svg(head.replace("<svg ", '<svg onload="x" '));
  for (const [name, v] of Object.entries(cases)) {
    const r = run(file(v));
    assert.equal(r.status, 1, name);
    assert.equal(r.out.ok, false, name);
    assert.equal(r.out.refused, "invalid", name);
    assert.ok(r.out.problems.length > 0, name);
  }
});

test("a cast reference outside the kit is unresolved, never guessed", () => {
  // the scenes alone: their resources would be in a library, which the checker does not read
  const scenesOnly = { ...KIT, resources: [] };
  let r = run(file(scenesOnly));
  assert.deepEqual([r.status, r.out.refused], [1, "unresolved"]);
  assert.ok(r.out.problems.some((p) => p.includes("cast character odile")));
  // the right key with another hash (an edited resource) does not resolve to the kit's revision either
  const stale = clone(KIT);
  stale.scenes[1].cast.character.sha256 = "0".repeat(64);
  r = run(file(stale));
  assert.equal(r.out.refused, "unresolved");
  assert.deepEqual(r.out.problems, [`sample-open-letter: cast character odile ${"0".repeat(64)} is not in this kit`]);
  // a key of another kind is not a match for the role
  const wrongKind = clone(KIT);
  wrongKind.scenes[1].cast.sheet = { key: "odile", sha256: sha(KIT.resources[0]) };
  assert.equal(run(file(wrongKind)).out.refused, "unresolved");
});

test("a scene that fails against its resolved cast is invalid", () => {
  const k = clone(KIT);
  k.scenes[1].stance = "kneeling";
  const r = run(file(k));
  assert.equal(r.out.refused, "invalid");
  assert.deepEqual(r.out.problems, ["sample-open-letter: scene: the character has no stance kneeling"]);
});

test("a required part may draw nothing visible (documented optional appearance)", () => {
  const k = clone(KIT);
  k.resources[0].parts.glasses.svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 112 52" width="112" height="52"><rect width="1" height="1" fill-opacity="0"/></svg>';
  for (const s of k.scenes) s.cast.character.sha256 = sha(k.resources[0]);
  const r = run(file(k));
  assert.equal(r.status, 0);
  // still exactly 20 parts: dropping one is refused
  delete k.resources[0].parts.glasses;
  assert.equal(run(file(k)).out.refused, "invalid");
});

test("JSON values that are not a kit object are refused as invalid with problems", () => {
  for (const v of ["null", "false", "0", '""', "[]", "[1,2]", '{"format":"something-else"}', "{}"]) {
    const r = run(file(v));
    assert.equal(r.status, 1, v);
    assert.deepEqual([r.out.ok, r.out.refused], [false, "invalid"], v);
    assert.ok(r.out.problems.length > 0, v);
    assert.ok(!("kit" in r.out), v);
  }
});
