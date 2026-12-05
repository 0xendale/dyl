"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useUi } from "../../../lib/language";
import { approveKit, previewBuiltinKit, previewKitUpload, readResourceContent, readResourceOperation, readResources, type KitPreview, type ResourceItem, type ResourceLibrary } from "../../../lib/film-companion";
import { ASPECTS } from "../../../lib/workspace-video";
import { LIMITS as KIT_LIMITS } from "../../../lib/rig-kit.mjs";
import { drawRigFrame, loadRigFrame, type Rasterize, type RigFrame } from "../../../lib/rig-render";
import { KitRequestPanel } from "./kit-request-panel";

// The workspace's resource library (docs/FILM_RESOURCES.md): approved rig resources and scenes every film of this
// workspace can use. A kit is shown as a draft first (what approval would save, drawn from the very content); only
// Approve publishes it, all at once. Nothing here generates art or motion.

type Conn = { readonly endpoint: string; readonly code: string };
type CastRefs = Readonly<Record<string, { readonly key: string; readonly sha256: string }>>;

// The cast of a scene: from the kit being previewed (same key and content hash) or from available library revisions.
export async function resolveCast(conn: Conn, refs: CastRefs, library: ResourceLibrary | null, kit?: KitPreview): Promise<Record<string, unknown>> {
  const cast: Record<string, unknown> = {};
  for (const [role, ref] of Object.entries(refs)) {
    const i = kit ? kit.entries.findIndex((e, n) => n < kit.kit.resources.length && e.key === ref.key && e.sha256 === ref.sha256) : -1;
    if (kit && i >= 0) {
      cast[role] = kit.kit.resources[i];
      continue;
    }
    const item = library?.items.find((x) => x.key === ref.key && x.kind !== "scene");
    const rev = item?.revisions.find((r) => r.sha256 === ref.sha256 && r.available);
    if (!item || !rev) throw new Error(`${role} is not available`);
    const c = await readResourceContent(conn.endpoint, conn.code, item.id, rev.n);
    if (c.kind !== "ok") throw new Error(`${role} could not be read`);
    cast[role] = c.value;
  }
  return cast;
}

// A drawn scene with a scrubber and Play: the same drawing as preview and export.
export function ScenePlayer({ frame, label }: { readonly frame: RigFrame; readonly label: string }) {
  const { t } = useUi();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [time, setTime] = useState(frame.scene.contact?.time ?? 0);
  const [playing, setPlaying] = useState(false);
  const { width, height } = ASPECTS["16:9"];
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (ctx) drawRigFrame(ctx, width, height, frame, time);
  }, [frame, time, width, height]);
  useEffect(() => {
    if (!playing) return;
    const t0 = performance.now() - time * 1000;
    let raf = 0;
    const tick = (now: number) => {
      const at = (now - t0) / 1000;
      if (at >= frame.scene.duration) {
        setTime(frame.scene.duration);
        setPlaying(false);
        return;
      }
      setTime(at);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, frame]);
  return (
    <figure className="rig-player" data-rig-player={frame.scene.key}>
      <canvas ref={canvas} width={width} height={height} role="img" aria-label={label} />
      <figcaption className="action-row">
        <button type="button" className="btn-small" onClick={() => (playing ? setPlaying(false) : (time >= frame.scene.duration && setTime(0), setPlaying(true)))}>
          {playing ? t("Pause", "Tạm dừng") : t("Play", "Phát")}
        </button>
        <input type="range" min={0} max={frame.scene.duration} step={1 / 30} value={time} aria-label={t(`Time in ${label}`, `Thời điểm trong ${label}`)} onChange={(e) => (setPlaying(false), setTime(Number(e.target.value)))} />
        <span className="proto-version">
          {time.toFixed(2)} / {frame.scene.duration.toFixed(1)} s
        </span>
      </figcaption>
    </figure>
  );
}

// Loads and draws one scene, or says plainly why it cannot be drawn.
function SceneView({ conn, scene, library, kit, rasterize }: { readonly conn: Conn; readonly scene: unknown; readonly library: ResourceLibrary | null; readonly kit?: KitPreview; readonly rasterize?: Rasterize | undefined }) {
  const { t } = useUi();
  const [state, setState] = useState<{ kind: "loading" } | { kind: "ready"; frame: RigFrame } | { kind: "error"; message: string }>({ kind: "loading" });
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const refs = (scene as { cast?: CastRefs }).cast;
        if (!refs || typeof refs !== "object") throw new Error("no cast");
        const frame = await loadRigFrame(scene, await resolveCast(conn, refs, library, kit), rasterize);
        if (alive) setState({ kind: "ready", frame });
      } catch (e) {
        if (alive) setState({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      alive = false;
    };
  }, [conn, scene, library, kit, rasterize]);
  const title = String((scene as { title?: unknown }).title ?? "");
  if (state.kind === "loading") return <p className="muted">{t(`Drawing ${title}…`, `Đang vẽ ${title}…`)}</p>;
  if (state.kind === "error") return <p className="proto-warn">{t(`${title} cannot be drawn: ${state.message}`, `Không vẽ được ${title}: ${state.message}`)}</p>;
  return <ScenePlayer frame={state.frame} label={title} />;
}

