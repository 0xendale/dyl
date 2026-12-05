# Engine and media notices

These notices describe the public candidate's contents and optional local integrations. Draw Your Life's own project license remains undecided.

## Lemo-Opuscar

Lemo-Opuscar by Lemomo (LemoLab). Reviewed at commit `439b98af08b04400f8fd8a8dd19cd773c0c96532`. [Repository](https://github.com/lemomo-ai/lemo-opuscar) · [Install guide](https://github.com/lemomo-ai/lemo-opuscar/blob/439b98af08b04400f8fd8a8dd19cd773c0c96532/README.md#install) · [License](https://github.com/lemomo-ai/lemo-opuscar/blob/439b98af08b04400f8fd8a8dd19cd773c0c96532/LICENSE) · [REUSE scope and exceptions](https://github.com/lemomo-ai/lemo-opuscar/blob/439b98af08b04400f8fd8a8dd19cd773c0c96532/REUSE.toml)

- **Adapted code.** DYL's [watercolor renderer](../apps/web/src/lib/watercolor.ts) adapts the stroke model in [upstream watercolor engine.js](https://github.com/lemomo-ai/lemo-opuscar/blob/439b98af08b04400f8fd8a8dd19cd773c0c96532/styles/watercolor/demo/engine.js). The complete MIT notice is in the source and the [distributed web notices](../apps/web/public/third-party-notices.txt).
- **User-installed library.** DYL reads the installed style metadata and any locally available poster when an operator enables Lemo. The candidate ships no Lemo library checkout, runtime, style Markdown, image-generation prompts or demo media. Names and links refer to the user-installed catalog or upstream gallery.
- **Upstream license scopes.** Code and data covered by upstream's default rule are MIT. Docs and designated image-generation prompts are CC BY-NC 4.0, with the additional terms in the upstream license. Eligible upstream demo contributions are CC BY 4.0. Third-party footage, images, audio and other material retain their own terms. Upstream also excludes specified narration, the Clawd character, and third-party marks. Review the file-specific terms for anything taken from an upstream demo.

## Kaomei Stickman Video Director

The optional B1 adapter uses revision `c39778a8cb77a30fe83b57db23711d1ba4850ab8`. DYL includes its own adapter, local file hashes, style IDs and planning summaries. Upstream's code is MIT. The runtime checkout, executables, fonts, icons, demo clips and upstream planning files are separate. [Pinned source](https://github.com/kaomei/stickman-video-director/tree/c39778a8cb77a30fe83b57db23711d1ba4850ab8) · [Install and verification](KAOMEI_B1.md#prepare-a-local-runtime) · [MIT license](https://github.com/kaomei/stickman-video-director/blob/c39778a8cb77a30fe83b57db23711d1ba4850ab8/LICENSE)

The pinned [Caveat notice](https://github.com/kaomei/stickman-video-director/blob/c39778a8cb77a30fe83b57db23711d1ba4850ab8/skills/directing-stickman-videos/assets/fonts/OFL-Caveat.txt) names the Caveat Project Authors and SIL OFL 1.1. The [Lucide notice](https://github.com/kaomei/stickman-video-director/blob/c39778a8cb77a30fe83b57db23711d1ba4850ab8/skills/directing-stickman-videos/assets/b1/LUCIDE-LICENSE.txt) is ISC and credits Feather portions under MIT. The [B1 attribution record](https://github.com/kaomei/stickman-video-director/blob/c39778a8cb77a30fe83b57db23711d1ba4850ab8/skills/directing-stickman-videos/assets/b1/ATTRIBUTION.md) identifies provider voice samples, third-party marks and additional font terms. Keep these notices with a local runtime. Demo media and provider voices are outside the distribution and have their own terms.

## External Stickman and provider tools

The optional Claude-run Stickman style stages a verified subset of michxlai's repository from a path the operator supplies with `--studio-stickman`. DYL carries file hashes for `336608251fb16081b112e0742616baf46d0ca518`. The operator prepares the pinned checkout separately and provides the files expected by the adapter. DYL stages the MIT license with those files in a local job. [Pinned source](https://github.com/michxlai/stickman-skill/tree/336608251fb16081b112e0742616baf46d0ca518) · [MIT license](https://github.com/michxlai/stickman-skill/blob/336608251fb16081b112e0742616baf46d0ca518/LICENSE)

Provider executables and account services are user-managed. [Claude Code quickstart](https://code.claude.com/docs/en/quickstart) · [Claude Code repository terms](https://github.com/anthropics/claude-code/blob/main/LICENSE.md) · [Codex CLI install](https://github.com/openai/codex#quickstart) · [Codex CLI Apache 2.0 license](https://github.com/openai/codex/blob/main/LICENSE). Optional planning also supports the user-installed [Google Antigravity CLI](https://antigravity.google/docs/cli/tutorial/). Optional local [whisper.cpp](https://github.com/ggml-org/whisper.cpp/blob/master/LICENSE) provides word timings for Painted Motion. FFmpeg and FFprobe are local tools with terms set by the operator's build. [FFmpeg licensing](https://ffmpeg.org/legal.html). No provider executable, account credentials, speech voices, transcription model, FFmpeg binary or runtime dependency tree is shipped in this candidate.

## Bundled browser components

- **p5.brush 3.3.0** by Alejandro Campos Uribe. DYL vendors the MIT standalone build at commit `2b8d8c6b8bf7d2eb740875bf08853d66d31f9dbf`. [Vendor record](../apps/web/src/vendor/p5.brush/README.md) · [MIT license](../apps/web/src/vendor/p5.brush/LICENSE.md)
- **Mediabunny 1.62.1** by Vanilagy and contributors. Browser builds include the unmodified runtime package under MPL 2.0. [Source, license and notice](../apps/web/public/third-party-notices.txt)
