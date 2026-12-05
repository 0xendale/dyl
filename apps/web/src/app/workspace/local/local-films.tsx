"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useUi, type Translate } from "../../../lib/language";
import { LanguageCompact } from "../../language-settings";
import { ThemeToggle, ThemeToggleCompact } from "../appearance";
import { isEpisodeFormat, type EpisodeFormat } from "../../../lib/episode-format.mjs";
import { closeChat, companionEndpoint, createFilm, DEFAULT_COMPANION_URL, DEFAULT_FOLDERS, lemoProvider, probe, readFilm, readMaterials, readRevisionText, readWorkspace, renameFilm, setupCommands, type CompanionInfo, type CompanionFilm, type FilmDetails, type ResourceOperation, type CompanionWorkspace, type Failure, type Folders, type ScriptOperation } from "../../../lib/film-companion";
import { CodexChat } from "./codex-chat";
import { StoryIdeas } from "./story-ideas";
import { ActiveProviders, CopyCommand, SetupSteps, StudioSetup } from "./connect-setup";
import { LoupeMark, NewFilmMark } from "./desk-marks";
import { FilmScript, WritePlan } from "./script-panel";
import { FilmPreviewStage } from "./film-preview-stage";
import { ResourceLibraryPanel } from "./resource-library";
import { FilmStudio } from "./claude-studio";
import { VideoJobs } from "./video-jobs";
import { FilmLibrary, LibraryBack } from "./film-library";
import { EpisodeDetails } from "./episode-details";
import styles from "./film-desk.module.css";

// Local films: the films of the one workspace the operator served with `pnpm film:companion`. Nothing here is a
// sample. The connection code stays in this component's memory; disconnecting or leaving the page forgets it.

// An explicit request from the Script surface: plan shots from THIS script snapshot. Ephemeral — never stored,
// bound to the opened film, cleared on film/connection change; nothing starts, previews or sends automatically.
export type PlanIntent = {
  readonly filmId: string;
  readonly materialId: string;
  readonly revision: number;
  readonly sha256: string;
  readonly operationId: string;
  readonly title: string;
};

type Status = "disconnected" | "connecting" | "connected" | "bad-endpoint" | "unavailable" | "not-companion" | "incompatible" | "refused" | "corrupt" | "error";
type Connection = { readonly endpoint: string; readonly code: string; readonly workspace: CompanionWorkspace } & CompanionInfo;

function statusText(t: Translate, s: Status, problemCount: number, inspect: string): string {
  switch (s) {
    case "disconnected":
      return t("Not connected.", "Chưa kết nối.");
    case "connecting":
      return t("Connecting…", "Đang kết nối…");
    case "connected":
      return t("Connected", "Đã kết nối");
    case "bad-endpoint":
      return t("The address must be http://127.0.0.1:<port> or http://localhost:<port>.", "Địa chỉ phải là http://127.0.0.1:<cổng> hoặc http://localhost:<cổng>.");
    case "unavailable":
      return t("Could not reach the companion. Open the address printed by pnpm studio and keep that terminal running.", "Không kết nối được với trình đồng hành. Mở địa chỉ do pnpm studio in ra và giữ terminal đó hoạt động.");
    case "not-companion":
      return t("Something else answers at that address, not the film companion. Nothing was sent to it.", "Một chương trình khác trả lời ở địa chỉ đó, không phải trình đồng hành phim. Không có gì được gửi cho nó.");
    case "incompatible":
      return t("This film companion is a different version. Use the companion from the same copy of the app.", "Trình đồng hành phim này là phiên bản khác. Hãy dùng trình đồng hành của cùng bản ứng dụng.");
    case "refused":
      return t("The connection code was refused. Use the code printed when the companion started; a new one is made each start.", "Mã kết nối bị từ chối. Hãy dùng mã in ra khi trình đồng hành khởi động; mỗi lần khởi động có mã mới.");
    case "corrupt":
      return t(
        `The film workspace is not valid (${problemCount} problem${problemCount === 1 ? "" : "s"}). Run \`${inspect}\` on this computer to see why; nothing was changed.`,
        `Không gian phim không hợp lệ (${problemCount} vấn đề). Hãy chạy \`${inspect}\` trên máy này để xem lý do; không có gì bị thay đổi.`,
      );
    case "error":
      return t("The companion could not answer that request.", "Trình đồng hành không trả lời được yêu cầu đó.");
  }
}
const statusOf = (f: Failure): Status => (f.kind === "workspace-invalid" ? "corrupt" : f.kind === "error" ? "error" : f.kind);

// Arrow keys circle the film-room tabs (last→first and back), Home jumps to the first and End to the last; focus
// stays on the selected tab (the ARIA tab pattern), and natural Tab continues into the panel and the composer.
// Only visible tabs (the companion gates shot plans) take part; the current tab keeps its roving tabindex.
function filmTabKey(e: ReactKeyboardEvent<HTMLButtonElement>): void {
  const bar = e.currentTarget.closest('[role="tablist"]');
  if (!bar) return;
  const tabs = [...bar.querySelectorAll<HTMLButtonElement>("[role='tab']:not([hidden])")];
  const i = tabs.indexOf(e.currentTarget);
  if (i === -1) return;
  let to: number;
  if (e.key === "ArrowRight") to = (i + 1) % tabs.length;
  else if (e.key === "ArrowLeft") to = (i + tabs.length - 1) % tabs.length;
  else if (e.key === "Home") to = 0;
  else if (e.key === "End") to = tabs.length - 1;
  else return;
  e.preventDefault();
  tabs[to]?.focus();
  tabs[to]?.click();
}

