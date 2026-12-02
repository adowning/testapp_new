# client

## Purpose

- Vue Vapor devtest client: demo login, player bar, slot demos, notifications socket.

## Ownership

- Client owner; devtest-only surface (not the shipped product client).

## Local Contracts

- Pure Vapor app: every SFC uses `<script setup vapor>` (Composition API only); `src/main.ts` boots with `createVaporApp`; `vite.config.ts` sets `features.vapor: true`.
- `src/lib/api.ts`: shared API + session-token helper (token in `localStorage`; 401 clears it and retries once with fresh `demo/changeme` login).
- `src/lib/notifications.ts`: app lifetime owns the single `/notifications` socket, healed on drops.
- `src/components/`: `PlayerBar.vue`, `SlotDemos.vue`. `dist/` is build output (never hand-edit).

## Work Guidance

- Run: `cd client && bun install && bun run dev` (or root `bun run dev` for server + client together).
- API base override via `VITE_API_URL` (default `http://localhost:3000`).
- Conventions live here until a `docs/standards/` surface exists; match existing SFC shape before adding patterns.

## Verification

- `bun run build` (`vue-tsc --noEmit` + `vite build`) in `client/`.
- `bun run typecheck` (`vue-tsc --noEmit`) in `client/`.

## Child DOX Index

- (no nested AGENTS.md; `src/`, `index.html`, `vite.config.ts` owned directly by this doc)
