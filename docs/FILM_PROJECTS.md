# Film working directories

A film working directory is a folder on disk where a coding agent (Codex or Claude Code) works on one film with the
shared Draw Your Life film skills. This is a foundation: it creates and checks the folders. It does not chat, render,
import into the web app, or keep a shared material catalog.

## Commands

```bash
pnpm film init <new-folder>                      # a new workspace; the folder must not exist yet
pnpm film create <workspace> --title "…" [--brief-file brief.txt]
pnpm film create <workspace> --title-file title.txt --brief-file brief.txt
pnpm film inspect <workspace> [--json]           # read-only check; exit 0 valid, 1 problems
```

Exit codes: `0` done or valid, `1` refused or not valid, `2` wrong usage. The title is kept exactly as given; with
`--title-file` that includes every line ending and a byte-order mark, and a file that is not valid UTF-8 is refused.
The brief's bytes are copied unchanged.

## Layout (workspace format 1, film format 1)

```
<workspace>/
  dyl-workspace.json                 workspace manifest: id, pinned skill pack name/version/path, file hashes
  skill-packs/dyl-film-skills@1.1.0/ immutable copy of resources/film-skills/dyl-film-skills/1.1.0 (files read-only)
  films/<generated-uuid>/
    dyl-film.json                    film manifest written at creation: id, exact title, pack, brief hash, fixed paths
    dyl-episode.json                 optional film grouping metadata with a parent film ID or null for a film overview
    dyl-episode-plan.md              optional saved production plan for an episode
    brief.md                         the brief as given (working data; agents may edit it)
    AGENTS.md, CLAUDE.md             short instructions; CLAUDE.md imports AGENTS.md
    .agents/skills/<skill>  → link into the shared pack (Codex)
    .claude/skills/<skill>  → link into the shared pack (Claude Code)
    shots/, output/                  working folders for plans, render inputs and candidate files
```

These are new formats of their own. They are not the browser's episode records and not the scene schema.
`materials` in a film manifest is always an empty list in format 1; shared materials are not implemented here.

The companion groups episodes by parent ID. A pre-existing film serves as its own first episode. The plan editor
saves against the revision it last read, so it can surface conflicting edits before replacing the saved plan.

Folder names are generated ids, never derived from titles. Folders are created `0700`, manifests `0600` and pack
files `0400` where the filesystem supports modes. Each film's skill links are relative and point only at the
workspace's own pack, so two films share one pack version. Skills are plain instructions: they grant no file,
network or install rights, and say so.

## Skills (dyl-film-skills 1.1.0)

- `dyl-shot-plan`: turns a brief into `shots/plan.md` with timing, action, framing, continuity, sound and
  unresolved questions.
- `dyl-createvideo-handoff`: records which renderer is actually available, prepares its input from the plan, and
  checks a candidate file. It provides no renderer.
- `dyl-attribute-graph` (new in 1.1.0): writes `shots/attributes.md`, each shot's setting, mood, pose, props and
  sound in the values the web preview can draw, stated or inferred, and the pipeline step each feeds. It does not
  change the plan.
- `dyl-animation-choreography` (new in 1.1.0): adds a `Choreography:` (Vietnamese `Biên đạo:`) line per shot to
  `shots/plan.md` with the seconds of its anticipation, action, contact and settle beats and one gesture. The web
  preview reads that line to time and gesture the drawn characters; plans without it are drawn as before.

Each pack version is its own folder under `resources/film-skills/dyl-film-skills/` and is never edited once
released: `init` copies the newest (1.1.0, whose first two skills are byte-identical to 1.0.0), and an existing
workspace keeps the version it was created with. A 1.0.0 workspace stays valid, and films created in it link and
list only its two skills. There is no migration between pack versions.

## What `inspect` checks

Without changing anything or running anything. The workspace path you give is used as given, including any links
among its parent folders; the workspace folder itself must not be a link. Inside it, nothing is followed: before a
file is read or a folder listed, every folder on the way from the workspace root is checked to be a real folder, and
anything reached through a link is reported instead of read. Link targets are only compared as text.

