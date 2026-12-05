"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { EPISODE_FORMATS, type EpisodeFormat } from "../../../lib/episode-format.mjs";
import { useUi } from "../../../lib/language";
import { enableCodexRendering, lemoProvider, previewJob, readCast, readEngines, readJobFile, readJobs, startJob, stopJob, type CastMember, type CastPin, type JobEngine, type JobInputs, type JobPreview, type JobRequest, type ReplyLanguage, type VideoJob } from "../../../lib/film-companion";
import { CastCandidates, CastPicker } from "./cast-panel";
import { PublishPanel, type PublishConnection } from "./publish-panel";
import { makeStyleCatalog, readStylePlan, styleRenderIssue, type StyleEntry } from "../../../lib/style-plan.mjs";
import { useStyleIssue } from "./draft-style-editor";
import { KaomeiReview } from "./kaomei-review";
import { StyleGallery } from "./style-gallery";
import styles from "./video-jobs.module.css";

type Step = "plan" | "style" | "review";

// Make a video with an engine the operator turned on in the companion (scripts/lib/film-jobs.mjs). The exact brief is
// previewed and shown with where it runs before anything starts; a running job is read every two seconds.
export function VideoJobs({
  conn, filmId, filmTitle, filmBrief, outputFormat, editingFilm = false, planning, materials, inputs, preferredEngine, lemoOnly = false, engineSetup, liveCodexRender, onCodexEnabled, onChat, savedStylePlan,
}: {
  readonly conn: PublishConnection;
  readonly filmId: string;
  readonly onChat?: ((id: string | null) => void) | undefined;
  readonly filmTitle?: string;
  readonly filmBrief?: string;
  readonly outputFormat?: EpisodeFormat | undefined;
  readonly editingFilm?: boolean;
  readonly planning?: ReactNode | ((engine: string, catalog: readonly StyleEntry[], format: Pick<JobRequest, "seconds" | "aspect" | "language">) => ReactNode);
  readonly savedStylePlan?: string | undefined;
  readonly materials?: ReactNode;
  readonly inputs?: JobInputs | undefined;
  readonly preferredEngine?: string;
  readonly lemoOnly?: boolean;
  readonly engineSetup?: ((provider: "claude" | "codex") => ReactNode) | undefined;
  readonly liveCodexRender?: boolean | undefined;
  readonly onCodexEnabled?: (() => void) | undefined;
}) {
  const { t } = useUi();
  const styleIssueText = useStyleIssue();
  const id = useId();
  const guided = planning != null || materials != null;
  const format = EPISODE_FORMATS[outputFormat ?? "standard"];
  const defaultSeconds = outputFormat || guided ? format.seconds : 45;
  const [step, setStep] = useState<Step>(planning != null ? "plan" : "style");
  const [styleOpened, setStyleOpened] = useState(planning == null);
  const toolbar = useRef<HTMLDivElement>(null);
  const stepTitle = useRef<HTMLHeadingElement>(null);
  const progressTitle = useRef<HTMLHeadingElement>(null);
  const focusStep = useRef(false);
  const focusProgress = useRef(false);
  const goTo = (next: Step, showProgress = false) => {
    if (step === next) return;
    focusStep.current = true;
    focusProgress.current = showProgress;
    if (next === "style") setStyleOpened(true);
    setStep(next);
  };
  useEffect(() => {
    if (focusProgress.current) {
      progressTitle.current?.focus();
    } else if (focusStep.current && stepTitle.current) {
      stepTitle.current.focus({ preventScroll: true });
      toolbar.current?.scrollIntoView?.({ block: "nearest", behavior: "instant" });
    }
    focusStep.current = false;
    focusProgress.current = false;
  }, [step]);
  const [engines, setEngines] = useState<readonly JobEngine[] | "unavailable" | null>(null);
  const [form, setForm] = useState<JobRequest>({ engine: "", style: "", seconds: defaultSeconds, aspect: format.aspect, language: "en", notes: "" });
  const [preview, setPreview] = useState<{ value: JobPreview; requestKey: string } | null>(null);
  const [jobs, setJobs] = useState<readonly VideoJob[]>([]);
  const [b1Plan, setB1Plan] = useState("");
  const [planningEngine, setPlanningEngine] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [setupFor, setSetupFor] = useState<"claude" | "codex" | null>(null);
  const [enablingCodex, setEnablingCodex] = useState(false);
  const [engineProblem, setEngineProblem] = useState<string | null>(null);
  const [videos, setVideos] = useState<Readonly<Record<string, string>>>({});
  const [cast, setCast] = useState<readonly CastMember[]>([]);
  // approved cast this render reuses; null until the operator changes it, which means "all of it, latest revisions"
  const [castPicked, setCastPicked] = useState<readonly CastPin[] | null>(null);
  // every object URL made here, released once the tab goes away (not while a <video> may still play one)
  const urls = useRef<string[]>([]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  useEffect(() => {
    let live = true;
    void readEngines(conn.endpoint, conn.code).then((r) => {
      if (!live) return;
      if (r.kind !== "ok") return setEngines("unavailable");
      const available = lemoOnly ? r.value.filter((item) => lemoProvider(item.id) || item.capabilities?.approval) : r.value;
      const e = available.find((item) => item.id === preferredEngine) ?? available[0];
      if (!e) return setEngines("unavailable");
      setEngines(available);
      setForm((f) => ({ ...f, engine: e.id, style: e.styles[0]?.id ?? "" }));
    });
    return () => {
      live = false;
    };
  }, [conn.endpoint, conn.code, preferredEngine, lemoOnly]);

  const refresh = useCallback(async () => {
    const r = await readJobs(conn.endpoint, conn.code, filmId);
    if (r.kind === "ok") setJobs(r.value);
  }, [conn.endpoint, conn.code, filmId]);
  useEffect(() => void refresh(), [refresh]);
  const refreshCast = useCallback(async () => {
    const r = await readCast(conn.endpoint, conn.code, filmId);
    setCast(r.kind === "ok" ? r.value : []);
  }, [conn.endpoint, conn.code, filmId]);
  useEffect(() => void refreshCast(), [refreshCast]);
  const running = jobs.some((j) => j.status === "running");
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [running, refresh]);

  const catalog = makeStyleCatalog(engines === "unavailable" || !engines ? [] : engines);
  const styleDraft = readStylePlan(inputs?.plan ?? "");
  const persistedStyle = readStylePlan(savedStylePlan ?? "");
  const stylePlan = styleDraft.kind === "styled" ? styleDraft.plan : undefined;
  const mainStyle = stylePlan?.main;
  const engine = engines !== "unavailable" ? engines?.find((e) => e.id === form.engine) : undefined;
  const selectedStyle = engine?.styles.find((style) => style.id === form.style);
  const provider = lemoProvider(form.engine);
  const b1 = engine?.capabilities?.approval === true;
  const b1Available = !selectedStyle?.unavailable;
  const reusableCast = cast.map((member) => ({ ...member, revisions: member.revisions.filter((r) => r.reusable !== false) })).filter((member) => member.revisions.length);
  const castPins = provider ? castPicked ?? reusableCast.map((m) => ({ key: m.key, revision: m.revisions[m.revisions.length - 1]!.revision })) : [];
  const allInputs: JobInputs = { ...inputs, ...(styleDraft.kind === "styled" ? { plan: styleDraft.notes } : {}), ...(castPins.length ? { cast: castPins } : {}) };
  const hasInputs = !!(inputs?.script || inputs?.plan || inputs?.resources?.length);
  const request: JobRequest = {
    ...form,
    ...(b1 ? { inputs: { plan: b1Plan } } : provider && (hasInputs || castPins.length) ? { inputs: allInputs } : {}),
    ...(stylePlan && { stylePlan }),
  };
  const styleIssue = styleDraft.kind === "invalid" ? "style-plan-invalid" : stylePlan
    ? styleRenderIssue(stylePlan, catalog, form) ?? (persistedStyle.kind !== "styled" || JSON.stringify(persistedStyle.plan) !== JSON.stringify(stylePlan) ? "style-plan-unsaved" : null)
    : persistedStyle.kind === "legacy" ? null : "style-plan-unsaved";
  const styleMessage = styleIssueText(styleIssue);
  const eligibleTarget = catalog.find((entry) => entry.id === mainStyle)?.targets.find((target) =>
    !target.unavailable && (target.engine === "kaomei-b1" || target.engine === (provider ? form.engine : planningEngine || "lemo-opuscar")));
  const handoffEngine = eligibleTarget?.engine;
  const handoffStyle = eligibleTarget?.style;
  useEffect(() => {
    if (!handoffEngine || !handoffStyle) return;
    const nextProvider = lemoProvider(form.engine);
    if (handoffEngine === "kaomei-b1" && nextProvider) setPlanningEngine(form.engine);
    setForm((current) => ({ ...current, engine: handoffEngine, style: handoffStyle }));
    // Run on a new handoff target. Manual render selections remain visible and are checked below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mainStyle, handoffEngine, handoffStyle]);

  const requestKey = JSON.stringify([conn.endpoint, conn.code, filmId, filmTitle, filmBrief, form, inputs ?? null, castPins, b1 ? b1Plan : null]);
  const previewRevision = useRef(0);
  useLayoutEffect(() => {
    // A late response is unusable even when the operator changes a selection and then changes it back.
    previewRevision.current++;
    setPreview(null);
    setProblem(null);
  }, [requestKey]);
  const currentPreview = preview?.requestKey === requestKey ? preview.value : null;
  const set = (patch: Partial<JobRequest>) => {
    setForm((f) => ({ ...f, ...patch }));
    setPreview(null);
  };
  const switchEngine = (next: JobEngine) => {
    setSetupFor(null);
    setEngineProblem(null);
    if (next.id === form.engine) return;
    if (lemoProvider(next.id)) setPlanningEngine(next.id);
    else if (lemoProvider(form.engine)) setPlanningEngine(form.engine);
    setForm((current) => ({ ...current, engine: next.id, style: next.styles.some((style) => style.id === current.style) ? current.style : next.styles[0]?.id ?? "" }));
    setPreview(null);
  };
  async function enableCodex() {
    if (busy || running || enablingCodex || editingFilm) return;
    setEnablingCodex(true);
    setEngineProblem(null);
    setSetupFor(null);
    const reply = await enableCodexRendering(conn.endpoint, conn.code);
    setEnablingCodex(false);
    if (reply.kind === "ok") {
      const next = reply.value.find((item) => lemoProvider(item.id) === "codex");
      if (next) {
        setEngines(reply.value.filter((item) => lemoProvider(item.id)));
        switchEngine(next);
        onCodexEnabled?.();
        return;
      }
    }
    const issue = reply.kind === "error" ? reply.category : "";
    setEngineProblem(issue === "codex-missing"
      ? t("Install the Codex CLI, then try again.", "Cài Codex CLI rồi thử lại.")
      : issue === "codex-sign-in"
        ? t("Run codex login in your terminal, then try again here.", "Chạy codex login trong terminal rồi thử lại tại đây.")
        : t("Could not enable Codex. Try again.", "Không bật được Codex. Hãy thử lại."));
  }
  const say = (kind: string, category?: string) => {
    const styleMessage = styleIssueText(category ?? null);
    if (styleMessage) return setProblem(styleMessage);
    switch (category) {
      case "job-running":
        return setProblem(t("A video job is already running. Wait for it or stop it first.", "Đang có một video được làm. Hãy chờ hoặc dừng nó trước."));
      case "context-changed":
        return setProblem(t("Film inputs changed since the preview. Review again.", "Đầu vào của phim đã đổi sau khi xem trước. Hãy xem trước lại."));
      case "cast-unavailable":
        return setProblem(t("A selected cast member is unavailable or changed on disk. Refresh the cast and review again.", "Một nhân vật đã chọn không có sẵn hoặc đã bị đổi. Hãy tải lại dàn nhân vật rồi xem lại."));
      case "material-unavailable":
        return setProblem(t("A selected material revision is unavailable. Choose an available revision and review again.", "Một phiên bản tư liệu đã chọn không có sẵn. Hãy chọn phiên bản có sẵn rồi xem lại."));
      case "b1-runtime-unavailable":
        return setProblem(t("The pinned Kaomei B1 runtime or media tools are missing or changed.", "Môi trường Kaomei B1 hoặc công cụ media bị thiếu hoặc đã đổi."));
      case "b1-format-unsupported":
        return setProblem(t("Choose English, 9:16, and a duration of 10–60 seconds.", "Chọn tiếng Anh, 9:16 và thời lượng 10–60 giây."));
      case "b1-plan-invalid":
        return setProblem(t("Enter a valid B1 production plan with timed captions and image layers.", "Nhập kế hoạch B1 hợp lệ có phụ đề theo thời gian và lớp hình."));
      case "b1-assets-unavailable":
        return setProblem(t("Check the episode’s b1-input folder for the referenced PNG/JPEG files.", "Kiểm tra các tệp PNG/JPEG được tham chiếu trong thư mục b1-input của tập."));
      case "b1-audio-unavailable":
        return setProblem(t("Local narration and room-tone WAV files are required.", "Cần tệp WAV cục bộ cho lời dẫn và âm nền."));
      case "bad-request":
        if (lemoOnly && request.inputs) return setProblem(t("The companion rejected this preview. If it was started before the update, restart it and reconnect.", "Trình đồng hành từ chối bản xem trước. Nếu đã chạy từ trước khi cập nhật, hãy khởi động lại và kết nối lại."));
        break;
      default:
        break;
    }
    setProblem(kind === "unknown"
      ? t("The answer was lost. Check the video job list before trying again.", "Mất câu trả lời. Hãy kiểm tra danh sách việc làm video trước khi thử lại.")
      : t("The companion could not do that.", "Trình đồng hành không làm được việc đó."));
  };

  async function doPreview() {
    if (busy || enablingCodex || editingFilm || styleIssue || !form.style || (b1 && (!b1Available || !b1Plan.trim()))) return;
    const revision = previewRevision.current;
    setBusy(true);
    setProblem(null);
    const r = await previewJob(conn.endpoint, conn.code, filmId, request);
    setBusy(false);
    if (previewRevision.current !== revision) return;
    if (r.kind === "ok") setPreview({ value: r.value, requestKey });
    else say(r.kind, r.kind === "error" ? r.category : undefined);
  }
  async function doStart() {
    if (!currentPreview || busy || running || enablingCodex || editingFilm || styleIssue) return;
    setBusy(true);
    setProblem(null);
    const r = await startJob(conn.endpoint, conn.code, filmId, currentPreview.contextId);
    setBusy(false);
    setPreview(null);
    if (r.kind === "ok") {
      setJobs((current) => [r.value, ...current.filter((job) => job.id !== r.value.id)]);
      progressTitle.current?.focus();
    } else say(r.kind, r.kind === "error" ? r.category : undefined);
    await refresh();
  }
  async function doStop(job: VideoJob) {
    await stopJob(conn.endpoint, conn.code, filmId, job.id);
    await refresh();
  }
  async function play(job: VideoJob) {
    const r = await readJobFile(conn.endpoint, conn.code, filmId, job.id, "video");
    if (r.kind === "ok") {
      const url = URL.createObjectURL(r.value);
      urls.current.push(url);
      setVideos((v) => ({ ...v, [job.id]: url }));
    }
    else setProblem(t("That video could not be read.", "Không đọc được video đó."));
  }
  const STATUS: Record<VideoJob["status"], string> = {
    running: t("Making…", "Đang làm…"),
    "awaiting-approval": t("Awaiting owner approval", "Đang chờ chủ phim phê duyệt"),
    done: t("Done", "Xong"),
    failed: t("Failed", "Thất bại"),
    stopped: t("Stopped", "Đã dừng"),
    interrupted: t("Interrupted (companion restarted)", "Bị ngắt (trình đồng hành khởi động lại)"),
  };

  if (engines === null) return <p className="muted">{t("Asking the companion for its video engines…", "Đang hỏi trình đồng hành về công cụ làm video…")}</p>;
  if (engines === "unavailable") return <p className="muted">{t("This companion has no video engine turned on.", "Trình đồng hành này chưa bật công cụ làm video nào.")}</p>;
  const steps = [
    ...(planning != null ? [{ id: "plan" as const, label: t("Plan", "Lập kế hoạch") }] : []),
    { id: "style" as const, label: t("Style & materials", "Phong cách và tư liệu"), short: t("Style", "Phong cách") },
    { id: "review" as const, label: lemoOnly ? t("Review & render", "Xem lại và dựng") : t("Review & make", "Xem lại và làm phim"), short: t("Review", "Xem lại") },
  ];
  const enginePicker = <div className="field">
    <label htmlFor={`${id}-engine`}>{t("Engine", "Công cụ")}</label>
    <select id={`${id}-engine`} value={form.engine} disabled={busy || running || editingFilm} onChange={(e) => {
      const next = engines.find((item) => item.id === e.target.value);
      if (next) switchEngine(next);
    }}>
      {engines.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select>
  </div>;
  const styleFields = (
    <>
      {(!lemoOnly && (!guided || engines.length > 1) || engines.some((item) => item.capabilities?.approval)) && enginePicker}
      {b1 && <p className="muted">{t(
        "Kaomei renders local B1 artwork and audio. It does not use Claude or Codex. Pilot format is English, 9:16, 10–60 seconds.",
        "Kaomei dựng tư liệu và âm thanh B1 cục bộ, không dùng Claude hoặc Codex. Định dạng thử nghiệm là tiếng Anh, 9:16, 10–60 giây.",
      )}</p>}
      {b1 && !b1Available && <p role="status">{t("The pinned Kaomei B1 runtime is unavailable.", "Môi trường dựng Kaomei B1 đã ghim chưa khả dụng.")}</p>}
      {lemoOnly && provider === "claude" && engines.some((item) => lemoProvider(item.id) === "codex" && item.styles.some((style) => style.source === "dyl")) &&
        <p className="muted">{t("Switch to Codex to browse its additional Draw Your Life styles.", "Chuyển sang Codex để xem thêm phong cách Draw Your Life.")}</p>}
      <fieldset className={styles.looks}>
        <legend>{t("Style", "Phong cách")}</legend>
        {engine && <StyleGallery key={engine.id} conn={conn} engine={engine} value={form.style} onChange={(style) => set({ style })} />}
      </fieldset>
    </>
  );
  return (
    <div className={`video-jobs ${styles.studio}`} data-video-jobs>
      {guided && <div ref={toolbar} className={styles.toolbar} data-setup-open={Boolean(setupFor) || undefined}>
        {lemoOnly && <div className={styles.engineBar} data-engine-bar>
          <div className={styles.engineSwitch} role="group" aria-label={b1 ? t("Planning provider", "Trợ lý lập kế hoạch") : t("Production engine", "Công cụ sản xuất")}>
            {(["claude", "codex"] as const).map((choice) => {
              const name = choice === "claude" ? "Claude Code" : "Codex";
              if (b1) return conn.providers?.includes(choice) ? <button key={choice} type="button" aria-label={name}
                aria-pressed={(lemoProvider(planningEngine) ?? "claude") === choice}
                onClick={() => setPlanningEngine(choice === "claude" ? "lemo-opuscar" : "lemo-opuscar-codex")}>{name}</button> : null;
              const option = engines.find((item) => lemoProvider(item.id) === choice);
              if (option) return <button key={choice} type="button" aria-label={name} aria-pressed={engine?.id === option.id} disabled={busy || running || enablingCodex || editingFilm} onClick={() => switchEngine(option)}>{name}</button>;
              if (choice === "codex" && liveCodexRender) return <button key={choice} type="button" aria-label={t("Enable Codex", "Bật Codex")} disabled={busy || running || enablingCodex || editingFilm} onClick={() => void enableCodex()}>
                <span>Codex</span><small>{enablingCodex ? t("Checking sign-in…", "Đang kiểm tra đăng nhập…") : t("Enable", "Bật")}</small>
              </button>;
              return <button key={choice} type="button" aria-label={t(`Set up ${name}`, `Thiết lập ${name}`)} aria-expanded={setupFor === choice}
                    aria-controls={`${id}-engine-setup`} onClick={() => setSetupFor(setupFor === choice ? null : choice)}>
                    <span>{name}</span><small>{t("Set up", "Thiết lập")}</small>
                  </button>;
            })}
          </div>
          {engineProblem && <p role="alert" className={styles.switchHint}>{engineProblem}</p>}
          {busy || running ? <p className={styles.switchHint}>{t("You can switch engines when this operation finishes.", "Bạn có thể đổi công cụ khi thao tác này hoàn tất.")}</p> : null}
          <div id={`${id}-engine-setup`} className={styles.engineSetup} hidden={!setupFor}>
            {setupFor && (engineSetup?.(setupFor) ?? <p>{t("Enable this engine when you start the film companion, then reconnect.", "Bật công cụ này khi khởi động trình đồng hành rồi kết nối lại.")}</p>)}
          </div>
        </div>}
        <nav aria-label={t("Film production steps", "Các bước làm phim")}>
          <ol className={styles.steps}>
            {steps.map(({ id: key, label, short }, index) => (
              <li key={key}>
                <button type="button" aria-label={label} aria-current={step === key ? "step" : undefined} disabled={key === "review" && !form.style} onClick={() => goTo(key)}>
                  <span className={styles.stepNumber} aria-hidden="true">{index + 1}</span>
                  <span className={styles.stepLabel}>{label}</span>
                  <span className={styles.shortStepLabel}>{short ?? label}</span>
                </button>
              </li>
            ))}
          </ol>
        </nav>
        {step !== "review" && jobs.length > 0 && <button type="button" className="btn-small" onClick={() => goTo("review", true)}>
          {running ? t("View render progress", "Xem tiến độ dựng") : t("View video jobs", "Xem các lần dựng")}
        </button>}
      </div>}
      {guided && planning != null && (
        <section className={`${styles.panel} ${styles.stage}`} hidden={step !== "plan"}>
          <header className={`${styles.stageHeading} ${styles.planCover}`}>
            <h3 ref={step === "plan" ? stepTitle : undefined} tabIndex={-1}>{t("Plan your film", "Lập kế hoạch cho phim")}</h3>
          </header>
          {typeof planning === "function" ? planning(b1 ? planningEngine || "lemo-opuscar" : form.engine, catalog, form) : planning}
          <div className={styles.stageActions}>
            <button type="button" className="btn-small btn-primary" onClick={() => goTo("style")}>
              {t("Continue to style & materials", "Tiếp tục chọn phong cách và tư liệu")}
            </button>
          </div>
        </section>
      )}
      {guided && (
        <section className={`${styles.panel} ${styles.stage}`} hidden={step !== "style"}>
          <header className={styles.stageHeading}>
            <h3 ref={step === "style" ? stepTitle : undefined} tabIndex={-1}>{t("Choose a look", "Chọn diện mạo cho phim")}</h3>
          </header>
          <div className={styles.styleLayout}>
            <div className={styles.galleryPane}>{styleOpened && styleFields}</div>
            {materials != null && <div className={styles.materialPane} hidden={!provider}>{materials}</div>}
            {!b1 && !provider && (materials != null || hasInputs) && (
              <p className={`muted ${styles.materialPane}`}>{t("Plans and selected materials are used with Lemo-Opuscar.", "Kế hoạch và tư liệu đã chọn được dùng với Lemo-Opuscar.")}</p>
            )}
          </div>
          <div className={styles.stageActions}>
            <button type="button" className="btn-small btn-primary" disabled={!form.style} onClick={() => goTo("review")}>
              {t("Continue to review", "Tiếp tục xem lại")}
            </button>
          </div>
        </section>
      )}
      <section className={guided ? `${styles.panel} ${styles.stage}` : undefined} hidden={guided && step !== "review"}>
        {guided && <header className={styles.stageHeading}>
          <h3 ref={step === "review" ? stepTitle : undefined} tabIndex={-1}>{t("Review your film", "Xem lại phim của bạn")}</h3>
        </header>}
        <div className={guided ? styles.reviewLayout : undefined}>
          {guided && <div className={styles.reviewInputs}>
            <h4>{t("Render inputs", "Đầu vào bản dựng")}</h4>
            <ul className={styles.summary}>
              {selectedStyle && <li>{selectedStyle.name}</li>}
              {engine && <li>{engine.label}</li>}
              {request.inputs?.script && <li>{t("Script included", "Đã kèm kịch bản")}</li>}
              {request.inputs?.plan && <li>{t("Planning notes included", "Đã kèm ghi chú kế hoạch")}</li>}
              {!!request.inputs?.cast?.length && <li>{t(`Film cast reused: ${request.inputs.cast.length}`, `Dùng lại dàn nhân vật: ${request.inputs.cast.length}`)}</li>}
              {!!request.inputs?.resources?.length && <li>{t(`Selected materials: ${request.inputs.resources.length}`, `Tư liệu đã chọn: ${request.inputs.resources.length}`)}</li>}
            </ul>
          </div>}
          <form className={`video-job-form ${styles.form}`} onSubmit={(e) => { e.preventDefault(); void doPreview(); }}>
            {!guided && styleFields}
            {provider && <CastPicker conn={conn} filmId={filmId} cast={reusableCast} picked={castPins} onChange={setCastPicked} />}
            {b1 && <div className="field">
              <label htmlFor={`${id}-b1-plan`}>{t("B1 production plan JSON", "Kế hoạch sản xuất B1 (JSON)")}</label>
              <textarea id={`${id}-b1-plan`} rows={6} maxLength={12000} value={b1Plan} onChange={(event) => setB1Plan(event.target.value)} />
              <p className="muted">{t("Paste a typed or exported B1 plan. Put its PNG/JPEG layers and narration and room-tone WAVs in the episode’s b1-input folder.", "Dán kế hoạch B1 đã nhập hoặc xuất. Đặt lớp PNG/JPEG, lời dẫn và âm nền WAV trong thư mục b1-input của tập.")}</p>
              {styleDraft.notes && <button type="button" className="btn-small" onClick={() => setB1Plan(styleDraft.notes)}>{t("Use episode plan", "Dùng kế hoạch tập")}</button>}
            </div>}
            <div className={styles.settings}>
              <div className="field">
                <label htmlFor={`${id}-seconds`}>{t("Length (seconds)", "Độ dài (giây)")}</label>
                <input id={`${id}-seconds`} type="number" min={10} max={b1 ? 60 : 180} step={1} value={form.seconds} onChange={(e) => set({ seconds: Math.round(Number(e.target.value)) || defaultSeconds })} />
              </div>
              <div className="field">
                <label htmlFor={`${id}-aspect`}>{t("Frame", "Khung hình")}</label>
                <select id={`${id}-aspect`} value={form.aspect} onChange={(e) => set({ aspect: e.target.value === "9:16" ? "9:16" : "16:9" })}>
                  <option value="16:9" disabled={b1}>16:9</option>
                  <option value="9:16">9:16</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor={`${id}-language`}>{t("Language", "Ngôn ngữ")}</label>
                <select id={`${id}-language`} value={form.language} onChange={(e) => set({ language: e.target.value as ReplyLanguage })}>
                  <option value="en">English</option>
                  <option value="vi" disabled={b1}>Tiếng Việt</option>
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor={`${id}-notes`}>{t("Notes for this video (optional)", "Ghi chú cho video này (không bắt buộc)")}</label>
              <textarea id={`${id}-notes`} rows={3} maxLength={4000} value={form.notes} onChange={(e) => set({ notes: e.target.value })} />
            </div>
            {stylePlan && <p className="muted">{t("Saved main style", "Phong cách chính đã lưu")} · {catalog.find((entry) => entry.id === mainStyle)?.name ?? mainStyle}</p>}
            {styleMessage && <p role="status">{styleMessage}</p>}
            {styleIssue === "style-plan-selection" && handoffEngine && handoffStyle && <button type="button" className="btn-small"
              onClick={() => { const next = engines.find((item) => item.id === handoffEngine); if (next) switchEngine(next); set({ style: handoffStyle }); }}>
              {t("Use the plan’s main style", "Dùng phong cách chính trong kế hoạch")}
            </button>}
            <button type="submit" className="btn-small" disabled={busy || enablingCodex || editingFilm || Boolean(styleIssue) || !form.style || (b1 && (!b1Available || !b1Plan.trim()))}>
              {t("Preview what will be sent", "Xem trước nội dung sẽ gửi")}
            </button>
          </form>
          {currentPreview && (
            <section className={`video-job-preview ${styles.preview}`} aria-label={t("What will be sent", "Nội dung sẽ gửi")}>
              <p><strong>{t("Runs on", "Chạy trên")}:</strong> {currentPreview.runsOn}</p>
              <pre>{currentPreview.text}</pre>
              {currentPreview.files?.map((file) => (
                <details key={file.name}>
                  <summary>{file.name}</summary>
                  <pre>{file.text}</pre>
                </details>
              ))}
              <button type="button" className="btn-small btn-primary" disabled={busy || running || enablingCodex || editingFilm || Boolean(styleIssue)} onClick={() => void doStart()}>
                {b1 ? t("Prepare and render B1 preview", "Chuẩn bị và dựng bản thử B1") : lemoOnly ? (provider === "codex" ? t("Render with Codex", "Dựng bằng Codex") : t("Render with Claude", "Dựng bằng Claude")) : t("Start making the video", "Bắt đầu làm video")}
              </button>
            </section>
          )}
        </div>
      </section>
      {problem && <p role="alert">{problem}</p>}
      <section className={styles.outputs} hidden={guided && step !== "review"} aria-labelledby={`${id}-outputs`}>
        <h3 id={`${id}-outputs`} ref={progressTitle} tabIndex={-1}>{t("Videos for this film", "Video của phim này")}</h3>
        {running && <p className={styles.rendering} role="status">{t("The engine is making your film. Progress appears below.", "Công cụ đang làm phim. Tiến độ hiện bên dưới.")}</p>}
        {jobs.length === 0 && <p className="muted">{t("No video job yet.", "Chưa có video nào.")}</p>}
        <ul className={`video-job-list ${styles.jobs}`}>
          {jobs.map((j) => (
            <li key={j.id} data-job-status={j.status}>
              <p>
                <strong>{j.styleName}</strong> · {j.seconds}s · {j.aspect} · <span className="chip">{STATUS[j.status]}</span> <span className="muted">{new Date(j.startedAt).toLocaleString()}</span>
              </p>
              {j.status === "failed" && j.outcome === "missing-runtime" && <p>{t("The engine could not start on this computer.", "Công cụ không thể khởi động trên máy này.")}</p>}
              {j.status === "failed" && j.outcome === "bad-video" && <p>{t("The engine's MP4 could not be read as a video.", "Không đọc được MP4 của công cụ như một video.")}</p>}
              {j.status === "failed" && j.outcome === "no-video" && <p>{t("The engine finished without a playable MP4.", "Công cụ đã kết thúc mà không tạo MP4 phát được.")}</p>}
              {j.log.length > 0 && (
                <details open={j.status === "running"}>
                  <summary>{j.log[j.log.length - 1]}</summary>
                  <pre className={styles.jobLog} role="region" tabIndex={0} aria-label={t("Render log", "Nhật ký dựng phim")}>{j.log.slice(-20).join("\n")}</pre>
                </details>
              )}
              {j.status === "running" && (
                <button type="button" className="btn-small" onClick={() => void doStop(j)}>
                  {t("Stop", "Dừng")}
                </button>
              )}
              {j.video &&
                (videos[j.id] ? (
                  <div className={styles.player}>
                    <video src={videos[j.id]} controls autoPlay playsInline width={480} />
                    <a href={videos[j.id]} download={`${j.styleName}.mp4`}>
                      {t("Download MP4", "Tải MP4")}
                    </a>
                  </div>
                ) : (
                  <button type="button" className="btn-small" onClick={() => void play(j)}>
                    {t("Play", "Phát")}
                  </button>
                ))}
              {j.status === "awaiting-approval" && j.outcome === "b1-review-rejected" && <p role="alert">{t(
                "Upstream did not accept this visual review. Check the render log and correct the review.",
                "Công cụ gốc chưa chấp nhận đánh giá hình ảnh này. Hãy xem nhật ký dựng và sửa phần đánh giá.",
              )}</p>}
              {j.status === "awaiting-approval" && j.approval && <KaomeiReview conn={conn} filmId={filmId} job={j} plan={b1Plan} disabled={running || Boolean(styleIssue)}
                onChange={(next) => setJobs((current) => current.map((item) => item.id === next.id ? next : item))} />}
              {j.video && j.status === "done" && j.engine !== "kaomei-b1" && <PublishPanel conn={conn} filmId={filmId} job={j} onChat={onChat} defaultPlatform={format.platform} />}
              <CastCandidates conn={conn} filmId={filmId} job={j} cast={cast} onKept={() => void refreshCast()} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
