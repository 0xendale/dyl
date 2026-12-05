// The local film companion (docs/FILM_PROJECTS.md): a loopback HTTP service for ONE film workspace chosen on the
// operator's command line, so the web app can list, read and create films in it. Node built-ins only.
//
// Boundary, modelled on the assistant bridge: loopback only; the Host header must name the loopback port (DNS
// rebinding); the Origin must be an allowed Draw Your Life origin; every content route needs this process's random
// connection code in the Authorization header. The identity route carries no content and is not authentication.
// Limits: local software running as the same user can claim an allowed Origin and read the code from the terminal;
// this guards against web pages, not against the user's own processes.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createTrends, TrendsError } from "./studio-trends.mjs";
import { createServer } from "node:http";
import { ChatError } from "./codex-chat.mjs";
import { MaterialsError } from "./script-materials.mjs";
import { castRefs } from "./film-resources.mjs";
import { briefRevision, createFilm, editFilmBrief, episodePlan, FilmProjectError, filmSummary, inspectWorkspace, MAX_EPISODE_PLAN, readFilm, renameFilm } from "./film-project.mjs";
import { createOutputStore, MAX_OUTPUT_BODY_BYTES, OutputError } from "./film-output.mjs";
import { JobError } from "./film-jobs.mjs";
import { CastError } from "./film-cast.mjs";