- both manifests: exact fields, supported format and version, UUID ids, film folder name equal to its id, the
  film's pack equal to the workspace's, fixed relative paths that stay inside their root;
- the pack: every listed file is a regular file with its recorded sha256, and nothing unlisted is present;
- each film: required files and folders have the right type, and each skill link's target is exactly the expected
  relative path into the pack (a link elsewhere, an absolute link, or a real folder in its place is a problem).

An edited `brief.md` or files in `shots/` and `output/` are working data and are not problems. A folder left by an
interrupted `create` (`films/.dyl-staging-…`) is reported and left in place; inspection never deletes anything.

## Failure behaviour and limits

`init` refuses any existing path, including an empty folder. `create` checks the workspace and the text first and
writes nothing when either is invalid. New folders are built under an owned staging name next to their final place
and published with one rename; a failure removes only that staging folder, so no half-made film appears and
existing films and the pack are untouched.

This relies on a rename within one filesystem. It does not protect against another program, running as the same
user, changing the folder at the same moment, and it makes no guarantee across a power loss. Symbolic links must be
supported by the filesystem; on one that does not support them `create` fails and publishes nothing.

## Using a workspace from the web app (film companion)

The web app opens at this workspace (`/`, also `/workspace/local`). It lists, opens and creates the films of one workspace through the film companion, a
small service you start on the same computer:

```bash
pnpm film:companion <workspace> [--port 47617] [--origin http://localhost:3000]...
```

- It serves only the workspace named on its command line, and only if `inspect` finds it valid; it never creates a
  workspace, adopts a folder, accepts a path from the browser, scans folders or runs commands.
- It listens on `127.0.0.1` only. Requests must name that address and port in their Host header and come from an
  allowed `--origin` (by default `http://localhost:3000` and `http://127.0.0.1:3000`); an origin must be a loopback
  web origin.
- It prints a connection code once, in its own terminal, and makes a new one each time it starts. The app sends it in
  the `Authorization` header and keeps it only in the page's memory: disconnecting or reloading forgets it.
- `GET /v1/film-companion` only identifies the service (no content, no code). With the code: `GET /v1/workspace`
  (id, skill pack, films' ids and titles), `GET /v1/films/<id>` (title and brief), `POST /v1/films` with exactly
  `{"title": "…", "brief": "…"}` (UTF-8 JSON, at most 256 KiB). Every request checks the workspace again; an invalid
  one is reported as such, never as an empty list. Errors name a category, never story text, paths or the code.
- Creating uses the same staging and checks as `pnpm film create`; existing films and briefs are never changed.
  If the app loses the answer to a create, it says the film may have been created and offers Refresh; it never
  retries by itself.
- A browser text box turns CRLF line breaks into LF, so a brief typed or pasted in the app is stored with LF line
  breaks; `pnpm film create --brief-file` keeps a file's bytes exactly.

This protects the films from web pages, not from software already running as the same user: such a program could
claim an allowed origin and read the code from the companion's terminal. No agent or renderer is connected unless video jobs are turned on (below); film chat
(below) is off unless the companion finds a signed-in `agy` or `claude`, or is started with `--codex-home`.

## Film chat with Codex (text only)

```bash
pnpm film:companion <workspace> --codex-home <home> [--port …] [--origin …]
```

With a home prepared and signed in as described below, an opened film in `/workspace/local` gets a chat with the
installed Codex. It is a text conversation: nothing is imported, written to the film or rendered.

- **What is shared.** Codex gets fixed instructions and, per turn, the text the app previews: the first accepted turn
  carries the film's brief exactly as stored when the chat started (and, only if chosen before starting, the film's
  selected script revision; see [SCRIPT_MATERIALS.md](SCRIPT_MATERIALS.md)), the requested reply language and the message;
  later turns carry the language and the message. Send is only possible for the exact preview on screen; the
  companion rebuilds the text and refuses anything that differs (`context-changed`) or a brief that changed on disk
  since the chat started (`brief-changed`: start a new chat). The reply language (English or Vietnamese) is chosen
  in the chat, defaults to English and does not follow the page language.
