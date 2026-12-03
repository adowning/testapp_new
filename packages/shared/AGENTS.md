# packages/shared — `@rgs/shared`

## Purpose

- Pure types, money helpers, round normalization, game catalog, and provider adapters (request/response transforms only — the gateway performs all I/O via the transport).

## Ownership

- Owns `src/money.ts`, `src/catalog.ts`, `src/round.ts`, `src/contracts.ts`, `src/types.ts`, `src/errors.ts`, `src/hash.ts`, and `src/providers/<id>/` (plus `src/providers/common/` + `registry.ts`).
- Browser-safe surface: only types flow into `@rgs/engine`; no Node/Bun imports in shared code consumed by the client.

## Local Contracts

- Money is **always integer minor units** (`type Minor = number`, integer). Never float arithmetic on money: no `balance + win`, no `parseFloat` on amounts, no `toFixed` as a source of truth.
- Decimal wire values become minor units at the adapter boundary (`parseDecimalToMinor` in `src/money.ts` — string-split integer math, fail-closed on over-precision), both when reading the stake pre-upstream (`readStake`) and when parsing the round; integer-only wires (BGaming) are asserted with `minorUnit` instead. `minorToDecimal` renders provider-facing decimals. REST inputs validate with `MinorSchema` / `minorUnit` at the edge.
- Every provider implements one common interface, `ProviderAdapter`. A new provider is a **new adapter module**, never a branch inside shared code (`switch (providerId)` / `if (isThunderkick)` in `packages/shared` or route handlers is forbidden).
- Each adapter supplies: `id`, `hosts`, `match` (null → forwarded verbatim, books nothing), `readStake` (minor units, null when the leg carries no stake), `upstream`, `parseRound` (`parseRound(req, res, ctx)`, including decimal→minor conversion), `rewrite` (`rewrite(round, balanceMinor)` → `BalancePatch[]`, allow-listed paths, values as minor-unit strings), `applyPatches`, `errorShape`.
- Adapters live in `src/providers/<id>/` (pure transforms) and self-register on the shared `registry`. A new provider is a new adapter module plus one row in each dispatch table — never a branch inside shared code. The cross-package touch points are: `GAME_CATALOG` entries, a `RestLegs` row in `apps/server/src/gameRoutes.ts`, a shell fetcher in `apps/server/src/play.ts`, an ingress prefix in `apps/server/src/index.ts` (`server.all("/<prefix>/*")` + `INGRESS_ROOTS`), a boot-handshake row in `apps/client/src/lib/gameHandshake.ts`, and a Vite proxy entry. Dispatch stays table-driven (`registry.get` / `restLegs.get` by provider id).
- `GAME_CATALOG` in `src/catalog.ts` (`slug` / `providerId` / `providerGameId` / `name` / `studio` / `currency`, per-provider tables plus `gameBySlug` / `gameByProviderGameId` lookups) is the only place games are listed. The server's `games.ts` derives the RPC `GameT` list from it (`id` is the provider game id — what adapters report on every round); never restate games per surface.
- No `any` unless a provider payload truly requires it — then localize it behind a zod/type-guard validated boundary and keep it out of `packages/shared`.
- Unmodelled legs are filed, not settled: anything non-terminal or carrying markers we do not model yet (free spins, gamble) lands in the review trail (flagged `review`, moves no money). The adapter's `refs` provenance currently lives on the normalized round only — it is not persisted to `round_history` or returned on REST.

## Work Guidance

- Cross-package imports use workspace package names (e.g. `import { ... } from '@rgs/shared'`), not deep relative paths.
- Keep adapters pure: no fetch, no sockets, no store access. Side effects belong in `apps/server` via the transport.
- New money, adapter, or parse/rewrite logic gets tests in `test/` (hermetic tests stub the network with a gateway `transportOverride`; money legs are single-attempt, never retried).

## Verification

- `bun test` for `packages/shared` (run from repo root: `bun test ./packages/shared`).
- `bun run typecheck` must pass before any change is considered done.

## Child DOX Index

- (no nested AGENTS.md; `src/`, `test/` owned directly by this doc)
