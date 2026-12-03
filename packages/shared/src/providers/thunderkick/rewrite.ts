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
import { field, strField } from "../../round";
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
 * Minor units → upstream-shaped decimal NUMBER. The provider sends balances
 * as JSON numbers (`"balance":4999.00`), and the game formats them with a
 * numeric formatter — a string here crashes its cash-field update and leaves
 * the spin button dead after the first settled round. The string form stays
 * inside `minorToDecimal`; the wire always carries a number.
 */
function decimalNumber(minor: number): number {
  return Number(minorToDecimal(minor));
}

 /**
  * Applies BalancePatches to a decoded upstream body. Present mirrors are
  * overwritten; a mirror absent from the body is skipped — except the
  * afterbet mirrors on a game-over response, which are invented (see below).
  * Anything outside the allow-list throws instead of touching payout data.
  */
export function applyBalancePatches(body: unknown, patches: BalancePatch[]): unknown {
  const out = cloneJsonObject(body);
  const svc = firstService(out);
  for (const p of patches) {
    switch (p.path) {
      case "totalbalance.amount": {
        if (!svc) break;
        const node = field(svc, "totalbalance");
        if (typeof node === "object" && node !== null && "amount" in node) {
          (node as Record<string, unknown>)["amount"] = decimalNumber(Number(p.value));
        }
        break;
      }
      case "totalbalanceafterbet.amount": {
        if (!svc) break;
        const node = field(svc, "totalbalanceafterbet");
        if (typeof node === "object" && node !== null && "amount" in node) {
          (node as Record<string, unknown>)["amount"] = decimalNumber(Number(p.value));
          break;
        }
        inventTotalAfterbet(svc, decimalNumber(Number(p.value)));
        break;
      }
      case "updatedaccounts.balance": {
        if (!svc) break;
        const list = field(svc, "updatedaccounts");
        if (Array.isArray(list)) {
          for (const entry of list) {
            if (typeof entry === "object" && entry !== null && "balance" in entry) {
              (entry as Record<string, unknown>)["balance"] = decimalNumber(Number(p.value));
            }
          }
        }
        break;
      }
      case "updatedaccountsafterbet.balance": {
        if (!svc) break;
        const list = field(svc, "updatedaccountsafterbet");
        if (Array.isArray(list)) {
          for (const entry of list) {
            if (typeof entry === "object" && entry !== null && "balance" in entry) {
              (entry as Record<string, unknown>)["balance"] = decimalNumber(Number(p.value));
            }
          }
          break;
        }
        inventAccountsAfterbet(svc, decimalNumber(Number(p.value)));
        break;
      }
      case "freeplayaccount.balance": {
        if (!svc) break;
        const node = field(svc, "freeplayaccount");
        if (typeof node === "object" && node !== null && "balance" in node) {
          (node as Record<string, unknown>)["balance"] = decimalNumber(Number(p.value));
        }
        break;
      }
      default:
        throwRewritePathError(p.path);
    }
  }
  return out;
}

/**
 * Invent a missing `totalbalanceafterbet` on a game-over response. Upstream
 * omits every afterbet mirror on terminal continuations, so without this
 * the game holds its stale pre-spin balance through the whole celebration:
 * no instant bet deduction on multi-leg wins. The value is our own settled
 * `balance − win` integer (the patch), shaped exactly like the harvested
 * single-leg mirror (`{amount, currency}` as a JSON number).
 *
 * Gated twice: the body must say `gameover === true` (the same predicate
 * parse uses for terminality — mid-chain legs and error envelopes stay
 * verbatim) and the sibling `totalbalance` must exist to anchor the shape.
 */
function inventTotalAfterbet(svc: Record<string, unknown>, afterbet: number): void {
  if (field(svc, "gameover") !== true) return;
  const total = field(svc, "totalbalance");
  if (typeof total !== "object" || total === null) return;
  const currency = strField(total, "currency") || strField(total, "currencyiso") || "EUR";
  svc["totalbalanceafterbet"] = { amount: afterbet, currency };
}

/**
 * Invent a missing `updatedaccountsafterbet` array on a game-over response:
 * a per-entry clone of the (already rewritten) `updatedaccounts` sibling
 * with each `balance` set to the settled `balance − win`. Same double gate
 * as `inventTotalAfterbet`; entries without a `balance` key clone untouched.
 */
function inventAccountsAfterbet(svc: Record<string, unknown>, afterbet: number): void {
  if (field(svc, "gameover") !== true) return;
  const totals = field(svc, "updatedaccounts");
  if (!Array.isArray(totals)) return;
  svc["updatedaccountsafterbet"] = totals.map((entry) =>
    typeof entry === "object" && entry !== null && "balance" in entry
      ? { ...(entry as Record<string, unknown>), balance: afterbet }
      : entry,
  );
}

function firstService(body: Record<string, unknown>): Record<string, unknown> | null {
  const all = field(body, "serviceresponses");
  if (!Array.isArray(all)) return null;
  const first = all[0];
  return typeof first === "object" && first !== null ? (first as Record<string, unknown>) : null;
}