export const COMPANION_NAME = "dyl-film-companion";
export const COMPANION_VERSION = 1;
export const MAX_BODY_BYTES = 256 * 1024;
export const DEFAULT_PORT = 47617;
export const DEFAULT_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHAT_ROUTE = /^\/v1\/chats\/([A-Za-z0-9_-]{24})(?:\/(preview|turns|stop|close))?$/;
const UUID_PART = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
// script materials (docs/SCRIPT_MATERIALS.md) and shot plans (docs/SHOT_PLANS.md): [store, route name, method, pattern].
// The same handlers serve both; each route is bound to exactly one store.
const MATERIAL_ROUTES = [
  ["scripts", "summary", "GET", /^\/v1\/script-materials$/],
  ["scripts", "revision", "GET", new RegExp(`^/v1/script-materials/${UUID_PART}/revisions/([1-9][0-9]{0,6})$`)],
  ["scripts", "import-preview", "POST", /^\/v1\/chats\/([A-Za-z0-9_-]{24})\/turns\/(0|[1-9][0-9]{0,3})\/import-preview$/],
  ["scripts", "commit", "POST", /^\/v1\/script-materials\/commit$/],
  ["scripts", "adopt", "POST", new RegExp(`^/v1/films/${UUID_PART}/script$`)],
  ["scripts", "undo", "POST", new RegExp(`^/v1/script-operations/${UUID_PART}/undo$`)],
  ["scripts", "operation", "GET", new RegExp(`^/v1/script-operations/${UUID_PART}$`)],
  ["plans", "summary", "GET", /^\/v1\/shot-plans$/],
  ["plans", "revision", "GET", new RegExp(`^/v1/shot-plans/${UUID_PART}/revisions/([1-9][0-9]{0,6})$`)],
  ["plans", "import-preview", "POST", /^\/v1\/chats\/([A-Za-z0-9_-]{24})\/turns\/(0|[1-9][0-9]{0,3})\/plan-preview$/],
  ["plans", "commit", "POST", /^\/v1\/shot-plans\/commit$/],
  ["plans", "manual", "POST", /^\/v1\/shot-plans\/manual$/],
  ["plans", "adopt", "POST", new RegExp(`^/v1/films/${UUID_PART}/shot-plan$`)],
  ["plans", "undo", "POST", new RegExp(`^/v1/shot-plan-operations/${UUID_PART}/undo$`)],
  ["plans", "operation", "GET", new RegExp(`^/v1/shot-plan-operations/${UUID_PART}$`)],
];
// the film-resources store (docs/FILM_RESOURCES.md): [route name, method, pattern]
const RESOURCE_ROUTES = [
  ["summary", "GET", /^\/v1\/film-resources$/],
  ["revision", "GET", new RegExp(`^/v1/film-resources/${UUID_PART}/revisions/([1-9][0-9]{0,6})$`)],
  ["kit-preview", "POST", /^\/v1\/film-resources\/kit-preview$/],
  ["upload-preview", "POST", /^\/v1\/film-resources\/upload-preview$/],
  ["commit", "POST", /^\/v1\/film-resources\/commit$/],
  ["scene-preview", "POST", /^\/v1\/chats\/([A-Za-z0-9_-]{24})\/turns\/(0|[1-9][0-9]{0,3})\/scene-preview$/],
  ["scene-accept", "POST", /^\/v1\/film-resources\/scene-accept$/],
  ["bind", "POST", new RegExp(`^/v1/films/${UUID_PART}/shot-scenes$`)],
  ["undo", "POST", new RegExp(`^/v1/resource-operations/${UUID_PART}/undo$`)],
  ["operation", "GET", new RegExp(`^/v1/resource-operations/${UUID_PART}$`)],
];
// The script-store wording of shared categories does not fit resources.
const RESOURCE_MESSAGES = {
  "read-only": "Film resources are read-only here: another companion may hold the writer lock.",
  "store-foreign": "The film-resources folder holds files this app did not make; nothing is changed.",
  "store-unsupported": "The film resources were written by a newer or different version; nothing is changed.",
  "store-corrupt": "The film resources cannot be read safely; nothing is changed. Run `pnpm film materials-inspect <workspace> --store film-resources`.",
  "store-unavailable": "The film resources cannot be used right now.",
  "ledger-full": "The film-resources ledger is full; nothing more can be recorded.",
  "write-failed": "Saving failed before it was published; the approved library is unchanged.",
  stale: "The library or the shot's scene changed since you looked. Look again before saving.",
  "undo-conflict": "The shot's scene changed after that operation, so it was not undone.",
  "revision-unavailable": "That revision's content is missing or changed on disk.",
  "candidate-unknown": "That kit preview is no longer held by the companion. Preview it again.",
  "kit-invalid": "The kit is not in the supported rig format, or its art or motion is outside the allowed limits; nothing is changed.",
  "kit-unavailable": "The built-in kit file cannot be read.",
  "key-conflict": "A library item with that key is a different kind of resource.",
  "pin-unavailable": "A resource this scene needs is not available in the library.",
  "plan-changed": "The film no longer uses that shot plan revision. Look again before choosing a scene.",
  "plan-unavailable": "The film's shot plan revision cannot be read safely.",
  "script-unavailable": "The script the shot plan was made from cannot be read safely, so no scene is chosen.",
  "script-changed": "The film's script selection changed since that turn. Ask again in a new chat.",
  "plan-not-selected": "This film uses no shot plan yet. Choose one on the Shot plan tab.",
  "plan-without-script": "This shot plan was written by hand and names no script, so scene work that needs the plan's script is not offered for it.",
  "shot-not-in-plan": "The film's shot plan has no such shot.",
  "scene-context-required": "A scene-data turn needs the shot's context from the companion.",
  "scene-invalid": "The reply is not a scene the paper rig supports, or its motion fails the checks; nothing is changed.",
  "scene-unsupported": "The assistant says the reviewed kit cannot show this shot; nothing is changed.",
  "source-unavailable": "Only a completed scene-data reply of the current chat can be previewed as a scene.",
};
// rendered videos of a film (scripts/lib/film-output.mjs): list, save, and read one file back
const OUTPUT_ROUTE = new RegExp(`^/v1/films/${UUID_PART}/outputs(?:/([1-9][0-9]{0,6})/file)?$`);
const EPISODE_PLAN_ROUTE = new RegExp(`^/v1/films/${UUID_PART}/episode-plan$`);
const FILM_TITLE_ROUTE = new RegExp(`^/v1/films/${UUID_PART}/title$`);
// a film's production settings draft for one exact plan revision and selected script revision (production-drafts.mjs)
// video jobs (docs/FILM_PROJECTS.md, "Video jobs"): the list or start, a preview, one job, its stop, its files
const POSTER_ROUTE = /^\/v1\/engines\/([a-z][a-z-]{0,39})\/styles\/([a-z0-9][a-z0-9-]{0,63})\/poster$/;
const CAST_KEY = "([a-z0-9][a-z0-9-]{0,39})";
const JOB_CAST_ROUTE = new RegExp(`^/v1/films/${UUID_PART}/jobs/${UUID_PART}/cast/${CAST_KEY}/(sheet|approve)$`);
const CAST_ROUTE = new RegExp(`^/v1/films/${UUID_PART}/cast(?:/${CAST_KEY}/([1-9][0-9]{0,5})/sheet)?$`);
const JOB_ROUTE = new RegExp(`^/v1/films/${UUID_PART}/jobs(?:/(preview)|/${UUID_PART}(?:/(stop|video|poster|publishing-kit|preview-video|review-template|approve))?)?$`);
const DRAFT_ROUTE = new RegExp(`^/v1/films/${UUID_PART}/production-drafts/${UUID_PART}/([1-9][0-9]{0,6})/(?:${UUID_PART}/([1-9][0-9]{0,6})|none/0)$`);
const DRAFT_MESSAGES = {
  "read-only": "Production settings are read-only here: another companion holds the shot-plans writer lock.",
  "draft-foreign": "The saved settings file for this plan and script is not one this app wrote (or is a link); nothing is changed.",
  "draft-unsupported": "The saved settings were written by a newer or different version; nothing is changed.",
  "draft-corrupt": "The saved settings cannot be read safely; nothing is changed.",
  "draft-invalid": "These settings are outside the supported values; nothing was saved.",
  "draft-too-large": "These settings are too large to save; nothing was saved.",
  "identity-mismatch": "The plan or script these settings were edited for is not the one the companion has; nothing was saved.",
  stale: "Different settings were saved for this plan and script since you looked; nothing was saved.",
  "plan-changed": "The film no longer uses that shot plan revision; nothing was saved.",
  "script-changed": "The film's selected script changed; nothing was saved.",
  "plan-unknown": "That shot plan revision is not in this workspace.",
  "script-unknown": "That script revision is not in this workspace.",
  "write-failed": "Saving failed before it was published; the saved settings are unchanged.",
};
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789AB"; // 32 symbols without look-alikes (0/O, 1/l/I)

// 20 symbols × 5 bits = 100 bits, shown as four groups of five.
export function newConnectionCode() {
  const bytes = randomBytes(20);
  const chars = [...bytes].map((b) => ALPHABET[b & 31]);
  return [0, 5, 10, 15].map((i) => chars.slice(i, i + 5).join("")).join("-");
}

// An allowed web origin: http or https on a loopback host, with nothing but scheme, host and port.
export function validOrigin(value) {
  try {
    const u = new URL(value);
    return (u.protocol === "http:" || u.protocol === "https:") && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) && u.origin === value;
  } catch {
    return false;
  }
}

