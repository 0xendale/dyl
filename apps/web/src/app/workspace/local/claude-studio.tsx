"use client";

import { useEffect, useId, useRef, useState } from "react";
import { episodePlan, lemoProvider, readFilm, readMaterials, readResources, readRevisionText, type ChatProvider, type CompanionFilm, type EpisodePlan, type FilmDetails, type JobInputs, type ResourceItem, type Result, type setupCommands } from "../../../lib/film-companion";
import { EPISODE_FORMATS } from "../../../lib/episode-format.mjs";
import { useUi } from "../../../lib/language";
import { DRAFT_TEXT_LIMIT, type DraftParts } from "../../../lib/studio-draft";
import { readStylePlan, stylePlanDisplayText, validateStylePlan } from "../../../lib/style-plan.mjs";
import { StoryIdeas } from "./story-ideas";
import { StudioPlanning } from "./studio-planning";
import { VideoJobs } from "./video-jobs";
import { CodexProductionOptions, CopyCommand } from "./connect-setup";

type Material = NonNullable<JobInputs["resources"]>[number];
type Conn = { readonly endpoint: string; readonly code: string; readonly resources: boolean; readonly materials: boolean; readonly providers: readonly ChatProvider[]; readonly defaultProvider?: ChatProvider | null; readonly scriptContext?: boolean; readonly renameFilms: boolean; readonly liveCodexRender?: boolean };
const MATERIAL_LIMIT = 4;
const SCRIPT_LIMIT = DRAFT_TEXT_LIMIT;
const choiceKey = (ref: Material) => `${ref.itemId}@${ref.revision}`;

