# packages/shared — `@rgs/shared`

## Purpose

- Pure types, money helpers, round normalization, game catalog, and provider adapters (request/response transforms only — the gateway performs all I/O via the transport).

## Ownership

- Package config: `package.json`, `tsconfig.json`.
- Core src: `src/index.ts` (barrel re-exporting money/types/errors/round/hash/catalog/contracts/registry/providers), `src/money.ts`, `src/catalog.ts`, `src/round.ts`, `src/contracts.ts`, `src/types.ts`, `src/errors.ts`, `src/hash.ts`.
- Providers: `src/providers/index.ts` (bootstrap — registers every built-in adapter on the registry and re-exports the surface), `src/providers/registry.ts` (`AdapterRegistry` + `registry` singleton + `hostOf`/`pathOf`/`queryOf` re-exports).
- `src/providers/common/`: `index.ts`, `anchor.ts`, `headers.ts`, `kinds.ts`, `rewrite.ts`, `sessionStore.ts`, `url.ts` (url helpers reach `@rgs/shared` only via `registry.ts`, not star-exported from `common/index.ts`).
- `src/providers/thunderkick/`: `index.ts` (factory + singleton), `match.ts`, `parse.ts`, `rewrite.ts`, `session.ts`, `errors.ts`.
- `src/providers/bgaming/`: `index.ts` (factory + singleton), `match.ts`, `parse.ts`, `rewrite.ts`, `session.ts`, `legs.ts` (REST leg builders, exported as `bgamingLegs`), `errors.ts`.
- Tests: `test/shared.test.ts`, `test/bgaming.test.ts`, `test/provider-common.test.ts`, `test/session.test.ts`.
- Browser-safe surface: `apps/client` and `@rgs/engine` import **only types** from `@rgs/shared`. Runtime value imports are server-side: `src/hash.ts` and `src/providers/thunderkick/errors.ts` use `node:crypto`, so no value from the barrel may be pulled into client code.

## Local Contracts

- Money is **always integer minor units** (`type Minor = number`, integer). Never float arithmetic on money: no `balance + win`, no `parseFloat` on amounts, no `toFixed` as a source of truth.
- Decimal wire values become minor units at the adapter boundary (`parseDecimalToMinor` in `src/money.ts` — string-split integer math, fail-closed on over-precision), both when reading the stake pre-upstream (`readStake`) and when parsing the round; integer-only wires (BGaming) are asserted with `minorUnit` instead. `minorToDecimal` renders provider-facing decimals. REST inputs validate with `MinorSchema` (zod, in `src/contracts.ts`) / `minorUnit` at the edge.
- Every provider implements one common interface, `ProviderAdapter` (in `src/types.ts`). A new provider is a **new adapter module**, never a branch inside shared code (`switch (providerId)` / `if (isThunderkick)` in `packages/shared` or route handlers is forbidden).
- `ProviderAdapter` fields, exactly: `id: ProviderId`, `hosts: readonly string[]`, `match(req): RouteMatch | null` (null → forwarded verbatim, books nothing), `readStake(req): Minor | null` (minor units, null when the leg carries no stake), `upstream(req, ctx): Promise<UpstreamRequest>`, `parseRound(req, res, ctx): NormalizedRound | null` (including decimal→minor conversion), `rewrite(round, balanceMinor): BalancePatch[]` (allow-listed paths, values as minor-unit strings), `applyPatches(body, patches)`, `errorShape(code): { status; headers; body: Uint8Array }`.
- Adapters live in `src/providers/<id>/` (pure transforms) and are registered by `src/providers/index.ts` (`registry.register(...)` — importing that module is what populates the registry). A new provider is a new adapter module plus one row in each dispatch table — never a branch inside shared code. The cross-package touch points are: `PROVIDER_IDS` + `GAME_CATALOG` entries in `src/catalog.ts`, a `RestLegs` row in `apps/server/src/gameRoutes.ts`, a shell fetcher in `apps/server/src/play.ts`, an ingress prefix in `apps/server/src/index.ts` (`server.all("/<prefix>/*")` + `INGRESS_ROOTS`), a boot-handshake row in `apps/client/src/lib/gameHandshake.ts`, and a Vite proxy entry. Dispatch stays table-driven (`registry.get` / `restLegs.get` by provider id).
- `GAME_CATALOG` in `src/catalog.ts` (`GameInfo`: `slug` / `providerId` / `providerGameId` / `name` / `studio` / `currency`; per-provider tables `THUNDERKICK_GAMES` / `BGAMING_GAMES`, plus `gameBySlug` / `gameByProviderGameId` lookups) is the only place games are listed. The server's `games.ts` derives the RPC `GameT` list from it (`id` is the provider game id — what adapters report on every round); never restate games per surface.
- No `any` unless a provider payload truly requires it — then localize it behind a zod/type-guard validated boundary and keep it out of `packages/shared`.
- Unmodelled legs are filed, not settled: anything non-terminal or carrying markers we do not model yet (free spins, gamble) lands in the review trail (flagged `review`, moves no money). The adapter's `refs` provenance currently lives on the normalized round only — it is not persisted to `round_history` or returned on REST.

## Work Guidance

- Cross-package imports use workspace package names (e.g. `import { ... } from '@rgs/shared'`), not deep relative paths.
- Keep adapters pure: no fetch, no sockets, no store access. Side effects belong in `apps/server` via the transport.
- New money, adapter, or parse/rewrite logic gets tests in `test/`. These tests are pure (no network — the gateway's `transportOverride` stub lives in `apps/server` tests); money legs are single-attempt, never retried.

## Verification

- `bun test` for `packages/shared` (run from repo root: `bun test ./packages/shared`).
- `bun run typecheck` must pass before any change is considered done.

## Child DOX Index

- (no nested AGENTS.md; all files listed under Ownership are owned directly by this doc)
