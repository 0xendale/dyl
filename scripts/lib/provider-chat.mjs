// Which installed CLI can answer film chat, and how its text-only turns are spoken (docs/FILM_PROJECTS.md).
// Priority: Antigravity (`agy`, Google Pro) → Claude Code (`claude`) → Codex (only with a prepared --codex-home).
// The probes cost no inference. Only `{ ok, bin, models }` leaves a probe: `claude auth status` also prints the
// account's email and organization, which are parsed for `loggedIn` and then dropped, never logged or returned.
// The frame readers are pure: codex-chat.mjs runs the processes and decides what a frame means for the chat.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

export const CHAT_PROVIDERS = ["antigravity", "claude", "codex"];
export const AGY_MODEL = "gemini-4-argon-high";
const AGY_MIN = [1, 1, 15];
const PROBE_MS = 8000;

// Never throws: { ok, stdout, missing } where `missing` means the binary is not on PATH.
export const runQuiet = (bin, args, ms = PROBE_MS) =>
  new Promise((resolve) => {
    try {
      execFile(bin, args, { timeout: ms, maxBuffer: 1024 * 1024, encoding: "utf8" }, (err, stdout) => resolve({ ok: !err, stdout: String(stdout ?? ""), missing: err?.code === "ENOENT" }));
    } catch {
      resolve({ ok: false, stdout: "", missing: true });
    }
  });

// The default name, then the usual per-user install folder when it is not on PATH.
async function firstFound(bin, name, args, run) {
  const r = await run(bin, args);
  if (!r.missing || bin !== name) return { bin, r };
  const local = join(homedir(), ".local", "bin", name);
  return { bin: local, r: await run(local, args) };
}

const atLeast = (v, min) => {
  for (let i = 0; i < min.length; i++) if (v[i] !== min[i]) return v[i] > min[i];
  return true;
};

export async function probeAntigravity({ bin = "agy", run = runQuiet } = {}) {
  const found = await firstFound(bin, "agy", ["--version"], run);
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(found.r.stdout);
  if (!found.r.ok || !m || !atLeast(m.slice(1).map(Number), AGY_MIN)) return { ok: false };
  const list = await run(found.bin, ["models"]);
  // "id<TAB>label" lines; anything else ("Fetching available models...") is not a model
  const models = list.ok ? list.stdout.split("\n").map((l) => l.split("\t")).filter((p) => p.length >= 2 && /^[\w.-]+$/.test(p[0].trim())).map((p) => p[0].trim()) : [];
  if (!models.length) return { ok: false };
  return { ok: true, bin: found.bin, model: models.includes(AGY_MODEL) ? AGY_MODEL : models[0] };
}

export async function probeClaude({ bin = "claude", run = runQuiet } = {}) {
  const found = await firstFound(bin, "claude", ["auth", "status"], run);
  const out = found.r.stdout;
  let loggedIn = false;
  try {
    loggedIn = JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1)).loggedIn === true;
  } catch {}
  return loggedIn ? { ok: true, bin: found.bin } : { ok: false };
}

// `codex`: whether a valid --codex-home was given (checked by the caller). Active providers come back in priority order.
export async function probeProviders({ codex = false, agyBin, claudeBin, run = runQuiet } = {}) {
  const [agy, claude] = await Promise.all([probeAntigravity({ bin: agyBin, run }), probeClaude({ bin: claudeBin, run })]);
  const providers = [...(agy.ok ? ["antigravity"] : []), ...(claude.ok ? ["claude"] : []), ...(codex ? ["codex"] : [])];
  return { providers, agy: agy.ok ? { bin: agy.bin, model: agy.model } : null, claude: claude.ok ? { bin: claude.bin } : null };
}

// ---- one text-only turn per process ------------------------------------------------------------------------------

// No --dangerously-skip-permissions: agy keeps "request-review", so a tool would wait for an approval this chat never
// gives, and its step is refused (failed closed) before it can run.
export const agyArgs = ({ model, scratch, conversation }) => ["--input-format", "stream-json", "--output-format", "stream-json", "--model", model, "--add-dir", scratch, "--disable-slash-commands", ...(conversation ? ["--conversation", conversation] : [])];
export const agyLine = (text) => `${JSON.stringify({ event: "user", message: { content: text } })}\n`;

// No tools, no MCP servers, no slash commands or skills, and no transcript kept in ~/.claude.
export const claudeArgs = (instructions) => ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--setting-sources", "user", "--system-prompt", instructions];
export const claudeLine = (text) => `${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`;

// What a frame means: { kind: "session", id } | { kind: "delta", text } | { kind: "final", text } (the whole reply,
// used only when no delta came) | { kind: "result", ok, text } | { kind: "unsupported" } | { kind: "ignore" }.
// "system_message" appears when a conversation is resumed; its text is never part of the reply
const AGY_STEPS = new Set(["user_input", "agent_response", "thinking", "system_message"]);
export function readAgyFrame(f) {
  if (f.event === "init") {
    // anything but asking for review would let a tool run without a refusal from here
    const mode = f.init?.permission_mode;
    if (mode !== undefined && mode !== "request-review") return { kind: "unsupported" };
    return typeof f.conversation_id === "string" ? { kind: "session", id: f.conversation_id } : { kind: "ignore" };
  }
  if (f.event === "step_update") {
    const s = f.step_update ?? {};
    if ((typeof s.tool_name === "string" && s.tool_name) || s.tool_info != null || s.subagent_info != null || !AGY_STEPS.has(s.step_type)) return { kind: "unsupported" };
    return s.step_type === "agent_response" && typeof s.text_delta === "string" ? { kind: "delta", text: s.text_delta } : { kind: "ignore" };
  }
  if (f.event === "result") {
    const r = f.result ?? {};
    return { kind: "result", ok: r.status === "SUCCESS", text: typeof r.response === "string" ? r.response : "" };
  }
  // permission requests, questions and anything new: this chat has no way to answer them
  return { kind: "unsupported" };
}

const CLAUDE_BLOCKS = new Set(["text", "thinking", "redacted_thinking"]);
export function readClaudeFrame(f) {
  if (f.type === "system") {
    if (f.subtype === "init" && ((Array.isArray(f.tools) && f.tools.length) || (Array.isArray(f.mcp_servers) && f.mcp_servers.length))) return { kind: "unsupported" };
    return { kind: "ignore" };
  }
  if (f.type === "stream_event") {
    const e = f.event ?? {};
    if (e.type === "content_block_start" && !CLAUDE_BLOCKS.has(e.content_block?.type)) return { kind: "unsupported" };
    return e.type === "content_block_delta" && e.delta?.type === "text_delta" && typeof e.delta.text === "string" ? { kind: "delta", text: e.delta.text } : { kind: "ignore" };
  }
  if (f.type === "assistant") {
    const blocks = Array.isArray(f.message?.content) ? f.message.content : [];
    if (blocks.some((b) => !CLAUDE_BLOCKS.has(b?.type))) return { kind: "unsupported" };
    return { kind: "final", text: blocks.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text).join("") };
  }
  if (f.type === "result") return { kind: "result", ok: f.is_error !== true && (f.subtype === undefined || f.subtype === "success"), text: typeof f.result === "string" ? f.result : "" };
  if (f.type === "rate_limit_event") return { kind: "ignore" };
  // "user" frames carry tool results; anything else is not part of a text answer
  return { kind: "unsupported" };
}