export function FilmStudio({ conn, film, resourceVersion, onOpenResources, onCodexEnabled, loadPlan, planDrafts, commands, onChat, onFilmCreated, singleFlow = false }: {
  readonly conn: Conn;
  readonly film: FilmDetails;
  readonly resourceVersion: number;
  readonly onChat?: (id: string | null) => void;
  readonly onFilmCreated?: (film: CompanionFilm) => void;
  readonly onOpenResources: () => void;
  readonly onCodexEnabled: () => void;
  readonly loadPlan?: (() => Promise<Result<string>>) | undefined;
  readonly planDrafts?: Map<string, string> | undefined;
  readonly singleFlow?: boolean;
  readonly commands: ReturnType<typeof setupCommands>;
}) {
  const { t } = useUi();
  const { id: filmId, brief, title, parentId, outputFormat } = film;
  const id = useId();
  const [plan, setPlan] = useState(() => planDrafts?.get(filmId) ?? "");
  const [script, setScript] = useState("");
  const [scriptStatus, setScriptStatus] = useState<"loading" | "missing" | "unavailable" | null>(null);
  const scriptSection = useRef<HTMLDetailsElement>(null);
  const [savedPlan, setSavedPlan] = useState<EpisodePlan | null>(null);
  const [checking, setChecking] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planCheck, setPlanCheck] = useState(0);
  const mounted = useRef(false);
  const [picked, setPicked] = useState<readonly { readonly ref: Material; readonly label: string }[]>([]);
  const [items, setItems] = useState<readonly ResourceItem[] | "unavailable" | null>(null);
  const [choice, setChoice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const { endpoint, code, resources } = conn;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!planDrafts) return;
    let alive = true;
    setChecking(true);
    void episodePlan(endpoint, code, filmId).then((result) => {
      if (!alive) return;
      setChecking(false);
      if (result.kind === "ok") {
        const draft = planDrafts.get(filmId);
        if (draft === result.value.text) planDrafts.delete(filmId);
        setSavedPlan(result.value);
        setPlan(draft ?? result.value.text);
        setPlanError(null);
      } else setPlanError(result.kind);
    });
    return () => { alive = false; };
  }, [endpoint, code, filmId, planDrafts, planCheck]);

  function changePlan(text: string) {
    setPlan(text);
    if (!checking && text === savedPlan?.text) planDrafts?.delete(filmId);
    else planDrafts?.set(filmId, text);
  }

  async function savePlan() {
    if (!planDrafts || !savedPlan || checking) return;
    setChecking(true);
    const reply = await episodePlan(endpoint, code, filmId, { text: plan, expected: savedPlan.revision });
    if (reply.kind === "ok" && planDrafts.get(filmId) === plan) planDrafts.delete(filmId);
    if (!mounted.current) return;
    setChecking(false);
    if (reply.kind === "ok") {
      setSavedPlan(reply.value);
      setPlanError(null);
    } else setPlanError(reply.kind === "error" ? reply.category : reply.kind);
  }

  async function loadSavedScript() {
    setScriptStatus("loading");
    const library = await readMaterials(endpoint, code, "scripts");
    if (!mounted.current) return;
    if (library.kind !== "ok" || library.value.state !== "ok") return setScriptStatus("unavailable");
    const selected = library.value.adoptions[filmId];
    if (!selected) return setScriptStatus("missing");
    const revision = await readRevisionText(endpoint, code, selected.materialId, selected.revision, "scripts");
    if (!mounted.current) return;
    if (revision.kind !== "ok" || revision.value.length > SCRIPT_LIMIT) return setScriptStatus("unavailable");
    setScript((current) => current.trim() ? current : revision.value);
    setScriptStatus(null);
  }

  async function applyDraft(parts: DraftParts) {
    if (parts.script !== undefined) {
      setScript(parts.script);
      setScriptStatus(null);
      if (scriptSection.current) scriptSection.current.open = true;
    }
    if (parts.productionNotes !== undefined) changePlan(parts.productionNotes);
    return null;
  }

  useEffect(() => {
    if (!resources) return;
    let alive = true;
    void readResources(endpoint, code).then((result) => {
      if (!alive) return;
      setItems(result.kind === "ok" && result.value.state === "ok" ? result.value.items : "unavailable");
    });
    return () => { alive = false; };
  }, [endpoint, code, resources, resourceVersion, refresh]);

  const kinds = { character: t("Character", "Nhân vật"), setting: t("Setting", "Bối cảnh"), prop: t("Prop", "Đạo cụ") };
  const choices = (Array.isArray(items) ? items : []).flatMap((item: ResourceItem) => {
    if (item.kind === "scene") return [];
    const kind = kinds[item.kind];
    return item.revisions.filter((revision) => revision.available && revision.bytes <= 256 * 1024).map((revision) => ({
      ref: { itemId: item.id, revision: revision.n, sha256: revision.sha256 },
      label: `${kind} · ${item.title} · r${revision.n}`,
    }));
  });
  const available = choices.filter(({ ref }) => !picked.some(({ ref: active }) => active.itemId === ref.itemId));
  const candidate = available.find(({ ref }) => choiceKey(ref) === choice);
  const inputs: JobInputs | undefined = script.trim() || plan.trim() || picked.length
    ? { ...(script.trim() ? { script: script.trim() } : {}), ...(plan.trim() ? { plan: plan.trim() } : {}), ...(picked.length ? { resources: picked.map(({ ref }) => ref) } : {}) }
    : undefined;
  const codexPlanning = conn.providers.includes("codex");

  return (
    <VideoJobs
      conn={conn} filmId={filmId} onChat={onChat} preferredEngine="lemo-opuscar" lemoOnly={singleFlow} inputs={inputs} savedStylePlan={savedPlan?.text}
      filmTitle={title} filmBrief={brief} outputFormat={outputFormat}
      liveCodexRender={conn.liveCodexRender} onCodexEnabled={onCodexEnabled}
      engineSetup={(provider) => provider === "codex"
        ? <CodexProductionOptions commands={commands} renderEnabled={false} planningEnabled={codexPlanning} libraryInstalled />
        : <>
          <p>{t("Sign in to Claude Code, then restart the idle companion with the same film folder and reconnect.", "Đăng nhập Claude Code, rồi khởi động lại trình đồng hành đang rảnh với cùng thư mục phim và kết nối lại.")}</p>
          <CopyCommand command="claude auth login" label={t("sign in to Claude Code", "đăng nhập Claude Code")} />
          <CopyCommand command={codexPlanning ? commands.startCodexStudio : commands.startCodexRender} label={t("start with Claude and Codex", "chạy với Claude và Codex")} />
        </>}
      planning={(engine, catalog, renderFormat) => {
        const styles = readStylePlan(plan);
        const invalidStyle = styles.kind === "invalid" || (styles.kind === "styled" && !!validateStylePlan(styles.plan, catalog, renderFormat.seconds));
        const provider = lemoProvider(engine) ?? "claude";
        return <>
          {singleFlow && conn.providers.length > 0 && onFilmCreated && (
            <StoryIdeas endpoint={endpoint} code={code} filmId={filmId} onChat={onChat} onFilmCreated={onFilmCreated} />
          )}
          <StudioPlanning key={provider} conn={conn} filmId={filmId} provider={provider} ready={conn.providers.includes(provider)} plan={plan} onPlan={changePlan} loadPlan={loadPlan}
            filmBrief={brief} catalog={catalog} renderFormat={renderFormat}
            draft={singleFlow ? {
              current: { script, productionNotes: plan },
              disabled: checking || scriptStatus === "loading",
              format: EPISODE_FORMATS[outputFormat ?? "standard"],
              parentId,
              onApply: applyDraft,
            } : undefined}
            context={<details className="studio-brief">
              <summary>{t("Film brief", "Tóm tắt phim")}</summary>
              <pre className="film-brief-text">{brief || t("The brief is empty.", "Tóm tắt đang trống.")}</pre>
            </details>}
            chatTools={provider === "codex" && !codexPlanning && <details className="studio-brief">
              <summary>{t("Enable Codex planning", "Bật lập kế hoạch bằng Codex")}</summary>
              <CodexProductionOptions commands={commands} renderEnabled planningEnabled={false} libraryInstalled />
            </details>}
            draftTools={<>
                {singleFlow && <details ref={scriptSection} className="studio-brief">
                  <summary>{t("Script for this render (optional)", "Kịch bản cho bản dựng (không bắt buộc)")}</summary>
                  <div className="field">
                    <label htmlFor={`${id}-render-script`}>{t("Script or narration", "Kịch bản hoặc lời dẫn")}</label>
                    <textarea id={`${id}-render-script`} rows={4} maxLength={SCRIPT_LIMIT} value={script} disabled={scriptStatus === "loading"} onChange={(event) => setScript(event.target.value)} />
                  </div>
                  {conn.materials && <button type="button" className="btn-small" disabled={scriptStatus === "loading" || Boolean(script.trim())} onClick={() => void loadSavedScript()}>
                    {t("Use saved episode script", "Dùng kịch bản tập đã lưu")}
                  </button>}
                  {scriptStatus && <p className="muted" role="status">{scriptStatus === "loading" ? t("Loading script…", "Đang tải kịch bản…")
                    : scriptStatus === "missing" ? t("This episode has no selected saved script. Paste a script above.", "Tập chưa chọn kịch bản đã lưu. Bạn có thể dán kịch bản ở trên.")
                      : t("Could not load the saved script. Paste up to 12,000 characters above.", "Không tải được kịch bản đã lưu. Bạn có thể dán tối đa 12.000 ký tự ở trên.")}</p>}
                </details>}
                {planDrafts && <div className="episode-plan-actions action-row">
                  <button type="button" className="btn-small" onClick={() => void savePlan()} disabled={checking || !savedPlan || !!planError || invalidStyle || plan === savedPlan.text}>
                    {t("Save plan", "Lưu kế hoạch")}
                  </button>
                  <span className="muted" role="status">{checking
                    ? t("Checking plan…", "Đang kiểm tra kế hoạch…")
                    : savedPlan && plan === savedPlan.text && savedPlan.text ? t("Plan saved", "Đã lưu kế hoạch")
                      : plan !== (savedPlan?.text ?? "") ? t("Unsaved changes", "Có thay đổi chưa lưu") : null}</span>
                  {planError && <>
                    <span className="proto-warn" role="alert">{planError === "plan-conflict"
                      ? t("The saved plan changed. Check the saved version before saving your draft.", "Kế hoạch đã lưu vừa thay đổi. Hãy kiểm tra phiên bản đã lưu trước khi lưu bản nháp.")
                      : planError === "plan-read-only"
                        ? t("Another companion may hold the plan writer lock.", "Một trình đồng hành khác có thể đang giữ quyền ghi kế hoạch.")
                        : t("Check the saved plan to confirm what is on disk. Your draft is still here.", "Hãy kiểm tra kế hoạch đã lưu. Bản nháp của bạn vẫn ở đây.")}</span>
                    <button type="button" className="btn-small" onClick={() => setPlanCheck((value) => value + 1)} disabled={checking}>
                      {t("Check saved plan", "Kiểm tra kế hoạch đã lưu")}
                    </button>
            </>}
            {savedPlan?.text && plan !== savedPlan.text && <details className="studio-brief">
              <summary>{t("Read saved plan", "Đọc kế hoạch đã lưu")}</summary>
              <pre className="film-brief-text">{stylePlanDisplayText(savedPlan.text, { main: t("Main style", "Phong cách chính"), continuity: t("Continuity", "Tính nhất quán") })}</pre>
            </details>}
          </div>}
            </>}
          />
        </>;
      }}
      materials={
        <section className="studio-materials" aria-labelledby={`${id}-materials`}>
          <h3 id={`${id}-materials`}>{t("References for this render", "Tư liệu cho bản dựng")}</h3>
          <p className="muted">{t("Attach up to four approved characters, settings, or props. The renderer receives those revisions as reference files.", "Đính kèm tối đa bốn nhân vật, bối cảnh hoặc đạo cụ đã duyệt. Công cụ dựng nhận đúng các phiên bản đã chọn dưới dạng tệp tham khảo.")}</p>
          {resources && items === null && <p role="status">{t("Loading approved materials…", "Đang tải tư liệu đã duyệt…")}</p>}
          {resources && items === "unavailable" && <p role="status">{t("The material library could not be read.", "Không đọc được thư viện tư liệu.")}{" "}<button type="button" onClick={() => { setItems(null); setRefresh((n) => n + 1); }}>{t("Try again", "Thử lại")}</button></p>}
          {resources && Array.isArray(items) && choices.length === 0 && <p>{t("No approved materials are ready. You can continue with the brief or add materials in Resources.", "Chưa có tư liệu đã duyệt. Bạn có thể dùng tóm tắt hoặc thêm tư liệu trong mục Tài nguyên.")}</p>}
          {resources && <button type="button" className="btn-small" onClick={onOpenResources}>{t("Manage reference library", "Quản lý thư viện tư liệu")}</button>}
          {available.length > 0 && picked.length < MATERIAL_LIMIT && (
            <div className="field">
              <label htmlFor={`${id}-choose`}>{t("Choose a material revision", "Chọn phiên bản tư liệu")}</label>
              <select id={`${id}-choose`} className="bounded-select" value={candidate ? choice : ""} onChange={(event) => setChoice(event.target.value)}>
                <option value="">{t("Choose a reference", "Chọn tư liệu")}</option>
                {available.map(({ ref, label }) => <option key={choiceKey(ref)} value={choiceKey(ref)}>{label}</option>)}
              </select>
              <button type="button" className="btn-small" disabled={!candidate} onClick={() => {
                if (!candidate) return;
                setPicked((previous) => [...previous, candidate]);
                setChoice("");
              }}>{t("Add material", "Thêm tư liệu")}</button>
            </div>
          )}
          {picked.length > 0 && <ul className="studio-material-picks">
            {picked.map(({ ref, label }) => <li key={choiceKey(ref)}>
              <span>{label}</span>{" "}
              <button type="button" className="btn-small" aria-label={t(`Remove ${label}`, `Bỏ ${label}`)} onClick={() => setPicked((previous) => previous.filter(({ ref: active }) => choiceKey(active) !== choiceKey(ref)))}>{t("Remove", "Bỏ")}</button>
            </li>)}
          </ul>}
        </section>
      }
    />
  );
}
