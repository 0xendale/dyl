# web

The film workspace: a Next.js App Router app in TypeScript strict. `/` opens the local film workspace
(`src/app/workspace/local`), which talks to the companion on this computer (`src/lib/film-companion.ts`) and draws
native films from `@dyl/timeline` (`src/lib/timeline-render.ts`, looks in `src/lib/look.ts`). See
[docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) and [docs/FILM_PROJECTS.md](../../docs/FILM_PROJECTS.md).

```bash
pnpm --filter web dev
pnpm --filter web test
pnpm --filter web build
```
