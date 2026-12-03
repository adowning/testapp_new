# Bladebro headed client testing + REST spin panel removal

## Context

We are streamlining agent-driven, full **headed** testing of the Vue Vapor client. Research (Bladebro, Stagehand v3, puppeteer-core, chrome-remote-interface — primary docs read for each) selected **Bladebro**: agent-native MCP (5 tools: `act`/`see`/`state`/`run`/`vision`), persistent headed Chromium daemon, zero Node/workspace dependencies, token-efficient verdict+delta responses. Canvas games are driven by `vision` screenshots + coordinate clicks (`act click --x/--y`, biometric drag) — the same approach any DOM-based tool must take; our shell's wallet/history/progression are first-class DOM targets.

The user additionally wants the shell's synthetic **`Spin (REST)` panel removed** so testing remains true to the real user experience: spins are triggered from the game's own UI inside the canvas iframe, exactly as a player does.

Scope line: the **server** REST surface (`POST /rest/session|spin|spins|continue/:gameId` in `apps/server/src/gameRoutes.ts`) stays — it is used by server tests and curl; only the client UI and its plumbing are removed.

## Part A — Remove the REST spin panel from the client

Order: component → store → helpers → tests, so each step typechecks against the previous.

### A1. `apps/client/src/components/GamePanel.vue`

- Rewrite the script doc comment: the panel is now the launcher iframe only (keep the `gameHandshake` boot-dance description; drop the "REST spin controls / deliberately plain REST" sentences).
- Script deletions: `spin` from the `../stores/session` import (keep `cancelStagedRelease, roundFinished, roundStarted, state, tkLegEnded`); `parseMinorInput` import (line 16); `stakeText`/`stakeMinor`/`stakeInvalid` (26-29); `isPlinko`/`riskLevel`/`rowsText`/`rowsValue`/`rowsInvalid` (30-43); `doSpin` (108-114); `onStakeInput`/`onRowsInput`/`onRiskInput` (116-131).
- Keep everything else untouched: `onShellMessage` round-event staging (62-103), handshake boot dance (93-102), `frameSrc`, mounted/unmounted listeners.
- Template deletions (150-182): the whole `.controls` block (stake label, Plinko risk `<select>`, Plinko rows label, `Spin (REST)` button), the `stakeInvalid`/`rowsInvalid` error `<p>`s, and the `Last response` `<details>` block. Keep: panel header, `.frame-wrap` iframe, `playUrl` line, and the `state.error` `<p>` (auth/session errors still use it).
- Style block: delete rules that existed only for the removed controls (`.controls`, `.play`, input/select/button styles used solely there). Re-read the `<style scoped>` block before cutting; keep rules still referenced by the kept template.

### A2. `apps/client/src/stores/session.ts`

- Delete: `restFetch` from the `../api` import (line 15) and `REST_WIN_DELAY_MS` from the `../lib/displayBalance` import (line 19 area); `lastSpin` and `spinning` fields from `SessionState` (64-66) and their `reactive` init (80-82) plus every later reset (currently ~303 in a session reset and ~356 in `closePanel`); the whole "REST-panel round timing" block — `restTimer`, `clearRestTimer`, `restSpinStart`, `restSpinSettled` (154-182); `SpinRequest` (376); the `spin()` function with its doc comment (378-405).
- Keep: `roundStarted`/`roundFinished`/`scheduleStagedRelease`/`tkLegEnded`/`cancelStagedRelease`/`releaseStage`/`applyPushBalance` (game-event staging — the real UX path), all auth/games/progression/history functions.
- Update the store's module doc comment only if it mentions REST spins.

### A3. `apps/client/src/api.ts`

- Delete `restFetch` (76-91) with its "Plain REST for anything game-shaped" doc comment, and the trailing reference to it in the header comment (line 9). Keep `authorized()`/`api`/`getToken`/`setToken`/`ApiError`/`unwrap` — all still used.

### A4. `apps/client/src/money.ts`

- Delete `parseMinorInput` — orphaned by A1 (GamePanel was its only consumer; verified by grep this session).

### A5. `apps/client/src/lib/displayBalance.ts`

- Delete `REST_WIN_DELAY_MS` (60-66 including its "REST-panel win delay" doc block). All other staging constants/functions stay (used by the game-event path and tests).

### A6. Client tests

- `apps/client/test/session-staging.test.ts`: delete the whole `describe("REST-panel staging")` block (45-90, 4 tests). Update the file header comment to drop the "REST spins …" sentence (keep the big-win-tail sentence). The `big-win tail stretch` describe stays.
- `apps/client/test/auth-header.test.ts`: delete only the `restFetch() still sends Bearer token (plain-REST path)` test (~102-104). The rest of the describe (typed `api` methods) stays and still pins the dropped-`Authorization` regression.

## Part B — Bladebro adoption

### B1. Install the standalone binary (no Node tooling)

The npm launcher requires Node.js ≥14; repo rule forbids Node tooling, so use the GitHub Releases prebuilt instead:

```sh
# from https://github.com/dondai44423/bladebro/releases (latest, linux-x64)
curl -fL -o ~/.local/bin/bladebro <release-asset-url>   # verify SHA-256 from the release page
chmod +x ~/.local/bin/bladebro
~/.local/bin/bladebro doctor
```

