"use client";

import { PHOTO_STUDY } from "../../../lib/photo-study";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useUi, type Translate } from "../../../lib/language";
import { adoptScript, commitImport, previewImport, readMaterials, readOperation, readRevisionText, undoScript, writeManualPlan, type Adoption, type ImportPreview, type MaterialStore, type Materials, type Result, type ScriptOperation } from "../../../lib/film-companion";

// Script materials: an explicit import of a completed chat reply as reusable script text, and the script a film uses.
// Text is shown only as plain text. The companion keeps the materials in the workspace (docs/SCRIPT_MATERIALS.md);
// this page sends ids and choices, never text. An operation id is made once per intent and reused only for an
// explicit retry of the same request.

type Conn = { readonly endpoint: string; readonly code: string };
type PlanTarget = { readonly filmId: string; readonly materialId: string; readonly revision: number; readonly sha256: string; readonly operationId: string; readonly title: string };

// The words that differ between the script store and the shot-plan store (#85); the same panels serve both.
function words(t: Translate, store: MaterialStore) {
  return store === "plans"
    ? {
        importHeading: t("Save this reply as a shot plan", "Lưu câu trả lời này làm kế hoạch cảnh quay"),
        newKind: t("A new shot plan", "Kế hoạch cảnh quay mới"),
        reviseKind: t("A new revision of an existing shot plan", "Phiên bản mới của kế hoạch có sẵn"),
        titleLabel: t("Plan title", "Tên kế hoạch"),
        none: t("no shot plan", "chưa có kế hoạch"),
        previewNote: t("The whole reply below, exactly as shown in the chat (Codex's notes included), is stored as a plain-text shot plan. It is not interpreted, approved or run, and the script is not changed.", "Toàn bộ câu trả lời dưới đây, đúng như hiển thị trong cuộc trò chuyện (kể cả ghi chú của Codex), được lưu làm kế hoạch cảnh quay dạng văn bản thuần. Nó không được diễn giải, phê duyệt hay chạy, và kịch bản không bị thay đổi."),
        noFilmChanges: t("No film's shot plan changes.", "Không phim nào đổi kế hoạch cảnh quay."),
        heading: t("Shot plan", "Kế hoạch cảnh quay"),
        noneSelected: t("No shot plan selected for this film.", "Phim này chưa chọn kế hoạch cảnh quay."),
        chooseLabel: t("Use another shot plan revision", "Dùng phiên bản kế hoạch khác"),
      }
    : {
        importHeading: t("Import this reply as script text", "Nhập câu trả lời này làm kịch bản"),
        newKind: t("A new script material", "Tư liệu kịch bản mới"),
        reviseKind: t("A new revision of an existing material", "Phiên bản mới của tư liệu có sẵn"),
        titleLabel: t("Material title", "Tên tư liệu"),
        none: t("no script", "chưa có kịch bản"),
        previewNote: t("The whole reply below, exactly as shown in the chat (Codex's notes included), is stored as plain script text. It is not interpreted or run.", "Toàn bộ câu trả lời dưới đây, đúng như hiển thị trong cuộc trò chuyện (kể cả ghi chú của Codex), được lưu làm văn bản kịch bản thuần. Nó không được diễn giải hay chạy."),
        noFilmChanges: t("No film's script changes.", "Không phim nào đổi kịch bản."),
        heading: t("Script", "Kịch bản"),
        noneSelected: t("No script selected for this film.", "Phim này chưa chọn kịch bản."),
        chooseLabel: t("Use another script revision", "Dùng phiên bản kịch bản khác"),
      };
}

