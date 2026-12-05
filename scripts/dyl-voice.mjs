#!/usr/bin/env node
// Local narration for Painted Motion. The job queues text for the companion's fixed macOS say command.
import { randomBytes } from "node:crypto";
import { spawn as nodeSpawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const QUEUE_LIMITS = { args: 3, argChars: 1000, outputChars: 16 * 1024, pollMs: 500 };

// A request's arguments, or null. The agent writes these files, so they are checked like any untrusted input.
export function readRequest(path) {
  try {
    if (!lstatSync(path).isFile()) return null;
    const v = JSON.parse(readFileSync(path, "utf8"));
    const ok = v && Array.isArray(v.args) && v.args.length <= QUEUE_LIMITS.args &&
      v.args.every((a) => typeof a === "string" && a.length <= QUEUE_LIMITS.argChars && !a.includes("\0"));
    return ok ? v.args : null;
  } catch {
    return null;
  }
}

// Written under a fresh name and renamed into place, so a link the agent left at the result's name is replaced, not followed.
function publish(dir, name, value) {
  const staging = join(dir, `.${name}.${randomBytes(4).toString("hex")}`);
  writeFileSync(staging, `${JSON.stringify(value)}\n`, { flag: "wx", mode: 0o600 });
  renameSync(staging, join(dir, name));
}

export function serveVoice({ dir, log = () => {}, run = speaker(dir) }) {
  const queue = join(dir, VOICE_QUEUE);
  let busy = false, stopped = false;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      if (!existsSync(queue) || !lstatSync(queue).isDirectory()) return;
      const next = readdirSync(queue).map((n) => /^([a-z0-9]{8,32})\.request\.json$/.exec(n)?.[1]).find(Boolean);
      if (!next) return;
      const args = readRequest(join(queue, `${next}.request.json`));
      rmSync(join(queue, `${next}.request.json`), { force: true });
      if (!args) return publish(queue, `${next}.result.json`, { code: 2, output: "the request is not { \"args\": [strings] }" });
      log("Voice: recording a local line.");
      const result = await run(args);
      if (!stopped) publish(queue, `${next}.result.json`, result);
    } catch {
      // a queue the agent broke is its problem; the next tick tries again
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), QUEUE_LIMITS.pollMs);
  return {
    tick,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

export const VOICE_QUEUE = ".voice";
export const VOICE_LIMITS = { textChars: 1000, runMs: 60_000 };
const VOICE = /^[A-Za-z][A-Za-z ()'.-]{0,39}$/;
const VOICE_FILE = /^(?:[a-z0-9][a-z0-9_-]*\/)*[a-z0-9][a-z0-9_-]*\.wav$/;
// run(args) for serveVoice: args are [voice, file.wav, text]. The text goes in on stdin, so it is never an option;
// the file is written under a fresh name in the queue and renamed into an existing folder inside the job.
export const speaker = (dir, spawn = nodeSpawn) => ([voice, out, text, ...rest]) => new Promise((resolve) => {
  const fail = (output) => resolve({ code: 2, output });
  if (rest.length || !VOICE.test(voice ?? "") || !VOICE_FILE.test(out ?? "") || typeof text !== "string" || !text.trim() || text.length > VOICE_LIMITS.textChars) return fail("usage: say <voice> <folder/file.wav> <text> (lowercase file names; the text at most 1000 characters)");
  let root, parent;
  try {
    root = realpathSync(dir);
    parent = realpathSync(join(root, dirname(out)));
  } catch {
    return fail(`make the folder ${dirname(out)} first`);
  }
  if (parent !== root && !parent.startsWith(root + sep)) return fail("the file must be inside the job folder");
  const tmp = join(root, VOICE_QUEUE, `.${randomBytes(6).toString("hex")}.wav`);
  const child = spawn("/usr/bin/say", ["-v", voice, "-o", tmp, "--file-format=WAVE", "--data-format=LEI16@24000"], { stdio: ["pipe", "ignore", "pipe"] });
  let output = "";
  child.stderr?.on("data", (c) => void (output = (output + c).slice(-QUEUE_LIMITS.outputChars)));
  const limit = setTimeout(() => child.kill("SIGKILL"), VOICE_LIMITS.runMs);
  child.on("error", () => (clearTimeout(limit), resolve({ code: 127, output: "say could not start" })));
  child.on("close", (code) => {
    clearTimeout(limit);
    try {
      if (code !== 0) return resolve({ code: code ?? 128, output: output || "say failed (is the voice installed? list them with say -v '?')" });
      renameSync(tmp, join(parent, basename(out)));
      resolve({ code: 0, output: `wrote ${out}` });
    } catch {
      resolve({ code: 1, output: "say wrote nothing" });
    } finally {
      rmSync(tmp, { force: true });
    }
  });
  child.stdin?.end(text);
});

async function main([mode, voice, file, ...words]) {
  if (mode !== "say" || !voice || !file || !words.length || !existsSync("JOB.md")) {
    console.error("Run dyl-voice.mjs say <voice> <file.wav> <text> in the job folder.");
    return 2;
  }
  mkdirSync(VOICE_QUEUE, { recursive: true });
  if (!lstatSync(VOICE_QUEUE).isDirectory()) return 2;
  const id = randomBytes(6).toString("hex");
  const resultPath = join(VOICE_QUEUE, `${id}.result.json`);
  publish(VOICE_QUEUE, `${id}.request.json`, { args: [voice, file, words.join(" ")] });
  const deadline = Date.now() + VOICE_LIMITS.runMs + 60_000;
  while (!existsSync(resultPath)) {
    if (Date.now() > deadline) {
      console.error("No result from the voice queue.");
      return 124;
    }
    await new Promise((resolve) => setTimeout(resolve, QUEUE_LIMITS.pollMs));
  }
  if (!lstatSync(resultPath).isFile()) return 2;
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  rmSync(resultPath, { force: true });
  process.stdout.write(`${result.output}\n`);
  return result.code;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main(process.argv.slice(2));
}
