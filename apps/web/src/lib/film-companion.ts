import { hasRetiredRequirement, isRetiredEngine, isRetiredStyle } from "./style-plan.mjs";
import type { StylePlan } from "./style-plan.mjs";
import { PUBLISH_KIT_MAX_BYTES } from "./publishing-kit.mjs";
import { isEpisodeFormat, type EpisodeFormat } from "./episode-format.mjs";
import type { ProductionDraft } from "./production-draft.mjs";

// The local film companion (scripts/film-companion.mjs): a loopback service the operator starts for one film
// workspace. The connection code travels only in the Authorization header and is kept only in component memory.

export const COMPANION_NAME = "dyl-film-companion";
export const COMPANION_VERSION = 1;
export const DEFAULT_COMPANION_URL = "http://127.0.0.1:47617";

export type CompanionFilm = { readonly id: string; readonly title: string; readonly collection?: boolean; readonly parentId?: string; readonly outputFormat?: EpisodeFormat };
export type FilmDetails = CompanionFilm & { readonly brief: string; readonly briefRevision?: string };
export type CompanionWorkspace = {
  readonly id: string;
  readonly skillPack: { readonly name: string; readonly version: string };
  readonly films: readonly CompanionFilm[];
};
// What a call can come back with. "unavailable": nothing answered. "not-companion"/"incompatible": something else
// answers there, so nothing more is sent. "unknown": a create was sent but its answer was lost, so it may have happened.
export type Failure =
  | { readonly kind: "unavailable" }
  | { readonly kind: "not-companion" }
  | { readonly kind: "incompatible"; readonly version: unknown }
  | { readonly kind: "refused" }
  | { readonly kind: "workspace-invalid"; readonly problemCount: number }
  | { readonly kind: "error"; readonly category: string; readonly status: number; readonly problems?: readonly string[] };
export type Result<T> = { readonly kind: "ok"; readonly value: T } | Failure | { readonly kind: "unknown" };