- **How Codex runs.** Each chat starts its own `codex app-server` on stdio, with the film-chat home, the per-process
  permission profile and the cleaned environment of `film:codex-home`, in the film folder. Before anything is sent,
  the chat checks the loaded configuration, runs the full preflight and requires a ChatGPT sign-in (only the account
  type is read). It starts one new ephemeral thread; it never lists, reads or resumes other sessions, and the
  browser cannot choose a thread, folder, command or model. If Codex asks for anything (an approval, a tool call,
  input, credentials) or starts any item that is not text, the request is refused and the chat is stopped
  (`unsupported-profile`). Command execution is not offered.
- **Lifecycle.** One chat at a time per companion: starting another (for any film) ends the previous one. Opening
  another film or End chat ends it; after Disconnect or leaving the page nothing more is sent, and the companion ends
  an unused chat after 30 minutes. Chats live only in the companion's memory: restarting it or reloading the page
  loses them. Codex may still keep its own runtime files in the home.
- **Stopping and outcomes.** Stop asks Codex to interrupt; the turn shows as stopped only when Codex confirms. If no
  confirmation comes within 15 seconds, or Codex exits, stops answering or sends an oversized line, the outcome is
  shown as unknown and the chat ends. Problems are named: `missing-runtime`, `sign-in-needed`, `limit`,
  `unsupported-profile`, `failed`, `unknown`. Codex's own error output is never shown.
- **Limits.** Messages up to 8000 characters, 20 turns per chat, 64000 characters per reply (a longer reply is
  stopped and marked failed, keeping what arrived), 5 minutes per turn (then it is stopped).
- **Routes** (same Host, Origin, code and body rules as above): `GET /v1/film-companion` adds
  `{"chat": true|false, "execution": false, "providers": [...], "defaultProvider": ...}` (plus the `materials`, `scriptContext`, `shotPlans`, `shotPlanStore`, `manualShotPlans`, `scriptTask` flags); `POST /v1/films/<id>/chats` `{}` or `{"provider"}` (see below); `GET /v1/chats/<chat>`;
  `POST /v1/chats/<chat>/preview` `{"message", "responseLanguage"}`; `POST /v1/chats/<chat>/turns`
  `{"contextId", "message", "responseLanguage"}`; `POST /v1/chats/<chat>/stop` `{}`; `POST /v1/chats/<chat>/close`
  `{}`. The app reads a running chat about every 0.7 seconds.

### Other providers: Antigravity and Claude Code

```bash
pnpm film:companion <workspace> [--agy-bin <bin>] [--claude-bin <bin>] [--codex-home <home>] [--no-auto-providers]
```

At start the companion looks, without any inference, for Antigravity (`agy --version` ≥ 1.1.15 and `agy models`) and
a signed-in Claude Code (`claude auth status`; only `loggedIn` is read, the account's email and organization are never
kept, logged or returned). Active providers, in this order of preference: `antigravity`, `claude`, then `codex` when
`--codex-home` is given. The first one is the default; `POST /v1/films/<id>/chats` may name another active one
(`{"provider": "claude"}`, combinable with `includeScript`); any other value is refused (`invalid-chat-provider`).
`--no-auto-providers` skips the detection.

Each turn of these two runs its own process (its own process group, stopped with the chat) in a fresh `0700` folder
under the system temp folder, removed when the chat ends; its error output is never shown. Same previews, limits and
lifecycle as above; Stop ends the turn's process and shows the turn as stopped.

- **Antigravity** (`agy --input-format stream-json --output-format stream-json`): the fixed instructions lead the first
  turn; later turns continue the same `agy` conversation (`--conversation`), which `agy` keeps in its own store.
  Permission review stays on (no `--dangerously-skip-permissions`); any step that is not the user's input, thinking or
  a text answer (or the system message of a resumed conversation; a tool, a subagent, a permission request) stops the chat (`unsupported-profile`).
