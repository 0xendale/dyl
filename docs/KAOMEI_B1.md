# Local Kaomei B1 pilot

Opt in when starting a separate companion with `--kaomei-b1 /absolute/path/to/verified/runtime`. The renderer is **Kaomei B1**, and its only style is **Minimal Line Art**. Stickman Director remains a planning option. The Kaomei renderer uses local files and does not call the planning provider. Opuscar stays the default when available.

## Prepare a local runtime

The verifier supports macOS arm64. Use the [pinned upstream source](https://github.com/kaomei/stickman-video-director/tree/c39778a8cb77a30fe83b57db23711d1ba4850ab8) and its [upstream guide](https://github.com/kaomei/stickman-video-director/blob/c39778a8cb77a30fe83b57db23711d1ba4850ab8/README.en.md). DYL supplies the adapter and [runtime hashes](../scripts/lib/kaomei-b1-lock.json).

1. In a separate local runtime folder, place the files listed in the runtime hash table with paths relative to upstream’s `skills/directing-stickman-videos/` directory. Take the top-level `LICENSE` from the upstream repository root. Retain the upstream notices and reference assets locally.
2. Review the pinned `package-lock.json`. The verified macOS arm64 setup used `npm ci --ignore-scripts --no-audit --no-fund` in that separate folder. Use Node, FFmpeg and FFprobe from a trusted local install. The native macOS arm64 Canvas and Sharp dependencies must resolve.
3. Keep an audited `dyl-runtime-receipt.json` with the pinned `revision`, `platform: "darwin"`, `arch: "arm64"`, and a `packages` map of relative dependency file paths to SHA-256 hashes. Include every active file under `node_modules/`. The verifier skips only the top-level `.bin` and `.package-lock.json`. Record verified bytes from the pinned install. A matching receipt detects local changes and does not itself establish dependency provenance.
4. Start a separate companion with `--kaomei-b1 <verified-runtime-folder>`. If the runtime, file hashes or media tools fail verification, B1 remains unavailable. Recheck the pinned setup before starting a preview.

B1 media, fonts and runtime stay outside the DYL distribution. See [Engine notices](ENGINE_NOTICES.md#kaomei-stickman-video-director) for their separate terms.

## Produce a preview

1. Place the episode's own PNG/JPEG layers and PCM 16-bit narration and room-tone WAV files under `films/<episode-id>/b1-input/`. Use flat filenames, such as `character.png` and `voice.wav`.
2. Select Kaomei B1 and Minimal Line Art. Set the render to English, 9:16 and 10–60 seconds. The plan and original-speed narration must match that duration. The pilot encodes at 720×1280 and 24 fps.
3. Paste the production JSON in Review, or explicitly copy a saved episode plan into that field. This version reads a structured plan. Free-text directing notes are source material for authoring that plan.
4. Check the request and select **Prepare and render B1 preview**. DYL stages local media, validates the actual WAV duration, and runs the upstream `validate` and `preview` commands in a fresh job folder. The preview covers the first 20 seconds, or the entire film when shorter.

The version-1 plan contains `narration`, `ambience`, ordered `captions` (`start`, `end`, `text`), and contiguous `shots` (`start`, `end`, `intent`, `layers`). Each layer has `asset`, `x`, `y`, `w`, and `h`. Motion layers also have an `action` and ordered shot-relative `keys` containing `t` and optional `x`, `y`, or `alpha`. Use native portrait composition on a 1280-unit-wide design plane. Keep image bounds within x=100–1100 and y=200–1560 so the captions have their own space.

## Review and render

The video job enters **Awaiting owner approval** and releases the shared execution lock. **Open B1 preview and review** loads the encoded preview and upstream review template. The upstream evidence folder is `b1-project/output/preview-reference/` inside the job directory. The local reference material is in the runtime's `assets/b1/` directory.

Watch the actual video. Have an independent reviewer complete the upstream review against the current preview, evidence and references. Paste that completed JSON and the owner's explicit approval note. Restore the exact B1 production plan in Review if it is no longer in the editor. **Approve this preview and render** runs upstream `approve --visual-review`, then upstream `render` only if review passes. The final result is exposed as the normal DYL `final.mp4`. The upstream final-film review is still a distinct quality checkpoint.

Changes to the plan, media, runtime, encoded preview, or evidence require a new preview. A rejected visual review can be corrected without rendering another preview if those inputs remain the same.
