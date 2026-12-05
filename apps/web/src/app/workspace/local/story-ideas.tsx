"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useUi } from "../../../lib/language";
import { createFilm, previewTurn, readChat, sendTurn, startChat, type Chat, type ChatPreview, type CompanionFilm, type ReplyLanguage, type Result } from "../../../lib/film-companion";
import { ideaBrief, readStoryIdeas, trendIdeaTopic, type StoryIdea } from "../../../lib/story-ideas";

import { StudioTrends } from "./studio-trends";

// The Story step of making a video: brainstorm original film ideas with the agent (chat task "story-ideas"), then turn
// one into a new film. Like the film chat, nothing is sent before the owner sees the exact preview and presses Send.
// The chat belongs to `filmId` (its brief is shared); the companion keeps one chat, so starting this one ends any other.

const POLL_MS = 700;
const watching = (c: Chat | null) => c?.status === "starting" || c?.status === "running" || c?.status === "stopping";

export function StoryIdeas({ endpoint, code, filmId, onChat, onFilmCreated, available = true, showHeading = true }: { readonly available?: boolean; readonly showHeading?: boolean; readonly endpoint: string; readonly code: string; readonly filmId: string; readonly onChat?: ((id: string | null) => void) | undefined; readonly onFilmCreated: (film: CompanionFilm) => void }) {
  const { t, lang } = useUi();
  const id = useId();
  const [topic, setTopic] = useState("");
  const [chat, setChat] = useState<Chat | null>(null);
  // a message waiting for a starting chat to become ready, then previewed
  const [pending, setPending] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ readonly value: ChatPreview; readonly message: string; readonly language: ReplyLanguage } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const failure = (r: Result<unknown>) =>
    r.kind === "unknown"
      ? t("No answer that can be trusted came back. Try again.", "Không có câu trả lời đáng tin nào quay lại. Hãy thử lại.")
      : r.kind === "refused"
        ? t("The connection code was refused. Disconnect and connect again.", "Mã kết nối bị từ chối. Hãy ngắt kết nối rồi kết nối lại.")
        : r.kind === "error" && r.category === "bad-request"
          ? t("This companion does not offer story ideas. Update Draw Your Life and start the companion again.", "Trình đồng hành này chưa có gợi ý câu chuyện. Hãy cập nhật Draw Your Life rồi chạy lại trình đồng hành.")
          : t("The companion refused this request.", "Trình đồng hành từ chối yêu cầu này.");

  // follow a starting or answering chat
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!chat || !watching(chat)) return;
    const forId = chat.id;
    const timer = setTimeout(async () => {
      const r = await readChat(endpoint, code, forId);
      if (!alive.current) return;
      if (r.kind === "ok") setChat(r.value);
      else if (r.kind === "error" && r.category === "chat-not-found") setChat(null);
      else setTick((n) => n + 1);
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [chat, tick, endpoint, code]);

  const makePreview = async (c: Chat, message: string) => {
    setBusy(true);
    const language = lang;
    const r = await previewTurn(endpoint, code, c.id, message, language, "story-ideas");
    if (!alive.current) return;
    setBusy(false);
    if (r.kind === "ok") setPreview({ value: r.value, message, language });
    else setNotice(failure(r));
  };
  useEffect(() => {
    if (chat?.status === "ready" && pending !== null) {
      setPending(null);
      void makePreview(chat, pending);
    } else if (chat?.status === "ended" && pending !== null) setPending(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat, pending]);

  const ask = async (message: string) => {
    if (busy || watching(chat)) return;
    setNotice(null);
    setPreview(null);
    if (chat?.status === "ready") return makePreview(chat, message);
    setBusy(true);
    const r = await startChat(endpoint, code, filmId);
    if (!alive.current) return;
    setBusy(false);
    if (r.kind !== "ok") return setNotice(failure(r));
    onChat?.(r.value.id);
    setChat(r.value);
    setPending(message);
  };
  const send = async () => {
    if (!chat || !preview || busy) return;
    const p = preview;
    setBusy(true);
    const r = await sendTurn(endpoint, code, chat.id, p.value, p.message, p.language, "story-ideas");
    if (!alive.current) return;
    setBusy(false);
    setPreview(null);
    if (r.kind === "ok") setChat(r.value);
    else setNotice(failure(r));
  };
  const adoptIdea = async (idea: StoryIdea) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const r = await createFilm(endpoint, code, { title: idea.title, brief: ideaBrief(idea) });
    if (!alive.current) return;
    setBusy(false);
    if (r.kind === "ok") onFilmCreated(r.value);
    else
      setNotice(
        r.kind === "unknown"
          ? t("No answer that can be trusted came back, so the film may have been created. Refresh the film list before trying again.", "Không có câu trả lời đáng tin nào quay lại, nên phim có thể đã được tạo. Hãy làm mới danh sách phim trước khi thử lại.")
          : t("The companion refused this request; the film was not created.", "Trình đồng hành từ chối yêu cầu này; phim chưa được tạo."),
      );
  };

  const last = chat?.turns.filter((x) => x.task === "story-ideas").at(-1);
  const ideas = last?.outcome === "completed" ? readStoryIdeas(last.reply) : null;
  const working = busy || watching(chat) || pending !== null;

  return (
    <section className="story-ideas" aria-labelledby={showHeading ? `${id}-heading` : undefined}>
      {showHeading && <h4 id={`${id}-heading`}>{t("Story ideas", "Ý tưởng câu chuyện")}</h4>}
      <StudioTrends endpoint={endpoint} code={code} disabled={working} onTopic={available ? (title) => {
        const message = trendIdeaTopic(title);
        setTopic(message);
        void ask(message);
      } : undefined} expanded={!showHeading} />
      {available ? <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (topic.trim()) void ask(topic.trim());
        }}
      >
        <div className="field">
          <label htmlFor={`${id}-topic`}>{t("What's your film about?", "Phim của bạn nói về điều gì?")}</label>
          <textarea id={`${id}-topic`} value={topic} rows={2} maxLength={2000} onChange={(e) => setTopic(e.target.value)} />
        </div>
        <button type="submit" className="btn-primary" disabled={working || !topic.trim()}>
          {t("Give me ideas", "Gợi ý cho tôi")}
        </button>
      </form>
      <p className="codex-note muted">{t("Asking for ideas starts its own agent chat about this film, which ends any other agent chat.", "Hỏi ý tưởng sẽ mở một cuộc trò chuyện riêng với trợ lý về phim này, và kết thúc các cuộc trò chuyện khác.")}</p>
      </> : <p className="muted">{t("Connect an agent to draft story ideas from a topic.", "Kết nối trợ lý để tạo ý tưởng từ chủ đề.")}</p>}
      {notice && <p role="alert" className="proto-warn">{notice}</p>}
      {preview && (
        <div className="codex-chat-preview" tabIndex={0} aria-label={t("What will be shared", "Những gì sẽ được chia sẻ")}>
          <p className="muted">{t("Exactly this will be sent: the fixed instructions, then your turn.", "Đúng nội dung này sẽ được gửi: chỉ dẫn cố định, rồi lượt của bạn.")}</p>
          <pre className="local-film-brief" data-preview="instructions">{preview.value.instructions}</pre>
          <pre className="local-film-brief" data-preview="input">{preview.value.input}</pre>
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void send()}>
            {t("Send", "Gửi")}
          </button>{" "}
          <button type="button" className="btn-small" onClick={() => setPreview(null)}>
            {t("Cancel", "Huỷ")}
          </button>
        </div>
      )}
      <div aria-live="polite">
        {working && !preview && <p className="muted">{t("Thinking of ideas…", "Đang nghĩ ý tưởng…")}</p>}
        {chat?.status === "ended" && <p className="muted">{t("The agent chat ended. Ask again to start a new one.", "Cuộc trò chuyện với trợ lý đã kết thúc. Hãy hỏi lại để bắt đầu cuộc mới.")}</p>}
        {last && last.outcome !== "running" && last.outcome !== "stopping" && !ideas && (
          <p className="proto-empty">{t("No ideas this page can read came back. Ask again.", "Không nhận được ý tưởng nào trang này đọc được. Hãy hỏi lại.")}</p>
        )}
      </div>
      {ideas && (
        <ul className="story-idea-list">
          {ideas.map((idea, i) => (
            <li key={`${last!.index}:${i}`} className="story-idea">
              <h5 id={`${id}-idea-${i}`}>{idea.title}</h5>
              <p>
                <span role="img" aria-label={t(`${idea.score} of 5 stars`, `${idea.score} trên 5 sao`)}>{"★".repeat(idea.score) + "☆".repeat(5 - idea.score)}</span>
              </p>
              <p>{idea.logline}</p>
              <p><strong>{t("Hook", "Mở đầu")}:</strong> {idea.hook}</p>
              <ol aria-label={t("Three tries", "Ba lần thử")}>
                {idea.tries.map((x, n) => <li key={n}>{x}</li>)}
              </ol>
              <p><strong>{t("Twist", "Bất ngờ")}:</strong> {idea.twist}</p>
              <button type="button" className="btn-primary" disabled={working} onClick={() => void adoptIdea(idea)} aria-describedby={`${id}-idea-${i}`}>
                {t("Use as a new film", "Dùng làm phim mới")}
              </button>{" "}
              <button type="button" className="btn-small" disabled={working} onClick={() => void ask(`More ideas like this one, each clearly different from it:\n${idea.title}: ${idea.logline}`)} aria-describedby={`${id}-idea-${i}`}>
                {t("More like this", "Thêm ý tưởng như vầy")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
