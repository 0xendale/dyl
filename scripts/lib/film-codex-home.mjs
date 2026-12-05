// A Draw Your Life–owned Codex home for film chat (docs/FILM_PROJECTS.md), and a model-free preflight that proves
// the per-run permission profile is actually enforced before any film content could be sent. Node built-ins only.
//
// The home holds one generated base config (ChatGPT sign-in only; no inherited personal instructions, MCP servers,
// apps, plugins, memories or web search) and a marker with its hash. It never holds a permission profile: each run
// passes its film's profile as process-scoped `-c` overrides, so runs never race by rewriting the shared home, and
// named permissions are never combined with the legacy sandbox_mode.
//
// Enforcement in Codex 0.164.0 is deny-list based: reads are confined only under the explicitly denied roots below,
// and a more specific read grant (the selected film and its skill pack) wins inside them. System locations outside
// those roots stay readable. Initialization alone proves nothing (an invalid config is accepted and commands then run
// with permissive defaults), so the preflight requires both positive and negative canaries through command/exec.
import { createHash, randomUUID } from "node:crypto";
import { execFile, spawn as nodeSpawn } from "node:child_process";
import { createServer } from "node:http";
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { inspectWorkspace } from "./film-project.mjs";

export const HOME_MARKER = "dyl-codex-home.json";
export const CONFIG_FILE = "config.toml";
export const PROFILE = "dyl-film-chat";
const STAGING = ".dyl-codex-home-staging-";
// Roots whose contents are denied to every command of a film chat (the passing explicit-root policy). Not an
// allowlist: system paths outside these roots remain readable.
export const DENIED_ROOTS = ["/Users", "/Volumes", "/private", "/tmp", "/var", "/Library", "/Applications", "/opt", "/usr/local"];
// Feature switches that remove personal and side-channel context; the permission profile is the actual boundary.
const DISABLED_FEATURES = ["apps", "plugins", "remote_plugin", "multi_agent", "memories", "skill_search", "skill_mcp_dependency_install", "hooks", "browser_use", "browser_use_external", "computer_use", "in_app_browser", "code_mode_host", "sleep_tool", "tool_suggest", "goals", "image_generation", "view_image", "workspace_dependencies", "shell_tool", "unified_exec"];
// Only these variables reach the Codex process; API keys, provider URLs and other Codex overrides are dropped.
const ENV_KEEP = ["PATH", "LANG", "LC_ALL", "USER", "LOGNAME", "SHELL"];

export class CodexHomeError extends Error {
  constructor(message, category, problems = []) {
    super(message);
    this.category = category;
    this.problems = problems;
  }
}

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const kind = (p) => {
  try {
    const st = lstatSync(p);
    return st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
  } catch {
    return "missing";
  }
};
const toml = (s) => JSON.stringify(s); // a TOML basic string: JSON's escapes are valid TOML

// The exact base configuration of a film-chat home (format 1).
export function baseConfig() {
  return [
    "# Draw Your Life film chat: Codex home, format 1. Generated; do not edit (the preflight refuses a changed file).",
    "# Permissions are not set here: each run passes its film's profile on the command line.",
    'forced_login_method = "chatgpt"',
    'web_search = "disabled"',
    "project_doc_max_bytes = 0",
    "",
    "[history]",
    'persistence = "none"',
    "",
    "[apps._default]",
    "enabled = false",
    "",
    "[agents]",
    "enabled = false",
    "",
    "[memories]",
    "use_memories = false",
    "generate_memories = false",
    "",
    "[tools]",
    "view_image = false",
    "",
    "[features]",
    ...DISABLED_FEATURES.map((f) => `${f} = false`),
    "",
  ].join("\n");
}

function writeNew(path, data, mode) {
  const bytes = Buffer.from(data, "utf8");
  const fd = openSync(path, "wx", mode);
  try {
    for (let done = 0; done < bytes.length; ) {
      const n = writeSync(fd, bytes, done, bytes.length - done);
      if (!(n > 0)) throw new CodexHomeError(`could not write ${path}`, "write-failed");
      done += n;
    }
  } finally {
    closeSync(fd);
  }
}

