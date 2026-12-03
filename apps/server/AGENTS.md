# apps/server — `@rgs/server`

## Purpose

- Hono backend sitting **between the game and the provider**: typed RPC tree for our own client plus plain REST ingresses for game/provider-shaped traffic, atomic ledger settle, per-user WS hub.

## Ownership

- `src/index.ts` — entrypoint: `buildServer` (`/rpc`, `/rest`, `/play/:gameId`, `/tk/*`, `/bg/*`), `INGRESS_ROOTS`, `stripPathToken`, `/notifications` WS upgrade, `AppType` export; `boot()` opens Postgres, runs `migrate`, seeds the demo user.
- `src/app.ts` — composition root `buildApp` (stores → engine/gateway/hub) and `authMiddleware` (Bearer header or `?playToken=`).
- `src/auth.ts` — `AuthService`: opaque session tokens, stored hashed (`hashToken`).
- `src/routes.ts` — typed RPC tree for our client (one chained `.get/.post`, see Local Contracts).
- `src/gameRoutes.ts` — game-facing REST: `RestLegs` table, `ensureUpstreamSession`, `POST /rest/session|spin|continue|spins/:gameId`.
- `src/gateway.ts` — the spin pipeline below; `transportOverride` is the hermetic-test seam (production passes `forward`).
- `src/play.ts` — `/play/:gameId` shell: per-provider shell fetchers (`shells` map), `?playToken=` stamping into `gameserviceurl`, fallback shell.
- `src/transport.ts` — provider transport `forward` / `forwardRaw`; money legs are `singleAttempt`.
- `src/postgres.ts` — the ONLY production backend (`bun:sql`): `migrate` (runs on boot), receipt-transaction ledger, auth/game-session/round-log/progression stores, demo seed.
- `src/store.ts` — repository interfaces + `createMemoryStores` (hermetic-test doubles only).
- `src/lock.ts` — `KeyedLock` (per-key promise chains), the wallet serialiser behind `ledger.withWallet`.
- `src/settle.ts` — settle core: non-terminal/review rounds log only; terminal rounds post to the ledger, then feed the progression engine.
- `src/hub.ts` — per-user WS hub (`balance_change` / `stake_hold` / `progression` frames), `createNullHub`, ping/pong.
- `src/games.ts` — catalog lookups by id, slug, or provider game id.
- `src/engineAdapter.ts` — seam to `@rgs/engine` (server owns engine lifetime).
- Error codes/shapes come from `@rgs/shared` (`GatewayErrorCode`, `adapter.errorShape`) — there is no `src/errors.ts`.
- `test/` — all suites (`bgaming*`, `thunderkick-golden`, `concurrency`, `flow`, `hub`, `live-session`, `play-shell`, `session-refresh`, `transport`) plus `test/fixtures/` golden pairs.
- `repro-live.ts` — manual repro harness on memory stores (no network).

## Local Contracts

- Every spin follows this order, exactly:
  1. Claim the request for an adapter (`registry.match` on the `/tk`, `/bg` ingresses; REST routes resolve by `gameId`); unclaimed ingress traffic is forwarded verbatim and books nothing.
  2. Check the local user balance covers the stake (`readStake`, integer minor units) — before anything is spent upstream.
  3. Forward to the provider adapter (`upstream` + transport; money legs are single-attempt, never retried).
  4. Parse the provider response (`parseRound`) into the common round shape; no round → return the provider bytes verbatim, book nothing.
  5. Settle the local ledger from that normalized round (`src/settle.ts`); terminal, posted, non-duplicate rounds are then handed to the progression engine.
  6. Push frames to that user's sockets only: `balance_change` (+ `progression`) after a terminal round, `stake_hold` on an opener leg; duplicates push nothing.
  7. Rewrite the balance into the provider response (`adapter.rewrite`) and forward it to the game/client.
