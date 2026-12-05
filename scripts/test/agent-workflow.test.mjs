// Synthetic checks for scripts/handoff.sh and scripts/provision-labels.sh.
// Every repository is a throwaway temp directory; GitHub is replaced by a fake `gh`.
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

const scripts = fileURLToPath(new URL("..", import.meta.url));
const handoff = join(scripts, "handoff.sh");
const labels = join(scripts, "provision-labels.sh");

const PLAN = `# Plan

## M0 · Test

| ID | Task | Depends on | Acceptance | Status |
|---|---|---|---|---|
| M0-01 | Done task | — | x | done |
| M0-02 | Ready task | M0-01 | x | todo |
| M0-03 | Decision-blocked task | — | x | blocked (D-01) |
| M0-04 | Dependency-blocked task | M0-03 | x | todo |

## M3 · Pilot (only with observed demand)

| ID | Task | Status |
|---|---|---|
| M3-01 | Conditional task | todo |
`;

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "dyl-agent-workflow-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function repo(t) {
  const base = await tempDir(t);
  const dir = join(base, "main");
  await mkdir(join(dir, "docs/handoffs"), { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Synthetic");
  git("config", "user.email", "synthetic@example.invalid");
  await writeFile(join(dir, "docs/PLAN.md"), PLAN);
  await writeFile(join(dir, "docs/handoffs/README.md"), "format\n");
  await writeFile(join(dir, "a.txt"), "a1\n");
  await writeFile(join(dir, "b.txt"), "b1\n");
  await writeFile(join(dir, ".gitignore"), ".env\n");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
  return { base, dir, git };
}

function run(script, args, { cwd, input = "", env = {} }) {
  return spawnSync("bash", [script, ...args], { cwd, input, encoding: "utf8", env: { ...process.env, ...env } });
}

function fingerprint(cwd, ...paths) {
  const r = run(handoff, ["fingerprint", "--", ...paths], { cwd });
  assert.equal(r.status, 0, r.stderr);
  return Object.fromEntries(r.stdout.trim().split("\n").map((line) => line.split(/ (.*)/s).slice(0, 2)));
}

const handoffNote = (owner) => `# Handoff\n\n- Owner: ${owner}; Branch: x\n`;

test("find lists this checkout, other local worktrees and committed handoffs, read-only", async (t) => {
  const r = await repo(t);
  const other = join(r.base, "other");
  r.git("worktree", "add", "-q", other, "-b", "task-b");
  await writeFile(join(r.dir, "docs/handoffs/M0-02.md"), handoffNote("agent A"));
  await writeFile(join(r.dir, "docs/handoffs/M3-01.md"), handoffNote("agent A"));
  await writeFile(join(other, "docs/handoffs/M0-03.md"), handoffNote("agent B")); // uncommitted, blocked task
  // A committed handoff on a branch with no worktree left.
  const old = join(r.base, "old");
  r.git("worktree", "add", "-q", old, "-b", "old");
  await writeFile(join(old, "docs/handoffs/M0-04.md"), handoffNote("agent C"));
  execFileSync("git", ["-C", old, "add", "docs/handoffs/M0-04.md"]);
  execFileSync("git", ["-C", old, "commit", "-q", "-m", "handoff"]);
  r.git("worktree", "remove", old);

  const otherGit = (...args) => execFileSync("git", ["-C", other, ...args], { encoding: "utf8" });
  const before = [otherGit("status", "--porcelain"), otherGit("rev-parse", "--abbrev-ref", "HEAD"),
    await readFile(join(other, "docs/handoffs/M0-03.md"), "utf8")];

  const out = run(handoff, ["find"], { cwd: r.dir });
  assert.equal(out.status, 0, out.stderr);
  const rows = out.stdout.trim().split("\n").slice(1).map((line) => line.split("\t"));
  const row = (file) => rows.find((cells) => cells[3] === `docs/handoffs/${file}`);

  assert.deepEqual(row("M0-02.md").slice(0, 2), ["this-checkout", "main"]);
  assert.equal(row("M0-02.md")[4], "candidate: todo");
  assert.equal(row("M0-02.md")[5], "agent A");
  assert.deepEqual(row("M0-03.md").slice(0, 2), ["other-worktree", "task-b"]);
  assert.equal(row("M0-03.md")[4], "blocked: blocked (D-01)");
  assert.equal(row("M0-03.md")[5], "agent B");
  assert.match(row("M3-01.md")[4], /^blocked: conditional milestone/);
  assert.deepEqual(row("M0-04.md").slice(0, 2), ["committed", "old"]);
  assert.match(row("M0-04.md")[4], /depends on M0-03 \(blocked \(D-01\)\)/);
  assert.ok(!rows.some((cells) => cells[3].endsWith("README.md")));
  assert.match(out.stderr, /other machines are not visible/);

  // The other worktree keeps its branch, status and handoff content.
  const after = [otherGit("status", "--porcelain"), otherGit("rev-parse", "--abbrev-ref", "HEAD"),
    await readFile(join(other, "docs/handoffs/M0-03.md"), "utf8")];
  assert.deepEqual(after, before);
});

test("fingerprint changes when content changes but HEAD and status filenames do not", async (t) => {
  const r = await repo(t);
  await writeFile(join(r.dir, "a.txt"), "a2\n");
  await writeFile(join(r.dir, "new.txt"), "n1\n");
  const status1 = r.git("status", "--short");
  const f1 = fingerprint(r.dir, "a.txt", "new.txt");

  await writeFile(join(r.dir, "a.txt"), "a3\n");
  const f2 = fingerprint(r.dir, "a.txt", "new.txt");
  assert.equal(r.git("status", "--short"), status1);
  assert.equal(f2.head, f1.head);
  assert.notEqual(f2.unstaged, f1.unstaged);
  assert.equal(f2.untracked, f1.untracked);

  await writeFile(join(r.dir, "new.txt"), "n2\n");
  const f3 = fingerprint(r.dir, "a.txt", "new.txt");
  assert.equal(r.git("status", "--short"), status1);
  assert.notEqual(f3.untracked, f2.untracked);
  assert.equal(f3.unstaged, f2.unstaged);
});

test("fingerprint separates staged from unstaged changes", async (t) => {
  const r = await repo(t);
  const clean = fingerprint(r.dir, "a.txt");
  await writeFile(join(r.dir, "a.txt"), "a2\n");
  const f1 = fingerprint(r.dir, "a.txt");
  assert.equal(f1.staged, clean.staged);

  r.git("add", "a.txt");
  const f2 = fingerprint(r.dir, "a.txt");
  assert.notEqual(f2.staged, f1.staged);
  assert.equal(f2.unstaged, clean.unstaged);

  await writeFile(join(r.dir, "a.txt"), "a3\n");
  const f3 = fingerprint(r.dir, "a.txt");
  assert.equal(f3.staged, f2.staged);
  assert.notEqual(f3.unstaged, f2.unstaged);
});

test("fingerprint ignores other paths, ignored files and handoff records", async (t) => {
  const r = await repo(t);
  await writeFile(join(r.dir, "a.txt"), "a2\n");
  const scoped = fingerprint(r.dir, "a.txt");
  const all = fingerprint(r.dir, ".");

  await writeFile(join(r.dir, "b.txt"), "b2\n"); // another task's file
  assert.deepEqual(fingerprint(r.dir, "a.txt"), scoped);

  await writeFile(join(r.dir, "b.txt"), "b1\n");
  await writeFile(join(r.dir, ".env"), "TOKEN=synthetic\n"); // ignored, never hashed
  await writeFile(join(r.dir, "docs/handoffs/M0-02.md"), handoffNote("agent A")); // no self-hashing
  assert.deepEqual(fingerprint(r.dir, "."), all);

  await writeFile(join(r.dir, "docs/handoffs/README.md"), "format v2\n"); // format doc is task content
  assert.notDeepEqual(fingerprint(r.dir, "."), all);
});

async function fakeGh(t) {
  const bin = await tempDir(t);
  const log = join(bin, "calls.log");
  await writeFile(join(bin, "gh"), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${log}"
case "$*" in
  "api repos/o/r --jq .full_name")
    case "$MOCK" in repo-fail) echo "HTTP 404" >&2; exit 1 ;; renamed) echo o/renamed ;; *) echo o/r ;; esac ;;
  "api --paginate repos/o/r/labels?per_page=100 --jq .[].name")
    [ "$MOCK" = labels-fail ] && { echo "HTTP 502" >&2; exit 1; }
    printf '%s\\n' $MOCK_LABELS ;;
  *) echo "unexpected gh call: $*" >&2; exit 3 ;;
