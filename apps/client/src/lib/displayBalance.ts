/**
 * Header balance staging (pure): deduct the stake the moment a round starts,
 * count the win in when the game's celebration ends — without ever showing
 * money the server didn't confirm.
 *
 * The server still settles instantly and stays the only source of truth; this
 * only times the header's convergence to it. Feed it round-lifecycle timing
 * (the shell forwarder's `pre_play` / `finish_round_animations`) plus the
 * win on each `balance_change` push:
 *   - a win push while a round is in flight withholds the win from display;
 *   - the finish signal (or a release) drops the hold and shows truth.
 *
 * Invariants (all pinned below in tests, none negotiable):
 *   - shown <= truth, always — the display may lag reality, never lead it;
 *   - any release converges to the latest truth, never an older reading;
 *   - malformed wins fail open to instant truth, never to a stuck header.
 */

import type { Minor } from "@rgs/shared";

export interface StageState {
  /** Rounds with a seen `pre_play` and no finish yet (autospin overlaps). */
  inflight: number;
  /** Win currently withheld from display, or null when showing truth. */
  withheld: Minor | null;
}

export function emptyStage(): StageState {
  return { inflight: 0, withheld: null };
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
 * celebrations may outlast it and release slightly early (bounded: still
 * seconds later than instant-at-response). Each new `spinstarted` cancels a
 * pending tail, so respin chains release once, at the end.
 */
export const TK_PRESENTATION_TAIL_MS = 3_500;

/** The header number: truth minus any withheld win, floored at zero. */
export function stageShown(truth: Minor, s: StageState): Minor {
  if (s.withheld === null) return truth;
  return Math.max(0, truth - s.withheld);
}

/** An in-game round started animating. */
export function stageRoundStart(s: StageState): StageState {
  return { inflight: s.inflight + 1, withheld: s.withheld };
}

/** An in-game round finished celebrating; release the hold when none remain. */
export function stageRoundFinish(s: StageState): StageState {
  const inflight = Math.max(0, s.inflight - 1);
  return { inflight, withheld: inflight === 0 ? null : s.withheld };
}

/**
 * A `balance_change` push arrived. A positive win while a round is in flight
 * is held for the finish signal; anything else (losses, idle pushes,
 * malformed wins) shows truth at once.
 */
export function stagePush(s: StageState, winMinor: number | null): StageState {
  if (
    typeof winMinor === "number" && Number.isSafeInteger(winMinor) && winMinor > 0 &&
    s.inflight > 0
  ) {
    return { inflight: s.inflight, withheld: winMinor };
  }
  return { inflight: s.inflight, withheld: null };
}

/** Drop all staging (timeout, panel close, logout, game switch): show truth. */
export function stageRelease(s: StageState): StageState {
  return { inflight: 0, withheld: null };
}
