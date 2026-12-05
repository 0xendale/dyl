# Architecture

Draw Your Life is a local film studio: one web app, one companion process on the same computer, and a workspace
folder on disk. There is one flow, the film workspace at `/` (`/workspace/local`).

## Pieces

```
Browser: apps/web (Next.js, React)        the film workspace: films, episodes, plans, cast, preview, export
        │  loopback HTTP + connection code
Companion: scripts/film-companion.mjs     reads and writes the workspace, runs video jobs, chat providers
        │
Workspace folder (disk)                   films/<id>/ … plans, resources, cast, outputs (docs/FILM_PROJECTS.md)
        │
Video jobs                                Claude Code or Codex in a sandbox, writing code that renders a film
                                          (scripts/lib/film-jobs.mjs); checked with dyl-film
```

- **Native films** are scene timelines (`@dyl/timeline`, `packages/timeline`): a schema, a solver that says where
  everyone is at each moment, a camera, quality metrics and a repair prompt. The web app draws them
  (`apps/web/src/lib/timeline-render.ts`) in one of the looks of `look.ts`, and exports MP4 in the browser through
  mediabunny.
- **Agent films** are made by video jobs: an agent writes the film's code in a job folder, renders `final.mp4`
  and checks it with `scripts/dyl-film.mjs`. A job's characters and sets can be kept as the film's cast and
  reused by later episodes.
- **Checks** shared by agents, tests and the app: `dyl-film check` (a timeline) and `dyl-film video` (an MP4).
  `scripts/film-bench.mjs` scores engines on fixed benchmarks.

## Boundaries

- `packages/timeline` is pure TypeScript: no React, Next, `node:*`, browser globals or network
  (`scripts/check-boundaries.mjs`). The app, the companion and `dyl-film` all use it.
- The companion listens on loopback only, checks Host and Origin, and needs the connection code. Only it touches
  the workspace folder; the browser asks it.
- Video jobs run sandboxed (no network, a scrubbed environment, a time limit, one at a time); see
  `docs/FILM_PROJECTS.md`.
- What a job or an agent produces is a candidate until the owner accepts it (a plan, a cast member, a render).

## Formats that must not drift

| Format | Where | Rule |
|---|---|---|
| Film timeline (`dyl-film-timeline`) | `packages/timeline` | versioned; validated before drawing |
| Workspace and film folders | `scripts/lib/film-project.mjs` | versioned manifests; never rewritten in place |
| Film cast (`dyl-film-cast`) | `scripts/lib/film-cast.mjs` | revisions written once, files hashed |
| Production draft | `apps/web/src/lib/production-draft.mjs` | shared by the app and the companion |
| Publishing kit (`dyl-publishing-kit`) | `apps/web/src/lib/publishing-kit.mjs` | versioned JSON in `post.md`, with free-form text fallback |
| Companion API | `scripts/lib/film-companion.mjs` | `/v1/...`; the web client is `apps/web/src/lib/film-companion.ts` |
