"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useUi, type Translate } from "../../../lib/language";
import { SceneCandidatePanel } from "./scene-candidate";
import type { Rasterize } from "../../../lib/rig-render";
import { castComplete, readResources, sameCast, type CastRef, type CastRefs, type CastRole, type ResourceLibrary, type ResourceOperation } from "../../../lib/film-companion";
import { deriveCast, ShotCastPicker, type CastChoice } from "./shot-cast";
import { closeChat, previewTurn, PROVIDER_NAMES, type ChatProvider, readChat, readMaterials, sendTurn, startChat, stopTurn, type Chat, type ChatPreview, type ChatProblem, type ChatTask, type ChatTurn, type ReplyLanguage, type Result, type ScriptOperation } from "../../../lib/film-companion";
import { CopyCommand } from "./connect-setup";
import { LoupeMark } from "./desk-marks";
import { ImportScript } from "./script-panel";
import { stagingWarnings, timelineRepairPrompt, type FilmMetrics, type Issue } from "@dyl/timeline";
import { readTimelineDocument, type TimelineDocument } from "../../../lib/timeline-document";
import { measureFilmInSteps } from "../../../lib/timeline-render";

// Text chat about the opened film with an installed CLI (Antigravity, Claude Code or Codex), through the film companion. Nothing is sent before the
// owner previews exactly what will be shared and presses Send. The chat lives in the companion's memory only; this
// component keeps just its id. Every answer is fenced to this mounted component and this chat: after unmount (another
// film, disconnect, leaving the page) nothing more is shown or sent from here.

const POLL_MS = 700;
// How close to the end of the history still counts as reading the latest message.
const FOLLOW_PX = 48;

function problemText(t: Translate, p: ChatProblem | null, who: string): string {
  switch (p) {
    case "missing-runtime":
      return t(`${who} is not installed on this computer, or the companion cannot find it.`, `Máy này chưa cài ${who}, hoặc trình đồng hành không tìm thấy nó.`);
    case "sign-in-needed":
      return t(`${who} is not signed in for film chat. Sign in with this command in your terminal, then start a new chat.`, `${who} chưa đăng nhập cho trò chuyện phim. Hãy đăng nhập bằng lệnh này trong terminal, rồi bắt đầu cuộc mới.`);
    case "limit":
      return t(`${who} reports a usage limit. Try again later.`, `${who} báo đã chạm giới hạn sử dụng. Hãy thử lại sau.`);
    case "unsupported-profile":
      return t(`${who} did not keep to the text-only setup (it asked for a tool or its restrictions did not check out), so the chat was stopped.`, `${who} không giữ đúng chế độ chỉ văn bản (nó yêu cầu công cụ hoặc các giới hạn không đạt kiểm tra), nên cuộc trò chuyện đã dừng.`);
    case "unknown":
      return t(`${who} stopped answering, so what happened last is unknown.`, `${who} ngừng trả lời, nên không rõ điều gì đã xảy ra sau cùng.`);
    case "closed":
      return t("This chat was ended.", "Cuộc trò chuyện này đã kết thúc.");
    case "failed":
    case null:
      return t(`${who} could not complete this.`, `${who} không hoàn tất được việc này.`);
  }
}

function outcomeText(t: Translate, turn: ChatTurn, importable: boolean, who: string): string {
  switch (turn.outcome) {
    case "running":
      return t(`${who} is answering…`, `${who} đang trả lời…`);
    case "stopping":
      return t(`Stopping… waiting for ${who} to confirm.`, `Đang dừng… chờ ${who} xác nhận.`);
    case "completed":
      return importable ? t(`Suggestion from ${who} — not saved unless you import it.`, `Gợi ý từ ${who} — không được lưu trừ khi bạn nhập nó.`) : t(`Suggestion from ${who} — not saved.`, `Gợi ý từ ${who} — không được lưu.`);
    case "interrupted":
      return t(`Stopped. ${who} confirmed it stopped.`, `Đã dừng. ${who} xác nhận đã dừng.`);
    case "unknown":
      return t(`Outcome unknown: ${who} did not confirm how this ended.`, `Không rõ kết quả: ${who} không xác nhận việc này kết thúc thế nào.`);
    case "failed":
      return problemText(t, turn.problem, who);
  }
}

const taskName = (t: Translate, task: ChatTask | null) => (task === "scene-data" ? t("Shot motion", "Chuyển động shot") : task === "shot-plan" ? t("Plan shots", "Lập kế hoạch cảnh quay") : task === "script" ? t("Write script", "Viết kịch bản") : task === "timeline" ? t("Film timeline", "Dòng thời gian phim") : t("Chat", "Trò chuyện"));
// Automatic repair requests offered per chat; after that the owner fixes the plan or asks in their own words.
const REPAIR_ROUNDS = 3;
const REPAIR_LEAD = "Fix these problems and reply with the whole corrected";
const languageName = (t: Translate, l: ReplyLanguage) => (l === "en" ? t("English", "Tiếng Anh") : t("Vietnamese", "Tiếng Việt"));

