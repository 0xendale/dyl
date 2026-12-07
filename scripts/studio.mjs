// Start the local web app and companion together. Sign-in and library installation remain explicit.
import { spawn } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { initWorkspace } from "./lib/film-project.mjs";
import { lemoStyles } from "./lib/film-jobs.mjs";
import { runQuiet } from "./lib/provider-chat.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const next = resolve(root, "apps/web/node_modules/next/dist/bin/next");
const args = process.argv.slice(2);
const offline = args[0] === "--offline";
if (offline) args.shift();
if (args.length > 1 || args[0]?.startsWith("-")) {
  console.error("Usage: pnpm studio [--offline] [film-workspace]");
  process.exit(2);
}
if (!existsSync(next)) {
  console.error("Install the project dependencies with pnpm install --frozen-lockfile, then run pnpm studio.");
  process.exit(1);
}
const port = Number(process.env.DYL_STUDIO_WEB_PORT ?? 3000);
const companionPort = Number(process.env.DYL_STUDIO_COMPANION_PORT ?? 47617);
if ([port, companionPort].some((value) => !Number.isInteger(value) || value < 1024 || value > 65535) || port === companionPort) {
  console.error("The studio and companion need distinct ports from 1024 to 65535.");
  process.exit(2);
}
const origin = `http://127.0.0.1:${port}`;
const studioUrl = companionPort === 47617 ? origin : `${origin}/?companionPort=${companionPort}`;
const workspace = resolve(args[0] ?? resolve(homedir(), "dyl-films"));
try {
  if (!lstatSync(workspace, { throwIfNoEntry: false })) initWorkspace(workspace);
} catch (error) {
  console.error(`Could not create the film workspace: ${error.message}`);
  process.exit(1);
}
const library = resolve(homedir(), "lemo-opuscar");
const companionArgs = [resolve(root, "scripts/film-companion.mjs"), workspace, "--port", String(companionPort), "--origin", origin, "--origin", `http://localhost:${port}`];
if (offline) {
  companionArgs.push("--no-auto-providers");
} else if (lemoStyles(library).length) {
  companionArgs.push("--studio-lib", library);
  if ((await runQuiet("codex", ["login", "status"])).ok) companionArgs.push("--studio-codex-bin", "codex");
} else {
  console.log("You can organize films now. Open Studio setup to add a rendering engine.");
}
const { DYL_YOUTUBE_API_KEY: _youtubeKey, ...webEnv } = process.env;
const children = new Set();
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
}
function launch(label, argv, cwd, env) {
  const child = spawn(process.execPath, argv, { cwd, env, stdio: "inherit" });
  children.add(child);
  child.on("error", (error) => {
    console.error(`Could not start ${label}: ${error.message}`);
    stop(1);
  });
  child.once("exit", (code) => {
    children.delete(child);
    if (!stopping) {
      console.error(`${label} stopped. Fix the error above, then run pnpm studio again.`);
      stop(code || 1);
    }
  });
}
process.once("SIGINT", () => stop(130));
process.once("SIGTERM", () => stop(143));
console.log(`Open ${studioUrl} and paste the connection code printed below.`);
launch("Film companion", companionArgs, root, process.env);
// Use Webpack for Studio startup because Turbopack can fail to resolve Next's SWC helpers with a pnpm install.
launch("Web app", [next, "dev", "--webpack", "--hostname", "127.0.0.1", "--port", String(port)], resolve(root, "apps/web"), webEnv);
