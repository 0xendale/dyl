"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useUi } from "../../../lib/language";
import { DEFAULT_FOLDERS, PROVIDER_NAMES, setupCommands, shellPath, type ChatProvider, type CompanionInfo, type Folders } from "../../../lib/film-companion";

// The setup is commands the owner pastes into their own terminal: the page runs nothing, signs nothing in and never
// sends these folder names anywhere. Custom folders live in the caller's memory only and are lost on reload.

export function CopyCommand({ command, label }: { readonly command: string; readonly label: string }) {
  const { t } = useUi();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <div className="setup-command">
      <code>{command}</code>
      <button
        type="button"
        className="btn-small"
        aria-label={t(`Copy: ${label}`, `Sao chép: ${label}`)}
        onClick={async () => {
          // the command stays selectable on screen when the browser refuses the clipboard
          const ok = await navigator.clipboard?.writeText(command).then(() => true, () => false);
          if (!ok) return;
          setCopied(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1600);
        }}
      >
        {copied ? t("Copied", "Đã chép") : t("Copy", "Chép")}
      </button>
    </div>
  );
}

// The chat providers the connected companion found, first one the default.
export function ActiveProviders({ providers }: { readonly providers: readonly ChatProvider[] }) {
  const { t } = useUi();
  return (
    <p className="muted" data-chat-providers={providers.join(",")}>
      {t("Chat providers", "Nhà cung cấp trò chuyện")}: {providers.length ? providers.map((p, i) => `${PROVIDER_NAMES[p].label}${i === 0 && providers.length > 1 ? t(" (default)", " (mặc định)") : ""}`).join(", ") : t("none (film storage only)", "không có (chỉ lưu phim)")}
    </p>
  );
}

export function CodexProductionOptions({ commands, renderEnabled, planningEnabled, libraryInstalled }: {
  readonly commands: ReturnType<typeof setupCommands>;
  readonly renderEnabled: boolean;
  readonly planningEnabled: boolean;
  readonly libraryInstalled: boolean;
}) {
  const { t } = useUi();
  if (renderEnabled && planningEnabled) return <p>{t("Codex planning and Lemo rendering are configured.", "Đã cấu hình lập kế hoạch bằng Codex và dựng bằng Lemo.")}</p>;
  const planning = <>
    <p>{t("Prepare a separate Codex sign-in folder once. Use the same film folder when you restart the idle companion.", "Tạo thư mục đăng nhập Codex riêng một lần. Dùng lại thư mục phim khi khởi động lại trình đồng hành đang rảnh.")}</p>
    <CopyCommand command={commands.prepare} label={t("prepare Codex planning", "chuẩn bị Codex để lập kế hoạch")} />
    <CopyCommand command={commands.login} label={t("sign in for Codex planning", "đăng nhập để lập kế hoạch bằng Codex")} />
    <CopyCommand command={commands.startCodexStudio} label={t("start the Codex Studio companion", "chạy trình đồng hành studio Codex")} />
  </>;
  return <>
    {!renderEnabled && <>
      {!libraryInstalled && <>
        <p>{t("If you do not have the Lemo library yet, clone it into your home folder and set up its render dependencies.", "Nếu chưa có thư viện Lemo, hãy sao chép vào thư mục cá nhân và cài các công cụ dựng cần thiết.")}</p>
        <CopyCommand command="git clone https://github.com/lemomo-ai/lemo-opuscar.git ~/lemo-opuscar" label={t("clone the Lemo library", "sao chép thư viện Lemo")} />
        <CopyCommand command="sh ~/lemo-opuscar/plugin/skills/lemo-opuscar/scripts/setup.sh deps" label={t("set up Lemo rendering dependencies", "cài công cụ dựng Lemo")} />
      </>}
      <p>{t("Restart the idle companion with the same film folder, then reconnect with the new code. Codex uses your existing CLI sign-in.", "Khởi động lại trình đồng hành đang rảnh với cùng thư mục phim, rồi kết nối bằng mã mới. Codex dùng tài khoản CLI hiện tại.")}</p>
      <CopyCommand command={planningEnabled ? commands.startCodexStudio : commands.startCodexRender} label={t("enable Codex rendering", "bật dựng bằng Codex")} />
      <details>
        <summary>{t("Sign in to Codex if needed", "Đăng nhập Codex nếu cần")}</summary>
        <CopyCommand command="codex login" label={t("sign in for Codex rendering", "đăng nhập để dựng bằng Codex")} />
      </details>
    </>}
    {!planningEnabled && (renderEnabled ? planning : <details>
      <summary>{t("Also draft scripts and plans with Codex", "Soạn thêm kịch bản và kế hoạch bằng Codex")}</summary>
      {planning}
    </details>)}
  </>;
}

