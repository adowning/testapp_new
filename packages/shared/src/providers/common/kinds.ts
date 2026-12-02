/**
 * Route-kind policy shared by adapters: which legs may move money, and which
 * are safe to retry. One copy so the Nth provider cannot silently re-route a
 * money leg onto the retry path (double-spend hazard) or retry-gate a
 * bootstrap (flaky-session hazard).
 */

import type { RouteKind } from "../../types";

/** Only `spin` and `settle` legs may ever post. */
export function isMoneyKind(kind: RouteKind): boolean {
  return kind === "spin" || kind === "settle";
}

/**
 * Safe default is at-most-once: only idempotent bootstrap/config legs may
 * retry. Spin/settle/telemetry are single attempt.
 */
export function isRetryableKind(kind: RouteKind): boolean {
  return kind === "bootstrap" || kind === "config";
}
