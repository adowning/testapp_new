# apps/client — `@rgs/client`

## Purpose

- Vue 3.6 Vapor-mode SPA: login, game grid, wallet header, history / progression panels, game iframe host. Places no spins of its own — it consumes the typed RPC tree, the WS socket, and the game iframe.

## Ownership

- Owns `index.html`, `src/main.ts` (boots via `createVaporApp`), `src/App.vue`, `src/styles.css` (global base styles, imported by `main.ts`), `src/env.d.ts` (ambient `*.vue` shim so the root plain-`tsc` pass stays honest; `vue-tsc` does the real checking), `src/components/`, `src/stores/session.ts` (the only store; module-level `reactive()`/`ref()`), `src/api.ts` (typed client), `src/money.ts` (display formatting), `src/progression.ts` (display re-export), `src/lib/gameHandshake.ts`, `src/lib/notifications.ts`, `src/lib/displayBalance.ts`, `vite.config.ts`, `tsconfig.json`, `package.json`, and `test/` (files listed under Work Guidance). Generated `dist/` and `node_modules/` are not owned.

## Local Contracts

- Every SFC uses `<script setup vapor lang="ts">`. No non-Vapor SFCs.
- The app boots via `createVaporApp(App).mount('#app')` (not `createApp`).
- **No Pinia. No vue-router.** State lives in module-level `reactive()` / `ref()` stores with exported accessor functions. Routing, if ever needed, is explicit reactive state.
- Vue compiler options must enable Vapor for SFCs; keep Vite configured for Vue 3.6 Vapor mode.
- The client builds its API client with `hc<AppType>` (`src/api.ts`, `Payload<typeof api.x>` inference) for all of its own calls. No hand-written fetch wrappers for these endpoints, no duplicated response types.
- The client reuses the server's own XP curve and loyalty tiers at runtime (`src/progression.ts` re-exports from `@rgs/engine`, which stays browser-safe by importing only types from shared) — display only, never authoritative.
- Money display: `src/money.ts` `formatMinor` is the only place a float or decimal is produced (integer string math at render time, never fed back into a calculation). Header balance staging is pure in `src/lib/displayBalance.ts` (`shown <= truth` always; malformed pushes fail open to truth) and wired by `src/stores/session.ts` (`displayBalance` computed, `roundStarted` / `roundFinished` / `scheduleStagedRelease` timers).
- The client keeps exactly one socket (`src/lib/notifications.ts`, idempotent singleton on `globalThis` so HMR never duplicates it, backoff reconnect + 25s `ping` / `pong` heartbeat). Frame handling lives in `src/stores/session.ts`: `balance_change` carries `balance` / `winMinor` / `stakeMinor` (lands truth, stages the win, re-fetches me + history), `stake_hold` carries `stakeMinor`, `progression` reloads progression.
- New-provider client touch points (one row each): a boot-handshake row in `src/lib/gameHandshake.ts` (`BOOT_HANDSHAKES` / `bootHandshakeFor`) and a Vite proxy entry in `vite.config.ts`.
- Mirror the patterns in `docs/example_test_client/` before inventing new ones.

## Work Guidance

- Headed game-UI testing uses the Bladebro MCP server (`bladebro mcp`): prebuilt standalone binary, persistent headed Chromium daemon, token-efficient verdict+delta responses. Env up: `bun run db:up`, then `bun run dev` (server :3000, client :5173); log in `demo` / `changeme`.
- The loop: `see model` for DOM targets (login form, game grid, wallet header, history / progression panels — all first-class); `vision --marks` to see the canvas game; `act click` at **coordinates** for in-game controls. The game iframe is cross-origin — perception stops at its frame element, so read the iframe's box and click viewport coordinates; coordinate input hit-tests through into the frame. Never assert on game-internal DOM — there is none to read.
- Spin outcome assertions live in our own DOM (wallet / history / progression refresh via WS push); `see logs xhr` shows the game-shaped legs hitting the `/tk` / `/bg` ingresses.
- Host quirks (this workstation): Chromium is a snap, and snap confinement denies dotfile paths — keep the data dir on a non-hidden path: `BLADE_HOME=/home/ash/blade` (0700). Without it Chrome fails to start (`SingletonLock: Permission denied`). The MCP mount carries this env; prefix CLI calls the same way. No Xvfb here, so the agent lane runs headless; for a real window, launch Chromium headed yourself and attach. COSMIC opens new windows on the output with keyboard focus and ignores `--window-position`, so the launcher clicks empty desktop on the left monitor first to move focus there: `~/blade/launch-headed.sh` (debug port 9333, home-based profile) puts the window on the left monitor (HDMI-A-1 at +0+0 — the 2nd monitor), then `bladebro rb mode attach` + `rb visible on` + `rb profile /home/ash/blade/rb-profile` + `rb on`. Relaunch per boot (`launch-headed.sh` does it in one step); the lane config persists.
- Generic MCP config for other agents: `{"mcpServers":{"bladebro":{"command":"bladebro","args":["mcp"]}}}`.
- New tests for client logic live in `test/`: `session-staging`, `display-balance`, `auth-header`, `game-handshake`, `login-banner`.

## Verification

- `bun test` for `apps/client` (run from repo root: `bun test ./apps/client`).
- `bun run typecheck` must pass; `bun run build` clean.
- The untyped game surface stays exercised end to end by headed game-UI testing (above) and server-side tests.

## Child DOX Index

- (no nested AGENTS.md; `src/`, `test/` owned directly by this doc)
