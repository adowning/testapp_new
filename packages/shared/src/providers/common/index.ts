/**
 * Shared provider base: the DRY seam every adapter builds on. Thunderkick was
 * the first implementation; its reusable halves moved here verbatim so the
 * next providers (BGaming + 3 more) import them instead of forking them.
 *
 * NOTE: `./url` is intentionally NOT star-exported (see its header) —
 * `hostOf`/`pathOf`/`queryOf` reach `@rgs/shared` through
 * `providers/registry` only, so the package namespace has one provider.
 */

export * from "./anchor";
export * from "./sessionStore";
export * from "./headers";
export * from "./kinds";
export * from "./rewrite";
