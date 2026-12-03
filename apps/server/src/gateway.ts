/**
 * The gateway: brokers one inbound request between the game and its provider.
 *
 * Flow per money leg:
 *   1. normalize the captured request (adapter `match`)
 *   2. check the LOCAL wallet can cover the stake (before spending upstream)
 *   3. forward upstream (`upstream` + transport)
 *   4. parse into a `NormalizedRound` (`parseRound`)
 *   5. settle the ledger from that round (settle core) → progression engine
 *   6. rewrite the provider response so the game sees OUR balance
 *   7. broadcast balance/progression to that user's sockets only
 *
 * Steps 4–5 always run even when nothing posts, so the review trail is
 * complete. Requests no adapter claims are forwarded verbatim and invisible.
 */

import {
  type BalancePatch,
  type UpstreamRequest,
  type CapturedRequest,
  type GatewayContext,
  type GatewayErrorCode,
  type Minor,
  type NormalizedRound,
  type ProviderAdapter,
  type RouteMatch,
  type UpstreamResponse,
} from "@rgs/shared";
import { strField } from "@rgs/shared";
import { forward, sanitizeHeaders, TransportError } from "./transport";
import { settleRound, type SettleDeps } from "./settle";
import type { Hub } from "./hub";

export interface GatewayDeps extends SettleDeps {
  hub: Hub;
  /**
   * Upstream transport override for hermetic tests. Production always calls
   * the live provider backend through `forward`.
   */
  transportOverride?: (req: UpstreamRequest) => Promise<UpstreamResponse>;
}

export interface GatewayResult {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
  /** Present when an adapter claimed the request. */
  round?: NormalizedRound;
  balanceAfter?: Minor;
  /** True when this leg replayed an already-booked round. */
  duplicate?: boolean;
  /** Present only when a terminal round posted (never on replay/review). */
  progression?: { xp: number; level: number; leveledUp: boolean } | null;
}

const JSON_HEADERS = { "content-type": "application/json" };

export class Gateway {
  constructor(private readonly deps: GatewayDeps) {}

  /**
   * Handle one captured request for an already-authenticated user.
   * Every leg goes to the live provider backend — the sole source of spin
   * outcomes — except in hermetic tests, where `transportOverride` stands in
   * for the network.
   */
  async handle(
    req: CapturedRequest,
    adapter: ProviderAdapter,
    match: RouteMatch,
    userId: string,
  ): Promise<GatewayResult> {
    // One wallet, one critical section: see Ledger.withWallet.
    return this.deps.ledger.withWallet(userId, () =>
      this.handleInner(req, adapter, match, userId),
    );
  }

