# packages/engine — `@rgs/engine`

## Purpose

- Progression engine: tracks player progression (XP / loyalty via tag-on `EngineSystem`s) from normalized rounds. Display never authoritative — the server settles, the engine reacts.

## Ownership

- Owns `src/progression.ts` (XP curve, loyalty tiers), `src/systems.ts` (`EngineSystem`s), `src/store.ts`, `src/index.ts`.

## Local Contracts

- The engine consumes **normalized rounds only** — it must never see a provider-specific payload. Every spin is normalized into the common round shape before anything else touches it; terminal, posted, non-duplicate rounds are then passed to the engine.
- A throwing system is isolated per round and can never break booking.
- Stays browser-safe by importing only types from `@rgs/shared` — the client reuses the server's own XP curve and loyalty tiers at runtime (`apps/client/src/progression.ts` re-exports from here) for display only.

## Work Guidance

- New systems are tag-on `EngineSystem`s, never edits to core settle/booking logic (which lives in `apps/server`).
- Cross-package imports use workspace package names (e.g. `import { ... } from '@rgs/engine'`), not deep relative paths.
- New engine logic gets tests in `test/`.

## Verification

- `bun test` for `packages/engine` (run from repo root: `bun test ./packages/engine`).
- `bun run typecheck` must pass before any change is considered done.

## Child DOX Index

- (no nested AGENTS.md; `src/`, `test/` owned directly by this doc)
