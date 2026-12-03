# docs/ — reference material (READ-ONLY)

## Purpose

- Upstream reference for provider and client work: Thunderkick API notes, two example server/provider implementations (a full provider adapter with golden-replay test, a thin oRPC server-edge slice), and the example Vue Vapor client. Read the relevant part before implementing anything provider- or client-related.

## Ownership

- Reference only. Nothing under `docs/` executes in this repo's build, test, or boot paths.

## Local Contracts

- **Never modify, move, or delete anything under `docs/`** — except DOX `AGENTS.md` index files, which the agent keeps current. All other content is frozen upstream material.
- Contents:
  - `docs/thunderkick.md` — Thunderkick API surface notes (launch/monolith flow, spin request/response shapes, win detection), verified live.
  - `docs/tk-some-version/` — example Thunderkick provider adapter: `index.ts`, `match.ts`, `parse.ts`, `rewrite.ts`, `errors.ts`, plus `adapter.test.ts` (golden replay).
  - `docs/tk-another-version/` — example server edge slice: `contract.ts` (oRPC contract), `router.ts` (routes), `thunderkick.ts` (server-settled spin).
  - `docs/example_test_client/` — example Vue Vapor client, indexed by its own child AGENTS.md (that doc owns every file in the subtree).
  - `docs/AGENTS.md` — this doc.

## Work Guidance

- Before provider work, read `docs/thunderkick.md` plus the matching example server. Before client-pattern work, mirror `docs/example_test_client/` (see its AGENTS.md) before inventing new patterns.
- Copy patterns out; never import code from `docs/` directly.

## Verification

- None — reference material has no checks. Changes to executable code driven by these references verify under the owning package's AGENTS.md.

## Child DOX Index

- `docs/example_test_client/AGENTS.md` — example Vue Vapor devtest client patterns (child DOX for that subtree).
- (no other nested AGENTS.md; `thunderkick.md`, `tk-some-version/`, `tk-another-version/` owned directly by this doc)
