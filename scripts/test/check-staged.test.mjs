// Tests for the commit-time staged-content check and its local hook. Every repository is
// a throwaway temp directory and every commit happens there, so the real repository is
// never written to. Personal-looking samples are assembled at runtime, so this file
// itself contains no literal the rules would match.
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../..", import.meta.url));
const checker = join(root, "scripts/check-staged.sh");
const hook = join(root, ".githooks/pre-commit");
const setup = join(root, "scripts/setup-hooks.sh");
const checkHooks = join(root, "scripts/check-hooks.sh");

const TAB = "\t";
const at = "@";
const ME = `Synthetic Dev <dev${at}example.invalid>`;
const OTHER = "Other Dev <other" + at + "mailbox-sample.org>";
const homePath = "/Us" + "ers/janedoe/notes.txt";
const token = "gh" + "p_" + "A".repeat(36);
const exceptionsFile = ".github/content-exceptions.txt";

async function repo(t, objectFormat = "sha1") {
  const dir = await mkdtemp(join(tmpdir(), "dyl-staged-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main", `--object-format=${objectFormat}`, dir);
  git("config", "user.name", "Synthetic Dev");
  git("config", "user.email", `dev${at}example.invalid`);
  const write = async (path, content) => {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  };
  const allow = (lines) => write(exceptionsFile, lines.join("\n") + "\n");
  // Copy the real checker and hook in, exactly as a configured clone has them.
  await mkdir(join(dir, "scripts"));
  await mkdir(join(dir, ".githooks"));
  await writeFile(join(dir, "scripts/check-staged.sh"), await readFile(checker, "utf8"));
  await writeFile(join(dir, "scripts/setup-hooks.sh"), await readFile(setup, "utf8"));
  await writeFile(join(dir, "scripts/check-hooks.sh"), await readFile(checkHooks, "utf8"));
  await writeFile(join(dir, ".githooks/pre-commit"), await readFile(hook, "utf8"));
  await chmod(join(dir, "scripts/check-staged.sh"), 0o755);
  await chmod(join(dir, "scripts/setup-hooks.sh"), 0o755);
  await chmod(join(dir, "scripts/check-hooks.sh"), 0o755);
  await chmod(join(dir, ".githooks/pre-commit"), 0o755);
  // Behave like a configured clone: the hook is active unless a test says otherwise.
  git("config", "core.hooksPath", ".githooks");
  return { dir, git, write, allow };
}

function check(cwd, args = []) {
  return spawnSync("bash", [checker, ...args], { cwd, encoding: "utf8" });
}
function commit(cwd, message, extra = []) {
  return spawnSync("git", ["-C", cwd, "commit", "-q", "-m", message, ...extra],
    { encoding: "utf8" });
}

// ---------------------------------------------------------------------------
// Staged-snapshot semantics
// ---------------------------------------------------------------------------

test("a clean staged change passes the check and can commit", async (t) => {
  const r = await repo(t);
  await r.write("README.md", "Synthetic project\n");
  await r.allow([`email${TAB}${ME}`]);
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  const c = check(r.dir);
  assert.equal(c.status, 0, c.stderr);
  assert.equal(commit(r.dir, "docs: add readme").status, 0, commit(r.dir, "docs: add readme").stderr);
  assert.equal(r.git("rev-list", "--count", "HEAD").trim(), "1", "the initial commit landed");

  // A second, separate change commits cleanly through the same path.
  await r.write("CHANGELOG.md", "entries\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  assert.equal(check(r.dir).status, 0, check(r.dir).stderr);
  assert.equal(commit(r.dir, "docs: add changelog").status, 0);
});

test("a staged secret is rejected", async (t) => {
  const r = await repo(t);
  await r.write("README.md", "Synthetic project\n");
  await r.allow([`email${TAB}${ME}`]);
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  await r.write("config.txt", `token ${token}\n`);
  execFileSync("git", ["-C", r.dir, "add", "-A"]);

  const c = check(r.dir);
  assert.equal(c.status, 1);
  assert.match(c.stderr, /config\.txt: token match/);

  // The hook rejects the commit too.
  const out = commit(r.dir, "feat: add configuration");
  assert.equal(out.status, 1);
  assert.match(out.stderr, /config\.txt: token match/);
});

for (const [format, length] of [["sha1", 40], ["sha256", 64]]) {
  test(`CI scans committed changes against a ${format} base and rejects invalid bases`, async (t) => {
    const r = await repo(t, format);
    await r.write("README.md", "Synthetic project\n");
    r.git("add", "README.md");
    r.git("commit", "-qm", "initial");
    const base = r.git("rev-parse", "HEAD").trim();
    await r.write("notes.txt", "clean staged notes\n");
    r.git("add", "notes.txt");
    const clean = check(r.dir, ["--base", base]);
    assert.equal(clean.status, 0, clean.stderr);
    await r.write("config.txt", token);
    r.git("add", "config.txt");
    assert.equal(commit(r.dir, "synthetic committed secret", ["--no-verify"]).status, 0);

    const result = check(r.dir, ["--base", base]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /config\.txt: token match/);
    assert.ok(!result.stderr.includes(token));
    const tree = r.git("rev-parse", "HEAD^{tree}").trim();
    r.git("tag", "-a", "fixture-tag", "-m", "fixture", base);
    const tag = r.git("rev-parse", "fixture-tag").trim();
    const otherLength = length === 40 ? 64 : 40;
    for (const invalid of [
      "f".repeat(length), "0".repeat(otherLength), "f".repeat(otherLength),
      base.slice(0, length - 1), "g".repeat(length), "HEAD", "refs/heads/main", tree, tag,
    ]) {
      assert.equal(check(r.dir, ["--base", invalid]).status, 2, invalid);
    }
  });

  test(`a ${format} first push scans every indexed file, including files unchanged since HEAD`, async (t) => {
    const r = await repo(t, format);
    const firstPush = ["--base", "0".repeat(length)];
    await r.write("README.md", "Synthetic project\n");
    r.git("add", ".");
    r.git("commit", "-qm", "initial clean tree");
    assert.equal(check(r.dir, firstPush).status, 0);

    await r.write("unchanged.txt", token);
    await r.write("docs/PLAN.md", "local planning data\n");
    await r.allow(["# An unchecked comment: " + token]);
    r.git("add", ".");
    r.git("commit", "--no-verify", "-qm", "synthetic unchecked tree");
    assert.equal(check(r.dir).status, 0, "the default commit-time scan has no staged changes");
    const result = check(r.dir, firstPush);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /unchanged\.txt: token match/);
    assert.match(result.stderr, /local-only path docs\/PLAN\.md/);
    assert.match(result.stderr, /content-exceptions\.txt: token match/);
    assert.ok(!result.stderr.includes(token));
  });
}

test("a designated personal/local-only path is rejected", async (t) => {
  const r = await repo(t);
  await r.allow([]);
  await r.write("README.md", "Synthetic project\n");
  await r.write("docs/PLAN.md", "personal plan text\n");
  await r.write(".local/notes.md", "local notes\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);

  const c = check(r.dir);
  assert.equal(c.status, 1);
  assert.match(c.stderr, /local-only path docs\/PLAN\.md/);
  assert.match(c.stderr, /local-only path [.]local\/notes[.]md/);
  assert.equal(commit(r.dir, "docs: add plan").status, 1);
});

test("a partially staged file is judged by its staged version", async (t) => {
  const r = await repo(t);
  await r.write("README.md", "Synthetic project\n");
  await r.allow([`email${TAB}${ME}`]);
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  commit(r.dir, "docs: add readme");

  // Clean version staged; the secret exists only as an unstaged edit.
  await r.write("config.txt", "clean setting\n");
  execFileSync("git", ["-C", r.dir, "add", "--", "config.txt"]);
  await r.write("config.txt", `clean setting\ntoken ${token}\n`);

  const c = check(r.dir);
  assert.equal(c.status, 0, c.stderr);
  const out = commit(r.dir, "feat: add configuration");
  assert.equal(out.status, 0, out.stderr);
  // The commit contains the staged (clean) version, and the secret is still unstaged.
  const committed = execFileSync("git", ["-C", r.dir, "show", "HEAD:config.txt"], { encoding: "utf8" });
  assert.equal(committed, "clean setting\n");
});

test("a staged secret is rejected even when the working tree is clean", async (t) => {
  const r = await repo(t);
  await r.write("README.md", "Synthetic project\n");
  await r.allow([`email${TAB}${ME}`]);
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  commit(r.dir, "docs: add readme");

  await r.write("config.txt", `token ${token}\n`);
  execFileSync("git", ["-C", r.dir, "add", "--", "config.txt"]);
  // The working tree is now clean relative to the index, so only the staged blob has it.
  await r.write("config.txt", "clean setting\n");
  execFileSync("git", ["-C", r.dir, "restore", "--staged", "--", "config.txt"]);
  await r.write("config.txt", `token ${token}\n`);
  execFileSync("git", ["-C", r.dir, "add", "--", "config.txt"]);
  await r.write("config.txt", "clean setting\n");

  const c = check(r.dir);
  assert.equal(c.status, 1, "the staged blob still carries the secret");
  assert.match(c.stderr, /config\.txt: token match/);
});

test("intent-to-add is not evidence that staged content was scanned", async (t) => {
  const r = await repo(t);
  await r.write("README.md", "Synthetic project\n");
  await r.allow([`email${TAB}${ME}`]);
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  commit(r.dir, "docs: add readme");

  await r.write("config.txt", `token ${token}\n`);
  execFileSync("git", ["-C", r.dir, "add", "-N", "config.txt"]);
  // The path is in the index but carries no staged content, so adding lines is empty.
  const added = execFileSync("git", ["-C", r.dir, "diff", "--cached", "-p"], { encoding: "utf8" })
    .split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
  assert.equal(added, 0, "intent-to-add contributes no added lines");
  const intent = check(r.dir);
  assert.equal(intent.status, 0, intent.stderr);

  // Real staging makes it visible and rejected.
  execFileSync("git", ["-C", r.dir, "add", "--", "config.txt"]);
  const staged = check(r.dir);
  assert.equal(staged.status, 1);
  assert.match(staged.stderr, /config\.txt: token match/);
});

test("the initial commit is checked", async (t) => {
  const r = await repo(t);
  await r.allow([`email${TAB}${ME}`]);
  await r.write("README.md", "Synthetic project\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  assert.equal(check(r.dir).status, 0, check(r.dir).stderr);
  assert.equal(commit(r.dir, "docs: initial readme").status, 0);

  // A secret in a fresh repository's initial commit is rejected.
  const s = await repo(t);
  await s.allow([`email${TAB}${ME}`]);
  await s.write("config.txt", `token ${token}\n`);
  execFileSync("git", ["-C", s.dir, "add", "-A"]);
  const c = check(s.dir);
  assert.equal(c.status, 1);
  assert.match(c.stderr, /config\.txt: token match/);
  assert.equal(commit(s.dir, "feat: initial").status, 1);
});

test("a failed check preserves the staged and working-tree contents", async (t) => {
  const r = await repo(t);
  await r.write("README.md", "Synthetic project\n");
  await r.allow([`email${TAB}${ME}`]);
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  commit(r.dir, "docs: add readme");

  await r.write("config.txt", `token ${token}\n`);
  await r.write("notes.txt", "ordinary notes\n");
  execFileSync("git", ["-C", r.dir, "add", "--", "config.txt", "notes.txt"]);
  const beforeHead = r.git("rev-parse", "HEAD");
  const beforeStaged = r.git("diff", "--cached", "--name-only");
  const beforeWork = await readFile(join(r.dir, "config.txt"), "utf8");

  const out = commit(r.dir, "feat: add configuration and notes");
  assert.equal(out.status, 1);

  assert.equal(r.git("rev-parse", "HEAD"), beforeHead, "HEAD is unchanged");
  assert.equal(r.git("diff", "--cached", "--name-only"), beforeStaged, "staging is unchanged");
  assert.equal(await readFile(join(r.dir, "config.txt"), "utf8"), beforeWork, "worktree is unchanged");

  // Fixing the staged content lets the same commit through.
  await r.write("config.txt", "clean setting\n");
  execFileSync("git", ["-C", r.dir, "add", "--", "config.txt"]);
  const retry = commit(r.dir, "feat: add configuration and notes");
  assert.equal(retry.status, 0, retry.stderr);
});

// ---------------------------------------------------------------------------
// Content rules and exceptions
// ---------------------------------------------------------------------------

test("content rules are retained and exceptions stay narrowly scoped", async (t) => {
  const r = await repo(t);
  await r.allow([]);
  await r.write("README.md", "Synthetic project\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);

  // An approved email is allowed exactly at its path; another address is not.
  await r.allow([`email${TAB}${ME}`, `allow${TAB}contact.txt${TAB}email${TAB}${OTHER.match(/<(.+)>/)[1]}`]);
  await r.write("contact.txt", `reachable at ${OTHER}\n`);
  await r.write("about.txt", `reachable at ${OTHER}\n`);
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  const out = check(r.dir);
  assert.equal(out.status, 1);
  assert.match(out.stderr, /about\.txt: email match/);
  assert.doesNotMatch(out.stderr, /contact\.txt/, "the approved literal is still allowed");

  // Other personal-data shapes are still rejected.
  const h = await repo(t);
  await h.allow([`email${TAB}${ME}`]);
  await h.write("notes.txt", `see ${homePath}\n`);
  execFileSync("git", ["-C", h.dir, "add", "-A"]);
  const hout = check(h.dir);
  assert.equal(hout.status, 1);
  assert.match(hout.stderr, /notes\.txt: home-path match/);
});

test("malformed exceptions are reported, never silently accepted", async (t) => {
  const r = await repo(t);
  await r.write(".github/content-exceptions.txt", "allow\tonly-three\n");
  await r.write("README.md", "Synthetic project\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  const out = check(r.dir);
  assert.equal(out.status, 1);
  assert.match(out.stderr, /malformed entry/);
});

// ---------------------------------------------------------------------------
// Exceptions are read only from the index
// ---------------------------------------------------------------------------

const allowLine = (t) =>
  `allow\tconfig.txt\ttoken\t${t}`;

test("an unstaged exception cannot authorize a staged token", async (t) => {
  const r = await repo(t);
  await r.allow([`email${TAB}${ME}`]);
  await r.write("README.md", "Synthetic project\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  commit(r.dir, "docs: add readme");

  // The exception file exists only in the working tree; it is never staged.
  await r.write("config.txt", `token ${token}\n`);
  execFileSync("git", ["-C", r.dir, "add", "--", "config.txt"]);
  await r.write(".github/content-exceptions.txt",
    await r.git("show", ":.github/content-exceptions.txt") + allowLine(token) + "\n");

  const c = check(r.dir);
  assert.equal(c.status, 1, "an unstaged exception must not authorize a staged secret");
  assert.match(c.stderr, /config\.txt: token match/);
  assert.equal(commit(r.dir, "feat: add configuration").status, 1);
});

test("an unstaged modification to a tracked exception file cannot change the result", async (t) => {
  const r = await repo(t);
  await r.allow([`email${TAB}${ME}`]);
  await r.write("README.md", "Synthetic project\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  commit(r.dir, "docs: add readme");

  await r.write("config.txt", `token ${token}\n`);
  execFileSync("git", ["-C", r.dir, "add", "--", "config.txt"]);
  // The exception file is tracked, but the extra entry is only in the working tree.
  await r.write(".github/content-exceptions.txt",
    await r.git("show", ":.github/content-exceptions.txt") + allowLine(token) + "\n");
  assert.equal(r.git("diff", "--name-only").trim(), ".github/content-exceptions.txt",
    "the modification is unstaged");

  assert.equal(check(r.dir).status, 1, "the unstaged entry is not in force");

  // Staging the same entry is what makes it apply.
  execFileSync("git", ["-C", r.dir, "add", "--", ".github/content-exceptions.txt"]);
  assert.equal(check(r.dir).status, 0, check(r.dir).stderr);
});

test("a valid, explicitly staged exception works", async (t) => {
  const r = await repo(t);
  await r.allow([`email${TAB}${ME}`]);
  await r.write("README.md", "Synthetic project\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  commit(r.dir, "docs: add readme");

  await r.write(".github/content-exceptions.txt",
    await r.git("show", ":.github/content-exceptions.txt") + allowLine(token) + "\n");
  execFileSync("git", ["-C", r.dir, "add", "--", ".github/content-exceptions.txt"]);
  await r.write("config.txt", `token ${token}\n`);
  execFileSync("git", ["-C", r.dir, "add", "--", "config.txt"]);

  assert.equal(check(r.dir).status, 0, check(r.dir).stderr);
  assert.equal(commit(r.dir, "feat: add configuration").status, 0);
  // The staged exception file itself may carry a token-shaped literal in its allow
  // entry; it is skipped rather than scanned, and the commit still lands.
  assert.match(await r.git("show", "HEAD:.github/content-exceptions.txt"), new RegExp(token));
  assert.equal(await r.git("show", "HEAD:config.txt"), `token ${token}\n`);
});

test("removing the exception file from the index does not reactivate its working copy", async (t) => {
  const r = await repo(t);
  await r.allow([`email${TAB}${ME}`, allowLine(token)]);
  await r.write("README.md", "Synthetic project\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  commit(r.dir, "docs: add readme");

  // Staged deletion of the exception file, while its content stays on disk.
  await r.write("config.txt", `token ${token}\n`);
  execFileSync("git", ["-C", r.dir, "add", "--", "config.txt"]);
  execFileSync("git", ["-C", r.dir, "rm", "--cached", "-q", ".github/content-exceptions.txt"]);
  assert.match(r.git("diff", "--cached", "--name-status"), /D\t\.github\/content-exceptions\.txt/);
  const worktreeCopy = await readFile(join(r.dir, ".github/content-exceptions.txt"), "utf8");
  assert.ok(worktreeCopy.includes(token), "the working-tree copy is still there");

  const c = check(r.dir);
  assert.equal(c.status, 1, "a staged deletion removes the exception, worktree copy or not");
  assert.match(c.stderr, /config\.txt: token match/);
});

// ---------------------------------------------------------------------------
// Staged blobs are inspected directly, not through patch presentation
// ---------------------------------------------------------------------------

test("a token inside a NUL-containing staged blob is rejected", async (t) => {
  const r = await repo(t);
  await r.allow([`email${TAB}${ME}`]);
  await r.write("README.md", "Synthetic project\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  commit(r.dir, "docs: add readme");

  await writeFile(join(r.dir, "blob.bin"), Buffer.concat([
    Buffer.from("header\x00", "binary"),
    Buffer.from(`token ${token}\n`, "utf8"),
  ]));
  execFileSync("git", ["-C", r.dir, "add", "--", "blob.bin"]);
  // Git presents this blob as binary, so the staged patch carries no text to scan.
  assert.match(r.git("diff", "--cached", "--numstat", "--", "blob.bin"), /^-\t-\t/);

  const c = check(r.dir);
  assert.equal(c.status, 1, "a secret inside a binary-looking blob is still a secret");
  assert.match(c.stderr, /blob\.bin: token match/);
  const blocked = commit(r.dir, "feat: add binary asset");
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /blob\.bin: token match/);
});

test("a token in a staged file marked -diff is rejected", async (t) => {
  const r = await repo(t);
  await r.allow([`email${TAB}${ME}`]);
  await r.write("README.md", "Synthetic project\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  commit(r.dir, "docs: add readme");

  await r.write(".gitattributes", "config.txt -diff\n");
  await r.write("config.txt", `token ${token}\n`);
  execFileSync("git", ["-C", r.dir, "add", "--", ".gitattributes", "config.txt"]);
  // `-diff` suppresses the textual patch for that path.
  assert.match(r.git("diff", "--cached", "--numstat", "--", "config.txt"), /^-\t-\t/);

  const c = check(r.dir);
  assert.equal(c.status, 1, "a working-tree attribute must not hide staged content");
  assert.match(c.stderr, /config\.txt: token match/);
  assert.equal(commit(r.dir, "feat: add configuration").status, 1);
});

test("a legitimate binary asset still passes, and existing matches in a changed blob are checked", async (t) => {
  // A small binary asset with no secret-shaped bytes passes: there is no blanket
  // binary rejection, only content-based judgement.
  const r = await repo(t);
  await r.allow([`email${TAB}${ME}`]);
  await r.write("README.md", "Synthetic project\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  commit(r.dir, "docs: add readme");
  await writeFile(join(r.dir, "logo.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0xfe]));
  execFileSync("git", ["-C", r.dir, "add", "--", "logo.bin"]);
  assert.equal(check(r.dir).status, 0, check(r.dir).stderr);
  assert.equal(commit(r.dir, "feat: add brand asset").status, 0);

  // Scope consequence: the whole staged blob is scanned, so a pattern already present in
  // the part of a modified file that this change does not touch is reported too.
  const s = await repo(t);
  await s.allow([`email${TAB}${ME}`]);
  await s.write("legacy.txt", `token ${token}\n`);
  execFileSync("git", ["-C", s.dir, "add", "-A"]);
  commit(s.dir, "docs: seed legacy file");
  await s.write("legacy.txt", `token ${token}\nappended line\n`);
  execFileSync("git", ["-C", s.dir, "add", "--", "legacy.txt"]);
  const whole = check(s.dir);
  assert.equal(whole.status, 1, "whole-blob scanning sees the pre-existing match");
  assert.match(whole.stderr, /legacy\.txt: token match/);
});

// ---------------------------------------------------------------------------
// Local hook setup and verification
// ---------------------------------------------------------------------------

test("local setup activates the hook, and verification detects missing setup", async (t) => {
  const r = await repo(t);

  // Start from a clone where the hook was never configured.
  r.git("config", "--unset", "core.hooksPath");
  const before = spawnSync("bash", [join(r.dir, "scripts/check-hooks.sh")], { encoding: "utf8" });
  assert.equal(before.status, 1, "unconfigured setup is reported as not set up");
  assert.match(before.stderr, /core\.hooksPath is 'unset'/);

  // Install through the entry point.
  const installed = spawnSync("bash", [join(r.dir, "scripts/setup-hooks.sh")], { encoding: "utf8" });
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(r.git("config", "--get", "core.hooksPath").trim(), ".githooks");

  const after = spawnSync("bash", [join(r.dir, "scripts/check-hooks.sh")], { encoding: "utf8" });
  assert.equal(after.status, 0, after.stderr);
  assert.match(after.stdout, /correct/);

  // Idempotent: a second run keeps working.
  assert.equal(spawnSync("bash", [join(r.dir, "scripts/setup-hooks.sh")], { encoding: "utf8" }).status, 0);

  // A missing hook is detected.
  await rm(join(r.dir, ".githooks/pre-commit"));
  const missing = spawnSync("bash", [join(r.dir, "scripts/check-hooks.sh")], { encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /pre-commit is missing/);

  // A non-executable hook is detected.
  await writeFile(join(r.dir, ".githooks/pre-commit"), await readFile(hook, "utf8"));
  await chmod(join(r.dir, ".githooks/pre-commit"), 0o644);
  const notExec = spawnSync("bash", [join(r.dir, "scripts/check-hooks.sh")], { encoding: "utf8" });
  assert.equal(notExec.status, 1);
  assert.match(notExec.stderr, /not executable/);
  await chmod(join(r.dir, ".githooks/pre-commit"), 0o755);

  // Unrelated hooksPath is respected, not replaced.
  await mkdir(join(r.dir, "other-hooks"), { recursive: true });
  await writeFile(join(r.dir, "other-hooks/pre-commit"), "#!/usr/bin/env bash\nexit 0\n");
  r.git("config", "core.hooksPath", "other-hooks");
  const respected = spawnSync("bash", [join(r.dir, "scripts/setup-hooks.sh")], { encoding: "utf8" });
  assert.equal(respected.status, 1, "an existing unrelated hooksPath is not replaced");
  assert.equal(r.git("config", "--get", "core.hooksPath").trim(), "other-hooks");
});

test("the installed hook actually gates a real commit", async (t) => {
  const r = await repo(t);
  assert.equal(spawnSync("bash", [join(r.dir, "scripts/setup-hooks.sh")], { encoding: "utf8" }).status, 0);
  await r.allow([`email${TAB}${ME}`]);
  await r.write("README.md", "Synthetic project\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  assert.equal(commit(r.dir, "docs: initial readme").status, 0);

  await r.write("config.txt", `token ${token}\n`);
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  const blocked = commit(r.dir, "feat: add configuration");
  assert.equal(blocked.status, 1, "the installed hook blocks the commit");
  assert.match(blocked.stderr, /config\.txt: token match/);

  await r.write("config.txt", "clean setting\n");
  execFileSync("git", ["-C", r.dir, "add", "-A"]);
  assert.equal(commit(r.dir, "feat: add configuration").status, 0);
});