  private async handleInner(
    req: CapturedRequest,
    adapter: ProviderAdapter,
    match: RouteMatch,
    userId: string,
  ): Promise<GatewayResult> {
    const balanceBefore = await this.deps.ledger.balance(userId);
    const ctx: GatewayContext = {
      userId,
      gameId: match.gameId,
      providerId: adapter.id,
      sessionKey: match.sessionKey,
      balanceBefore,
    };

    // (1) LOCAL balance check — before we spend anything upstream. We are
    // the wallet of record: if we can't cover it, the provider must not run.
    const stake = adapter.readStake(req);
    if (stake !== null && stake > balanceBefore) {
      return fail(adapter, "ERR_INSUFFICIENT_FUNDS");
    }

    try {
      const upstreamReq = await adapter.upstream(req, ctx);

      const upstreamRes = await (this.deps.transportOverride ?? forward)(upstreamReq);

      const round = adapter.parseRound(req, upstreamRes, ctx);

      if (!round) {
        // Nothing to book (bootstrap/config/telemetry/unparseable): verbatim.
        return { status: upstreamRes.status, headers: upstreamRes.headers, body: upstreamRes.body ?? new Uint8Array() };
      }

      // Re-check after parse: a continuation leg can carry a stake the
      // request-side read didn't see (resolved from the opener ledger).
      if (round.terminal && round.stakeMinor > balanceBefore) {
        return fail(adapter, "ERR_INSUFFICIENT_FUNDS");
      }

      const { settlement, progression, award } = await settleRound(userId, round, this.deps);

      const balanceAfter = await this.deps.ledger.balance(userId);
      const progressionFrame = progression && award
        ? { xp: progression.xp, level: progression.level, leveledUp: award.leveledUp }
        : null;

      // Notify that user's sockets — and only theirs — when money moved.
      if (round.terminal && !settlement.duplicate) {
        this.deps.hub.broadcastBalance(userId, settlement.balanceAfter, {
          winMinor: round.winMinor,
          stakeMinor: round.stakeMinor,
          roundId: round.roundId,
        });
        if (progressionFrame) {
          this.deps.hub.broadcastProgression(userId, progressionFrame);
        }
      } else if (
        !round.terminal && round.review !== true && round.stakeMinor > 0 &&
        !settlement.duplicate
      ) {
        // Opener of a multi-leg round (stake known, win unknown, nothing
        // settled): tell the client to show the stake as spent now. The
        // terminal leg's `balance_change` replaces this hold with the win
        // staging, so single-leg rounds (terminal at once) never need it.
        this.deps.hub.broadcastStakeHold(userId, {
          stakeMinor: round.stakeMinor,
          roundId: round.roundId,
        });
      }

      let patches: BalancePatch[] = [];
      try {
        patches = adapter.rewrite(round, balanceAfter);
      } catch {
        // Rewrite failure must not lose the response — forward unrewritten.
        return {
          status: upstreamRes.status,
          headers: upstreamRes.headers,
          body: upstreamRes.body ?? new Uint8Array(),
          round,
          balanceAfter: settlement.balanceAfter,
          duplicate: settlement.duplicate,
          progression: progressionFrame,
        };
      }

      const body = encodeRewritten(adapter, upstreamRes, patches);
      return {
        status: upstreamRes.status,
        headers: { ...upstreamRes.headers, ...JSON_HEADERS, "x-rgs-balance-minor": String(balanceAfter) },
        body,
        round,
        balanceAfter,
        duplicate: settlement.duplicate,
        progression: progressionFrame,
      };
    } catch (e) {
      // Observed once as a transient client-side failure with no server trace:
      // every fault below becomes an HTTP 200 fault envelope, so without this
      // line an upstream timeout is indistinguishable from a healthy leg.
      if (e instanceof TransportError) {
        console.warn(
          `[gateway] ${e.code} provider=${adapter.id} game=${match.gameId} message=${e.message}`,
        );
        return fail(adapter, e.code);
      }
      const code: GatewayErrorCode =
        (e as { code?: GatewayErrorCode }).code === "ERR_INSUFFICIENT_FUNDS"
          ? "ERR_INSUFFICIENT_FUNDS"
          : "ERR_INTERNAL";
      if (code === "ERR_INTERNAL") {
        console.warn(
          `[gateway] ERR_INTERNAL provider=${adapter.id} game=${match.gameId} message=${e instanceof Error ? e.message : String(e)}`,
        );
      }
      return fail(adapter, code);
    }
  }
}

function fail(adapter: ProviderAdapter, code: GatewayErrorCode): GatewayResult {
  const shape = adapter.errorShape(code);
  return { status: shape.status, headers: shape.headers, body: shape.body };
}

function encodeRewritten(
  adapter: ProviderAdapter,
  res: UpstreamResponse,
  patches: BalancePatch[],
): Uint8Array {
  if (!res.body || res.body.byteLength === 0) return new Uint8Array();
  if (patches.length === 0) return res.body;
  try {
    const decoded: unknown = JSON.parse(new TextDecoder().decode(res.body));
    return new TextEncoder().encode(JSON.stringify(adapter.applyPatches(decoded, patches)));
  } catch {
    return res.body;
  }
}

export { sanitizeHeaders, strField };
export type { RouteMatch };
