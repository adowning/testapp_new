/**
 * The settle core — the one place money moves.
 *
 * Order is fixed and non-negotiable:
 *   1. check local balance against the normalized stake
 *   2. adapter built the upstream call (already done: `upstream`)
 *   3. adapter parsed the provider reply into a `NormalizedRound`
 *   4. settle the ledger from that normalized round
 *   5. hand the round to the progression engine
 *
 * Non-terminal and review-flagged rounds never reach step 4 — they are logged
 * with their provenance trail and the wallet is untouched.
 */

import type {
  GatewayContext,
  Minor,
  NormalizedRound,
  RoundEvent,
  SettlementResult,
} from "@rgs/shared";
import type { Award, ProgressionResult } from "@rgs/engine";
import { insufficientFunds } from "@rgs/shared";
import type { Ledger, RoundLog } from "./store";
import type { Engine } from "./engineAdapter";

export interface SettleDeps {
  ledger: Ledger;
  roundLog: RoundLog;
  engine: Engine;
}

export interface SettleOutcome {
  round: NormalizedRound;
  settlement: SettlementResult;
  /** Present only when a terminal round actually posted (never on replay). */
  progression?: ProgressionResult["progression"];
  award?: Award;
}

/**
 * Settle one normalized round.
 *
 * @throws insufficientFunds when the wallet cannot cover the stake. The
 *         provider has ALREADY been called at this point, which is why the
 *         balance check happens before `upstream` in the gateway, not here.
 */
export async function settleRound(
  userId: string,
  round: NormalizedRound,
  deps: SettleDeps,
): Promise<SettleOutcome> {
  const { ledger, roundLog, engine } = deps;

  // Review rounds: no posting at all, just a trail.
  if (!round.terminal || round.review === true) {
    const balanceAfter = await ledger.balance(userId);
    await logRound(roundLog, userId, round, { balanceAfter, netMinor: 0, posted: false });
    return {
      round,
      settlement: {
        userId,
        roundId: round.roundId,
        providerId: round.providerId,
        gameId: round.gameId,
        currency: round.currency,
        stakeMinor: 0,
        winMinor: 0,
        netMinor: 0,
        balanceAfter,
        duplicate: await ledger.seen(userId, round.roundId),
      },
    };
  }

  const before = await ledger.balance(userId);
  if (before < round.stakeMinor) {
    throw insufficientFunds(
      `balance ${before} < stake ${round.stakeMinor} for round ${round.roundId}`,
    );
  }

  const posted = await ledger.post(userId, {
    roundId: round.roundId,
    providerId: round.providerId,
    gameId: round.gameId,
    anchor: round.anchor,
    stakeMinor: round.stakeMinor,
    winMinor: round.winMinor,
  });

  const settlement: SettlementResult = {
    userId,
    roundId: round.roundId,
    providerId: round.providerId,
    gameId: round.gameId,
    currency: round.currency,
    stakeMinor: round.stakeMinor,
    winMinor: round.winMinor,
    netMinor: posted.netMinor,
    balanceAfter: posted.balanceAfter,
    duplicate: posted.duplicate,
  };

  // A replay is NOT audited again. Logging it would double every wagered
  // total in the history view and make the ledger look like it moved twice.
  if (!posted.duplicate) {
    await logRound(roundLog, userId, round, {
      balanceAfter: posted.balanceAfter,
      netMinor: posted.netMinor,
      posted: true,
    });
    const event: RoundEvent = { userId, round, settlement };
    const { progression, award } = await engine.handle(event);
    return { round, settlement, progression, award };
  }

  return { round, settlement };
}

async function logRound(
  roundLog: RoundLog,
  userId: string,
  round: NormalizedRound,
  info: { balanceAfter: Minor; netMinor: Minor; posted: boolean },
): Promise<void> {
  await roundLog.add({
    userId,
    roundId: round.roundId,
    providerId: round.providerId,
    gameId: round.gameId,
    currency: round.currency,
    stakeMinor: info.posted ? round.stakeMinor : 0,
    winMinor: info.posted ? round.winMinor : 0,
    netMinor: info.netMinor,
    balanceAfter: info.balanceAfter,
    terminal: round.terminal,
    ...(round.review === true ? { review: true } : {}),
    at: Date.now(),
  });
}

export type { GatewayContext };
