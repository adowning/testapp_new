/**
 * Error codes → HTTP status/common envelope helpers shared by adapters and
 * the settle core. Adapters additionally translate these into their own
 * provider-shaped fault envelope (see `providers/thunderkick/errors.ts`) so
 * our codes never leak to a game client.
 */

import type { GatewayErrorCode } from "./types";

const STATUS: Record<GatewayErrorCode, number> = {
  ERR_UPSTREAM: 502,
  ERR_TIMEOUT: 504,
  ERR_INSUFFICIENT_FUNDS: 409,
  ERR_INVALID_AMOUNT: 422,
  ERR_UNKNOWN_SHAPE: 422,
  ERR_REWRITE_PATH: 500,
  ERR_NO_SESSION: 409,
  ERR_UNAUTHORIZED: 401,
  ERR_CONFLICT: 409,
  ERR_INTERNAL: 500,
};

export function statusFor(code: GatewayErrorCode): number {
  return STATUS[code];
}

export class GatewayError extends Error {
  readonly code: GatewayErrorCode;
  readonly retryable: boolean;

  constructor(code: GatewayErrorCode, message?: string, retryable = false) {
    super(message ?? code);
    this.name = "GatewayError";
    this.code = code;
    this.retryable = retryable;
  }
}

export function insufficientFunds(detail?: string): GatewayError {
  return new GatewayError("ERR_INSUFFICIENT_FUNDS", detail ?? "insufficient funds");
}

export function isGatewayError(e: unknown): e is GatewayError {
  return e instanceof GatewayError;
}

/**
 * Unknown-shape guard: anything truthy in this table means the round used a
 * feature we do not model yet (free spins, gamble, capped wins…). Adapters
 * fail closed on these — post nothing and file for review. This table is the
 * single home (consumed by `hasFutureMarkers` in `round.ts`); the
 * `super_spin` / `freespin_*` / `purchased_feature` rows are bonus-shape
 * markers from providers whose continuation legs are not modelled yet.
 */
export const FUTURE_MARKERS: Readonly<Record<string, true>> = Object.freeze({
  freespins: true,
  extraspins: true,
  picksWon: true,
  hasinwinityspins: true,
  iscapped: true,
  super_spin: true,
  freespin_chance: true,
  freespin_buy: true,
  purchased_feature: true,
});
