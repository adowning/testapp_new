/**
 * Client-visible balance rewrites (06 §8). Allow-listed paths ONLY:
 * `totalbalance[.afterbet].amount`, `updatedaccounts[.afterbet][*].balance`,
 * and bootstrap `freeplayaccount.balance`. Never touch `replayid`, ids,
 * `gameroundid`, symbols, paylines, or `outcome` — those are animation and
 * integrity sources (AMOUNT_REWRITE stays out of this lane).
 */

import type { BalancePatch, ParsedRound } from "../../core/types";
import { minorToDecimal, minorUnit } from "../../../../shared/money";

export const REWRITABLE_PATHS = [
  "totalbalance.amount",
  "totalbalanceafterbet.amount",
  "updatedaccounts.balance",
  "updatedaccountsafterbet.balance",
  "freeplayaccount.balance",
] as const;

/**
 * `balanceMinor` is OUR wallet after this round posted.
 * Invariants kept (06 §8): `totalbalanceafterbet = balance − win`,
 * `totalbalance = balance`, both account mirrors equal.
 */
export function rewrite(round: ParsedRound, balanceMinor: number): BalancePatch[] {
  minorUnit(balanceMinor, "balanceMinor");
  minorUnit(round.winMinor, "round.winMinor");
  if (round.winMinor > balanceMinor) {
    throw Object.assign(
      new Error(`rewrite: win ${round.winMinor} exceeds wallet ${balanceMinor}`),
      { code: "ERR_INVALID_AMOUNT" },
    );
  }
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
  const out =
    typeof body === "object" && body !== null
      ? (JSON.parse(JSON.stringify(body)) as Record<string, unknown>)
      : {};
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
        throw Object.assign(new Error(`rewrite: path not allow-listed: ${p.path}`), {
          code: "ERR_REWRITE_PATH",
        });
    }
  }
  return out;
}

function field(obj: unknown, name: string): unknown {
  if (typeof obj === "object" && obj !== null && name in obj) {
    return (obj as Record<string, unknown>)[name];
  }
  return undefined;
}

function firstService(body: Record<string, unknown>): Record<string, unknown> | null {
  const all = field(body, "serviceresponses");
  if (!Array.isArray(all)) return null;
  const first = all[0];
  return typeof first === "object" && first !== null
    ? (first as Record<string, unknown>)
    : null;
}
