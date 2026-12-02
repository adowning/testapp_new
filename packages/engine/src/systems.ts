/**
 * Built-in engine systems. Loyalty ships v1; future systems implement
 * `EngineSystem` and register — no engine changes needed.
 *
 * A throwing system is isolated per round — it can never break booking.
 * Its output slot carries `{ error }` while every other system still runs.
 */

import type { RoundEvent } from "@rgs/shared";

export interface RoundContext {
  /** Total XP after this round. */
  xp: number;
  level: number;
  leveledUp: boolean;
  xpGained: number;
}

/** A tag-on system: loyalty, achievements, quests, missions, ... */
export interface EngineSystem {
  readonly id: string;
  onRound(event: RoundEvent, ctx: RoundContext): unknown | Promise<unknown>;
}

export async function runSystems(
  systems: EngineSystem[],
  event: RoundEvent,
  ctx: RoundContext,
): Promise<Record<string, unknown>> {
  const collected: Record<string, unknown> = {};
  for (const sys of systems) {
    try {
      collected[sys.id] = await sys.onRound(event, ctx);
    } catch (err) {
      collected[sys.id] = { error: err instanceof Error ? err.message : String(err) };
    }
  }
  return collected;
}

export type LoyaltyTier = "bronze" | "silver" | "gold";

export function tierForXp(totalXp: number): LoyaltyTier {
  if (totalXp >= 2000) return "gold";
  if (totalXp >= 500) return "silver";
  return "bronze";
}

export interface LoyaltyState {
  tier: LoyaltyTier;
  /** Loyalty points mirror lifetime XP v1. */
  points: number;
}

export function createLoyaltySystem(): EngineSystem {
  return {
    id: "loyalty",
    onRound(_event: RoundEvent, ctx: RoundContext): LoyaltyState {
      return { tier: tierForXp(ctx.xp), points: ctx.xp };
    },
  };
}
