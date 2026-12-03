# apps/server — `@rgs/server`

## Purpose

- Hono backend sitting **between the game and the provider**: typed RPC tree for our own client plus plain REST ingresses for game/provider-shaped traffic, atomic ledger settle, per-user WS hub.

## Ownership

- Owns `src/index.ts` (route tree + `INGRESS_ROOTS`), `src/routes.ts`, `src/gameRoutes.ts` (`RestLegs` dispatch), `src/gateway.ts` (spin pipeline), `src/play.ts` (shell fetchers + `playToken` stamping), `src/transport.ts`, `src/postgres.ts` (production backend, auto-migrate on boot), `src/store.ts` (hermetic-test memory stores only), `src/hub.ts` (per-user WS hub), `src/games.ts`, `src/engineAdapter.ts`, `src/errors.ts`.

## Local Contracts

- Every spin follows this order, exactly:
  1. Match the inbound request to an adapter (`match`); unclaimed traffic is forwarded verbatim and books nothing.
  2. Check local user balance covers the stake (`readStake`, integer minor units) — before anything is spent upstream.
  3. Forward to the provider adapter (`upstream`; money legs are single-attempt, never retried).
  4. Parse the provider response (`parseRound`) into the common round shape.
  5. Settle the local ledger from that normalized round; terminal, posted, non-duplicate rounds are then handed to the progression engine.
  6. Forward the (balance-rewritten) response to the game/client.
  7. Push `balance_change` / `progression` frames to that user's sockets only.
- Parse and settle run even when nothing posts, so the review trail stays complete.
- The server exports its route tree type (`export type AppType = ReturnType<typeof buildRoutes>["rpc"]` from `src/index.ts`) for the client's `hc<AppType>`. The `rpc` tree stays ONE chained `.get/.post` chain — assembling it with `.route()` collapses `keyof` to `never` and silently degrades `hc<AppType>` to `unknown`.
- **Game-originated traffic uses plain REST endpoints** — a slot game cannot import a typed RPC client, so anything called by a game stays plain REST. Typed RPC tree for our own client, REST for game/provider-shaped traffic, never mixed.
- PostgreSQL is the **only production backend** (`src/postgres.ts`, `bun:sql`, auto-migrate on boot). Start it with `bun run db:up` (`db:down` to stop); see `.env.example`.
- The in-memory implementations in `src/store.ts` are **for hermetic tests only** (`createMemoryStores`) — the server never boots on them. Never add a second production backend; one source of truth, one seam.
- Booking is one transaction: receipt insert first (anchor PK + per-round unique index, so same-round retries with fresh anchors still dedupe), then a guarded balance update that refuses to overdraw. A lost race aborts the receipt with it, so a funded retry can book. A per-process `KeyedLock` serialises each wallet on top, so doomed legs fail before spending upstream.
- The server pushes `balance_change` / `progression` frames over `/notifications`, scoped **per user** (`src/hub.ts`). Sockets upgrade with `?token=` auth; balance frames may carry `winMinor` / `stakeMinor` / `roundId` so the client can stage the win celebration. A global broadcast would leak every player's balance to every socket — never broadcast without the user id.
- Game attribution: the game's spin requests come from a Web Worker where header-based attribution doesn't survive, so the play shell stamps `?playToken=` into the rewritten `gameserviceurl`, and the `/tk` + `/bg` ingresses accept the `/t/<token>/` form (`stripPathToken`, per-prefix defaults in `INGRESS_ROOTS`). Route guards accept a Bearer header or `?playToken=`; worker legs authenticate natively either way. Tokens are opaque and server-issued, stored hashed. A user id is NOT a credential.
- New-provider server touch points (one row each, table-driven dispatch via `registry.get` / `restLegs.get`): a `RestLegs` row in `src/gameRoutes.ts`, a shell fetcher in `src/play.ts`, an ingress prefix in `src/index.ts` (`server.all("/<prefix>/*")` + `INGRESS_ROOTS`).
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
