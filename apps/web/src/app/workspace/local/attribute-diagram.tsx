"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { tx, useUi, type Text, type Translate } from "../../../lib/language";
import { ATTRIBUTE_TARGET, PIPELINE_STEPS, filmAttributes, nextShotUsing, pipelineSummary, type AttributeKind, type FilmAttribute, type PipelineStep } from "../../../lib/film-attributes";
import { FILM_STYLES, FIXED_PALETTES, PALETTE_IDS, paletteSwatch, type FilmLook, type FilmStyle, type PaletteId } from "../../../lib/look";
import type { ParsedWorkspaceShot } from "../../../lib/workspace-video";

// The film's attribute diagram: the attributes its parsed shots use (setting, mood, pose, props, sound) and its chosen
// style and palette, each wired by a curve into the pipeline step it feeds (Script → Scenes → Shots → Preview &
// export). Attributes of the selected shot are highlighted; choosing one jumps to the next shot that uses it. The
// layout is the graph of globals.css (proto-graph, proto-links, proto-chip, proto-nodes).

const KIND_LABEL: Readonly<Record<AttributeKind, Text>> = {
  setting: tx("Setting", "Bối cảnh"),
  mood: tx("Mood", "Không khí"),
  prop: tx("Prop", "Đạo cụ"),
  character: tx("Pose", "Tư thế"),
  audio: tx("Audio", "Âm thanh"),
  style: tx("Style", "Phong cách"),
  palette: tx("Palette", "Bảng màu"),
};
const STEP_NAME: Readonly<Record<PipelineStep, Text>> = {
  script: tx("Script", "Kịch bản"),
  scenes: tx("Scenes", "Phân cảnh"),
  shots: tx("Shots", "Cảnh quay"),
  export: tx("Preview & export", "Xem trước & xuất"),
};
export const STYLE_NAME: Readonly<Record<FilmStyle, Text>> = {
  "ink-and-wash": tx("Ink and wash", "Mực và màu nước"),
  "cel-cartoon": tx("Cel cartoon", "Hoạt hình cel"),
  "cinematic-glow": tx("Cinematic glow", "Ánh sáng điện ảnh"),
  watercolor: tx("Watercolor brush", "Cọ màu nước"),
  pastel: tx("Pastel and pencil", "Phấn màu và bút chì"),
};
export const PALETTE_NAME: Readonly<Record<PaletteId, Text>> = {
  auto: tx("From each shot's mood", "Theo không khí từng cảnh"),
  "porcelain-night": tx("Porcelain night", "Đêm sứ"),
  "kitchen-morning": tx("Kitchen morning", "Buổi sáng trong bếp"),
  "dusk-ember": tx("Dusk ember", "Than hồng hoàng hôn"),
  "sea-glass": tx("Sea glass", "Thuỷ tinh biển"),
  "paper-moon": tx("Paper moon", "Trăng giấy"),
};
const VALUE_NAME: Readonly<Record<string, Text>> = {
  // settings
  interior: tx("Interior room", "Trong phòng"),
  porch: tx("Porch / courtyard", "Hiên / sân"),
  water: tx("Waterfront", "Sông nước"),
  street: tx("Street / town", "Đường phố"),
  workspace: tx("Desk / study", "Bàn làm việc"),
  nature: tx("Open landscape", "Thiên nhiên"),
  // moods
  night: tx("Night", "Đêm"),
  rain: tx("Rain", "Mưa"),
  dawn: tx("Dawn", "Bình minh"),
  warm: tx("Warm", "Ấm"),
  cool: tx("Cool", "Lạnh"),
  neutral: tx("Neutral", "Trung tính"),
  // poses
  hands: tx("Hands close-up", "Cận đôi tay"),
  sitting: tx("Sitting", "Ngồi"),
  walking: tx("Walking", "Đi"),
  talking: tx("Talking", "Nói"),
  standing: tx("Standing", "Đứng"),
  // props
  window: tx("Window", "Cửa sổ"),
  door: tx("Door", "Cửa"),
  letter: tx("Letter", "Lá thư"),
  cup: tx("Cup", "Tách"),
  lamp: tx("Lamp", "Đèn"),
  table: tx("Table", "Bàn"),
  book: tx("Book", "Sách"),
  umbrella: tx("Umbrella", "Ô"),
  boat: tx("Boat", "Thuyền"),
  chime: tx("Chime", "Chuông gió"),
  phone: tx("Phone", "Điện thoại"),
  tree: tx("Tree", "Cây"),
  kite: tx("Kite", "Diều"),
  mirror: tx("Mirror", "Gương"),
  // sound
  wind: tx("Wind", "Gió"),
  waves: tx("Waves", "Sóng"),
  footsteps: tx("Footsteps", "Bước chân"),
  heartbeat: tx("Heartbeat", "Nhịp tim"),
  knock: tx("Knock", "Tiếng gõ"),
  birds: tx("Birds", "Chim"),
  room: tx("Room tone", "Tiếng nền"),
  silence: tx("Silence", "Im lặng"),
};
const valueName = (t: Translate, a: FilmAttribute) =>
  a.kind === "style" ? t(STYLE_NAME[a.value as FilmStyle]) : a.kind === "palette" ? t(PALETTE_NAME[a.value as PaletteId]) : VALUE_NAME[a.value] ? t(VALUE_NAME[a.value]!) : a.value;
