/**
 * Round normalization helpers shared by adapters.
 *
 * The single most important invariant here: a round is posted ONLY when it is
 * `terminal` AND we understood it completely. Everything else is filed for
 * review with a provenance trail. That is the double-credit hazard guard.
 */

import type { Minor } from "./money";
import { parseDecimalToMinor } from "./money";
import { FUTURE_MARKERS } from "./errors";
import type { NormalizedRound, RoundRef } from "./types";

/** Mark a round as needing human review; it will never post. */
export function toReview(
  round: Omit<NormalizedRound, "terminal" | "review"> & Partial<Pick<NormalizedRound, "review">>,
  reason: string,
): NormalizedRound {
  return { ...round, terminal: false, review: true, reason };
}

/**
 * Depth-limited scan for round modifiers we do not model yet. Any truthy hit
 * fails closed. Depth is bounded so a pathological payload can't hang us.
 */
export function hasFutureMarkers(value: unknown, depth = 3): boolean {
  if (depth < 0) return false;
  if (typeof value !== "object" || value === null) return false;
  const entries = Array.isArray(value)
    ? value.map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);
  for (const [key, v] of entries) {
    if (FUTURE_MARKERS[key] === true && isTruthyMarker(v)) return true;
    if (typeof v === "object" && v !== null && hasFutureMarkers(v, depth - 1)) return true;
  }
  return false;
}

/**
 * One truthiness rule for marker scans, shared so adapters that report WHERE
 * a marker fired agree with `hasFutureMarkers` on WHETHER one did.
 */
export function isTruthyMarker(v: unknown): boolean {
  if (v === 0 || v === false || v === null || v === undefined || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  // An explicitly empty object means "no feature" (e.g. `purchased_feature:
  // {}` on every plain spin) — only a populated one fails closed.
  if (typeof v === "object" && Object.keys(v).length === 0) return false;
  return true;
}

/**
 * Absolute credit read. Providers differ on where the win lives, so adapters
 * supply candidate wire values in priority order; the first one that parses
 * wins. This is always an ABSOLUTE amount — never a bet multiplier.
 */
export function firstMoney(
  candidates: ReadonlyArray<{ path: string; raw: unknown }>,
): { minor: Minor; path: string; raw: string } | null {
  for (const c of candidates) {
    if (typeof c.raw !== "number" && typeof c.raw !== "string") continue;
    if (c.raw === "" ) continue;
    try {
      return { minor: parseDecimalToMinor(c.raw), path: c.path, raw: String(c.raw) };
    } catch {
      continue;
    }
  }
  return null;
}

/** Safe unknown-shape field read — `in`-narrowed, never an inline cast. */
export function field(obj: unknown, name: string): unknown {
  if (typeof obj === "object" && obj !== null && name in obj) {
    return (obj as Record<string, unknown>)[name];
  }
  return undefined;
}

export function strField(obj: unknown, name: string): string {
  const v = field(obj, name);
  return typeof v === "string" ? v : "";
}

export function numField(obj: unknown, name: string): number | null {
  const v = field(obj, name);
  return typeof v === "number" ? v : null;
}

/** First element of an array field, when it is an object. */
export function firstOf(obj: unknown, name: string): Record<string, unknown> | null {
  const all = field(obj, name);
  if (!Array.isArray(all)) return null;
  const first = all[0];
  return typeof first === "object" && first !== null ? (first as Record<string, unknown>) : null;
}

export function moneyRef(read: { minor: Minor; path: string; raw: string }): RoundRef {
  return { path: read.path, value: read.raw };
}
