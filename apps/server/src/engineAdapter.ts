/**
 * Thin adapter so the server owns engine lifetime (persistent progression
 * store) while the pure engine logic lives in `@rgs/engine`.
 *
 * Keep this the seam where future systems subscribe: they receive the same
 * normalized `RoundEvent` stream and never see a provider payload.
 */

import {
  createLoyaltySystem,
  createProgressionEngine,
  initialProgression,
  levelForXp,
  type Award,
  type ProgressionEngine,
  type ProgressionResult,
  type ProgressionStore,
  type RoundEvent,
} from "@rgs/engine";
import type { PlayerProgression } from "@rgs/shared";

export class Engine {
  constructor(
    private readonly engine: ProgressionEngine,
    private readonly store: ProgressionStore,
  ) {}

  async get(userId: string): Promise<PlayerProgression> {
    const stored = await this.store.load(userId);
    if (!stored) return initialProgression(userId);
    // Level is always re-derived from xp, never trusted from storage.
    return {
      userId,
      xp: stored.xp,
      level: levelForXp(stored.xp),
      rounds: stored.rounds,
      wageredMinor: stored.wageredMinor,
      wonMinor: stored.wonMinor,
    };
  }

  /** Called by the settle core once, after money has posted. */
  handle(event: RoundEvent): Promise<ProgressionResult> {
    return this.engine.processRound(event);
  }

  subscribe(fn: (event: RoundEvent, award: Award) => void): () => void {
    return this.engine.subscribe(fn);
  }
}

/** Production wiring: progression engine + the loyalty tier system. */
export function createEngine(store: ProgressionStore): Engine {
  return new Engine(
    createProgressionEngine({ store, systems: [createLoyaltySystem()] }),
    store,
  );
}