const JOB_MESSAGES = {
  "style-plan-invalid": "The stored style plan is invalid.",
  "style-plan-unknown": "A saved style ID is missing from the current catalog.",
  "style-plan-timing": "Styled sections do not cover the requested render duration.",
  "style-plan-rationale": "A style rationale or shared continuity is missing.",
  "style-plan-mixed": "Mixed-style rendering is unsupported. The saved mixed plan is kept.",
  "style-plan-planning-only": "The saved main style has no local renderer.",
  "style-plan-runtime": "The saved main style's runtime is unavailable.",
  "style-plan-format": "The saved main style does not support this render format.",
  "style-plan-selection": "Select an engine and style that match the saved main style.",
  "style-plan-unsaved": "Save the episode's style decisions before rendering.",

  "b1-runtime-unavailable": "The pinned Kaomei B1 runtime or media tools are missing or changed.",
  "b1-format-unsupported": "Kaomei B1 takes English portrait jobs up to 60 seconds.",
  "b1-plan-invalid": "Enter a valid B1 production plan with timed captions and image layers.",
  "b1-assets-unavailable": "Check the episode's local b1-input folder for the specified PNG and JPEG files.",
  "b1-audio-unavailable": "Local narration and room-tone WAV files are required.",
  "b1-preview-changed": "The plan, assets, runtime or encoded preview changed. Prepare a new preview.",
  "b1-review-rejected": "The upstream visual review is missing or did not pass.",

  "codex-missing": "Install the Codex CLI and make it available to the companion.",
  "codex-sign-in": "Sign in to the Codex CLI and try again.",
  "material-unavailable": "A selected material revision is not available.",
  "engine-unavailable": "That engine is not turned on in this companion.",
  "style-unknown": "That style is not offered by the engine.",
  "preview-unknown": "That preview is no longer held by the companion. Preview again.",
  "context-changed": "The film brief or selected materials changed since the preview. Review again before starting.",
  "job-running": "A video job is already running. Wait for it or stop it first.",
  "job-not-found": "No such video job for this film.",
  "job-corrupt": "That job's record cannot be read safely.",
  "output-unavailable": "That job has no finished file of that kind.",
  "film-not-found": "No such film in this workspace.",
  "cast-unavailable": "That cast member is not available.",
  "cast-changed": "The film's cast changed at the same time. Read it again.",
  "cast-not-found": "No such cast member in this film.",
};
const MESSAGES = {
  host: "Unexpected Host header.",
  origin: "This origin is not an allowed Draw Your Life app.",
  "not-found": "Not found.",
  method: "Method not allowed.",
  unauthorized: "The connection code is missing or wrong.",
  "unsupported-media": "Send JSON.",
  "too-large": "The request is too large.",
  "bad-request": "The request is not valid.",
  "workspace-invalid": "The film workspace is not valid. Run `pnpm film inspect <workspace>` on this computer to see why.",
  "film-not-found": "That film is not in this workspace.",
  "film-unreadable": "That film's brief cannot be read as text.",
  "create-failed": "The film could not be created; nothing was published.",
  internal: "The companion could not answer.",
  "chat-unavailable": "Film chat is off: no signed-in Antigravity (agy) or Claude Code (claude) was found, and no --codex-home <home> was given.",
  "invalid-chat-provider": "That chat provider is not active in this companion.",
  "chat-not-found": "That chat has ended or belongs to an earlier start of the companion.",
  "chat-ended": "This chat has ended. Start a new one.",
  "chat-full": "This chat has reached its turn limit. Start a new one.",
  busy: "The assistant is still answering the previous message.",
  "context-changed": "The message or reply language changed after the preview. Preview again before sending.",
  "brief-changed": "The film's brief changed since this chat started. Start a new chat to share the current brief.",
  "script-not-selected": "This film has no script selected. Choose one for the film, or start the chat with the brief only.",
  "script-unavailable": "The film's selected script cannot be read safely. Start the chat with the brief only, or check the script materials.",
  "plan-not-selected": "This film uses no shot plan yet. Choose one on the Shot plan tab.",
  "plan-without-script": "This shot plan was written by hand and names no script, so scene work that needs the plan's script is not offered for it.",
  "shot-not-in-plan": "The film's shot plan has no such shot.",
  "scene-context-required": "A scene-data turn needs the shot's context from the companion.",
  "cast-invalid": "A chosen cast entry is not an approved resource revision of that role (character, setting, sheet or arm). Choose the cast again.",
  "pin-unavailable": "A chosen cast revision is missing or changed on disk. Choose another revision or restore it.",
  "revision-unavailable": "A chosen cast revision is missing or changed on disk. Choose another revision or restore it.",
  "plan-unavailable": "The film's shot plan revision cannot be read safely.",
  "script-required": "Planning shots needs a chat that shares the film's selected script. Start a new chat with the script included.",
  "script-changed": "The film's selected script changed or is no longer available since this chat started. End this chat and start a new one.",
  "source-unavailable": "Only a completed reply of the current chat can be imported.",
  "text-invalid": "This reply cannot be stored as script text (blank or too large).",
  "upgrade-required": "Saving the first hand-written shot plan upgrades this workspace's shot plans; earlier app and companion versions then cannot open any saved shot plan until they are updated. Agree to the upgrade explicitly, then save again.",
  "candidate-unknown": "That preview is no longer held by the companion. Preview again.",
  stale: "The material or the film's script changed since the preview. Look again before saving.",
  "operation-conflict": "That operation id was already used for a different request.",
  "operation-unknown": "No operation with that id was recorded when asked.",
  "undo-conflict": "The film's script changed after that operation, so it was not undone.",
  "read-only": "Script materials are read-only here: another companion may hold the writer lock.",
  "store-foreign": "The script-materials folder holds files this app did not make; nothing is changed.",
  "store-unsupported": "The script materials were written by a newer or different version; nothing is changed.",
  "store-corrupt": "The script materials cannot be read safely; nothing is changed. Run `pnpm film materials-inspect <workspace>`.",
  "store-unavailable": "The script materials cannot be used right now.",
  "revision-unavailable": "That revision's text is missing or changed on disk.",
  "ledger-full": "The script materials ledger is full; nothing more can be recorded.",
  "write-failed": "Saving failed before it was published; the accepted materials are unchanged.",
  "durability-unknown": "The change was published but the disk did not confirm it. Check the operation before doing anything else.",
  "video-invalid": "That is not an MP4 file.",
  "checksum-mismatch": "The video's bytes do not match its SHA-256.",
  "plan-unknown": "That shot plan revision is not in this workspace.",
  "script-mismatch": "That script revision is not the one the shot plan was made from.",
  "outputs-corrupt": "The film's output index cannot be read safely; nothing is changed.",
  "output-not-found": "That output is not listed for this film.",
  "output-unavailable": "That output's file is missing or changed on disk.",
};

