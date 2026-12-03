/**
 * Display-balance staging: the header deducts the stake at once and counts
 * the win in on the game's finish signal — without ever leading the truth.
 */

import { describe, expect, test } from "bun:test";
import {
  emptyStage,
  isBigWin,
  stagePush,
  stageRelease,
  stageRoundFinish,
  stageRoundStart,
  stageShown,
  stageStakeHold,
  stageTailMs,
  STAGE_RELEASE_TIMEOUT_MS,
  TK_BIG_WIN_EXTRA_MS,
  TK_BIG_WIN_MULTIPLE,
  TK_PRESENTATION_TAIL_MS,
} from "../src/lib/displayBalance";

describe("stageShown", () => {
  test("shows truth when nothing is withheld, truth-minus-win when staging", () => {
    expect(stageShown(1000, emptyStage())).toBe(1000);
    const staged = stagePush(stageRoundStart(emptyStage()), 120);
    expect(stageShown(1000, staged)).toBe(880);
  });

  test("never shows a negative, even on impossible data", () => {
    const staged = stagePush(stageRoundStart(emptyStage()), 2000);
    expect(stageShown(1000, staged)).toBe(0);
  });
});

describe("staging lifecycle", () => {
  test("win push while in flight holds; finish releases to latest truth", () => {
    let s = emptyStage();
    s = stageRoundStart(s);
    s = stagePush(s, 120);
    expect(stageShown(1000, s)).toBe(880);
    // A newer truth reading converges the release target, not an old one.
    s = stageRoundFinish(s);
    expect(stageShown(1120, s)).toBe(1120);
  });

  test("losses and idle pushes show truth at once", () => {
    const flying = stageRoundStart(emptyStage());
    expect(stageShown(980, stagePush(flying, 0)).valueOf()).toBe(980);
    expect(stageShown(1000, stagePush(emptyStage(), 120))).toBe(1000);
    expect(stageShown(1000, stagePush(flying, null))).toBe(1000);
  });

  test("malformed wins fail open to instant truth", () => {
    const flying = stageRoundStart(emptyStage());
    for (const bad of [Number.NaN, -5, 2.5, Number.POSITIVE_INFINITY]) {
      expect(stageShown(1000, stagePush(flying, bad))).toBe(1000);
    }
  });

  test("overlapping rounds release only when the last one finishes", () => {
    let s = stageRoundStart(stageRoundStart(emptyStage()));
    s = stagePush(s, 50);
    expect(stageShown(1000, s)).toBe(950);
    s = stageRoundFinish(s);
    expect(stageShown(1000, s)).toBe(950);
    s = stageRoundFinish(s);
    expect(stageShown(1000, s)).toBe(1000);
  });

  test("stray finishes never drive the count negative", () => {
    expect(stageRoundFinish(emptyStage())).toEqual(emptyStage());
  });

  test("release drops everything: timeout, panel close, logout", () => {
    const staged = stagePush(stageRoundStart(emptyStage()), 50);
    expect(stageRelease(staged)).toEqual(emptyStage());
    expect(stageShown(1000, stageRelease(staged))).toBe(1000);
  });

  test("release timeout outlives the longest observed animation (~18s Plinko)", () => {
    expect(STAGE_RELEASE_TIMEOUT_MS).toBeGreaterThan(20_000);
  });

  test("thunderkick tail matches the measured presentation (~3.5s past reel stop)", () => {
    expect(TK_PRESENTATION_TAIL_MS).toBe(3_500);
  });
});