export function CodexChat({ endpoint, code, filmId, onChat, onMaterialsChanged, scriptContext = false, onPlansChanged, planRequest, onPlanRequestConsumed, scriptTask = false, scriptRequest = null, onScriptRequestConsumed, selected, onPlanShots, onOpenPlans, signInCommand, providers = ["codex"], defaultProvider = null, sceneTask = false, sceneCast = false, libraryVersion = 0, sceneRequest = null, onSceneRequestConsumed, onSceneAccepted, rasterize, initialMessage = "", onCompletedReply }: { readonly endpoint: string; readonly code: string; readonly filmId: string; readonly onChat: (id: string | null) => void; readonly onMaterialsChanged?: ((op: ScriptOperation) => void) | undefined; readonly scriptContext?: boolean; readonly onPlansChanged?: ((op: ScriptOperation) => void) | undefined; readonly planRequest?: { readonly filmId: string; readonly uid: string; readonly intent: { readonly materialId: string; readonly revision: number; readonly sha256: string; readonly operationId: string; readonly title: string } } | null; readonly onPlanRequestConsumed?: () => void; readonly scriptTask?: boolean; readonly scriptRequest?: string | null; readonly onScriptRequestConsumed?: () => void; readonly selected?: { readonly title: string; readonly revision: number } | null | undefined; readonly onPlanShots?: (() => void) | undefined; readonly onOpenPlans?: () => void; readonly signInCommand?: string; readonly providers?: readonly ChatProvider[]; readonly defaultProvider?: ChatProvider | null; readonly sceneTask?: boolean; readonly sceneCast?: boolean; readonly libraryVersion?: number; readonly sceneRequest?: { readonly uid: string; readonly shotNumber: number } | null; readonly onSceneRequestConsumed?: () => void; readonly onSceneAccepted?: ((op: ResourceOperation) => void) | undefined; readonly rasterize?: Rasterize; readonly initialMessage?: string; readonly onCompletedReply?: (reply: string) => void }) {
  const { t } = useUi();
  const id = useId();
  const [chat, setChat] = useState<Chat | null>(null);
  // the provider for the next chat; a started chat keeps its own
  const [provider, setProvider] = useState<ChatProvider>(defaultProvider ?? providers[0] ?? "codex");
  const who = PROVIDER_NAMES[chat?.provider ?? provider].short;
  const [message, setMessage] = useState(initialMessage);
  const [language, setLanguage] = useState<ReplyLanguage>("en");
  // the preview and the exact text and language it was made for; any edit makes it stale
  // the explicit task of the next message: an ordinary message, or the shot-plan guidance (#85)
  const [task, setTask] = useState<ChatTask | null>(null);
  // the shot a scene-data turn is about (part of what a preview was made for)
  const [shot, setShot] = useState(1);
  // the shot's cast (#98): chosen before Preview, part of what a preview was made for; derived once per shot from the
  // accepted scenes, then only the owner's edits (or a retry's recorded cast) change it
  const [castChoice, setCastChoice] = useState<CastChoice | null>(null);
  const cast: CastRefs = castChoice?.shot === shot ? castChoice.refs : {};
  // loading until the first answer; "failed" (unreachable or not readable safely) is shown with Retry, never as loading
  const [library, setLibrary] = useState<ResourceLibrary | "loading" | { readonly failed: string }>("loading");
  const [libraryRetry, setLibraryRetry] = useState(0);
  const [preview, setPreview] = useState<{ readonly value: ChatPreview; readonly message: string; readonly language: ReplyLanguage; readonly task: ChatTask | null; readonly shot: number; readonly cast: CastRefs } | null>(null);
  // the completed scene-data turn shown as a candidate scene, and the last acceptance's notice
  const [sceneTurn, setSceneTurn] = useState<number | null>(null);
  const [sceneNotice, setSceneNotice] = useState<string | null>(null);
  // an acceptance in flight or with an unknown outcome: what would unmount its panel is fenced until it is known
  const [scenePending, setScenePending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // the completed turn whose reply is being imported as script text
  const [importing, setImporting] = useState<number | null>(null);
  // the open import has finished: its result stays on screen and the composer comes back
  const [importDone, setImportDone] = useState(false);
  const openImport = (turn: number | null) => {
    setImporting(turn);
    setImportDone(false);
  };
  // explicit opt-in to share the film's selected script; off by default, decided before the chat starts
  const [includeScript, setIncludeScript] = useState(false);
  // this chat has a saved shot plan: the journey's last step points at it
  const [planSaved, setPlanSaved] = useState(false);
  // The history follows new text only while the reader is at its end; reading older messages stops that until they
  // return, by scrolling or with the Latest action. Set instantly, so reduced motion needs no special case.
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [away, setAway] = useState(false);
  const toEnd = () => {
    if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  };
  const alive = useRef(true);
  const chatId = useRef<string | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const onChatRef = useRef(onChat);
  onChatRef.current = onChat;

  // An answer counts only while this component is mounted and still holds the chat it was asked about.
  const fresh = (forId: string | null) => alive.current && chatId.current === forId;
  const adopt = (c: Chat | null) => {
    chatId.current = c?.id ?? null;
    setChat(c);
    // an open import or scene candidate belongs to the previous chat's turn; a new chat starts with none open
    openImport(null);
    setSceneTurn(null);
    setSceneNotice(null);
    setScenePending(false);
    setPlanSaved(false);
    follow.current = true;
    setAway(false);
    onChatRef.current(c?.id ?? null);
  };
  const lost = (r: Result<unknown>) => {
    if (r.kind === "unknown") return t("No answer that can be trusted came back. Checking the chat…", "Không có câu trả lời đáng tin nào quay lại. Đang kiểm tra cuộc trò chuyện…");
    if (r.kind === "refused") return t("The connection code was refused. Disconnect and connect again.", "Mã kết nối bị từ chối. Hãy ngắt kết nối rồi kết nối lại.");
    if (r.kind === "error" && r.category === "context-changed") return t("The message or reply language changed after the preview. Preview again.", "Tin nhắn hoặc ngôn ngữ trả lời đã đổi sau khi xem trước. Hãy xem trước lại.");
    if (r.kind === "error" && r.category === "script-not-selected") return t("This film has no script selected. Choose one in the film's Script section, or start with the brief only.", "Phim này chưa chọn kịch bản. Hãy chọn trong mục Kịch bản của phim, hoặc bắt đầu chỉ với tóm tắt.");
    if (r.kind === "error" && r.category === "script-unavailable") return t("The film's selected script cannot be read safely. Start with the brief only, or check the script materials.", "Không thể đọc an toàn kịch bản đã chọn của phim. Hãy bắt đầu chỉ với tóm tắt, hoặc kiểm tra tư liệu kịch bản.");
    if (r.kind === "error" && r.category === "script-required") return t("Planning shots needs a chat that shares the film's selected script. End this chat and start one with the script included.", "Lập kế hoạch cảnh quay cần cuộc trò chuyện có chia sẻ kịch bản đã chọn của phim. Hãy kết thúc và bắt đầu cuộc mới có kèm kịch bản.");
    if (r.kind === "error" && r.category === "script-changed") return t("The film's selected script changed or is no longer available since this chat started, so nothing was sent. End this chat and start a new one.", "Kịch bản đã chọn của phim đã đổi hoặc không còn dùng được kể từ khi bắt đầu cuộc trò chuyện, nên không có gì được gửi. Hãy kết thúc và bắt đầu cuộc mới.");
    if (r.kind === "error" && r.category === "brief-changed") return t("The film's brief changed since this chat started. End this chat and start a new one to share the current brief.", "Tóm tắt phim đã đổi kể từ khi bắt đầu cuộc trò chuyện. Hãy kết thúc và bắt đầu cuộc mới để chia sẻ tóm tắt hiện tại.");
    if (r.kind === "error" && r.category === "chat-full") return t("This chat has reached its turn limit. End it and start a new one.", "Cuộc trò chuyện đã đạt giới hạn lượt. Hãy kết thúc và bắt đầu cuộc mới.");
    if (r.kind === "error" && r.category === "chat-not-found") return t("This chat no longer exists in the companion (it was replaced, ended or the companion restarted).", "Cuộc trò chuyện không còn trong trình đồng hành (đã bị thay, kết thúc hoặc trình đồng hành đã khởi động lại).");
    if (r.kind === "error" && r.category === "shot-not-in-plan") return t("The film's shot plan has no such shot. Choose a shot number the plan has.", "Kế hoạch cảnh quay của phim không có shot này. Hãy chọn số shot có trong kế hoạch.");
    if (r.kind === "error" && r.category === "plan-without-script") return t("This shot plan was written by hand and names no script, so scene work that needs the plan's script is not offered for it.", "Kế hoạch này được tự viết và không gắn với kịch bản nào, nên không có thao tác cảnh cần kịch bản của kế hoạch.");
    if (r.kind === "error" && r.category === "plan-not-selected") return t("This film uses no shot plan yet, so there is no shot to ask about. Choose a plan on the Shot plan tab.", "Phim chưa dùng kế hoạch cảnh quay nào nên chưa có shot để hỏi. Hãy chọn kế hoạch ở mục Kế hoạch cảnh quay.");
    if (r.kind === "error" && (r.category === "cast-invalid" || r.category === "pin-unavailable" || r.category === "revision-unavailable")) return `${r.category === "cast-invalid" ? t("A chosen cast entry is not an approved resource revision of that role. Choose the cast again.", "Một mục trong dàn diễn viên không phải bản tài nguyên đã duyệt đúng vai đó. Hãy chọn lại.") : t("A chosen cast revision is missing or changed on disk, so nothing was shared. Choose another revision or restore it.", "Một bản đã chọn bị thiếu hoặc đã đổi trên đĩa nên chưa chia sẻ gì. Hãy chọn bản khác hoặc khôi phục nó.")}${r.problems?.length ? ` (${r.problems.join("; ")})` : ""}`;
    if (r.kind === "error" && r.category === "bad-request") return t("The companion refused this message. It must not be blank or longer than 8000 characters.", "Trình đồng hành từ chối tin nhắn này. Tin nhắn không được trống hoặc dài quá 8000 ký tự.");
    return t("The companion could not answer that request.", "Trình đồng hành không trả lời được yêu cầu đó.");
  };

  useLayoutEffect(toEnd, [chat]);
  // the composer and preview change the history's height too
  const hasLog = !!chat;
  useEffect(() => {
    const el = log.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(toEnd);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasLog]);
  const latest = () => {
    follow.current = true;
    setAway(false);
    toEnd();
    // the action disappears with this click, so focus moves to what it revealed
    log.current?.focus({ preventScroll: true });
  };

  // Follow the chat while Codex works. Each poll belongs to the chat it was started for.
  const status = chat?.status;
  const watching = status === "starting" || status === "running" || status === "stopping";
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!chat || !watching) return;
    const forId = chat.id;
    const timer = setTimeout(async () => {
      const r = await readChat(endpoint, code, forId);
      if (!fresh(forId)) return;
      if (r.kind === "ok") setChat(r.value);
      else if (r.kind === "error" && r.category === "chat-not-found") {
        adopt(null);
        setNotice(lost(r));
      } else setTick((n) => n + 1); // try again; the state shown stays what was last confirmed
    }, POLL_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat, watching, tick, endpoint, code]);

  const start = async () => {
    if (busy || planningBlocked) return;
    setBusy(true);
    setNotice(null);
    // the default is the companion's own: only a different choice is sent
    const r = await startChat(endpoint, code, filmId, scriptContext && includeScript, provider !== (defaultProvider ?? providers[0]) ? provider : undefined);
    if (!fresh(null)) return;
    setBusy(false);
    if (r.kind === "ok") adopt(r.value);
    else setNotice(r.kind === "unknown" ? t("No answer that can be trusted came back; a chat may be starting. Starting again replaces it.", "Không có câu trả lời đáng tin; có thể một cuộc trò chuyện đang khởi động. Bắt đầu lại sẽ thay thế nó.") : lost(r));
  };
  // `over`: a message and task prepared by the app (a repair request), previewed exactly like a typed one
  const makePreview = async (over?: { readonly message: string; readonly task: ChatTask }) => {
    const forId = chat?.id, m = over?.message ?? message, l = language, k = over ? over.task : task, n = shot, cs = cast;
    if (!chat || !forId || busy || planningBlocked || chat.status !== "ready" || (k === "scene-data" && (!chat.script || sceneHeld))) return;
    setBusy(true);
    setNotice(null);
    const r = await previewTurn(endpoint, code, forId, m, l, k, n, k === "scene-data" ? cs : undefined);
    if (!fresh(forId)) return;
    setBusy(false);
    // kept with what it was asked for: a later change of message, language or task makes it stale
    if (r.kind === "ok") {
      setPreview({ value: r.value, message: m, language: l, task: k, shot: n, cast: cs });
      // a finished save has said its result; the exact preview needs the room
      if (importDone) openImport(null);
    } else setNotice(lost(r));
  };
  const send = async () => {
    if (!chat || busy || planningBlocked || chat.status !== "ready" || !previewCurrent || sceneHeld) return;
    const forId = chat.id, p = preview;
    setBusy(true);
    setNotice(null);
    const r = await sendTurn(endpoint, code, forId, p.value, p.message, p.language, p.task, p.shot, p.task === "scene-data" ? p.cast : undefined);
    if (!fresh(forId)) return;
    setBusy(false);
    if (r.kind === "ok") {
      // the owner's own message brings them to the end of the history
      follow.current = true;
      setAway(false);
      setChat(r.value);
      setPreview(null);
      setIntentNotice(null);
      // only the text that was sent is cleared: a next draft typed while waiting stays
      setMessage((current) => (current === p.message ? "" : current));
      return;
    }
    setNotice(lost(r));
    if (r.kind === "error" && r.category === "context-changed") setPreview(null);
    if (r.kind !== "unknown") return;
    // not refused: it may have been sent, so the chat is read again rather than sending twice
    const again = await readChat(endpoint, code, forId);
    if (!fresh(forId)) return;
    if (again.kind === "ok") {
      setChat(again.value);
      setPreview(null);
    }
  };
  const stop = async () => {
    if (!chat) return;
    const forId = chat.id;
    const r = await stopTurn(endpoint, code, forId);
    if (!fresh(forId)) return;
    if (r.kind === "ok") setChat(r.value);
    else setNotice(lost(r));
  };
  const end = async () => {
    if (!chat) return;
    const forId = chat.id;
    if (!intentRef.current) {
      setIntentNotice(null);
      setIntentBlocked(false);
      if (composePreparedByIntent.current) {
        chooseTask(null);
        setIncludeScript(false);
        composePreparedByIntent.current = false;
      }
    }
    setBusy(false);
    adopt(null);
    setPreview(null);
    const kind = await closeChat(endpoint, code, forId);
    if (!alive.current || chatId.current !== null) return;
    setNotice(kind === "ok" || kind === "error" ? null : t("The companion did not confirm the chat ended; starting a new chat replaces it.", "Trình đồng hành không xác nhận cuộc trò chuyện đã kết thúc; bắt đầu cuộc mới sẽ thay thế nó."));
  };

  // A task with an empty draft starts from a suggested message: visible and editable, and only ever sent through the
  // same Preview and Send. Leaving the task removes the suggestion if it is still untouched; typed text always stays.
  const suggested = useRef<string | null>(null);
  const chooseTask = (next: ChatTask | null) => {
    setTask(next);
    const text = next === "scene-data" ? t("Propose this shot's motion for the paper rig.", "Đề xuất chuyển động của shot này cho rig giấy.") : next === "shot-plan" ? t("Plan the shots from the selected script.", "Lập kế hoạch cảnh quay từ kịch bản đã chọn.") : next === "script" ? t("Write a first script from the brief.", "Viết bản kịch bản đầu tiên từ tóm tắt.") : next === "timeline" ? t("Write the whole film as a scene timeline from the selected script.", "Viết cả phim thành dòng thời gian cảnh từ kịch bản đã chọn.") : "";
    setMessage((now) => {
      if (now.trim() && now !== suggested.current) return now;
      suggested.current = text || null;
      return text;
    });
  };
  useEffect(() => {
    if (!scriptRequest) return;
    if (!planRequest) chooseTask("script");
    onScriptRequestConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scriptRequest]);

  const previewCurrent = preview !== null && preview.message === message && preview.language === language && preview.task === task && (task !== "scene-data" || (preview.shot === shot && sameCast(preview.cast, cast)));
  // scene Preview/Send wait for a companion that takes a chosen cast and for the three required roles
  const sceneHeld = task === "scene-data" && (!sceneCast || !castComplete(cast));
  // The approved library for the picker, read when the shot (or the library) changes. A late answer for another shot
  // is dropped; an arriving library never replaces a choice already made for this shot.
  useEffect(() => {
    if (task !== "scene-data" || !sceneCast) return;
    let cancelled = false;
    const n = shot;
    // a new read after a failure shows as loading again; a library already shown stays until the answer
    setLibrary((l) => (typeof l === "object" && "failed" in l ? "loading" : l));
    void readResources(endpoint, code).then((r) => {
      if (cancelled || !alive.current) return;
      if (r.kind !== "ok" || r.value.state !== "ok") {
        // the choice and draft stay as they are; nothing is derived from a library that was not read
        setLibrary({ failed: r.kind === "ok" ? r.value.state : r.kind === "error" ? r.category : r.kind });
        return;
      }
      const lib = r.value;
      setLibrary(lib);
      setCastChoice((c) => (c?.shot === n ? c : deriveCast(lib, filmId, n)));
    });
    return () => {
      cancelled = true;
    };
  }, [task, sceneCast, shot, libraryVersion, libraryRetry, endpoint, code, filmId]);
  // "Ask the agent" on a shot of the Preview tab: the task and the shot are set; Preview and Send stay the owner's
  // Scene data needs a chat that shares the script: before Start, sharing is ticked for the owner (who may untick it);
  // a running brief-only chat keeps working as it is and says how to get one that shares the script.
  useEffect(() => {
    if (!sceneRequest) return;
    setShot(sceneRequest.shotNumber);
    if (!chat && scriptContext) setIncludeScript(true);
    // an older companion cannot take a chosen cast: the composer says so (data-scene-cast); nothing is prepared
    if (sceneCast && chat && !chat.script) setSceneNotice(t(`This chat shares the brief only. To ask for shot ${sceneRequest.shotNumber}'s motion, end it and start a chat that also shares the selected script.`, `Cuộc trò chuyện này chỉ chia sẻ tóm tắt. Để hỏi chuyển động shot ${sceneRequest.shotNumber}, hãy kết thúc và bắt đầu cuộc trò chuyện có chia sẻ kịch bản đã chọn.`));
    else if (sceneCast) chooseTask("scene-data");
    onSceneRequestConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneRequest?.uid]);
  const canScene = sceneTask && sceneCast && !!onSceneAccepted && !!chat?.script;
  // started without the script (the owner unticked sharing): back to an ordinary message, saying why
  useEffect(() => {
    if (task !== "scene-data" || !chat || chat.script) return;
    chooseTask(null);
    setSceneNotice(t("This chat shares the brief only, so it cannot propose shot motion. End it and start a chat that also shares the selected script.", "Cuộc trò chuyện này chỉ chia sẻ tóm tắt nên không đề xuất được chuyển động shot. Hãy kết thúc và bắt đầu cuộc trò chuyện có chia sẻ kịch bản đã chọn."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat?.id, !!chat?.script, task]);
  // A planning request is checked against the current adoption before setup and again after Start.
  // Cleanup fences late reads; a failed check blocks every submit path until explicit recovery.
  const [intentNotice, setIntentNotice] = useState<string | null>(null);
  const [intentBlocked, setIntentBlocked] = useState(false);
  const composePreparedByIntent = useRef(false);
  const [validatedIntent, setValidatedIntent] = useState<string | null>(null);
  const intentRef = useRef(planRequest);
  intentRef.current = planRequest;
  const composeRef = useRef({ preview, message, language, task });
  composeRef.current = { preview, message, language, task };
  const recoverOrdinaryChat = () => {
    chooseTask(null);
    setIncludeScript(false);
    composePreparedByIntent.current = false;
    setIntentBlocked(false);
    setIntentNotice(null);
    onPlanRequestConsumed?.();
  };
  const intentKey = planRequest ? `${planRequest.uid}:${chat?.id ?? "setup"}` : null;
  const planningBlocked = intentBlocked || (!!planRequest && (!chat || !!chat.script) && validatedIntent !== intentKey);
  useEffect(() => {
    if (!planRequest || planRequest.filmId !== filmId) return;
    const request = planRequest, intent = request.intent, forChat = chat?.id ?? null;
    let cancelled = false;
    const currentRequest = () => !cancelled && alive.current && intentRef.current?.uid === request.uid && chatId.current === forChat;
    const block = (en: string, vi: string, keepRequest = false) => {
      if (!currentRequest()) return;
      setIntentBlocked(true);
      setIntentNotice(t(en, vi));
      if (!keepRequest) onPlanRequestConsumed?.();
    };
    if (!scriptContext || !onPlansChanged) {
      block("This companion cannot share scripts for shot planning. Use ordinary chat or request planning again when it is available.", "Trình đồng hành chưa hỗ trợ chia sẻ kịch bản để lập shot plan. Hãy dùng trò chuyện thường hoặc yêu cầu lại khi chức năng có sẵn.");
      return;
    }
    if (chat && (chat.status === "ended" || !chat.script)) {
      if (!chat.script) chooseTask(null);
      setIntentNotice(chat.status === "ended"
        ? t("Close this ended chat, then Start a new one to apply the planning request.", "Hãy đóng cuộc trò chuyện đã kết thúc, rồi bắt đầu cuộc mới để áp dụng yêu cầu lập shot plan.")
        : t("This chat shares the brief only, so it cannot plan shots. End this chat with the explicit End control and start a new one; the planning request then applies to the new chat.", "Cuộc trò chuyện này chỉ chia sẻ tóm tắt. Hãy dùng Kết thúc rồi bắt đầu cuộc mới để áp dụng yêu cầu lập shot plan."));
      return;
    }
    if (busy) return; // A pending preview must settle before changing its task.
    void (async () => {
      const result = await readMaterials(endpoint, code, "scripts");
      if (!currentRequest()) return;
      const materials = result.kind === "ok" && result.value.state === "ok" ? result.value : null;
      const adoption = materials?.adoptions[filmId];
      const revision = materials?.materials.find(m => m.id === intent.materialId)?.revisions.find(r => r.n === intent.revision);
      if (!adoption || adoption.materialId !== intent.materialId || adoption.revision !== intent.revision || adoption.operationId !== intent.operationId || !revision?.available || revision.sha256 !== intent.sha256) {
        block("The selected script changed or cannot be checked safely. Nothing was sent. Use ordinary chat or request planning again from the Script surface.", "Kịch bản đã chọn thay đổi hoặc chưa thể kiểm tra an toàn. Chưa gửi gì. Hãy dùng trò chuyện thường hoặc yêu cầu lại từ mục Kịch bản.");
        return;
      }
      if (chat?.script && (chat.script.materialId !== intent.materialId || chat.script.revision !== intent.revision || chat.script.sha256 !== intent.sha256)) {
        block(`This chat is pinned to ${chat.script.title} · r${chat.script.revision}, not the requested ${intent.title} · r${intent.revision}. End it explicitly to start with the requested script, or use ordinary chat.`, `Cuộc trò chuyện đang dùng ${chat.script.title} · r${chat.script.revision}, không phải ${intent.title} · r${intent.revision}. Hãy kết thúc để bắt đầu với kịch bản đã yêu cầu, hoặc dùng trò chuyện thường.`, true);
        return;
      }
      setIntentBlocked(false);
      setValidatedIntent(`${request.uid}:${forChat ?? "setup"}`);
      const compose = composeRef.current;
      const currentPreview = compose.preview && compose.preview.message === compose.message && compose.preview.language === compose.language && compose.preview.task === compose.task;
      if (currentPreview && compose.preview?.task !== "shot-plan") {
        setIntentNotice(t("Your existing preview is kept. Choose shot-plan planning in the task control and Preview again when ready.", "Bản xem trước hiện tại được giữ nguyên. Khi sẵn sàng, hãy chọn lập shot plan rồi Xem trước lại."));
      } else {
        composePreparedByIntent.current = true;
        setIncludeScript(true);
        chooseTask("shot-plan");
        setIntentNotice(t(`Planning prepared for ${intent.title} · r${intent.revision}. Start, Preview and Send remain explicit actions.`, `Đã chuẩn bị lập shot plan cho ${intent.title} · r${intent.revision}. Bạn vẫn cần chủ động Bắt đầu, Xem trước và Gửi.`));
      }
      if (chat) onPlanRequestConsumed?.();
    })();
    return () => { cancelled = true; };
    // Task and preview edits do not reapply a planning request; a new request or chat triggers the check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planRequest, chat?.id, chat?.script?.materialId, chat?.script?.revision, chat?.script?.sha256, chat?.status === "ended", busy]);
  // Planning needs a chat sharing the film's selected script and a companion that keeps plans.
  const canPlan = !!onPlansChanged && !!chat?.script;
  const canScript = scriptTask && !!onMaterialsChanged;
  const canWrite = chat?.status === "ready";
  const importTurn = importing === null ? undefined : chat?.turns[importing];
  const lastDone = chat && [...chat.turns].reverse().find((x) => x.outcome === "completed" && x.reply);
  const completedReply = lastDone?.reply;
  useEffect(() => {
    if (completedReply) onCompletedReply?.(completedReply);
  }, [completedReply, onCompletedReply]);
  // A plan reply holding a ```dyl-film-timeline block is checked here, before it can be kept (cached: the solver is not free)
  const timelines = useRef(new Map<string, TimelineDocument | null>());
  const timelineOf = (turn: ChatTurn): TimelineDocument | null => {
    if (turn.outcome !== "completed" || !isPlan(turn)) return null;
    // a timeline turn must answer with a block; a prose shot-plan reply stays a prose plan
    const key = `${turn.task}:${turn.reply}`;
    if (!timelines.current.has(key)) timelines.current.set(key, readTimelineDocument(turn.reply) ?? (turn.task === "timeline" ? { film: null, issues: [{ path: "", code: "no-timeline-block", message: "The reply has no ```dyl-film-timeline block." }] } : null));
    return timelines.current.get(key) ?? null;
  };
  const repairRounds = chat?.turns.filter((x) => x.task === "timeline" && x.message.startsWith(REPAIR_LEAD)).length ?? 0;

  // The one next step of the script → shot plan journey, from what is true now. It names and offers; it never acts.
  const next = ((): { readonly text: string; readonly action?: { readonly label: string; readonly run: () => void } } | null => {
    if ((importTurn && !importDone) || planRequest || intentBlocked) return null;
    // asked for a shot's motion from the Preview tab: the one next step toward it
    if (task === "scene-data" && !chat) return { text: includeScript ? t(`Shot ${shot}'s motion: Start chat (it shares the selected script), then Preview and Send.`, `Chuyển động shot ${shot}: Bắt đầu trò chuyện (có chia sẻ kịch bản đã chọn), rồi Xem trước và Gửi.`) : t(`Shot ${shot}'s motion needs the selected script shared: tick it before Start, or start an ordinary chat.`, `Chuyển động shot ${shot} cần chia sẻ kịch bản đã chọn: hãy đánh dấu trước khi Bắt đầu, hoặc bắt đầu trò chuyện thường.`) };
    if (task === "scene-data" && canScene && !lastDone) return { text: castComplete(cast) ? t(`Next: Preview what will be shared for shot ${shot}, then Send.`, `Tiếp theo: Xem trước nội dung chia sẻ cho shot ${shot}, rồi Gửi.`) : t(`Next: choose shot ${shot}'s cast below, then Preview and Send.`, `Tiếp theo: chọn dàn diễn viên của shot ${shot} bên dưới, rồi Xem trước và Gửi.`) };
    if (lastDone?.task === "scene-data" && onSceneAccepted && sceneTurn === null) return { text: t("Next: Preview as a scene, check the drawing and the numbers, then Accept.", "Tiếp theo: Xem trước như một cảnh, kiểm tra hình và số liệu, rồi Chấp nhận.") };
    if (planSaved) return { text: t("Shot plan saved for this film.", "Đã lưu kế hoạch cảnh quay cho phim này."), ...(onOpenPlans && { action: { label: t("Open Shot plan", "Mở Kế hoạch cảnh quay"), run: onOpenPlans } }) };
    if (lastDone?.task === "timeline" && onPlansChanged && timelineOf(lastDone)?.issues.length !== 0) return { text: t("Next: check the problems under the reply, then Ask to fix (or fix it by hand after saving).", "Tiếp theo: xem các lỗi dưới câu trả lời, rồi Yêu cầu sửa (hoặc tự sửa sau khi lưu).") };
    if ((lastDone?.task === "shot-plan" || lastDone?.task === "timeline") && onPlansChanged) return { text: t("Next: review the reply, then Save as shot plan.", "Tiếp theo: xem câu trả lời, rồi Lưu làm kế hoạch cảnh quay.") };
    if (selected && onPlanShots && !chat?.script) return { text: chat ? t(`${selected.title} · r${selected.revision} is selected, but this chat shares only the brief, so it cannot plan shots.`, `Đã chọn ${selected.title} · r${selected.revision}, nhưng cuộc trò chuyện này chỉ chia sẻ tóm tắt nên không thể lập kế hoạch cảnh quay.`) : t(`${selected.title} · r${selected.revision} is ready for planning.`, `${selected.title} · r${selected.revision} đã sẵn sàng để lập kế hoạch.`), action: { label: t("Plan shots", "Lập kế hoạch cảnh quay"), run: onPlanShots } };
    if (canPlan && task !== "shot-plan") return { text: t("Next: choose Plan shots below, Preview, then Send.", "Tiếp theo: chọn Lập kế hoạch cảnh quay bên dưới, Xem trước, rồi Gửi.") };
    if (selected === null && onMaterialsChanged) {
      if (lastDone) return { text: t("Next: if this reply is your script, use Import as script on it. An ordinary reply cannot become a shot plan.", "Tiếp theo: nếu câu trả lời này là kịch bản của bạn, hãy dùng Nhập làm kịch bản. Câu trả lời thường không thể thành kế hoạch cảnh quay.") };
      return { text: chat ? t("No script yet. Shot plans need one: write it here, then import the reply.", "Chưa có kịch bản. Kế hoạch cảnh quay cần có kịch bản: hãy viết ở đây rồi nhập câu trả lời.") : t("No script yet. Start a chat to write one; shot plans come after.", "Chưa có kịch bản. Hãy bắt đầu trò chuyện để viết; kế hoạch cảnh quay làm sau.") };
    }
    return null;
  })();
  const nextLine = next && (
    // keyed by what it says: the line marks a new step when the journey moves, and stays still across polls
    <p key={next.text} className="chat-next" data-chat-next>
      <span>{next.text}</span>
      {next.action && (
        <button type="button" className="btn-small" onClick={next.action.run}>
          {next.action.label}
        </button>
      )}
    </p>
  );
  const planNotice = intentNotice && (
    <p className="muted reuse" role="status" data-plan-intent-notice>{t("Planning request", "Yêu cầu lập kế hoạch")}: {intentNotice}</p>
  );
  const ordinaryAction = (intentBlocked || planRequest) && (
    <button type="button" className="btn-small" onClick={recoverOrdinaryChat}>
      {t("Use ordinary chat", "Dùng trò chuyện thường")}
    </button>
  );

  return (
    <section className="codex-chat" aria-labelledby={`${id}-heading`}>
      <div className="codex-chat-head">
        <h4 id={`${id}-heading`}><LoupeMark />{t(`Chat with ${who} about this film`, `Trò chuyện với ${who} về phim này`)}</h4>
        {chat && (
          <div className="codex-chat-head-actions">
            {(chat.status === "running" || chat.status === "stopping") && (
              <button type="button" className="btn-small" disabled={chat.status === "stopping"} onClick={() => void stop()}>
                {t("Stop", "Dừng")}
              </button>
            )}
            <button type="button" className="btn-small" disabled={scenePending} title={scenePending ? t("An acceptance is not confirmed yet: check it first.", "Một lần chấp nhận chưa được xác nhận: hãy kiểm tra trước.") : undefined} onClick={() => void end()}>
              {chat.status === "ended" ? t("Close", "Đóng") : t("End chat", "Kết thúc trò chuyện")}
            </button>
          </div>
        )}
      </div>
      {!chat ? (
        <>
          {nextLine}
          {scriptContext ? (
            <label className="field">
              <input type="checkbox" checked={includeScript} onChange={(e) => { if (planRequest && !e.target.checked) return recoverOrdinaryChat(); composePreparedByIntent.current = false; setIncludeScript(e.target.checked); }} /> {t("Also share this film's selected script (the revision it uses now; shown in full in the preview before the first Send and kept for this whole chat)", "Chia sẻ thêm kịch bản đã chọn của phim (phiên bản đang dùng; hiển thị đầy đủ trong bản xem trước lần Gửi đầu tiên và dùng suốt cuộc trò chuyện này)")}
            </label>
          ) : (
            onMaterialsChanged && <p className="muted">{t("Sharing the film's script in chat needs a newer companion; this chat shares the brief only.", "Chia sẻ kịch bản của phim trong trò chuyện cần trình đồng hành mới hơn; cuộc trò chuyện này chỉ chia sẻ tóm tắt.")}</p>
          )}
          {providers.length > 1 && (
            <label className="inline-select-field">
              {t("AI provider", "Nhà cung cấp AI")}
              <select aria-label={t("AI provider", "Nhà cung cấp AI")} value={provider} onChange={(e) => setProvider(e.target.value as ChatProvider)}>
                {providers.map((p) => (
                  <option key={p} value={p}>
                    {PROVIDER_NAMES[p].label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {planNotice}
          <button type="button" className="btn-primary" disabled={busy || planningBlocked} onClick={() => void start()}>
            {t("Start chat", "Bắt đầu trò chuyện")}
          </button>
          {ordinaryAction}
        </>
      ) : (
        <>
          <div className="codex-chat-context">
            <div className="codex-chat-meta">
              <p className="muted" data-chat-provider={chat.provider}>
                {t("With", "Với")} {PROVIDER_NAMES[chat.provider].label}
              </p>
              <p className="muted" data-chat-context={chat.script ? `${chat.script.materialId}@${chat.script.revision}` : "brief"}>
                {chat.script ? `${t("Shares the brief and the selected script", "Chia sẻ tóm tắt và kịch bản đã chọn")}: ${chat.script.title} · r${chat.script.revision} (sha256 ${chat.script.sha256.slice(0, 12)}…)` : t("Shares the brief only.", "Chỉ chia sẻ tóm tắt.")}
              </p>
              <p role="status" className={chat.status === "ended" ? "proto-error" : "muted"} data-chat-status={chat.status}>
                {chat.status === "starting"
                  ? t(`Starting ${who} and checking its restrictions…`, `Đang khởi động ${who} và kiểm tra các giới hạn…`)
                  : chat.status === "ready"
                    ? t("Ready.", "Sẵn sàng.")
                    : chat.status === "running"
                      ? t(`${who} is answering…`, `${who} đang trả lời…`)
                      : chat.status === "stopping"
                        ? t(`Stopping… waiting for ${who} to confirm.`, `Đang dừng… chờ ${who} xác nhận.`)
                        : `${t("Chat ended.", "Cuộc trò chuyện đã kết thúc.")} ${problemText(t, chat.problem, who)}`}
              </p>
            </div>
            {planNotice}
            {ordinaryAction}
            {chat.problem === "sign-in-needed" && chat.provider === "codex" && signInCommand && <CopyCommand command={signInCommand} label={t(`sign in to ${who}`, `đăng nhập ${who}`)} />}
            {nextLine}
          </div>
          <div className="codex-chat-history">
            <div
              ref={log}
              className="codex-chat-log"
              role="region"
              aria-label={t("Conversation", "Cuộc trò chuyện")}
              tabIndex={0}
              onScroll={(e) => {
                const el = e.currentTarget;
                const near = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_PX;
                follow.current = near;
                setAway(!near);
              }}
            >
              {chat.turns.length === 0 ? (
                <p className="muted">{t("No messages yet.", "Chưa có tin nhắn.")}</p>
              ) : (
                <ol className="codex-chat-turns">
                  {chat.turns.map((turn) => (
                    <li key={turn.index} className="turn" data-outcome={turn.outcome} data-task={turn.task ?? "chat"}>
                      <p className="turn-who" data-who="you">
                        {t("You", "Bạn")} <span className="proto-version">· {taskName(t, turn.task)} · {t("reply in", "trả lời bằng")} {languageName(t, turn.responseLanguage)}</span>
                      </p>
                      <pre className="turn-own">{turn.message}</pre>
                      <p className="turn-who" data-who="codex">{who}</p>
                      {turn.reply && <pre className="turn-reply">{turn.reply}</pre>}
                      <p className="turn-outcome muted">{outcomeText(t, turn, !!onMaterialsChanged, who)}</p>
                      {/* a reply to the shot-plan guidance is saved as a shot plan; any other reply as a script */}
                      {turn.outcome === "completed" && turn.reply && turn.task === "scene-data" && onSceneAccepted && sceneTurn !== turn.index && (
                        <button type="button" className="btn-small" disabled={scenePending} onClick={() => { setSceneNotice(null); setSceneTurn(turn.index); }}>
                          {t("Preview as a scene…", "Xem trước như một cảnh…")}
                        </button>
                      )}
                      {turn.outcome === "completed" && turn.reply && isPlan(turn) && onPlansChanged && timelineOf(turn) && (
                        <TimelineCheck doc={timelineOf(turn)!} rounds={repairRounds} latest={turn === lastDone} disabled={busy || !canWrite || !canPlan} onFix={(text) => { setTask("timeline"); setMessage(text); void makePreview({ message: text, task: "timeline" }); }} />
                      )}
                      {turn.outcome === "completed" && turn.reply && turn.task !== "scene-data" && importing !== turn.index && (isPlan(turn) ? onPlansChanged : onMaterialsChanged) && (timelineOf(turn)?.issues.length ?? 0) === 0 && (
                        <button type="button" className="btn-small" onClick={() => openImport(turn.index)}>
                          {isPlan(turn) ? t("Save as shot plan…", "Lưu làm kế hoạch cảnh quay…") : t("Import as script…", "Nhập làm kịch bản…")}
                        </button>
                      )}
                      {importing === turn.index && <p className="muted">{t("Saving this reply: see the panel below.", "Đang lưu câu trả lời này: xem khung bên dưới.")}</p>}
                    </li>
                  ))}
                </ol>
              )}
            </div>
            {away && (
              <button type="button" className="btn-small chat-latest" onClick={latest}>
                {t("Latest message ↓", "Tin nhắn mới nhất ↓")}
              </button>
            )}
          </div>
          {sceneTurn !== null && onSceneAccepted && (
            <div className="codex-chat-saving">
              <p className="muted">{t(`From reply ${sceneTurn + 1} of this chat`, `Từ câu trả lời ${sceneTurn + 1} của cuộc trò chuyện này`)}</p>
              <SceneCandidatePanel
                key={`${chat.id}:${sceneTurn}`}
                conn={{ endpoint, code }}
                chatId={chat.id}
                turnIndex={sceneTurn}
                rasterize={rasterize}
                onPending={setScenePending}
                onClose={() => setSceneTurn(null)}
                onRetry={() => {
                  // prepared, not sent, for the shot this reply was asked for (as recorded at Send, never guessed)
                  const recorded = chat.turns[sceneTurn]?.shotNumber, recordedCast = chat.turns[sceneTurn]?.cast;
                  setSceneTurn(null);
                  if (recorded) {
                    setShot(recorded);
                    // the cast it was asked with, never the picker's current one; without a record, choose again
                    setCastChoice({ shot: recorded, refs: recordedCast ?? {}, origin: recordedCast ? "recorded" : "none" });
                  }
                  chooseTask("scene-data");
                  setMessage((now) => (now.trim() && now !== suggested.current ? now : t("Answer only with the ```json scene data for this shot, no script text.", "Chỉ trả lời bằng dữ liệu cảnh ```json cho shot này, không viết kịch bản.")));
                  setSceneNotice(
                    recorded && !recordedCast
                      ? t(`This reply does not record its cast. Choose the cast for shot ${recorded}, then Preview and Send.`, `Câu trả lời này không ghi lại dàn diễn viên. Hãy chọn dàn diễn viên cho shot ${recorded}, rồi Xem trước và Gửi.`)
                      : recorded
                      ? t(`Ready to ask again for shot ${recorded} with the same cast: Preview, then Send.`, `Sẵn sàng hỏi lại cho shot ${recorded} với cùng dàn diễn viên: Xem trước, rồi Gửi.`)
                      : t("This reply does not record which shot it was for. Choose the shot number, then Preview and Send.", "Câu trả lời này không ghi lại shot nào. Hãy chọn số shot, rồi Xem trước và Gửi."),
                  );
                }}
                onAccepted={(op) => {
                  // the acceptance is real and the film refreshes either way; only this chat's panel shows it
                  onSceneAccepted(op);
                  if (chatId.current !== chat.id) return;
                  setSceneTurn(null);
                  setSceneNotice(t(`Accepted for shot ${op.outcome.shotNumber}. The Preview tab now draws it.`, `Đã chấp nhận cho shot ${op.outcome.shotNumber}. Thẻ Xem trước giờ vẽ cảnh này.`));
                }}
              />
            </div>
          )}
          {sceneNotice && (
            <p className="muted" role="status" data-scene-accepted>
              {sceneNotice}
            </p>
          )}
          {/* Outside the history: what is being saved and its Import control cannot scroll away with older messages. */}
          {importTurn && (
            <div className="codex-chat-saving">
              <p className="muted">{t(`From reply ${importTurn.index + 1} of this chat`, `Từ câu trả lời ${importTurn.index + 1} của cuộc trò chuyện này`)}</p>
              {importTurn && isPlan(importTurn)
                ? onPlansChanged && <ImportScript store="plans" conn={{ endpoint, code }} chatId={chat.id} turnIndex={importTurn.index} filmId={chat.filmId} onChanged={(op) => { setImportDone(true); setPlanSaved(true); onPlansChanged(op); }} onClose={() => openImport(null)} />
                : onMaterialsChanged && <ImportScript conn={{ endpoint, code }} chatId={chat.id} turnIndex={importTurn.index} filmId={chat.filmId} onChanged={(op) => { setImportDone(true); onMaterialsChanged(op); }} onClose={() => openImport(null)} />}
            </div>
          )}
          {chat.status !== "ended" && (
            // kept mounted while a reply is being saved: the draft and an open preview stay as they were
            <form
              className="codex-chat-compose"
              hidden={!!importTurn && !importDone}
              onSubmit={(e) => {
                e.preventDefault();
                void (previewCurrent ? send() : makePreview());
              }}
            >
              <div className="codex-compose-settings">
                {(canScript || onPlansChanged || (sceneTask && onSceneAccepted)) && (
                  // Inline selects on purpose (adjacent to the message they steer) with the exact values the backend
                  // contract uses; changing either invalidates a stale preview exactly as before. Planning stays
                  // listed in a brief-only chat, disabled and saying why, instead of disappearing.
                  <label className="inline-select-field">
                    {t(`Ask ${who} to`, `Yêu cầu ${who}`)}
                    <select
                      aria-label={t(`Ask ${who} to`, `Yêu cầu ${who}`)}
                      value={task ?? "chat"}
                      onChange={(e) => { composePreparedByIntent.current = false; chooseTask(e.target.value === "chat" ? null : (e.target.value as ChatTask)); }}
                    >
                      <option value="chat">{t("Answer this message", "Trả lời tin nhắn này")}</option>
                      {canScript && <option value="script">{t("Write the script", "Viết kịch bản")}</option>}
                      {sceneTask && onSceneAccepted && (
                        <option value="scene-data" disabled={!canScene}>
                          {canScene ? t("Propose a shot's motion (paper rig)", "Đề xuất chuyển động một shot (rig giấy)") : !sceneCast ? t("Propose a shot's motion (needs a newer companion)", "Đề xuất chuyển động một shot (cần trình đồng hành mới hơn)") : t("Propose a shot's motion (needs a chat sharing a script)", "Đề xuất chuyển động một shot (cần cuộc trò chuyện chia sẻ kịch bản)")}
                        </option>
                      )}
                      {onPlansChanged && (
                        <option value="shot-plan" disabled={!canPlan}>
                          {canPlan ? t("Plan shots from the selected script", "Lập kế hoạch cảnh quay từ kịch bản đã chọn") : t("Plan shots (needs a chat sharing a script)", "Lập kế hoạch cảnh quay (cần cuộc trò chuyện chia sẻ kịch bản)")}
                        </option>
                      )}
                      {onPlansChanged && (
                        <option value="timeline" disabled={!canPlan}>
                          {canPlan ? t("Write the film as a scene timeline", "Viết phim thành dòng thời gian cảnh") : t("Write a scene timeline (needs a chat sharing a script)", "Viết dòng thời gian cảnh (cần cuộc trò chuyện chia sẻ kịch bản)")}
                        </option>
                      )}
                    </select>
                  </label>
                )}
                {task === "scene-data" && (
                  <label className="inline-select-field">
                    {t("Shot", "Shot")}
                    <input type="number" min={1} max={60} value={shot} disabled={scenePending} aria-label={t("Shot number", "Số shot")} onChange={(e) => setShot(Math.min(60, Math.max(1, Math.round(Number(e.target.value)) || 1)))} />
                  </label>
                )}
                <label className="inline-select-field">
                  {t(`${who} replies in`, `${who} trả lời bằng`)}
                  <select
                    aria-label={t(`${who} replies in`, `${who} trả lời bằng`)}
                    value={language}
                    onChange={(e) => setLanguage(e.target.value as "en" | "vi")}
                  >
                    {(["en", "vi"] as const).map((l) => (
                      <option key={l} value={l} lang={l}>
                        {l === "en" ? "English" : "Tiếng Việt"}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {sceneTask && !sceneCast && onSceneAccepted && <p className="muted" data-scene-cast="unsupported">{t("Shot motion needs a newer companion that takes the cast you choose; this one would share the whole library, so it is not offered. Update and restart the companion.", "Chuyển động shot cần trình đồng hành mới hơn nhận dàn diễn viên bạn chọn; bản này sẽ chia sẻ cả thư viện nên không được dùng. Hãy cập nhật và khởi động lại trình đồng hành.")}</p>}
              {task === "scene-data" && canScene && (
                <ShotCastPicker library={typeof library === "object" && !("failed" in library) ? library : null} failed={typeof library === "object" && "failed" in library ? library.failed : null} onRetry={() => setLibraryRetry((n) => n + 1)} choice={castChoice?.shot === shot ? castChoice : { shot, refs: {}, origin: "none" }} disabled={scenePending || busy} onChange={(role, ref) => {
                  const refs: Partial<Record<CastRole, CastRef>> = { ...cast };
                  if (ref) refs[role] = ref;
                  else delete refs[role];
                  setCastChoice({ shot, refs, origin: "edited" });
                }} />
              )}
              {(canScript || canPlan) && (
                <div className="codex-quick-actions" role="group" aria-label={t("Quick authoring prompts", "Mẫu soạn nhanh")}>
                  {canScript && (
                    <>
                      <button
                        type="button"
                        className="btn-small"
                        disabled={busy || !canWrite || planningBlocked}
                        onClick={() => {
                          composePreparedByIntent.current = false;
                          setTask("script");
                          const prompt = t(
                            "Write a complete scene-by-scene script from the brief with scene headings, visual settings, props, character actions, and dialogue.",
                            "Viết bản kịch bản đầy đủ từng phân cảnh từ tóm tắt với tiêu đề cảnh, bối cảnh hình ảnh, đạo cụ, hành động nhân vật và lời thoại.",
                          );
                          suggested.current = prompt;
                          setMessage(prompt);
                        }}
                      >
                        {t("Draft full script", "Soạn kịch bản đầy đủ")}
                      </button>
                      <button
                        type="button"
                        className="btn-small"
                        disabled={busy || !canWrite || planningBlocked}
                        onClick={() => {
                          composePreparedByIntent.current = false;
                          setTask("script");
                          const prompt = t(
                            "Enrich the script with concrete visual settings, lighting, props, character movements, and natural dialogue.",
                            "Làm giàu kịch bản với bối cảnh hình ảnh cụ thể, ánh sáng, đạo cụ, chuyển động nhân vật và lời thoại tự nhiên.",
                          );
                          suggested.current = prompt;
                          setMessage(prompt);
                        }}
                      >
                        {t("Enrich scenes & dialogue", "Làm giàu phân cảnh & thoại")}
                      </button>
                    </>
                  )}
                  {canPlan && (
                    <button
                      type="button"
                      className="btn-small"
                      disabled={busy || !canWrite || planningBlocked}
                      onClick={() => {
                        composePreparedByIntent.current = false;
                        setTask("shot-plan");
                        const prompt = t(
                          "Plan the shots from the selected script with scene headings, framing, props, observable action beats, sound cues, and captions.",
                          "Lập kế hoạch cảnh quay từ kịch bản đã chọn với tiêu đề cảnh, cỡ cảnh, đạo cụ, nhịp hành động, âm thanh và phụ đề.",
                        );
                        suggested.current = prompt;
                        setMessage(prompt);
                      }}
                    >
                      {t("Draft detailed shot plan", "Soạn chi tiết từng cảnh quay")}
                    </button>
                  )}
                </div>
              )}
              <div className="field">
                <label htmlFor={`${id}-message`}>{t("Message", "Tin nhắn")}</label>
                <textarea id={`${id}-message`} rows={3} maxLength={8000} value={message} onChange={(e) => setMessage(e.target.value)} />
              </div>
              {/* Capability boundary right where Send is decided: the one-line truth plus labelled details for the
                  long native/auth/memory facts. Critical refs (unknown outcomes, read-only, refused sends) render
                  in their own places and stay visible. */}
              <p className="codex-note muted" role="note">
                {t(
                  `Send shares exactly the previewed text with your desktop ${who} — nothing is saved automatically.`,
                  `Gửi chia sẻ đúng phần đã xem trước cho ${who} trên máy — không lưu tự động.`,
                )}
              </p>
              <details className="codex-note-more">
                <summary>{t("About chat sharing and memory", "Về chia sẻ và bộ nhớ của cuộc trò chuyện")}</summary>
                <p className="muted" role="note">
                  {t(
                    `This machine runs your desktop ${who}, which answers from its signed-in model provider; the machine runs the tool, not the thinking. Import keeps a copy you choose and never changes the film's brief. The chat itself lives in memory: reloading the page or restarting the companion loses it; the film files stay as they are.`,
                    `Máy này chạy ${who} của bạn, nó trả lời từ nhà cung cấp mô hình mà nó đã đăng nhập; máy chạy công cụ, không phải bộ não. Nhập giữ bản copy bạn chọn và không đổi tóm tắt phim. Cuộc trò chuyện chỉ nằm trong bộ nhớ: tải lại trang hoặc khởi động lại trình đồng hành sẽ mất nó; các tệp phim giữ nguyên.`,
                  )}
                </p>
              </details>
              {previewCurrent && (
                <div className="codex-chat-preview" tabIndex={0} aria-label={t("What will be shared", "Những gì sẽ được chia sẻ")}>
                  <p className="muted">{t(`Exactly this will be sent to ${who}: its fixed instructions, then your turn.`, `Đúng nội dung này sẽ được gửi cho ${who}: chỉ dẫn cố định, rồi lượt của bạn.`)}</p>
                  {chat.script && preview.value.input.includes(`sha256 ${chat.script.sha256}`) && (
                    <p className="muted" data-preview="script-source">
                      {t("This turn includes the film's selected script in full", "Lượt này gồm toàn bộ kịch bản đã chọn của phim")}: {chat.script.title} · r{chat.script.revision} · sha256 {chat.script.sha256}
                    </p>
                  )}
                  <pre className="local-film-brief" data-preview="instructions">
                    {preview.value.instructions}
                  </pre>
                  <pre className="local-film-brief" data-preview="input">
                    {preview.value.input}
                  </pre>
                </div>
              )}
              <div className="action-row">
                <button type="button" disabled={busy || !canWrite || !message.trim() || planningBlocked || sceneHeld} onClick={() => void makePreview()}>
                  {t("Preview what will be shared", "Xem trước nội dung chia sẻ")}
                </button>
                <button type="button" className="btn-primary" disabled={busy || !canWrite || !previewCurrent || planningBlocked || sceneHeld} onClick={() => void send()}>
                  {t("Send", "Gửi")}
                </button>
              </div>
            </form>
          )}
        </>
      )}
      {notice && (
        <p role="alert" className="proto-warn">
          {notice}
        </p>
      )}
    </section>
  );
}

const isPlan = (turn: ChatTurn) => turn.task === "shot-plan" || turn.task === "timeline";

// What the studio found wrong with a timeline reply, and the one-click repair request (prepared and previewed, then
// sent by the owner like any message), offered on the latest reply for at most REPAIR_ROUNDS rounds per chat.
function TimelineCheck({ doc, rounds, latest, disabled, onFix }: { readonly doc: TimelineDocument; readonly rounds: number; readonly latest: boolean; readonly disabled: boolean; readonly onFix: (text: string) => void }) {
  const { t } = useUi();
  // a valid film can still move badly: its motion is measured on request (it solves every frame), and metrics over
  // their limits join the repair request
  const [motion, setMotion] = useState<FilmMetrics | { readonly progress: number } | { readonly error: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const film = doc.film;
  // staging advice (a jump cut, someone out of frame) at the default portrait picture; it does not block keeping
  const staging = useMemo<Issue[]>(() => {
    try {
      return film && !doc.issues.length ? stagingWarnings(film) : [];
    } catch {
      return [];
    }
  }, [film, doc.issues.length]);
  if (!doc.issues.length && film) {
    const checkMotion = async () => {
      const land = (m: typeof motion) => alive.current && setMotion(m);
      land({ progress: 0 });
      try {
        land(await measureFilmInSteps(film, (done, total) => land({ progress: done / total })));
      } catch (e) {
        land({ error: e instanceof Error ? e.message : String(e) });
      }
    };
    const measured = motion && "frames" in motion ? motion : null;
    const repair = timelineRepairPrompt([], measured ?? undefined, staging);
    return (
      <div data-timeline-check="ok">
        <p className="muted">{t("Timeline checked: no problems found.", "Đã kiểm tra dòng thời gian: không thấy lỗi.")}</p>
        {motion && "progress" in motion ? (
          <p className="muted" aria-live="polite">{t(`Checking motion… ${Math.round(motion.progress * 100)}%`, `Đang kiểm tra chuyển động… ${Math.round(motion.progress * 100)}%`)}</p>
        ) : !measured ? (
          <>
            <button type="button" className="btn-small" onClick={() => void checkMotion()}>
              {t("Check motion", "Kiểm tra chuyển động")}
            </button>
            {motion && "error" in motion && <p className="proto-warn">{t(`Could not measure the motion: ${motion.error}`, `Không đo được chuyển động: ${motion.error}`)}</p>}
          </>
        ) : (
          <p className="muted" data-motion-check={repair && repair.includes("- metric ") ? "issues" : "ok"}>
            {repair.includes("- metric ") ? t("Motion checked: some measures are over their limits (below).", "Đã kiểm tra chuyển động: một số số đo vượt giới hạn (bên dưới).") : t("Motion checked: every measure is within its limit.", "Đã kiểm tra chuyển động: mọi số đo đều trong giới hạn.")}
          </p>
        )}
        {repair && (
          <div data-timeline-advice>
            <p className="muted">{t("Worth fixing (the plan can still be kept):", "Nên sửa (vẫn có thể lưu kế hoạch):")}</p>
            <ul className="muted">
              {repair.split("\n").slice(1).map((line, k) => (
                <li key={k}>{line.replace(/^- /, "")}</li>
              ))}
            </ul>
            {latest && rounds < REPAIR_ROUNDS && (
              <button type="button" className="btn-small" disabled={disabled} onClick={() => onFix(repair)}>
                {t(`Ask to fix (round ${rounds + 1} of ${REPAIR_ROUNDS})`, `Yêu cầu sửa (lượt ${rounds + 1}/${REPAIR_ROUNDS})`)}
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
  return (
    <div data-timeline-check="issues">
      <p className="muted">{t(`The timeline has ${doc.issues.length} problem(s), so it cannot be kept yet:`, `Dòng thời gian có ${doc.issues.length} lỗi nên chưa thể lưu:`)}</p>
      <ul className="muted">
        {doc.issues.slice(0, 12).map((i, k) => (
          <li key={k}>
            <code>{i.path || "film"}</code> {i.code}: {i.message}
          </li>
        ))}
        {doc.issues.length > 12 && <li>{t(`…and ${doc.issues.length - 12} more`, `…và ${doc.issues.length - 12} lỗi khác`)}</li>}
      </ul>
      {latest && (rounds < REPAIR_ROUNDS ? (
        <button type="button" className="btn-small" disabled={disabled} onClick={() => onFix(timelineRepairPrompt(doc.issues))}>
          {t(`Ask to fix (round ${rounds + 1} of ${REPAIR_ROUNDS})`, `Yêu cầu sửa (lượt ${rounds + 1}/${REPAIR_ROUNDS})`)}
        </button>
      ) : (
        <p className="muted">{t(`${REPAIR_ROUNDS} repair rounds used. Ask in your own words, or start again.`, `Đã dùng ${REPAIR_ROUNDS} lượt sửa. Hãy hỏi bằng lời của bạn, hoặc bắt đầu lại.`)}</p>
      ))}
    </div>
  );
}
