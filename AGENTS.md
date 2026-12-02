# AGENTS.md — repo conventions

Read this before writing any code in this repo. These rules are binding.

## Toolchain — Bun only

- Bun is the **runtime, package manager, test runner, and workspace manager**.
- Never run `npm`, `yarn`, `pnpm`, `npx`, or `yarn dlx`. No `package-lock.json`, `yarn.lock`, or
  `pnpm-lock.yaml` may ever be committed; `bun.lock` **is** committed.
- Install with `bun install`, add deps with `bun add [-d] <pkg> [--filter <workspace>]`, run scripts
  with `bun run <script>` / `bun run --filter <pattern> <script>`, test with `bun test`.
- Required version: **Bun >= 1.4.4**.
- Node.js-specific tooling is not used. If a dep needs Node-only behavior, reconsider the dep.

## TypeScript

- Strict end-to-end. `strict: true`, `noUncheckedIndexedAccess: true`,
  `verbatimModuleSyntax: true`. No `any` unless a provider payload truly requires it — then localize
  it behind a zod/type-guard validated boundary and keep it out of `packages/shared`.
- Use `import type` for type-only imports (`verbatimModuleSyntax` is on).
- Member `tsconfig.json`s **extend** the root `tsconfig.json`; they do not restate compiler options.
- `bun run typecheck` must pass before any change is considered done.

## Money

- Money is **always integer minor units** (cents) internally — `type Minor = number` (integer).
- Never represent a balance or amount as a float. Never do float arithmetic on money: no
  `balance + win`, no `parseFloat` on amounts, no `toFixed` as a source of truth.
- A provider's decimal amount is converted to minor units exactly once, at the adapter boundary
  (`parseRound`), using integer math only. Formatting to display strings happens only in the client.
- Every mutation of a user balance goes through the ledger settle step, which is atomic and integer.

## Provider adapters are pluggable

- Every provider implements one common interface, `ProviderAdapter`. A new provider is a **new
  adapter module**, never a branch inside shared code (`switch (providerId)` / `if (isThunderkick)`
  in `packages/shared` or route handlers is forbidden).
- Each adapter supplies:
  - `id` — stable provider identifier (e.g. `"thunderkick"`)
  - `hosts` — upstream host allowlist this adapter speaks to
  - `match` — decides whether an inbound request belongs to this adapter
  - `upstream` — builds and performs the upstream provider request
  - `parseRound` — normalizes any provider response into the common `Round` shape (including the
    decimal→minor-unit conversion)
  - `rewrite` — rewrites the provider response for the game/client (e.g. balance substitution)
  - `errorShape` — maps provider failures onto the common error envelope
- Adapters live in `packages/shared` (pure, no I/O beyond their own `upstream`) and are registered in
  a single adapter registry. Adding a provider must not require edits outside the adapter file and
  its registration.

## Server request flow

The server sits **between the game and the provider**. Every spin follows this order, exactly:

1. Check local user balance (integer minor units).
2. Forward to the provider adapter (`upstream`).
3. Parse the provider response (`parseRound`) into the common round shape.
4. Settle the local ledger from that normalized round.
5. Forward the (rewritten) response to the game/client.

Every spin is normalized into the **common round shape** before anything else touches it, and is then
passed to the progression **engine** (`packages/engine`) which tracks player progression (XP / loyalty
via tag-on `EngineSystem`s). The engine consumes normalized rounds only — it must never see a
provider-specific payload. A throwing system is isolated per round and can never break booking.

## End-to-end typesafety

- The Hono server exports its route tree type (e.g. `export type AppType = typeof routes`), and the
  client builds a typed client with `hc<AppType>` for all of its own calls. No hand-written fetch
  wrappers for these endpoints, no duplicated response types.
- **Game-originated traffic uses plain REST endpoints** — a slot game cannot import a typed RPC
  client, so anything called by a game stays plain REST. Keep the two surfaces clearly separated:
  typed RPC tree for our own client, REST for game/provider-shaped traffic.

## Client — Vue 3.6 Vapor mode ONLY

- Every SFC uses `<script setup vapor lang="ts">`. No non-Vapor SFCs.
- The app boots via `createVaporApp(App).mount('#app')` (not `createApp`).
- **No Pinia.** **No vue-router.** State lives in module-level `reactive()` / `ref()` stores with
  exported accessor functions. Routing, if ever needed, is explicit reactive state.
- Vue compiler options must enable Vapor for SFCs; keep Vite configured for Vue 3.6 Vapor mode.
- Mirror the patterns in `docs/example_test_client/` before inventing new ones.

## `docs/` is READ-ONLY

`docs/` contains the Thunderkick API notes (`docs/thunderkick.md`), two example server
implementations (`docs/tk-some-version/`, `docs/tk-another-version/`), and an example Vue Vapor
client (`docs/example_test_client/`). **Never modify, move, or delete anything under `docs/`.** Read
the relevant part before implementing anything provider- or client-related.

