/**
 * Player-progression engine.
 *
 * Every spin is normalized into `NormalizedRound` before anything touches it,
 * so the engine never sees a provider-specific payload and never learns a
 * provider exists. Additional systems (loyalty, missions, jackpots) tag on as
 * consumers of the same `RoundEvent` stream — see `./systems.ts`.
 *
 * Pure and synchronous at the core: the ledger settle is authoritative for
 * money, this only derives progression from it. Persistence is a
 * `ProgressionStore` (async, atomic `recordRound`) injected by the server —
 * memory for tests, Postgres in production.
 *
 * Browser-safe: this package imports only *types* from `@rgs/shared`, so the
 * client can reuse the XP curve and loyalty tiers at runtime without pulling
 * in server-only modules.
 */

import type { Minor } from "@rgs/shared";
import type {
  PlayerProgression,
  RoundEvent,
  SettlementResult,
} from "@rgs/shared";
import type { ProgressionStore } from "./store";
import { runSystems, type EngineSystem } from "./systems";

export interface ProgressionConfig {
  /** XP per whole currency unit wagered (minor units → xp). */
  xpPerWageredMinor: number;
  /** XP awarded per completed round regardless of stake. */
  xpPerRound: number;
  /** XP required to reach level N is `xpForLevel(N) - xpForLevel(N-1)`. */
  levelXpBase: number;
  levelXpGrowth: number;
  /** Cap so a single absurd round can't jump a player to max level. */
  maxXpPerRound: number;
}

export const DEFAULT_PROGRESSION: ProgressionConfig = {
  // 1 XP per 1.00 EUR wagered (100 minor units), min 1 XP per round.
  xpPerWageredMinor: 1 / 100,
  xpPerRound: 1,
  levelXpBase: 100,
  levelXpGrowth: 1.35,
  maxXpPerRound: 500,
};

/** Total XP needed to reach `level` (1-based). Level 1 costs nothing. */
export function xpToReachLevel(level: number, cfg: ProgressionConfig = DEFAULT_PROGRESSION): number {
  if (level <= 1) return 0;
  let total = 0;
  for (let l = 2; l <= level; l++) {
    total += Math.round(cfg.levelXpBase * cfg.levelXpGrowth ** (l - 2));
  }
  return total;
}

/** Level for a cumulative XP total. */
export function levelForXp(xp: number, cfg: ProgressionConfig = DEFAULT_PROGRESSION): number {
  let level = 1;
  while (xpToReachLevel(level + 1, cfg) <= xp && level < 99) level++;
  return level;
}

export interface Award {
  xp: number;
  leveledUp: boolean;
  newLevel: number;
}

/**
 * XP for one round. Only TERMINAL rounds award — a non-terminal leg is a
 * partial of the same round and must not be counted again.
 */
export function xpForRound(stakeMinor: Minor, cfg: ProgressionConfig = DEFAULT_PROGRESSION): number {
  const fromStake = Math.floor(stakeMinor * cfg.xpPerWageredMinor);
  const raw = cfg.xpPerRound + Math.max(0, fromStake);
  return Math.min(cfg.maxXpPerRound, Math.max(cfg.xpPerRound, raw));
}

/** Apply one settled round to a progression record (pure, in-memory). */
export function applyRound(
  current: PlayerProgression | null,
  event: RoundEvent,
  cfg: ProgressionConfig = DEFAULT_PROGRESSION,
): { progression: PlayerProgression; award: Award } {
  const base: PlayerProgression = current ?? {
    userId: event.userId,
    xp: 0,
    level: 1,
    rounds: 0,
    wageredMinor: 0,
    wonMinor: 0,
  };

  const { settlement } = event;
  const terminal = event.round.terminal;
  const xpGain = terminal ? xpForRound(settlement.stakeMinor, cfg) : 0;
  const xp = base.xp + xpGain;
  const level = levelForXp(xp, cfg);

  const progression: PlayerProgression = {
    userId: event.userId,
    xp,
    level,
    rounds: base.rounds + (terminal ? 1 : 0),
    wageredMinor: base.wageredMinor + settlement.stakeMinor,
    wonMinor: base.wonMinor + settlement.winMinor,
  };

  return {
    progression,
    award: { xp: xpGain, leveledUp: level > base.level, newLevel: level },
  };
}

