/**
 * Shared vocabulary for the proxy: what a provider adapter is, what a
 * normalized round looks like, and how a round is reported downstream.
 *
 * Provider-specific fields stop at the adapter boundary — everything past
 * `providerId` in these shapes is provider-agnostic so the engine can consume
 * rounds without knowing who produced them.
 */

import type { Minor } from "./money";

/** Stable provider identifier (e.g. `"thunderkick"`). */
export type ProviderId = string;

/** ISO-4217 alphabetic code, upper case (e.g. `"EUR"`). */
export type Currency = string;

/**
 * What kind of leg an inbound request is. The gateway uses `kind` to decide
 * whether money may move at all — only `spin` and `settle` ever post.
 */
export type RouteKind =
  | "bootstrap"
  | "config"
  | "spin"
  | "settle"
  | "telemetry"
  | "ws-handshake"
  | "ws-frame";

/** Error codes shared across adapters and the settle core. */
export type GatewayErrorCode =
  | "ERR_UPSTREAM"
  | "ERR_TIMEOUT"
  | "ERR_INSUFFICIENT_FUNDS"
  | "ERR_INVALID_AMOUNT"
  | "ERR_UNKNOWN_SHAPE"
  | "ERR_REWRITE_PATH"
  | "ERR_NO_SESSION"
  | "ERR_UNAUTHORIZED"
  | "ERR_CONFLICT"
  | "ERR_INTERNAL";

/** Inbound request as captured at the edge, before any provider is consulted. */
export interface CapturedRequest {
  /** Full absolute URL, query string included. */
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Uint8Array | null;
}

/** Upstream provider response, undecoded. */
export interface UpstreamResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array | null;
}

/** Request we intend to send upstream. */
export interface UpstreamRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Uint8Array | null;
  /** When true, never retry — money legs must be at-most-once. */
  singleAttempt: boolean;
}

/** Everything the gateway knows while brokering one request. */
export interface GatewayContext {
  userId: string;
  gameId: string;
  providerId: ProviderId;
  sessionKey: string;
  /** Wallet balance in minor units BEFORE this leg posts. */
  balanceBefore: Minor;
}

/** A request this adapter claims, plus the idempotency anchor for it. */
export interface RouteMatch {
  kind: RouteKind;
  gameId: string;
  /** Opaque per-session correlator for the serialisation queue. */
  sessionKey: string;
  /** Stable identity of this attempt — retries share it, distinct spins don't. */
  requestAnchor: string;
}

/**
 * One balance substitution the gateway may apply to a provider response.
 * Paths are allow-listed per adapter; `value` is a minor-unit count as string
 * so it round-trips through JSON without float damage.
 */
export interface BalancePatch {
  path: string;
  value: string;
}

/**
 * Normalized round — the ONLY shape the engine and ledger ever see.
 */
export interface NormalizedRound {
  providerId: ProviderId;
  gameId: string;
  /** Round identity: prefer the provider's round id, else the request anchor. */
  roundId: string;
  currency: Currency;
  /**
   * True only when this leg is the last of the round AND we understood it
   * completely. Non-terminal rounds are filed for review and post nothing —
   * this is the double-credit hazard guard.
   */
  terminal: boolean;
  /** Whole minor units wagered. 0 when the leg carries none. */
  stakeMinor: Minor;
  /** Absolute minor units credited by the provider (NOT a multiplier). */
  winMinor: Minor;
  /** Idempotency anchor that produced this round. */
  anchor: string;
  /** Provenance trail: where each number came from, for audit/review. */
  refs: RoundRef[];
  /** When false, the round is filed for human review instead of posted. */
  review?: boolean;
  reason?: string;
}

export interface RoundRef {
  path: string;
  value: string;
}

/**
 * The plugin contract every provider implements. New providers are new
 * modules implementing this — never branches in shared code.
 */
export interface ProviderAdapter {
  readonly id: ProviderId;
  /** Hosts this adapter speaks to. */
  readonly hosts: readonly string[];

  /** Claim an inbound request, or return null to forward it verbatim. */
  match(req: CapturedRequest): RouteMatch | null;

  /**
   * Stake this request would wager, in minor units — needed for the LOCAL
   * balance check that runs BEFORE we spend anything upstream.
   * Null when the leg carries no stake (bootstrap/config/telemetry).
   */
  readStake(req: CapturedRequest): Minor | null;

  /** Rewrite/validate the request into the exact upstream call. */
  upstream(req: CapturedRequest, ctx: GatewayContext): Promise<UpstreamRequest>;

  /**
   * Provider response → normalized round. Null = nothing to book.
   *
   * `ctx` carries our user id because an adapter may need to remember
   * provider session state per player (Thunderkick's round legs are rejected
   * unless they echo the ids a bootstrap minted — see the adapter's session
   * binding). The request alone has nothing to key on: those ids are absent
   * from the bootstrap request and only appear in its response.
   */
  parseRound(req: CapturedRequest, res: UpstreamResponse, ctx: GatewayContext): NormalizedRound | null;

  /** Balance substitutions to make visible to the game, if any. */
  rewrite(round: NormalizedRound, balanceMinor: Minor): BalancePatch[];

  /** Apply allow-listed patches onto a decoded upstream body. */
  applyPatches(body: unknown, patches: BalancePatch[]): unknown;

  /** Common error envelope for a failed call. */
  errorShape(code: GatewayErrorCode): { status: number; headers: Record<string, string>; body: Uint8Array };
}

/** Result of posting one round to the ledger. */
export interface SettlementResult {
  userId: string;
  roundId: string;
  providerId: ProviderId;
  gameId: string;
  currency: Currency;
  stakeMinor: Minor;
  winMinor: Minor;
  /** Net effect on the wallet: `win − stake`. */
  netMinor: Minor;
  balanceAfter: Minor;
  /** True when this round was already booked (idempotent replay). */
  duplicate: boolean;
}

/** Input to the progression engine — a settled round plus who earned it. */
export interface RoundEvent {
  userId: string;
  round: NormalizedRound;
  settlement: SettlementResult;
}

/** Player progression the engine maintains. */
export interface PlayerProgression {
  userId: string;
  /** Cumulative XP. */
  xp: number;
  /** Loyalty tier level derived from xp, 1-based. */
  level: number;
  /** Rounds counted toward progression. */
  rounds: number;
  /** Lifetime wagered in minor units. */
  wageredMinor: Minor;
  /** Lifetime won in minor units. */
  wonMinor: Minor;
}
