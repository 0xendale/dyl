# Draw Your Life

Draw Your Life is a local film studio. Organize a project into episodes, write scripts and shot plans, preview animation, and export video. The browser talks to a companion on the same computer, and the companion saves films in a folder you choose. There is no hosted SaaS or cloud workspace.

> **Pre-release.** The original Draw Your Life software is available under the [MIT License](LICENSE) and provided as is, without warranty. [Third-party components](docs/ENGINE_NOTICES.md) and [showcase media](docs/preview/README.md) retain their own terms.

[Try the offline quickstart](#quickstart)

## Film showcase

Stills from two finished shorts rendered with Lemo-Opuscar. Both films are 1080p with music and sound effects. The [showcase prerelease](https://github.com/0xendale/dyl/releases/tag/showcase-v1) has both full films.

### Windless

**32 seconds · Paper Pop-up Book**

![A rising kite above a red-hatted child in a green pop-up meadow](docs/preview/windless.jpg)

A paper kid tries to fly a kite on a windless page. A pull-tab brings the first gust, and the whole book gets in on the joke. [Download Windless (MP4)](https://github.com/0xendale/dyl/releases/download/showcase-v1/windless.mp4) · [Production credits](docs/preview/README.md#windless)

### The Open Door

**48 seconds · Watercolor Brush**

![A visitor in a blue coat stands at an open door as amber light spills across a watercolor street](docs/preview/the-open-door-watercolor.jpg)

A visitor hesitates outside a lit door on a rainy night. When it opens, a wash of warm color changes the street. [Download The Open Door (MP4)](https://github.com/0xendale/dyl/releases/download/showcase-v1/the-open-door.mp4) · [Production and piano credits](docs/preview/README.md#the-open-door)

## Quickstart

Use Node 22 and the pinned pnpm version from [package.json](package.json). Enable Corepack if your Node installation includes it, or install pnpm separately.

```sh
pnpm install --frozen-lockfile
pnpm studio --offline
```

Open the printed loopback URL and paste the connection code shown in your terminal. The default workspace is `~/dyl-films`. Pass a different folder with `pnpm studio --offline /path/to/films`; the launcher creates it on first use. Keep the workspace outside the repository. Stop the web app and companion with Ctrl+C. Set `DYL_STUDIO_WEB_PORT` and `DYL_STUDIO_COMPANION_PORT` to distinct free ports if needed.

Offline mode skips provider discovery and render-engine setup. Create a film, add an episode, open **Shot plan**, and paste the [12-second paper lantern sample](docs/examples/paper-lantern.shots.md) under **Write a shot plan**. On first use, acknowledge the shot-plan format upgrade. Select **Save shot plan**, choose the saved revision, select **Use this revision for this film**, then open **Preview & export video**. The native browser preview works without a provider. MP4 export requires a browser with a compatible WebCodecs encoder.

### Offline preview

![Draw Your Life’s native animation preview showing a traveler beside a moonlit window, with captions, playback controls, and a three-shot timeline](docs/preview/paper-lantern.png)

The screenshot shows the running DYL browser UI and its native procedural canvas. The scene comes from the [included sample shot plan](docs/examples/paper-lantern.shots.md). It uses fictional material written for this example. See [how to reproduce the preview](docs/preview/README.md#paper-lantern).

## Drafting and rendering

| Path | Requirements |
|---|---|
| Native browser preview and MP4 | An adopted shot plan or scene timeline. For export, use a compatible WebCodecs browser. |
| Lemo-Opuscar via Claude Code | Start with `pnpm studio` and open **Studio setup**. Install the [Lemo library and render tools](https://github.com/lemomo-ai/lemo-opuscar/blob/439b98af08b04400f8fd8a8dd19cd773c0c96532/README.md#install) separately, and sign in to the [Claude Code CLI](https://code.claude.com/docs/en/quickstart). |
| Lemo-Opuscar via Codex | Install the same library and its render dependencies, sign in to the [Codex CLI](https://github.com/openai/codex#quickstart), and select Codex. Optional Codex drafting uses its own prepared home. |
| Kaomei B1 | Opt in with a verified local runtime on macOS arm64. Supply local art, WAV files, and a production manifest. B1 requires English, 9:16, 10–60 seconds, and explicit visual approval before final rendering. See the [B1 pilot guide](docs/KAOMEI_B1.md). |

**Draft script & shot plan** is optional. Use it to review a proposed script, shot plan, and styles, or write your own. Kaomei B2–B9 are planning references. B1 also acts as a planning reference when its runtime is unavailable. A mixed-style plan can be saved and reopened. Render preview requires a supported single style, format, and engine. An unavailable selection stays blocked.

Thanks to [Lemomo (LemoLab)](https://github.com/lemomo-ai/lemo-opuscar) for Lemo-Opuscar and its watercolor stroke model, and the [Stickman Video Director contributors](https://github.com/kaomei/stickman-video-director) for the optional B1 runtime and style references. [Engine notices](docs/ENGINE_NOTICES.md) lists the reviewed revisions and which code, metadata, and runtimes are included.

DYL stores publishing-kit text locally. Use [Publishing and trends](docs/PUBLISHING_AND_TRENDS.md) for optional lookups and manual publishing guidance. The web app and companion are documented in [Architecture](docs/ARCHITECTURE.md) and [Film projects](docs/FILM_PROJECTS.md).

## Development

```sh
pnpm check
pnpm --filter web build
```

See [AGENTS.md](AGENTS.md) for contribution rules and optional pre-commit setup. CI scans the whole index on the first push and scans changed blobs on subsequent pushes and pull requests. [Third-party notices](apps/web/public/third-party-notices.txt) and the [vendored p5.brush license](apps/web/src/vendor/p5.brush/LICENSE.md) apply to their respective components.