// Refusals name the store they came from and, for a damaged store, the command that inspects that same store.
function refusal(t: Translate, r: Result<unknown>, store: MaterialStore = "scripts"): string {
  const c = r.kind === "error" ? r.category : r.kind;
  const plans = store === "plans";
  switch (c) {
    case "store-foreign":
    case "store-unsupported":
    case "store-corrupt":
      return unusable(t, store);
    case "stale":
      if (plans) return t("The shot plan or the film's shot plan changed since the preview. Preview again.", "Kế hoạch hoặc kế hoạch cảnh quay của phim đã đổi sau khi xem trước. Hãy xem trước lại.");
      return t("The material or the film's script changed since the preview. Preview again.", "Tư liệu hoặc kịch bản của phim đã đổi sau khi xem trước. Hãy xem trước lại.");
    case "candidate-unknown":
      return t("The companion no longer holds this preview (it restarted or the preview expired). Preview again.", "Trình đồng hành không còn giữ bản xem trước này (đã khởi động lại hoặc hết hạn). Hãy xem trước lại.");
    case "source-unavailable":
      if (plans) return t("Only a completed reply to the shot-plan request in the current chat can be saved as a shot plan.", "Chỉ có thể lưu làm kế hoạch câu trả lời đã hoàn tất cho yêu cầu lập kế hoạch trong cuộc trò chuyện hiện tại.");
      return t("Only a completed reply of the current chat can be imported.", "Chỉ có thể nhập câu trả lời đã hoàn tất của cuộc trò chuyện hiện tại.");
    case "text-invalid":
      if (plans) return t("This reply cannot be stored as a shot plan (blank or too large).", "Không thể lưu câu trả lời này làm kế hoạch cảnh quay (trống hoặc quá lớn).");
      return t("This reply cannot be stored as script text (blank or too large).", "Không thể lưu câu trả lời này làm kịch bản (trống hoặc quá lớn).");
    case "undo-conflict":
      if (plans) return t("The film's shot plan changed after that, so it was not undone.", "Kế hoạch cảnh quay của phim đã đổi sau đó, nên không hoàn tác.");
      return t("The film's script changed after that, so it was not undone.", "Kịch bản của phim đã đổi sau đó, nên không hoàn tác.");
    case "read-only":
      if (plans) return t("Shot plans are read-only here: another companion may hold their writer lock.", "Kế hoạch cảnh quay chỉ đọc ở đây: có thể một trình đồng hành khác đang giữ khóa ghi của chúng.");
      return t("Script materials are read-only here: another companion may hold the writer lock.", "Tư liệu kịch bản chỉ đọc ở đây: có thể một trình đồng hành khác đang giữ khóa ghi.");
    case "ledger-full":
      if (plans) return t("The shot plans ledger is full; nothing more can be recorded.", "Sổ kế hoạch cảnh quay đã đầy; không thể ghi thêm.");
      return t("The script materials ledger is full; nothing more can be recorded.", "Sổ tư liệu kịch bản đã đầy; không thể ghi thêm.");
    case "write-failed":
      return t("Saving failed before anything was published; nothing changed.", "Lưu thất bại trước khi công bố; không có gì thay đổi.");
    case "revision-unavailable":
      return t("That revision's text is missing or changed on disk.", "Văn bản của phiên bản đó bị thiếu hoặc đã thay đổi trên đĩa.");
    case "unknown":
      return t("No answer that can be trusted came back: it may have been saved. Check before doing anything else.", "Không có câu trả lời đáng tin: có thể đã được lưu. Hãy kiểm tra trước khi làm gì khác.");
    default:
      return t("The companion refused or could not answer this request; nothing was changed by this page.", "Trình đồng hành từ chối hoặc không trả lời được yêu cầu này; trang này không thay đổi gì.");
  }
}
// A damaged store: what it is, and the command that inspects exactly that store.
const unusable = (t: Translate, store: MaterialStore) =>
  store === "plans"
    ? t("The shot-plans folder cannot be used safely; nothing is changed. Run `pnpm film materials-inspect <film folder> --store shot-plans`.", "Không thể dùng an toàn thư mục kế hoạch cảnh quay; không có gì bị thay đổi. Hãy chạy `pnpm film materials-inspect <film folder> --store shot-plans`.")
    : t("The script materials folder cannot be used safely; nothing is changed. Run `pnpm film materials-inspect <film folder>`.", "Không thể dùng an toàn thư mục tư liệu kịch bản; không có gì bị thay đổi. Hãy chạy `pnpm film materials-inspect <film folder>`.");
const storeText = (t: Translate, m: Materials, store: MaterialStore = "scripts") =>
  m.state === "ok"
    ? m.writable
      ? null
      : store === "plans"
        ? t("Shot plans are read-only (another companion may hold their writer lock).", "Kế hoạch cảnh quay đang chỉ đọc (có thể trình đồng hành khác giữ khóa ghi của chúng).")
        : t("Script materials are read-only (another companion may hold the writer lock).", "Tư liệu kịch bản đang chỉ đọc (có thể trình đồng hành khác giữ khóa ghi).")
    : unusable(t, store);
const label = (m: Materials, a: Adoption | null | undefined, none: string) => {
  if (!a) return none;
  const title = m.materials.find((x) => x.id === a.materialId)?.title ?? a.materialId;
  return `${title} · r${a.revision}`;
};

// A request whose answer was lost: check what was recorded, or send exactly the same request again.
function Uncertain({ conn, operationId, retry, onSettled, store }: { readonly conn: Conn; readonly operationId: string; readonly retry: () => void; readonly onSettled: (op: ScriptOperation) => void; readonly store: MaterialStore }) {
  const { t } = useUi();
  const [note, setNote] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  return (
    <p role="alert" className="proto-warn">
      {t("No answer that can be trusted came back: it may have been saved.", "Không có câu trả lời đáng tin: có thể đã được lưu.")}{" "}
      <button
        type="button"
        className="btn-small"
        onClick={async () => {
          // checked in the store the request went to, never the other one
          const r = await readOperation(conn.endpoint, conn.code, operationId, store);
          if (!alive.current) return;
          if (r.kind === "ok") onSettled(r.value);
          // not recorded when asked is not proof it never will be: only the same request may be sent again
          else setNote(t("Not recorded when checked. You can send exactly the same request again; it is never applied twice.", "Chưa được ghi khi kiểm tra. Bạn có thể gửi lại đúng yêu cầu đó; nó không bao giờ được áp dụng hai lần."));
        }}
      >
        {t("Check", "Kiểm tra")}
      </button>{" "}
      <button type="button" className="btn-small" onClick={retry}>
        {t("Send the same request again", "Gửi lại đúng yêu cầu")}
      </button>
      {note && <span className="muted"> {note}</span>}
    </p>
  );
}

