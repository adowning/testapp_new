# docs/example_test_client — example Vue Vapor client (reference)

## Purpose

- Example Vue Vapor devtest client: demo login, player bar, slot demos, notifications socket. Pattern source for `apps/client` — mirror these shapes before inventing new ones.

## Ownership

- Reference only (frozen upstream example under read-only `docs/`). Client-pattern owner for consultation, not for execution in this repo's build/test/boot.

## Local Contracts

- Pure Vapor app: every SFC uses `<script setup vapor>` (Composition API only); `src/main.ts` boots with `createVaporApp`; `vite.config.ts` sets `features.vapor: true`.
- `src/lib/api.ts`: shared API + session-token helper (token in `localStorage`; 401 clears it and retries once with fresh `demo/changeme` login).
- `src/lib/notifications.ts`: app lifetime owns the single `/notifications` socket, healed on drops.
- `src/components/`: `PlayerBar.vue`, `SlotDemos.vue`. `dist/` is build output (never hand-edit).

## Work Guidance

- Read-only: copy patterns into `apps/client`; never wire imports from `docs/` into shipped code.
- Run standalone only for pattern study: `cd docs/example_test_client && bun install && bun run dev` (API base override via `VITE_API_URL`, default `http://localhost:3000`).
- Conventions from the shipped client (`apps/client/AGENTS.md`) win on conflict; this example predates them.

## Verification

- None in this repo's checks (`bun run test` / `typecheck` / `build` do not cover `docs/`). Its own `bun run build` (`vue-tsc --noEmit` + `vite build`) applies only when studying the example in isolation.

## Child DOX Index

- (no nested AGENTS.md; `src/`, `index.html`, `vite.config.ts` owned directly by this doc)