## Persistence — Postgres only

- PostgreSQL is the **only production backend** (`apps/server/src/postgres.ts`, `bun:sql`,
  auto-migrate on boot). Start it with `bun run db:up` (`db:down` to stop); see `.env.example`.
- The in-memory implementations in `apps/server/src/store.ts` are **for hermetic tests only**
  (`createMemoryStores`) — the server never boots on them. Never add a second production
  backend; one source of truth, one seam.
- Booking is one transaction: receipt insert first (anchor PK + per-round unique index, so
  same-round retries with fresh anchors still dedupe), then a guarded balance update that
  refuses to overdraw. A lost race aborts the receipt with it, so a funded retry can book.

## Realtime — per-user WS hub

- The server pushes `balance_change` / `progression` frames over `/notifications`, scoped
  **per user** (`apps/server/src/hub.ts`). A global broadcast would leak every player's
  balance to every socket — never broadcast without the user id.
- The client keeps exactly one socket (`apps/client/src/lib/notifications.ts`, idempotent
  singleton with backoff reconnect + `ping`/`pong` heartbeat) and refreshes wallet /
  progression views on push.

## Game attribution — the token rides in the URL

- The game's spin requests come from a Web Worker our fetch/XHR patch cannot reach, so no
  header-based attribution survives. The play shell therefore stamps `?playToken=` into the
  rewritten `gameserviceurl`, and the `/tk` route additionally accepts a path-embedded
  `/t/<token>/` form. Worker legs authenticate natively either way.
- Tokens are opaque and server-issued, stored hashed. A user id is NOT a credential.

## Games — the catalog is the source of truth

- `GAME_CATALOG` in `packages/shared/src/catalog.ts` (`slug` / `providerGameId` / `currency` +
  lookup helpers) is the only place games are listed. The server's `games.ts` derives the RPC
  `GameT` list from it; never restate games per surface.

## Workspace layout

| Path              | Package       | Role                                                           |
| ----------------- | ------------- | -------------------------------------------------------------- |
| `packages/shared` | `@rgs/shared` | Types, money helpers, normalization, catalog, provider adapters |
| `packages/engine` | `@rgs/engine` | Progression engine (XP curve, systems, loyalty) — browser-safe  |
| `apps/server`     | `@rgs/server` | Hono backend (RPC route tree + REST endpoints for games)        |
| `apps/client`     | `@rgs/client` | Vue 3.6 Vapor-mode SPA                                          |

- Hono belongs in `apps/server`, Vue belongs in `apps/client`. Never hoist app-specific runtime deps
  into the root `package.json`; root `devDependencies` hold genuinely root-level tooling only
  (`typescript`, `@types/bun`).
- Cross-package imports use workspace package names (e.g. `import { ... } from '@rgs/shared'`), not
  deep relative paths.

## Definition of done

1. `bun install` clean.
2. `bun run typecheck` clean (strict, no new `any`).
3. `bun test` passing — new money, adapter, parse/rewrite and engine logic gets tests.
4. `bun run build` clean.
5. No changes under `docs/`.

## Known gaps (deliberate, devtest-only)

- **Auth is intentionally weak.** One seeded account (`demo` / `changeme`), opaque tokens in a
  Postgres table (hashed at rest, Bun password hashing), no expiry, no rate limiting. `playToken`
  travels in query strings because a cross-origin game iframe cannot set headers — it therefore
  reaches logs and referrers. Replace wholesale before anything real; a user id is NOT a
  credential and must never again be accepted as identity (that fallback existed once and was
  removed).
- **All provider traffic is live.** Every money leg goes to the Thunderkick demo backend —
  the sole source of spin outcomes. Hermetic tests stub the network with a gateway
  `transportOverride`. What makes live spins work is session binding
  (`packages/shared/src/providers/thunderkick/session.ts`): a round leg must echo
  `accountid`/`accounttype`/`gamesessionid`/`playerid`/`playersessionid`/`clientversion`/
  `currencyiso`/`clienttype`/`distributionchannel`/`gameinstanceid` and use `serviceid:
  "gameservice"`, or the backend answers HTTP 200 plus a `GameServiceErrorResponse` — error code 0,
  no failing status. The adapter learns those ids from the bootstrap it brokered and injects
  whatever the leg lacks, filling in its own values only for fields the caller genuinely omitted.
  `POST /rest/session/:gameId` brokers that bootstrap explicitly; spins ensure it first.
- **Multi-leg rounds are filed, not settled.** Anything non-terminal or carrying markers we do not
  model yet (free spins, gamble) lands in the review trail with a provenance `refs` list and moves
  no money. Handling those is the natural next step, not a bug.