const shotList = (t: Translate, shots: readonly number[]) => (shots.length === 1 ? t(`shot ${shots[0]}`, `cảnh ${shots[0]}`) : t(`shots ${shots.join(", ")}`, `các cảnh ${shots.join(", ")}`));

export type AttributeDiagramProps = {
  readonly shots: readonly ParsedWorkspaceShot[];
  // the selected shot's number (1-based)
  readonly current: number;
  readonly look: FilmLook;
  readonly onLook: (look: FilmLook) => void;
  readonly onSelectShot: (shotNumber: number) => void;
  readonly script?: { readonly title: string | null; readonly revision: number | null } | undefined;
  readonly durationSeconds?: number | undefined;
  readonly disabled?: boolean | undefined;
};

export function AttributeDiagram({ shots, current, look, onLook, onSelectShot, script, durationSeconds, disabled = false }: AttributeDiagramProps) {
  const { t } = useUi();
  const id = useId();
  const graph = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<readonly { readonly d: string; readonly linked: boolean }[]>([]);
  const attributes = filmAttributes(shots, look);
  const derived = attributes.filter((a) => a.kind !== "style" && a.kind !== "palette");
  const summary = pipelineSummary(shots);

  // Curves from every attribute to the step it feeds, measured from the laid-out chips and nodes after each render
  // and on resize (as in the workspace prototype's Pipeline). State changes only when a path does, so it cannot loop.
  const draw = useRef(() => {});
  draw.current = () => {
    const box = graph.current;
    if (!box) return;
    const g = box.getBoundingClientRect();
    const next = [...box.querySelectorAll<HTMLElement>("[data-attr]")].flatMap((chip) => {
      const node = box.querySelector(`[data-node="${chip.dataset.target}"]`)?.getBoundingClientRect();
      if (!node) return [];
      const c = chip.getBoundingClientRect();
      const x1 = c.left + c.width / 2 - g.left, y1 = c.bottom - g.top, x2 = node.left + node.width / 2 - g.left, y2 = node.top - g.top;
      const mid = (y1 + y2) / 2;
      return [{ d: `M${x1},${y1} C${x1},${mid} ${x2},${mid} ${x2},${y2}`, linked: chip.dataset.linked === "true" }];
    });
    // the pipeline itself: Script → Scenes → Shots → Preview & export, node edge to node edge
    const nodes = PIPELINE_STEPS.map((s) => box.querySelector(`[data-node="${s}"]`)?.getBoundingClientRect());
    for (let i = 1; i < nodes.length; i++) {
      const a = nodes[i - 1], b = nodes[i];
      if (!a || !b) continue;
      const x1 = a.right - g.left, y1 = a.top + a.height / 2 - g.top, x2 = b.left - g.left, y2 = b.top + b.height / 2 - g.top;
      const mid = (x1 + x2) / 2;
      next.push({ d: `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`, linked: true });
    }
    setLines((now) => (now.length === next.length && now.every((l, i) => l.d === next[i]!.d && l.linked === next[i]!.linked) ? now : next));
  };
  useLayoutEffect(() => draw.current());
  useLayoutEffect(() => {
    const box = graph.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => draw.current());
    ro.observe(box);
    return () => ro.disconnect();
  }, []);

  const status: Record<PipelineStep, string> = {
    script: script?.title || script?.revision != null ? [script.title, script.revision != null ? `r${script.revision}` : ""].filter(Boolean).join(" · ") : t("brief only", "chỉ có tóm tắt"),
    scenes: t(`${summary.scenes} scene${summary.scenes === 1 ? "" : "s"}`, `${summary.scenes} phân cảnh`),
    shots: t(`${summary.shots} shot${summary.shots === 1 ? "" : "s"} · shot ${current} selected`, `${summary.shots} cảnh · đang chọn cảnh ${current}`),
    export: `${t(STYLE_NAME[look.style])} · ${(durationSeconds ?? summary.seconds).toFixed(1)}s`,
  };
  const swatch = look.palette === "auto" ? null : paletteSwatch(FIXED_PALETTES[look.palette]);

  return (
    <section className="film-attributes" aria-labelledby={`${id}-h`} data-attribute-diagram>
      <h5 id={`${id}-h`}>{t("Attribute diagram", "Sơ đồ thuộc tính")}</h5>
      <p className="muted">
        {t(
          "What the shots use, wired to the step it feeds. Choose an attribute to jump to the next shot that uses it.",
          "Những gì các cảnh dùng, nối tới bước mà nó đưa vào. Chọn một thuộc tính để tới cảnh tiếp theo dùng nó.",
        )}
      </p>
      <div className="proto-graph film-attr-graph" ref={graph}>
        <svg className="proto-links" aria-hidden="true">
          {lines.map((l, i) => (
            <path key={i} d={l.d} className={l.linked ? undefined : "is-dim"} />
          ))}
        </svg>
        <div className="proto-lane" role="group" aria-label={t("Attributes from the shots", "Thuộc tính từ các cảnh")}>
          {derived.map((a) => {
            const used = a.shots.includes(current);
            const name = `${t(KIND_LABEL[a.kind])}: ${valueName(t, a)}`;
            return (
              <button
                key={a.id}
                type="button"
                className="proto-chip film-attr-chip"
                data-attr={a.id}
                data-kind={a.kind}
                data-target={a.target}
                data-linked={used ? "true" : undefined}
                aria-label={`${name} — ${shotList(t, a.shots)}${used ? t(" (in the selected shot)", " (có trong cảnh đang chọn)") : ""}`}
                disabled={disabled}
                onClick={() => {
                  const n = nextShotUsing(a, current);
                  if (n !== null) onSelectShot(n);
                }}
              >
                <span className="film-attr-kind">{t(KIND_LABEL[a.kind])}</span>
                <span>{valueName(t, a)}</span>
                <span className="proto-version">×{a.shots.length}</span>
              </button>
            );
          })}
          <label className="proto-chip film-attr-control" data-attr="style" data-target={ATTRIBUTE_TARGET.style} data-linked="true">
            <span className="film-attr-kind">{t(KIND_LABEL.style)}</span>
            <select value={look.style} disabled={disabled} aria-label={t("Film style", "Phong cách phim")} onChange={(e) => onLook({ ...look, style: e.target.value as FilmStyle })}>
              {FILM_STYLES.map((s) => (
                <option key={s} value={s}>
                  {t(STYLE_NAME[s])}
                </option>
              ))}
            </select>
          </label>
          <label className="proto-chip film-attr-control" data-attr="palette" data-target={ATTRIBUTE_TARGET.palette} data-linked="true">
            <span className="film-attr-kind">{t(KIND_LABEL.palette)}</span>
            {swatch && (
              <span className="proto-swatch" aria-hidden="true">
                {swatch.map((c, i) => (
                  <i key={i} style={{ background: c }} />
                ))}
              </span>
            )}
            <select value={look.palette} disabled={disabled} aria-label={t("Palette override", "Bảng màu thay thế")} onChange={(e) => onLook({ ...look, palette: e.target.value as PaletteId })}>
              {PALETTE_IDS.map((p) => (
                <option key={p} value={p}>
                  {t(PALETTE_NAME[p])}
                </option>
              ))}
            </select>
          </label>
        </div>
        <ol className="proto-nodes film-attr-nodes" aria-label={t("Pipeline", "Quy trình")}>
          {PIPELINE_STEPS.map((step) => {
            const feeding = attributes.filter((a) => a.target === step);
            return (
              <li key={step}>
                <div className="proto-node" data-node={step} aria-current={step === "shots" ? "step" : undefined}>
                  <span className="proto-node-name">{t(STEP_NAME[step])}</span>
                  <span className="proto-node-status">{status[step]}</span>
                  {feeding.length > 0 && (
                    <span className="visually-hidden">
                      {t("Fed by", "Nhận từ")}: {feeding.map((a) => `${t(KIND_LABEL[a.kind])} ${valueName(t, a)}`).join("; ")}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
