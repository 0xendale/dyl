"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useUi } from "../../../lib/language";
import { CAST_KIND, CAST_RIG, CAST_ROLES, castComplete, readResourceContent, type CastRef, type CastRefs, type CastRole, type ResourceLibrary } from "../../../lib/film-companion";
import { buildKitRequest, cleanDescription, DESCRIPTION_CHARS, REQUEST_FILE, STARTER_FILE, type BasePick, type KitTarget } from "../../../lib/kit-request.mjs";
import { ShotCastPicker } from "./shot-cast";

// A request for an external coding CLI the owner runs on their own (issue #100): their description plus exact copies
// of the approved revisions they chose, as two files to download. Nothing is sent, run, stored or imported here; what
// comes back goes through Import → draft → Approve like any kit.

type Conn = { readonly endpoint: string; readonly code: string };
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (text: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function KitRequestPanel({ conn, library }: { readonly conn: Conn; readonly library: ResourceLibrary }) {
  const { t } = useUi();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<KitTarget | null>(null);
  const [description, setDescription] = useState("");
  const [refs, setRefs] = useState<CastRefs>({});
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState<{ request: string; starter: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // every change of input, connection or library bumps this, so a read that finishes late cannot prepare old choices
  const seq = useRef(0);
  const changed = () => {
    seq.current++;
    setReady(null);
  };
  const shown = useRef(false);
  shown.current = !!ready;
  useEffect(() => {
    seq.current++;
    if (!shown.current) return;
    setReady(null);
    setProblem(t("The library or the connection was read again, so the prepared files were cleared. Your description and choices are kept; prepare again to download.", "Thư viện hoặc kết nối vừa được đọc lại nên các tệp đã chuẩn bị bị xoá. Mô tả và lựa chọn của bạn được giữ; hãy chuẩn bị lại để tải xuống."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, library]);

  const roleName = (r: CastRole) => (r === "character" ? t("character", "nhân vật") : r === "setting" ? t("setting", "bối cảnh") : r === "sheet" ? t("held sheet", "tờ giấy cầm") : t("courier arm", "cánh tay đưa thư"));
  const offered = (role: CastRole) => library.items.some((it) => it.kind === CAST_KIND[role] && it.revisions.some((r) => r.available && r.rig === CAST_RIG[role]));
  const noBase = !offered("character") || !offered("setting") || !offered("sheet");
  const text = cleanDescription(description);
  const canPrepare = !!target && text !== null && castComplete(refs) && !busy;

  const prepare = async () => {
    if (!canPrepare) return;
    const mine = ++seq.current;
    setBusy(true);
    setProblem(null);
    setReady(null);
    const fail = (message: string) => {
      setBusy(false);
      setProblem(message);
    };
    // the library, the connection or a choice changed while reading: nothing from this read is offered
    const late = () => mine !== seq.current && (fail(t("The library or the connection changed while the revisions were being read. Nothing was downloaded; your choices are kept. Prepare again.", "Thư viện hoặc kết nối đã đổi trong lúc đọc các bản. Không có gì được tải xuống; lựa chọn của bạn được giữ. Hãy chuẩn bị lại.")), true);
    const cast: Partial<Record<CastRole, BasePick>> = {};
    for (const role of CAST_ROLES) {
      const ref = refs[role];
      if (!ref) continue;
      const it = library.items.find((x) => x.id === ref.itemId);
      const rev = it?.revisions[ref.revision - 1];
      if (!it || !rev || it.kind !== CAST_KIND[role] || !rev.available || rev.rig !== CAST_RIG[role])
        return fail(t(`The chosen ${roleName(role)} (r${ref.revision}) is not an available approved ${CAST_RIG[role]} revision. Nothing was downloaded. Choose another revision.`, `${roleName(role)} đã chọn (r${ref.revision}) không phải bản ${CAST_RIG[role]} đã duyệt còn dùng được. Không có gì được tải xuống. Hãy chọn bản khác.`));
      const c = await readResourceContent(conn.endpoint, conn.code, it.id, rev.n);
      if (late()) return;
      if (c.kind !== "ok") return fail(t(`The ${roleName(role)} ${it.title} r${rev.n} could not be read (${c.kind === "error" ? c.category : "no answer"}). Nothing was downloaded; your choices are kept. Check the companion, then prepare again.`, `Không đọc được ${roleName(role)} ${it.title} r${rev.n} (${c.kind === "error" ? c.category : "không trả lời"}). Không có gì được tải xuống; lựa chọn của bạn được giữ. Hãy kiểm tra trình đồng hành rồi chuẩn bị lại.`));
      cast[role] = { itemId: it.id, revision: rev.n, sha256: rev.sha256, key: it.key, title: it.title, content: c.value };
    }
    const r = await buildKitRequest({ target: target!, description, cast }, sha256);
    if (late()) return;
    if (r.ok) {
      setBusy(false);
      return setReady({ request: r.request, starter: r.starter });
    }
    const who = r.role ? roleName(r.role) : "";
    fail(
      r.reason === "changed"
        ? t(`The ${who}'s content does not match the revision you chose (changed or replaced on disk). Nothing was downloaded. Refresh the library and choose again.`, `Nội dung của ${who} không khớp bản bạn đã chọn (đã đổi hoặc bị thay trên đĩa). Không có gì được tải xuống. Hãy làm mới thư viện và chọn lại.`)
        : r.reason === "content-invalid" || r.reason === "role-mismatch"
          ? t(`The chosen ${who} is not a valid resource for that role. Nothing was downloaded. Choose another revision.`, `${who} đã chọn không phải tài nguyên hợp lệ cho vai này. Không có gì được tải xuống. Hãy chọn bản khác.`)
          : r.reason === "too-large"
            ? t("Together these resources are larger than a kit may be (256 KiB). Nothing was downloaded. Choose smaller resources.", "Gộp lại các tài nguyên này lớn hơn giới hạn của một bộ (256 KiB). Không có gì được tải xuống. Hãy chọn tài nguyên nhỏ hơn.")
            : r.reason === "no-still" || r.reason === "kit-invalid"
              ? t("These resources cannot make a valid starter (a still review scene or the kit checks fail, for example two share a key). Nothing was downloaded. Choose another combination.", "Các tài nguyên này không tạo được bộ khởi đầu hợp lệ (cảnh tĩnh để xem lại hoặc kiểm tra bộ không đạt, ví dụ hai mục trùng khoá). Không có gì được tải xuống. Hãy chọn tổ hợp khác.")
              : t("Choose what to change, write a description and choose the cast first.", "Hãy chọn thứ cần đổi, viết mô tả và chọn dàn diễn viên trước."),
    );
  };

  return (
    <div className="kit-request" data-kit-request>
      <button type="button" className="btn-small" aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setOpen(!open)}>
        {t("Prepare a request for an external coding CLI", "Chuẩn bị yêu cầu cho một CLI lập trình bên ngoài")}
      </button>
      {open && (
        <div id={`${id}-body`} className="resource-draft" role="region" aria-label={t("Kit request", "Yêu cầu bộ tài nguyên")}>
          <p className="muted">
            {t(
              `Two files to download: ${REQUEST_FILE} (instructions, always in English for the coding CLI) and ${STARTER_FILE} (a valid starting kit). You run your own coding CLI on them, in a new scratch folder, with that CLI's own permissions. This app runs nothing, sends nothing and saves nothing here.`,
              `Hai tệp để tải xuống: ${REQUEST_FILE} (hướng dẫn, luôn bằng tiếng Anh cho CLI lập trình) và ${STARTER_FILE} (bộ khởi đầu hợp lệ). Bạn tự chạy CLI lập trình của mình với chúng, trong một thư mục nháp mới, với quyền riêng của CLI đó. Ứng dụng này không chạy, không gửi và không lưu gì ở đây.`,
            )}
          </p>
          {noBase ? (
            <p className="proto-empty" data-kit-request-empty>
              {t("A request starts from approved resources: a character, a setting and a held sheet. Preview the built-in sample kit (or import a kit file) and approve it first, then come back here.", "Một yêu cầu bắt đầu từ các tài nguyên đã duyệt: một nhân vật, một bối cảnh và một tờ giấy cầm. Hãy xem trước bộ mẫu có sẵn (hoặc nhập tệp bộ) và duyệt nó trước, rồi quay lại đây.")}
            </p>
          ) : (
            <>
              <fieldset className="shot-cast" disabled={busy}>
                <legend>{t("What should the CLI make?", "CLI cần làm gì?")}</legend>
                {(["character", "setting"] as const).map((k) => (
                  <label key={k} className="inline-select-field">
                    <input type="radio" name={`${id}-target`} value={k} checked={target === k} onChange={() => (setTarget(k), changed())} />
                    {k === "character" ? t("A new character (changes only the character)", "Một nhân vật mới (chỉ đổi nhân vật)") : t("A new setting (changes only the setting)", "Một bối cảnh mới (chỉ đổi bối cảnh)")}
                  </label>
                ))}
              </fieldset>
              <label className="codex-compose-field">
                {t("Your description (only this text of yours leaves the app)", "Mô tả của bạn (chỉ đoạn này của bạn rời khỏi ứng dụng)")}
                <textarea value={description} maxLength={DESCRIPTION_CHARS} rows={4} disabled={busy} onChange={(e) => (setDescription(e.target.value), changed())} />
              </label>
              <ShotCastPicker
                library={library}
                choice={{ shot: 0, refs, origin: castComplete(refs) ? "edited" : "none" }}
                disabled={busy}
                legend={t("Base: the exact approved revisions to start from", "Nền: đúng các bản đã duyệt để bắt đầu")}
                note={t("Choose each one yourself; nothing is picked for you. Other resources stay supporting cast and are copied unchanged.", "Hãy tự chọn từng mục; không có gì được chọn sẵn. Các tài nguyên khác là vai phụ và được sao chép nguyên vẹn.")}
                onChange={(role, ref) => {
                  const next: Partial<Record<CastRole, CastRef>> = { ...refs };
                  if (ref) next[role] = ref;
                  else delete next[role];
                  setRefs(next);
                  changed();
                }}
              />
              <div className="muted" data-kit-request-leaves>
                <p>{t("What leaves the app in these files:", "Những gì rời khỏi ứng dụng trong các tệp này:")}</p>
                <ul>
                  <li>{t("your description, marked as data, never as a command;", "mô tả của bạn, được đánh dấu là dữ liệu, không bao giờ là lệnh;")}</li>
                  <li>{t("exact copies of the chosen revisions (their art and data) and their ids, keys, titles, revisions and hashes;", "bản sao chính xác của các bản đã chọn (hình và dữ liệu) cùng id, khoá, tên, số bản và mã băm;")}</li>
                  <li>{t("fixed instructions and one still review scene built from them.", "hướng dẫn cố định và một cảnh tĩnh để xem lại dựng từ chúng.")}</li>
                </ul>
                <p>{t("Not included: the film brief, script, shot plans, chat, connection code, the companion's address or any folder path.", "Không kèm theo: tóm tắt phim, kịch bản, kế hoạch shot, trò chuyện, mã kết nối, địa chỉ trình đồng hành hay đường dẫn thư mục nào.")}</p>
                <p>
                  {t(
                    "Fixed rig limits: one character with its 20 fixed parts, the held sheet is required and always held, an optional courier arm, no new props or people. What the CLI makes is untrusted and may not look as asked: check it with pnpm kit:check, import it here, review the draft and approve only what you want.",
                    "Giới hạn rig cố định: một nhân vật với 20 bộ phận cố định, tờ giấy cầm là bắt buộc và luôn được cầm, cánh tay đưa thư tùy chọn, không thêm đạo cụ hay người. Thứ CLI làm ra là chưa tin cậy và có thể không như yêu cầu: kiểm tra bằng pnpm kit:check, nhập vào đây, xem bản nháp và chỉ duyệt thứ bạn muốn.",
                  )}
                </p>
              </div>
              <div className="action-row">
                <button type="button" className="btn-primary" disabled={!canPrepare} onClick={() => void prepare()}>
                  {busy ? t("Reading the chosen revisions…", "Đang đọc các bản đã chọn…") : t("Prepare the two files", "Chuẩn bị hai tệp")}
                </button>
              </div>
              {problem && (
                <p className="proto-warn" role="alert">
                  {problem}
                </p>
              )}
              {ready && (
                <div data-kit-request-ready>
                  <p className="muted" role="status">
                    {t("Ready. This is the full request text; the starter holds the copies listed in it.", "Đã sẵn sàng. Đây là toàn bộ nội dung yêu cầu; bộ khởi đầu chứa các bản sao được liệt kê trong đó.")}
                  </p>
                  <pre className="kit-request-text" tabIndex={0} aria-label={REQUEST_FILE}>
                    {ready.request}
                  </pre>
                  <div className="action-row">
                    <button type="button" className="btn-small" onClick={() => download(REQUEST_FILE, ready.request, "text/markdown;charset=utf-8")}>
                      {t(`Download ${REQUEST_FILE}`, `Tải ${REQUEST_FILE}`)}
                    </button>
                    <button type="button" className="btn-small" onClick={() => download(STARTER_FILE, ready.starter, "application/json")}>
                      {t(`Download ${STARTER_FILE} (${(new TextEncoder().encode(ready.starter).length / 1024).toFixed(1)} KiB)`, `Tải ${STARTER_FILE} (${(new TextEncoder().encode(ready.starter).length / 1024).toFixed(1)} KiB)`)}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