esac
`);
  await chmod(join(bin, "gh"), 0o755);
  return {
    run: (env) => run(labels, ["o/r"], { cwd: bin, input: WANTED, env: { PATH: `${bin}:${process.env.PATH}`, ...env } }),
    calls: async () => readFile(log, "utf8").catch(() => ""),
  };
}

const WANTED = "needs-triage|Maintainer needs to evaluate this issue\nwontfix|Will not be actioned\n";

test("label provisioning prints nothing and fails when a read fails", async (t) => {
  const gh = await fakeGh(t);
  for (const MOCK of ["labels-fail", "repo-fail", "renamed"]) {
    const r = gh.run({ MOCK, MOCK_LABELS: "" });
    assert.notEqual(r.status, 0, MOCK);
    assert.equal(r.stdout, "", MOCK);
    assert.match(r.stderr, /no commands printed/, MOCK);
  }
  assert.doesNotMatch(await gh.calls(), /label create/);
});

test("label provisioning prints only missing labels, against the verified repo", async (t) => {
  const gh = await fakeGh(t);
  const many = Array.from({ length: 250 }, (_, i) => `extra-${i}`).join(" ");

  const allExist = gh.run({ MOCK: "ok", MOCK_LABELS: `${many} wontfix needs-triage` });
  assert.equal(allExist.status, 0, allExist.stderr);
  assert.equal(allExist.stdout, "");

  const partial = gh.run({ MOCK: "ok", MOCK_LABELS: `${many} wontfix` });
  assert.equal(partial.status, 0, partial.stderr);
  assert.equal(partial.stdout,
    "gh label create needs-triage --repo o/r --description Maintainer\\ needs\\ to\\ evaluate\\ this\\ issue\n");
  assert.doesNotMatch(await gh.calls(), /label create/);
});
