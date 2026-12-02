/**
 * BGaming provider adapter: match / upstream / parseRound / rewrite /
 * applyPatches / errorShape. Demo surface (`demo.bgaming-network.com`), FUN
 * wallet units — money always comes back normalized to integer minor units
 * and is settled by the shared ledger.
 *
 * SESSION BINDING — the Thunderkick rule, BGaming's fields: an api leg is
 * only accepted when it carries the session the entry page minted (api path
 * ids, `X-CSRF-Token`, cookies, `round_series_id`). The game client knows
 * them from `window.__OPTIONS__`; the REST surface does not, so the adapter
 * learns them from the init leg it brokered (see `bindingFromInit`) and
 * fills in whatever a later leg lacks — never overwriting caller values,
 * never inventing a stake.
 */

import type {
  CapturedRequest,
  GatewayContext,
  ProviderAdapter,
  UpstreamRequest,
} from "../../types";
import { sanitizeUpstreamHeaders } from "../common/headers";
import { isRetryableKind } from "../common/kinds";
import { errorShape } from "./errors";
import {
  BGAMING_HOSTS,
  BgamingAnchorSequencer,
  canonicalUpstreamUrl,
  classifyBgaming,
  matchBgaming,
} from "./match";
import { parseRound, readStake } from "./parse";
import { applyBalancePatches, rewrite } from "./rewrite";
import {
  applySessionBinding,
  BgamingBindings,
  bindingFromInit,
  type BgamingSessionAccessor,
} from "./session";

/**
 * Factory (not just a singleton): the anchor sequencer and the session
 * bindings hold per-round/per-player state, so tests take a fresh adapter
 * per case. The intersection carries the REST leg builders' session
 * capability alongside the plugin contract.
 */
export function createBgamingAdapter(): ProviderAdapter & BgamingSessionAccessor {
  const sequencer = new BgamingAnchorSequencer();
  const bindings = new BgamingBindings();

  return {
    id: "bgaming",
    hosts: [...BGAMING_HOSTS],

    match(req: CapturedRequest) {
      // Off-path and non-POST legs: null ⇒ verbatim forward, no booking.
      return matchBgaming(req);
    },

    /**
     * Stake this leg would wager. Read straight off the request so the
     * gateway can check OUR wallet before spending anything upstream.
     */
    readStake,

    async upstream(req: CapturedRequest, ctx: GatewayContext): Promise<UpstreamRequest> {
      const match = matchBgaming(req);
      // Safe default: at-most-once. Init/config legs are idempotent and may
      // retry once; spin/telemetry never retry (single attempt).
      const retryable = match !== null && isRetryableKind(match.kind);
      const route = classifyBgaming(req);
      const bound = applySessionBinding(req, route, bindings.get(ctx.userId));
      return {
        // Canonical URL: re-aimed at the provider when the game called us,
        // verbatim when it already did.
        url: canonicalUpstreamUrl(req.url),
        method: req.method,
        headers: sanitizeUpstreamHeaders(bound?.headers ?? req.headers),
        body: bound?.body ?? req.body,
        singleAttempt: !retryable,
      };
    },

    parseRound: (req, res, ctx) => {
      const route = classifyBgaming(req);
      if (route && res.body && res.body.byteLength > 0) {
        let body: unknown = null;
        try {
          body = JSON.parse(new TextDecoder().decode(res.body));
        } catch {
          body = null;
        }
        if (body !== null) {
          const binding = bindingFromInit(route, req, body);
          // Keyed by our user, not by the provider's session key: at learn
          // time our user id is the one thing stable across the init and
          // every later leg for that player.
          if (binding && ctx?.userId) bindings.learn(ctx.userId, binding);
        }
      }
      return parseRound(req, res, sequencer);
    },

    rewrite,

    applyPatches: applyBalancePatches,

    errorShape,

    // REST leg builders address the bound session through this capability
    // (see `session.ts`) — never a `switch (providerId)` at the call site.
    bgamingBindingFor(userId: string) {
      return bindings.get(userId);
    },
  };
}

export const bgamingAdapter = createBgamingAdapter();
