# AGENTS.md — repo conventions (DOX rail)

Read this before writing any code in this repo. These rules are binding.

DOX is the AGENTS.md hierarchy installed here. Follow DOX instructions across any edits.

## Core Contract

- AGENTS.md files are binding work contracts for their subtrees.
- Work products, source materials, instructions, records, assets, and durable docs must stay understandable from the nearest applicable AGENTS.md plus every parent AGENTS.md above it.

## Read Before Editing

1. Read this root AGENTS.md.
2. Identify every file or folder you expect to touch.
3. Walk from the repository root to each target path.
4. Read every AGENTS.md found along each route (see Child DOX Index below).
5. Use the nearest AGENTS.md as the local contract and parent docs for repo-wide rules.
6. If docs conflict, the closer doc controls local work details, but no child doc may weaken DOX or the project-wide invariants below (Bun-only, strict TypeScript, integer money).

Do not rely on memory. Re-read the applicable DOX chain in the current session before editing.

## Update After Editing

Every meaningful change requires a DOX pass before the task is done. Update the closest owning AGENTS.md when a change affects purpose, scope, ownership, durable structure, contracts, workflows, required inputs/outputs, permissions, constraints, side effects, artifacts, or user preferences about behavior, communication, process, organization, or quality. Update parent docs when parent-level structure, ownership, workflow, or child index changes. Remove stale or contradictory text immediately. Small edits that do not change behavior or contracts may leave docs unchanged, but the DOX pass still must happen.

## Hierarchy

- This root doc is the DOX rail: project-wide instructions, global preferences, durable workflow rules, and the top-level Child DOX Index.
- Child AGENTS.md files own domain-specific instructions and their own Child DOX Index.
- Broad rules live here; concrete details live in child docs. Do not duplicate rules across many files unless each scope needs a local version.

## Child Doc Shape

- A child AGENTS.md exists wherever a folder is a durable boundary with its own purpose, rules, responsibilities, workflow, materials, or quality standards — here: `docs/`, each workspace package, and the reference example client.
- Section order: Purpose, Ownership, Local Contracts, Work Guidance, Verification, Child DOX Index.

## Style

- Keep docs concise, current, and operational. Document stable contracts, not diary entries. Prefer direct bullets with explicit names. Delete stale notes instead of explaining history.

## Closeout

1. Re-check changed paths against the DOX chain.
2. Update nearest owning docs and any affected parents or children.
3. Refresh every affected Child DOX Index.
4. Remove stale or contradictory text.
5. Run existing verification when relevant (`bun run typecheck`, `bun test`, `bun run build`).
6. Report any docs intentionally left unchanged and why.

## Toolchain — Bun only (project-wide)

- Bun is the runtime, package manager, test runner, and workspace manager. Required version: **Bun >= 1.4.4**.
- Install with `bun install`, run scripts with `bun run <script>` / `bun run --filter <pattern> <script>`, test with `bun test`. `bun.lock` is committed.
- App-specific runtime deps never go in the root `package.json`; root `devDependencies` hold genuinely root-level tooling only (`typescript`, `@types/bun`).

## TypeScript (project-wide)

- Strict end-to-end. `strict: true`, `noUncheckedIndexedAccess: true`, `verbatimModuleSyntax: true`.
- Member `tsconfig.json`s **extend** the root `tsconfig.json`; they add only per-package necessities and never restate or weaken the strictness flags. The root config excludes `docs/` (frozen reference, including the example client's standalone `tsconfig.json`).
- `bun run typecheck` must pass before any change is considered done.

## Money (project-wide invariant)

- Money is **always integer minor units** internally. Never float arithmetic on money. Full boundary rules live in `packages/shared/AGENTS.md`; display-only formatting in `apps/client/AGENTS.md`; ledger settle in `apps/server/AGENTS.md`.

## Workspace layout

| Path              | Package       | Role                                                           |
| ----------------- | ------------- | -------------------------------------------------------------- |
| `packages/shared` | `@rgs/shared` | Types, money helpers, normalization, catalog, provider adapters |
| `packages/engine` | `@rgs/engine` | Progression engine (XP curve, systems, loyalty) — browser-safe  |
| `apps/server`     | `@rgs/server` | Hono backend (RPC route tree + REST endpoints for games)        |
| `apps/client`     | `@rgs/client` | Vue 3.6 Vapor-mode SPA                                          |

- Cross-package imports use workspace package names (e.g. `import { ... } from '@rgs/shared'`), not deep relative paths.
- Root-level files owned by this doc: `README.md`, `package.json`, `bun.lock`, `tsconfig.json` (strict base every member extends), `docker-compose.yml` (Postgres 16 behind `bun run db:up` / `db:down`), `bunfig.toml` (Bun run output config), `.env.example` (documented env template; real `.env` never committed), `.gitignore`.
- Agent working artifacts tracked here (`.omp/` session plans, `.playwright-cli/` page snapshots) are owned by this doc as non-contract scratch — informative, never normative. The real `.env` is git-ignored and never committed.

## `docs/` is READ-ONLY (except DOX indexes)

- `docs/` holds frozen upstream reference (Thunderkick API notes, two example server/provider implementations, one example Vapor client). Never modify, move, or delete anything under `docs/` — except DOX `AGENTS.md` index files. See `docs/AGENTS.md` for the file-level inventory.

## Headed client testing (pointer)

- Agent-driven headed tests use the Bladebro MCP server against `bun run dev` (server :3000, client :5173); log in `demo` / `changeme`. Full loop, host quirks, and MCP config live in `apps/client/AGENTS.md`.

## Definition of done

1. `bun install` clean.
2. `bun run typecheck` clean (strict, no new `any`).
3. `bun test` passing — new money, adapter, parse/rewrite and engine logic gets tests.
4. `bun run build` clean.
5. No changes under `docs/` (except DOX `AGENTS.md` index files).

## Known gaps (deliberate, devtest-only)

- **Auth is intentionally weak.** One seeded account (`demo` / `changeme`), opaque tokens in a Postgres table (hashed at rest), no expiry, no rate limiting. `playToken` travels in query strings (cross-origin game iframe cannot set headers) — it therefore reaches logs and referrers. CORS reflects only localhost origins by default (`CLIENT_ORIGIN` sets the allow-list). Replace wholesale before anything real; a user id is NOT a credential and must never again be accepted as identity.
- **All provider traffic is live** (Thunderkick / BGaming demo backends in FUN units) — the sole sources of spin outcomes. Hermetic tests stub the network with a gateway `transportOverride` (money legs are single-attempt, never retried). Session-binding details live in `apps/server/AGENTS.md`.

## User Preferences

When the user requests a durable behavior change, record it here or in the relevant child AGENTS.md.

## Child DOX Index

- `packages/shared/AGENTS.md` — types, integer money + boundary conversions, `ProviderAdapter` contract, adapter layout/registration, `GAME_CATALOG` source of truth, review-trail rule.
- `packages/engine/AGENTS.md` — progression engine on normalized rounds only, tag-on systems, browser-safe boundary.
- `apps/server/AGENTS.md` — spin pipeline order, RPC vs REST surfaces, Postgres-only persistence + atomic booking, per-user WS hub, `playToken` attribution, provider session binding, new-provider server rows.
- `apps/client/AGENTS.md` — Vapor-only SFCs, no Pinia/router, typed `hc<AppType>` consumption, display-only money/progression, singleton socket, handshake + proxy rows, Bladebro headed-testing loop.
- `docs/AGENTS.md` — read-only reference contents and how to consult them.
- `docs/example_test_client/AGENTS.md` — example Vapor client patterns (reference; mirrors into `apps/client`).
