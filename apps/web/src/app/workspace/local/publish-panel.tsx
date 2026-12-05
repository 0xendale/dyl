"use client";

import { useCallback, useEffect, useId, useState, type Ref } from "react";
import { readJobFile, readJobPublishingKit, type ChatProvider, type VideoJob } from "../../../lib/film-companion";
import { useUi } from "../../../lib/language";
import { COVER_SAFE_AREA, PUBLISHING_CHAT_PROMPT, publishingFields, readPublishingKit, type PublishingKit, type PublishingPlatform } from "../../../lib/publishing-kit.mjs";
import { CodexChat } from "./codex-chat";
import styles from "./publish-panel.module.css";

export type PublishConnection = {
  readonly endpoint: string;
  readonly code: string;
  readonly providers?: readonly ChatProvider[];
  readonly defaultProvider?: ChatProvider | null;
  readonly scriptContext?: boolean;
};

const PLATFORMS = [
  ["tiktok", "TikTok"],
  ["reels", "Instagram Reels"],
  ["shorts", "YouTube Shorts"],
] as const;

export function PublishPanel({ conn, filmId, job, onChat, disclosureRef, defaultPlatform = "tiktok" }: {
  readonly conn: PublishConnection;
  readonly filmId: string;
  readonly disclosureRef?: Ref<HTMLDetailsElement>;
  readonly job: VideoJob;
  readonly defaultPlatform?: PublishingPlatform;
  readonly onChat?: ((id: string | null) => void) | undefined;
}) {
  const { t } = useUi();
  const id = useId();
  const [opened, setOpened] = useState(false);
  const [raw, setRaw] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<"update" | "reconnect" | "unavailable" | null>(null);
  const [readVersion, setReadVersion] = useState(0);
  const [poster, setPoster] = useState<string | null>(null);
  const [platform, setPlatform] = useState<PublishingPlatform>(defaultPlatform);
  const [chatOpened, setChatOpened] = useState(false);
  const [draft, setDraft] = useState<PublishingKit | null>(null);
  const [replyProblem, setReplyProblem] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const { endpoint, code, providers, defaultProvider } = conn;

  useEffect(() => {
    if (!opened) return;
    let cancelled = false;
    setRaw(undefined);
    setError(null);
    void readJobPublishingKit(endpoint, code, filmId, job.id).then((result) => {
      if (cancelled) return;
      if (result.kind === "ok") setRaw(result.value);
      else if (result.kind === "error" && result.category === "not-found") setError("update");
      else if (result.kind === "refused") setError("reconnect");
      else setError("unavailable");
    });
    return () => { cancelled = true; };
  }, [opened, endpoint, code, filmId, job.id, readVersion]);

  useEffect(() => {
    if (!opened || !job.poster) return;
    let cancelled = false;
    let url: string | null = null;
    void readJobFile(endpoint, code, filmId, job.id, "poster").then((result) => {
      if (cancelled || result.kind !== "ok") return;
      url = URL.createObjectURL(result.value);
      setPoster(url);
    }).catch(() => {});
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [opened, endpoint, code, filmId, job.id, job.poster]);

  const receiveReply = useCallback((reply: string) => {
    const kit = readPublishingKit(reply);
    if (kit) setDraft(kit);
    setReplyProblem(!kit);
  }, []);
  const kit = draft ?? (raw ? readPublishingKit(raw) : null);
  const fields = kit ? publishingFields(kit, platform) : null;
  const titleLabel = platform === "shorts" ? t("Title", "Tiêu đề") : t("Title hook", "Câu mở đầu");
  const captionLabel = platform === "shorts" ? t("Description", "Mô tả") : t("Caption", "Chú thích");
  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus(t(`Copied ${label}.`, `Đã sao chép ${label}.`));
    } catch {
      setCopyStatus(t("Clipboard unavailable. Select and copy the text.", "Không dùng được bảng nhớ tạm. Hãy chọn và sao chép văn bản."));
    }
  };
  const field = (label: string, value: string, count?: number, limit?: number) => (
    <div className={styles.field}>
      <div className={styles.actions}>
        <strong>{label}</strong>
        {count !== undefined && <small>{count}{limit !== undefined && ` / ${limit}`}</small>}
        <button type="button" className="btn-small" aria-label={t(`Copy ${label}`, `Sao chép ${label}`)} onClick={() => void copy(label, value)}>
          {t("Copy", "Sao chép")}
        </button>
      </div>
      {count !== undefined && limit !== undefined && count > limit && <p className="proto-warn">{t(`Over by ${count - limit}.`, `Vượt quá ${count - limit}.`)}</p>}
      <p className={styles.text}>{value}</p>
    </div>
  );
  const isVertical = job.aspect === "9:16";
  const guide = COVER_SAFE_AREA;

  return (
    <details ref={disclosureRef} className={styles.panel} onToggle={(e) => { if (e.currentTarget.open) setOpened(true); }}>
      <summary>{t("Publish", "Đăng video")}</summary>
      {opened && (
        <>
          {error && (
            <p role="alert">{error === "update" ? t("Restart the companion from the updated project, then reconnect.", "Chạy lại trình đồng hành từ dự án đã cập nhật, rồi kết nối lại.")
                : error === "reconnect" ? t("Reconnect with the current code from the companion terminal.", "Kết nối lại bằng mã hiện tại trong terminal.")
                  : t("Could not load the publishing kit. Check that the companion is running, then retry.", "Không tải được nội dung đăng. Hãy kiểm tra trình đồng hành rồi thử lại.")}{" "}
              <button type="button" className="btn-small" onClick={() => setReadVersion((n) => n + 1)}>{t("Retry", "Thử lại")}</button>
            </p>
          )}
          {!error && raw === undefined && <p role="status">{t("Reading the publishing kit…", "Đang đọc nội dung đăng…")}</p>}
          {fields && kit && (
            <>
              <div className={styles.actions} role="tablist" aria-label={t("Publishing platform", "Nền tảng đăng")}>
                {PLATFORMS.map(([key, name], index) => (
                  <button key={key} id={`${id}-${key}`} type="button" role="tab" className="btn-small"
                    aria-selected={platform === key} aria-controls={`${id}-fields`} tabIndex={platform === key ? 0 : -1}
                    onClick={() => { setPlatform(key); setCopyStatus(""); }}
                    onKeyDown={(e) => {
                      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
                      e.preventDefault();
                      const next = e.key === "Home" ? 0 : e.key === "End" ? PLATFORMS.length - 1
                        : (index + PLATFORMS.length + (e.key === "ArrowRight" ? 1 : -1)) % PLATFORMS.length;
                      const nextPlatform = PLATFORMS[next]![0];
                      setPlatform(nextPlatform);
                      setCopyStatus("");
                      document.getElementById(`${id}-${nextPlatform}`)?.focus();
                    }}>
                    {name}
                  </button>
                ))}
              </div>
              <div id={`${id}-fields`} role="tabpanel" aria-labelledby={`${id}-${platform}`}>
                {platform === "tiktok" && <p className="muted">{t("Caption counts use TikTok’s Direct Post API reference.", "Số ký tự chú thích dựa trên tài liệu API Direct Post của TikTok.")}</p>}
                {field(titleLabel, fields.title, fields.titleCount, fields.limits.title)}
                {field(captionLabel, fields.caption, fields.captionCount, fields.limits.caption)}
                {fields.tags && field(t("Hashtags", "Thẻ hashtag"), fields.tags, fields.hashtagCount, fields.limits.hashtags)}
                {!fields.tags && fields.limits.hashtags !== undefined && fields.hashtagCount > fields.limits.hashtags &&
                  <p className="proto-warn">{t(`${fields.hashtagCount} / ${fields.limits.hashtags} hashtags in the text.`, `${fields.hashtagCount} / ${fields.limits.hashtags} hashtag trong văn bản.`)}</p>}
                {field(platform === "shorts" ? t("Description with hashtags", "Mô tả kèm hashtag") : t("Ready-to-paste caption", "Chú thích để dán"), fields.paste, fields.pasteCount, fields.limits.caption)}
                {kit.aiLabel && field(t("AI disclosure", "Công bố dùng AI"), kit.aiLabel)}
                {kit.pinnedComment && field(t("Pinned comment", "Bình luận ghim"), kit.pinnedComment)}
              </div>
            </>
          )}
          {raw && !kit && field("post.md", raw)}
          {raw === null && !draft && <p className="muted">{t("This video has no publishing kit.", "Video này chưa có nội dung đăng.")}</p>}
          {!kit && raw === null && !!providers?.length && !chatOpened && (
            <button type="button" className="btn-small btn-primary" onClick={() => setChatOpened(true)}>
              {t("Make a publishing kit", "Soạn nội dung đăng")}
            </button>
          )}
          {chatOpened && providers?.length && (
            <details open className={styles.panel}>
              <summary>{t("Draft with the film agent", "Soạn với trợ lý làm phim")}</summary>
              <CodexChat endpoint={endpoint} code={code} filmId={filmId} providers={providers} defaultProvider={defaultProvider ?? null}
                scriptContext={conn.scriptContext ?? false}
                initialMessage={`${PUBLISHING_CHAT_PROMPT}\n\nRender settings (quoted data): ${JSON.stringify({ style: job.styleName, aspect: job.aspect, plannedSeconds: job.seconds })}`}
                onCompletedReply={receiveReply} onChat={(active) => onChat?.(active)} />
              {replyProblem && <p role="status">{t("The reply has no readable publishing kit. Ask for the fenced format again.", "Phản hồi chưa có nội dung đăng đọc được. Hãy yêu cầu lại đúng định dạng khối.")}</p>}
            </details>
          )}
          {(poster || kit?.cover) && (
            <section className={styles.cover} aria-label={t("Cover", "Ảnh bìa")}>
              <h5>{t("Cover", "Ảnh bìa")}</h5>
              {poster && (
                <figure>
                  <div className={styles.coverImage} data-vertical={isVertical}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- This is an authenticated local blob. */}
                    <img src={poster} alt={t("Video poster", "Ảnh bìa video")} />
                    {isVertical && <>
                      <div className={styles.crop} aria-hidden="true" />
                      <div className={styles.safe} aria-hidden="true" style={{ inset: `${guide.top}% ${guide.right}% ${guide.bottom}% ${guide.left}%` }} />
                    </>}
                  </div>
                  {isVertical && <figcaption>{t("9:16 full frame · dashed 3:4 grid crop · dotted UI guide (approximate)", "Toàn khung 9:16 · nét đứt là khung lưới 3:4 · nét chấm là vùng giao diện ước tính")}</figcaption>}
                  <a href={poster} download="poster.jpg">{t("Download poster", "Tải ảnh bìa")}</a>
                </figure>
              )}
              {kit?.cover && (
                <>
                  {"frameSeconds" in kit.cover
                    ? field(t("Frame time", "Thời điểm khung hình"), `${kit.cover.frameSeconds}s`)
                    : field(t("Cover prompt", "Mô tả ảnh bìa"), kit.cover.framePrompt)}
                  {field(t("Cover text", "Chữ trên ảnh bìa"), kit.cover.text)}
                  {field(t("Cover rationale", "Lý do chọn bìa"), kit.cover.reason)}
                </>
              )}
            </section>
          )}
          <p role="status" className="muted">{copyStatus}</p>
        </>
      )}
    </details>
  );
}
