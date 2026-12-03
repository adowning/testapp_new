/**
 * Store staging transitions: REST spins deduct at once and count the win in
 * on the fixed delay; rapid spins converge to the latest truth; big-win
 * pushes stretch a pending Thunderkick tail.
 *
 * The store module is loaded dynamically on purpose: it pulls the typed API
 * client, which reads `window`/`localStorage` at import time, so the stubs
 * below must be installed before the module first evaluates — a static
 * import would hoist above them.
 */

import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

// The store pulls the typed API client, which reads `window` and
// `localStorage` at import time — stub both before importing it.
(globalThis as Record<string, unknown>).window ??= {
  location: { origin: "http://localhost:3000" },
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
(globalThis as Record<string, unknown>).localStorage ??= {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

const store = await import("../src/stores/session");
const pure = await import("../src/lib/displayBalance");

function loginAs(balanceMinor: number): void {
  store.state.user = { id: "u-test", username: "test", balanceMinor, currency: "EUR" };
}

beforeEach(() => {
  jest.useFakeTimers();
  store.releaseStage();
  loginAs(500_000);
});

afterEach(() => {
  store.releaseStage();
  jest.useRealTimers();
});

describe("REST-panel staging", () => {
  test("a winning spin shows B-S at once, truth after the delay", () => {
    store.restSpinStart();
    // The push is authoritative settlement: B-S+W lands, win withheld.
    store.applyPushBalance(499_100, 200);
    expect(store.displayBalance.value).toBe(498_900);

    store.restSpinSettled();
    jest.advanceTimersByTime(pure.REST_WIN_DELAY_MS - 1);
    expect(store.displayBalance.value).toBe(498_900);
    jest.advanceTimersByTime(1);
    expect(store.displayBalance.value).toBe(499_100);
  });

  test("a losing spin shows B-S immediately, as today", () => {
    store.restSpinStart();
    store.applyPushBalance(498_900, 0);
    expect(store.displayBalance.value).toBe(498_900);
    store.restSpinSettled();
    jest.advanceTimersByTime(pure.REST_WIN_DELAY_MS);
    expect(store.displayBalance.value).toBe(498_900);
  });

  test("rapid spins never strand a hold: latest truth wins", () => {
    store.restSpinStart();
    store.applyPushBalance(499_100, 200);
    store.restSpinSettled();
    // Second spin starts before the first delay fires: the first hold
    // closes, the second takes over.
    store.restSpinStart();
    store.applyPushBalance(498_300, 0);
    store.restSpinSettled();
    jest.advanceTimersByTime(pure.REST_WIN_DELAY_MS);
    expect(store.displayBalance.value).toBe(498_300);
    expect(store.state.stage).toEqual(pure.emptyStage());
  });

  test("a spin with no push still converges on its timer", () => {
    store.restSpinStart();
    store.state.user!.balanceMinor = 499_000;
    store.restSpinSettled();
    jest.advanceTimersByTime(pure.REST_WIN_DELAY_MS);
    expect(store.displayBalance.value).toBe(499_000);
    expect(store.state.stage).toEqual(pure.emptyStage());
  });
});

describe("big-win tail stretch", () => {
  test("a big-win push extends a pending Thunderkick tail", () => {
    store.roundStarted();
    // Base tail pending; the big push arrives mid-celebration and restarts
    // the clock with the long tail.
    store.scheduleStagedRelease(pure.TK_PRESENTATION_TAIL_MS);
    jest.advanceTimersByTime(pure.TK_PRESENTATION_TAIL_MS - 500);
    store.applyPushBalance(509_000, 1_000, 100);
    expect(store.state.stage.big).toBe(true);
    expect(store.displayBalance.value).toBe(508_000);
    // Past when the base tail would have fired: still holding B-S.
    jest.advanceTimersByTime(1_000);
    expect(store.displayBalance.value).toBe(508_000);
    // The stretched tail releases 6.5s after the big push, not before.
    jest.advanceTimersByTime(pure.TK_BIG_WIN_EXTRA_MS + pure.TK_PRESENTATION_TAIL_MS - 1_001);
    expect(store.displayBalance.value).toBe(508_000);
    jest.advanceTimersByTime(1);
    expect(store.displayBalance.value).toBe(509_000);
  });

  test("a small-win push leaves the pending tail alone", () => {
    store.roundStarted();
    store.scheduleStagedRelease(pure.TK_PRESENTATION_TAIL_MS);
    store.applyPushBalance(500_280, 280, 100);
    expect(store.state.stage.big).toBe(false);
    jest.advanceTimersByTime(pure.TK_PRESENTATION_TAIL_MS);
    expect(store.displayBalance.value).toBe(500_280);
  });
});

describe("opener stake hold", () => {
  test("a stake_hold deducts upfront; the terminal push stages the win behind the celebration", () => {
    store.roundStarted();
    // Opener named a 100 stake, nothing settled: header shows B-S at once.
    store.applyStakeHold(100);
    expect(store.displayBalance.value).toBe(499_900);
    // Terminal settles B-S+W: no jump — the win stages behind the tail.
    store.applyPushBalance(500_160, 260, 100);
    expect(store.displayBalance.value).toBe(499_900);
    store.roundFinished();
    expect(store.displayBalance.value).toBe(500_160);
  });

  test("a hold without any round signal still converges on the release timeout", () => {
    store.applyStakeHold(100);
    expect(store.displayBalance.value).toBe(499_900);
    jest.advanceTimersByTime(pure.STAGE_RELEASE_TIMEOUT_MS);
    expect(store.displayBalance.value).toBe(500_000);
  });

  test("a malformed hold leaves the header on truth", () => {
    store.roundStarted();
    store.applyStakeHold(null);
    expect(store.displayBalance.value).toBe(500_000);
  });
});
