/**
 * Thunderkick provider adapter: match / upstream / parseRound / rewrite /
 * applyPatches / errorShape. Demo surface (`forfun.thunderkick.com`), no RNG
 * and no real-money legs of our own — money always comes back normalized to
 * integer minor units and is settled by the shared ledger.
 *
 * SESSION BINDING — the thing that made every live spin fail before we found
 * the working shape in research/harness/logs: a `gs.newgameround` leg is only
 * accepted when it carries the session the bootstrap minted, i.e.
 *   accountid       (FPA-…, from GetFreeGameSessionResponse.freeplayaccount.id)
 *   accounttype     "FREE"
 *   gamesessionid   (FGS-…, from newsession.gamesessionid)
 *   playerid        (FPI-…)
 *   playersessionid (FPS-…)
 *   gameinstanceid  "<gameid>-<uuid>", client-generated, stable per page load
 *   clientversion   game build, e.g. "2.49.6"
 *   operatorid      string "2" on the service request
 *   serviceid       "gameservice" — NOT "gs.gameservice" (that faults)
 * Drop any one of them and the demo backend answers HTTP 200 with a
 * `tk.gs.rs.e.GameServiceErrorResponse`. We therefore INJECT them here rather
 * than trusting the game to have supplied them: see `applySessionBinding`.
 */

import type {
  CapturedRequest,
  GatewayContext,
  ProviderAdapter,
  UpstreamRequest,
} from "../../types";
import { errorShape } from "./errors";
import { sanitizeUpstreamHeaders } from "../common/headers";
import { isRetryableKind } from "../common/kinds";
import {
  canonicalUpstreamUrl,
  classifyThunderkick,
  matchThunderkick,
  THUNDERKICK_HOSTS,
} from "./match";
import { parseRound, readStake } from "./parse";
import { applyBalancePatches, rewrite } from "./rewrite";
import {
  applySessionBinding,
  bindingFromBootstrap,
  SessionBindings,
} from "./session";

/**
 * Factory (not just a singleton): the opener-stake ledger holds per-round
 * state, so tests take a fresh adapter per case.
 */
export function createThunderkickAdapter(): ProviderAdapter {
  const openerStakes = new Map<string, number>();
  const bindings = new SessionBindings();

  return {
    id: "thunderkick",
    hosts: THUNDERKICK_HOSTS,

    match(req: CapturedRequest) {
      // Asset legs and unrecognised paths: null ⇒ verbatim forward, no booking.
      return matchThunderkick(req);
    },

    /**
     * Stake this leg would wager. Read straight off the request so the
     * gateway can check OUR wallet before spending anything upstream.
     */
    readStake,

    async upstream(req: CapturedRequest, ctx: GatewayContext): Promise<UpstreamRequest> {
      const match = matchThunderkick(req);
      // Safe default: at-most-once. Bootstrap/config are idempotent and may
      // retry once; spin/settle/telemetry never retry (single attempt).
      const retryable = match !== null && isRetryableKind(match.kind);
      const route = classifyThunderkick(req);
      return {
        // Canonical URL: re-aimed at the provider when the game called us,
        // verbatim (including `?urid=`) when it already did.
        url: canonicalUpstreamUrl(req.url),
        method: req.method,
        headers: sanitizeUpstreamHeaders(req.headers),
        // Keyed by OUR user id: the ids being injected were minted for this
        // player's bootstrap, and the leg itself may not name them yet.
        body: applySessionBinding(req.body, route, bindings.get(ctx.userId)) ?? req.body,
        singleAttempt: !retryable,
      };
    },

    parseRound: (req, res, ctx) => {
      const route = classifyThunderkick(req);
      if (route && res.body && res.body.byteLength > 0) {
        let body: unknown = null;
        try {
          body = JSON.parse(new TextDecoder().decode(res.body));
        } catch {
          body = null;
        }
        if (body !== null) {
          const binding = bindingFromBootstrap(route, body);
          // Keyed by our user, not by the provider's session key: those ids
          // exist only in this reply, so anything derived from the request has
          // nothing to anchor to.
          if (binding && ctx?.userId) bindings.learn(ctx.userId, binding);
        }
      }
      return parseRound(req, res, openerStakes);
    },

    rewrite,

    applyPatches: applyBalancePatches,

    errorShape,
  };
}

export const thunderkickAdapter = createThunderkickAdapter();
