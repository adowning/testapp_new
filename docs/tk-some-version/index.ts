/**
 * Thunderkick provider adapter (plan 06): match / upstream / parseRound /
 * rewrite / errorShape. Demo-only (`playMode=demo`, `accounttype:"FREE"`,
 * `regulator:"DOTCOM"`); no RNG, no real-money legs.
 */

import type {
  CapturedRequest,
  GatewayContext,
  ProviderAdapter,
  RouteMatch,
  UpstreamRequest,
} from "../../core/types";
import { sanitizeHeaders } from "../../transport/upstream";
import { errorShape } from "./errors";
import { buildAnchor, classifyThunderkick, sessionKeyFor, THUNDERKICK_HOSTS } from "./match";
import { parseRound } from "./parse";
import { rewrite } from "./rewrite";

/**
 * Factory (not just a singleton): the opener-stake ledger holds per-round
 * state, so tests take a fresh adapter per case.
 */
export function createThunderkickAdapter(): ProviderAdapter {
  const openerStakes = new Map<string, number>();

  return {
    id: "thunderkick",
    hosts: THUNDERKICK_HOSTS,

    match(req: CapturedRequest): RouteMatch | null {
      const route = classifyThunderkick(req);
      // Asset legs and unrecognised paths: verbatim forward, no booking.
      if (!route) return null;
      return {
        kind: route.kind,
        gameId: route.gameId,
        sessionKey: sessionKeyFor(route.gameId, route.playerId, route.playerSessionId),
        // requestid is monotone per session and the body hash covers the
        // rest: identical requests share the anchor (genuine retry dedupe),
        // distinct spins never do — no sequencer needed.
        requestAnchor: buildAnchor(route),
      };
    },

    async upstream(req: CapturedRequest, _ctx: GatewayContext): Promise<UpstreamRequest> {
      const route = classifyThunderkick(req);
      // Safe default: at-most-once. Bootstrap/config are idempotent and may
      // retry once; spin/settle/telemetry never retry (06 §4 single-attempt).
      const singleAttempt =
        route === null || (route.kind !== "bootstrap" && route.kind !== "config");
      return {
        // Verbatim URL — including `?urid=` — method, headers, body (06 §2:
        // never "fix" the content-type; spins are JSON under form-urlencoded).
        url: req.url,
        method: req.method,
        headers: sanitizeHeaders(req.headers, req.body),
        body: req.body,
        singleAttempt,
      };
    },

    parseRound: (req, res) => parseRound(req, res, openerStakes),
    rewrite,
    errorShape,
  };
}

export const thunderkickAdapter = createThunderkickAdapter();