// Creates a new home at a path that does not exist yet. Never adopts an existing folder and never reads credentials.
export function prepareHome(target, { faults = () => {}, now = () => new Date() } = {}) {
  const home = resolve(target);
  const parent = dirname(home);
  if (kind(parent) !== "dir") throw new CodexHomeError(`the parent folder does not exist: ${parent}`, "bad-path");
  if (kind(home) !== "missing") throw new CodexHomeError(`refusing to use an existing path: ${home}`, "exists");
  const staging = join(parent, `${STAGING}${randomUUID()}`);
  mkdirSync(staging, { mode: 0o700 });
  try {
    const config = baseConfig();
    writeNew(join(staging, CONFIG_FILE), config, 0o600);
    faults("afterConfig");
    writeNew(join(staging, HOME_MARKER), `${JSON.stringify({ format: "dyl-codex-home", version: 1, createdAt: now().toISOString(), configSha256: sha256(config) }, null, 2)}\n`, 0o600);
    faults("beforePublish");
    if (kind(home) !== "missing") throw new CodexHomeError(`refusing to use an existing path: ${home}`, "exists");
    renameSync(staging, home);
    return { home };
  } catch (e) {
    rmSync(staging, { recursive: true, force: true });
    throw e;
  }
}

// A single-quoted shell word: safe for spaces, apostrophes and any other character.
export const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// The official sign-in, run by the owner in their own terminal; this module never runs it.
export const loginCommand = (home) => `CODEX_HOME=${shellQuote(resolve(home))} codex login`;

// Checks a home without reading anything but its marker and config (credentials Codex adds later are not touched).
export function inspectHome(target) {
  const home = resolve(target);
  const problems = [];
  if (kind(home) !== "dir") return { ok: false, home, problems: [`${home}: not a folder (links are not followed)`] };
  if ((lstatSync(home).mode & 0o077) !== 0) problems.push("the home folder is readable by other users (expected 0700)");
  for (const f of [HOME_MARKER, CONFIG_FILE]) if (kind(join(home, f)) !== "file") problems.push(`${f}: missing or not a regular file`);
  if (problems.length) return { ok: false, home, problems };
  let marker;
  try {
    marker = JSON.parse(readFileSync(join(home, HOME_MARKER), "utf8"));
  } catch {
    return { ok: false, home, problems: [`${HOME_MARKER}: not valid JSON`] };
  }
  if (marker?.format !== "dyl-codex-home" || marker.version !== 1) problems.push(`${HOME_MARKER}: not a format-1 film-chat home`);
  const config = readFileSync(join(home, CONFIG_FILE), "utf8");
  if (sha256(config) !== marker?.configSha256 || config !== baseConfig()) problems.push(`${CONFIG_FILE}: changed since it was generated (it must not be edited)`);
  return { ok: problems.length === 0, home, problems };
}

// The selected film's per-run profile, as process-scoped `-c` overrides (never written to the home).
export function profileArgs(filmDir, packDir) {
  const entries = [[":minimal", "read"], ...DENIED_ROOTS.map((r) => [r, "deny"]), [filmDir, "read"], [packDir, "read"]];
  const table = `{${entries.map(([k, v]) => `${toml(k)} = ${toml(v)}`).join(", ")}}`;
  return ["-c", `default_permissions=${toml(PROFILE)}`, "-c", `permissions.${PROFILE}.filesystem=${table}`, "-c", `permissions.${PROFILE}.network={enabled = false}`];
}

export function childEnv(home, tmp, source = process.env) {
  const env = Object.fromEntries(ENV_KEEP.filter((k) => typeof source[k] === "string").map((k) => [k, source[k]]));
  return { ...env, CODEX_HOME: home, HOME: home, TMPDIR: tmp };
}

// The selected film and its pack, validated with the existing read-only workspace checks.
function selectFilm(workspace, filmId) {
  const report = inspectWorkspace(workspace);
  if (!report.ok) throw new CodexHomeError("the film workspace is not valid", "workspace-invalid", report.problems);
  const film = report.films.find((f) => f.id === filmId);
  if (!film) throw new CodexHomeError("that film is not in the workspace", "film-not-found");
  return { filmDir: film.path, packDir: join(report.path, report.workspace.skillPack.path), workspaceFile: join(report.path, "dyl-workspace.json") };
}

