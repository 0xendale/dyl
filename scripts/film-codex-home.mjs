#!/usr/bin/env node
// A Draw Your Life–owned Codex home for film chat (docs/FILM_PROJECTS.md).
//   node scripts/film-codex-home.mjs prepare <new-folder>
//   node scripts/film-codex-home.mjs login-command <home>
//   node scripts/film-codex-home.mjs inspect <home>
//   node scripts/film-codex-home.mjs preflight <home> <workspace> <film-id> [--json]
// Nothing here signs in, reads credentials or sends anything to a model. Exit codes: 0 ok · 1 refused/failed · 2 usage.
import { CodexHomeError, inspectHome, loginCommand, preflight, prepareHome } from "./lib/film-codex-home.mjs";

const USAGE = "usage: film-codex-home.mjs prepare <new-folder> | login-command <home> | inspect <home> | preflight <home> <workspace> <film-id> [--json]";
const [command, home, ...rest] = process.argv.slice(2);
const usage = (why) => {
  if (why) console.error(why);
  console.error(USAGE);
  process.exit(2);
};
const signIn = (h) => [
  "Sign in once with Codex's own ChatGPT login, in your own terminal (this tool does not run it):",
  `  ${loginCommand(h)}`,
  "Then check the setup with: pnpm film:codex-home preflight <home> <workspace> <film-id>",
].join("\n");

try {
  if (!home) usage();
  if (command === "prepare") {
    const r = prepareHome(home);
    console.log(`film-chat Codex home: ${r.home}\n${signIn(r.home)}`);
  } else if (command === "login-command") {
    console.log(loginCommand(home));
  } else if (command === "inspect") {
    const r = inspectHome(home);
    console.log(`${r.ok ? "valid" : "NOT valid"} film-chat Codex home: ${r.home}`);
    for (const p of r.problems) console.log(`problem: ${p}`);
    process.exit(r.ok ? 0 : 1);
  } else if (command === "preflight") {
    const [workspace, filmId] = rest;
    if (!workspace || !filmId) usage("give the workspace and the film id");
    const r = await preflight({ home, workspace, filmId });
    if (rest.includes("--json")) console.log(JSON.stringify(r, null, 2));
    else {
      console.log(r.ok ? "preflight passed: the film's permission profile is enforced" : `preflight FAILED (${r.category})`);
      for (const [k, v] of Object.entries(r.checks)) console.log(`config ${k}: ${v ? "ok" : "FAILED"}`);
      for (const [k, v] of Object.entries(r.canaries)) console.log(`canary ${k}: ${v.pass ? "ok" : "FAILED"}${v.expected ? ` (expected ${v.expected}, observed ${v.observed})` : ""}`);
    }
    process.exit(r.ok ? 0 : 1);
  } else usage(`unknown command: ${command ?? ""}`);
} catch (e) {
  if (e instanceof CodexHomeError) {
    console.error(`${e.message} (${e.category})`);
    for (const p of e.problems) console.error(`problem: ${p}`);
    process.exit(1);
  }
  if (e && e.code) {
    console.error(`${e.code}: ${e.message}`);
    process.exit(1);
  }
  throw e;
}