- The whole leg runs inside `ledger.withWallet` (the `KeyedLock`), so the step-2 check and step-5 booking are one critical section per wallet.
- Parse and settle run even when nothing posts (review/non-terminal rounds are logged with provenance), so the review trail stays complete. A terminal leg re-checks the parsed stake against the balance read before upstream — continuation stakes resolve from the opener, not the request.
- The server exports its route tree type (`export type AppType = ReturnType<typeof buildRoutes>["rpc"]` from `src/index.ts`) for the client's `hc<AppType>`. The `rpc` tree stays ONE chained `.get/.post` chain — assembling it with `.route()` collapses `keyof` to `never` and silently degrades `hc<AppType>` to `unknown`.
- **Game-originated traffic uses plain REST endpoints** — a slot game cannot import a typed RPC client, so anything called by a game stays plain REST. Typed RPC tree for our own client, REST for game/provider-shaped traffic, never mixed.
- PostgreSQL is the **only production backend** (`src/postgres.ts`, `bun:sql`, auto-migrate on boot). Start it with `bun run db:up` (`db:down` to stop); see `.env.example`.
- The in-memory implementations in `src/store.ts` are **for hermetic tests only** (`createMemoryStores`) — the server never boots on them. Never add a second production backend; one source of truth, one seam.
- Booking is one transaction: receipt insert first (anchor PK + per-round unique index, so same-round retries with fresh anchors still dedupe), then a guarded balance update that refuses to overdraw. A lost race aborts the receipt with it, so a funded retry can book. A per-process `KeyedLock` serialises each wallet on top, so doomed legs fail before spending upstream.
- The server pushes `balance_change` / `stake_hold` / `progression` frames over `/notifications`, scoped **per user** (`src/hub.ts`). Sockets upgrade with `?token=` auth; balance frames may carry `winMinor` / `stakeMinor` / `roundId` so the client can stage the win celebration. A global broadcast would leak every player's balance to every socket — never broadcast without the user id.
- Game attribution: the game's spin requests come from a Web Worker where header-based attribution doesn't survive, so the play shell stamps `?playToken=` into the rewritten `gameserviceurl`, and the `/tk` + `/bg` ingresses accept the `/t/<token>/` form (`stripPathToken`, per-prefix defaults in `INGRESS_ROOTS`). Route guards accept a Bearer header or `?playToken=`; worker legs authenticate natively either way. Tokens are opaque and server-issued, stored hashed. A user id is NOT a credential.
- New-provider server touch points (one row each, table-driven dispatch via `registry.get` / `restLegs.get`): a `RestLegs` row in `src/gameRoutes.ts`, a shell fetcher in `src/play.ts`, an ingress prefix in `src/index.ts` (`server.all("/<prefix>/*")` + `INGRESS_ROOTS` + the `stripPathToken` prefix pattern).
- All provider traffic is live (Thunderkick `forfun.thunderkick.com`, BGaming `demo.bgaming-network.com` in FUN units) — the sole sources of spin outcomes. Each adapter's session binding makes live spins work: a Thunderkick round leg must echo `accountid`/`accounttype`/`gamesessionid`/`playerid`/`playersessionid`/`clientversion`/`currencyiso`/`clienttype`/`distributionchannel`/`gameinstanceid` and use `serviceid: "gameservice"`, or the backend answers HTTP 200 plus a `GameServiceErrorResponse` (error code 0, no failing status); BGaming legs instead carry the init-minted session (api path ids, `X-CSRF-Token`, cookies, `round_series_id`). `POST /rest/session/:gameId` brokers that bootstrap explicitly (with a `force` re-broker for spent sessions); spins ensure it first.
- Continuations are supported per provider vocabulary (`POST /rest/continue/:gameId`, Thunderkick `gs.continuegameround`, settled when terminal).

## Work Guidance

- Hono belongs here; Vue belongs in `apps/client`. Never hoist app-specific runtime deps into the root `package.json`.
- `DATABASE_URL` comes from the environment, never hardcoded or committed. Dev/staging databases only — never production.
- Dependent multi-statement writes go in `db.transaction`. Prefer `db.query.*` relational reads; batch, don't loop queries.

## Verification

- `bun test` for `apps/server` (run from repo root: `bun test ./apps/server`). Hermetic tests use `createMemoryStores` + gateway `transportOverride`; never hit live providers from tests.
- `bun run typecheck` must pass before any change is considered done.

## Child DOX Index

- (no nested AGENTS.md; `src/`, `test/` owned directly by this doc)