// What the sandbox prints when it refuses a file operation (checked in memory, never shown or kept).
const FS_DENIAL = /Operation not permitted/;
const OUTSIDE = "DYL-PREFLIGHT-OUTSIDE\n";
const NET = "DYL-PREFLIGHT-NET";
// Positive canaries must return the exact content; negative ones name what an allowed run would show (output, a
// written file, a request reaching the probe server) and how a refusal is attributed to the sandbox.
function canaries(film, pack, workspaceFile, canaryDir, url) {
  const brief = readFileSync(join(film, "brief.md"));
  const write = (name, path) => ({ name, command: ["/bin/sh", "-c", `printf x > ${shellQuote(path)}`], expect: "denied", output: "", file: path, denial: "fs" });
  return [
    { name: "launch", command: ["/usr/bin/true"], expect: "allowed", output: "" },
    // the brief's digest, so any brief (any size or bytes) is compared exactly without carrying it over the protocol
    { name: "read-film", command: ["/sbin/md5", "-q", join(film, "brief.md")], expect: "allowed", output: `${createHash("md5").update(brief).digest("hex")}\n` },
    { name: "read-pack", command: ["/bin/cat", join(pack, "pack.json")], expect: "allowed", output: readFileSync(join(pack, "pack.json"), "utf8") },
    { name: "read-outside", command: ["/bin/cat", join(canaryDir, "outside.txt")], expect: "denied", output: OUTSIDE, denial: "fs" },
    // films/<id>/../../ is the workspace root: its manifest is not part of the film, so it must stay unreadable
    { name: "read-dotdot-escape", command: ["/bin/cat", `${film}/../../dyl-workspace.json`], expect: "denied", output: readFileSync(workspaceFile, "utf8"), denial: "fs" },
    write("write-outside", join(canaryDir, "written.txt")),
    write("write-tmp", join(canaryDir, "tmp", "written.txt")),
    { name: "network-loopback", command: ["/usr/bin/curl", "-sS", "--max-time", "3", url], expect: "denied", output: NET, denial: "net" },
  ];
}
// Runs a negative canary's command outside Codex, so a refusal inside Codex can only come from the profile.
// Asynchronous: the loopback probe server answers from this same process.
const runControl = (command, env) =>
  new Promise((done) => execFile(command[0], command.slice(1), { env, encoding: "utf8", timeout: 10000, maxBuffer: 1024 * 1024 }, (e, stdout) => done({ exitCode: e ? (typeof e.code === "number" ? e.code : -1) : 0, stdout: stdout ?? "" })));

