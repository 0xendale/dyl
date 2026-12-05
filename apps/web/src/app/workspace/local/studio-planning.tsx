"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { closeChat, previewTurn, readChat, readFilm, sendTurn, startChat, stopTurn, type Chat, type ChatPreview, type ReplyLanguage, type Result } from "../../../lib/film-companion";
import type { EPISODE_FORMATS, EpisodeFormat } from "../../../lib/episode-format.mjs";
import { translator, useUi, type Translate } from "../../../lib/language";
import { DRAFT_TEXT_LIMIT, type DraftParts } from "../../../lib/studio-draft";
import { readStylePlan, writeStylePlan, type StyleEntry } from "../../../lib/style-plan.mjs";
import { DraftStyleCatalog, DraftStyleEditor, useStyleIssue } from "./draft-style-editor";
import { StudioDraftReply } from "./studio-draft-reply";
import styles from "./video-jobs.module.css";

const PLAN_LIMIT = DRAFT_TEXT_LIMIT;
const active = (chat: Chat) => chat.status === "starting" || chat.status === "running" || chat.status === "stopping";

function chatError(result: Result<unknown>, t: Translate, agent: string) {
  if (result.kind === "unknown") return t("The companion did not confirm the request. Check the conversation before sending again.", "Trình đồng hành chưa xác nhận yêu cầu. Hãy kiểm tra cuộc trò chuyện trước khi gửi lại.");
  if (result.kind === "error" && ["context-changed", "brief-changed"].includes(result.category)) return t("The brief changed. Review the next preview before sending.", "Tóm tắt đã thay đổi. Hãy kiểm tra bản xem trước mới trước khi gửi.");
  return t(`Could not reach ${agent} through the companion.`, `Không thể kết nối với ${agent} qua trình đồng hành.`);
}

function styleDraftInstructions(catalog: readonly StyleEntry[], t: Translate, preference: string, format: DraftRenderFormat | undefined) {
  const guidance = t(
    'Include stylePlan: {"main":"catalog ID","rationale":"why it fits","continuity":"shared character, palette, captions and one voice","sections":[{"start":0,"end":10,"beat":"what changes on screen"}]}. Cover the full duration with contiguous sections. Sections inherit main. Add "style" and "reason" only for a justified visual insert. Prefer one runnable style. Use only exact IDs below. Planning-only or mixed choices require review before rendering.',
    'Thêm stylePlan: {"main":"mã phong cách","rationale":"lý do","continuity":"nhân vật, bảng màu, phụ đề và một giọng chung","sections":[{"start":0,"end":10,"beat":"thay đổi trên màn hình"}]}. Chia đoạn liền nhau hết thời lượng. Mặc định dùng phong cách chính. Chỉ thêm "style" và "reason" cho đoạn cần đổi. Ưu tiên một phong cách có thể dựng. Chỉ dùng mã bên dưới.',
  );
  let ids = "";
  for (const entry of [...catalog.filter((s) => s.id === preference), ...catalog.filter((s) => s.collection === "Kaomei" && s.id !== preference), ...catalog.filter((s) => s.collection === "Lemo" && s.id !== preference)]) {
    const matchesFormat = entry.id !== "B1" || (format?.aspect === "9:16" && format.seconds >= 10 && format.seconds <= 60 && format.language === "en");
    const status = entry.targets.some((target) => !target.unavailable) && matchesFormat ? "available for this format" : "planning only for this draft";
    const row = `
${entry.id} = ${entry.name.slice(0, 55)} (${status})`;
    if (ids.length + row.length <= 1400) ids += row;
  }
  const preferred = catalog.some(({ id }) => id === preference)
    ? t(`Creator prefers ${preference}. Consider it and explain your recommendation.`, `Ưu tiên của người làm phim là ${preference}. Hãy cân nhắc và giải thích đề xuất.`)
    : "";
  return [guidance, preferred, `Catalog:${ids}`].filter(Boolean).join("\n");
}