// Import of one completed reply. `filmId` is the chat's film, which "use for this film" applies to.
export function ImportScript({ conn, chatId, turnIndex, filmId, onChanged, onClose, store = "scripts" }: { readonly conn: Conn; readonly chatId: string; readonly turnIndex: number; readonly filmId: string; readonly onChanged: (op: ScriptOperation) => void; readonly onClose: () => void; readonly store?: MaterialStore }) {
  const { t } = useUi();
  const w = words(t, store);
  const id = useId();
  const defaultTitle = (n: number) => (store === "plans" ? t(`Shot plan ${n}`, `Kế hoạch cảnh quay ${n}`) : t(`Script draft ${n}`, `Bản thảo kịch bản ${n}`));
  const [materials, setMaterials] = useState<Materials | null>(null);
  const [mode, setMode] = useState<"new" | "revise">("new");
  const [title, setTitle] = useState(() => defaultTitle(1));
  const titleEdited = useRef(false);
  const [target, setTarget] = useState("");
  const [adopt, setAdopt] = useState(true);
  const [preview, setPreview] = useState<{ readonly value: ImportPreview; readonly key: string; readonly operationId: string } | null>(null);
  const [done, setDone] = useState<ScriptOperation | null>(null);
  const [lost, setLost] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    void readMaterials(conn.endpoint, conn.code, store).then((r) => {
      if (!alive.current) return;
      if (r.kind === "ok") {
        setMaterials(r.value);
        if (!titleEdited.current) setTitle(defaultTitle(r.value.materials.length + 1));
      } else {
        setError(refusal(t, r, store));
      }
    });
    return () => void (alive.current = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const material = materials?.materials.find((m) => m.id === target);
  const current = materials?.adoptions[filmId] ?? null;
  const key = JSON.stringify([mode, title, target, adopt]);
  const previewCurrent = preview !== null && preview.key === key;

  const makePreview = async () => {
    if (!materials) return;
    const destination = mode === "new" ? ({ kind: "new", title } as const) : ({ kind: "revise", materialId: target, expectedLatest: material?.revisions.length ?? 0 } as const);
    setBusy(true);
    setError(null);
    const r = await previewImport(conn.endpoint, conn.code, chatId, turnIndex, destination, adopt, adopt ? current : null, store);
    if (!alive.current) return;
    setBusy(false);
    if (r.kind === "ok") setPreview({ value: r.value, key, operationId: crypto.randomUUID() });
    else setError(refusal(t, r, store));
  };
  const commit = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    setLost(false);
    const r = await commitImport(conn.endpoint, conn.code, preview.value.candidateId, preview.operationId, store);
    if (!alive.current) return;
    setBusy(false);
    if (r.kind === "ok") settle(r.value);
    else if (r.kind === "unknown") setLost(true);
    else setError(refusal(t, r, store));
  };
  const settle = (op: ScriptOperation) => {
    setLost(false);
    setDone(op);
    onChanged(op);
  };

  const effect = preview?.value.effect;
  const name = mode === "new" ? title : (material?.title ?? "");
  return (
    <div className="script-import" role="group" aria-labelledby={`${id}-h`}>
      <h5 id={`${id}-h`}>{w.importHeading}</h5>
      {materials && storeText(t, materials, store) && <p className="proto-warn">{storeText(t, materials, store)}</p>}
      {done ? (
        <p role="status" className="muted">
          {done.outcome.material === "unchanged"
            ? t(`Same text as revision ${done.outcome.revision}: no new revision.`, `Giống văn bản của phiên bản ${done.outcome.revision}: không tạo phiên bản mới.`)
            : t(`Saved as revision ${done.outcome.revision}.`, `Đã lưu thành phiên bản ${done.outcome.revision}.`)}
          {done.outcome.adoption ? ` ${t("This film now uses it.", "Phim này giờ dùng nó.")}` : ""}
          {done.replayed ? ` ${t("(already recorded earlier)", "(đã được ghi trước đó)")}` : ""}
        </p>
      ) : (
        materials?.state === "ok" &&
        materials.writable && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!lost) void (previewCurrent ? commit() : makePreview());
            }}
          >
            {/* while the outcome is unknown the request stays exactly as sent: only Check or the same request again */}
            <fieldset disabled={lost} className="script-import-request">
            <fieldset className="field">
              <legend>{t("Save as", "Lưu thành")}</legend>
              <label>
                <input type="radio" name={`${id}-mode`} value="new" checked={mode === "new"} onChange={() => setMode("new")} /> {w.newKind}
              </label>
              <label>
                <input type="radio" name={`${id}-mode`} value="revise" checked={mode === "revise"} disabled={!materials.materials.length} onChange={() => setMode("revise")} /> {w.reviseKind}
              </label>
            </fieldset>
            {mode === "new" ? (
              <div className="field">
                <label htmlFor={`${id}-title`}>{w.titleLabel}</label>
                <input
                  id={`${id}-title`}
                  type="text"
                  maxLength={200}
                  value={title}
                  onChange={(e) => {
                    titleEdited.current = true;
                    setTitle(e.target.value);
                  }}
                />
              </div>
            ) : (
              <div className="field">
                <label htmlFor={`${id}-target`}>{t("Material", "Tư liệu")}</label>
                <select id={`${id}-target`} value={target} onChange={(e) => setTarget(e.target.value)}>
                  <option value="">{t("Choose…", "Chọn…")}</option>
                  {materials.materials.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title} · r{m.revisions.length}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <label className="field">
              <input type="checkbox" checked={adopt} onChange={(e) => setAdopt(e.target.checked)} /> {t("Use it for this film", "Dùng cho phim này")} <span className="muted">({t("now", "hiện tại")}: {label(materials, current, w.none)})</span>
            </label>
            {previewCurrent && effect && (
              <div className="script-preview">
                <p className="muted">
                  {w.previewNote}
                </p>
                <pre className="local-film-brief" data-import-preview="text">
                  {preview.value.text}
                </pre>
                <p data-import-effect={effect.material}>
                  {effect.material === "created"
                    ? t(`Creates “${name}”, revision 1.`, `Tạo “${name}”, phiên bản 1.`)
                    : effect.material === "revised"
                      ? t(`Adds revision ${effect.revision} to “${name}”. Films keep the revision they use.`, `Thêm phiên bản ${effect.revision} vào “${name}”. Các phim giữ phiên bản đang dùng.`)
                      : t(`Same text as revision ${effect.revision} of “${name}”: no new revision.`, `Giống văn bản phiên bản ${effect.revision} của “${name}”: không tạo phiên bản mới.`)}{" "}
                  {effect.adoption ? t(`This film will use it instead of: ${label(materials, effect.adoption.from, w.none)}.`, `Phim này sẽ dùng nó thay cho: ${label(materials, effect.adoption.from, w.none)}.`) : w.noFilmChanges}
                </p>
              </div>
            )}
            <div className="action-row">
              <button type="button" disabled={busy || lost || (mode === "new" ? !title.trim() : !target)} onClick={() => void makePreview()}>
                {t("Preview import", "Xem trước khi nhập")}
              </button>
              <button type="button" className="btn-primary" disabled={busy || lost || !previewCurrent} onClick={() => void commit()}>
                {t("Import", "Nhập")}
              </button>
            </div>
            </fieldset>
          </form>
        )
      )}
      {lost && preview && <Uncertain conn={conn} operationId={preview.operationId} retry={() => void commit()} onSettled={settle} store={store} />}
      {error && (
        <p role="alert" className="proto-warn">
          {error}
        </p>
      )}
      <button type="button" className="btn-small" disabled={lost} onClick={onClose}>
        {t("Close", "Đóng")}
      </button>
    </div>
  );
}

