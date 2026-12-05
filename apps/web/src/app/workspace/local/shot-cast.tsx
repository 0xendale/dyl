"use client";

import { useUi } from "../../../lib/language";
import { CAST_KIND, CAST_RIG, CAST_ROLES, isSceneBinding, type CastRef, type CastRefs, type CastRole, type ResourceLibrary } from "../../../lib/film-companion";

// The cast of the shot a scene-data turn is about: exact approved revisions, chosen before Preview (#98). A choice is
// temporary; only accepting a scene pins it (in that scene revision). Nothing here is saved.

// none: nothing chosen; shot: this shot's accepted scene; derived: the film's most recent accepted scene (another
// shot); recorded: the cast an earlier reply was asked with; edited: the owner's own picks.
export type CastOrigin = "none" | "shot" | "derived" | "recorded" | "edited";
export type CastChoice = { readonly shot: number; readonly refs: CastRefs; readonly origin: CastOrigin; readonly fromShot?: number };

// A read-only default: this shot's accepted scene pins, else those of the film's most recently recorded scene binding
// (the companion's ledger order). Never "the latest revision" or the first match: without such a scene, nothing.
export function deriveCast(library: ResourceLibrary, filmId: string, shot: number): CastChoice {
  const shots = library.bindings[filmId] ?? {};
  const own = shots[String(shot)];
  const pick = isSceneBinding(own) ? ([shot, own] as const) : Object.entries(shots).map(([n, b]) => [Number(n), b] as const).find(([, b]) => isSceneBinding(b) && b.operationId === library.recentScene[filmId]);
  const b = pick?.[1];
  const rev = isSceneBinding(b) ? library.items.find((x) => x.id === b.itemId)?.revisions[b.revision - 1] : undefined;
  if (!pick || !rev) return { shot, refs: {}, origin: "none" };
  const refs: Partial<Record<CastRole, CastRef>> = {};
  for (const p of rev.pins) if ((CAST_ROLES as readonly string[]).includes(p.role)) refs[p.role as CastRole] = { itemId: p.itemId, revision: p.revision };
  return { shot, refs, origin: pick[0] === shot ? "shot" : "derived", fromShot: pick[0] };
}

const value = (r: CastRef | undefined) => (r ? `${r.itemId}:${r.revision}` : "");

// `library` null: not read (yet); `failed`: why the last read failed (then Retry reads again, changing no choice).
// `legend`/`note`: the same exact-revision picker for another purpose (the kit request, #100).
export function ShotCastPicker({ library, failed = null, onRetry, choice, disabled, onChange, legend, note }: { readonly library: ResourceLibrary | null; readonly failed?: string | null; readonly onRetry?: () => void; readonly choice: CastChoice; readonly disabled: boolean; readonly onChange: (role: CastRole, ref: CastRef | null) => void; readonly legend?: string; readonly note?: string }) {
  const { t } = useUi();
  const roleName = (r: CastRole) => (r === "character" ? t("Character", "Nhân vật") : r === "setting" ? t("Setting", "Bối cảnh") : r === "sheet" ? t("Held sheet", "Tờ giấy cầm") : t("Courier arm (optional)", "Cánh tay đưa thư (tùy chọn)"));
  const origin =
    choice.origin === "shot"
      ? t(`From shot ${choice.shot}'s accepted scene (its exact pins).`, `Theo cảnh đã chấp nhận của shot ${choice.shot} (đúng các bản đã ghim).`)
      : choice.origin === "derived"
        ? t(`Suggested from shot ${choice.fromShot}'s accepted scene, the film's most recent one. Not a saved cast: change it freely.`, `Gợi ý theo cảnh đã chấp nhận của shot ${choice.fromShot}, cảnh gần nhất của phim. Không phải dàn diễn viên đã lưu: bạn có thể đổi.`)
        : choice.origin === "recorded"
          ? t("The cast the earlier reply was asked with.", "Dàn diễn viên mà câu trả lời trước đã được hỏi.")
          : choice.origin === "edited"
            ? t("Your choice for this shot. It is saved only when you accept a scene.", "Lựa chọn của bạn cho shot này. Chỉ được lưu khi bạn chấp nhận một cảnh.")
            : t("No cast chosen yet: choose the character, setting and held sheet.", "Chưa chọn dàn diễn viên: hãy chọn nhân vật, bối cảnh và tờ giấy cầm.");
  return (
    <fieldset className="shot-cast" disabled={disabled} data-cast-origin={choice.origin}>
      <legend>{legend ?? t(`Cast for shot ${choice.shot}`, `Dàn diễn viên cho shot ${choice.shot}`)}</legend>
      {library ? (
        <p className="muted">{note ?? origin}</p>
      ) : failed ? (
        <p className="proto-warn" role="alert" data-cast-library="failed">
          {t(`The approved resources could not be read (${failed}), so the cast cannot be chosen here yet. Nothing was changed. Check the companion and the Resources tab, then try again.`, `Không đọc được các tài nguyên đã duyệt (${failed}) nên chưa thể chọn dàn diễn viên ở đây. Không có gì bị thay đổi. Hãy kiểm tra trình đồng hành và thẻ Tài nguyên, rồi thử lại.`)}{" "}
          {onRetry && (
            <button type="button" className="btn-small" onClick={onRetry}>
              {t("Try reading again", "Đọc lại")}
            </button>
          )}
        </p>
      ) : (
        <p className="muted" data-cast-library="loading">{t("Reading the approved resources…", "Đang đọc các tài nguyên đã duyệt…")}</p>
      )}
      <div className="codex-compose-settings">
        {CAST_ROLES.map((role) => {
          const items = library?.items.filter((x) => x.kind === CAST_KIND[role]) ?? [];
          const options = items.flatMap((it) => it.revisions.filter((r) => r.available && r.rig === CAST_RIG[role]).map((r) => ({ v: `${it.id}:${r.n}`, label: `${it.title} · r${r.n} · ${r.sha256.slice(0, 12)}` })));
          const cur = choice.refs[role];
          // a pick that is no longer offered (missing or changed on disk) stays visible: Preview then says why
          if (cur && !options.some((o) => o.v === value(cur))) {
            const it = items.find((x) => x.id === cur.itemId);
            options.push({ v: value(cur), label: `${it?.title ?? cur.itemId} · r${cur.revision}${library ? ` · ${t("unavailable", "không dùng được")}` : ""}` });
          }
          return (
            <label key={role} className="inline-select-field">
              {roleName(role)}
              <select aria-label={roleName(role)} value={value(cur)} disabled={!library} onChange={(e) => {
                const [itemId, n] = e.target.value.split(":");
                onChange(role, itemId && n ? { itemId, revision: Number(n) } : null);
              }}>
                <option value="">{role === "arm" ? t("None", "Không có") : t("Choose…", "Chọn…")}</option>
                {options.map((o) => (
                  <option key={o.v} value={o.v}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