// Only http://127.0.0.1:<port> or http://localhost:<port>, written as exactly that origin. Returns the origin or null.
export function companionEndpoint(value: string): string | null {
  let u: URL;
  try {
    u = new URL(value.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(u.hostname) || !u.port) return null;
  if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return null;
  return u.origin;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// `refusals`: null for a read; for a request that changes something, the companion's answers that mean it did not.
async function call(endpoint: string, path: string, init: RequestInit, refusals: ReadonlySet<string> | null): Promise<Result<Record<string, unknown>>> {
  const sending = refusals !== null;
  let res: Response;
  try {
    res = await fetch(`${endpoint}${path}`, { ...init, cache: "no-store", credentials: "omit", redirect: "error" });
  } catch {
    // A create that was sent may have been carried out even though no answer came back.
    return sending ? { kind: "unknown" } : { kind: "unavailable" };
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    // after a create was sent, an answer that cannot be trusted says nothing about whether it happened
    return sending ? { kind: "unknown" } : { kind: "not-companion" };
  }
  if (!isObject(data) || data.companion !== COMPANION_NAME) return sending ? { kind: "unknown" } : { kind: "not-companion" };
  if (res.status === 401) return { kind: "refused" };
  if (res.status === 409 && data.error === "workspace-invalid") return { kind: "workspace-invalid", problemCount: Number(data.problemCount) || 0 };
  if (!res.ok) {
    const category = typeof data.error === "string" ? data.error : "unknown";
    // only the companion's own refusals of a create say it did not happen; any other failure may have followed a write
    if (refusals && !refusals.has(category)) return { kind: "unknown" };
    // a refused scene or kit names its first problems (bounded by the companion), so the owner can act on them
    const problems = Array.isArray(data.problems) ? data.problems.filter((x): x is string => typeof x === "string").slice(0, 10) : [];
    return { kind: "error", category, status: res.status, ...(problems.length ? { problems } : {}) };
  }
  return { kind: "ok", value: data };
}
// The companion's answers to a create that mean nothing was published: refused before writing, or its staged
// create failed and was removed.
const CREATE_REFUSALS = new Set(["bad-request", "too-large", "unsupported-media", "create-failed"]);
const auth = (code: string) => ({ authorization: `Bearer ${code}` });

// The local CLIs that can answer film chat, in the companion's order of preference.
export const CHAT_PROVIDERS = ["antigravity", "claude", "codex"] as const;
export type ChatProvider = (typeof CHAT_PROVIDERS)[number];
// `short` reads inside a sentence ("Claude Code is answering…"); `label` names it on its own.
export const PROVIDER_NAMES: Record<ChatProvider, { readonly short: string; readonly label: string }> = {
  antigravity: { short: "Antigravity", label: "Antigravity (Google Pro)" },
  claude: { short: "Claude Code", label: "Claude Code" },
  codex: { short: "Codex", label: "Codex" },
};
export type CompanionInfo = { readonly episodes: boolean; readonly renameFilms: boolean; readonly productionDrafts: boolean; readonly sceneTask: boolean; readonly sceneCast: boolean; readonly resources: boolean; readonly chat: boolean; readonly materials: boolean; readonly scriptContext: boolean; readonly shotPlans: boolean; readonly shotPlanStore: boolean; readonly scriptTask: boolean; readonly manualShotPlans: boolean; readonly providers: readonly ChatProvider[]; readonly defaultProvider: ChatProvider | null; readonly jobs: readonly string[]; readonly jobHistory?: boolean; readonly liveCodexRender?: boolean; readonly studio?: { readonly lemoInstalled: boolean; readonly claudeReady: boolean } };

// The content-free identity check that must pass before the code or any text is sent. It also says whether the
// operator turned film chat on, and with which providers (chat never runs commands), and which video-job engines are on.
export async function probe(endpoint: string): Promise<Result<CompanionInfo>> {
  const r = await call(endpoint, "/v1/film-companion", { method: "GET" }, null);
  if (r.kind !== "ok") return r.kind === "error" ? { kind: "not-companion" } : r;
  if (r.value.version !== COMPANION_VERSION) return { kind: "incompatible", version: r.value.version };
  const chat = r.value.chat === true;
  // a companion from before providers chats with Codex
  const providers = !chat ? [] : Array.isArray(r.value.providers) ? r.value.providers.filter((p): p is ChatProvider => oneOf(CHAT_PROVIDERS, p)) : (["codex"] as const);
  const defaultProvider = oneOf(providers, r.value.defaultProvider) ? r.value.defaultProvider : (providers[0] ?? null);
  const studio = r.value.studio;
  const readiness = isObject(studio) && typeof studio.lemoInstalled === "boolean" && typeof studio.claudeReady === "boolean"
    ? { studio: { lemoInstalled: studio.lemoInstalled, claudeReady: studio.claudeReady } }
    : {};
  return { kind: "ok", value: { episodes: r.value.episodes === true, renameFilms: r.value.renameFilms === true, productionDrafts: r.value.productionDrafts === true, sceneTask: r.value.sceneTask === true, sceneCast: r.value.sceneCast === true, resources: r.value.resources === true, chat: chat && providers.length > 0, materials: r.value.materials === true, scriptContext: r.value.scriptContext === true, shotPlans: r.value.shotPlans === true, // a companion from before shotPlanStore serves the plan store whenever it offers shotPlans
    shotPlanStore: r.value.shotPlanStore === true || r.value.shotPlans === true, scriptTask: r.value.scriptTask === true, manualShotPlans: r.value.manualShotPlans === true, providers, defaultProvider, liveCodexRender: r.value.liveCodexRender === true, ...(r.value.jobHistory === true ? { jobHistory: true } : {}), jobs: Array.isArray(r.value.jobs) ? r.value.jobs.filter((j): j is string => typeof j === "string") : [], ...readiness } };
}

const film = (v: unknown): CompanionFilm | null => isObject(v) && typeof v.id === "string" && typeof v.title === "string"
  ? { id: v.id, title: v.title, ...(v.collection === true ? { collection: true } : {}), ...(typeof v.parentId === "string" ? { parentId: v.parentId } : {}), ...(isEpisodeFormat(v.outputFormat) ? { outputFormat: v.outputFormat } : {}) }
  : null;

export async function readWorkspace(endpoint: string, code: string): Promise<Result<CompanionWorkspace>> {
  const r = await call(endpoint, "/v1/workspace", { method: "GET", headers: auth(code) }, null);
  if (r.kind !== "ok") return r;
  const ws = r.value.workspace, list = r.value.films;
  if (!isObject(ws) || typeof ws.id !== "string" || !isObject(ws.skillPack) || !Array.isArray(list)) return { kind: "not-companion" };
  const films = list.map(film);
  if (films.some((f) => !f)) return { kind: "not-companion" };
  return { kind: "ok", value: { id: ws.id, skillPack: { name: String(ws.skillPack.name), version: String(ws.skillPack.version) }, films: films as CompanionFilm[] } };
}

function filmDetails(f: unknown): FilmDetails | null {
  const summary = film(f);
  if (!summary || !isObject(f) || typeof f.brief !== "string") return null;
  return { ...summary, brief: f.brief, ...(typeof f.briefRevision === "string" && /^[a-f0-9]{64}$/.test(f.briefRevision) ? { briefRevision: f.briefRevision } : {}) };
}

export async function readFilm(endpoint: string, code: string, id: string): Promise<Result<FilmDetails>> {
  const r = await call(endpoint, `/v1/films/${encodeURIComponent(id)}`, { method: "GET", headers: auth(code) }, null);
  if (r.kind !== "ok") return r;
  const details = filmDetails(r.value.film);
  return details ? { kind: "ok", value: details } : { kind: "not-companion" };
}

const BRIEF_REFUSALS = new Set(["bad-request", "too-large", "unsupported-media", "film-not-found", "film-unreadable", "brief-conflict", "brief-read-only"]);
export async function saveFilmBrief(endpoint: string, code: string, id: string, brief: string, expected: string): Promise<Result<FilmDetails>> {
  const r = await call(endpoint, `/v1/films/${encodeURIComponent(id)}`, json(code, { brief, expected }), BRIEF_REFUSALS);
  if (r.kind !== "ok") return r;
  const updated = filmDetails(r.value.film);
  return updated?.id === id && updated.brief === brief && updated.briefRevision ? { kind: "ok", value: updated } : { kind: "unknown" };
}

// Sends the text exactly as typed. Never retried here: a lost answer comes back as "unknown".
export async function createFilm(endpoint: string, code: string, text: { readonly title: string; readonly brief: string }, placement?: { readonly kind: "collection" } | { readonly parentId: string; readonly outputFormat?: EpisodeFormat }): Promise<Result<CompanionFilm>> {
  const r = await call(endpoint, "/v1/films", { method: "POST", headers: { ...auth(code), "content-type": "application/json" }, body: JSON.stringify({ title: text.title, brief: text.brief, ...placement }) }, CREATE_REFUSALS);
  if (r.kind !== "ok") return r;
  const f = film(r.value.film);
  return f && (!placement || !("outputFormat" in placement) || f.outputFormat === placement.outputFormat)
    ? { kind: "ok", value: f } : { kind: "unknown" };
}

const RENAME_REFUSALS = new Set(["bad-request", "too-large", "unsupported-media", "film-not-found", "title-conflict", "title-read-only"]);
export async function renameFilm(endpoint: string, code: string, id: string, title: string, expected: string): Promise<Result<CompanionFilm>> {
  const r = await call(endpoint, `/v1/films/${encodeURIComponent(id)}/title`, json(code, { title, expected }), RENAME_REFUSALS);
  if (r.kind !== "ok") return r;
  const updated = film(r.value.film);
  return updated?.id === id ? { kind: "ok", value: updated } : { kind: "unknown" };
}

export type EpisodePlan = { readonly text: string; readonly revision: string };
const PLAN_SAVE_REFUSALS = new Set(["bad-request", "too-large", "unsupported-media", "film-not-found", "plan-conflict", "plan-read-only"]);
export async function episodePlan(endpoint: string, code: string, id: string, edit?: { readonly text: string; readonly expected: string }): Promise<Result<EpisodePlan>> {
  const path = `/v1/films/${encodeURIComponent(id)}/episode-plan`;
  const r = await call(endpoint, path, edit ? json(code, edit) : { method: "GET", headers: auth(code) }, edit ? PLAN_SAVE_REFUSALS : null);
  if (r.kind !== "ok") return r;
  const plan = r.value.plan;
  return isObject(plan) && typeof plan.text === "string" && typeof plan.revision === "string" && /^[0-9a-f]{64}$/.test(plan.revision)
    ? { kind: "ok", value: { text: plan.text, revision: plan.revision } }
    : { kind: edit ? "unknown" : "not-companion" };
}

// The two folders of the setup, as commands the owner pastes into their own terminal. The app runs none of them and
// the paths never leave this page: the companion still takes its folders only from its own command line.
export const DEFAULT_FOLDERS = { film: "~/dyl-films", signIn: "~/dyl-codex-signin" } as const;
export type Folders = { readonly film: string; readonly signIn: string };
const quoted = (s: string) => (/^[\w./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
// A leading ~/ stays outside the quotes, or the shell would not expand it.
export const shellPath = (p: string) => (p.startsWith("~/") ? `~/${quoted(p.slice(2))}` : quoted(p));
export function setupCommands({ film, signIn }: Folders, origin: string) {
  const f = shellPath(film.trim() || DEFAULT_FOLDERS.film), s = shellPath(signIn.trim() || DEFAULT_FOLDERS.signIn);
  return {
    init: `pnpm film init ${f}`,
    prepare: `pnpm film:codex-home prepare ${s}`,
    login: `CODEX_HOME=${s} codex login`,
    // finds a signed-in Antigravity (agy) or Claude Code (claude) by itself
    start: `pnpm film:companion ${f} --origin ${origin}`,
    startStudio: `pnpm film:companion ${f} --studio-lib ~/lemo-opuscar --origin ${origin}`,
    startCodexRender: `pnpm film:companion ${f} --studio-lib ~/lemo-opuscar --studio-codex-bin codex --origin ${origin}`,
    startCodexStudio: `pnpm film:companion ${f} --studio-lib ~/lemo-opuscar --studio-codex-bin codex --codex-home ${s} --origin ${origin}`,
    startCodex: `pnpm film:companion ${f} --codex-home ${s} --origin ${origin}`,
    // an explicit choice: skips the agy/claude detection, so films, scripts and resources work with no chat at all
    startStorage: `pnpm film:companion ${f} --no-auto-providers --origin ${origin}`,
    inspect: `pnpm film inspect ${f}`,
  };
}

// ---- film chat (scripts/lib/codex-chat.mjs): one in-memory chat with the installed Codex, text only -------------

export type ReplyLanguage = "en" | "vi";
export type ChatStatus = "starting" | "ready" | "running" | "stopping" | "ended";
export type ChatOutcome = "running" | "stopping" | "completed" | "interrupted" | "failed" | "unknown";
export type ChatProblem = "missing-runtime" | "sign-in-needed" | "limit" | "unsupported-profile" | "failed" | "unknown" | "closed";
// `task`: the guidance a turn was sent with (shot plan #85, a film timeline, or writing a script); null for an ordinary message.
export type ChatTask = "shot-plan" | "script" | "scene-data" | "timeline" | "story-ideas";
const CHAT_TASKS = ["shot-plan", "script", "scene-data", "timeline", "story-ideas"] as const;
export type ChatTurn = { readonly index: number; readonly message: string; readonly responseLanguage: ReplyLanguage; readonly reply: string; readonly outcome: ChatOutcome; readonly problem: ChatProblem | null; readonly task: ChatTask | null; readonly shotNumber?: number; readonly cast?: CastRefs };
// A shot's cast as the owner chose it: exact approved revisions by role (character, setting and sheet required, arm
// optional). Only references go to the companion; it resolves kind, rig, hash and content itself.
export const CAST_ROLES = ["character", "setting", "sheet", "arm"] as const;
export type CastRole = (typeof CAST_ROLES)[number];
export type CastRef = { readonly itemId: string; readonly revision: number };
export type CastRefs = Readonly<Partial<Record<CastRole, CastRef>>>;
export const CAST_RIG: Record<CastRole, string> = { character: "paper-biped@1", setting: "paper-room@1", sheet: "folded-sheet@1", arm: "reaching-arm@1" };
export const CAST_KIND: Record<CastRole, "character" | "setting" | "prop"> = { character: "character", setting: "setting", sheet: "prop", arm: "prop" };
export const castComplete = (c: CastRefs) => !!(c.character && c.setting && c.sheet);
export const sameCast = (a: CastRefs, b: CastRefs) => CAST_ROLES.every((r) => a[r]?.itemId === b[r]?.itemId && a[r]?.revision === b[r]?.revision);
// in role order, so the body and comparisons do not depend on how the choice was made
const castBody = (c: CastRefs) => Object.fromEntries(CAST_ROLES.flatMap((r) => (c[r] ? [[r, { itemId: c[r].itemId, revision: c[r].revision }]] : [])));
function castOf(v: unknown): CastRefs | undefined {
  if (!isObject(v)) return undefined;
  const out: Partial<Record<CastRole, CastRef>> = {};
  for (const [k, x] of Object.entries(v)) {
    if (!oneOf(CAST_ROLES, k) || !isObject(x) || typeof x.itemId !== "string" || !Number.isInteger(x.revision)) return undefined;
    out[k] = { itemId: x.itemId, revision: x.revision as number };
  }
  return castComplete(out) ? out : undefined;
}
// The film's selected script revision this chat shares with Codex (identity only; the text is in the preview).
export type ChatScript = { readonly materialId: string; readonly title: string; readonly revision: number; readonly sha256: string };
export type Chat = { readonly id: string; readonly filmId: string; readonly provider: ChatProvider; readonly status: ChatStatus; readonly problem: ChatProblem | null; readonly turns: readonly ChatTurn[]; readonly script: ChatScript | null };
// Exactly what one turn shares: the fixed instructions and the input text. `contextId` binds a send to this preview.
export type ChatPreview = { readonly instructions: string; readonly input: string; readonly contextId: string };

const oneOf = <T extends string>(values: readonly T[], v: unknown): v is T => typeof v === "string" && (values as readonly string[]).includes(v);
const PROBLEMS = ["missing-runtime", "sign-in-needed", "limit", "unsupported-profile", "failed", "unknown", "closed"] as const;
const problemOf = (v: unknown): ChatProblem | null | undefined => (v === null ? null : oneOf(PROBLEMS, v) ? v : undefined);
function chatOf(v: unknown): Chat | null {
  if (!isObject(v) || typeof v.id !== "string" || typeof v.filmId !== "string" || !oneOf(["starting", "ready", "running", "stopping", "ended"] as const, v.status) || !Array.isArray(v.turns)) return null;
  const problem = problemOf(v.problem);
  if (problem === undefined) return null;
  // absent (older companion) or null: the brief only
  let script: ChatScript | null = null;
  if (v.script !== undefined && v.script !== null) {
    const s = v.script;
    if (!isObject(s) || typeof s.materialId !== "string" || typeof s.title !== "string" || typeof s.revision !== "number" || typeof s.sha256 !== "string") return null;
    script = { materialId: s.materialId, title: s.title, revision: s.revision, sha256: s.sha256 };
  }
  const turns: ChatTurn[] = [];
  for (const t of v.turns) {
    if (!isObject(t) || typeof t.index !== "number" || typeof t.message !== "string" || typeof t.reply !== "string" || !oneOf(["en", "vi"] as const, t.responseLanguage)) return null;
    if (!oneOf(["running", "stopping", "completed", "interrupted", "failed", "unknown"] as const, t.outcome)) return null;
    const tp = problemOf(t.problem);
    if (tp === undefined) return null;
    if (t.task !== undefined && !oneOf(CHAT_TASKS, t.task)) return null;
    // the shot a scene-data turn was asked for, as the companion recorded it at Send (absent: an older companion)
    const shotNumber = t.task === "scene-data" && Number.isInteger(t.shotNumber) && (t.shotNumber as number) >= 1 && (t.shotNumber as number) <= 60 ? (t.shotNumber as number) : undefined;
    // and the cast it was asked with (absent: no explicit cast was chosen for it)
    const cast = shotNumber ? castOf(t.cast) : undefined;
    turns.push({ index: t.index, message: t.message, responseLanguage: t.responseLanguage, reply: t.reply, outcome: t.outcome, problem: tp, task: oneOf(CHAT_TASKS, t.task) ? t.task : null, ...(shotNumber ? { shotNumber } : {}), ...(cast ? { cast } : {}) });
  }
  // absent (older companion): Codex
  if (v.provider !== undefined && !oneOf(CHAT_PROVIDERS, v.provider)) return null;
  return { id: v.id, filmId: v.filmId, provider: v.provider ?? "codex", status: v.status, problem, turns, script };
}
// Refusals that mean the request changed nothing.
const CHAT_REFUSALS = new Set(["bad-request", "too-large", "unsupported-media", "chat-unavailable", "chat-not-found", "chat-ended", "chat-full", "busy", "context-changed", "brief-changed", "film-not-found", "film-unreadable", "script-not-selected", "script-unavailable", "script-changed", "script-required", "invalid-chat-provider", "cast-invalid", "pin-unavailable", "revision-unavailable", "plan-not-selected", "plan-without-script", "shot-not-in-plan", "plan-unavailable", "store-unavailable", "store-foreign", "store-unsupported", "store-corrupt"]);
const json = (code: string, body: unknown): RequestInit => ({ method: "POST", headers: { ...auth(code), "content-type": "application/json" }, body: JSON.stringify(body) });
const chatResult = (r: Result<Record<string, unknown>>): Result<Chat> => {
  if (r.kind !== "ok") return r;
  const c = chatOf(r.value.chat);
  return c ? { kind: "ok", value: c } : { kind: "not-companion" };
};
const chatPath = (id: string, action = "") => `/v1/chats/${encodeURIComponent(id)}${action ? `/${action}` : ""}`;

// Starts Codex for this film. A lost answer is "unknown": a chat may be starting, and the next start retires it.
// `includeScript` asks the companion to also share the film's selected script revision; send it only when the companion
// reports `scriptContext`. Without it the chat shares the brief only, as before. `provider` is sent only when given;
// without it the companion uses its default.
export const startChat = async (endpoint: string, code: string, filmId: string, includeScript = false, provider?: ChatProvider) =>
  chatResult(await call(endpoint, `/v1/films/${encodeURIComponent(filmId)}/chats`, json(code, { ...(includeScript ? { includeScript: true } : {}), ...(provider ? { provider } : {}) }), CHAT_REFUSALS));
export const readChat = async (endpoint: string, code: string, id: string) => chatResult(await call(endpoint, chatPath(id), { method: "GET", headers: auth(code) }, null));
// A task is sent only with its guidance; an ordinary message sends exactly the earlier body.
// a scene-data turn also names its shot and its chosen cast; the companion builds that shot's context itself
const withTask = (body: Record<string, unknown>, task: ChatTask | null, shotNumber?: number, cast?: CastRefs) => (task ? { ...body, task, ...(task === "scene-data" ? { shotNumber: String(shotNumber), ...(cast ? { cast: castBody(cast) } : {}) } : {}) } : body);
export async function previewTurn(endpoint: string, code: string, id: string, message: string, responseLanguage: ReplyLanguage, task: ChatTask | null = null, shotNumber?: number, cast?: CastRefs): Promise<Result<ChatPreview>> {
  const r = await call(endpoint, chatPath(id, "preview"), json(code, withTask({ message, responseLanguage }, task, shotNumber, cast)), null);
  if (r.kind !== "ok") return r;
  const p = r.value.preview;
  if (!isObject(p) || typeof p.instructions !== "string" || typeof p.input !== "string" || typeof p.contextId !== "string") return { kind: "not-companion" };
  return { kind: "ok", value: { instructions: p.instructions, input: p.input, contextId: p.contextId } };
}
// Sends exactly the previewed turn. Never retried here: a lost answer is "unknown" until the chat is read again.
export const sendTurn = async (endpoint: string, code: string, id: string, preview: ChatPreview, message: string, responseLanguage: ReplyLanguage, task: ChatTask | null = null, shotNumber?: number, cast?: CastRefs) =>
  chatResult(await call(endpoint, chatPath(id, "turns"), json(code, withTask({ contextId: preview.contextId, message, responseLanguage }, task, shotNumber, cast)), CHAT_REFUSALS));
export const stopTurn = async (endpoint: string, code: string, id: string) => chatResult(await call(endpoint, chatPath(id, "stop"), json(code, {}), CHAT_REFUSALS));
export const closeChat = async (endpoint: string, code: string, id: string) => (await call(endpoint, chatPath(id, "close"), json(code, {}), CHAT_REFUSALS)).kind;

// ---- script materials (scripts/lib/script-materials.mjs): imported reply texts, pinned per film -------------------

export type Adoption = { readonly materialId: string; readonly revision: number; readonly operationId: string };
// The script revision a plan was planned from (as recorded; `operationId` is the selection it came through).
export type ScriptRef = { readonly materialId: string; readonly revision: number; readonly sha256: string; readonly operationId: string };
export type MaterialRevision = { readonly n: number; readonly sha256: string; readonly bytes: number; readonly createdAt: string; readonly available: boolean; readonly source: { readonly filmId: string; readonly turnIndex: number; readonly responseLanguage: string; readonly script?: ScriptRef } | ManualSource };
// A plan the owner typed in the film room (docs/SHOT_PLANS.md): no chat turn, no task, no script it was planned from.
export type ManualSource = { readonly kind: "manual"; readonly filmId: string; readonly script?: undefined };
// Which retained store: script materials (#81) or shot plans (#85). Each has its own routes, candidates and operations.
export type MaterialStore = "scripts" | "plans";
const STORE_PATHS = {
  scripts: { base: "/v1/script-materials", preview: "import-preview", film: "script", ops: "/v1/script-operations" },
  plans: { base: "/v1/shot-plans", preview: "plan-preview", film: "shot-plan", ops: "/v1/shot-plan-operations" },
} as const;
export type Material = { readonly id: string; readonly title: string; readonly createdAt: string; readonly revisions: readonly MaterialRevision[] };
// `upgradeNeeded` (plans only): saving a plan by hand would first move the workspace's plan ledger to version 2.
// Absent (older companion) is left undefined, and callers treat anything but `false` as needed.
export type Materials = { readonly state: "ok" | "foreign" | "unsupported" | "corrupt"; readonly writable: boolean; readonly materials: readonly Material[]; readonly adoptions: Readonly<Record<string, Adoption>>; readonly upgradeNeeded?: boolean };
export type ImportDestination = { readonly kind: "new"; readonly title: string } | { readonly kind: "revise"; readonly materialId: string; readonly expectedLatest: number };
export type ImportPreview = {
  readonly candidateId: string;
  readonly text: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly effect: { readonly material: "created" | "revised" | "unchanged"; readonly revision: number; readonly adoption: { readonly from: Adoption | null } | null };
};
export type ScriptOperation = { readonly operationId: string; readonly outcome: { readonly materialId: string | null; readonly revision: number | null; readonly material: string | null; readonly adoption: { readonly filmId: string; readonly from: Adoption | null; readonly to: Adoption | null } | null }; readonly replayed: boolean };

const adoptionOf = (v: unknown): Adoption | null | undefined =>
  v === null ? null : isObject(v) && typeof v.materialId === "string" && typeof v.revision === "number" && typeof v.operationId === "string" ? { materialId: v.materialId, revision: v.revision, operationId: v.operationId } : undefined;
function materialsOf(v: unknown): Materials | null {
  if (!isObject(v) || !oneOf(["ok", "foreign", "unsupported", "corrupt"] as const, v.state) || typeof v.writable !== "boolean" || !Array.isArray(v.materials) || !isObject(v.adoptions)) return null;
  if (v.upgradeNeeded !== undefined && typeof v.upgradeNeeded !== "boolean") return null;
  const materials: Material[] = [];
  for (const m of v.materials) {
    if (!isObject(m) || typeof m.id !== "string" || typeof m.title !== "string" || typeof m.createdAt !== "string" || !Array.isArray(m.revisions)) return null;
    const revisions: MaterialRevision[] = [];
    for (const r of m.revisions) {
      if (!isObject(r) || typeof r.n !== "number" || typeof r.sha256 !== "string" || typeof r.bytes !== "number" || typeof r.createdAt !== "string" || typeof r.available !== "boolean" || !isObject(r.source)) return null;
      const s = r.source;
      if (s.kind === "manual") {
        if (typeof s.filmId !== "string" || s.script !== undefined) return null;
        revisions.push({ n: r.n, sha256: r.sha256, bytes: r.bytes, createdAt: r.createdAt, available: r.available, source: { kind: "manual", filmId: s.filmId } });
        continue;
      }
      if (typeof s.filmId !== "string" || typeof s.turnIndex !== "number" || typeof s.responseLanguage !== "string") return null;
      let script: ScriptRef | undefined;
      if (s.script !== undefined) {
        const x = s.script;
        if (!isObject(x) || typeof x.materialId !== "string" || typeof x.revision !== "number" || typeof x.sha256 !== "string" || typeof x.operationId !== "string") return null;
        script = { materialId: x.materialId, revision: x.revision, sha256: x.sha256, operationId: x.operationId };
      }
      revisions.push({ n: r.n, sha256: r.sha256, bytes: r.bytes, createdAt: r.createdAt, available: r.available, source: { filmId: s.filmId, turnIndex: s.turnIndex, responseLanguage: s.responseLanguage, ...(script ? { script } : {}) } });
    }
    materials.push({ id: m.id, title: m.title, createdAt: m.createdAt, revisions });
  }
  const adoptions: Record<string, Adoption> = {};
  for (const [film, a] of Object.entries(v.adoptions)) {
    const x = adoptionOf(a);
    if (!x) return null;
    adoptions[film] = x;
  }
  return { state: v.state, writable: v.writable, materials, adoptions, ...(typeof v.upgradeNeeded === "boolean" ? { upgradeNeeded: v.upgradeNeeded } : {}) };
}
function operationOf(v: unknown): ScriptOperation | null {
  if (!isObject(v) || typeof v.operationId !== "string" || typeof v.replayed !== "boolean" || !isObject(v.outcome)) return null;
  const o = v.outcome;
  let adoption: ScriptOperation["outcome"]["adoption"] = null;
  if (o.adoption !== null) {
    if (!isObject(o.adoption) || typeof o.adoption.filmId !== "string") return null;
    const from = adoptionOf(o.adoption.from), to = adoptionOf(o.adoption.to);
    if (from === undefined || to === undefined) return null;
    adoption = { filmId: o.adoption.filmId, from, to };
  }
  return { operationId: v.operationId, replayed: v.replayed, outcome: { materialId: typeof o.materialId === "string" ? o.materialId : null, revision: typeof o.revision === "number" ? o.revision : null, material: typeof o.material === "string" ? o.material : null, adoption } };
}
// Refusals that mean nothing was recorded. A lost answer, `durability-unknown` or an internal error is "unknown".
const MATERIAL_REFUSALS = new Set(["bad-request", "too-large", "unsupported-media", "stale", "operation-conflict", "undo-conflict", "read-only", "store-foreign", "store-unsupported", "store-corrupt", "store-unavailable", "ledger-full", "write-failed", "candidate-unknown", "source-unavailable", "text-invalid", "revision-unavailable", "film-not-found", "not-found", "upgrade-required"]);
const opResult = (r: Result<Record<string, unknown>>): Result<ScriptOperation> => {
  if (r.kind !== "ok") return r;
  const op = operationOf(r.value.operation);
  return op ? { kind: "ok", value: op } : { kind: "unknown" };
};

export async function readMaterials(endpoint: string, code: string, store: MaterialStore = "scripts"): Promise<Result<Materials>> {
  const r = await call(endpoint, STORE_PATHS[store].base, { method: "GET", headers: auth(code) }, null);
  if (r.kind !== "ok") return r;
  const m = materialsOf(r.value.materials);
  return m ? { kind: "ok", value: m } : { kind: "not-companion" };
}
export async function readRevisionText(endpoint: string, code: string, materialId: string, n: number, store: MaterialStore = "scripts"): Promise<Result<string>> {
  const r = await call(endpoint, `${STORE_PATHS[store].base}/${encodeURIComponent(materialId)}/revisions/${n}`, { method: "GET", headers: auth(code) }, null);
  if (r.kind !== "ok") return r;
  return typeof r.value.text === "string" ? { kind: "ok", value: r.value.text } : { kind: "not-companion" };
}
// Snapshots a completed reply in the companion. Only ids and the chosen destination are sent, never the text.
export async function previewImport(endpoint: string, code: string, chatId: string, turnIndex: number, destination: ImportDestination, adopt: boolean, expectedAdoption: Adoption | null, store: MaterialStore = "scripts"): Promise<Result<ImportPreview>> {
  const r = await call(endpoint, `${chatPath(chatId, "turns")}/${turnIndex}/${STORE_PATHS[store].preview}`, json(code, { destination, adopt, expectedAdoption }), null);
  if (r.kind !== "ok") return r;
  const p = r.value.preview;
  if (!isObject(p) || typeof p.candidateId !== "string" || typeof p.text !== "string" || typeof p.sha256 !== "string" || typeof p.bytes !== "number" || !isObject(p.effect)) return { kind: "not-companion" };
  const e = p.effect;
  if (!oneOf(["created", "revised", "unchanged"] as const, e.material) || typeof e.revision !== "number") return { kind: "not-companion" };
  let adoption: ImportPreview["effect"]["adoption"] = null;
  if (e.adoption !== null) {
    const from = isObject(e.adoption) ? adoptionOf(e.adoption.from) : undefined;
    if (from === undefined) return { kind: "not-companion" };
    adoption = { from };
  }
  return { kind: "ok", value: { candidateId: p.candidateId, text: p.text, sha256: p.sha256, bytes: p.bytes, effect: { material: e.material, revision: e.revision, adoption } } };
}
// The same {candidateId, operationId} may be sent again after a lost answer; the companion then replays its outcome.
export const commitImport = async (endpoint: string, code: string, candidateId: string, operationId: string, store: MaterialStore = "scripts") => opResult(await call(endpoint, `${STORE_PATHS[store].base}/commit`, json(code, { candidateId, operationId }), MATERIAL_REFUSALS));
export const adoptScript = async (endpoint: string, code: string, filmId: string, materialId: string, revision: number, expectedAdoption: Adoption | null, operationId: string, store: MaterialStore = "scripts") =>
  opResult(await call(endpoint, `/v1/films/${encodeURIComponent(filmId)}/${STORE_PATHS[store].film}`, json(code, { materialId, revision, expectedAdoption, operationId }), MATERIAL_REFUSALS));
export const undoScript = async (endpoint: string, code: string, target: string, operationId: string, store: MaterialStore = "scripts") => opResult(await call(endpoint, `${STORE_PATHS[store].ops}/${encodeURIComponent(target)}/undo`, json(code, { operationId }), MATERIAL_REFUSALS));
// A shot plan typed by the owner: the exact text is sent, and the companion keeps it byte-exact as a new plan (it is
// never chosen for a film by itself). The same body may be sent again after a lost answer; it is then replayed.
// `upgradeAcknowledged` is the owner's explicit agreement to the workspace's plan upgrade; the companion requires it
// while its plan ledger is still version 1 (`upgrade-required`), whatever this page believed.
export const writeManualPlan = async (endpoint: string, code: string, filmId: string, title: string, text: string, operationId: string, upgradeAcknowledged: boolean) =>
  opResult(await call(endpoint, `${STORE_PATHS.plans.base}/manual`, json(code, { operationId, filmId, title, text, upgradeAcknowledged }), MATERIAL_REFUSALS));
// "operation-unknown" means not recorded when asked — never proof that an earlier request will not still be recorded.
export const readOperation = async (endpoint: string, code: string, operationId: string, store: MaterialStore = "scripts") => opResult(await call(endpoint, `${STORE_PATHS[store].ops}/${encodeURIComponent(operationId)}`, { method: "GET", headers: auth(code) }, null));

// ---- rendered film videos (scripts/lib/film-output.mjs): MP4 + provenance in <workspace>/films/<id>/output/ -------

export type FilmVideoAudio = { readonly hasNarration: boolean; readonly hasMusicTrack: boolean; readonly hasProceduralSound: boolean; readonly sampleRate: 48000; readonly channels: 2 };
export type FilmVideoOutputSummary = {
  readonly outputNumber: number;
  readonly fileName: string;
  readonly byteLength: number;
  readonly sha256: string;
  readonly createdAt: string;
  readonly shotPlanRevision: number;
  readonly scriptRevision: number | null;
  readonly aspectRatio: "16:9" | "9:16";
  readonly durationSeconds: number;
  readonly shotCount: number;
  readonly audio: FilmVideoAudio;
  readonly captionsBurnedIn: boolean;
};
export type FilmVideoOutputRequest = Omit<FilmVideoOutputSummary, "outputNumber" | "fileName" | "byteLength" | "createdAt"> & { readonly mp4Base64: string; readonly shotPlanId: string };

function outputOf(v: unknown): FilmVideoOutputSummary | null {
  if (!isObject(v) || typeof v.outputNumber !== "number" || typeof v.fileName !== "string" || typeof v.byteLength !== "number" || typeof v.sha256 !== "string" || typeof v.createdAt !== "string") return null;
  if (typeof v.shotPlanRevision !== "number" || !(v.scriptRevision === null || typeof v.scriptRevision === "number") || !oneOf(["16:9", "9:16"] as const, v.aspectRatio)) return null;
  if (typeof v.durationSeconds !== "number" || typeof v.shotCount !== "number" || typeof v.captionsBurnedIn !== "boolean" || !isObject(v.audio)) return null;
  const a = v.audio;
  return {
    outputNumber: v.outputNumber, fileName: v.fileName, byteLength: v.byteLength, sha256: v.sha256, createdAt: v.createdAt, shotPlanRevision: v.shotPlanRevision, scriptRevision: v.scriptRevision, aspectRatio: v.aspectRatio, durationSeconds: v.durationSeconds, shotCount: v.shotCount, captionsBurnedIn: v.captionsBurnedIn,
    audio: { hasNarration: a.hasNarration === true, hasMusicTrack: a.hasMusicTrack === true, hasProceduralSound: a.hasProceduralSound === true, sampleRate: 48000, channels: 2 },
  };
}
const outputsPath = (filmId: string) => `/v1/films/${encodeURIComponent(filmId)}/outputs`;
// Refusals that mean nothing was saved.
const OUTPUT_REFUSALS = new Set(["bad-request", "too-large", "unsupported-media", "video-invalid", "checksum-mismatch", "plan-unknown", "script-mismatch", "outputs-corrupt", "store-unavailable", "film-not-found", "not-found"]);

export async function readFilmOutputs(endpoint: string, code: string, filmId: string): Promise<Result<readonly FilmVideoOutputSummary[]>> {
  const r = await call(endpoint, outputsPath(filmId), { method: "GET", headers: auth(code) }, null);
  if (r.kind !== "ok") return r;
  if (!Array.isArray(r.value.outputs)) return { kind: "not-companion" };
  const list = r.value.outputs.map(outputOf);
  return list.every((o) => o) ? { kind: "ok", value: list as FilmVideoOutputSummary[] } : { kind: "not-companion" };
}
// Never retried here: a lost answer is "unknown" (it may have been saved); reading the list again tells.
export async function saveFilmOutput(endpoint: string, code: string, filmId: string, body: FilmVideoOutputRequest): Promise<Result<FilmVideoOutputSummary>> {
  const r = await call(endpoint, outputsPath(filmId), json(code, body), OUTPUT_REFUSALS);
  if (r.kind !== "ok") return r;
  const o = outputOf(r.value.output);
  return o ? { kind: "ok", value: o } : { kind: "unknown" };
}
// The saved MP4 itself (binary, so not through `call`).
export async function readFilmOutputFile(endpoint: string, code: string, filmId: string, outputNumber: number): Promise<Result<Blob>> {
  let res: Response;
  try {
    res = await fetch(`${endpoint}${outputsPath(filmId)}/${outputNumber}/file`, { headers: auth(code), cache: "no-store", credentials: "omit", redirect: "error" });
  } catch {
    return { kind: "unavailable" };
  }
  if (res.status === 401) return { kind: "refused" };
  if (!res.ok || res.headers.get("content-type") !== "video/mp4") {
    const data: unknown = await res.json().catch(() => null);
    return isObject(data) && data.companion === COMPANION_NAME ? { kind: "error", category: typeof data.error === "string" ? data.error : "unknown", status: res.status } : { kind: "not-companion" };
  }
  return { kind: "ok", value: new Blob([await res.arrayBuffer()], { type: "video/mp4" }) };
}

// ---- video jobs (scripts/lib/film-jobs.mjs): an engine the operator turned on makes one MP4 from the film's brief,
// in the companion's job folder. The exact brief is previewed first; starting sends only the preview's id.
export type JobStyle = { readonly id: string; readonly name: string; readonly group: string; readonly line: string; readonly needs?: string; readonly unavailable?: string; readonly source?: "dyl"; readonly uses?: readonly string[]; readonly poster?: boolean; readonly link?: string };
export type JobEngine = { readonly id: string; readonly label: string; readonly runsOn: string; readonly styles: readonly JobStyle[]; readonly postersCommand?: string; readonly capabilities?: { readonly approval?: boolean; readonly inputs: readonly string[] } };
export function lemoProvider(engine: string): "claude" | "codex" | undefined {
  if (engine === "lemo-opuscar") return "claude";
  if (engine === "lemo-opuscar-codex") return "codex";
}
export type CastPin = { readonly key: string; readonly revision: number };
export type JobInputs = { readonly script?: string; readonly plan?: string; readonly resources?: readonly { readonly itemId: string; readonly revision: number; readonly sha256: string }[]; readonly cast?: readonly CastPin[] };
export type JobRequest = { readonly engine: string; readonly style: string; readonly seconds: number; readonly aspect: "16:9" | "9:16"; readonly language: ReplyLanguage; readonly notes: string; readonly inputs?: JobInputs; readonly stylePlan?: StylePlan };
export type JobPreview = { readonly contextId: string; readonly text: string; readonly engine: string; readonly runsOn: string; readonly files?: readonly { readonly name: string; readonly text: string }[] };
export type JobStatus = "awaiting-approval" | "running" | "done" | "failed" | "stopped" | "interrupted";
export type RenderHandoff = { readonly script: boolean; readonly plan: boolean; readonly materials: readonly { readonly title: string; readonly revision: number }[]; readonly cast?: readonly CastPin[] };
export type VideoJob = { readonly id: string; readonly filmId: string; readonly engine: string; readonly style: string; readonly styleName: string; readonly seconds: number; readonly aspect: string; readonly status: JobStatus; readonly outcome: string | null; readonly startedAt: string; readonly endedAt: string | null; readonly video: boolean; readonly poster: boolean; readonly log: readonly string[]; readonly handoff?: RenderHandoff | undefined; readonly castCandidates?: readonly string[] | undefined; readonly approval?: { readonly previewSha256: string } };
const JOB_REFUSALS = new Set(["bad-request", "too-large", "unsupported-media", "engine-unavailable", "style-unknown", "preview-unknown", "context-changed", "job-running", "film-not-found", "job-not-found", "material-unavailable", "cast-unavailable", "cast-changed", "b1-runtime-unavailable", "b1-format-unsupported", "b1-plan-invalid", "b1-assets-unavailable", "b1-audio-unavailable", "b1-preview-changed", "b1-review-rejected", "style-plan-invalid", "style-plan-unknown", "style-plan-mixed", "style-plan-planning-only", "style-plan-runtime", "style-plan-format", "style-plan-selection", "style-plan-timing", "style-plan-unsaved", "style-plan-rationale"]);
const CAST_KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
const jobsPath = (filmId: string, rest = "") => `/v1/films/${encodeURIComponent(filmId)}/jobs${rest}`;
const strs = (v: unknown, keys: readonly string[]) => isObject(v) && keys.every((k) => typeof v[k] === "string");
const jobOf = (v: unknown): VideoJob | null => {
  if (!strs(v, ["id", "filmId", "engine", "style", "styleName", "aspect", "status", "startedAt"]) || !isObject(v) || typeof v.seconds !== "number" || !Array.isArray(v.log)) return null;
  const handoff = v.handoff;
  const validHandoff = isObject(handoff) && typeof handoff.script === "boolean" && typeof handoff.plan === "boolean"
    && Array.isArray(handoff.materials) && handoff.materials.length <= 4
    && handoff.materials.every((item) => isObject(item) && typeof item.title === "string" && typeof item.revision === "number");
  const candidates = Array.isArray(v.castCandidates) && v.castCandidates.length <= 6 && v.castCandidates.every((k) => typeof k === "string" && CAST_KEY.test(k)) ? v.castCandidates as string[] : undefined;
  return { ...(v as unknown as VideoJob), handoff: validHandoff ? handoff as RenderHandoff : undefined, castCandidates: isRetiredEngine(v.engine) || isRetiredStyle(v.style) ? undefined : candidates,
    log: (v.log as unknown[]).filter((l): l is string => typeof l === "string"), video: v.video === true, poster: v.poster === true };
};
function engineList(r: Result<Record<string, unknown>>): Result<readonly JobEngine[]> {
  if (r.kind !== "ok") return r;
  if (!Array.isArray(r.value.engines) || !r.value.engines.every((e) => strs(e, ["id", "label", "runsOn"]) && isObject(e) && Array.isArray(e.styles) && e.styles.every((s) => strs(s, ["id", "name", "group", "line"])))) return { kind: "not-companion" };
  const engines = (r.value.engines as JobEngine[]).filter((engine) => !isRetiredEngine(engine.id)).map((engine) => ({
    ...engine, styles: engine.styles.filter((style) => !isRetiredStyle(style.id) && !hasRetiredRequirement(style)),
  })).filter((engine) => engine.styles.length > 0);
  return { kind: "ok", value: engines };
}
export async function readEngines(endpoint: string, code: string): Promise<Result<readonly JobEngine[]>> {
  return engineList(await call(endpoint, "/v1/engines", { method: "GET", headers: auth(code) }, null));
}
export async function enableCodexRendering(endpoint: string, code: string): Promise<Result<readonly JobEngine[]>> {
  const refusal = new Set(["bad-request", "engine-unavailable", "codex-missing", "codex-sign-in"]);
  const reply = engineList(await call(endpoint, "/v1/engines/lemo-opuscar-codex/enable", json(code, {}), refusal));
  return reply.kind === "unknown" ? readEngines(endpoint, code) : reply;
}
export async function previewJob(endpoint: string, code: string, filmId: string, request: JobRequest): Promise<Result<JobPreview>> {
  const r = await call(endpoint, jobsPath(filmId, "/preview"), json(code, request), JOB_REFUSALS);
  if (r.kind !== "ok") return r;
  const p = r.value.preview;
  if (!isObject(p) || !strs(p, ["contextId", "text", "engine", "runsOn"])) return { kind: "unknown" };
  if (p.files !== undefined && (!Array.isArray(p.files) || p.files.length > 4 || !p.files.every((file) => strs(file, ["name", "text"])))) return { kind: "unknown" };
  return { kind: "ok", value: p as JobPreview };
}
// Never retried: a lost answer comes back as "unknown" (the job may be running; read the list).
export async function startJob(endpoint: string, code: string, filmId: string, contextId: string): Promise<Result<VideoJob>> {
  const r = await call(endpoint, jobsPath(filmId), json(code, { contextId }), JOB_REFUSALS);
  if (r.kind !== "ok") return r;
  const j = jobOf(r.value.job);
  return j ? { kind: "ok", value: j } : { kind: "unknown" };
}
export async function readJobs(endpoint: string, code: string, filmId: string): Promise<Result<readonly VideoJob[]>> {
  const r = await call(endpoint, jobsPath(filmId), { method: "GET", headers: auth(code) }, null);
  if (r.kind !== "ok") return r;
  const list = Array.isArray(r.value.jobs) ? r.value.jobs.map(jobOf) : null;
  return list && list.every(Boolean) ? { kind: "ok", value: list as VideoJob[] } : { kind: "not-companion" };
}
export async function stopJob(endpoint: string, code: string, filmId: string, jobId: string): Promise<Result<VideoJob>> {
  const r = await call(endpoint, jobsPath(filmId, `/${encodeURIComponent(jobId)}/stop`), json(code, {}), JOB_REFUSALS);
  if (r.kind !== "ok") return r;
  const j = jobOf(r.value.job);
  return j ? { kind: "ok", value: j } : { kind: "unknown" };
}
export async function readB1Review(endpoint: string, code: string, filmId: string, jobId: string): Promise<Result<string>> {
  const r = await call(endpoint, jobsPath(filmId, `/${encodeURIComponent(jobId)}/review-template`), { method: "GET", headers: auth(code) }, null);
  if (r.kind !== "ok") return r;
  return isObject(r.value.review) ? { kind: "ok", value: JSON.stringify(r.value.review, null, 2) } : { kind: "not-companion" };
}
export async function approveB1Job(endpoint: string, code: string, filmId: string, jobId: string, body: { previewSha256: string; plan: string; review: unknown; note: string }): Promise<Result<VideoJob>> {
  const r = await call(endpoint, jobsPath(filmId, `/${encodeURIComponent(jobId)}/approve`), json(code, body), JOB_REFUSALS);
  if (r.kind !== "ok") return r;
  const job = jobOf(r.value.job);
  return job ? { kind: "ok", value: job } : { kind: "unknown" };
}

// A binary file from the companion (a job's video or poster, a style's poster).
async function readBinary(endpoint: string, code: string, path: string, type: string): Promise<Result<Blob>> {
  let res: Response;
  try {
    res = await fetch(`${endpoint}${path}`, { headers: auth(code), cache: "no-store", credentials: "omit", redirect: "error" });
  } catch {
    return { kind: "unavailable" };
  }
  if (res.status === 401) return { kind: "refused" };
  if (!res.ok || res.headers.get("content-type") !== type) {
    const data: unknown = await res.json().catch(() => null);
    return isObject(data) && data.companion === COMPANION_NAME ? { kind: "error", category: typeof data.error === "string" ? data.error : "unknown", status: res.status } : { kind: "not-companion" };
  }
  return { kind: "ok", value: new Blob([await res.arrayBuffer()], { type }) };
}
export const readJobFile = (endpoint: string, code: string, filmId: string, jobId: string, which: "video" | "poster" | "preview-video") =>
  readBinary(endpoint, code, jobsPath(filmId, `/${encodeURIComponent(jobId)}/${which}`), which === "poster" ? "image/jpeg" : "video/mp4");

export async function readJobPublishingKit(endpoint: string, code: string, filmId: string, jobId: string): Promise<Result<string | null>> {
  const r = await call(endpoint, jobsPath(filmId, `/${encodeURIComponent(jobId)}/publishing-kit`), { method: "GET", headers: auth(code) }, null);
  if (r.kind !== "ok") return r;
  const { text } = r.value;
  return text === null || (typeof text === "string" && text.length <= PUBLISH_KIT_MAX_BYTES)
    ? { kind: "ok", value: text } : { kind: "not-companion" };
}

export type TrendSource = "wikipedia" | "youtube";
export type StudioTrend = { readonly id: string; readonly title: string; readonly sensitive: boolean };
export type TrendList = { readonly source: TrendSource; readonly scope: string; readonly day: string | null; readonly items: readonly StudioTrend[] };

export async function readTrends(endpoint: string, code: string, source: TrendSource, scope: string): Promise<Result<TrendList>> {
  const r = await call(endpoint, `/v1/trends/${source}/${encodeURIComponent(scope)}`, { method: "GET", headers: auth(code) }, null);
  if (r.kind !== "ok") return r;
  const { trends } = r.value;
  if (!isObject(trends) || trends.source !== source || trends.scope !== scope
    || (trends.day !== null && (typeof trends.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(trends.day)))
    || !Array.isArray(trends.items) || trends.items.length > 8
    || !trends.items.every((item) => isObject(item) && typeof item.title === "string" && item.title.length <= 200
      && typeof item.id === "string" && item.id.length > 0 && item.id.length <= 300 && typeof item.sensitive === "boolean")) return { kind: "not-companion" };
  return { kind: "ok", value: trends as TrendList };
}

// ---- a film's cast (scripts/lib/film-cast.mjs): characters and sets a job designed, kept once the owner approves them
// so later episodes reuse them. Episodes share their parent film's cast.
export type CastRevision = { readonly reusable?: false; readonly revision: number; readonly sha256: string; readonly approvedAt: string; readonly source: { readonly jobId: string; readonly engine: string; readonly style: string } };
export type CastMember = { readonly key: string; readonly revisions: readonly CastRevision[]; readonly design: string };
const castMemberOf = (v: unknown): CastMember | null =>
  isObject(v) && typeof v.key === "string" && CAST_KEY.test(v.key) && typeof v.design === "string" && Array.isArray(v.revisions) && v.revisions.length > 0
  && v.revisions.every((r) => isObject(r) && typeof r.revision === "number" && typeof r.sha256 === "string" && typeof r.approvedAt === "string" && isObject(r.source))
    ? (v as unknown as CastMember) : null;
export async function readCast(endpoint: string, code: string, filmId: string): Promise<Result<readonly CastMember[]>> {
  const r = await call(endpoint, `/v1/films/${encodeURIComponent(filmId)}/cast`, { method: "GET", headers: auth(code) }, null);
  if (r.kind !== "ok") return r;
  const list = Array.isArray(r.value.cast) ? r.value.cast.map(castMemberOf) : null;
  return list && list.every(Boolean) ? { kind: "ok", value: list as CastMember[] } : { kind: "not-companion" };
}
// Never retried: a lost answer is "unknown" (it may have been kept); reading the cast again tells.
export async function approveCast(endpoint: string, code: string, filmId: string, jobId: string, key: string): Promise<Result<{ readonly key: string; readonly revision: number }>> {
  const r = await call(endpoint, jobsPath(filmId, `/${encodeURIComponent(jobId)}/cast/${encodeURIComponent(key)}/approve`), json(code, {}), JOB_REFUSALS);
  if (r.kind !== "ok") return r;
  const m = r.value.member;
  return isObject(m) && m.key === key && typeof m.revision === "number" ? { kind: "ok", value: { key, revision: m.revision } } : { kind: "unknown" };
}
export const readCastSheet = (endpoint: string, code: string, filmId: string, key: string, revision: number) =>
  readBinary(endpoint, code, `/v1/films/${encodeURIComponent(filmId)}/cast/${encodeURIComponent(key)}/${revision}/sheet`, "image/jpeg");
export const readCandidateSheet = (endpoint: string, code: string, filmId: string, jobId: string, key: string) =>
  readBinary(endpoint, code, jobsPath(filmId, `/${encodeURIComponent(jobId)}/cast/${encodeURIComponent(key)}/sheet`), "image/jpeg");
export const readStylePoster = (endpoint: string, code: string, engine: string, style: string) =>
  readBinary(endpoint, code, `/v1/engines/${encodeURIComponent(engine)}/styles/${encodeURIComponent(style)}/poster`, "image/jpeg");

// ---- production settings drafts (scripts/lib/production-drafts.mjs): the Preview's editing values and attachment
// slots for one exact plan revision and selected script revision; never media bytes.

export type DraftPin = { readonly materialId: string; readonly revision: number; readonly sha256: string };
export type DraftIdentity = { readonly workspaceId: string; readonly filmId: string; readonly plan: DraftPin; readonly script: DraftPin | null; readonly planSourceScript: DraftPin | null; readonly shotCount: number };
export type SavedDraft = { readonly revision: number; readonly sha256: string; readonly savedAt: string; readonly draft: ProductionDraft };
export type DraftState = { readonly state: "absent" | "ok" | "foreign" | "unsupported" | "corrupt"; readonly writable: boolean; readonly identity: DraftIdentity; readonly saved: SavedDraft | null; readonly operations: readonly { readonly operationId: string; readonly revision: number }[]; readonly others: number };
export type DraftSaved = { readonly operationId: string; readonly revision: number; readonly current: number; readonly savedAt: string; readonly replayed: boolean };
// Built from ids and revision numbers only; the companion makes the file path.
export const draftPath = (filmId: string, plan: DraftPin, script: DraftPin | null) =>
  `/v1/films/${encodeURIComponent(filmId)}/production-drafts/${encodeURIComponent(plan.materialId)}/${plan.revision}/${script ? `${encodeURIComponent(script.materialId)}/${script.revision}` : "none/0"}`;
// Refusals that mean nothing was saved; anything else after sending (durability-unknown, a lost answer) is "unknown".
const DRAFT_REFUSALS = new Set(["bad-request", "too-large", "unsupported-media", "draft-invalid", "draft-too-large", "identity-mismatch", "stale", "operation-conflict", "read-only", "draft-foreign", "draft-unsupported", "draft-corrupt", "write-failed", "plan-changed", "script-changed", "plan-unknown", "plan-unavailable", "script-unknown", "script-unavailable", "film-not-found", "store-unavailable", "not-found"]);
const STATES = ["absent", "ok", "foreign", "unsupported", "corrupt"];
const pinOf = (v: unknown): DraftPin | null => (isObject(v) && typeof v.materialId === "string" && Number.isInteger(v.revision) && typeof v.sha256 === "string" ? { materialId: v.materialId, revision: v.revision as number, sha256: v.sha256 } : null);

export async function readProductionDraft(endpoint: string, code: string, path: string): Promise<Result<DraftState>> {
  const r = await call(endpoint, path, { method: "GET", headers: auth(code) }, null);
  if (r.kind !== "ok") return r;
  const d = r.value.draft;
  if (!isObject(d) || !STATES.includes(d.state as string) || !isObject(d.identity) || !Array.isArray(d.operations)) return { kind: "not-companion" };
  const id = d.identity, plan = pinOf(id.plan);
  if (typeof id.workspaceId !== "string" || typeof id.filmId !== "string" || !plan || !Number.isInteger(id.shotCount)) return { kind: "not-companion" };
  const s = d.saved;
  const saved = isObject(s) && Number.isInteger(s.revision) && typeof s.sha256 === "string" && typeof s.savedAt === "string" && isObject(s.draft) ? { revision: s.revision as number, sha256: s.sha256, savedAt: s.savedAt, draft: s.draft as ProductionDraft } : null;
  if ((d.state === "ok") !== !!saved) return { kind: "not-companion" };
  return {
    kind: "ok",
    value: {
      state: d.state as DraftState["state"],
      writable: d.writable === true,
      identity: { workspaceId: id.workspaceId, filmId: id.filmId, plan, script: pinOf(id.script), planSourceScript: pinOf(id.planSourceScript), shotCount: id.shotCount as number },
      saved,
      operations: d.operations.flatMap((o) => (isObject(o) && typeof o.operationId === "string" && Number.isInteger(o.revision) ? [{ operationId: o.operationId, revision: o.revision as number }] : [])),
      others: Number.isInteger(d.others) ? (d.others as number) : 0,
    },
  };
}
// `body` is the exact JSON text; a resend after a lost answer sends the same bytes again.
export async function saveProductionDraft(endpoint: string, code: string, path: string, body: string): Promise<Result<DraftSaved>> {
  const r = await call(endpoint, path, { method: "POST", headers: { ...auth(code), "content-type": "application/json" }, body }, DRAFT_REFUSALS);
  if (r.kind !== "ok") return r;
  const v = r.value.saved;
  if (!isObject(v) || typeof v.operationId !== "string" || !Number.isInteger(v.revision) || !Number.isInteger(v.current) || typeof v.savedAt !== "string") return { kind: "unknown" };
  return { kind: "ok", value: { operationId: v.operationId, revision: v.revision as number, current: v.current as number, savedAt: v.savedAt, replayed: v.replayed === true } };
}

// ---- film resources (scripts/lib/film-resources.mjs): the workspace's approved rig resources and scenes, and the
// scene each shot of a film uses. Content comes back as plain data; rig-render.ts validates it before drawing.

export type ResourceKind = "character" | "setting" | "prop" | "scene";
export type ResourcePin = { readonly role: string; readonly itemId: string; readonly revision: number; readonly sha256: string };
// kit-import/upload for approved resources and kit scenes; chat-reply only for a scene accepted from a scene-data turn
export type ResourceSource = { readonly kind: "kit-import" | "upload" | "chat-reply"; readonly kit?: string };
export type ResourceRevision = { readonly n: number; readonly sha256: string; readonly bytes: number; readonly createdAt: string; readonly available: boolean; readonly source: ResourceSource; readonly pins: readonly ResourcePin[]; readonly rig: string | null };
export type ResourceItem = { readonly id: string; readonly kind: ResourceKind; readonly key: string; readonly title: string; readonly revisions: readonly ResourceRevision[] };
export type TextPin = { readonly materialId: string; readonly revision: number; readonly sha256: string };
export type SceneBinding = { readonly itemId: string; readonly revision: number; readonly sha256: string; readonly plan: TextPin; readonly script: TextPin; readonly operationId: string };
// The drawn default chosen explicitly (or restored by Undo): a recorded choice with its own operation identity.
export type DefaultChoice = { readonly default: true; readonly plan: TextPin; readonly operationId: string };
export type ShotBinding = SceneBinding | DefaultChoice;
export const isSceneBinding = (b: ShotBinding | null | undefined): b is SceneBinding => !!b && !("default" in b);
export type ResourceLibrary = { readonly state: "ok" | "foreign" | "unsupported" | "corrupt"; readonly writable: boolean; readonly items: readonly ResourceItem[]; readonly bindings: Readonly<Record<string, Readonly<Record<string, ShotBinding>>>>; readonly recentScene: Readonly<Record<string, string>> };
export type KitEntry = { readonly kind: ResourceKind; readonly key: string; readonly title: string; readonly sha256: string; readonly bytes: number; readonly effect: "created" | "revised" | "unchanged"; readonly revision: number };
export type KitPreview = { readonly candidateId: string; readonly title: string; readonly source: ResourceSource; readonly kit: { readonly resources: readonly unknown[]; readonly scenes: readonly unknown[] }; readonly entries: readonly KitEntry[] };
export type ResourceOperation = { readonly operationId: string; readonly kind: "publish" | "bind" | "undo" | "accept"; readonly replayed: boolean; readonly outcome: { readonly shotNumber?: number; readonly from?: ShotBinding | null; readonly to?: ShotBinding | null } };

const KINDS = ["character", "setting", "prop", "scene"] as const;
const str = (v: unknown): v is string => typeof v === "string";
const int = (v: unknown): v is number => Number.isInteger(v);
const textPin = (v: unknown): TextPin | null => (isObject(v) && str(v.materialId) && int(v.revision) && str(v.sha256) ? { materialId: v.materialId, revision: v.revision, sha256: v.sha256 } : null);
const bindingOf = (v: unknown): ShotBinding | null | undefined => {
  if (v === null) return null;
  if (isObject(v) && v.default === true) {
    const plan = textPin(v.plan);
    return plan && str(v.operationId) ? { default: true, plan, operationId: v.operationId } : undefined;
  }
  if (!isObject(v) || !str(v.itemId) || !int(v.revision) || !str(v.sha256) || !str(v.operationId)) return undefined;
  const plan = textPin(v.plan), script = textPin(v.script);
  return plan && script ? { itemId: v.itemId, revision: v.revision, sha256: v.sha256, plan, script, operationId: v.operationId } : undefined;
};
function libraryOf(v: unknown): ResourceLibrary | null {
  if (!isObject(v) || !oneOf(["ok", "foreign", "unsupported", "corrupt"] as const, v.state) || typeof v.writable !== "boolean" || !Array.isArray(v.items) || !isObject(v.bindings)) return null;
  const items: ResourceItem[] = [];
  for (const it of v.items) {
    if (!isObject(it) || !str(it.id) || !oneOf(KINDS, it.kind) || !str(it.key) || !str(it.title) || !Array.isArray(it.revisions)) return null;
    const revisions: ResourceRevision[] = [];
    for (const r of it.revisions) {
      if (!isObject(r) || !int(r.n) || !str(r.sha256) || !int(r.bytes) || !str(r.createdAt) || typeof r.available !== "boolean" || !isObject(r.source) || !oneOf(["kit-import", "upload", "chat-reply"] as const, r.source.kind) || (r.source.kind === "chat-reply" && it.kind !== "scene") || !Array.isArray(r.pins)) return null;
      const pins = r.pins.filter((p): p is ResourcePin => isObject(p) && str(p.role) && str(p.itemId) && int(p.revision) && str(p.sha256));
      if (pins.length !== r.pins.length) return null;
      revisions.push({ n: r.n, sha256: r.sha256, bytes: r.bytes, createdAt: r.createdAt, available: r.available, source: { kind: r.source.kind, ...(str(r.source.kit) ? { kit: r.source.kit } : {}) }, pins, rig: str(r.rig) ? r.rig : null });
    }
    items.push({ id: it.id, kind: it.kind, key: it.key, title: it.title, revisions });
  }
  const bindings: Record<string, Record<string, ShotBinding>> = {};
  for (const [film, shots] of Object.entries(v.bindings)) {
    if (!isObject(shots)) return null;
    bindings[film] = {};
    for (const [n, b] of Object.entries(shots)) {
      const x = bindingOf(b);
      if (!x) return null;
      bindings[film][n] = x;
    }
  }
  // the operation of each film's most recently recorded scene binding (absent from an older companion: none)
  const recentScene = isObject(v.recentScene) ? Object.fromEntries(Object.entries(v.recentScene).filter((e): e is [string, string] => str(e[1]))) : {};
  return { state: v.state, writable: v.writable, items, bindings, recentScene };
}
function resourceOpOf(v: unknown): ResourceOperation | null {
  if (!isObject(v) || !str(v.operationId) || !oneOf(["publish", "bind", "undo", "accept"] as const, v.kind) || typeof v.replayed !== "boolean" || !isObject(v.outcome)) return null;
  const o = v.outcome;
  if (v.kind === "publish") return { operationId: v.operationId, kind: v.kind, replayed: v.replayed, outcome: {} };
  const from = bindingOf(o.from), to = bindingOf(o.to);
  if (from === undefined || to === undefined || !int(o.shotNumber)) return null;
  return { operationId: v.operationId, kind: v.kind, replayed: v.replayed, outcome: { shotNumber: o.shotNumber, from, to } };
}
// Refusals that mean nothing was recorded; anything else after a send (lost answer, durability-unknown) is "unknown".
const RESOURCE_REFUSALS = new Set(["bad-request", "too-large", "unsupported-media", "stale", "operation-conflict", "undo-conflict", "read-only", "store-foreign", "store-unsupported", "store-corrupt", "store-unavailable", "ledger-full", "write-failed", "candidate-unknown", "revision-unavailable", "film-not-found", "not-found", "kit-invalid", "key-conflict", "pin-unavailable", "plan-changed", "plan-unavailable", "script-unavailable", "script-changed", "plan-not-selected", "plan-without-script", "scene-invalid", "source-unavailable", "shot-not-in-plan"]);
const resourceOp = (r: Result<Record<string, unknown>>): Result<ResourceOperation> => {
  if (r.kind !== "ok") return r;
  const op = resourceOpOf(r.value.operation);
  return op ? { kind: "ok", value: op } : { kind: "unknown" };
};

export async function readResources(endpoint: string, code: string): Promise<Result<ResourceLibrary>> {
  const r = await call(endpoint, "/v1/film-resources", { method: "GET", headers: auth(code) }, null);
  if (r.kind !== "ok") return r;
  const l = libraryOf(r.value.resources);
  return l ? { kind: "ok", value: l } : { kind: "not-companion" };
}
export async function readResourceContent(endpoint: string, code: string, itemId: string, n: number): Promise<Result<unknown>> {
  const r = await call(endpoint, `/v1/film-resources/${encodeURIComponent(itemId)}/revisions/${n}`, { method: "GET", headers: auth(code) }, null);
  if (r.kind !== "ok") return r;
  return isObject(r.value.content) ? { kind: "ok", value: r.value.content } : { kind: "not-companion" };
}
function kitPreviewOf(v: unknown): KitPreview | null {
  if (!isObject(v) || !str(v.candidateId) || !str(v.title) || !isObject(v.source) || !oneOf(["kit-import", "upload"] as const, v.source.kind) || !isObject(v.kit) || !Array.isArray(v.kit.resources) || !Array.isArray(v.kit.scenes) || !Array.isArray(v.entries)) return null;
  const entries = v.entries.filter((e): e is KitEntry => isObject(e) && oneOf(KINDS, e.kind) && str(e.key) && str(e.title) && str(e.sha256) && int(e.bytes) && oneOf(["created", "revised", "unchanged"] as const, e.effect) && int(e.revision));
  if (entries.length !== v.entries.length) return null;
  return { candidateId: v.candidateId, title: v.title, source: { kind: v.source.kind }, kit: { resources: v.kit.resources, scenes: v.kit.scenes }, entries };
}
// A preview writes nothing; a refusal comes back as an error with its category (and the first problems for a kit).
async function kitPreview(endpoint: string, code: string, path: string, body: unknown): Promise<Result<KitPreview>> {
  const r = await call(endpoint, path, json(code, body), null);
  if (r.kind !== "ok") return r;
  const p = kitPreviewOf(r.value.preview);
  return p ? { kind: "ok", value: p } : { kind: "not-companion" };
}
export const previewBuiltinKit = (endpoint: string, code: string) => kitPreview(endpoint, code, "/v1/film-resources/kit-preview", {});
export const previewKitUpload = (endpoint: string, code: string, kit: unknown) => kitPreview(endpoint, code, "/v1/film-resources/upload-preview", { kit });
// The same {candidateId, operationId} may be sent again after a lost answer; the companion replays its outcome.
export const approveKit = async (endpoint: string, code: string, candidateId: string, operationId: string) => resourceOp(await call(endpoint, "/v1/film-resources/commit", json(code, { candidateId, operationId }), RESOURCE_REFUSALS));
export const bindShotScene = async (endpoint: string, code: string, filmId: string, body: { readonly shotNumber: number; readonly scene: { readonly itemId: string; readonly revision: number } | null; readonly plan: TextPin; readonly expected: string | null; readonly operationId: string }) =>
  resourceOp(await call(endpoint, `/v1/films/${encodeURIComponent(filmId)}/shot-scenes`, json(code, body), RESOURCE_REFUSALS));
export const undoResourceOperation = async (endpoint: string, code: string, target: string, operationId: string) => resourceOp(await call(endpoint, `/v1/resource-operations/${encodeURIComponent(target)}/undo`, json(code, { operationId }), RESOURCE_REFUSALS));
export const readResourceOperation = async (endpoint: string, code: string, operationId: string) => resourceOp(await call(endpoint, `/v1/resource-operations/${encodeURIComponent(operationId)}`, { method: "GET", headers: auth(code) }, null));

// ---- scene candidates from a completed scene-data turn (docs/FILM_RESOURCES.md) -----------------------------------

export type SceneDiagnostics = { readonly frames: number; readonly durationSeconds: number; readonly contact: { readonly hand: string; readonly anchor: string; readonly from: number; readonly until: number; readonly maxGapPx: number } | null; readonly maxTargetMissPx: { readonly Front: number; readonly Back: number }; readonly handTravelPx: { readonly Front: number; readonly Back: number }; readonly jointsInViewFraction: number };
export type SceneCandidate = { readonly candidateId: string; readonly scene: Record<string, unknown>; readonly sha256: string; readonly bytes: number; readonly effect: "created" | "revised" | "unchanged"; readonly revision: number; readonly shotNumber: number; readonly current: ShotBinding | null; readonly pins: readonly ResourcePin[]; readonly diagnostics: SceneDiagnostics };
// Only ids go out: the companion looks the reply up in its own chat and checks it. A refusal names its problems.
export async function previewSceneCandidate(endpoint: string, code: string, chatId: string, turnIndex: number): Promise<Result<SceneCandidate>> {
  const r = await call(endpoint, `${chatPath(chatId, "turns")}/${turnIndex}/scene-preview`, json(code, {}), null);
  if (r.kind !== "ok") return r;
  const p = r.value.preview;
  if (!isObject(p) || !str(p.candidateId) || !isObject(p.scene) || !str(p.sha256) || !int(p.bytes) || !oneOf(["created", "revised", "unchanged"] as const, p.effect) || !int(p.revision) || !int(p.shotNumber) || !Array.isArray(p.pins) || !isObject(p.diagnostics)) return { kind: "not-companion" };
  const current = bindingOf(p.current);
  const pins = p.pins.filter((x): x is ResourcePin => isObject(x) && str(x.role) && str(x.itemId) && int(x.revision) && str(x.sha256));
  if (current === undefined || pins.length !== p.pins.length) return { kind: "not-companion" };
  return { kind: "ok", value: { candidateId: p.candidateId, scene: p.scene, sha256: p.sha256, bytes: p.bytes, effect: p.effect, revision: p.revision, shotNumber: p.shotNumber, current, pins, diagnostics: p.diagnostics as SceneDiagnostics } };
}
// The same {candidateId, operationId} may be sent again after a lost answer; the companion then replays its outcome.
export const acceptSceneCandidate = async (endpoint: string, code: string, candidateId: string, operationId: string) => resourceOp(await call(endpoint, "/v1/film-resources/scene-accept", json(code, { candidateId, operationId }), RESOURCE_REFUSALS));