export function StudioSetup({ studio, providers, claudeEnabled, codexEnabled, commands, liveCodexRender }: {
  readonly studio?: CompanionInfo["studio"];
  readonly providers: readonly ChatProvider[];
  readonly claudeEnabled: boolean;
  readonly codexEnabled: boolean;
  readonly liveCodexRender?: boolean | undefined;
  readonly commands: ReturnType<typeof setupCommands>;
}) {
  const { t } = useUi();
  const id = useId();
  const claudeReady = studio?.claudeReady === true || providers.includes("claude");
  return (
    <section className="studio-setup" aria-labelledby={id} data-studio-setup>
      <h3 id={id}>{t("Film Studio setup", "Thiết lập studio phim")}</h3>
      {(!codexEnabled || claudeEnabled) && <ol className="setup-path">
        <li>
          <strong>{t("Connect Claude Code", "Kết nối Claude Code")}</strong>
          {claudeReady ? (
            <p className="muted">{t("The companion found Claude Code.", "Trình đồng hành đã tìm thấy Claude Code.")}</p>
          ) : (
            <>
              <p className="muted">{t("Install Claude Code if needed, then sign in from your terminal.", "Cài Claude Code nếu cần, rồi đăng nhập trong terminal.")}{" "}
                <a href="https://code.claude.com/docs/en/setup" target="_blank" rel="noreferrer">{t("Claude Code setup", "Cách cài Claude Code")}</a>
              </p>
              <CopyCommand command="claude auth login" label={t("sign in to Claude Code", "đăng nhập Claude Code")} />
            </>
          )}
        </li>
        <li>
          <strong>{t("Check Lemo-Opuscar", "Kiểm tra Lemo-Opuscar")}</strong>
          {studio?.lemoInstalled ? (
            <p className="muted">{t("The companion found the Lemo skill, guides and styles.", "Trình đồng hành đã tìm thấy kỹ năng Lemo, hướng dẫn và phong cách.")}</p>
          ) : (
            <>
              <p className="muted">{studio
                ? t("The companion could not find the complete Lemo library. Install the skill in your terminal, then open it once in Claude Code to set up the library.", "Trình đồng hành chưa tìm thấy thư viện Lemo hoàn chỉnh. Cài kỹ năng trong terminal rồi mở một lần trong Claude Code để thiết lập thư viện.")
                : t("If Lemo is new to you, install the skill in your terminal and open it once in Claude Code to set up the library.", "Nếu chưa có Lemo, hãy cài kỹ năng trong terminal rồi mở một lần trong Claude Code để thiết lập thư viện.")}</p>
              <CopyCommand command="claude plugin marketplace add lemomo-ai/lemo-opuscar" label={t("add the Lemo marketplace", "thêm kho Lemo")} />
              <CopyCommand command="claude plugin install lemo-opuscar@lemolab" label={t("install the Lemo skill", "cài kỹ năng Lemo")} />
              <CopyCommand command="/lemo-opuscar:lemo-opuscar" label={t("open the Lemo skill inside Claude Code", "mở kỹ năng Lemo trong Claude Code")} />
            </>
          )}
        </li>
        <li>
          <strong>{t("Enable film making", "Bật dựng phim")}</strong>
          {claudeEnabled ? (
            <p className="muted">{t("Claude rendering is enabled. Create or open a film to start planning.", "Đã bật dựng phim bằng Claude. Tạo hoặc mở phim để bắt đầu lập kế hoạch.")}</p>
          ) : (
            <>
              <p className="muted">{t("From the Draw Your Life folder, stop the current companion if it is running, then use this command. Reconnect with the new code.", "Từ thư mục Draw Your Life, dừng trình đồng hành hiện tại nếu đang chạy, rồi dùng lệnh này. Kết nối lại bằng mã mới.")}</p>
              <CopyCommand command={commands.startStudio} label={t("start the Claude Studio companion", "chạy trình đồng hành studio Claude")} />
              <p className="muted">{t("If your Lemo library is in a different folder, use that path for --studio-lib.", "Nếu thư viện Lemo nằm ở thư mục khác, hãy dùng đường dẫn đó cho --studio-lib.")}</p>
            </>
          )}
        </li>
      </ol>}
      <details>
        <summary>{codexEnabled ? t("Codex rendering is enabled", "Đã bật dựng phim bằng Codex") : t("Set up Codex production", "Thiết lập dựng phim bằng Codex")}</summary>
        {liveCodexRender && !codexEnabled
          ? <p>{t("Open an episode in production and click Enable Codex at the top.", "Mở một tập trong phần sản xuất rồi bấm Bật Codex ở đầu trang.")}</p>
          : <CodexProductionOptions commands={commands} renderEnabled={codexEnabled} planningEnabled={providers.includes("codex")} libraryInstalled={studio?.lemoInstalled === true} />}
      </details>
    </section>
  );
}

