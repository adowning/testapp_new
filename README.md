# rgs-proxy

A Bun workspace monorepo for a fullstack **RGS (Remote Game Server) proxy**: it sits between demo slot
games and their provider backends and brokers every round.

On a spin the server:

1. checks the local user balance,
2. forwards the request to the provider backend (first provider: **Thunderkick**),
3. parses the provider response into a normalized round shape,
4. settles the local ledger (integer minor units, never floats),
5. forwards the response back to the game/client.

## Requirements

- **Bun >= 1.4.4** (runtime, package manager, test runner and workspace manager)
- **PostgreSQL 16** for the server (tests are hermetic and need none) — `bun run db:up`

## Layout

| Path               | Package        | What it is                                                       |
| ------------------ | -------------- | ---------------------------------------------------------------- |
| `packages/shared`  | `@rgs/shared`  | Types, money helpers, normalization, catalog, provider adapters   |
| `packages/engine`  | `@rgs/engine`  | Progression engine (XP curve, systems, loyalty tiers)             |
| `apps/server`      | `@rgs/server`  | Hono backend: RPC route tree + REST endpoints for game traffic    |
| `apps/client`      | `@rgs/client`  | Vue 3.6 Vapor-mode SPA (no Pinia, no vue-router)                 |

`docs/` is **read-only** reference material (Thunderkick API notes, two example server
implementations, an example Vue Vapor client). Never edit it — read it before implementing anything
provider- or client-related.

## Getting started

```sh
bun install     # installs all workspaces
bun run db:up   # starts Postgres (docker); the server auto-migrates on boot
bun run dev     # runs `dev` in every workspace
```

Single workspaces:

```sh
bun run dev:server
bun run dev:client
```

## Scripts

| Script              | Does                                                        |
| ------------------- | ----------------------------------------------------------- |
| `bun run dev`       | `dev` in every workspace via `bun run --filter '*' dev`      |
| `bun run build`     | `build` in every workspace                                   |
| `bun run typecheck` | `tsc --noEmit` against the root `tsconfig.json` base config   |
| `bun test`          | Bun test runner across `apps/` and `packages/`               |
| `bun run db:up`     | Starts the Postgres container the server boots against        |
| `bun run db:down`   | Stops the Postgres container                                  |
| `bun run clean`     | Removes `node_modules`, member build output and coverage      |

## Environment

| Variable         | Default                                    | Meaning                                                          |
| ---------------- | ------------------------------------------ | ---------------------------------------------------------------- |
| `DATABASE_URL`   | `postgres://rgs:rgs@localhost:5432/rgs`   | Postgres the server migrates and boots against                    |
| `PORT`           | `3000`                                     | Server port                                                       |
| `VITE_API_URL`   | _(same origin)_                            | API origin for the client                                         |
| `CLIENT_ORIGIN`  | _(local vite origins)_                     | CORS origin                                                       |

Every money leg goes to the live Thunderkick demo backend — the sole source of
spin outcomes. The REST surface sets up the upstream session and brokers spins
through the identical gateway path the game client uses: bootstrap → spin →
settle. It works because round legs echo the ids the bootstrap minted — see
`providers/thunderkick/session.ts`. Every field there is empirically required;
drop one and the backend answers HTTP 200 with a `GameServiceErrorResponse`
rather than an error status, which is why this is asserted in a test instead
of left to inspection. `bun test` stays hermetic via `transportOverride` stubs
at the gateway, so the settle path under test is the live one.

## Surfaces

| Prefix            | Spoke to by        | Contract                                                              |
| ----------------- | ------------------ | --------------------------------------------------------------------- |
| `/rpc/**`         | our own client     | Hono RPC — `AppType` is exported, the client builds `hc<AppType>`      |
| `/rest/**`        | demos/tests        | Plain REST — `POST /rest/session/:gameId`, `/rest/spin/:gameId`, `/rest/continue/:gameId`, `/rest/spins/:gameId` |
| `/tk/**`          | the real game      | Monolith-shaped passthrough; anything an adapter claims is brokered    |
| `/play/:id`       | the game iframe    | Boot shell that re-aims the game's `gameserviceurl` at `/tk/monolith`  |
| `/notifications`  | our own client     | Per-user WS push — `balance_change` / `progression` frames             |

## Known gaps

See the section in [`AGENTS.md`](./AGENTS.md) for anything deliberately left open.

## Conventions

See [`AGENTS.md`](./AGENTS.md) — Bun only, TypeScript strict, integer money, pluggable provider
adapters, Vue 3.6 Vapor mode only.