- `~/.local/bin` is on PATH on this workstation; if not, use the absolute path everywhere.
- Contingency: if the release download is unavailable, fall back to `bun add -g bladebro` (Bun executes the launcher JS; still zero workspace deps) — acceptable but prebuilt is preferred.
- Update path: `bladebro -u` (built-in updater with checksum verification).
- The host already has Chrome 150 under X11; `bladebro doctor` verifies browser + display. If headed launch fails, consult `docs/configuration.md` "Linux displays" in the Bladebro repo before changing anything else.

### B2. Mount the MCP server (this harness)

```sh
o2ctl mcp mount bladebro -- bladebro mcp
```

Contingency: if the mount is unavailable in some session, the CLI is a full fallback — `bladebro nav/see/act/vision/state/run` share the same handlers as MCP.

### B3. Document the procedure in `AGENTS.md`

Two edits to the root `AGENTS.md` (not `docs/`, which is read-only):

1. **"End-to-end typesafety" section**: the paragraph "The one deliberate exception is our own spin button, which issues the game-shaped `POST /rest/spin/:gameId` via `restFetch` …" is now false. Replace it with: game-originated traffic stays plain REST; the client itself consumes only the typed RPC tree, the WS socket, and the game iframe; the untyped game surface is exercised end to end by headed game-UI testing (below) and server-side tests.
2. **New section "Headed client testing — Bladebro"** (after the Realtime section) containing:
   - One-liner: agent-driven headed tests use the Bladebro MCP server (`bladebro mcp`), prebuilt binary, zero workspace deps.
   - Env-up: `bun run db:up`, then `bun run dev` (server :3000, client :5173); log in `demo` / `changeme`.
   - The loop: `see model` for DOM targets (login form, game grid, wallet header, history/progression panels — all first-class); `vision --marks` to see the canvas game; `act click` at **coordinates** for in-game controls (the game iframe is cross-origin — perception stops at its frame element, so read the iframe's box and click viewport coordinates; coordinate input hit-tests through into the frame). Spin outcome assertions live in our own DOM (wallet/history/progression refresh via WS push) and `see logs xhr` shows the game-shaped legs hitting the `/tk`//`bg` ingresses. Never assert on game-internal DOM — there is none to read.
   - Generic MCP config snippet for other agents: `{"mcpServers":{"bladebro":{"command":"bladebro","args":["mcp"]}}}`.

## Critical files & anchors

| File | Anchor | Why |
|---|---|---|
| `apps/client/src/components/GamePanel.vue` | script 26-43, 108-131; template 150-182 | Spin controls live here; keep 62-103 round-event staging |
| `apps/client/src/stores/session.ts` | 154-182, 376-405 | REST staging + `spin()` removal; keep game-event staging |
| `apps/client/test/session-staging.test.ts` | describe 45-90 | Pins the removed REST staging contract |
| `AGENTS.md` | "End-to-end typesafety" exception paragraph | Now-false spin-button exception; plus new Bladebro section |
| `apps/client/src/api.ts` | 76-91 | `restFetch` is the spin button's transport |

## Verification

Prereqs: working dir `/home/ash/Documents/testapp_new`; Bun ≥ 1.4.4; Chrome installed (it is).

1. After all Part A edits — no orphans: `rg -n 'restSpin|restFetch|parseMinorInput|REST_WIN_DELAY_MS|lastSpin|spinning|SpinRequest|Spin \(REST\)' apps/client` returns **zero matches** (server matches under `apps/server` are out of scope and must remain).
2. `bun run typecheck` — clean (catches any missed consumer, e.g. an orphaned import).
3. `bun test ./apps/client` — passing with the REST staging tests removed; then full `bun test` (Definition of Done).
4. `bun run build` — clean.
5. **New-behavior proof (end to end, headed):**
   - `bun run db:up` && `bun run dev`.
   - `o2ctl mcp mount bladebro -- bladebro mcp` (done in B2).
   - Via Bladebro: `act navigate` to `http://localhost:5173`; fill login (`demo`/`changeme`); open a Thunderkick game from the grid; `see model` — assert the panel shows **no** stake input and **no** `Spin (REST)` button (only header, iframe, playUrl line).
   - `vision --marks`; compute the game's own spin-button coordinates from the screenshot and `act click` at those coordinates; observe reels spin (repeat `vision`).
   - Assert the outcome in our DOM: wallet header updates after the round (WS `balance_change` staging), round appears in history panel; `see logs xhr` shows the `gs.newgameround` leg through the `/tk` ingress.
   - This proves the full true-UX path: game-issued spin, no synthetic controls, ledger and UI react.

## Assumptions & contingencies

- **Server REST routes stay.** The user asked to remove "our spin button" (client UI). If they actually want the server's `/rest/spin|spins` routes deleted too, that is a separate follow-up — it would touch `gameRoutes.ts` and any server tests using them; not done here.
- Plinko risk/rows and stake are now settable only inside the game's own UI — intended consequence of "true to the user experience".
- If typecheck after Part A reveals a consumer this plan missed, remove that consumer too (clean cutover, no compatibility shims); the grep in Verification 1 is the completion proof.
- If `bladebro doctor` reports no display (pure headless host), fall back to its Linux-displays guidance (Xvfb) — but this workstation runs X11 with Chrome, so headed is expected to work as-is.