/** Convenience: build a zeroed progression record for a new user. */
export function initialProgression(userId: string): PlayerProgression {
  return { userId, xp: 0, level: 1, rounds: 0, wageredMinor: 0, wonMinor: 0 };
}

/**
 * The engine hook every new system tags onto. Systems receive the same
 * normalized stream and never see a provider payload.
 */
export type EngineSubscriber = (event: RoundEvent, award: Award) => void;

export interface ProgressionResult {
  progression: PlayerProgression;
  award: Award;
  /** Per-system outputs keyed by system id. */
  systems: Record<string, unknown>;
}

export interface ProgressionEngine {
  processRound(event: RoundEvent): Promise<ProgressionResult>;
  registerSystem(system: EngineSystem): void;
  subscribe(fn: EngineSubscriber): () => void;
  readonly systems: readonly EngineSystem[];
}

export function createProgressionEngine(opts: {
  store: ProgressionStore;
  systems?: EngineSystem[];
  config?: ProgressionConfig;
}): ProgressionEngine {
  const cfg = opts.config ?? DEFAULT_PROGRESSION;
  const systems: EngineSystem[] = [...(opts.systems ?? [])];
  const subscribers: EngineSubscriber[] = [];

  return {
    get systems() {
      return systems;
    },
    registerSystem(system: EngineSystem): void {
      if (systems.some((s) => s.id === system.id)) {
        throw new Error(`engine: system already registered: ${system.id}`);
      }
      systems.push(system);
    },
    subscribe(fn: EngineSubscriber): () => void {
      subscribers.push(fn);
      return () => {
        const i = subscribers.indexOf(fn);
        if (i >= 0) subscribers.splice(i, 1);
      };
    },
    /**
     * Idempotent: re-processing a duplicate settlement awards nothing, stores
     * nothing, and notifies nobody — the ledger already booked it.
     */
    async processRound(event: RoundEvent): Promise<ProgressionResult> {
      if (event.settlement.duplicate) {
        const stored = await opts.store.load(event.userId);
        const progression: PlayerProgression = stored
          ? {
              userId: event.userId,
              xp: stored.xp,
              level: levelForXp(stored.xp, cfg),
              rounds: stored.rounds,
              wageredMinor: stored.wageredMinor,
              wonMinor: stored.wonMinor,
            }
          : initialProgression(event.userId);
        return {
          progression,
          award: { xp: 0, leveledUp: false, newLevel: progression.level },
          systems: {},
        };
      }
      const terminal = event.round.terminal;
      const xpGained = terminal ? xpForRound(event.settlement.stakeMinor, cfg) : 0;
      // Atomic path: the committed total is authoritative, so the pre-award
      // value is `total - gained` and no read window exists. Level is always
      // re-derived from the committed total, never trusted from storage.
      const committed = await opts.store.recordRound(event.userId, {
        xpGained,
        rounds: terminal ? 1 : 0,
        wageredMinor: event.settlement.stakeMinor,
        wonMinor: event.settlement.winMinor,
      });
      const xp = committed.xp;
      const level = levelForXp(xp, cfg);
      const leveledUp = level > levelForXp(xp - xpGained, cfg);
      const progression: PlayerProgression = {
        userId: event.userId,
        xp,
        level,
        rounds: committed.rounds,
        wageredMinor: committed.wageredMinor,
        wonMinor: committed.wonMinor,
      };
      const award: Award = { xp: xpGained, leveledUp, newLevel: level };
      const collected = await runSystems(systems, event, { xp, level, leveledUp, xpGained });
      for (const fn of subscribers) fn(event, award);
      return { progression, award, systems: collected };
    },
  };
}

export type { RoundEvent, SettlementResult };
