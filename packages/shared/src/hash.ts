/**
 * Serialization helpers used by adapters for idempotency anchors.
 *
 * An anchor must be stable for a genuine retry of the same attempt and
 * distinct for every real spin — this is what makes at-most-once booking
 * possible without a sequencer.
 */

import { createHash } from "node:crypto";

/** Canonical JSON: sorted keys, so equal payloads hash equal. */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
  return `{${entries.join(",")}}`;
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function sha256HexShort(input: string, chars = 16): string {
  return sha256Hex(input).slice(0, chars);
}

/**
 * Never log raw session tokens: hash them into the anchor instead. Captures
 * stay free of live credentials while remaining correlatable.
 */
export function sessionHash(playerId: string, playerSessionId: string): string {
  return sha256HexShort(`session:${playerId}:${playerSessionId}`, 32);
}
