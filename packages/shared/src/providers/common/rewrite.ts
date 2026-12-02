/**
 * Balance-rewrite guards shared by adapters.
 *
 * The traversal stays per-adapter (each provider nests its balance mirrors
 * differently), but the safety rules do not: minor-unit inputs asserted as
 * integers, a win that exceeds the wallet rejected rather than posted, clone
 * before patching so the upstream bytes are never mutated in place, and any
 * path outside the adapter's allow-list throws instead of touching payout
 * data. Patch values stay MINOR-unit strings until the adapter's applier runs
 * the single minor→decimal conversion.
 */

import type { Minor } from "../../money";
import { minorUnit } from "../../money";

/** Rejects a win the wallet cannot cover — crediting it would print money. */
export function assertWinWithinBalance(winMinor: Minor, balanceMinor: Minor): void {
  minorUnit(balanceMinor, "balanceMinor");
  minorUnit(winMinor, "winMinor");
  if (winMinor > balanceMinor) {
    throw Object.assign(
      new Error(`rewrite: win ${winMinor} exceeds wallet ${balanceMinor}`),
      { code: "ERR_INVALID_AMOUNT" },
    );
  }
}

/** Deep-clone a decoded body for patching; non-objects become `{}`. */
export function cloneJsonObject(body: unknown): Record<string, unknown> {
  if (typeof body === "object" && body !== null) {
    return JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
  }
  return {};
}

/** Anything outside the allow-list throws instead of touching payout data. */
export function throwRewritePathError(path: string): never {
  throw Object.assign(new Error(`rewrite: path not allow-listed: ${path}`), {
    code: "ERR_REWRITE_PATH",
  });
}