- **Claude Code** (`claude -p … --tools "" --strict-mcp-config --disable-slash-commands --no-session-persistence`, the
  fixed instructions as its system prompt): no tools, no MCP servers, no transcript kept. Because no session is kept,
  every turn resends the brief (and opted-in script) and the earlier completed turns, all shown in the preview. A
  tool block or tool result stops the chat (`unsupported-profile`). User settings are loaded (`--setting-sources user`).

Limits of the guarantee: the restrictions are the ones the preflight checks (see below); they are not an allow list,
external network is not tested, and a model-started tool is refused by the chat rather than proven harmless by the
sandbox. Signing in does not prove any usage entitlement.

### Story ideas (the `story-ideas` task)

Below an opened film's brief, **Story ideas** asks the agent for original short-film ideas: the owner types what the
film is about, and the turn is sent with `"task": "story-ideas"` (task id `story-ideas@1`, `STORY_IDEAS_TASK` in
`scripts/lib/codex-chat.mjs`; Claude Code also gets `STORY_IDEAS_INSTRUCTIONS` as its system prompt). It needs no
selected script. Like any turn it is previewed in full and sent only on Send; it starts its own chat about that film
(brief shared), so it ends any other chat. The answer is exactly one ```` ```dyl-story-ideas ```` block holding
`{"ideas": [{"title", "logline", "hook", "tries": [3], "twist", "ending", "score": 1-5}]}` with 6 to 8 ideas that follow
a short-animation playbook (a hook in the first 3 seconds, a character who wants something, three escalating tries, a
success, a beat of silence, a surprise failure, a cute recovery, an ending that loops to the opening) and use no
existing characters, brands or films. The browser reads the block (`apps/web/src/lib/story-ideas.ts`: at most 8 ideas,
bounded lengths, incomplete ideas and anything outside the block ignored) and shows one card per idea. **Use as a new
film** creates a film with the idea's title and a brief written from it (`POST /v1/films`; the brief is fixed from then
on); **More like this** prepares a follow-up turn in the same chat, previewed like the first. Nothing else is saved. An
older companion refuses the task (`bad-request`).

## Script materials

A completed chat reply can be imported, on explicit request after a preview, as a reusable script material in
`<workspace>/script-materials/`; a film then uses one pinned revision, and two films can use the same one. The
format-1 manifests are not changed. See [SCRIPT_MATERIALS.md](SCRIPT_MATERIALS.md). A chat that shares the
selected script can be asked to plan shots, and such a reply can be kept as a shot plan: [SHOT_PLANS.md](SHOT_PLANS.md).

## Film resources

Approved rig resources and scenes, and the scene each shot uses, are kept in `<workspace>/film-resources/` after an
explicit preview and approval; the format-1 manifests are not changed. See [FILM_RESOURCES.md](FILM_RESOURCES.md).

## Film checks for agents (`dyl-film`)

```bash
pnpm film:check check <timeline.json | plan.md> [--fps 30] [--size 1080x1920]
pnpm film:check video <film.mp4> [--sheet contact.jpg]
```

One tool for every agent (Claude Code, Codex, OpenCode) and for people. It prints a JSON report and exits 0 when the
work passes, 1 when it has problems and 2 on a usage error. `scripts/dyl-film.mjs` uses Node built-ins and the repo's
own timeline code.

- `check` applies the studio's own rules to a scene timeline: the schema, references to registered art, motion, the
  measured quality (foot slide, contact, cut jumps, jerk, cadence, screen direction) against `METRIC_LIMITS`, and
  staging advice. `repair` holds the request to act on. Use either a bare JSON timeline or a plan with one
  `dyl-film-timeline` block.
- `video` decodes every frame with ffprobe, and reports size, frame rate, length, the audio codec, integrated loudness
  and black stretches. It warns about black longer than 1.5 s and loudness far from -14 LUFS. `--sheet` writes a 4x3
  contact sheet. ffmpeg and ffprobe must be on `PATH`.

The "Painted motion (limited animation)" style (`painted-motion`, Codex only, with image generation) makes a finished
film with no video credits, in the look of a hand-painted motion comic. Codex paints the character and set sheets, then
layers for each shot: a plate, character cut-outs, and eye and mouth variants that change only the face. Its own code
then moves them: camera moves, parallax, breathing, blinks, weather and light, and mouths switched on the loudness of
the voice. Lips open and close; they are not true lip sync.

It directs the film as limited animation and as a social episode. It first writes `paint/adaptation.md`:
- a style bible;
- a beat sheet with a hook in the first two seconds;
- hard actions rewritten into ones that are easy to animate;
- an ending that loops back to the start.

The steps are a default, not a checklist. Before finishing, the job watches its cut and remakes its three weakest
moments. It also leaves a publishing kit in `social/`:
- `captions.srt`;
- `captioned.mp4`, with captions burned in inside the platforms' safe area;
- `cover.jpg`, a copy of the finished poster.

The job leaves `post.md` and `poster.jpg` beside `final.mp4`. See the [publishing and cover brief](PUBLISHING_AND_TRENDS.md).

For a series, make the films episodes of one collection. The first episode's job leaves the recurring characters and
places as cast candidates, each with `design.md`, its painted `sheet.jpg` and `code/look.json`. Approve them, and later
episodes paint from those sheets instead of redesigning them.

The job reads a craft sheet, `scripts/lib/painted-craft.md`. Its numbers for story, camera, acting, cuts, captions and
sound were measured from short-video work and agent video tools. If `whisper-cli` is installed (`brew install
whisper-cpp`) and a model is at `~/.dyl/models/ggml-base.bin`, the job transcribes its own voice lines on the CPU. The
word times drive word-highlighted captions and mouth timing, and confirm each line was spoken as written. The `video`
check also reports the true peak and warns above −1 dBTP.

The `video` check also reports the cut rhythm: the number of shots, the median and longest shot, and the cut times.
Only hard cuts are detected. To learn from shorts you admire, download them by hand for private analysis (for example
`yt-dlp -f "bv*[height<=1920]+ba" <url>`, respecting each platform's terms; never reuse their footage). Then run
`pnpm film:check video <file>` and compare their rhythm and loudness with yours. Put any numbers worth keeping into the
craft sheet. Video jobs never download anything.

The "Restoration timelapse" style (`satisfying-restoration`, Codex only) makes cleaning and restoration films of about
a minute that read as footage: a pool, a yard, a room or an old vehicle. Two thirds of the film is a locked-off
timelapse wide built from 24–40 aligned states, generated as successive edits. Between states the work advances in
irregular patches, clutter moves, wet patches dry, the light changes with the hour, and the worker passes as a blur.
Handheld close-ups show the tool revealing a clean surface behind an irregular edge. A camera finish adds per-frame
noise, exposure flicker, lens softness and motion blur, and the job reviews the cut as a sceptical viewer. Sound is
made in code: ambience, the tools, and a soft track under the timelapse. There is no voice. The post text reminds the
owner to switch on each platform's AI-generated content label, which TikTok, YouTube and Instagram require for
realistic generated video.

For Painted Motion narration, the agent queues local speech with
`node scripts/dyl-voice.mjs say <voice> <folder/file.wav> <text>`. The companion uses an installed
macOS voice and passes the text on standard input. Audio stays in the job folder.

Lemo-Opuscar jobs run `video` on their `final.mp4` before they finish. The job host also checks with ffprobe, when it
is installed, that a finished video has a video stream and a length. Otherwise it fails the job as `bad-video`.

## Benchmarks (`film-bench`)

```bash
pnpm film:bench run <A|B|C|D|E> --lib <lemo-opuscar> --out <dir> [--engine claude|codex] [--effort high] [--runs 3]
pnpm film:bench blind <dir>
pnpm film:bench report <dir>
```

These are the v0.2.0 benchmarks: A atmosphere, B emotional acting, C physical action, D continuity across two
episodes, and E the same beat in four looks. `scripts/film-bench.mjs` runs them with the studio's own sandboxed
Lemo-Opuscar runner. **Each run is a real video job and uses agent quota.**

- `run` writes one folder per job, holding the film, `contact.jpg` and `result.json`. `result.json` records the outcome,
  wall time, the `dyl-film video` report (the technical gate) and the cast the job left. For D, episode 2's folder gets
  episode 1's cast first, the same way approved cast is staged in the studio. `--effort` sets Codex reasoning effort
  for that runner only.
- `blind` copies every finished film to `blind/<random>.mp4` and writes `blind/scores.csv`. Fill in one row per film
  with 1–5 for each criterion: design, acting, mechanics, composition, lighting, style, continuity, sound.
  `blind/key.json` maps the names back; don't open it until scoring is done.
- `report` reads the filled sheet and gives each benchmark and engine its film count, mean score out of 100, gate
  passes and mean time. The criteria carry the report's weights (95 points), and passing the gate adds the last 5.
  A film that failed the gate scores 0. Rows that are not fully scored are left out.

## Cast

A film's cast holds the characters and sets that a video job designed. Once the owner approves them, later episodes
reuse them instead of redrawing them. Episodes share their parent film's cast. `scripts/lib/film-cast.mjs`

- **Candidates.** A Lemo-Opuscar job leaves its main characters and sets (at most 6) in its folder as
  `cast/<key>/`, each holding exactly `design.md`, `sheet.jpg` (a model sheet rendered from the code) and `code/`
  (`.js`, `.mjs` or `.json` files only). A folder with anything else, a link, a sheet that is not a JPEG, or more than
  512 KB of code is not offered. A finished job lists its candidates in `castCandidates`. **Cast this job designed**
  shows their sheets.
- **Approving** (**Keep in film cast**) copies a candidate, exactly as it is, to
  `films/<film>/output/cast/<key>/<n>/`, published by one rename and never edited. `cast.json` there records each
  file's SHA-256 and where it came from (episode, job, engine, style). Content that is the same as the latest revision
  is not a new revision.
- **Reusing.** **Film cast** in the render form selects approved members, all of them at their latest revision by
  default. The brief lists each one with its revision and hash. The job folder gets a copy under `cast/<key>/`, and the
  agent is told to build those characters and sets from that code. A revision whose files no longer match their hashes
  is refused (`cast-unavailable`). If the job changes a member, approving it again makes the next revision.
- **Routes:** `GET /v1/films/<id>/cast`, `GET /v1/films/<id>/cast/<key>/<n>/sheet`,
  `GET /v1/films/<id>/jobs/<job>/cast/<key>/sheet`, and `POST /v1/films/<id>/jobs/<job>/cast/<key>/approve` (body `{}`).

## Video jobs (engines)

```bash
pnpm film:companion <workspace> [--studio-lib <lemo-opuscar folder>] [--studio-codex-bin <bin>] [--kaomei-b1 <verified-runtime-folder>]
```

A video job sends a film's brief to an engine to produce an MP4. Enable engines on the
companion's command line. The job host lives in `scripts/lib/film-jobs.mjs`.

In the local workspace, **Film Studio setup** shows the Lemo library and rendering options.
**Set up film production** offers copyable commands before connecting. **New film** saves a shared
concept. **New episode** gives each episode its own brief, plan and render history. Existing films appear as their
first episode, with their original files and IDs. **Film history** shows poster cards. A film uses the first available
render poster when browsing its episodes from newest to oldest, or a studio cover when none is available. Open the film
to see its concept and widescreen episode grid. Use the pencil action to rename a film or episode.
The episode overview shows its brief, saved production plan, rendered styles, and the input summary for the latest
finished render when available. **Edit production** returns to the guided workflow. Select **Claude Code** or **Codex**
at the top of production. A companion started with the Lemo library offers **Enable Codex** when its Codex runner
is off. This checks the local CLI sign-in and adds the renderer to the running companion. Switching keeps the current script, plan
and selected references and requires a fresh render preview. New episodes start at
**Plan**, followed by **Style & materials** and **Review & render**. **Save plan** persists the episode's production plan.
Chat uses the selected runner's provider when its chat setup is available. It starts when requested and previews the exact message before sending. Use its reply as a script or production
plan, copy a previously selected script or shot plan into production, or enter the text yourself. Each field accepts up
to 12,000 characters. A render can also use the episode brief alone.

Both Lemo runners accept up to four approved character, setting, or prop revisions as references. The final job preview
shows the brief, attached script, production plan, settings, and exact JSON attachments. The companion checks the
selected hashes again before writing the job-local reference files. Select **Render with Claude** or **Render with Codex** to start.
The standard episode preset defaults to 60 seconds at 16:9. The Shorts preset starts at 30 seconds at 9:16. Review the finished film for fidelity to its script and references.

Drafts can propose a main style and a timed style override with a reason and shared continuity. Save the plan to keep style selections. A single compatible style carries into Review. Mixed plans and planning-only styles can be saved, with rendering blocked until a supported single style and format are selected.

- **Engines.**
  - `lemo-opuscar` (`--studio-lib`): the companion runs the operator's signed-in Claude Code
    (`claude -p …` in Claude Code's sandbox; see **What runs**) on the Lemo-Opuscar style library the
    operator installed themselves. Its styles are read from that library's `styles/*/style.json`; none of the
    library is bundled with Draw Your Life (its guides are licensed for non-commercial use).
    The app shows the styles as a gallery: name, group, one line, what each suits, a link to its demo film on the
    library's public gallery, and a poster. These images come from the installed style library, independent of
    completed jobs. When posters are missing, **Download missing style previews** shows a command that fetches
    just the pictures and keeps them in the library's sparse checkout across Lemo setup runs.
  - `lemo-opuscar-codex` (`--studio-lib <folder> --studio-codex-bin codex`): the same style gallery through the
    operator's signed-in Codex CLI. Add `--codex-home <prepared-home>` to enable text planning in the scoped film-chat
    home. Without it, paste or import the script and plan in production. Use `--no-auto-providers` with the Codex
    flags to skip discovery of Claude and Antigravity. The companion asks Codex to read the installed library's skill
    by path. Have the library's render dependencies ready before enabling this runner.
    This runner is experimental. On macOS, the sandbox can block the library's loopback preview server and Chromium.
  - **Kaomei B1** is an opt-in local renderer with a separate verified runtime. See [the B1 pilot](KAOMEI_B1.md).
- **Historical jobs.** Existing Blender, CapCut and MoneyPrinterTurbo jobs remain in history. The app can read
  completed `final.mp4`, posters and saved publishing text through the normal history routes. Those jobs
  cannot be resumed or rerouted through another engine. Old handoff folders and shot packs stay on disk.
  The app does not inspect or regenerate them. Legacy cast sheets remain readable. Python cast code and cast
  from retired styles cannot be staged for a new job. A saved retired style must be changed explicitly before
  it can be used for a new preview.

- **What runs.**
  - **Lemo-Opuscar jobs run commands.** The Claude runner uses Claude Code's sandbox: commands may write only in the
    job folder and have no network. File tools are limited to the job folder (read and write) and the library (read
    only); web tools are off; reads of common credential folders (`~/.ssh`, `~/.aws`, keychains and others) are denied.
    User settings, hooks, MCP servers and slash commands are not loaded. Headless Chrome cannot start inside the macOS
    sandbox, so the library's browser tools (`core/render/{still,video,events,readcheck}.mjs`, by absolute path) run
    outside it. A page they render can still reach the network.
    The Codex runner uses `workspace-write` in the job folder and disallows approval prompts.
    Both runners get a reduced environment (path, home, locale, and the runtime's own sign-in variables) instead of
    the companion's. A job stops after 90 minutes. One job runs at a time per workspace, also across companions
    (`<workspace>/.video-job.lock`). The installed library and its tools are inputs to both runners. Use a trusted
    library.
  - The app shows where a job runs with the preview.
- **Lifecycle.**
  - The app previews the exact brief (`JOB.md`: title, brief, style, length, frame, language and the owner's notes)
    and starts only that preview. A changed brief or unavailable selected revision is refused at Start (`context-changed`).
  - Only one job runs at a time per companion (`job-running`).
  - Each job has its own folder, `films/<id>/output/jobs/<job>/`, with `job.json` (status and the last progress
    lines) and the engine's work.
  - An engine finishes by leaving `final.mp4` (and, if it can, `poster.jpg`) there. A job that reports success
    without a valid MP4 is recorded as failed (`no-video`).
  - Stop ends the engine (the agent's whole process group). A job that was running when the companion stopped
    reads as `interrupted`.
- **Routes** (same Host, Origin, code and body rules as above):
  - `GET /v1/engines` (engines with their styles);
  - `GET /v1/engines/<engine>/styles/<style>/poster` (a JPEG, only from the engine's own library);
  - `POST /v1/films/<id>/jobs/preview` with `{engine, style, seconds 10–180, aspect "16:9"|"9:16", language "en"|"vi", notes, inputs?}`;
  - `POST /v1/films/<id>/jobs` with `{contextId}`;
  - `GET /v1/films/<id>/jobs` and `GET /v1/films/<id>/jobs/<job>`;
  - `POST /v1/films/<id>/jobs/<job>/stop` with `{}`;
  - `GET /v1/films/<id>/jobs/<job>/video` and `GET /v1/films/<id>/jobs/<job>/poster`.

  `GET /v1/film-companion` adds `jobs` (the engine ids) and reports `execution: true` when either Lemo-Opuscar runner is on.

## Preparing a Codex home for film chat (setup only)

Film chat is not connected yet. These commands only prepare and check a separate Codex home for it; they never sign
in, read or copy credentials, send a model request, or change a film or an existing Codex home.

```bash
pnpm film:codex-home prepare <new-folder>        # creates the folder; refuses any existing path or link
pnpm film:codex-home login-command <home>        # prints the official sign-in command again
pnpm film:codex-home inspect <home>              # checks the folder, its marker and its configuration
pnpm film:codex-home preflight <home> <workspace> <film-id> [--json]
```

- `prepare` builds the home in a private staging folder next to it and publishes it with one rename (folder `0700`,
  files `0600`). It holds `config.toml` and `dyl-codex-home.json` (format, version, creation time, configuration
  SHA-256). The configuration forces ChatGPT sign-in, turns off web search, project instructions, history, memories,
  apps, plugins, agents, hooks and shell tools, and sets no MCP servers, provider, permissions or `sandbox_mode`.
- Sign in yourself with the printed command, `CODEX_HOME='<home>' codex login`. The path is single-quoted, so spaces,
  apostrophes and `$` are safe to paste.
- `preflight` refuses a home whose configuration differs by one byte, then starts `codex app-server` in the film
  folder with a sanitized environment (only `PATH`, locale, user and shell; `HOME` and `CODEX_HOME` point at the
  home; no API keys or provider overrides) and a permission profile given for that process only (`-c` options; the
  shared home is never rewritten). It checks the effective configuration, then runs synthetic canaries through
  Codex's own command execution: launching must work, and reading the film's brief (by digest) and the skill pack
  must return their exact content. Reading or writing outside, a `..` escape and a loopback network request must be
  refused. Each refused probe is first run without Codex and must work there; inside Codex a refusal counts only when
  it is the sandbox's (its "Operation not permitted" file error, or a connection the probe server never received).
  Any other failure, such as a missing program, is inconclusive, never a pass. A successful start alone never counts.
  Command output and Codex's own error output are checked in memory and never shown or kept. No model turn is
  requested and no sign-in is needed. The film is never written.
- Results: `ok`, or a category: `home-invalid`, `workspace-invalid`, `film-not-found`, `setup-failed` (the probe
  server could not start), `unsupported-config`, `policy-not-enforced` (a refused probe got through),
  `inconclusive`, `timeout`, `native-failed`.

Limits: the profile denies `/Users`, `/Volumes`, `/private`, `/tmp`, `/var`, `/Library`, `/Applications`, `/opt` and
`/usr/local` and reads back only the film and its skill pack. It is a deny list, not an allow list: other system
folders (for example `/System`, `/usr` and `/bin`) stay readable. External network,
tools a model starts during a real turn, and the signed-in account type are not checked yet.