const KIND_LABEL = { character: ["Character", "Nhân vật"], setting: ["Setting", "Bối cảnh"], prop: ["Prop", "Đạo cụ"], scene: ["Scene motion", "Chuyển động cảnh"] } as const;

export function ResourceLibraryPanel({ conn, version = 0, onChanged, rasterize }: { readonly conn: Conn; readonly version?: number; readonly onChanged?: () => void; readonly rasterize?: Rasterize }) {
  const { t } = useUi();
  const id = useId();
  const [library, setLibrary] = useState<ResourceLibrary | null | "unavailable">(null);
  const [draft, setDraft] = useState<KitPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "warn"; text: string } | null>(null);
  // one operation id per approval intent: sending again after a lost answer replays, never publishes twice
  const [pending, setPending] = useState<{ candidateId: string; operationId: string } | null>(null);
  const [shown, setShown] = useState<string | null>(null);

  const load = async () => {
    const r = await readResources(conn.endpoint, conn.code);
    setLibrary(r.kind === "ok" ? r.value : "unavailable");
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  const refused = (category: string) =>
    ({
      "kit-invalid": t("The kit is not in the supported rig format, or its art or motion is outside the allowed limits. Nothing was saved.", "Bộ tài nguyên không đúng định dạng rig được hỗ trợ, hoặc hình/chuyển động vượt giới hạn. Không có gì được lưu."),
      "pin-unavailable": t("A scene in the kit needs a resource that is neither in the kit nor in the library.", "Một cảnh trong bộ cần tài nguyên không có trong bộ lẫn thư viện."),
      "key-conflict": t("An item with the same key is a different kind of resource.", "Một mục cùng khoá là loại tài nguyên khác."),
      stale: t("The library changed since this preview. Preview again.", "Thư viện đã đổi kể từ lúc xem trước. Hãy xem trước lại."),
      "read-only": t("The library is read-only here: another companion holds its lock.", "Thư viện chỉ đọc ở đây: trình đồng hành khác đang giữ khoá."),
      "candidate-unknown": t("The companion no longer holds this preview. Preview again.", "Trình đồng hành không còn giữ bản xem trước này. Hãy xem trước lại."),
    })[category] ?? t(`Not saved (${category}).`, `Chưa lưu (${category}).`);

  // an approval whose outcome is unknown fences every other change to the draft until it is checked or resent
  const fenced = busy || !!pending;
  const preview = async (run: () => ReturnType<typeof previewBuiltinKit>) => {
    if (pending) return;
    setBusy(true);
    setMessage(null);
    setPending(null);
    const r = await run();
    setBusy(false);
    if (r.kind === "ok") setDraft(r.value);
    else setMessage({ kind: "warn", text: r.kind === "error" ? refused(r.category) : t("The companion did not answer.", "Trình đồng hành không trả lời.") });
  };
  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > KIT_LIMITS.kitBytes) return setMessage({ kind: "warn", text: t("That file is larger than a kit may be (256 KiB).", "Tệp lớn hơn giới hạn của một bộ (256 KiB).") });
    let kit: unknown;
    try {
      kit = JSON.parse(await file.text());
    } catch {
      return setMessage({ kind: "warn", text: t("That file is not JSON.", "Tệp đó không phải JSON.") });
    }
    await preview(() => previewKitUpload(conn.endpoint, conn.code, kit));
  };
  const approve = async () => {
    if (!draft) return;
    const intent = pending?.candidateId === draft.candidateId ? pending : { candidateId: draft.candidateId, operationId: crypto.randomUUID() };
    setPending(intent);
    setBusy(true);
    const r = await approveKit(conn.endpoint, conn.code, intent.candidateId, intent.operationId);
    setBusy(false);
    if (r.kind === "ok") approved(draft.entries.length);
    else if (r.kind === "error") {
      setPending(null);
      setMessage({ kind: "warn", text: refused(r.category) });
    } else setMessage({ kind: "warn", text: t("No answer that can be trusted came back: it may have been saved. Send the same approval again (it is never saved twice), or refresh the library.", "Không có câu trả lời đáng tin: có thể đã lưu. Gửi lại đúng lần duyệt này (không bao giờ lưu hai lần), hoặc làm mới thư viện.") });
  };

  const approved = (n: number) => {
    setDraft(null);
    setPending(null);
    setMessage({ kind: "ok", text: t(`Approved and saved ${n} items to this workspace's library.`, `Đã duyệt và lưu ${n} mục vào thư viện của không gian này.`) });
    onChanged?.();
    void load();
  };
  const check = async () => {
    if (!pending || !draft) return;
    setBusy(true);
    const r = await readResourceOperation(conn.endpoint, conn.code, pending.operationId);
    setBusy(false);
    if (r.kind === "ok") approved(draft.entries.length);
    else setMessage({ kind: "warn", text: r.kind === "error" && r.category === "operation-unknown" ? t("It was not recorded when asked. Send the same approval again, or check later.", "Chưa được ghi lại khi hỏi. Gửi lại đúng lần duyệt này, hoặc kiểm tra sau.") : t("The companion did not answer.", "Trình đồng hành không trả lời.") });
  };

  const lib = library === "unavailable" || library === null ? null : library;
  const kinds = (["character", "setting", "prop", "scene"] as const).map((k) => [k, lib?.items.filter((i) => i.kind === k) ?? []] as const);
  const sceneItem = shown ? lib?.items.find((i) => i.id === shown) : undefined;

  return (
    <section className="resource-library" aria-labelledby={`${id}-h`} data-resource-library>
      <h4 id={`${id}-h`}>{t("Resources for this workspace", "Tài nguyên của không gian này")}</h4>
      <p className="muted">
        {t(
          "Approved characters, settings, props and scene motion are kept in this workspace (film-resources/) and can be used by every film in it. An approved revision never changes; a newer one never replaces what a shot already uses.",
          "Nhân vật, bối cảnh, đạo cụ và chuyển động cảnh đã duyệt được lưu trong không gian này (film-resources/) và mọi phim trong đó đều dùng được. Một bản đã duyệt không bao giờ đổi; bản mới hơn không thay thứ một cảnh đang dùng.",
        )}
      </p>
      {library === null && <p className="muted">{t("Reading the library…", "Đang đọc thư viện…")}</p>}
      {library === "unavailable" && <p className="proto-warn">{t("This companion cannot show the library.", "Trình đồng hành này không hiển thị được thư viện.")}</p>}
      {lib && lib.state !== "ok" && (
        <p className="proto-warn" role="alert">
          {t(`The library is ${lib.state} and is shown read-only; nothing is changed or repaired. Run pnpm film materials-inspect <workspace> --store film-resources.`, `Thư viện ở trạng thái ${lib.state} và chỉ đọc; không có gì bị đổi hay sửa. Chạy pnpm film materials-inspect <workspace> --store film-resources.`)}
        </p>
      )}
      {lib && lib.state === "ok" && !lib.writable && <p className="proto-warn">{t("Read-only: another companion holds the library's lock.", "Chỉ đọc: trình đồng hành khác đang giữ khoá thư viện.")}</p>}
      {lib && lib.state === "ok" && (
        <>
          {lib.items.length === 0 && <p className="proto-empty">{t("No approved resources yet.", "Chưa có tài nguyên nào được duyệt.")}</p>}
          {kinds.map(([k, items]) =>
            items.length ? (
              <div key={k} className="resource-group" data-resource-kind={k}>
                <h5>{t(KIND_LABEL[k][0], KIND_LABEL[k][1])}</h5>
                <ul className="resource-list">
                  {items.map((it: ResourceItem) => (
                    <li key={it.id} data-resource={it.key}>
                      <strong>{it.title}</strong> <span className="chip">{it.key}</span>{" "}
                      {it.revisions.map((r) => (
                        <span key={r.n} className={`chip${r.available ? "" : " chip-warn"}`} title={r.sha256}>
                          r{r.n} · {r.sha256.slice(0, 8)}
                          {r.source.kind === "kit-import" ? t(" · sample kit", " · bộ mẫu") : r.source.kind === "chat-reply" ? t(" · accepted from an agent reply", " · chấp nhận từ câu trả lời của trợ lý") : t(" · imported file", " · tệp nhập")}
                          {!r.available && t(" · unavailable", " · không dùng được")}
                        </span>
                      ))}
                      {k === "scene" && (
                        <button type="button" className="btn-small" aria-expanded={shown === it.id} onClick={() => setShown(shown === it.id ? null : it.id)}>
                          {shown === it.id ? t("Hide", "Ẩn") : t(`Show ${it.title}`, `Xem ${it.title}`)}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
          {sceneItem && <LibraryScene conn={conn} item={sceneItem} library={lib} rasterize={rasterize} />}
          <div className="action-row">
            <button type="button" className="btn-small" disabled={fenced || !lib.writable} onClick={() => void preview(() => previewBuiltinKit(conn.endpoint, conn.code))}>
              {t("Preview the built-in sample kit", "Xem trước bộ mẫu có sẵn")}
            </button>
            <label className="btn-small">
              {t("Import a kit file (.json)", "Nhập tệp bộ tài nguyên (.json)")}{" "}
              <input type="file" accept=".json,application/json" disabled={fenced || !lib.writable} onChange={(e) => void upload(e.target.files?.[0])} />
            </label>
          </div>
          <p className="muted">{t("Only kits in this app's rig format are accepted. A flat picture is not a character and cannot be imported as one.", "Chỉ nhận bộ theo định dạng rig của ứng dụng. Một bức ảnh phẳng không phải là nhân vật và không nhập được như nhân vật.")}</p>
          <KitRequestPanel conn={conn} library={lib} />
        </>
      )}
      {message && (
        <p className={message.kind === "ok" ? "muted" : "proto-warn"} role={message.kind === "ok" ? "status" : "alert"}>
          {message.text}
        </p>
      )}
      {draft && (
        <div className="resource-draft" role="region" aria-label={t("Draft: not saved yet", "Bản nháp: chưa lưu")} data-resource-draft>
          <h5>
            {t("Draft · not saved yet: ", "Bản nháp · chưa lưu: ")}
            {draft.title}
          </h5>
          {draft.source.kind === "kit-import" && <p className="chip chip-warn">{t("Synthetic sample made for this app, not your story.", "Mẫu tổng hợp làm cho ứng dụng, không phải câu chuyện của bạn.")}</p>}
          <table className="resource-draft-table">
            <thead>
              <tr>
                <th scope="col">{t("Item", "Mục")}</th>
                <th scope="col">{t("Kind", "Loại")}</th>
                <th scope="col">{t("On approval", "Khi duyệt")}</th>
                <th scope="col">SHA-256</th>
                <th scope="col">{t("Size", "Cỡ")}</th>
              </tr>
            </thead>
            <tbody>
              {draft.entries.map((e) => (
                <tr key={e.key} data-draft-entry={e.key}>
                  <td>{e.title}</td>
                  <td>{t(KIND_LABEL[e.kind][0], KIND_LABEL[e.kind][1])}</td>
                  <td>{e.effect === "created" ? t("new, r1", "mới, r1") : e.effect === "revised" ? t(`new revision r${e.revision}`, `bản mới r${e.revision}`) : t(`unchanged (r${e.revision})`, `không đổi (r${e.revision})`)}</td>
                  <td>
                    <code title={e.sha256}>{e.sha256.slice(0, 12)}</code>
                  </td>
                  <td>{(e.bytes / 1024).toFixed(1)} KiB</td>
                </tr>
              ))}
            </tbody>
          </table>
          {draft.kit.scenes.map((s, i) => (
            <SceneView key={`${draft.candidateId}:${i}`} conn={conn} scene={s} library={lib} kit={draft} rasterize={rasterize} />
          ))}
          <div className="action-row">
            <button type="button" className="btn-primary" disabled={busy} onClick={() => void approve()}>
              {pending ? t("Send the same approval again", "Gửi lại đúng lần duyệt này") : t(`Approve and save ${draft.entries.length} items`, `Duyệt và lưu ${draft.entries.length} mục`)}
            </button>
            {pending && (
              <button type="button" disabled={busy} onClick={() => void check()}>
                {t("Check", "Kiểm tra")}
              </button>
            )}
            <button type="button" disabled={fenced} onClick={() => (setDraft(null), setMessage(null))}>
              {t("Discard draft", "Bỏ bản nháp")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function LibraryScene({ conn, item, library, rasterize }: { readonly conn: Conn; readonly item: ResourceItem; readonly library: ResourceLibrary; readonly rasterize?: Rasterize | undefined }) {
  const { t } = useUi();
  const latest = item.revisions.at(-1)!;
  const [scene, setScene] = useState<unknown>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void readResourceContent(conn.endpoint, conn.code, item.id, latest.n).then((r) => (r.kind === "ok" ? setScene(r.value) : setFailed(true)));
  }, [conn, item.id, latest.n]);
  if (failed) return <p className="proto-warn">{t("This scene's content cannot be read.", "Không đọc được nội dung cảnh này.")}</p>;
  return scene ? <SceneView conn={conn} scene={scene} library={library} rasterize={rasterize} /> : null;
}
