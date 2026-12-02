/**
 * Pluggable progression persistence. The engine ships a memory store for
 * tests/embedders; the server injects a Postgres-backed one.
 */

import type { Minor } from "@rgs/shared";

export interface ProgressionState {
  xp: number;
  level: number;
  rounds: number;
  wageredMinor: Minor;
  wonMinor: Minor;
  updatedAt: string;
}

export interface ProgressionDelta {
  xpGained: number;
  rounds: number;
  wageredMinor: Minor;
  wonMinor: Minor;
}

export interface ProgressionStore {
  load(userId: string): Promise<ProgressionState | null>;
  /**
   * Atomically add one round's delta, creating the row when missing (even
   * for an all-zero delta). Returns the committed state. Concurrent rounds
   * cannot lose updates the way load/save read-modify-write can.
   *
   * Note: the stored `level` is informational only — the engine re-derives
   * the level from the committed xp total on every round.
   */
  recordRound(userId: string, delta: ProgressionDelta): Promise<ProgressionState>;
}

export function createMemoryProgressionStore(): ProgressionStore {
  const map = new Map<string, ProgressionState>();
  return {
    load: async (userId: string) => {
      const s = map.get(userId);
      return s ? { ...s } : null;
    },
    recordRound: async (userId: string, delta: ProgressionDelta) => {
      const prev = map.get(userId) ?? {
        xp: 0,
        level: 1,
        rounds: 0,
        wageredMinor: 0,
        wonMinor: 0,
        updatedAt: new Date(0).toISOString(),
      };
      const next: ProgressionState = {
        xp: prev.xp + delta.xpGained,
        level: prev.level,
        rounds: prev.rounds + delta.rounds,
        wageredMinor: prev.wageredMinor + delta.wageredMinor,
        wonMinor: prev.wonMinor + delta.wonMinor,
        updatedAt: new Date().toISOString(),
      };
      map.set(userId, next);
      return { ...next };
    },
  };
}
