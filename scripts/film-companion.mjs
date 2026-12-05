#!/usr/bin/env node
// Serves ONE existing, valid film workspace to the Draw Your Life web app on this computer (docs/FILM_PROJECTS.md).
//   node scripts/film-companion.mjs <workspace> [--port 47617] [--origin <url>]... [--codex-home <home>]
//     [--agy-bin <bin>] [--claude-bin <bin>] [--no-auto-providers] [--studio-lib <lemo-opuscar folder>] [--studio-codex-bin <bin>] [--studio-stickman <folder>] [--kaomei-b1 <folder>]
// Text chat turns on by itself with a signed-in Antigravity (`agy`) or Claude Code (`claude`), in that order of
// preference; --codex-home adds Codex, using a home made by `pnpm film:codex-home prepare`. --no-auto-providers skips
// the agy/claude detection.
// --studio-lib turns on video jobs by the installed Claude Code with a Lemo-Opuscar library (it runs commands in the job
// folder). --studio-codex-bin adds the same library as a Codex engine (docs/FILM_PROJECTS.md).
// The connection code is printed once, here; type it into the app. Stop with Ctrl+C.
import { createTrends } from "./lib/studio-trends.mjs";
import { createChatHost } from "./lib/codex-chat.mjs";
import { probeProviders, runQuiet } from "./lib/provider-chat.mjs";
import { inspectHome } from "./lib/film-codex-home.mjs";
import { createCompanion, DEFAULT_ORIGINS, DEFAULT_PORT, validOrigin } from "./lib/film-companion.mjs";
import { acquireLock, createMaterialsStore, PLANS, releaseLock } from "./lib/script-materials.mjs";
import { inspectWorkspace } from "./lib/film-project.mjs";
import { createResourceStore, inspectResources, RESOURCES } from "./lib/film-resources.mjs";
import { createDraftStore } from "./lib/production-drafts.mjs";
import { createCastStore } from "./lib/film-cast.mjs";
import { createJobHost, lemoEngine, lemoStyles } from "./lib/film-jobs.mjs";
import { kaomeiB1Engine } from "./lib/kaomei-b1.mjs";
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

// Provider probes and chat children can inherit the environment. Keep this key in the trend fetcher only.
const trends = createTrends({ youtubeKey: process.env.DYL_YOUTUBE_API_KEY?.trim() });
delete process.env.DYL_YOUTUBE_API_KEY;

const USAGE = "usage: film-companion.mjs <workspace> [--port <1024-65535>] [--origin <http://localhost:port>]... [--codex-home <home>] [--agy-bin <bin>] [--claude-bin <bin>] [--no-auto-providers] [--studio-lib <folder>] [--studio-codex-bin <bin>] [--studio-stickman <folder>] [--kaomei-b1 <folder>]";
const NAMES = { antigravity: "Antigravity (Google Pro)", claude: "Claude Code", codex: "Codex" };
const [workspace, ...rest] = process.argv.slice(2);
const fail = (why, code = 2) => {
  console.error(why);
  if (code === 2) console.error(USAGE);
  process.exit(code);
};
if (!workspace || workspace.startsWith("--")) fail("give the workspace folder");
let port = DEFAULT_PORT;
const origins = [];
let codexHome = null;
let agyBin;
let claudeBin;
let auto = true;
let studioLib = null;
let studioCodexBin;
let studioStickman;
let b1Runtime;
for (let i = 0; i < rest.length; i += 2) {
  const [flag, value] = [rest[i], rest[i + 1]];
  if (flag === "--no-auto-providers") {
    auto = false;
    i -= 1;
  } else if (flag === "--port") port = Number(value);
  else if (flag === "--origin") origins.push(value);
  else if (flag === "--codex-home" && value) codexHome = value;
  else if (flag === "--agy-bin" && value) agyBin = value;
  else if (flag === "--claude-bin" && value) claudeBin = value;
  else if (flag === "--studio-lib" && value) studioLib = resolve(value);
  else if (flag === "--kaomei-b1" && value) b1Runtime = resolve(value);
  else if (flag === "--studio-stickman" && value) studioStickman = resolve(value);
  else if (flag === "--studio-codex-bin" && value) studioCodexBin = value;
  else fail(`unknown option: ${flag}`);
}
if (!Number.isInteger(port) || port < 1024 || port > 65535) fail("the port must be a whole number from 1024 to 65535");
for (const o of origins) if (!validOrigin(o)) fail(`not a loopback web origin: ${o}`);
if (studioCodexBin && !studioLib) fail("--studio-codex-bin needs --studio-lib");
if (studioLib && !(existsSync(studioLib) && lemoStyles(studioLib).length)) fail(`--studio-lib is not a Lemo-Opuscar library with styles: ${studioLib}`);