export function SetupSteps({ folders, onFolders }: { readonly folders: Folders; readonly onFolders: (f: Folders) => void }) {
  const { t } = useUi();
  const id = useId();
  const c = setupCommands(folders, typeof window === "undefined" ? "" : window.location.origin);
  return (
    <div className="setup-steps">
      <CopyCommand command={`pnpm studio ${shellPath(folders.film.trim() || DEFAULT_FOLDERS.film)}`} label={t("start the studio and companion", "chạy studio và trình đồng hành")} />
      <p className="muted">{t("Run this from the project folder. Open the printed address and paste the connection code.", "Chạy lệnh từ thư mục dự án. Mở địa chỉ được in và dán mã kết nối.")}</p>
      <details className="setup-first">
        <summary>{t("Other ways to start: storage only, or chat with Codex", "Cách chạy khác: chỉ lưu phim, hoặc trò chuyện với Codex")}</summary>
        <ol>
          <li><CopyCommand command={c.init} label={t("make the film folder once", "tạo thư mục phim lần đầu")} /></li>
          <li>
            {t("Storage only: saved shot plans still preview and export to MP4 without AI.", "Chỉ lưu phim: vẫn có thể xem trước và xuất MP4 từ kế hoạch cảnh quay đã lưu mà không cần AI.")}
            <CopyCommand command={c.startStorage} label={t("start the companion without chat", "chạy trình đồng hành không trò chuyện")} />
          </li>
          <li>
            {t("Chat with Codex. It needs its own sign-in folder: its private runtime and login, not film content; keep it separate. Make it once, sign in yourself in your terminal, then start with it:", "Trò chuyện với Codex. Codex cần thư mục đăng nhập riêng: dữ liệu chạy và đăng nhập riêng của nó, không phải nội dung phim; hãy để riêng. Tạo một lần, tự đăng nhập trong terminal của bạn, rồi chạy kèm thư mục đó:")}
            <CopyCommand command={c.prepare} label={t("make the Codex sign-in folder", "tạo thư mục đăng nhập Codex")} />
            <CopyCommand command={c.login} label={t("sign in to Codex", "đăng nhập Codex")} />
            <CopyCommand command={c.startCodex} label={t("start the companion with Codex", "chạy trình đồng hành với Codex")} />
          </li>
        </ol>
      </details>
      <details className="setup-advanced">
        <summary>{t("Use other folders", "Dùng thư mục khác")}</summary>
        <p className="muted">{t("Only changes the commands above. These folder names stay on this page and are forgotten on reload.", "Chỉ đổi các lệnh ở trên. Tên thư mục chỉ ở trên trang này và bị quên khi tải lại.")}</p>
        <div className="field">
          <label htmlFor={`${id}-film`}>{t("Film folder", "Thư mục phim")}</label>
          <input id={`${id}-film`} type="text" value={folders.film} placeholder={DEFAULT_FOLDERS.film} autoComplete="off" spellCheck={false} onChange={(e) => onFolders({ ...folders, film: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-signin`}>{t("Codex sign-in folder", "Thư mục đăng nhập Codex")}</label>
          <input id={`${id}-signin`} type="text" value={folders.signIn} placeholder={DEFAULT_FOLDERS.signIn} autoComplete="off" spellCheck={false} onChange={(e) => onFolders({ ...folders, signIn: e.target.value })} />
        </div>
      </details>
    </div>
  );
}