export function LocalFilms() {
  const { t } = useUi();
  const id = useId();
  const [endpointText, setEndpointText] = useState(DEFAULT_COMPANION_URL);
  const [loopbackLink, setLoopbackLink] = useState<string | null>(null);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname)) return;
    const hint = url.searchParams.get("companionPort");
    if (hint && /^\d{4,5}$/.test(hint) && Number(hint) >= 1024 && Number(hint) <= 65535) {
      setEndpointText(`http://127.0.0.1:${Number(hint)}`);
    }
    if (url.hostname === "localhost") {
      url.hostname = "127.0.0.1";
      setLoopbackLink(url.href);
    }
  }, []);
  const [code, setCode] = useState("");
  const [status, setStatus] = useState<Status>("disconnected");
  const [problemCount, setProblemCount] = useState(0);
  const [conn, setConn] = useState<Connection | null>(null);
  const claudeEnabled = conn?.jobs.includes("lemo-opuscar") === true;
  const codexEnabled = conn?.jobs.includes("lemo-opuscar-codex") === true;
  const studioEnabled = conn?.jobs.some(lemoProvider) === true;
  const studioFlow = conn?.episodes === true && studioEnabled;
  const [filmContext, setFilmContext] = useState<FilmDetails | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const opened = filmContext?.collection || browsing ? null : filmContext;
  const roots = conn?.workspace.films.filter((film) => !film.parentId) ?? [];
  const project = roots.find((film) => film.id === (filmContext?.parentId ?? filmContext?.id));
  const episodes = project && conn?.episodes
    ? [...(project.collection ? [] : [project]), ...conn.workspace.films.filter((film) => film.parentId === project.id)]
    : [];
  const planDrafts = useRef(new Map<string, string>());
  const [form, setForm] = useState(false);
  const [renaming, setRenaming] = useState<CompanionFilm | null>(null);
  const [episodeParent, setEpisodeParent] = useState<string | null>(null);
  const [filmToolsOpen, setFilmToolsOpen] = useState(false);
  const showFilmTools = !studioEnabled || filmToolsOpen;
  const [draft, setDraft] = useState<FilmFormDraft>({ title: "", brief: "" });
  const [uncertain, setUncertain] = useState(false);
  // only shapes the setup commands on screen; kept in memory, never sent or stored
  const [folders, setFolders] = useState<Folders>(DEFAULT_FOLDERS);
  const commands = setupCommands(folders, typeof window === "undefined" ? "" : window.location.origin);
  // Every answer belongs to the connection it was asked on: connecting, disconnecting and leaving the page start a new
  // session, and an answer from an older one changes nothing. Opening a film also only shows the latest one asked for.
  const session = useRef(0);
  const openSeq = useRef(0);
  // the film chat open in the companion, so opening another film ends it while still connected
  const activeChat = useRef<string | null>(null);
  const trackChat = (id: string | null) => { activeChat.current = id; };
  // script materials: a counter that makes the film's script panel read again, and this page's last change (for Undo)
  const [scriptVersion, setScriptVersion] = useState(0);
  const [lastChange, setLastChange] = useState<ScriptOperation | null>(null);
  // the opened film's working view (Brief / Script / Shot plan / Preview): presentation only — every central
  // panel stays mounted, and the agent is mounted beside the desk instead of being a hidden view.
  const [tab, setTab] = useState<"details" | "brief" | "script" | "plans" | "resources" | "preview" | "video">("brief");
  // the phone's agent drawer: a labelled opener, whose Escape/Close return focus to the opener. The panel
  // itself is always mounted while a film is open, so chat state never depends on the drawer.
  const [agentOpen, setAgentOpenState] = useState(false);
  const agentOpener = useRef<HTMLButtonElement>(null);
  const agentOpenRef = useRef(false);
  // Mirror every open/close synchronously, including Escape and explicit task shortcuts.
  const setAgentOpen = (next: boolean) => {
    agentOpenRef.current = next;
    setAgentOpenState(next);
  };
  const materialsChanged = (op: ScriptOperation) => {
    setLastChange(op);
    setScriptVersion((n) => n + 1);
  };
  // the same for shot plans, kept apart: an Undo or Check always goes to the store its operation belongs to
  const [planVersion, setPlanVersion] = useState(0);
  // bumped when the resource library changes, so the preview reads the new accepted scenes
  const [resourceVersion, setResourceVersion] = useState(0);
  // "Ask the agent for this shot's motion": hands the shot to the chat composer; nothing is started or sent by itself
  const [lastAccepted, setLastAccepted] = useState<ResourceOperation | null>(null);
  const [sceneRequest, setSceneRequest] = useState<{ readonly uid: string; readonly shotNumber: number } | null>(null);
  const [lastPlanChange, setLastPlanChange] = useState<ScriptOperation | null>(null);
  const plansChanged = (op: ScriptOperation) => {
    setLastPlanChange(op);
    setPlanVersion((n) => n + 1);
  };
  // the explicit script→plan intent (Script surface → agent panel): ephemeral, film-bound, never stored
  const [planRequest, setPlanRequest] = useState<{ readonly filmId: string; readonly uid: string; readonly intent: PlanIntent } | null>(null);
  const planFromScript = (intent: PlanIntent): void => {
    if (!conn || intent.filmId !== opened?.id) return;
    setPlanRequest({ filmId: intent.filmId, uid: crypto.randomUUID(), intent });
    showAgent(); // the agent panel opens with the intent, on mobile too
  };
  // the script the opened film uses now, as the Script surface last read it; undefined until that read is done
  const [selection, setSelection] = useState<{ readonly filmId: string; readonly intent: PlanIntent | null } | null>(null);
  const selected = opened && selection?.filmId === opened.id ? selection.intent : undefined;
  // the shot plan the opened film uses, as the Shot plan surface last read it: what Preview renders
  const [planSelection, setPlanSelection] = useState<{ readonly filmId: string; readonly intent: PlanIntent | null } | null>(null);
  const selectedPlan = opened && planSelection?.filmId === opened.id ? planSelection.intent : null;
  // a just-saved plan's "Choose" action: preselects that revision in the plan chooser; the owner still confirms there
  const [planPick, setPlanPick] = useState<{ readonly filmId: string; readonly key: string; readonly nonce: string } | null>(null);
  // a pick belongs to the Shot plan panel it was clicked in: leaving that tab or film cancels it, so a later reload
  // or remount never reapplies it or takes focus
  useEffect(() => setPlanPick(null), [tab, opened?.id]);
  // the Preview buttons hide themselves with their panel: focus goes to the Preview tab
  const openPreview = () => {
    setTab("preview");
    document.getElementById(`${id}-tab-preview`)?.focus();
  };
  const showAgent = () => {
    setAgentOpen(true);
    requestAnimationFrame(() => {
      if (agentOpenRef.current) agentPanel.current?.focus({ preventScroll: true });
    });
  };
  // an explicit "write a script" request from the Script surface: it only selects the task, like a plan request
  const [scriptRequest, setScriptRequest] = useState<string | null>(null);
  const askForScript = () => {
    setScriptRequest(crypto.randomUUID());
    showAgent();
  };
  useEffect(() => () => void session.current++, []);
  useEffect(() => {
    if (!conn?.episodes) return;
    const protectPlanDrafts = (event: BeforeUnloadEvent) => {
      if (planDrafts.current.size > 0) event.preventDefault();
    };
    window.addEventListener("beforeunload", protectPlanDrafts);
    return () => window.removeEventListener("beforeunload", protectPlanDrafts);
  }, [conn?.episodes]);
  const agentPanel = useRef<HTMLElement | null>(null);
  const toggleAgent = () => {
    const next = !agentOpenRef.current;
    setAgentOpen(next);
    // opening moves focus intentionally into the panel; closing hands it back to the labelled opener
    requestAnimationFrame(() => {
      if (agentOpenRef.current !== next) return;
      if (next) agentPanel.current?.focus({ preventScroll: true });
      else agentOpener.current?.focus();
    });
  };
  useEffect(() => {
    // Escape closes the drawer and puts focus back on its opener; it never closes what it did not open,
    // and it yields to a topmost open dialog (the new-film form, an import confirm) exactly once.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !agentOpenRef.current) return;
      if (document.querySelector("dialog[open]")) return;
      setAgentOpen(false);
      // synchronous: focus returns with the close itself, independent of animation frames
      agentOpener.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const failed = (f: Failure) => {
    setStatus(statusOf(f));
    if (f.kind === "workspace-invalid") setProblemCount(f.problemCount);
    if (f.kind !== "error") setConn(null);
  };

  const connect = async () => {
    const endpoint = companionEndpoint(endpointText);
    if (!endpoint) return setStatus("bad-endpoint");
    const s = ++session.current;
    openSeq.current++;
    setStatus("connecting");
    setFilmContext(null);
    setPlanRequest(null);
    // identity first: the code and any text go only to a film companion
    const p = await probe(endpoint);
    if (s !== session.current) return;
    if (p.kind !== "ok") return failed(p as Failure);
    const ws = await readWorkspace(endpoint, code);
    if (s !== session.current) return;
    if (ws.kind === "unknown") return setStatus("error");
    if (ws.kind !== "ok") return failed(ws);
    activeChat.current = null;
    setLastChange(null);
    setLastPlanChange(null);
    setPlanPick(null);
    setAgentOpen(false);
    setTab("brief"); // this companion may not offer the tab left open on the last one
    setConn({ endpoint, code, workspace: ws.value, ...p.value });
    setStatus("connected");
  };
  const refresh = async () => {
    if (!conn) return;
    const s = session.current;
    const ws = await readWorkspace(conn.endpoint, conn.code);
    if (s !== session.current) return;
    if (ws.kind === "ok") {
      setConn({ ...conn, workspace: ws.value });
      setStatus("connected");
      setUncertain(false);
    } else if (ws.kind !== "unknown") failed(ws);
  };
  const disconnect = () => {
    if (planDrafts.current.size && !window.confirm(t("Disconnect and discard unsaved episode plans?", "Ngắt kết nối và bỏ các kế hoạch tập chưa lưu?"))) return;
    // nothing more is sent after disconnecting: the companion keeps one chat and retires it on its own
    activeChat.current = null;
    setLastChange(null);
    setLastPlanChange(null);
    setPlanPick(null);
    setAgentOpen(false);
    session.current++;
    openSeq.current++;
    setPlanRequest(null);
    setConn(null);
    setCode("");
    setForm(false);
    setRenaming(null);
    setBrowsing(false);
    setFilmContext(null);
    planDrafts.current = new Map();
    setEpisodeParent(null);
    setDraft({ title: "", brief: "" });
    setUncertain(false);
    setStatus("disconnected");
  };
  const open = async (film: CompanionFilm, mode: "details" | "browse" | "new" = "details") => {
    if (!conn) return;
    const browse = mode === "browse";
    const s = session.current, n = ++openSeq.current;
    if (browse || opened?.id !== film.id) {
      setAgentOpen(false);
      setPlanRequest(null); // a film change cancels an in-flight planning intent
    }
    if (activeChat.current && (browse || opened?.id !== film.id)) {
      void closeChat(conn.endpoint, conn.code, activeChat.current);
      activeChat.current = null;
    }
    const r = await readFilm(conn.endpoint, conn.code, film.id);
    if (s !== session.current || n !== openSeq.current) return;
    if (r.kind === "ok") {
      setFilmContext(r.value);
      setBrowsing(browse);
      if (conn.episodes || studioEnabled) {
        setTab(conn.episodes && mode === "details" ? "details" : studioEnabled ? "video" : "brief");
        setFilmToolsOpen(false);
        setAgentOpen(false);
      }
    }
    else if (r.kind !== "unknown") failed(r);
  };
  const openCreatedFilm = (film: CompanionFilm) => {
    const current = session.current;
    void refresh().then(() => (current === session.current ? open(film, "new") : undefined));
  };
  function updateFilm(film: CompanionFilm | FilmDetails) {
    const { id, title } = film;
    setConn((current) => current && { ...current, workspace: { ...current.workspace, films: current.workspace.films.map((entry) => entry.id === id ? { ...entry, title } : entry) } });
    setFilmContext((current) => current?.id === id ? ("brief" in film ? film : { ...current, ...film }) : current);
  }
  const newFilm = (parent: string | null = null) => {
    if (renaming || parent !== episodeParent) setDraft({ title: "", brief: "" });
    setRenaming(null);
    setEpisodeParent(parent);
    setForm(true);
  };
  const showHistory = () => {
    openSeq.current++;
    setFilmContext(null);
    setBrowsing(false);
  };
  const startRename = (film: CompanionFilm) => {
    setRenaming(film);
    setDraft({ title: film.title, brief: "" });
    setForm(true);
  };
  const showEpisodeTab = (next: "video" | "script" | "plans" | "resources") => {
    if (!studioFlow && next !== "video") setFilmToolsOpen(true);
    setTab(next);
    requestAnimationFrame(() => document.getElementById(`${id}-${studioFlow ? "panel" : "tab"}-${next}`)?.focus());
  };
  const libraryMode = conn?.episodes === true && !opened;
  useEffect(() => {
    if (libraryMode) document.getElementById(`${id}-library`)?.focus();
    else if (conn?.episodes && opened) document.getElementById(`${id}-opened`)?.focus();
  }, [libraryMode, filmContext?.id, opened?.id, conn?.episodes, id]);
  const creationNotice = uncertain && (
    <p role="alert" className="proto-warn">
      {t(
        "After the film was sent, no answer that can be trusted came back, so it may have been created. Refresh the list to check before creating it again; it was not sent twice.",
        "Sau khi gửi phim, không có câu trả lời đáng tin nào quay lại, nên phim có thể đã được tạo. Hãy làm mới danh sách để kiểm tra trước khi tạo lại; phim không bị gửi hai lần.",
      )}{" "}
      <button type="button" className="btn-small" onClick={() => void refresh()}>{t("Refresh", "Làm mới")}</button>
    </p>
  );

  return (
    <div className={`proto proto-desk ${styles.desk}`}>
      <header className="proto-header">
        <div className="proto-brand">
          <BrandMark size={20} />
          <strong>Draw Your Life</strong>
          <span>{t("Local films", "Phim trên máy")}</span>
        </div>
        <ThemeToggleCompact />
        <LanguageCompact />
      </header>
      <main className="proto-main">
        <section className={`proto-section local-connect ${styles.connection}${conn ? " is-connected" : ""}`} aria-labelledby={`${id}-connect`}>
          <div className="local-connect-row">
            <h1 id={`${id}-connect`}>{t("Local film workspace", "Không gian phim trên máy")}</h1>
            <div className="local-connect-actions action-row">
              <span id={`${id}-connection-status`} role="status" data-status={status} className={`local-connect-state${status !== "connected" && status !== "connecting" && status !== "disconnected" ? " proto-error" : ""}`}>
                {statusText(t, status, problemCount, commands.inspect)}
              </span>
              {conn && (
                <>
                  <button type="button" onClick={() => void refresh()}>
                    {t("Refresh", "Làm mới")}
                  </button>
                  <button type="button" onClick={disconnect}>
                    {t("Disconnect", "Ngắt kết nối")}
                  </button>
                </>
              )}
            </div>
          </div>
          {conn && (
            <details className="local-setup" name="desk-ledger">
              <summary>
                {t("Workspace", "Không gian")}
              </summary>
              <div className="local-setup-panel">
                <p className="muted">
                  {t("Workspace", "Không gian")} <code>{conn.workspace.id}</code> · {t("skill pack", "bộ kỹ năng")} <code>{conn.workspace.skillPack.name}@{conn.workspace.skillPack.version}</code> · <code>{conn.endpoint}</code>
                </p>
                <ActiveProviders providers={conn.providers} />
                <SetupSteps folders={folders} onFolders={setFolders} />
              </div>
            </details>
          )}
          {conn && (conn.studio || studioEnabled) && (
            <details className="studio-readiness" name="desk-ledger">
              <summary>{t("Studio setup", "Thiết lập studio")}</summary>
              <StudioSetup studio={conn.studio} providers={conn.providers} claudeEnabled={claudeEnabled} codexEnabled={codexEnabled} commands={commands} liveCodexRender={conn.liveCodexRender} />
            </details>
          )}
          {conn && !studioEnabled && !conn.shotPlans && (
            // what this connection can do now, and the one step that unlocks what is missing
            <p className="muted" data-next-step>
              {t("Connected for", "Đã kết nối để dùng")} {[t("films", "phim"), ...(conn.materials ? [t("scripts", "kịch bản")] : []), ...(conn.shotPlanStore ? [t("saved shot plans, preview and MP4", "kế hoạch cảnh quay đã lưu, xem trước và MP4")] : []), ...(conn.resources ? [t("resources", "tài nguyên")] : [])].join(", ")}.{" "}
              {conn.chat
                ? t("This companion offers no shot plans; update Draw Your Life and start it again for preview and MP4.", "Trình đồng hành này không có kế hoạch cảnh quay; hãy cập nhật Draw Your Life rồi chạy lại để xem trước và xuất MP4.")
                : conn.shotPlanStore
                  ? t("Asking the agent for a new shot plan needs chat: sign in to Antigravity (agy) or Claude Code (claude), or set up Codex from Workspace, then restart the companion and connect again.", "Nhờ trợ lý lập kế hoạch cảnh quay mới cần trò chuyện: hãy đăng nhập Antigravity (agy) hoặc Claude Code (claude), hoặc thiết lập Codex trong Không gian, rồi chạy lại trình đồng hành và kết nối lại.")
                  : t("This companion offers shot plans only with chat. Update Draw Your Life and start it again to use saved shot plans, preview and MP4 without chat, or sign in to Antigravity (agy) or Claude Code (claude), or set up Codex from Workspace, then restart the companion and connect again.", "Trình đồng hành này chỉ có kế hoạch cảnh quay khi có trò chuyện. Hãy cập nhật Draw Your Life rồi chạy lại để dùng kế hoạch đã lưu, xem trước và MP4 mà không cần trò chuyện, hoặc đăng nhập Antigravity (agy) hay Claude Code (claude), hoặc thiết lập Codex trong Không gian, rồi chạy lại trình đồng hành và kết nối lại.")}
            </p>
          )}
          {!conn && (
            <>
              <div className={styles.welcomeArt} aria-hidden="true" />
              <p className="local-connect-intro">{t("Run pnpm studio in the project folder, then paste the connection code below.", "Chạy pnpm studio trong thư mục dự án, rồi dán mã kết nối bên dưới.")}</p>
              <form
                className="proto-connect"
                onSubmit={(e) => {
                  e.preventDefault();
                  void connect();
                }}
              >
                <div className="field">
                  <label htmlFor={`${id}-code`}>{t("Connection code", "Mã kết nối")}</label>
                  <input id={`${id}-code`} type="password" aria-describedby={`${id}-connection-status`} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} />
                </div>
                <button type="submit" className="btn-primary" disabled={status === "connecting" || !code.trim()}>
                  {status === "connecting" ? t("Connecting…", "Đang kết nối…") : status === "unavailable" ? t("Try again", "Thử lại") : t("Connect", "Kết nối")}
                </button>
                <details className="setup-advanced" open={status === "bad-endpoint" || status === "unavailable" || undefined}>
                  <summary>{t("Companion address", "Địa chỉ trình đồng hành")}</summary>
                  <div className="field">
                    <label htmlFor={`${id}-endpoint`}>{t("Companion address", "Địa chỉ trình đồng hành")}</label>
                    <input id={`${id}-endpoint`} type="text" value={endpointText} onChange={(e) => setEndpointText(e.target.value)} autoComplete="off" spellCheck={false} />
                  </div>
                </details>
                {status === "unavailable" && loopbackLink && <a className={styles.recovery} href={loopbackLink}>
                  {t("Open studio at 127.0.0.1", "Mở studio tại 127.0.0.1")}
                </a>}
              </form>
              <details className="setup-first local-start-guide" open={status === "disconnected" || status === "unavailable" || undefined}>
                <summary>{t("First launch or connection help", "Chạy lần đầu hoặc trợ giúp kết nối")}</summary>
                <SetupSteps folders={folders} onFolders={setFolders} />
              </details>
            </>
          )}
          {/* The sharing truth rides with the connection, so the desk keeps two bands above the film, not three. */}
            <div className="proto-banner proto-banner-compact" data-real="true">
              <span role="note">{t("Local film files", "Tệp phim trên máy")}</span>
              <details className="banner-sharing" name="desk-ledger">
                <summary>{t("Sharing", "Chia sẻ")}</summary>
                <p role="note">
                  {t(
                    "Film files and finished videos live in your local workspace. Send shares the previewed prompt with your chosen provider. The video engine receives the inputs listed in the review. Claude Code and Codex can run commands during rendering.",
                    "Tệp phim và video đã hoàn thành nằm trong không gian trên máy. Nút Gửi chia sẻ yêu cầu đã xem trước với nhà cung cấp đã chọn. Công cụ dựng nhận đầu vào được liệt kê ở bước xem lại. Claude Code và Codex có thể chạy lệnh trong khi dựng.",
                  )}
                </p>
              </details>
            </div>
        </section>

        {conn && (
          <section className="proto-section local-desk" aria-labelledby={`${id}-${libraryMode ? "library" : conn.episodes ? "opened" : "films"}`}>
            {libraryMode ? <FilmLibrary id={`${id}-library`} conn={conn} films={conn.workspace.films} project={filmContext} episodes={episodes}
              notice={creationNotice} onHistory={showHistory} onOpenFilm={(film) => void open(film, "browse")} onOpenEpisode={(film) => void open(film)}
              onCreate={newFilm} onRename={conn.renameFilms ? startRename : undefined} /> : (
            <div className={`${opened ? "local-board is-open" : "local-board"}${conn.episodes ? ` ${styles.episodeBoard}` : ""}${studioFlow ? ` ${styles.studioBoard}` : ""}`}>
              {!conn.episodes && (
              <div className="local-shelf">
                <div className="proto-heading-row">
                  <h2 id={`${id}-films`}>{t("Films", "Phim")}</h2>
                  {roots.length > 0 && (
                    <>
                      {/* On a phone the shelf is one native picker; opening happens on selection. */}
                      <div className="local-film-picker">
                        <label>
                          <span className="visually-hidden">{t("Open film", "Mở phim")}</span>
                          <select
                            aria-label={t("Open film", "Mở phim")}
                            value={project?.id ?? ""}
                            onChange={(event) => {
                              const f = roots.find((x) => x.id === event.target.value);
                              if (f) void open(f);
                            }}
                          >
                            <option value="" disabled>{t("Open a film…", "Mở một phim…")}</option>
                            {roots.map((f) => (
                              <option key={f.id} value={f.id}>{f.title}</option>
                            ))}
                          </select>
                        </label>
                      </div>
                    </>
                  )}
                  <button type="button" className="btn-primary" onClick={() => newFilm()}>
                    <NewFilmMark />
                    {t("New film", "Phim mới")}
                  </button>
                </div>
                {creationNotice}
                {conn.workspace.films.length === 0 ? (
                  <p className="proto-empty">{t("This workspace has no films yet.", "Không gian này chưa có phim nào.")}</p>
                ) : (
                  <ul className="local-films">
                    {roots.map((f) => (
                      <li key={f.id}>
                        <button type="button" className={`local-film${project?.id === f.id ? " is-open" : ""}`} aria-pressed={project?.id === f.id} aria-label={t(`Open ${f.title}`, `Mở ${f.title}`)} onClick={() => void open(f)}>
                          <span className="local-film-title">{f.title}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              )}
            {opened ? (
              <>
                <article className="film-room" aria-labelledby={`${id}-opened`}>
                  {/* keyed: the title and the text arrive when the film changes, never on a refresh or a poll */}
                  <div className="film-room-head" data-screening-heading={tab === "details" || undefined} key={opened.id}>
                    {conn.episodes && project && <div className={styles.episodeBack}>
                      {studioFlow && tab === "resources" ? <LibraryBack label={t("Back to production", "Về sản xuất")} onClick={() => showEpisodeTab("video")} />
                        : studioFlow && tab === "video" ? <LibraryBack label={t("Episode overview", "Tổng quan tập")} onClick={() => {
                          setTab("details");
                          requestAnimationFrame(() => document.getElementById(`${id}-panel-details`)?.focus());
                        }} />
                          : <LibraryBack label={t(`Episodes in ${project.title}`, `Các tập trong ${project.title}`)} onClick={() => void open(project, "browse")} />}
                    </div>}
                    <h3 id={`${id}-opened`} className="local-film-title" tabIndex={-1}>
                      {opened.title}
                    </h3>
                    {!studioFlow && studioEnabled && (
                      <button type="button" className="btn-small film-tools-toggle" aria-expanded={filmToolsOpen} onClick={() => {
                        if (filmToolsOpen) {
                          if (tab !== "details" && tab !== "video") setTab(conn.episodes ? "details" : "video");
                          setAgentOpen(false);
                        }
                        setFilmToolsOpen(!filmToolsOpen);
                      }}>{t("Film tools", "Công cụ phim")}</button>
                    )}
                  </div>
                  {!studioFlow && <div className="film-tabs" role="tablist" aria-label={t("Working views of this film", "Các khung làm việc của phim này")}>
                    {conn.episodes && (
                      <button type="button" role="tab" aria-selected={tab === "details"} aria-controls={`${id}-panel-details`}
                        id={`${id}-tab-details`} tabIndex={tab === "details" ? 0 : -1} data-tab="details"
                        onClick={() => { setTab("details"); setFilmToolsOpen(false); setAgentOpen(false); }} onKeyDown={filmTabKey}>
                        {t("Overview", "Tổng quan")}
                      </button>
                    )}
                    {conn.jobs.length > 0 && (
                      <button type="button" role="tab" aria-selected={tab === "video"} aria-controls={`${id}-panel-video`}
                        id={`${id}-tab-video`} tabIndex={tab === "video" ? 0 : -1} data-tab="video"
                        onClick={() => setTab("video")} onKeyDown={filmTabKey}>
                        {t("Make video", "Làm video")}
                      </button>
                    )}
                    <button
                      type="button"
                      role="tab"
                      hidden={!showFilmTools}
                      aria-selected={tab === "brief"}
                      aria-controls={`${id}-panel-brief`}
                      id={`${id}-tab-brief`}
                      tabIndex={tab === "brief" ? 0 : -1}
                      data-tab="brief"
                      onClick={() => setTab("brief")}
                      onKeyDown={(e) => filmTabKey(e as unknown as ReactKeyboardEvent<HTMLButtonElement>)}
                    >
                      {t("Brief", "Tóm tắt")}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      hidden={!showFilmTools}
                      aria-selected={tab === "script"}
                      aria-controls={`${id}-panel-script`}
                      id={`${id}-tab-script`}
                      tabIndex={tab === "script" ? 0 : -1}
                      data-tab="script"
                      onClick={() => setTab("script")}
                      onKeyDown={(e) => filmTabKey(e as unknown as ReactKeyboardEvent<HTMLButtonElement>)}
                    >
                      {t("Script", "Kịch bản")}
                    </button>
                    {conn.shotPlanStore && (
                      <button
                        type="button"
                        role="tab"
                        hidden={!showFilmTools}
                        aria-selected={tab === "plans"}
                        aria-controls={`${id}-panel-plans`}
                        id={`${id}-tab-plans`}
                        tabIndex={tab === "plans" ? 0 : -1}
                        data-tab="plans"
                        onClick={() => setTab("plans")}
                        onKeyDown={(e) => filmTabKey(e as unknown as ReactKeyboardEvent<HTMLButtonElement>)}
                      >
                        {t("Shot plan", "Kế hoạch cảnh quay")}
                      </button>
                    )}
                    {conn.resources && (
                      <button
                        type="button"
                        role="tab"
                        hidden={!showFilmTools}
                        aria-selected={tab === "resources"}
                        aria-controls={`${id}-panel-resources`}
                        id={`${id}-tab-resources`}
                        tabIndex={tab === "resources" ? 0 : -1}
                        data-tab="resources"
                        onClick={() => setTab("resources")}
                        onKeyDown={(e) => filmTabKey(e as unknown as ReactKeyboardEvent<HTMLButtonElement>)}
                      >
                        {t("Resources", "Tài nguyên")}
                      </button>
                    )}
                    <button
                      type="button"
                      role="tab"
                      hidden={!showFilmTools}
                      aria-selected={tab === "preview"}
                      aria-controls={`${id}-panel-preview`}
                      id={`${id}-tab-preview`}
                      tabIndex={tab === "preview" ? 0 : -1}
                      data-tab="preview"
                      onClick={() => setTab("preview")}
                      onKeyDown={(e) => filmTabKey(e as unknown as ReactKeyboardEvent<HTMLButtonElement>)}
                    >
                      {t("Preview", "Xem trước")}
                    </button>
                    {conn.chat && showFilmTools && tab !== "details" && (
                      <button
                        type="button"
                        ref={agentOpener}
                        className="btn-small desk-agent-open"
                        aria-expanded={agentOpen}
                        aria-controls={`${id}-agent`}
                        onClick={toggleAgent}
                      >
                        <LoupeMark />
                        {agentOpen ? t("Hide agent", "Ẩn trợ lý") : t("Agent chat", "Trò chuyện trợ lý")}
                      </button>
                    )}
                  </div>}
                  {!studioFlow && tab !== "details" && (!studioEnabled || tab !== "video") && <p className="film-overview" data-film-overview>
                    <span className="chip">{
                      opened.brief.trim() ? t("Brief: written", "Tóm tắt: đã có") : t("Brief: none", "Tóm tắt: chưa có")
                    }</span>
                    <span className="chip">{
                      conn.materials ? t("Scripts: usable", "Kịch bản: dùng được") : t("Scripts: not offered", "Kịch bản: không có")
                    }</span>
                    <span className="chip">{
                      conn.shotPlanStore ? t("Shot plans: usable", "Kế hoạch cảnh quay: dùng được") : t("Shot plans: not offered", "Kế hoạch cảnh quay: không có")
                    }</span>
                    <span className="chip">{
                      conn.resources ? t("Resources: usable", "Tài nguyên: dùng được") : t("Resources: not offered", "Tài nguyên: không có")
                    }</span>
                    <span className="chip">{
                      conn.chat ? t("Agent chat: available", "Trò chuyện trợ lý: có") : t("Agent chat: off", "Trò chuyện trợ lý: tắt")
                    }</span>
                    {selectedPlan ? (
                      <span className="chip">{t("Preview and MP4 export: from the shot plan", "Xem trước và xuất MP4: từ kế hoạch cảnh quay")}</span>
                    ) : (
                      <span className="chip chip-warn">{
                        t("Assembly and export: not in this workspace", "Ghép hình và xuất phim: chưa hỗ trợ trong không gian này")
                      }</span>
                    )}
                  </p>}

                  {conn.episodes && (
                    <div className={styles.screeningPanel} role={studioFlow ? undefined : "tabpanel"} id={`${id}-panel-details`} aria-labelledby={studioFlow ? undefined : `${id}-tab-details`} tabIndex={studioFlow ? -1 : undefined} hidden={tab !== "details"}>
                      {tab === "details" && <EpisodeDetails key={`${session.current}:${opened.id}`} conn={conn} episodeId={opened.id} title={opened.title} brief={opened.brief} outputFormat={opened.outputFormat}
                        script={selected} shotPlan={planSelection?.filmId === opened.id ? selectedPlan : undefined}
                        onScript={!studioFlow && conn.materials ? () => showEpisodeTab("script") : undefined}
                        onShotPlan={!studioFlow && conn.shotPlanStore ? () => showEpisodeTab("plans") : undefined}
                        onChat={trackChat} ideas={<StoryIdeas endpoint={conn.endpoint} code={conn.code} filmId={opened.id} available={conn.chat} showHeading={false}
                          onChat={trackChat} onFilmCreated={openCreatedFilm} />}
                        onProduction={conn.jobs.length ? () => showEpisodeTab("video") : undefined} />}
                    </div>
                  )}
                  {!studioFlow && <>
                  <div role="tabpanel" id={`${id}-panel-brief`} aria-labelledby={`${id}-tab-brief`} hidden={tab !== "brief"} data-film-brief="brief">
                    {opened.brief ? (
                      <>
                        <p className="proto-version">{t("Stored at", "Lưu tại")} <code>films/{opened.id}/brief.md</code></p>
                        <pre key={opened.id} className="local-film-brief film-brief-text">{opened.brief}</pre>
                      </>
                    ) : (
                      <p className="proto-empty">{t("The brief is empty.", "Tóm tắt đang trống.")}</p>
                    )}
                    {/* the Story step: brainstorm with this film's brief, and start a new film from an idea */}
                    {conn.chat && <StoryIdeas key={`ideas:${session.current}:${opened.id}`} endpoint={conn.endpoint} code={conn.code} filmId={opened.id} onChat={trackChat} onFilmCreated={openCreatedFilm} />}
                  </div>
                  <div role="tabpanel" id={`${id}-panel-script`} aria-labelledby={`${id}-tab-script`} hidden={tab !== "script"}>
                    {conn.materials && (
                      <FilmScript
                        key={`script:${session.current}:${opened.id}`}
                        conn={conn}
                        filmId={opened.id}
                        version={scriptVersion}
                        lastChange={lastChange}
                        onChanged={materialsChanged}
                        chatAvailable={conn.chat}
                        onPlanFromScript={conn.scriptContext && conn.shotPlans ? planFromScript : undefined}
                        onSelection={(intent) => setSelection({ filmId: opened.id, intent })}
                        nextStep={
                          conn.chat && conn.scriptTask && (
                            <button type="button" className="btn-small" onClick={askForScript}>
                              {t("Ask the agent to write a script", "Nhờ trợ lý viết kịch bản")}
                            </button>
                          )
                        }
                      />
                    )}
                  </div>
                  {conn.shotPlanStore && (
                    <div role="tabpanel" id={`${id}-panel-plans`} aria-labelledby={`${id}-tab-plans`} hidden={tab !== "plans"}>
                      {selectedPlan && (
                        <p className="action-row">
                          <button type="button" className="btn-small btn-primary" onClick={openPreview}>
                            {t("Preview & export video", "Xem trước & xuất video")}
                          </button>
                        </p>
                      )}
                      <FilmScript store="plans" key={`plan:${session.current}:${opened.id}`} conn={conn} filmId={opened.id} version={planVersion + scriptVersion} lastChange={lastPlanChange} onChanged={plansChanged} onSelection={(intent) => setPlanSelection({ filmId: opened.id, intent })} pick={tab === "plans" && planPick?.filmId === opened.id ? planPick : null} nextStep={
                        !(conn.chat && conn.shotPlans && conn.scriptContext) ? (
                          // storage only: saved plans still work; only asking the agent for a new one needs chat
                          <span className="muted" data-plan-empty>{conn.manualShotPlans
                            ? t("Choose a saved shot plan revision below to preview and export it. If none is listed, write one yourself below, no chat needed; the agent can also write one from a script once film chat is set up.", "Hãy chọn một phiên bản kế hoạch cảnh quay đã lưu bên dưới để xem trước và xuất video. Nếu không có, hãy tự viết một kế hoạch bên dưới, không cần trò chuyện; trợ lý cũng có thể lập kế hoạch từ kịch bản khi đã thiết lập trò chuyện phim.")
                            : t("Choose a saved shot plan revision below to preview and export it. If none is listed, this workspace has no saved shot plan yet: the agent writes one from a script, which needs film chat. Sign in to Antigravity (agy) or Claude Code (claude), or set up Codex, then restart the companion and connect again.", "Hãy chọn một phiên bản kế hoạch cảnh quay đã lưu bên dưới để xem trước và xuất video. Nếu không có, không gian này chưa có kế hoạch nào: trợ lý lập kế hoạch từ kịch bản, việc này cần trò chuyện phim. Hãy đăng nhập Antigravity (agy) hoặc Claude Code (claude), hoặc thiết lập Codex, rồi chạy lại trình đồng hành và kết nối lại.")}</span>
                        ) : selected ? (
                          <button type="button" className="btn-small" onClick={() => planFromScript(selected)}>
                            {t(`Plan shots from ${selected.title} · r${selected.revision}`, `Lập kế hoạch cảnh quay từ ${selected.title} · r${selected.revision}`)}
                          </button>
                        ) : selected === null ? (
                          <>
                            <span className="muted">{t("A shot plan is made from a script this film uses. ", "Kế hoạch cảnh quay được lập từ kịch bản mà phim này dùng. ")}</span>
                            <button type="button" className="btn-small" onClick={() => setTab("script")}>
                              {t("Go to Script", "Đến mục Kịch bản")}
                            </button>
                          </>
                        ) : null
                      } />
                      {conn.manualShotPlans && <WritePlan key={`write:${session.current}:${opened.id}`} conn={conn} filmId={opened.id} version={planVersion} onChanged={plansChanged} used={selectedPlan} onUse={(materialId, revision) => setPlanPick({ filmId: opened.id, key: `${materialId}@${revision}`, nonce: crypto.randomUUID() })} onPreview={openPreview} />}
                    </div>
                  )}
                  </>}
                  {conn.resources && (!studioFlow || tab === "resources") && (
                    <div role={studioFlow ? undefined : "tabpanel"} id={`${id}-panel-resources`} aria-labelledby={studioFlow ? undefined : `${id}-tab-resources`} tabIndex={studioFlow ? -1 : undefined} hidden={tab !== "resources"}>
                      <ResourceLibraryPanel key={`resources:${session.current}`} conn={conn} onChanged={() => setResourceVersion((v) => v + 1)} />
                    </div>
                  )}
                  {conn.jobs.length > 0 && (
                    <div role={studioFlow ? undefined : "tabpanel"} id={`${id}-panel-video`} aria-labelledby={studioFlow ? undefined : `${id}-tab-video`} tabIndex={studioFlow ? -1 : undefined} hidden={tab !== "video"}>
                      {studioEnabled ? (
                        <FilmStudio key={`studio:${session.current}:${opened.id}`} conn={conn} film={opened} onChat={trackChat} onFilmCreated={openCreatedFilm}
                          resourceVersion={resourceVersion} commands={commands} onOpenResources={() => showEpisodeTab("resources")}
                          onCodexEnabled={() => setConn((current) => current && current.endpoint === conn.endpoint && current.code === conn.code && !current.jobs.includes("lemo-opuscar-codex")
                            ? { ...current, jobs: [...current.jobs, "lemo-opuscar-codex"] } : current)}
                          loadPlan={studioFlow && conn.shotPlanStore ? async () => {
                            const library = await readMaterials(conn.endpoint, conn.code, "plans");
                            if (library.kind !== "ok") return library;
                            const adopted = library.value.state === "ok" ? library.value.adoptions[opened.id] : undefined;
                            return adopted ? readRevisionText(conn.endpoint, conn.code, adopted.materialId, adopted.revision, "plans")
                              : { kind: "error", category: "no-selected-plan", status: 404 };
                          } : selectedPlan ? () => readRevisionText(conn.endpoint, conn.code, selectedPlan.materialId, selectedPlan.revision, "plans") : undefined}
                          singleFlow={studioFlow}
                          planDrafts={conn.episodes ? planDrafts.current : undefined} />
                      ) : <VideoJobs key={`video:${session.current}:${opened.id}`} conn={conn} filmId={opened.id} onChat={trackChat} outputFormat={opened.outputFormat} />}
                    </div>
                  )}
                  {!studioFlow && <div role="tabpanel" id={`${id}-panel-preview`} aria-labelledby={`${id}-tab-preview`} hidden={tab !== "preview"}>
                    {selectedPlan ? (
                      <FilmPreviewStage
                        key={`preview:${session.current}:${opened.id}:${selectedPlan.materialId}@${selectedPlan.revision}:${selected?.materialId ?? "none"}@${selected?.revision ?? 0}`}
                        resources={conn.resources}
                        resourceVersion={resourceVersion}
                        accepted={lastAccepted?.kind === "accept" ? lastAccepted : null}
                        onAskScene={conn.sceneTask ? (n) => { setSceneRequest({ uid: crypto.randomUUID(), shotNumber: n }); showAgent(); } : undefined}
                        conn={conn}
                        filmId={opened.id}
                        plan={selectedPlan}
                        filmTitle={opened.title}
                        filmBrief={opened.brief}
                        selectedScript={selected}
                        drafts={conn.productionDrafts ? { workspaceId: conn.workspace.id } : null}
                      />
                    ) : (
                      <div className="preview-stage" role="note" aria-label={t("Preview is not connected", "Xem trước chưa nối")}>
                        <strong>{t("Preview: not connected", "Xem trước: chưa nối")}</strong>
                        <p className="muted">{conn.shotPlanStore
                          ? t("Preview and MP4 export start from the shot plan this film uses. Choose one on the Shot plan tab.", "Xem trước và xuất MP4 bắt đầu từ kế hoạch cảnh quay mà phim này dùng. Hãy chọn một kế hoạch ở mục Kế hoạch cảnh quay.")
                          : t("Preview and MP4 export start from a shot plan, and this companion offers none. Update Draw Your Life and start the companion again.", "Xem trước và xuất MP4 bắt đầu từ kế hoạch cảnh quay, và trình đồng hành này không có. Hãy cập nhật Draw Your Life rồi chạy lại trình đồng hành.")}</p>
                      </div>
                    )}
                  </div>}
                </article>
                {!studioFlow && opened && (
                  <aside id={`${id}-agent`} hidden={!showFilmTools || tab === "details"} ref={(n) => { agentPanel.current = n; }} className={`desk-agent${agentOpen ? " drawer-open" : ""}`} aria-label={t("Agent chat", "Trò chuyện trợ lý")} tabIndex={-1}>
                    <div className="desk-agent-head">
                      <button type="button" className="btn-small desk-agent-close" onClick={() => { setAgentOpen(false); agentOpener.current?.focus(); }}>
                        {t("Close agent", "Đóng trợ lý")}
                      </button>
                    </div>
                    {conn.chat && (
                      <CodexChat key={`${session.current}:${opened.id}`} endpoint={conn.endpoint} code={conn.code} filmId={opened.id} onChat={(c) => (activeChat.current = c)} onMaterialsChanged={conn.materials ? materialsChanged : undefined} scriptContext={conn.scriptContext} onPlansChanged={conn.shotPlans ? plansChanged : undefined} planRequest={planRequest?.filmId === opened.id ? planRequest : null} onPlanRequestConsumed={() => setPlanRequest(null)} scriptTask={conn.scriptTask} scriptRequest={scriptRequest} onScriptRequestConsumed={() => setScriptRequest(null)} selected={selected} onPlanShots={selected && conn.shotPlans && conn.scriptContext ? () => planFromScript(selected) : undefined} onOpenPlans={() => { setTab("plans"); setAgentOpen(false); }} signInCommand={commands.login} providers={conn.providers} defaultProvider={conn.defaultProvider} sceneTask={conn.sceneTask} sceneCast={conn.sceneCast} libraryVersion={resourceVersion} sceneRequest={sceneRequest} onSceneRequestConsumed={() => setSceneRequest(null)} onSceneAccepted={conn.sceneTask ? (op) => { setLastAccepted(op); setResourceVersion((v) => v + 1); } : undefined} />
                    )}
                    {!conn.chat && (
                      <div className="film-chat-off">
                        <p className="muted">{t("Film chat is off: the companion found no signed-in Antigravity (agy) or Claude Code (claude), and no Codex sign-in folder was given. Sign in to one, stop the companion and start it again, then connect again:", "Trò chuyện phim đang tắt: trình đồng hành không thấy Antigravity (agy) hay Claude Code (claude) đã đăng nhập, và không có thư mục đăng nhập Codex. Hãy đăng nhập một công cụ, dừng rồi chạy lại trình đồng hành, rồi kết nối lại:")}</p>
                        <CopyCommand command={commands.start} label={t("start the companion", "chạy trình đồng hành")} />
                        <p className="muted">{t("For Codex, with its sign-in folder:", "Với Codex, kèm thư mục đăng nhập:")}</p>
                        <CopyCommand command={commands.startCodex} label={t("start the companion with Codex", "chạy trình đồng hành với Codex")} />
                      </div>
                    )}
                  </aside>
                )}
              </>
            ) : (
            <p className="film-desk-empty">{studioEnabled
              ? t("Start a new film or open one to plan, choose a look, and render with Lemo.", "Tạo hoặc mở phim để lập kế hoạch, chọn phong cách và dựng bằng Lemo.")
              : conn.workspace.films.length === 0 ? t("Create your first film to work on it here.", "Tạo phim đầu tiên để làm việc ở đây.") : t("Open a film to work on it here.", "Mở một phim để làm việc ở đây.")}</p>
            )}
            </div>
            )}
          </section>
        )}
      </main>
      {form && conn && (
        <FilmForm
          draft={draft}
          mode={renaming ? "rename" : episodeParent ? "episode" : conn.episodes ? "collection" : "film"}
          onDraft={setDraft}
          onCancel={() => setForm(false)}
          send={async () => {
            const s = session.current;
            if (renaming) {
              const renamed = await renameFilm(conn.endpoint, conn.code, renaming.id, draft.title, renaming.title);
              if (s !== session.current) return null;
              if (renamed.kind === "ok") {
                updateFilm(renamed.value);
                setForm(false);
                setRenaming(null);
                setDraft({ title: "", brief: "" });
                return null;
              }
              if (renamed.kind === "error" && renamed.category === "title-conflict") return t("The title changed elsewhere. Close this dialog and refresh the film list.", "Tên đã thay đổi ở nơi khác. Đóng hộp thoại và làm mới danh sách phim.");
              return t("Could not confirm the rename. Check film history before trying again.", "Chưa xác nhận được việc đổi tên. Hãy kiểm tra lịch sử phim trước khi thử lại.");
            }
            const r = await createFilm(conn.endpoint, conn.code, draft, episodeParent ? { parentId: episodeParent, outputFormat: draft.outputFormat ?? "standard" } : conn.episodes ? { kind: "collection" } : undefined);
            // the connection was closed meanwhile: its answer is not shown, and nothing follows from it
            if (s !== session.current) return null;
            if (r.kind === "ok") {
              setForm(false);
              setDraft({ title: "", brief: "" });
              await refresh();
              // the refresh may have been answered after a disconnect: nothing more for an old session
              if (s === session.current) await open(r.value, "new");
              return null;
            }
            if (r.kind === "unknown") {
              // the text stays in the form's draft; nothing is retried automatically
              setForm(false);
              setUncertain(true);
              return null;
            }
            if (r.kind === "error" && r.category === "bad-request") return t("The companion refused this title or brief. Check the title is not blank.", "Trình đồng hành từ chối tên hoặc tóm tắt này. Hãy kiểm tra tên không để trống.");
            if (r.kind === "error" && r.category === "create-failed") return t("The companion reports the film could not be created; nothing was published.", "Trình đồng hành báo không tạo được phim; không có gì được xuất bản.");
            if (r.kind === "error") return t("The companion refused this request; the film was not created.", "Trình đồng hành từ chối yêu cầu này; phim chưa được tạo.");
            setForm(false);
            failed(r);
            return null;
          }}
        />
      )}
    </div>
  );
}

// The new-film form in an app dialog. The text is the caller's draft, so it survives errors and a lost answer;
// Cancel or Esc before sending sends nothing.
type FilmFormDraft = { title: string; brief: string; outputFormat?: EpisodeFormat };

function FilmForm({ draft, mode, onDraft, onCancel, send }: { readonly draft: FilmFormDraft; readonly mode: "film" | "collection" | "episode" | "rename"; readonly onDraft: (d: FilmFormDraft) => void; readonly onCancel: () => void; readonly send: () => Promise<string | null> }) {
  const { t } = useUi();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const busy = useRef(false);

  useEffect(() => {
    const el = dialog.current!;
    // Whoever opened this dialog gets focus back, even when React removes the element itself.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
    titleField.current?.focus();
    const onCancelEvent = (e: Event) => {
      e.preventDefault();
      if (!busy.current) cancelRef.current();
    };
    el.addEventListener("cancel", onCancelEvent);
    return () => {
      el.removeEventListener("cancel", onCancelEvent);
      if (el.open && typeof el.close === "function") el.close();
      opener?.focus();
    };
  }, []);

  return (
    <dialog ref={dialog} className="app-dialog proto-form" aria-labelledby={`${id}-heading`}>
      <form
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy.current) return;
          if (draft.title.trim() === "") {
            setError(mode === "episode" ? t("Give the episode a title.", "Hãy đặt tên cho tập phim.") : t("Give the film a title.", "Hãy đặt tên cho phim."));
            return titleField.current?.focus();
          }
          busy.current = true;
          setSending(true);
          setError(null);
          const problem = await send();
          busy.current = false;
          setSending(false);
          if (problem) setError(problem);
        }}
      >
        <h2 id={`${id}-heading`} className="app-dialog-heading">
          {mode === "rename" ? t("Rename", "Đổi tên") : mode === "episode" ? t("New episode", "Tập mới") : t("New film", "Phim mới")}
        </h2>
        <div className="field">
          <label htmlFor={`${id}-title`}>{t("Title", "Tên phim")}</label>
          <input ref={titleField} id={`${id}-title`} type="text" value={draft.title} onChange={(e) => onDraft({ ...draft, title: e.target.value })} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} />
        </div>
        {mode !== "rename" && <div className="field">
          <label htmlFor={`${id}-brief`}>{mode === "collection" ? t("Film concept", "Ý tưởng phim") : t("Brief", "Tóm tắt")}</label>
          <textarea id={`${id}-brief`} rows={6} value={draft.brief} onChange={(e) => onDraft({ ...draft, brief: e.target.value })} />
        </div>}
        {mode === "episode" && <div className="field">
          <label htmlFor={`${id}-format`}>{t("Output format", "Định dạng đầu ra")}</label>
          <select id={`${id}-format`} className="bounded-select" value={draft.outputFormat ?? "standard"} onChange={(event) => {
            if (isEpisodeFormat(event.target.value)) onDraft({ ...draft, outputFormat: event.target.value });
          }}>
            <option value="standard">{t("Standard · 60s · 16:9", "Tiêu chuẩn · 60 giây · 16:9")}</option>
            <option value="shorts">{t("YouTube Shorts · 30s · 9:16", "YouTube Shorts · 30 giây · 9:16")}</option>
          </select>
        </div>}
        {error && (
          <p id={`${id}-error`} className="proto-error" role="alert">
            {error}
          </p>
        )}
        {mode !== "rename" && <p className="proto-impact">
          {mode === "episode"
            ? t("This episode has its own brief, plan and videos.", "Tập này có tóm tắt, kế hoạch và video riêng.")
            : mode === "collection"
              ? t("Add your episodes to this film after creating it.", "Thêm các tập sau khi tạo phim.")
              : t("Creates a new film folder with exactly this text. Existing films are not changed.", "Tạo một thư mục phim mới với đúng nội dung này. Các phim đã có không bị thay đổi.")}
        </p>}
        <div className="action-row">
          <button type="submit" className="btn-primary" disabled={sending} aria-busy={sending}>
            {mode === "rename" ? (sending ? t("Saving…", "Đang lưu…") : t("Save title", "Lưu tên"))
              : sending ? t("Creating…", "Đang tạo…") : mode === "episode" ? t("Create episode", "Tạo tập") : t("Create film", "Tạo phim")}
          </button>
          <button type="button" disabled={sending} onClick={() => cancelRef.current()}>
            {t("Cancel", "Huỷ")}
          </button>
        </div>
      </form>
    </dialog>
  );
}

// The app's mark: a page with its corner cut.
function BrandMark({ size = 22 }: { readonly size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size * 0.8} viewBox="0 0 30 24" aria-hidden="true" focusable="false">
      <path d="M2 4h19l7 7v11H2z" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="miter" />
    </svg>
  );
}