describe("big-win tail", () => {
  test("big wins take the base tail plus the agreed extra", () => {
    expect(TK_BIG_WIN_MULTIPLE).toBe(10);
    expect(TK_BIG_WIN_EXTRA_MS).toBe(3_000);
    expect(stageTailMs(emptyStage())).toBe(TK_PRESENTATION_TAIL_MS);
    const big = stagePush(stageRoundStart(emptyStage()), 1000, 100);
    expect(stageTailMs(big)).toBe(TK_PRESENTATION_TAIL_MS + TK_BIG_WIN_EXTRA_MS);
  });

  test("flags wins at or above ten times the stake", () => {
    expect(isBigWin(1000, 100)).toBe(true);
    expect(isBigWin(5000, 100)).toBe(true);
    expect(isBigWin(999, 100)).toBe(false);
    expect(isBigWin(0, 100)).toBe(false);
  });

  test("needs a sane stake: none, zero, or malformed never counts as big", () => {
    for (const stake of [null, 0, -100, 2.5, Number.NaN]) {
      expect(isBigWin(10_000, stake)).toBe(false);
    }
  });

  test("small wins withhold without the big flag", () => {
    const s = stagePush(stageRoundStart(emptyStage()), 280, 100);
    expect(s.withheld).toBe(280);
    expect(s.big).toBe(false);
    expect(stageTailMs(s)).toBe(TK_PRESENTATION_TAIL_MS);
  });

  test("big flag clears on release and on finish", () => {
    const big = stagePush(stageRoundStart(emptyStage()), 1000, 100);
    expect(big.big).toBe(true);
    expect(stageRelease(big)).toEqual(emptyStage());
    expect(stageRoundFinish(big).big).toBe(false);
    expect(stageShown(2000, stageRoundFinish(big))).toBe(2000);
  });

  test("a later small push replaces a big hold", () => {
    let s = stagePush(stageRoundStart(emptyStage()), 1000, 100);
    s = stagePush({ ...s }, 50, 100);
    expect(s).toEqual({ inflight: 1, withheld: 50, big: false, heldStake: 0 });
  });
});

describe("stake hold", () => {
  test("an opener hold deducts the stake upfront, before anything settles", () => {
    let s = stageRoundStart(emptyStage());
    s = stageStakeHold(s, 100);
    // Truth hasn't moved (nothing settled), but the header shows B-S.
    expect(stageShown(500_000, s)).toBe(499_900);
  });

  test("the terminal push replaces the hold with the win staging", () => {
    let s = stageStakeHold(stageRoundStart(emptyStage()), 100);
    expect(stageShown(500_000, s)).toBe(499_900);
    // Terminal settles B-S+W: withhold the win, keep showing B-S, no jump.
    s = stagePush(s, 260, 100);
    expect(stageShown(500_160, s)).toBe(499_900);
    s = stageRoundFinish(s);
    expect(stageShown(500_160, s)).toBe(500_160);
  });

  test("a losing terminal clears the hold and shows truth at once", () => {
    let s = stageStakeHold(stageRoundStart(emptyStage()), 100);
    s = stagePush(s, 0, 100);
    expect(stageShown(499_900, s)).toBe(499_900);
  });

  test("a hold survives the round-started signal that follows it", () => {
    // The server's hold can beat the shell's `roundstarted` postMessage.
    let s = stageStakeHold(emptyStage(), 100);
    s = stageRoundStart(s);
    expect(stageShown(500_000, s)).toBe(499_900);
  });

  test("finish and release drop the hold; malformed holds are ignored", () => {
    let s = stageStakeHold(stageRoundStart(emptyStage()), 100);
    expect(stageShown(500_000, stageRoundFinish(s))).toBe(500_000);
    s = stageStakeHold(stageRoundStart(emptyStage()), 100);
    expect(stageShown(500_000, stageRelease(s))).toBe(500_000);
    for (const bad of [null, 0, -100, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(stageStakeHold(stageRoundStart(emptyStage()), bad)).toEqual(
        stageRoundStart(emptyStage()),
      );
    }
  });

  test("shown never leads the truth, even with both holds stacked", () => {
    // A terminal win push clears the opener hold (never double-counts it).
    const s = stagePush(stageStakeHold(stageRoundStart(emptyStage()), 100), 2000, 100);
    expect(stageShown(1000, s)).toBe(0);
  });
});
