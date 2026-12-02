/**
 * Progression display maths, imported from the engine package.
 *
 * `@rgs/engine` is browser-safe (it imports only *types* from `@rgs/shared`,
 * whose barrel reaches `node:crypto`), so the client reuses the server's own
 * XP curve and loyalty tiers at runtime instead of mirroring them. Nothing
 * here is authoritative — the server owns the numbers; this only draws them.
 */

export {
  DEFAULT_PROGRESSION,
  levelForXp,
  tierForXp,
  xpForRound,
  xpToReachLevel,
} from "@rgs/engine";
export type { Award, LoyaltyTier } from "@rgs/engine";