// A shot plan the owner types (no chat): saved as a new plan with manual provenance, never chosen for the film by
// itself. The text sent is exactly what is in the box; a lost answer may only be checked or sent again unchanged.
// After a verified save, one next action names that exact revision: "Choose" only preselects it in the plan chooser
// (`onUse`), where the owner confirms as for any revision; once the film uses it (`used`), "Preview" opens the Preview tab.
export function WritePlan({ conn, filmId, version, onChanged, used, onUse, onPreview }: { readonly conn: Conn; readonly filmId: string; readonly version: number; readonly onChanged: (op: ScriptOperation) => void; readonly used?: { readonly materialId: string; readonly revision: number } | null | undefined; readonly onUse?: ((materialId: string, revision: number) => void) | undefined; readonly onPreview?: (() => void) | undefined }) {
  const { t } = useUi();
  const id = useId();
  const [title, setTitle] = useState(() => t("My shot plan", "Kế hoạch cảnh quay của tôi"));
  const [text, setText] = useState("");
  type Req = { readonly operationId: string; readonly title: string; readonly text: string; readonly upgradeAcknowledged: boolean };
  const [sent, setSent] = useState<Req | null>(null);
  // whether the workspace's plans still need the version-2 upgrade: unknown (null) counts as needed
  const [upgradeNeeded, setUpgradeNeeded] = useState<boolean | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [lost, setLost] = useState(false);
  const [done, setDone] = useState<{ readonly title: string; readonly op: ScriptOperation } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const readUpgrade = async () => {
    const r = await readMaterials(conn.endpoint, conn.code, "plans");
    if (alive.current) setUpgradeNeeded(r.kind === "ok" && r.value.upgradeNeeded === false ? false : true);
  };
  useEffect(() => {
    void readUpgrade();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);
  const needsAgreement = upgradeNeeded !== false;
  const send = async (req: Req) => {
    setSent(req);
    setBusy(true);
    setError(null);
    setLost(false);
    const r = await writeManualPlan(conn.endpoint, conn.code, filmId, req.title, req.text, req.operationId, req.upgradeAcknowledged);
    if (!alive.current) return;
    setBusy(false);
    if (r.kind === "ok") settle(r.value, req.title);
    else if (r.kind === "unknown") setLost(true);
    else {
      setSent(null);
      if (r.kind === "error" && r.category === "upgrade-required") {
        // the companion's ledger, not this page's last read, decides: show the agreement again
        setUpgradeNeeded(true);
        setAgreed(false);
        return setError(t("This workspace's shot plans must be upgraded before the first hand-written plan is saved. Read the note and agree, then save again.", "Cần nâng cấp kế hoạch cảnh quay của không gian này trước khi lưu kế hoạch tự viết đầu tiên. Hãy đọc ghi chú và đồng ý, rồi lưu lại."));
      }
      setError(r.kind === "error" && r.category === "text-invalid" ? t("The plan text is blank or too large (at most 64000 characters).", "Văn bản kế hoạch trống hoặc quá lớn (tối đa 64000 ký tự).") : r.kind === "error" && r.category === "too-large" ? t("The plan text is too large to send.", "Văn bản kế hoạch quá lớn để gửi.") : refusal(t, r, "plans"));
    }
  };
  const settle = (op: ScriptOperation, savedTitle = sent?.title ?? title) => {
    setDone({ title: savedTitle, op });
    setSent(null);
    setLost(false);
    setText("");
    setAgreed(false);
    onChanged(op);
    void readUpgrade();
  };
  const canSave = !busy && !lost && title.trim() !== "" && text.trim() !== "" && (!needsAgreement || agreed);
  return (
    <form
      className="script-import"
      aria-labelledby={`${id}-h`}
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) void send({ operationId: crypto.randomUUID(), title, text, upgradeAcknowledged: needsAgreement && agreed });
      }}
    >
      <h5 id={`${id}-h`}>{t("Write a shot plan", "Tự viết kế hoạch cảnh quay")}</h5>
      <p className="muted">
        {t("Type the shots yourself; no agent or chat is used. The text is saved exactly as typed, as a new plan marked as written by hand. It does not change the film until you choose it in “Use another shot plan revision”.", "Tự gõ các cảnh quay; không dùng trợ lý hay trò chuyện. Văn bản được lưu đúng như bạn gõ, thành một kế hoạch mới ghi rõ là tự viết. Phim không đổi cho đến khi bạn chọn nó ở “Dùng phiên bản kế hoạch khác”.")}
      </p>
      {/* while the outcome is unknown the request stays exactly as sent: only Check or the same request again */}
      <fieldset disabled={lost || busy} className="script-import-request">
        <div className="field">
          <label htmlFor={`${id}-title`}>{t("Plan title", "Tên kế hoạch")}</label>
          <input id={`${id}-title`} type="text" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-text`}>{t("Shots", "Các cảnh quay")}</label>
          {!text && <button type="button" className="btn-small" onClick={() => {
            setText(PHOTO_STUDY);
            if (!title) setTitle(t("The photograph", "Bức ảnh"));
          }}>{t("Start with a 60-second sample (English)", "Dùng mẫu 60 giây (tiếng Anh)")}</button>}
          <textarea id={`${id}-text`} data-manual-plan="text" rows={8} maxLength={64000} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("Shot 1 · 4s · wide\nAction: …\n\nShot 2 · 3s · close\nAction: …", "Shot 1 · 4s · wide\nHành động: …\n\nShot 2 · 3s · close\nHành động: …")} />
          <span className="muted">{t("One “Shot N” heading per shot, with an optional duration (1.5–15 s) and framing (wide, medium, close). A numbered list or paragraphs also work.", "Mỗi cảnh một tiêu đề “Shot N”, có thể kèm thời lượng (1,5–15 giây) và khung hình (wide, medium, close). Danh sách đánh số hoặc các đoạn văn cũng được.")}</span>
        </div>
        {needsAgreement && (
          <div className="proto-warn" data-plan-upgrade>
            <p>
              {t(
                "Saving the first hand-written plan upgrades how this workspace stores its shot plans. After the upgrade, earlier versions of the Draw Your Life app and companion cannot open any saved shot plan in this workspace, including plans made with the agent. Updating them brings the plans back. The upgrade is not undone automatically. Scripts, films and resources are not affected.",
                "Lưu kế hoạch tự viết đầu tiên sẽ nâng cấp cách không gian này lưu kế hoạch cảnh quay. Sau khi nâng cấp, các phiên bản cũ của ứng dụng Draw Your Life và trình đồng hành không mở được bất kỳ kế hoạch cảnh quay đã lưu nào trong không gian này, kể cả kế hoạch do trợ lý lập. Cập nhật chúng sẽ lấy lại các kế hoạch. Việc nâng cấp không tự hoàn tác. Kịch bản, phim và tài nguyên không bị ảnh hưởng.",
              )}
            </p>
            <label>
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> {t("I agree to upgrade this workspace's shot plans", "Tôi đồng ý nâng cấp kế hoạch cảnh quay của không gian này")}
            </label>
          </div>
        )}
        <div className="action-row">
          <button type="submit" className="btn-primary" disabled={!canSave}>
            {t("Save shot plan", "Lưu kế hoạch cảnh quay")}
          </button>
        </div>
      </fieldset>
      {done && (
        <p role="status" data-manual-plan-saved={done.op.outcome.materialId ?? ""}>
          {onUse
            ? t(`Saved “${done.title}” as a new shot plan, revision ${done.op.outcome.revision}. This film does not use it until you choose it.`, `Đã lưu “${done.title}” thành kế hoạch cảnh quay mới, phiên bản ${done.op.outcome.revision}. Phim chưa dùng nó cho đến khi bạn chọn.`)
            : t(`Saved “${done.title}” as a new shot plan, revision ${done.op.outcome.revision}. Choose it in “Use another shot plan revision” to use it for this film.`, `Đã lưu “${done.title}” thành kế hoạch cảnh quay mới, phiên bản ${done.op.outcome.revision}. Hãy chọn nó ở “Dùng phiên bản kế hoạch khác” để dùng cho phim này.`)}
          {done.op.replayed ? ` ${t("(already recorded earlier)", "(đã được ghi trước đó)")}` : ""}
        </p>
      )}
      {done && done.op.outcome.materialId && done.op.outcome.revision !== null && (
        <p className="action-row" data-manual-plan-next>
          {used?.materialId === done.op.outcome.materialId && used.revision === done.op.outcome.revision
            ? onPreview && (
                <button type="button" className="btn-small btn-primary" onClick={onPreview}>
                  {t(`Preview “${done.title}” · r${done.op.outcome.revision}`, `Xem trước “${done.title}” · r${done.op.outcome.revision}`)}
                </button>
              )
            : onUse && (
                <button type="button" className="btn-small" onClick={() => onUse(done.op.outcome.materialId!, done.op.outcome.revision!)}>
                  {t(`Choose “${done.title}” · r${done.op.outcome.revision} for this film…`, `Chọn “${done.title}” · r${done.op.outcome.revision} cho phim này…`)}
                </button>
              )}
        </p>
      )}
      {lost && sent && <Uncertain conn={conn} operationId={sent.operationId} retry={() => void send(sent)} onSettled={settle} store="plans" />}
      {error && (
        <p role="alert" className="proto-warn">
          {error}
        </p>
      )}
    </form>
  );
}

// The script an opened film uses: show it, choose another revision of any material, undo this page's last change.
// `pick`: an explicit request (from a just-saved plan) to preselect "material@revision" in the chooser and focus it;
// each nonce applies once, only when that revision is listed and no change is in flight. Nothing is adopted by it.
export function FilmScript({ conn, filmId, version, lastChange, onChanged, store = "scripts", onPlanFromScript, chatAvailable, onSelection, nextStep, pick }: { readonly conn: Conn; readonly filmId: string; readonly version: number; readonly lastChange: ScriptOperation | null; readonly onChanged: (op: ScriptOperation) => void; readonly store?: MaterialStore; readonly onPlanFromScript?: ((intent: PlanTarget) => void) | undefined; readonly chatAvailable?: boolean | undefined; readonly onSelection?: ((intent: PlanTarget | null) => void) | undefined; readonly nextStep?: ReactNode; readonly pick?: { readonly key: string; readonly nonce: string } | null | undefined }) {
  const { t } = useUi();
  const w = words(t, store);
  // for a plan: the film's current script, to compare with the script the plan was made from
  const [scripts, setScripts] = useState<Materials | null | "unavailable">(null);
  const id = useId();
  const [materials, setMaterials] = useState<Materials | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [loadedVersion, setLoadedVersion] = useState<number | null>(null);
  const [choice, setChoice] = useState("");
  const [choiceText, setChoiceText] = useState<{ readonly key: string; readonly text: string; readonly operationId: string } | null>(null);
  const [pending, setPending] = useState<{ readonly operationId: string; readonly retry: () => void } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const seq = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  useEffect(() => {
    const n = ++seq.current;
    void (async () => {
      const r = await readMaterials(conn.endpoint, conn.code, store);
      if (!alive.current || n !== seq.current) return;
      if (r.kind !== "ok") return setError(refusal(t, r, store));
      setMaterials(r.value);
      if (store === "plans") {
        const sc = await readMaterials(conn.endpoint, conn.code, "scripts");
        if (!alive.current || n !== seq.current) return;
        setScripts(sc.kind === "ok" && sc.value.state === "ok" ? sc.value : "unavailable");
      }
      const a = r.value.adoptions[filmId];
      if (!a) return setText(null);
      const x = await readRevisionText(conn.endpoint, conn.code, a.materialId, a.revision, store);
      if (!alive.current || n !== seq.current) return;
      setText(x.kind === "ok" ? x.value : null);
      setLoadedVersion(x.kind === "ok" ? version : null);
      if (x.kind !== "ok") setError(refusal(t, x, store));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, filmId]);
  // what the film uses now, once its exact revision text has been read: this snapshot is what planning may name
  const adopted = materials?.adoptions[filmId] ?? null;
  const material = adopted ? materials?.materials.find((m) => m.id === adopted.materialId) : undefined;
  const revision = material?.revisions.find((r) => r.n === adopted?.revision && r.available);
  const target: PlanTarget | null = adopted && material && revision && text !== null && loadedVersion === version ? { filmId, materialId: adopted.materialId, revision: adopted.revision, sha256: revision.sha256, operationId: adopted.operationId, title: material.title } : null;
  const known = !!materials && (!adopted || target !== null);
  const targetKey = known ? JSON.stringify(target) : null;
  const report = useRef(onSelection);
  report.current = onSelection;
  useEffect(() => {
    if (targetKey !== null) report.current?.(JSON.parse(targetKey));
  }, [targetKey]);
  // each chooser read gets a token; only the latest unsettled one may show its text (A→B→A cannot show a late A)
  const chosen = useRef(0);
  const choose = async (v: string) => {
    const token = ++chosen.current;
    setChoice(v);
    setChoiceText(null);
    const [m, n] = v.split("@");
    if (!m || !n) return;
    const r = await readRevisionText(conn.endpoint, conn.code, m, Number(n), store);
    if (!alive.current || chosen.current !== token) return;
    if (r.kind === "ok") setChoiceText({ key: v, text: r.value, operationId: crypto.randomUUID() });
    else setError(refusal(t, r, store));
  };
  const chooser = useRef<HTMLSelectElement>(null);
  const picked = useRef<string | null>(null);
  useEffect(() => {
    if (!pick || picked.current === pick.nonce || !materials || materials.state !== "ok" || !materials.writable || pending || busy) return;
    const [m, n] = pick.key.split("@");
    if (!materials.materials.some((x) => x.id === m && x.revisions.some((r) => r.n === Number(n) && r.available))) return; // not listed yet: wait for the reload
    picked.current = pick.nonce;
    void choose(pick.key);
    chooser.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pick, materials, pending, busy]);
  if (!materials) return error ? <p className="proto-warn">{error}</p> : null;
  const current = adopted;
  const [cm, cn] = choice.split("@");
  const settled = (op: ScriptOperation) => {
    setPending(null);
    setChoiceText(null);
    chosen.current++;
    setChoice("");
    onChanged(op);
  };
  const run = async (send: () => Promise<Result<ScriptOperation>>, operationId: string) => {
    setBusy(true);
    setError(null);
    const r = await send();
    if (!alive.current) return;
    setBusy(false);
    if (r.kind === "ok") settled(r.value);
    else if (r.kind === "unknown") setPending({ operationId, retry: () => void run(send, operationId) });
    else setError(refusal(t, r, store));
  };
  const undoable = lastChange?.outcome.adoption?.filmId === filmId && lastChange.outcome.adoption.to !== null && current?.operationId === lastChange.operationId ? lastChange : null;

  return (
    <section className="film-script" aria-labelledby={`${id}-h`}>
      <h4 id={`${id}-h`}>{w.heading}</h4>
      {storeText(t, materials, store) && <p className="proto-warn">{storeText(t, materials, store)}</p>}
      <p {...{ [store === "plans" ? "data-film-plan" : "data-film-script"]: current ? `${current.materialId}@${current.revision}` : "none" }}>{current ? `${t("This film uses", "Phim này dùng")} ${label(materials, current, "")}` : w.noneSelected}</p>
      {store === "plans" && current && <PlanSource t={t} plans={materials} current={current} scripts={scripts} filmId={filmId} />}
      {current && text !== null && <pre className="local-film-brief">{text}</pre>}
      {!current && nextStep && <p data-next-step>{nextStep}</p>}
      {/* compact explicit next action: plan shots from THIS adopted snapshot. Hidden while any adopt/unknown round or
          a different-selection read is in flight, so the request never pairs a new identity with old cached text. The
          panel opens and the request applies as form settings there; nothing starts, previews or sends itself. */}
      {store === "scripts" && materials.state === "ok" && onPlanFromScript && target && !pending && !busy && chatAvailable && (!choice || (choiceText && choiceText.key === choice)) && (
        <button type="button" className="btn-small plan-from-script" onClick={() => onPlanFromScript(target)}>
          {t(`Plan shots from this script: ${target.title} · r${target.revision}`, `Lập kế hoạch cảnh quay từ kịch bản này: ${target.title} · r${target.revision}`)}
        </button>
      )}
      {materials.state === "ok" && materials.writable && materials.materials.length > 0 && (
        <div className="field">
          <label htmlFor={`${id}-choice`}>{w.chooseLabel}</label>
          <select
            id={`${id}-choice`}
            ref={chooser}
            disabled={!!pending}
            value={choice}
            onChange={(e) => {
              if (pick) picked.current = pick.nonce; // the owner's own choice wins over a pick still waiting
              void choose(e.target.value);
            }}
          >
            <option value="">{t("Choose…", "Chọn…")}</option>
            {materials.materials.flatMap((m) =>
              m.revisions
                .filter((r) => r.available)
                .map((r) => (
                  <option key={`${m.id}@${r.n}`} value={`${m.id}@${r.n}`}>
                    {m.title} · r{r.n}
                  </option>
                )),
            )}
          </select>
          {choiceText && choiceText.key === choice && (
            <>
              <pre className="local-film-brief" data-choice-preview="text">
                {choiceText.text}
              </pre>
              <button type="button" className="btn-primary" disabled={busy || !!pending || (current?.materialId === cm && current?.revision === Number(cn))} onClick={() => void run(() => adoptScript(conn.endpoint, conn.code, filmId, cm!, Number(cn), current, choiceText.operationId, store), choiceText.operationId)}>
                {t("Use this revision for this film", "Dùng phiên bản này cho phim")}
              </button>
            </>
          )}
        </div>
      )}
      {undoable && materials.writable && (
        <button
          type="button"
          disabled={busy || !!pending}
          onClick={() => {
            const op = crypto.randomUUID();
            void run(() => undoScript(conn.endpoint, conn.code, undoable.operationId, op, store), op);
          }}
        >
          {t(`Undo: go back to ${label(materials, undoable.outcome.adoption!.from, w.none)}`, `Hoàn tác: quay lại ${label(materials, undoable.outcome.adoption!.from, w.none)}`)}
        </button>
      )}
      {pending && <Uncertain conn={conn} operationId={pending.operationId} retry={pending.retry} onSettled={settled} store={store} />}
      {error && (
        <p role="alert" className="proto-warn">
          {error}
        </p>
      )}
    </section>
  );
}

// Which script a plan was made from, and whether the film uses that same content now (material, revision and
// sha256; the selection's operation may differ between films). Information only: nothing is replanned or approved.
function PlanSource({ t, plans, current, scripts, filmId }: { readonly t: Translate; readonly plans: Materials; readonly current: Adoption; readonly scripts: Materials | null | "unavailable"; readonly filmId: string }) {
  const source = plans.materials.find((m) => m.id === current.materialId)?.revisions[current.revision - 1]?.source;
  if (source && "kind" in source && source.kind === "manual")
    return (
      <p className="muted" data-plan-source="manual">
        {t("Written by hand in this app; it names no script.", "Tự viết trong ứng dụng; không gắn với kịch bản nào.")}
      </p>
    );
  const src = source?.script;
  if (!src) return null;
  let state: "match" | "differs" | "unknown" = "unknown";
  let title = src.materialId;
  if (scripts && scripts !== "unavailable") {
    title = scripts.materials.find((m) => m.id === src.materialId)?.title ?? title;
    const now = scripts.adoptions[filmId];
    const rev = now && scripts.materials.find((m) => m.id === now.materialId)?.revisions[now.revision - 1];
    if (!now) state = "differs";
    else if (!rev || !rev.available) state = "unknown";
    else state = now.materialId === src.materialId && now.revision === src.revision && rev.sha256 === src.sha256 ? "match" : "differs";
  }
  return (
    <p className={state === "differs" ? "proto-warn" : "muted"} data-plan-source={state}>
      {t(`Planned from the script “${title}” · r${src.revision} (sha256 ${src.sha256.slice(0, 12)}…).`, `Lập từ kịch bản “${title}” · r${src.revision} (sha256 ${src.sha256.slice(0, 12)}…).`)}{" "}
      {state === "match"
        ? t("The film uses this same script now.", "Phim đang dùng đúng kịch bản này.")
        : state === "differs"
          ? t("The film's current script is different; this plan is kept as it was.", "Kịch bản hiện tại của phim đã khác; kế hoạch này được giữ nguyên.")
          : t("The film's current script cannot be checked right now.", "Hiện không kiểm tra được kịch bản hiện tại của phim.")}
    </p>
  );
}