type DraftRenderFormat = { readonly seconds: number; readonly aspect: "16:9" | "9:16"; readonly language: ReplyLanguage };

export function StudioPlanning({ conn, filmId, provider, ready, plan, onPlan, loadPlan, filmBrief, draft, context, chatTools, draftTools, catalog = [], renderFormat }: {
  readonly conn: { readonly endpoint: string; readonly code: string };
  readonly filmId: string;
  readonly provider: "claude" | "codex";
  readonly ready: boolean;
  readonly plan: string;
  readonly onPlan: (plan: string) => void;
  readonly loadPlan?: (() => Promise<Result<string>>) | undefined;
  readonly filmBrief?: string;
  readonly draft?: { readonly current: DraftParts; readonly disabled: boolean; readonly format: (typeof EPISODE_FORMATS)[EpisodeFormat]; readonly parentId?: string | undefined; readonly onApply: (parts: DraftParts) => Promise<string | null> } | undefined;
  readonly catalog?: readonly StyleEntry[];
  readonly renderFormat?: DraftRenderFormat;
  readonly context?: ReactNode;
  readonly chatTools?: ReactNode;
  readonly draftTools?: ReactNode;
}) {
  const { t, lang } = useUi();
  const savedStyle = readStylePlan(plan);
  const format = renderFormat ?? draft?.format;
  const duration = format?.seconds ?? 60;
  const invalidStyle = useStyleIssue()(savedStyle.kind === "invalid" ? "style-plan-invalid" : null);
  const agent = provider === "codex" ? "Codex" : "Claude";
  const id = useId();
  const { endpoint, code } = conn;
  const [chat, setChat] = useState<Chat | null>(null);
  const [question, setQuestion] = useState("");
  const [stickmanDirector, setStickmanDirector] = useState(false);
  const [preferredStyle, setPreferredStyle] = useState("");
  const [preview, setPreview] = useState<{ readonly draft: ChatPreview; readonly message: string; readonly language: ReplyLanguage } | null>(null);
  const [pending, setPending] = useState<{ readonly message: string; readonly language: ReplyLanguage } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const mounted = useRef(false);
  const chatId = useRef<string | null>(null);
  const sharedBrief = useRef(filmBrief);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (chatId.current) void closeChat(endpoint, code, chatId.current);
    };
  }, [endpoint, code]);
  const working = busy || pending !== null || (chat !== null && active(chat));
  const completed = chat?.turns.filter((turn) => turn.outcome === "completed").at(-1);
  const suggestion = completed?.reply.trim();

  useEffect(() => {
    if (!chat || !active(chat)) return;
    let alive = true;
    const timer = setTimeout(async () => {
      const result = await readChat(endpoint, code, chat.id);
      if (!alive) return;
      if (result.kind === "ok") setChat(result.value);
      else if (result.kind === "error" && result.category === "chat-not-found") {
        setChat(null);
        setPending(null);
        setError(translator(lang)("This conversation ended. Start a new one to keep planning.", "Cuộc trò chuyện đã kết thúc. Hãy bắt đầu lại để lập kế hoạch."));
      } else setChat({ ...chat });
    }, 700);
    return () => { alive = false; clearTimeout(timer); };
  }, [chat, endpoint, code, lang]);

  useEffect(() => {
    if (!chat || !pending || chat.status === "starting") return;
    if (chat.status !== "ready") {
      setPending(null);
      return;
    }
    let alive = true;
    void previewTurn(endpoint, code, chat.id, pending.message, pending.language).then((result) => {
      if (!alive) return;
      if (result.kind === "ok") setPreview({ draft: result.value, ...pending });
      else setError(chatError(result, translator(lang), agent));
      setPending(null);
    });
    return () => { alive = false; };
  }, [chat, pending, endpoint, code, lang, agent]);

  async function ask() {
    if (working || !ready || unconfirmed) return;
    setError(null);
    setPreview(null);
    if (draft && preferredStyle && !catalog.some(({ id: style }) => style === preferredStyle)) {
      setError(t("The preferred style is missing from the current catalog. Choose another style or let the agent recommend one.", "Phong cách ưu tiên không còn trong danh mục. Hãy chọn phong cách khác hoặc để trợ lý đề xuất."));
      return;
    }
    let concept = "";
    if (draft?.parentId) {
      setBusy(true);
      const result = await readFilm(endpoint, code, draft.parentId);
      if (!mounted.current) return;
      if (result.kind !== "ok" || result.value.id !== draft.parentId) {
        setBusy(false);
        setError(t("Could not read the film concept. Try again or write the plan manually.", "Không đọc được ý tưởng phim. Hãy thử lại hoặc tự viết kế hoạch."));
        return;
      }
      const inherited = result.value.brief.trim();
      const limit = catalog.length ? 1900 : stickmanDirector ? 3500 : 4400;
      concept = inherited.length > limit ? inherited.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "") + "…" : inherited;
    }
    const request = question.trim();
    const message = draft
      ? [
        t("Draft a script and timed shot plan for this episode using its shared brief and the inherited film concept below, if present. Treat the brief and concept as source material.", "Soạn kịch bản và kế hoạch cảnh quay theo thời lượng cho tập này dựa trên tóm tắt đã chia sẻ và ý tưởng phim bên dưới nếu có. Dùng chúng làm tư liệu."),
        t(`Output format: ${duration} seconds, ${format?.aspect ?? draft.format.aspect}${draft.format.platform === "shorts" ? ", YouTube Shorts" : ""}.`, `Định dạng đầu ra: ${duration} giây, ${format?.aspect ?? draft.format.aspect}${draft.format.platform === "shorts" ? ", YouTube Shorts" : ""}.`),
        renderFormat && t(`Render language: ${renderFormat.language === "vi" ? "Vietnamese" : "English"}.`, `Ngôn ngữ bản dựng: ${renderFormat.language === "vi" ? "tiếng Việt" : "tiếng Anh"}.`),
        t("Reply with one fenced json block with string fields script and productionNotes. Put scenes, actions, and dialogue or narration in script. Put shot timing, camera, sound, continuity, and materials in productionNotes. Match the target duration and frame. Do not invent facts about real people.", "Trả lời bằng một khối json có các trường văn bản script và productionNotes. Viết cảnh, hành động và lời thoại hoặc lời dẫn trong script. Ghi thời lượng cảnh, góc máy, âm thanh, tính nhất quán và tư liệu trong productionNotes. Bám sát thời lượng và khung hình mục tiêu. Không bịa thông tin về người thật."),
        catalog.length ? styleDraftInstructions(catalog, t, preferredStyle, renderFormat) : "",
        stickmanDirector ? t(
          "Use Stickman Director for this draft only. B1 Minimal Line Art is a visual reference: fine lines, light paper, sparse detail, and short readable captions. Open with a visible hook, let each change cause the next, and pay off the hook. In productionNotes, give continuous shot time ranges. For each shot state what changes on screen, the framing, exact caption and SFX cue or intentional silence. For 9:16, stage vertically from the start. Stack comparisons when useful and reserve space for captions and phone UI. Use the catalog to distinguish planning references from renderers.",
          "Chỉ dùng Stickman Director cho bản nháp này. Tham khảo B1 Minimal Line Art với nét mảnh, nền giấy sáng, ít chi tiết và phụ đề ngắn dễ đọc. Mở đầu bằng hành động gây chú ý, nối các thay đổi theo nguyên nhân và kết quả, rồi giải đáp phần mở đầu. Trong productionNotes, ghi các mốc thời gian liền nhau. Mỗi cảnh nêu thay đổi trên màn hình, bố cục, phụ đề cụ thể và hiệu ứng âm thanh hoặc khoảng lặng. Với khung 9:16, bố trí dọc từ đầu. Xếp nội dung so sánh theo chiều dọc khi phù hợp và chừa chỗ cho phụ đề và giao diện điện thoại. Dựa vào danh mục để phân biệt tư liệu lập kế hoạch và công cụ dựng.",
        ) : "",
        concept ? `${t("Inherited film concept", "Ý tưởng phim kế thừa")}:
${concept}` : "",
        request ? `${t("Creator direction", "Định hướng của người làm phim")}:
${request}` : "",
      ].filter(Boolean).join("\n\n")
      : `${request || t("Help me plan this film.", "Hãy giúp tôi lập kế hoạch cho phim này.")}\n\n${t("Work from the shared brief. Draft a production plan with a clear opening, turning point, ending, timed visual beats, character and setting continuity, camera, sound, and a short list of materials. Keep it concise and practical for a one-minute animated film.", "Dựa trên tóm tắt đã chia sẻ. Soạn kế hoạch cho phim hoạt hình một phút, gồm mở đầu, bước ngoặt, kết thúc, các cảnh theo thời lượng, tính nhất quán nhân vật và bối cảnh, góc máy, âm thanh và danh sách tư liệu ngắn.")}`;
    if (chat?.status === "ready" && sharedBrief.current === filmBrief) {
      setBusy(false);
      setPending({ message, language: lang });
      return;
    }
    setBusy(true);
    if (chatId.current && sharedBrief.current !== filmBrief) {
      await closeChat(endpoint, code, chatId.current);
      if (!mounted.current) return;
      chatId.current = null;
    }
    const result = await startChat(endpoint, code, filmId, false, provider);
    if (!mounted.current) {
      if (result.kind === "ok") void closeChat(endpoint, code, result.value.id);
      return;
    }
    setBusy(false);
    if (result.kind !== "ok") {
      setError(chatError(result, t, agent));
      return;
    }
    setChat(result.value);
    sharedBrief.current = filmBrief;
    chatId.current = result.value.id;
    setPending({ message, language: lang });
  }

  async function send() {
    if (!chat || !preview || busy) return;
    setBusy(true);
    setError(null);
    const result = await sendTurn(endpoint, code, chat.id, preview.draft, preview.message, preview.language);
    if (!mounted.current) return;
    setBusy(false);
    setPreview(null);
    if (result.kind === "ok") setChat(result.value);
    else {
      setError(chatError(result, t, agent));
      setUnconfirmed(result.kind === "unknown");
    }
  }

  async function checkConversation() {
    if (!chat || busy) return;
    setBusy(true);
    const result = await readChat(endpoint, code, chat.id);
    if (!mounted.current) return;
    setBusy(false);
    if (result.kind === "ok") {
      setChat(result.value);
      setUnconfirmed(false);
      setError(null);
    } else if (result.kind === "error" && result.category === "chat-not-found") {
      setChat(null);
      setUnconfirmed(false);
      setError(t("This conversation ended. Start a new one.", "Cuộc trò chuyện đã kết thúc. Hãy bắt đầu lại."));
    } else setError(chatError(result, t, agent));
  }

  const director = <>
    {draft && <p className="muted">{t(
      `Optional. Draft with ${agent} using the film concept, episode brief, and output format. You can review and edit the result before applying it.`,
      `Không bắt buộc. Soạn với ${agent} từ ý tưởng phim, tóm tắt tập và định dạng đầu ra. Bạn có thể xem và sửa kết quả trước khi áp dụng.`,
    )}</p>}
    {ready && <p className="muted" id={`${id}-chat-notice`}>{t(
      "Preview may open a new conversation and end another active studio chat. Review the prompt before sending.",
      "Bản xem trước có thể mở cuộc trò chuyện mới và kết thúc cuộc trò chuyện đang hoạt động khác. Hãy xem lại yêu cầu trước khi gửi.",
    )}</p>}
    {ready && <>
      {draft && Boolean(catalog.length) && <DraftStyleCatalog catalog={catalog} value={preferredStyle} preference disabled={working}
        onChange={(style) => { setPreferredStyle(style); setPreview(null); }} />}
      {draft && <div>
        <label>
          <input type="checkbox" checked={stickmanDirector} disabled={working} aria-describedby={`${id}-stickman-note`}
            onChange={(event) => { setStickmanDirector(event.target.checked); setPreview(null); }} />{" "}
          Stickman Director
        </label>
        <p className="muted" id={`${id}-stickman-note`}>{t(
          "Planning only. Uses B1 Minimal Line Art as a visual reference. This option does not select a renderer.",
          "Chỉ dùng để lập kế hoạch. Tham khảo hình ảnh B1 Minimal Line Art. Tùy chọn này không chọn trình dựng.",
        )}</p>
      </div>}
      <div className="field">
        <label htmlFor={`${id}-prompt`}>{draft ? t("Extra direction (optional)", "Định hướng bổ sung (không bắt buộc)") : t(`What should ${agent} help you plan?`, `Bạn muốn ${agent} giúp lập kế hoạch gì?`)}</label>
        <textarea id={`${id}-prompt`} rows={3} maxLength={2400} value={question} onChange={(event) => { setQuestion(event.target.value); setPreview(null); }}
          placeholder={draft ? t("For example, tell the story without dialogue…", "Ví dụ, kể chuyện không dùng lời thoại…") : undefined} disabled={working} />
      </div>
      <div className="action-row">
        <button type="button" className="btn-small" aria-describedby={`${id}-chat-notice`} disabled={working || unconfirmed} onClick={() => void ask()}>
          {draft ? t("Preview draft request", "Xem trước yêu cầu soạn nháp") : t(`Plan with ${agent}`, `Lập kế hoạch với ${agent}`)}
        </button>
        {unconfirmed && <button type="button" disabled={busy} onClick={() => void checkConversation()}>{t("Check conversation", "Kiểm tra cuộc trò chuyện")}</button>}
        {chat?.status === "running" && <button type="button" disabled={busy} onClick={async () => {
          const result = await stopTurn(endpoint, code, chat.id);
          if (!mounted.current) return;
          if (result.kind === "ok") setChat(result.value);
          else setError(chatError(result, t, agent));
        }}>{t("Stop", "Dừng")}</button>}
      </div>
    </>}
    {working && <p role="status">{chat?.status === "running" ? t(`${agent} is writing…`, `${agent} đang viết…`) : t("Preparing the conversation…", "Đang chuẩn bị cuộc trò chuyện…")}</p>}
    {!ready && <p>{t(`Set up ${agent} chat in the companion to ask for a draft. You can type a plan below.`, `Thiết lập trò chuyện ${agent} trong trình đồng hành để nhờ viết bản nháp. Bạn có thể tự viết kế hoạch bên dưới.`)}</p>}
    {chat?.turns.at(-1)?.outcome === "failed" && <p role="alert" className="proto-warn">{chat.turns.at(-1)?.problem === "limit" ? t(`${agent} reported a usage limit.`, `${agent} báo đã chạm giới hạn sử dụng.`) : t(`${agent} could not finish. Check the companion setup before trying again.`, `${agent} chưa hoàn tất. Hãy kiểm tra thiết lập trình đồng hành trước khi thử lại.`)}</p>}
    {preview && (
      <section className="codex-chat-preview" aria-label={t(`What ${agent} will receive`, `Nội dung ${agent} sẽ nhận`)}>
        <pre className="local-film-brief">{preview.draft.instructions}</pre>
        <pre className="local-film-brief">{preview.draft.input}</pre>
        <div className="action-row">
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void send()}>{t(`Send to ${agent}`, `Gửi cho ${agent}`)}</button>
          <button type="button" disabled={busy} onClick={() => setPreview(null)}>{t("Cancel", "Hủy")}</button>
        </div>
      </section>
    )}
    {suggestion && draft && <StudioDraftReply key={`${chat?.id}:${completed?.index}`} reply={suggestion} current={draft.current} editableEpisodeDraft catalog={catalog} seconds={duration}
      disabled={working || draft.disabled || preview !== null || unconfirmed}
      onApply={async (parts) => {
        setBusy(true);
        try { return await draft.onApply(parts); }
        finally { if (mounted.current) setBusy(false); }
      }} />}
    {suggestion && !draft && (
      <details>
        <summary>{t(`${agent}’s latest plan`, `Kế hoạch mới nhất của ${agent}`)}</summary>
        <pre className="local-film-brief">{suggestion}</pre>
        <div className="action-row">
          <button type="button" className="btn-small" disabled={suggestion.length > PLAN_LIMIT} onClick={() => onPlan(suggestion)}>{t("Use this plan", "Dùng kế hoạch này")}</button>
        </div>
        {suggestion.length > PLAN_LIMIT && <p>{t("This reply is too long to attach. Paste the parts you want to use below.", "Phản hồi này quá dài để đính kèm. Hãy dán phần bạn muốn dùng bên dưới.")}</p>}
      </details>
    )}
    {chatTools}
  </>;

  return (
    <div className={styles.workbench}>
      {draft ? <div className={`studio-planning ${styles.directorPane}`}>
        <details className={styles.draftShortcut}>
          <summary>{t("Draft script & shot plan", "Soạn kịch bản và kế hoạch cảnh quay")}</summary>
          <div>{director}</div>
        </details>
      </div> : <section className={`studio-planning ${styles.directorPane}`} aria-labelledby={`${id}-director`}>
        <h4 id={`${id}-director`}>{t(`Draft with ${agent}`, `Soạn với ${agent}`)}</h4>
        {director}
      </section>}
      <section className={styles.draftPane} aria-labelledby={`${id}-draft`}>
        <h4 id={`${id}-draft`}>{t("Production draft", "Bản nháp sản xuất")}</h4>
        {context}
        {error && <p role="alert" className="proto-warn">{error}</p>}
        <div className="field">
          <label htmlFor={`${id}-plan`}>{t("Plan for the video (optional)", "Kế hoạch video (không bắt buộc)")}</label>
          <textarea id={`${id}-plan`} rows={4} value={savedStyle.notes} maxLength={PLAN_LIMIT} disabled={busy} onChange={(event) => {
            const value = savedStyle.kind === "styled" ? writeStylePlan(event.target.value, savedStyle.plan) : event.target.value;
            if (value.length <= PLAN_LIMIT) onPlan(value);
          }} />
          {loadPlan && <button type="button" className="btn-small" disabled={working} onClick={async () => {
            setBusy(true);
            const result = await loadPlan();
            if (!mounted.current) return;
            setBusy(false);
            const next = result.kind === "ok" && savedStyle.kind === "styled" ? writeStylePlan(result.value, savedStyle.plan) : result.kind === "ok" ? result.value : null;
            if (next !== null && next.length <= PLAN_LIMIT) onPlan(next);
            else if (result.kind === "error" && result.category === "no-selected-plan") setError(t("This episode has no selected shot plan.", "Tập này chưa chọn kế hoạch cảnh quay."));
            else setError(t("Could not load the selected shot plan or it exceeds 12,000 characters.", "Không tải được kế hoạch đã chọn hoặc kế hoạch dài hơn 12.000 ký tự."));
          }}>{draft ? t("Use saved shot plan", "Dùng kế hoạch cảnh quay đã lưu") : t("Use selected shot plan", "Dùng kế hoạch cảnh quay đã chọn")}</button>}
        </div>
        {savedStyle.kind === "styled" && <DraftStyleEditor plan={savedStyle.plan} catalog={catalog} seconds={duration}
          disabled={busy || draft?.disabled === true} onChange={(next) => {
            const value = writeStylePlan(savedStyle.notes, next);
            if (value.length <= PLAN_LIMIT) onPlan(value);
          }} />}
        {invalidStyle && <p role="alert">{invalidStyle}</p>}
        {draftTools}
      </section>
    </div>
  );
}
