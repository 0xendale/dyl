# p5.brush (vendored)

The standalone build of [p5.brush](https://github.com/acamposuribe/p5.brush), used by the pastel style
(`apps/web/src/lib/pastel.ts`). It is vendored, not installed: the library has one main author, so the studio keeps
an exact, reviewed copy and never fetches it at run time.

| | |
|---|---|
| Version | 3.3.0 (npm `p5.brush@3.3.0`, `dist/brush.esm.js`) |
| Commit | `2b8d8c6b8bf7d2eb740875bf08853d66d31f9dbf` |
| SHA-256 of `brush.esm.js` | `d1a92bf798b03941060bc1eb7fb5f087b89f876e7f6dab33a4e1d65cf29c2431` |
| Licence | MIT, `LICENSE.md` (Copyright (c) 2023-2026 Alejandro Campos Uribe) |

The file is byte-for-byte the published one (its source map is not included). It needs only WebGL2: no network,
no `eval`, no imports (simplex-noise is bundled in). `brush.esm.d.ts` types the part the studio uses.

To update: download the new version's tarball, review the diff of `dist/brush.esm.js`, replace the file and this
table, and check the pastel style still looks the same (`apps/web/test/pastel.test.ts` covers the calls, not the
pixels).

If the library stops being maintained, the pastel style falls back to the watercolor brushwork (Canvas2D) and can
be repainted with any other brush library through the `Brushwork` interface in `apps/web/src/lib/watercolor.ts`.
