"use client";

import { useEffect, useRef, useState } from "react";
import { useUi } from "../../../lib/language";
import { acceptSceneCandidate, isSceneBinding, previewSceneCandidate, readResourceContent, readResourceOperation, type ResourceOperation, type SceneCandidate } from "../../../lib/film-companion";
import { loadRigFrame, type Rasterize, type RigFrame } from "../../../lib/rig-render";
import { ScenePlayer } from "./resource-library";

// A completed scene-data reply as a candidate scene for one shot (docs/FILM_RESOURCES.md): drawn from exactly the
// candidate's data and its pinned resources, with the companion's numbers, and saved only by Accept. Nothing here
// claims the assistant saw a frame.

type Conn = { readonly endpoint: string; readonly code: string };

// `onPending`: true while an acceptance is being sent or its outcome is unknown, so the parent can fence what would
// unmount this panel (ending the chat, opening another candidate).
// `onRetry`: prepares (never sends) a new scene-data request after a reply that was not scene data.
export function SceneCandidatePanel({ conn, chatId, turnIndex, onAccepted, onClose, onPending, onRetry, rasterize }: { readonly conn: Conn; readonly chatId: string; readonly turnIndex: number; readonly onAccepted: (op: ResourceOperation) => void; readonly onClose: () => void; readonly onPending?: ((pending: boolean) => void) | undefined; readonly onRetry?: (() => void) | undefined; readonly rasterize?: Rasterize | undefined }) {
  const { t } = useUi();
  // the candidate's source is these scalars, never the identity of a props object a parent re-creates on each render
  const { endpoint, code } = conn;
  const [cand, setCand] = useState<SceneCandidate | null>(null);
  const [refusal, setRefusal] = useState<{ readonly category: string; readonly problems: readonly string[] } | null>(null);
  const [frame, setFrame] = useState<RigFrame | string | null>(null);
  // the acceptance request, exactly as first sent (candidate and operation ids), until its outcome is known
  const [pending, setPending] = useState<{ readonly candidateId: string; readonly operationId: string; readonly state: "sending" | "unknown" } | null>(null);
  const pendingRef = useRef(onPending);
  pendingRef.current = onPending;
  useEffect(() => {
    pendingRef.current?.(!!pending);
  }, [!!pending]);
  useEffect(() => () => pendingRef.current?.(false), []);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const r = await previewSceneCandidate(endpoint, code, chatId, turnIndex);
      if (!alive) return;
      if (r.kind !== "ok") return setRefusal({ category: r.kind === "error" ? r.category : r.kind, problems: r.kind === "error" ? (r.problems ?? []) : [] });
      setCand(r.value);
      try {
        const cast: Record<string, unknown> = {};
        for (const p of r.value.pins) {
          const c = await readResourceContent(endpoint, code, p.itemId, p.revision);
          if (c.kind !== "ok") throw new Error(`${p.role} r${p.revision}`);
          cast[p.role] = c.value;
        }
        const f = await loadRigFrame(r.value.scene, cast, rasterize);
        if (alive) setFrame(f);
      } catch (e) {
        if (alive) setFrame(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [endpoint, code, chatId, turnIndex, rasterize]);

  const refused = (category: string) =>
    ({
      "scene-invalid": t("The reply is not a scene the paper rig supports, or its motion fails the checks. Nothing was saved.", "Câu trả lời không phải cảnh rig giấy hỗ trợ, hoặc chuyển động không qua kiểm tra. Không có gì được lưu."),
      "scene-unsupported": t("The assistant says the reviewed kit cannot show this shot. The kit has one paper character, one room, a letter and a courier's arm; other people, places or objects cannot be drawn yet. Nothing was saved.", "Trợ lý cho biết bộ đã duyệt không thể hiện được shot này. Bộ có một nhân vật giấy, một căn phòng, một lá thư và cánh tay người đưa thư; người, nơi chốn hay đồ vật khác chưa vẽ được. Không có gì được lưu."),
      "source-unavailable": t("Only a completed scene-data reply of this chat can be previewed as a scene.", "Chỉ câu trả lời dữ liệu cảnh đã hoàn tất của cuộc trò chuyện này mới xem trước được."),
      "key-conflict": t("The scene's key is already used by a resource of another kind.", "Khoá của cảnh đã được một tài nguyên loại khác dùng."),
      "pin-unavailable": t("A resource the scene names is no longer available.", "Một tài nguyên cảnh này dùng không còn dùng được."),
      "plan-changed": t("The film's shot plan selection changed since that turn. Ask again.", "Lựa chọn kế hoạch cảnh quay của phim đã đổi từ lượt đó. Hãy hỏi lại."),
      "script-changed": t("The film's script selection changed since that turn. Ask again in a new chat.", "Lựa chọn kịch bản của phim đã đổi từ lượt đó. Hãy hỏi lại trong cuộc trò chuyện mới."),
      stale: t("The shot's scene changed since that turn. Ask again.", "Cảnh của shot đã đổi từ lượt đó. Hãy hỏi lại."),
      "candidate-unknown": t("The companion no longer holds this candidate. Preview it again.", "Trình đồng hành không còn giữ ứng viên này. Hãy xem trước lại."),
      "read-only": t("The library is read-only here.", "Thư viện chỉ đọc ở đây."),
    })[category] ?? t(`Not saved (${category}).`, `Chưa lưu (${category}).`);

  const accept = async () => {
    if (!cand) return;
    const intent = pending ?? { candidateId: cand.candidateId, operationId: crypto.randomUUID(), state: "sending" as const };
    setPending({ ...intent, state: "sending" });
    setMessage(null);
    const r = await acceptSceneCandidate(endpoint, code, intent.candidateId, intent.operationId);
    if (r.kind === "ok") {
      setPending(null);
      onAccepted(r.value);
    } else if (r.kind === "error") {
      setPending(null);
      setMessage(refused(r.category));
    } else setPending({ ...intent, state: "unknown" });
  };
  const check = async () => {
    if (!pending) return;
    const r = await readResourceOperation(endpoint, code, pending.operationId);
    if (r.kind === "ok") {
      setPending(null);
      onAccepted(r.value);
    } else setMessage(r.kind === "error" && r.category === "operation-unknown" ? t("It was not recorded when asked. Send the same acceptance again, or check later.", "Chưa được ghi lại khi hỏi. Gửi lại đúng lần chấp nhận này, hoặc kiểm tra sau.") : t("The companion did not answer.", "Trình đồng hành không trả lời."));
  };

  const d = cand?.diagnostics;
  const title = typeof cand?.scene.title === "string" ? cand.scene.title : "";
  return (
    <section className="local-import scene-candidate" aria-label={t("Scene candidate: not saved yet", "Ứng viên cảnh: chưa lưu")} data-scene-candidate>
      <h4>{t("Scene candidate · not saved yet", "Ứng viên cảnh · chưa lưu")}</h4>
      {!cand && !refusal && <p className="muted">{t("Checking the reply…", "Đang kiểm tra câu trả lời…")}</p>}
      {refusal && (
        <div role="alert" className="proto-warn" data-scene-refusal={refusal.category}>
          <p>{refused(refusal.category)}</p>
          {refusal.problems.some((p) => p.includes("prose")) && (
            <p data-scene-prose>
              {t("This reply is prose (for example script text), not scene data, so there is nothing to draw. It stays in the chat. To try again, ask in the shot-motion task for only the JSON scene data, then Preview and Send.", "Câu trả lời này là văn xuôi (ví dụ văn bản kịch bản), không phải dữ liệu cảnh, nên không có gì để vẽ. Nó vẫn nằm trong cuộc trò chuyện. Để thử lại, hãy hỏi trong tác vụ chuyển động shot chỉ dữ liệu cảnh JSON, rồi Xem trước và Gửi.")}
            </p>
          )}
          {refusal.problems.length > 0 && (
            <ul>
              {refusal.problems.map((p) => (
                <li key={p}>
                  <code>{p}</code>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {cand && (
        <>
          <p>
            <strong>{title}</strong> <span className="chip">{String(cand.scene.key)}</span> <span className="chip">{t(`for shot ${cand.shotNumber}`, `cho shot ${cand.shotNumber}`)}</span>{" "}
            <span className="chip">{cand.effect === "created" ? t("new scene, r1", "cảnh mới, r1") : cand.effect === "revised" ? t(`new revision r${cand.revision}`, `bản mới r${cand.revision}`) : t(`same as r${cand.revision}`, `giống r${cand.revision}`)}</span>{" "}
            <code title={cand.sha256}>{cand.sha256.slice(0, 12)}</code>
          </p>
          <p className="muted">
            {t("Replaces the shot's current choice: ", "Thay lựa chọn hiện tại của shot: ")}
            {cand.current === null ? t("none yet", "chưa có") : isSceneBinding(cand.current) ? t(`a scene (r${cand.current.revision})`, `một cảnh (r${cand.current.revision})`) : t("the drawn default", "hình vẽ mặc định")}
            {" · "}
            {t("Uses: ", "Dùng: ")}
            {cand.pins.map((p) => `${p.role} r${p.revision} ${p.sha256.slice(0, 8)}`).join(", ")}
          </p>
          {d && (
            <table className="resource-draft-table" data-scene-diagnostics>
              <caption>{t("Checked on every frame (numbers, not a judgement of the picture)", "Kiểm tra mọi khung hình (số liệu, không phải đánh giá hình ảnh)")}</caption>
              <tbody>
                <tr>
                  <th scope="row">{t("Length", "Độ dài")}</th>
                  <td>
                    {d.durationSeconds} s · {d.frames} {t("frames", "khung")}
                  </td>
                </tr>
                <tr>
                  <th scope="row">{t("Contact", "Tiếp xúc")}</th>
                  <td>{d.contact ? `${d.contact.hand} ↔ ${d.contact.anchor} ${d.contact.from}–${d.contact.until} s · ${t("max gap", "khe tối đa")} ${d.contact.maxGapPx} px` : t("none declared", "không khai báo")}</td>
                </tr>
                <tr>
                  <th scope="row">{t("Hand target miss", "Tay lệch đích")}</th>
                  <td>
                    {t("front", "trước")} {d.maxTargetMissPx.Front} px · {t("back", "sau")} {d.maxTargetMissPx.Back} px
                  </td>
                </tr>
                <tr>
                  <th scope="row">{t("Hand travel", "Quãng tay")}</th>
                  <td>
                    {d.handTravelPx.Front} / {d.handTravelPx.Back} px
                  </td>
                </tr>
                <tr>
                  <th scope="row">{t("Joints in view", "Khớp trong khung")}</th>
                  <td>{Math.round(d.jointsInViewFraction * 100)}%</td>
                </tr>
              </tbody>
            </table>
          )}
          {frame === null && <p className="muted">{t("Drawing the candidate…", "Đang vẽ ứng viên…")}</p>}
          {typeof frame === "string" && <p className="proto-warn">{t(`The candidate cannot be drawn: ${frame}`, `Không vẽ được ứng viên: ${frame}`)}</p>}
          {frame && typeof frame !== "string" && <ScenePlayer frame={frame} label={title} />}
          {pending?.state === "unknown" && (
            <p className="proto-warn" role="alert">
              {t("No answer that can be trusted came back: it may have been saved. Check it, or send the same acceptance again (it is never saved twice); the chat stays open until then. ", "Không có câu trả lời đáng tin: có thể đã lưu. Hãy kiểm tra, hoặc gửi lại đúng lần chấp nhận này (không bao giờ lưu hai lần); cuộc trò chuyện được giữ mở đến lúc đó. ")}
              <button type="button" className="btn-small" onClick={() => void check()}>
                {t("Check", "Kiểm tra")}
              </button>
            </p>
          )}
          {message && (
            <p className="proto-warn" role="alert">
              {message}
            </p>
          )}
          <div className="action-row">
            <button type="button" className="btn-primary" disabled={pending?.state === "sending" || typeof frame !== "object" || frame === null} onClick={() => void accept()}>
              {pending ? t("Send the same acceptance again", "Gửi lại đúng lần chấp nhận này") : t(`Accept for shot ${cand.shotNumber}`, `Chấp nhận cho shot ${cand.shotNumber}`)}
            </button>
            <button type="button" disabled={!!pending} onClick={onClose}>
              {t("Discard", "Bỏ")}
            </button>
          </div>
        </>
      )}
      {!cand && refusal && (
        <div className="action-row">
          {onRetry && (refusal.category === "scene-invalid" || refusal.category === "scene-unsupported") && (
            <button type="button" className="btn-small" onClick={onRetry}>
              {t("Prepare a new request for this shot", "Chuẩn bị yêu cầu mới cho shot này")}
            </button>
          )}
          <button type="button" className="btn-small" onClick={onClose}>
            {t("Close", "Đóng")}
          </button>
        </div>
      )}
    </section>
  );
}
