/**
 * Client-visible balance rewrites. Allow-listed paths ONLY:
 * `totalbalance[.afterbet].amount`, `updatedaccounts[.afterbet][*].balance`,
 * and bootstrap `freeplayaccount.balance`. Never touch `replayid`, ids,
 * `gameroundid`, symbols, paylines, or `outcome` — those are animation and
 * integrity sources.
 */

import type { BalancePatch, NormalizedRound } from "../../types";
import type { Minor } from "../../money";
import { minorToDecimal } from "../../money";
import { field } from "../../round";
import {
  assertWinWithinBalance,
  cloneJsonObject,
  throwRewritePathError,
} from "../common/rewrite";

export const REWRITABLE_PATHS = [
  "totalbalance.amount",
  "totalbalanceafterbet.amount",
  "updatedaccounts.balance",
  "updatedaccountsafterbet.balance",
  "freeplayaccount.balance",
] as const;

export type RewritablePath = (typeof REWRITABLE_PATHS)[number];

/**
 * `balanceMinor` is OUR wallet after this round posted.
 * Invariants kept: `totalbalanceafterbet = balance − win`,
 * `totalbalance = balance`, both account mirrors equal.
 */
export function rewrite(round: NormalizedRound, balanceMinor: Minor): BalancePatch[] {
  // NOTE: patch values are MINOR units until `applyBalancePatches` runs — that
  // is the single minor→decimal boundary on the way back to the game.
  assertWinWithinBalance(round.winMinor, balanceMinor);
  const afterbet = balanceMinor - round.winMinor;
  return [
    { path: "totalbalance.amount", value: String(balanceMinor) },
    { path: "totalbalanceafterbet.amount", value: String(afterbet) },
    { path: "updatedaccounts.balance", value: String(balanceMinor) },
    { path: "updatedaccountsafterbet.balance", value: String(afterbet) },
  ];
}

/**
 * Applies BalancePatches to a decoded upstream body. Present mirrors only:
 * a path absent from the body (e.g. afterbet mirrors on terminal
 * continuations) is skipped, never invented. Anything outside the
 * allow-list throws instead of touching payout data.
 */
export function applyBalancePatches(body: unknown, patches: BalancePatch[]): unknown {
  const out = cloneJsonObject(body);
  const svc = firstService(out);
  for (const p of patches) {
    switch (p.path) {
      case "totalbalance.amount":
      case "totalbalanceafterbet.amount": {
        if (!svc) break;
        const key = p.path === "totalbalance.amount" ? "totalbalance" : "totalbalanceafterbet";
        const node = field(svc, key);
        if (typeof node === "object" && node !== null && "amount" in node) {
          (node as Record<string, unknown>)["amount"] = minorToDecimal(Number(p.value));
        }
        break;
      }
      case "updatedaccounts.balance":
      case "updatedaccountsafterbet.balance": {
        if (!svc) break;
        const key =
          p.path === "updatedaccounts.balance" ? "updatedaccounts" : "updatedaccountsafterbet";
        const list = field(svc, key);
        if (Array.isArray(list)) {
          for (const entry of list) {
            if (typeof entry === "object" && entry !== null && "balance" in entry) {
              (entry as Record<string, unknown>)["balance"] = minorToDecimal(Number(p.value));
            }
          }
        }
        break;
      }
      case "freeplayaccount.balance": {
        if (!svc) break;
        const node = field(svc, "freeplayaccount");
        if (typeof node === "object" && node !== null && "balance" in node) {
          (node as Record<string, unknown>)["balance"] = minorToDecimal(Number(p.value));
        }
        break;
      }
      default:
        throwRewritePathError(p.path);
    }
  }
  return out;
}

function firstService(body: Record<string, unknown>): Record<string, unknown> | null {
  const all = field(body, "serviceresponses");
  if (!Array.isArray(all)) return null;
  const first = all[0];
  return typeof first === "object" && first !== null ? (first as Record<string, unknown>) : null;
}
