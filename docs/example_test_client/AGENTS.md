# docs/example_test_client — example Vue Vapor client (reference)

## Purpose

- Example Vue Vapor devtest client: demo login, player bar, slot demos, notifications socket. Pattern source for `apps/client` — mirror these shapes before inventing new ones.

## Ownership

- Reference only (frozen upstream example under read-only `docs/`). Client-pattern owner for consultation, not for execution in this repo's build/test/boot.
- Owns every file in this directory: `index.html`, `package.json`, `bun.lock`, `tsconfig.json`, `README.md`, `vite.config.ts`, `dist/` (build output), and under `src/`: `main.ts`, `App.vue`, `style.css`, `vite-env.d.ts`, `components/PlayerBar.vue`, `components/SlotDemos.vue`, `lib/api.ts`, `lib/notifications.ts`.

## Local Contracts

- Pure Vapor app: every SFC uses `<script setup vapor>` (Composition API only); `src/main.ts` boots with `createVaporApp`; `vite.config.ts` sets `features.vapor: true`.
- `src/App.vue` composes `PlayerBar` + `SlotDemos`, tracks the open server-session id, and starts the single notifications socket on mount.
- `src/lib/api.ts`: API base from `VITE_API_URL` (default `http://localhost:3000`) + session-token helper (token in `localStorage`; 401 clears it and retries once with fresh `demo/changeme` login).
- `src/lib/notifications.ts`: the single `/notifications` socket — state on `globalThis` (HMR-safe), idempotent `ensureNotificationsSocket()`, backoff reconnect, 25s `ping` heartbeat.
- `src/components/`: `PlayerBar.vue` (username/balance bar fed by API + notification frames), `SlotDemos.vue` (game picker off the public R2 devtest bucket, single-open server sessions, embeds the game through the API base with a `playToken`).
- `src/style.css` global styles; `src/vite-env.d.ts` Vite client types; `index.html` mounts `#app`.
- `dist/` is build output (never hand-edit).

## Work Guidance

- Read-only: copy patterns into `apps/client`; never wire imports from `docs/` into shipped code.
- Run standalone only for pattern study: `cd docs/example_test_client && bun install && bun run dev` (API base override via `VITE_API_URL`, default `http://localhost:3000`).
- Conventions from the shipped client (`apps/client/AGENTS.md`) win on conflict; this example predates them.

## Verification

- None in this repo's checks (`bun run test` / `typecheck` / `build` do not cover `docs/`). Its own `bun run build` (`vue-tsc --noEmit` + `vite build`) applies only when studying the example in isolation.

## Child DOX Index

- (no nested AGENTS.md; all files listed under Ownership — `src/`, `index.html`, `vite.config.ts`, `package.json`, `tsconfig.json`, `README.md`, `bun.lock`, `dist/` — owned directly by this doc)
