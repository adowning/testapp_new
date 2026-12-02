/**
 * Engine tests: the XP curve, atomic progression, system isolation, and the
 * loyalty tier system.
 *
 * The pure-curve tests moved here verbatim from `packages/shared` when the
 * engine became its own package — the numbers are the contract.
 */

import { describe, expect, it } from "bun:test";
import {
  applyRound,
  createLoyaltySystem,
  createMemoryProgressionStore,
  createProgressionEngine,
  DEFAULT_PROGRESSION,
  initialProgression,
  levelForXp,
  tierForXp,
  xpForRound,
  type RoundContext,
} from "@rgs/engine";
import type { RoundEvent } from "@rgs/shared";

function roundEvent(stakeMinor: number, winMinor: number, terminal = true): RoundEvent {
  return {
    userId: "u1",
    round: {
      providerId: "thunderkick",
      gameId: "g",
      roundId: "r",
      currency: "EUR",
      terminal,
      stakeMinor,
      winMinor,
      anchor: "a",
      refs: [],
    },
    settlement: {
      userId: "u1",
      roundId: "r",
      providerId: "thunderkick",
      gameId: "g",
      currency: "EUR",
      stakeMinor,
      winMinor,
      netMinor: winMinor - stakeMinor,
      balanceAfter: 0,
      duplicate: false,
    },
  };
}

describe("progression curve", () => {
  it("awards XP from wagered amount plus a per-round bonus", () => {
    // 1000 minor wagered → 1000/100 = 10 xp, plus DEFAULT.xpPerRound (1).
    expect(xpForRound(1_000)).toBe(10 + DEFAULT_PROGRESSION.xpPerRound);
  });

  it("levels up and carries the threshold forward", () => {
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(DEFAULT_PROGRESSION.levelXpBase)).toBe(2);
    const { progression, award } = applyRound(
      initialProgression("u1"),
      roundEvent(0, 0),
      DEFAULT_PROGRESSION,
    );
    expect(progression.level).toBe(1);
    expect(award.leveledUp).toBe(false);
  });

  it("counts every applied round", () => {
    let current = initialProgression("u1");
    const first = applyRound(current, roundEvent(500, 0), DEFAULT_PROGRESSION);
    const second = applyRound(first.progression, roundEvent(500, 0), DEFAULT_PROGRESSION);
    expect(first.progression.rounds).toBe(1);
    expect(second.progression.rounds).toBe(2);
  });

  it("caps a single round's XP", () => {
    // An absurd stake must not buy the whole ladder in one spin.
    const { award } = applyRound(initialProgression("u1"), roundEvent(10_000_000, 0), DEFAULT_PROGRESSION);
    expect(award.xp).toBeLessThanOrEqual(DEFAULT_PROGRESSION.maxXpPerRound);
  });
});

describe("progression engine", () => {
  it("persists progression and notifies subscribers once per round", async () => {
    const engine = createProgressionEngine({ store: createMemoryProgressionStore() });
    const seen: string[] = [];
    engine.subscribe((event) => {
      seen.push(event.round.roundId);
    });
    const out = await engine.processRound(roundEvent(1_000, 0));
    expect(out.progression.rounds).toBe(1);
    expect(out.progression.wageredMinor).toBe(1_000);
    expect(out.award.xp).toBe(10 + DEFAULT_PROGRESSION.xpPerRound);
    expect(seen).toEqual(["r"]);
  });

  it("awards nothing on a duplicate settlement", async () => {
    const engine = createProgressionEngine({ store: createMemoryProgressionStore() });
    await engine.processRound(roundEvent(1_000, 0));
    const dup = roundEvent(1_000, 0);
    dup.settlement.duplicate = true;
    const out = await engine.processRound(dup);
    expect(out.award.xp).toBe(0);
    expect(out.progression.rounds).toBe(1);
  });

  it("isolates a throwing system so it can never break the round", async () => {
    const engine = createProgressionEngine({
      store: createMemoryProgressionStore(),
      systems: [
        {
          id: "boom",
          onRound(): unknown {
            throw new Error("kaput");
          },
        },
        createLoyaltySystem(),
      ],
    });
    const out = await engine.processRound(roundEvent(1_000, 0));
    expect(out.systems["boom"]).toEqual({ error: "kaput" });
    expect(out.systems["loyalty"]).toEqual({ tier: "bronze", points: out.progression.xp });
    expect(out.progression.rounds).toBe(1);
  });

  it("rejects a duplicate system registration", () => {
    const engine = createProgressionEngine({ store: createMemoryProgressionStore() });
    engine.registerSystem(createLoyaltySystem());
    expect(() => engine.registerSystem(createLoyaltySystem())).toThrow();
  });
});

describe("loyalty tiers", () => {
  it("maps lifetime XP onto bronze/silver/gold", () => {
    expect(tierForXp(0)).toBe("bronze");
    expect(tierForXp(499)).toBe("bronze");
    expect(tierForXp(500)).toBe("silver");
    expect(tierForXp(1999)).toBe("silver");
    expect(tierForXp(2000)).toBe("gold");
  });

  it("mirrors lifetime XP as loyalty points", () => {
    const ctx: RoundContext = { xp: 750, level: 3, leveledUp: false, xpGained: 11 };
    expect(createLoyaltySystem().onRound(roundEvent(100, 0), ctx)).toEqual({
      tier: "silver",
      points: 750,
    });
  });
});
