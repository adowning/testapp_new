/**
 * Client-visible balance rewrites. Allow-listed paths ONLY:
 * `balance.wallet` + `balance.game` (slots) or scalar `balance` (Plinko).
 * Never touch `outcome`, `paytable`, `screen`, `wins`, `storage`, or
 * `extra_data.provable_data` — those are payout commitments and animation
 * sources; altering an amount without its screen desyncs the game.
 *
 * BGaming money is integer on the wire, so patches apply as integers —
 * there is no minor→decimal conversion on this path (unlike Thunderkick).
 */

import type { BalancePatch, NormalizedRound } from "../../types";
import type { Minor } from "../../money";
import {
  assertWinWithinBalance,
  cloneJsonObject,
  throwRewritePathError,
} from "../common/rewrite";

export const REWRITABLE_PATHS = [
  "balance",
  "balance.wallet",
  "balance.game",
] as const;

export type RewritablePath = (typeof REWRITABLE_PATHS)[number];

/**
 * `balanceMinor` is OUR wallet after this round posted.
 * Slots: `balance.wallet = balance`, `balance.game = win` (the in-game meter
 * shows the last win); Plinko: scalar `balance = balance`.
 * Balance-sync rounds (`reason: "balance.sync"`, from init-shaped replies)
 * rewrite the wallet only — zeroing the game meter on a poll would wipe the
 * last-win display the game is still showing.
 */
export function rewrite(round: NormalizedRound, balanceMinor: Minor): BalancePatch[] {
  assertWinWithinBalance(round.winMinor, balanceMinor);
  if (round.gameId === "Plinko") {
    return [{ path: "balance", value: String(balanceMinor) }];
  }
  if (round.reason === "balance.sync") {
    return [{ path: "balance.wallet", value: String(balanceMinor) }];
  }
  return [
    { path: "balance.wallet", value: String(balanceMinor) },
    { path: "balance.game", value: String(round.winMinor) },
  ];
}

/**
 * Applies BalancePatches to a decoded upstream body. Present mirrors only:
 * a path absent from the body (e.g. `balance` on an `{errors}` envelope) is
 * skipped, never invented. Anything outside the allow-list throws instead
 * of touching payout data.
 */
export function applyBalancePatches(body: unknown, patches: BalancePatch[]): unknown {
  const out = cloneJsonObject(body);
  for (const p of patches) {
    switch (p.path) {
      case "balance": {
        if ("balance" in out && typeof out["balance"] !== "object") {
          out["balance"] = Number(p.value);
        }
        break;
      }
      case "balance.wallet":
      case "balance.game": {
        const key = p.path === "balance.wallet" ? "wallet" : "game";
        const node = out["balance"];
        if (typeof node === "object" && node !== null && key in node) {
          (node as Record<string, unknown>)[key] = Number(p.value);
        }
        break;
      }
      default:
        throwRewritePathError(p.path);
    }
  }
  return out;
}
