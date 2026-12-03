/**
 * Header balance staging (pure): deduct the stake the moment a round starts,
 * count the win in when the game's celebration ends — without ever showing
 * money the server didn't confirm.
 *
 * The server still settles instantly and stays the only source of truth; this
 * only times the header's convergence to it. Two display-only holds:
 *   - `heldStake`: the opener leg named the stake but settled nothing (a
 *     multi-leg celebration is running). Shown as spent upfront; replaced by
 *     the win hold when the terminal leg settles.
 *   - `withheld`: the terminal leg settled a win while a round is in flight;
 *     held back for the finish signal.
 * Feed it round-lifecycle timing plus every push:
 *   - a win push while a round is in flight withholds the win from display;
 *   - the finish signal (or a release) drops every hold and shows truth.
 *
 * Invariants (all pinned below in tests, none negotiable):
 *   - shown <= truth, always — the display may lag reality, never lead it;
 *   - any release converges to the latest truth, never an older reading;
 *   - malformed wins/holds fail open to instant truth, never to a stuck header.
 */

import type { Minor } from "@rgs/shared";

export interface StageState {
  /** Rounds with a seen `pre_play`/`roundstarted` and no finish yet (autospin overlaps). */
  inflight: number;
  /** Win currently withheld from display, or null when showing truth. */
  withheld: Minor | null;
  /** The withheld win cleared the big-win multiple: run the long tail. */
  big: boolean;
  /** Opener-named stake shown as spent until the terminal leg settles. */
  heldStake: Minor;
}

export function emptyStage(): StageState {
  return { inflight: 0, withheld: null, big: false, heldStake: 0 };
}

/**
 * Release wait: beyond the longest animation observed on any title (Plinko's
 * ~18s ball drop). A missing finish signal degrades to today's instant
 * header after this, never to a stuck one.
 */
export const STAGE_RELEASE_TIMEOUT_MS = 25_000;

/**
 * Thunderkick presentation tail: Thunderkick emits no animation-end signal
 * (no `roundended`/`wpcomplete` on wins or losses, vanilla or S1), so the
 * header releases this long after the last `spinended`. Measured ~3.5s from
 * final reel stop to cash settle on a small Esqueleto win; big-win
 * celebrations may outlast it, hence the big-win extra below. Each new leg
 * cancels a pending tail, so respin chains release once, at the end.
 */
export const TK_PRESENTATION_TAIL_MS = 3_500;

/** A win at or above this multiple of the stake outlasts the base tail. */
export const TK_BIG_WIN_MULTIPLE = 10;

/**
 * Big-win extra tail: no end-of-celebration event exists in the shell
 * vocabulary (identical eventids on wins up to 2.8x observed live), so a
 * big win holds B-S this much past the base tail instead of flashing
 * truth mid-celebration.
 */
export const TK_BIG_WIN_EXTRA_MS = 3_000;

/**
 * REST-panel win delay: REST spins drive no game animation, so the win
 * counts in on this fixed timer after the response deducts the stake.
 */
export const REST_WIN_DELAY_MS = 3_500;

/** The header number: truth minus any held stake and withheld win, floored at zero. */
export function stageShown(truth: Minor, s: StageState): Minor {
  if (s.withheld === null && s.heldStake === 0) return truth;
  return Math.max(0, truth - (s.withheld ?? 0) - s.heldStake);
}

/** An in-game round started animating. A pending opener hold survives: the round it names is the one starting. */
export function stageRoundStart(s: StageState): StageState {
  return { inflight: s.inflight + 1, withheld: s.withheld, big: s.big, heldStake: s.heldStake };
}

/** An in-game round finished celebrating; release the holds when none remain. */
export function stageRoundFinish(s: StageState): StageState {
  const inflight = Math.max(0, s.inflight - 1);
  const released = inflight === 0;
  return {
    inflight,
    withheld: released ? null : s.withheld,
    big: released ? false : s.big,
    heldStake: released ? 0 : s.heldStake,
  };
}

/**
 * Thunderkick release delay for the current hold: big wins run the base
 * tail plus the big-win extra, everything else the measured base tail.
 */
export function stageTailMs(s: StageState): number {
  return s.big ? TK_PRESENTATION_TAIL_MS + TK_BIG_WIN_EXTRA_MS : TK_PRESENTATION_TAIL_MS;
}

/** A win at/above the big-win multiple of its stake — needs a stake to say. */
export function isBigWin(winMinor: number, stakeMinor: number | null): boolean {
  return (
    stakeMinor !== null &&
    Number.isSafeInteger(stakeMinor) &&
    stakeMinor > 0 &&
    winMinor >= stakeMinor * TK_BIG_WIN_MULTIPLE
  );
}

/**
 * A `balance_change` push arrived: the round settled, so any opener hold for
 * it is realized in the truth now. A positive win while a round is in flight
 * is held for the finish signal; anything else (losses, idle pushes,
 * malformed wins) shows truth at once. The stake rides along so a big win
 * can take the long tail; without one every win takes the base tail.
 */
export function stagePush(
  s: StageState,
  winMinor: number | null,
  stakeMinor: number | null = null,
): StageState {
  if (
    typeof winMinor === "number" && Number.isSafeInteger(winMinor) && winMinor > 0 &&
    s.inflight > 0
  ) {
    return { inflight: s.inflight, withheld: winMinor, big: isBigWin(winMinor, stakeMinor), heldStake: 0 };
  }
  return { inflight: s.inflight, withheld: null, big: false, heldStake: 0 };
}

/**
 * A `stake_hold` push arrived: the opener leg named this round's stake but
 * settled nothing (a multi-leg celebration is starting). Show it as spent
 * until the terminal `balance_change` replaces the hold. Malformed holds
 * are ignored (fail open to truth); the release timeout still bounds a hold
 * whose round never reports back.
 */
export function stageStakeHold(s: StageState, stakeMinor: number | null): StageState {
  if (
    typeof stakeMinor !== "number" || !Number.isSafeInteger(stakeMinor) || stakeMinor <= 0
  ) {
    return s;
  }
  return { ...s, heldStake: stakeMinor };
}

/** Drop all staging (timeout, panel close, logout, game switch): show truth. */
export function stageRelease(s: StageState): StageState {
  return { inflight: 0, withheld: null, big: false, heldStake: 0 };
}