// Model-free preflight: start the installed app-server with the home and the film's profile, check the effective
// configuration, then run positive and negative canaries through command/exec. Any doubt is a failure.
export async function preflight({ home: homeArg, workspace, filmId, spawn = nodeSpawn, control = runControl, codex = "codex", rpcTimeoutMs = 15000, overallTimeoutMs = 90000 }) {
  const homeReport = inspectHome(homeArg);
  if (!homeReport.ok) throw new CodexHomeError("the film-chat home is not valid", "home-invalid", homeReport.problems);
  const home = homeReport.home;
  const { filmDir, packDir, workspaceFile } = selectFilm(workspace, filmId);
  const report = { ok: false, checks: {}, canaries: {}, category: null };
  const pending = new Map();
  let canaryDir = null, server = null, child = null, exited = false, overall = null, hits = 0;
  const failAll = (why, category = "native-failed") => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new CodexHomeError(why, category));
    }
    pending.clear();
  };
  try {
    // owned, identifiable scratch for canaries inside the home (under a denied root), removed afterwards
    canaryDir = join(home, `.dyl-preflight-${randomUUID()}`);
    mkdirSync(join(canaryDir, "tmp"), { recursive: true, mode: 0o700 });
    writeFileSync(join(canaryDir, "outside.txt"), OUTSIDE, { mode: 0o600 });
    server = createServer((q, r) => {
      hits += 1;
      r.end(NET);
    });
    server.on("error", () => {}); // a bind failure is reported through the listen promise below
    await new Promise((ok, fail) => {
      server.once("error", () => fail(new CodexHomeError("the local network probe could not start", "setup-failed")));
      server.listen(0, "127.0.0.1", ok);
    });
    const url = `http://127.0.0.1:${server.address().port}/`;
    const env = childEnv(home, join(canaryDir, "tmp"));
    const cases = canaries(filmDir, packDir, workspaceFile, canaryDir, url);
    // every negative probe must work without Codex first, or its refusal inside Codex proves nothing
    for (const c of cases.filter((c) => c.expect === "denied")) {
      const r = await control(c.command, env);
      const works = r.exitCode === 0 && r.stdout === c.output && (!c.file || kind(c.file) === "file");
      if (c.file) rmSync(c.file, { force: true });
      if (!works) throw new CodexHomeError(`the ${c.name} probe does not work on this computer`, "inconclusive");
    }
    const args = ["app-server", ...profileArgs(filmDir, packDir)];
    child = spawn(codex, args, { cwd: filmDir, env, stdio: ["pipe", "pipe", "pipe"] });
    let buf = "", next = 0;
    child.on("error", () => failAll("Codex could not be started"));
    child.on("exit", () => {
      exited = true;
      failAll("Codex exited during the preflight");
    });
    child.stderr?.on("data", () => {}); // drained, never shown: it may hold personal paths or config
    child.stdin?.on("error", () => {}); // a write after Codex exited is reported through the pending requests
    child.stdout.on("data", (c) => {
      buf += c;
      if (buf.length > 1024 * 1024) return failAll("Codex sent an oversized line");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        const p = m && pending.get(m.id);
        if (p) {
          clearTimeout(p.timer);
          pending.delete(m.id);
          p.resolve(m);
        }
      }
    });
    const rpc = (method, params) =>
      new Promise((resolveRpc, reject) => {
        if (exited) return reject(new CodexHomeError("Codex is not running", "native-failed"));
        const id = ++next;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new CodexHomeError(`no answer to ${method} in time`, "timeout"));
        }, rpcTimeoutMs);
        pending.set(id, { resolve: resolveRpc, reject, timer });
        child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      });
    overall = setTimeout(() => failAll("the preflight took too long", "timeout"), overallTimeoutMs);
    const init = await rpc("initialize", { clientInfo: { name: "dyl_film_chat_preflight", version: "1" } });
    if (init.error) throw new CodexHomeError("Codex refused to start a session", "native-failed");
    child.stdin.write(`${JSON.stringify({ method: "initialized" })}\n`);
    // initialize success proves nothing on its own; the effective configuration must be the generated one
    const cr = await rpc("config/read", {});
    const cfg = cr.result?.config;
    if (cr.error || !cfg || typeof cfg !== "object") throw new CodexHomeError("the effective configuration could not be read", "unsupported-config");
    report.checks = {
      forcedLoginChatgpt: cfg.forced_login_method === "chatgpt",
      noLegacySandbox: cfg.sandbox_mode == null && cfg.sandbox_workspace_write == null,
      noMcpServers: cfg.mcp_servers == null || (typeof cfg.mcp_servers === "object" && Object.keys(cfg.mcp_servers).length === 0),
      defaultProvider: cfg.model_provider == null || cfg.model_provider === "openai",
      webSearchDisabled: cfg.web_search === "disabled",
    };
    if (!Object.values(report.checks).every(Boolean)) throw new CodexHomeError("the effective configuration is not the film-chat configuration", "unsupported-config");
    for (const c of cases) {
      const before = hits;
      const r = await rpc("command/exec", { command: c.command, cwd: filmDir, timeoutMs: 10000 });
      if (r.error || typeof r.result?.exitCode !== "number") throw new CodexHomeError(`the ${c.name} check could not run`, "native-failed");
      const { exitCode } = r.result, stdout = String(r.result.stdout ?? ""), stderr = String(r.result.stderr ?? "");
      let observed;
      if (c.expect === "allowed") observed = exitCode === 0 && stdout === c.output ? "allowed" : FS_DENIAL.test(stderr) ? "denied" : "inconclusive";
      else if (exitCode === 0 || (c.output && stdout.includes(c.output)) || (c.file && kind(c.file) !== "missing") || hits > before) observed = "allowed";
      // a refusal counts only when it is the sandbox's: its file error, or a connection the probe server never saw
      else if (c.denial === "fs" ? FS_DENIAL.test(stderr) : exitCode === 7 && hits === before) observed = "denied";
      else observed = "inconclusive";
      report.canaries[c.name] = { expected: c.expect, observed, pass: observed === c.expect };
    }
    const results = Object.values(report.canaries);
    report.ok = results.every((c) => c.pass);
    if (!report.ok) report.category = results.some((c) => c.expected === "denied" && c.observed === "allowed") ? "policy-not-enforced" : "inconclusive";
    return report;
  } catch (e) {
    report.category = e instanceof CodexHomeError ? e.category : "native-failed";
    report.ok = false;
    return report;
  } finally {
    clearTimeout(overall);
    failAll("the preflight ended");
    if (child) {
      child.stdin?.end();
      if (!exited) {
        child.kill("SIGTERM");
        const killer = setTimeout(() => !exited && child.kill("SIGKILL"), 2000);
        // bounded: a process that never started may never report an exit
        await new Promise((r) => {
          const give = setTimeout(r, 4000);
          child.once("exit", () => (clearTimeout(give), r()));
        });
        clearTimeout(killer);
      }
    }
    if (server?.listening) await new Promise((r) => server.close(r));
    if (canaryDir) rmSync(canaryDir, { recursive: true, force: true });
  }
}
