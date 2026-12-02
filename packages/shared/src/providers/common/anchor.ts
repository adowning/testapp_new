/**
 * Generic idempotency anchors + session correlators for provider adapters.
 *
 * Recipe (every provider shares it, each fills its own segments):
 *   `providerId:gameId:sessionHash:leg:requestId:bodyHash`
 * - `sessionHash` is a hash, never a raw token (captures stay free of live
 *   credentials while remaining correlatable).
 * - `leg` is the provider's own leg discriminator (Thunderkick `requesttype`,
 *   BGaming `command`) — opaque to this builder on purpose, so each adapter's
 *   anchors stay byte-stable across the extraction.
 * - `bodyHash` is the canonical-JSON hash, so genuine retries share the
 *   anchor and distinct spins never do — no sequencer needed, except for
 *   providers whose distinct legs can share a body (see `AnchorSequencer`).
 */

import { sha256HexShort, stableStringify } from "../../hash";

export interface ProviderAnchorParts {
  providerId: string;
  gameId: string;
  /** Hashed session correlator — never a raw token. */
  sessionHash: string;
  /** Provider leg discriminator (`requesttype`, `command`, …). */
  leg: string;
  /** Provider attempt id (monotone per session where the provider has one). */
  requestId: string;
  /** Parsed body (or raw text); hashed canonically. */
  body: unknown;
}

export function buildProviderAnchor(parts: ProviderAnchorParts): string {
  const bodyHash = sha256HexShort(stableStringify(parts.body ?? null));
  return [
    parts.providerId,
    parts.gameId,
    parts.sessionHash,
    parts.leg,
    parts.requestId,
    bodyHash,
  ].join(":");
}

/**
 * Opaque per-session correlator for the serialisation queue. A null/empty
 * session hash means "no session yet" (bootstrap legs) — never an empty
 * segment that could collide across games.
 */
export function providerSessionKey(
  providerId: string,
  gameId: string,
  sessionHash: string | null,
): string {
  if (!sessionHash) return `${providerId}:${gameId}:bootstrap`;
  return `${providerId}:${gameId}:${sessionHash}`;
}

export function hashSessionParts(parts: readonly string[]): string {
  return sha256HexShort(parts.join(":"));
}

/**
 * Per-session sequence for providers whose DISTINCT legs can share a request
 * body (no monotone attempt id on the wire): every money-leg anchor takes a
 * `#n` suffix so identical consecutive bodies still book as separate rounds.
 * Providers with a monotone attempt id (Thunderkick `requestid`) do not need
 * this — their anchors are already unique per attempt.
 */
export class AnchorSequencer {
  private readonly counters = new Map<string, number>();
  private readonly cap: number;

  constructor(cap = 20_000) {
    this.cap = cap;
  }

  /** 1-based sequence number for the next anchor in this session. */
  next(sessionKey: string): number {
    const n = (this.counters.get(sessionKey) ?? 0) + 1;
    if (!this.counters.has(sessionKey) && this.counters.size >= this.cap) {
      const oldest = this.counters.keys().next();
      if (!oldest.done) this.counters.delete(oldest.value);
    }
    this.counters.set(sessionKey, n);
    return n;
  }

  sequencedAnchor(anchor: string, sessionKey: string): string {
    return `${anchor}#${this.next(sessionKey)}`;
  }

  get size(): number {
    return this.counters.size;
  }
}