const report = inspectWorkspace(workspace);
if (!report.ok) {
  console.error(`not a valid film workspace: ${report.path}`);
  for (const p of report.problems) console.error(`problem: ${p}`);
  process.exit(1);
}
let home = null;
if (codexHome) {
  home = inspectHome(codexHome);
  if (!home.ok) {
    console.error(`not a valid film-chat Codex home: ${home.home}`);
    for (const p of home.problems) console.error(`problem: ${p}`);
    process.exit(1);
  }
}
const found = auto ? await probeProviders({ codex: !!home, agyBin, claudeBin }) : { providers: home ? ["codex"] : [], agy: null, claude: null };
const chat = found.providers.length ? createChatHost({ home: home?.home ?? null, workspace: report.path, providers: found.providers, ...(found.agy ? { agy: found.agy } : {}), ...(found.claude ? { claude: found.claude } : {}) }) : null;
// Script materials: this process is their only writer while it holds the lock; otherwise they are read-only here.
const lock = acquireLock(report.path);
const token = lock.token ?? null;
process.on("exit", () => releaseLock(report.path, token));
const materials = createMaterialsStore({ workspace: report.path, token, chat });
// Shot plans: a separate store with its own lock; either may be read-only without affecting the other.
const planLock = acquireLock(report.path, { store: PLANS });
const planToken = planLock.token ?? null;
process.on("exit", () => releaseLock(report.path, planToken, { store: PLANS }));
const plans = createMaterialsStore({ workspace: report.path, token: planToken, chat, store: PLANS });
// Film resources: a third store with its own lock, available with or without chat.
const resourceLock = acquireLock(report.path, { store: RESOURCES, inspect: inspectResources });
const resourceToken = resourceLock.token ?? null;
process.on("exit", () => releaseLock(report.path, resourceToken, { store: RESOURCES }));
const resources = createResourceStore({ workspace: report.path, token: resourceToken, chat });
// Production settings drafts in films/<id>/shots/: written only while this companion holds the shot-plans lock.
const drafts = createDraftStore({ workspace: report.path, plans, scripts: materials });
// Video jobs start with the command-line engines. A connected Lemo studio can add Codex on demand.
const studioClaude = studioLib ? (found.claude?.bin ?? claudeBin ?? null) : null;
if (studioStickman && !studioClaude) fail("--studio-stickman requires --studio-lib and a Claude runner");
if (studioLib && !studioClaude && !studioCodexBin) {
  console.error("Claude rendering is off. Sign in with claude auth login, then restart the companion.");
}
const engines = [
  ...(studioLib && studioClaude ? [lemoEngine({ lib: studioLib, claudeBin: studioClaude, stickmanDir: studioStickman })] : []),
  ...(studioLib && studioCodexBin ? [lemoEngine({ lib: studioLib, codexBin: studioCodexBin })] : []),
  ...(b1Runtime ? [kaomeiB1Engine({ root: b1Runtime })] : []),
];
const library = studioLib ?? resolve(homedir(), "lemo-opuscar");
function inspectLemo() {
  try {
    const required = ["plugin/skills/lemo-opuscar/SKILL.md", "AGENTS.md", "DIRECTOR.md", "TECHNIQUE.md"];
    return required.every((file) => statSync(resolve(library, file), { throwIfNoEntry: false })?.isFile()) &&
      lemoStyles(library).length > 0;
  } catch {
    return false;
  }
}
const studio = { lemoInstalled: inspectLemo(), claudeReady: found.providers.includes("claude") || Boolean(studioClaude) };
const cast = createCastStore({ workspace: report.path });
const jobs = createJobHost({ workspace: report.path, engines, resources, cast });
let codexEnabled = Boolean(studioCodexBin);
let codexCheck = null;
// Only an authenticated studio that the operator configured with --studio-lib can enable its fixed Codex runner.
const enableCodex = studioLib ? async () => {
  if (codexEnabled) return null;
  codexCheck ??= runQuiet("codex", ["login", "status"]).then(({ ok, missing }) => {
    if (!ok) return missing ? "codex-missing" : "codex-sign-in";
    jobs.enableEngine(lemoEngine({ lib: studioLib, codexBin: "codex" }));
    codexEnabled = true;
    return null;
  }).finally(() => { codexCheck = null; });
  return codexCheck;
} : null;
const { server, code } = createCompanion({ workspace: report.path, port, origins: origins.length ? origins : DEFAULT_ORIGINS, chat, materials, plans, resources, drafts, jobs, cast, studio, enableCodex, trends, episodePlansWritable: Boolean(planToken) });
server.on("error", (e) => fail(e.code === "EADDRINUSE" ? `port ${port} is already in use; choose another with --port` : `could not start: ${e.code ?? e.message}`, 1));
server.listen(port, "127.0.0.1", () => {
  console.error(`Film companion for ${report.path}`);
  console.error(`Listening on http://127.0.0.1:${port} for ${(origins.length ? origins : DEFAULT_ORIGINS).join(", ")}`);
  console.error(`Active chat providers: ${found.providers.length ? found.providers.map((p, i) => `${p}${i === 0 ? " (default)" : ""}`).join(", ") : "none (film storage only)"}`);
  console.error(
    chat
      ? `Film chat: on with ${found.providers.map((p) => NAMES[p]).join(", ")} (text only; no tools or commands). Chats live in memory and end when this stops.`
      : "Film chat: off (sign in to Antigravity `agy` or Claude Code `claude`, or add --codex-home <home>, then start again).",
  );
  console.error(
    token
      ? "Script materials: writable (this companion holds the writer lock)."
      : lock.held === "present"
        ? `Script materials: read-only. Another companion (process ${lock.lock.pid} on ${lock.lock.host}) holds the lock; if it crashed, run \`pnpm film materials-unlock <workspace> --token <token in script-materials/.lock>\`.`
        : `Script materials: read-only (${lock.held}). Run \`pnpm film materials-inspect <workspace>\`.`,
  );
  console.error(
    planToken
      ? "Shot plans: writable (this companion holds the writer lock)."
      : planLock.held === "present"
        ? `Shot plans: read-only. Another companion (process ${planLock.lock.pid} on ${planLock.lock.host}) holds the lock; if it crashed, run \`pnpm film materials-unlock <workspace> --store shot-plans --token <token in shot-plans/.lock>\`.`
        : `Shot plans: read-only (${planLock.held}). Run \`pnpm film materials-inspect <workspace> --store shot-plans\`.`,
  );
  console.error(
    resourceToken
      ? "Film resources: writable (this companion holds the writer lock)."
      : resourceLock.held === "present"
        ? `Film resources: read-only. Another companion (process ${resourceLock.lock.pid} on ${resourceLock.lock.host}) holds the lock; if it crashed, run \`pnpm film materials-unlock <workspace> --store film-resources --token <token in film-resources/.lock>\`.`
        : `Film resources: read-only (${resourceLock.held}). Run \`pnpm film materials-inspect <workspace> --store film-resources\`.`,
  );
  console.error(planToken ? "Production settings drafts: writable (with the shot-plans lock)." : "Production settings drafts: read-only (this companion does not hold the shot-plans writer lock).");
  console.error(
    engines.length
      ? `Video jobs: on with ${engines.map((e) => e.label).join(", ")}.${studioLib ? ` Lemo-Opuscar jobs run in films/<id>/output/jobs/<job>/ (library ${studioLib}).` : ""}`
      : "Video jobs: no active render engines. Saved outputs remain available.",
  );
  console.error(`Connection code (enter it in the app; a new one is made each start): ${code}`);
});
const stop = () => {
  chat?.closeAll();
  jobs?.stopAll();
  server.close(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