// `chat` is a codex-chat host (createChatHost) when the operator turned film chat on, otherwise null.
// `materials` is the script-materials store and `plans` the shot-plans store (createMaterialsStore), or null.
export function createCompanion({ workspace, port, origins = DEFAULT_ORIGINS, code = newConnectionCode(), chat = null, materials = null, plans = null, resources = null, drafts = null, outputs = createOutputStore({ workspace, plans }), jobs = null, cast = null, studio = null, enableCodex = null, episodePlansWritable = true, trends = createTrends() }) {
  // a chat host made before providers existed is Codex
  const providers = chat ? (chat.providers ?? ["codex"]) : [];
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const secret = Buffer.from(code);
  const authorized = (req) => {
    const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
    if (!match) return false;
    const given = Buffer.from(match[1]);
    return given.length === secret.length && timingSafeEqual(given, secret);
  };

  const server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    const allowed = typeof origin === "string" && origins.includes(origin);
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { ...headers, "content-type": "application/json", "cache-control": "no-store", ...(allowed ? { "access-control-allow-origin": origin, vary: "Origin" } : {}) });
      res.end(JSON.stringify({ companion: COMPANION_NAME, ...body }));
    };
    const fail = (status, error, extra = {}, headers) => send(status, { error, message: MESSAGES[error], ...extra }, headers);
    try {
      if (!hosts.has(req.headers.host ?? "")) return fail(421, "host");
      if (!allowed) return fail(403, "origin");
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "GET, POST",
          "access-control-allow-headers": "authorization, content-type",
          "access-control-max-age": "600",
          vary: "Origin",
          ...(req.headers["access-control-request-private-network"] ? { "access-control-allow-private-network": "true" } : {}),
        });
        return res.end();
      }
      const url = req.url ?? "";
      // capabilities are truthful: chat only when turned on (chat never runs commands); execution only when the Lemo-Opuscar video engine is on; `shotPlanStore` (saved plans: read, adopt, preview, export) needs no chat, `shotPlans` (the agent makes plans) does
      if (url === "/v1/film-companion") {
        if (req.method !== "GET") return fail(405, "method");
        const engines = jobs?.engines().map((e) => e.id) ?? [];
        return send(200, {
          version: COMPANION_VERSION,
          chat: !!chat,
          execution: engines.includes("lemo-opuscar") || engines.includes("lemo-opuscar-codex"),
          jobs: engines,
          ...(jobs && { jobHistory: true }),
          ...(enableCodex && { liveCodexRender: true }),
          materials: !!materials,
          scriptContext: !!(chat && materials),
          shotPlans: !!(chat && materials && plans),
          shotPlanStore: !!plans,
          scriptTask: !!(chat && materials),
          providers,
          defaultProvider: providers[0] ?? null,
          resources: !!resources,
          sceneTask: !!(chat && materials && plans && resources),
          sceneCast: !!(chat && materials && plans && resources),
          productionDrafts: !!drafts,
          manualShotPlans: !!plans,
          episodes: true,
          renameFilms: episodePlansWritable,
          ...(studio && { studio: { lemoInstalled: studio.lemoInstalled === true, claudeReady: studio.claudeReady === true } }),
        });
      }
      const filmMatch = /^\/v1\/films\/([^/?#]+)$/.exec(url);
      const chatsMatch = /^\/v1\/films\/([^/?#]+)\/chats$/.exec(url);
      const chatMatch = CHAT_ROUTE.exec(url);
      const materialRoute = MATERIAL_ROUTES.map(([which, name, method, re]) => [which, name, method, re.exec(url)]).find(([, , , m]) => m);
      const outputMatch = OUTPUT_ROUTE.exec(url);
      const episodePlanMatch = EPISODE_PLAN_ROUTE.exec(url);
      const titleMatch = FILM_TITLE_ROUTE.exec(url);
      const resourceRoute = RESOURCE_ROUTES.map(([name, method, re]) => [name, method, re.exec(url)]).find(([, , m]) => m);
      const draftMatch = DRAFT_ROUTE.exec(url);
      const jobMatch = JOB_ROUTE.exec(url);
      const jobCastMatch = JOB_CAST_ROUTE.exec(url);
      const castMatch = CAST_ROUTE.exec(url);
      const posterMatch = POSTER_ROUTE.exec(url);
      const codexEnable = url === "/v1/engines/lemo-opuscar-codex/enable";
      const trendMatch = /^\/v1\/trends\/(wikipedia|youtube)\/([a-zA-Z]{2})$/.exec(url);
      if (!trendMatch && url !== "/v1/workspace" && url !== "/v1/films" && url !== "/v1/engines" && !codexEnable && !jobMatch && !jobCastMatch && !castMatch && !posterMatch && !filmMatch && !chatsMatch && !chatMatch && !materialRoute && !outputMatch && !resourceRoute && !draftMatch && !episodePlanMatch && !titleMatch) return fail(404, "not-found");
      if (!authorized(req)) return fail(401, "unauthorized");

      if (trendMatch) {
        if (req.method !== "GET") return fail(405, "method");
        try {
          return send(200, { trends: await trends(trendMatch[1], trendMatch[2]) });
        } catch (error) {
          if (error instanceof TrendsError) return fail(error.status, error.category);
          throw error;
        }
      }

      if (titleMatch) {
        if (req.method !== "POST") return fail(405, "method");
        if (!episodePlansWritable) return send(409, { error: "title-read-only" });
        if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? "")) return fail(415, "unsupported-media");
        const raw = await readBody(req);
        if (raw === null) return fail(413, "too-large", {}, { connection: "close" });
        const edit = parseJson(raw, ["title", "expected"]);
        if (!edit) return fail(400, "bad-request");
        try {
          return send(200, { film: renameFilm(workspace, titleMatch[1], edit) });
        } catch (e) {
          if (e instanceof FilmProjectError && e.kind === "bad-title") return fail(400, "bad-request");
          if (e instanceof FilmProjectError && e.kind === "title-conflict") return send(409, { error: e.kind });
          if (e instanceof FilmProjectError && e.kind === "not-found") return fail(404, "film-not-found");
          if (e instanceof FilmProjectError && e.kind === "workspace-invalid") return fail(409, "workspace-invalid", { problemCount: e.problems.length });
          return fail(500, "internal");
        }
      }

      if (episodePlanMatch) {
        let edit;
        if (req.method === "POST") {
          if (!episodePlansWritable) return send(409, { error: "plan-read-only" });
          if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? "")) return fail(415, "unsupported-media");
          const raw = await readBody(req);
          if (raw === null) return fail(413, "too-large", {}, { connection: "close" });
          edit = parseJson(raw, ["text", "expected"]);
          if (!edit || edit.text.length > MAX_EPISODE_PLAN || !/^[0-9a-f]{64}$/.test(edit.expected)) return fail(400, "bad-request");
        } else if (req.method !== "GET") return fail(405, "method");
        try {
          return send(200, { plan: episodePlan(workspace, episodePlanMatch[1], edit) });
        } catch (e) {
          if (e instanceof FilmProjectError && e.kind === "not-found") return fail(404, "film-not-found");
          if (e instanceof FilmProjectError && e.kind === "plan-conflict") return send(409, { error: e.kind });
          if (e instanceof FilmProjectError && e.kind === "workspace-invalid") return fail(409, "workspace-invalid", { problemCount: e.problems.length });
          return fail(500, "internal");
        }
      }

      const sendJpeg = (bytes) => {
        res.writeHead(200, { "content-type": "image/jpeg", "content-length": bytes.length, "cache-control": "no-store", "access-control-allow-origin": origin, vary: "Origin" });
        return res.end(bytes);
      };
      if (castMatch) {
        const [, filmId, key, n] = castMatch;
        if (req.method !== "GET") return fail(405, "method");
        if (!cast) return send(200, { cast: [] });
        try {
          return key ? sendJpeg(cast.sheet(filmId, key, Number(n))) : send(200, { cast: cast.list(filmId) });
        } catch (e) {
          if (e instanceof CastError) return send(e.status, { error: e.category, message: JOB_MESSAGES[e.category] });
          throw e;
        }
      }
      if (url === "/v1/engines" || codexEnable || jobMatch || jobCastMatch || posterMatch) {
        const jfail = (status, error) => send(status, { error, message: JOB_MESSAGES[error] ?? MESSAGES[error] });
        if (!jobs) return jfail(409, "engine-unavailable");
        if (url === "/v1/engines") return req.method === "GET" ? send(200, { engines: jobs.engines() }) : fail(405, "method");
        if (codexEnable) {
          if (req.method !== "POST") return fail(405, "method");
          if (!enableCodex) return jfail(409, "engine-unavailable");
          if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? "")) return fail(415, "unsupported-media");
          const raw = await readBody(req);
          if (raw === null) return fail(413, "too-large", {}, { connection: "close" });
          const body = parseObject(raw);
          if (!body || !exact0(body)) return fail(400, "bad-request");
          const problem = await enableCodex();
          return problem ? jfail(409, problem) : send(200, { engines: jobs.engines() });
        }
        if (posterMatch) {
          if (req.method !== "GET") return fail(405, "method");
          try {
            const bytes = jobs.poster(posterMatch[1], posterMatch[2]);
            res.writeHead(200, { "content-type": "image/jpeg", "content-length": bytes.length, "cache-control": "private, max-age=3600", "access-control-allow-origin": origin, vary: "Origin" });
            return res.end(bytes);
          } catch (e) {
            if (e instanceof JobError) return jfail(e.status, e.category);
            throw e;
          }
        }
        if (jobCastMatch) {
          const [, filmId, jobId, key, act] = jobCastMatch;
          if (req.method !== (act === "sheet" ? "GET" : "POST")) return fail(405, "method");
          try {
            if (act === "sheet") return sendJpeg(jobs.castSheet(filmId, jobId, key));
            if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? "")) return fail(415, "unsupported-media");
            const raw = await readBody(req);
            if (raw === null) return fail(413, "too-large", {}, { connection: "close" });
            const body = parseObject(raw);
            if (!body || !exact0(body)) return fail(400, "bad-request");
            return send(201, { member: jobs.approveCast(filmId, jobId, key) });
          } catch (e) {
            if (e instanceof JobError) return jfail(e.status, e.category);
            throw e;
          }
        }
        const [, filmId, preview, jobId, action] = jobMatch;
        const post = preview || action === "stop" || action === "approve" || (!jobId && req.method === "POST");
        if (post ? req.method !== "POST" : req.method !== "GET") return fail(405, "method");
        try {
          if (["video", "poster", "preview-video"].includes(action)) {
            const { bytes, type, fileName } = jobs.file(filmId, jobId, action);
            res.writeHead(200, { "content-type": type, "content-length": bytes.length, "content-disposition": `${action === "video" ? "attachment" : "inline"}; filename="${fileName}"`, "cache-control": "no-store", "access-control-allow-origin": origin, vary: "Origin" });
            return res.end(bytes);
          }
          if (action === "review-template") return send(200, { review: jobs.reviewTemplate(filmId, jobId) });
          if (action === "publishing-kit") return send(200, { text: jobs.publishingKit(filmId, jobId) });
          if (!post) return send(200, jobId ? { job: jobs.get(filmId, jobId) } : { jobs: jobs.list(filmId) });
          if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? "")) return fail(415, "unsupported-media");
          const raw = await readBody(req);
          if (raw === null) return fail(413, "too-large", {}, { connection: "close" });
          const body = parseObject(raw);
          if (!body) return fail(400, "bad-request");
          if (preview) return send(200, { preview: jobs.preview(filmId, body) });
          if (action === "approve") return send(200, { job: jobs.approve(filmId, jobId, body) });
          if (action === "stop") return exact0(body) ? send(200, { job: jobs.stop(filmId, jobId) }) : fail(400, "bad-request");
          return send(201, { job: jobs.start(filmId, body) });
        } catch (e) {
          if (e instanceof JobError) return jfail(e.status, e.category);
          throw e;
        }
      }

      if (draftMatch) {
        if (req.method !== "GET" && req.method !== "POST") return fail(405, "method");
        const dfail = (status, error, extra = {}) => send(status, { error, message: DRAFT_MESSAGES[error] ?? MESSAGES[error], ...extra });
        if (!drafts) return dfail(409, "store-unavailable");
        const [, filmId, planId, planRev, scriptId, scriptRev] = draftMatch;
        const ids = [filmId, planId, Number(planRev), scriptId ?? null, scriptId ? Number(scriptRev) : 0];
        try {
          if (req.method === "GET") return send(200, { draft: drafts.get(...ids) });
          if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? "")) return fail(415, "unsupported-media");
          const raw = await readBody(req);
          if (raw === null) return fail(413, "too-large", {}, { connection: "close" });
          const body = parseObject(raw);
          if (!body) return fail(400, "bad-request");
          return send(200, { saved: drafts.save(...ids, body) });
        } catch (e) {
          if (e instanceof MaterialsError) return dfail(e.status, e.category, { ...(e.operationId ? { operationId: e.operationId } : {}), ...(e.problems ? { problems: e.problems } : {}), ...(e.current !== undefined ? { current: e.current } : {}) });
          throw e;
        }
      }

      if (resourceRoute) {
        const [name, method, m] = resourceRoute;
        if (req.method !== method) return fail(405, "method");
        const rfail = (status, error, extra = {}) => send(status, { error, message: RESOURCE_MESSAGES[error] ?? MESSAGES[error], ...extra });
        if (!resources) return rfail(409, "store-unavailable");
        let body = null;
        if (method === "POST") {
          if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? "")) return fail(415, "unsupported-media");
          const raw = await readBody(req);
          if (raw === null) return fail(413, "too-large", {}, { connection: "close" });
          body = parseObject(raw);
          if (!body) return fail(400, "bad-request");
        }
        try {
          if (name === "summary") return send(200, { resources: resources.summary() });
          if (name === "revision") return send(200, { content: resources.revision(m[1], Number(m[2])) });
          if (name === "kit-preview") return send(200, { preview: resources.previewBuiltinKit(body) });
          if (name === "upload-preview") return send(200, { preview: resources.previewUpload(body) });
          if (name === "commit") return send(200, { operation: resources.commit(body) });
          if (name === "scene-preview") return exact0(body) ? send(200, { preview: resources.previewScene(m[1], Number(m[2])) }) : fail(400, "bad-request");
          if (name === "scene-accept") return send(200, { operation: resources.acceptScene(body) });
          if (name === "bind") return send(200, { operation: resources.bind(m[1], body) });
          if (name === "undo") return send(200, { operation: resources.undo(m[1], body) });
          return send(200, { operation: resources.operation(m[1]) });
        } catch (e) {
          if (e instanceof MaterialsError) return rfail(e.status, e.category, { ...(e.operationId ? { operationId: e.operationId } : {}), ...(e.problems ? { problems: e.problems } : {}) });
          if (e instanceof ChatError) return rfail(e.status, e.error === "chat-not-found" ? "source-unavailable" : e.error);
          throw e;
        }
      }

      if (outputMatch) {
        const [, filmId, n] = outputMatch;
        if (n ? req.method !== "GET" : req.method !== "GET" && req.method !== "POST") return fail(405, "method");
        try {
          if (n) {
            const { bytes, fileName } = outputs.file(filmId, Number(n));
            res.writeHead(200, { "content-type": "video/mp4", "content-length": bytes.length, "content-disposition": `attachment; filename="${fileName}"`, "cache-control": "no-store", "access-control-allow-origin": origin, vary: "Origin" });
            return res.end(bytes);
          }
          if (req.method === "GET") return send(200, { outputs: outputs.list(filmId) });
          if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? "")) return fail(415, "unsupported-media");
          const raw = await readBody(req, MAX_OUTPUT_BODY_BYTES);
          if (raw === null) return fail(413, "too-large", {}, { connection: "close" });
          const body = parseObject(raw);
          if (!body) return fail(400, "bad-request");
          return send(201, { output: outputs.save(filmId, body) });
        } catch (e) {
          if (e instanceof OutputError) return fail(e.status, e.category);
          throw e;
        }
      }

      if (materialRoute) {
        const [which, name, method, m] = materialRoute;
        if (req.method !== method) return fail(405, "method");
        const materials_ = which === "plans" ? plans : materials;
        if (!materials_) return fail(409, "store-unavailable");
        let body = null;
        if (method === "POST") {
          if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? "")) return fail(415, "unsupported-media");
          const raw = await readBody(req);
          if (raw === null) return fail(413, "too-large", {}, { connection: "close" });
          body = parseObject(raw);
          if (!body) return fail(400, "bad-request");
        }
        try {
          if (name === "summary") return send(200, { materials: materials_.summary() });
          if (name === "revision") return send(200, { text: materials_.revision(m[1], Number(m[2])) });
          if (name === "import-preview") return send(200, { preview: materials_.preview(m[1], Number(m[2]), body) });
          if (name === "commit") return send(200, { operation: materials_.commit(body) });
          if (name === "manual") return send(200, { operation: materials_.manual(body) });
          if (name === "adopt") return send(200, { operation: materials_.adopt(m[1], body) });
          if (name === "undo") return send(200, { operation: materials_.undo(m[1], body) });
          return send(200, { operation: materials_.operation(m[1]) });
        } catch (e) {
          if (e instanceof MaterialsError) return fail(e.status, e.category, e.operationId ? { operationId: e.operationId } : {});
          if (e instanceof ChatError) return fail(e.status, e.error === "chat-not-found" ? "source-unavailable" : e.error);
          throw e;
        }
      }

      if (chatsMatch || chatMatch) {
        const action = chatMatch ? (chatMatch[2] ?? "read") : "create";
        if (req.method !== (action === "read" ? "GET" : "POST")) return fail(405, "method");
        if (!chat) return fail(409, "chat-unavailable");
        let body = {};
        if (action !== "read") {
          if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? "")) return fail(415, "unsupported-media");
          const raw = await readBody(req);
          if (raw === null) return fail(413, "too-large", {}, { connection: "close" });
          if (action === "create") {
            // {} = brief only (unchanged); {"includeScript": true} = also the film's selected script; an optional
            // "provider" picks one of the active providers (absent: the default)
            body = parseObject(raw);
            if (!body || !Object.keys(body).every((k) => (k === "includeScript" && body[k] === true) || (k === "provider" && typeof body[k] === "string"))) return fail(400, "bad-request");
            if (body.provider !== undefined && !providers.includes(body.provider)) return fail(400, "invalid-chat-provider");
          } else {
            // an optional "task" ("chat" | "shot-plan" | "script") on preview/turns; without it, exactly the earlier request
            const keys = action === "preview" ? ["message", "responseLanguage"] : action === "turns" ? ["contextId", "message", "responseLanguage"] : [];
            // "scene-data" also names the shot ("1".."60"), and only that task does
            // and, from a web app that negotiated `sceneCast`, the exact cast as {role: {itemId, revision}} (castRefs)
            body = parseJson(raw, keys) ?? (keys.length ? (parseJson(raw, [...keys, "task"]) ?? parseJson(raw, [...keys, "task", "shotNumber"]) ?? parseJson(raw, [...keys, "task", "shotNumber"], ["cast"])) : null);
            if (body && (body.task === "scene-data") !== (body.shotNumber !== undefined)) body = null;
            if (body?.shotNumber !== undefined && !/^[1-9][0-9]?$/.test(body.shotNumber)) body = null;
            if (body?.cast !== undefined && !(body.cast = castRefs(body.cast))) body = null;
          }
          if (!body) return fail(400, "bad-request");
        }
        try {
          if (action === "create") {
            const filmId = chatsMatch[1];
            if (!UUID.test(filmId)) return fail(404, "film-not-found");
            const provider = body.provider ?? providers[0];
            if (!body.includeScript) return send(202, { chat: chat.create(filmId, null, provider) });
            if (!materials) return fail(409, "script-unavailable");
            const snapshot = materials.selectedScript(filmId);
            return send(202, { chat: chat.create(filmId, { snapshot, recheck: () => materials.selectedScript(filmId) }, provider) });
          }
          const id = chatMatch[1];
          if (action === "read") return send(200, { chat: chat.get(id) });
          // the scene-data context comes from the stores, resolved here at Preview and again at Send
          let scene = null;
          if (body.task === "scene-data") {
            if (!resources || !materials || !plans) return fail(409, "store-unavailable");
            scene = resources.sceneContext(chat.get(id).filmId, Number(body.shotNumber), body.cast ?? null);
          }
          if (action === "preview") return send(200, { preview: chat.preview(id, body, scene) });
          if (action === "turns") return send(202, { chat: chat.send(id, body, scene) });
          if (action === "stop") return send(202, { chat: chat.stop(id) });
          chat.close(id);
          return send(200, { closed: true });
        } catch (e) {
          if (e instanceof ChatError) return fail(e.status, e.error);
          if (e instanceof MaterialsError) return fail(e.status, e.category, e.problems ? { problems: e.problems } : {});
          throw e;
        }
      }

      if (url === "/v1/workspace") {
        if (req.method !== "GET") return fail(405, "method");
        const r = inspectWorkspace(workspace);
        if (!r.ok) return fail(409, "workspace-invalid", { problemCount: r.problems.length });
        return send(200, { version: COMPANION_VERSION, workspace: { id: r.workspace.id, skillPack: { name: r.workspace.skillPack.name, version: r.workspace.skillPack.version } }, films: r.films.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).map(filmSummary) });
      }
      if (filmMatch) {
        if (req.method !== "GET" && req.method !== "POST") return fail(405, "method");
        if (!UUID.test(filmMatch[1])) return fail(404, "film-not-found");
        let edit;
        if (req.method === "POST") {
          if (!episodePlansWritable) return send(409, { error: "brief-read-only" });
          if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? "")) return fail(415, "unsupported-media");
          const raw = await readBody(req);
          if (raw === null) return fail(413, "too-large", {}, { connection: "close" });
          edit = parseJson(raw, ["brief", "expected"]);
          if (!edit || !/^[0-9a-f]{64}$/.test(edit.expected)) return fail(400, "bad-request");
        }
        try {
          if (edit) return send(200, { film: editFilmBrief(workspace, filmMatch[1], edit) });
          const film = readFilm(workspace, filmMatch[1]);
          return send(200, { film: episodePlansWritable ? { ...film, briefRevision: briefRevision(film.brief) } : film });
        } catch (e) {
          if (e instanceof FilmProjectError && e.kind === "bad-brief") return fail(400, "bad-request");
          if (e instanceof FilmProjectError && e.kind === "brief-conflict") return send(409, { error: e.kind });
          if (e instanceof FilmProjectError && e.kind === "workspace-invalid") return fail(409, "workspace-invalid", { problemCount: e.problems.length });
          if (e instanceof FilmProjectError && e.kind === "not-found") return fail(404, "film-not-found");
          if (e instanceof FilmProjectError && e.kind === "unreadable") return fail(409, "film-unreadable");
          throw e;
        }
      }
      // POST /v1/films
      if (req.method !== "POST") return fail(405, "method");
      if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? "")) return fail(415, "unsupported-media");
      const raw = await readBody(req);
      if (raw === null) return fail(413, "too-large", {}, { connection: "close" });
      const body = parseJson(raw, ["brief", "title"]) ?? parseJson(raw, ["brief", "title", "kind"]) ?? parseJson(raw, ["brief", "title", "parentId"])
        ?? parseJson(raw, ["brief", "title", "parentId", "outputFormat"]);
      if (!body) return fail(400, "bad-request");
      if (body.kind !== undefined && body.kind !== "collection") return fail(400, "bad-request");
      const collection = body.kind === "collection";
      const r = inspectWorkspace(workspace);
      if (!r.ok) return fail(409, "workspace-invalid", { problemCount: r.problems.length });
      try {
        const made = createFilm(workspace, { title: body.title, brief: Buffer.from(body.brief, "utf8"), collection, parentId: body.parentId, outputFormat: body.outputFormat });
        return send(201, { film: filmSummary({ id: made.id, title: body.title, collection, parentId: body.parentId, outputFormat: body.outputFormat }) });
      } catch (e) {
        // text that createFilm refuses (blank or over-long title) is the request's fault; anything else is a failed write
        if (e instanceof FilmProjectError && (["bad-parent", "bad-output-format"].includes(e.kind) || /film text is not valid/.test(e.message))) return fail(400, "bad-request");
        return fail(500, "create-failed");
      }
    } catch {
      if (!res.headersSent) return fail(500, "internal");
      res.destroy();
    }
  });
  return { server, code };
}

const exact0 = (body) => Object.keys(body).length === 0;

// A request body that is a JSON object (strict UTF-8, well-formed strings); the route checks its exact shape.
function parseObject(raw) {
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw), (k, v) => {
      if (typeof v === "string" && !v.isWellFormed()) throw new Error("lone surrogate");
      return v;
    });
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// A request body: strict UTF-8 JSON, an object with exactly these string keys (and `objects`: these keys holding plain
// objects, checked further by the caller). null when anything else.
function parseJson(raw, keys, objects = []) {
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (Object.keys(value).sort().join(",") !== [...keys, ...objects].sort().join(",")) return null;
  if (!objects.every((k) => typeof value[k] === "object" && value[k] !== null && !Array.isArray(value[k]))) return null;
  // a lone surrogate cannot be stored or sent as UTF-8 without changing the text
  if (!keys.every((k) => typeof value[k] === "string" && value[k].isWellFormed())) return null;
  return value;
}

// The body's bytes, or null when they exceed `limit` (the rest is not read).
function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size <= limit) return chunks.push(chunk);
      req.pause().removeAllListeners("data").removeAllListeners("end");
      resolve(null);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", () => resolve(null));
  });
}
