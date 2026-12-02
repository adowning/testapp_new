/**
 * Thunderkick host/path table (docs/thunderkick.md Flow) + request-side
 * idempotency anchors.
 *
 * Discrimination is on `servicerequests[0].requesttype` ONLY — the envelope
 * `classname` varies per game and per call, so it is useless as a discriminator.
 * Session state rides body/query tokens: there are zero cookies on the wire.
 */

import type { CapturedRequest, RouteKind, RouteMatch } from "../../types";
import { sha256HexShort } from "../../hash";
import { field, strField } from "../../round";
import { buildProviderAnchor, hashSessionParts, providerSessionKey } from "../common/anchor";
import { formField, hostOf, pathOf, queryOf, tryParseJson } from "../common/url";

/**
 * Canonical-serialization helpers live in `shared/hash` (every adapter needs
 * the same anchor recipe); re-exported here so this module owns the full
 * Thunderkick match surface.
 */
export { sha256HexShort, stableStringify } from "../../hash";
export { tryParseJson } from "../common/url";

export const THUNDERKICK_HOSTS = [
  "forfun.thunderkick.com",
  "d10seqx7f7ksi7.cloudfront.net",
] as const;

export type ThunderkickRequestType =
  | "gs.getfreesession"
  | "gs.getconfig"
  | "gs.keepalive"
  | "gs.newgameround"
  | "gs.continuegameround"
  | "telemetry-report"
  | "bootstrap-page"
  | "bootstrap-info"
  | "";

export interface ThunderkickRoute {
  kind: Exclude<RouteKind, "ws-handshake" | "ws-frame">;
  requestType: ThunderkickRequestType;
  gameId: string;
  playerId: string;
  playerSessionId: string;
  requestId: string;
  parsedBody: unknown;
}

function firstServiceRequest(parsed: unknown): Record<string, unknown> | null {
  const svc = field(parsed, "servicerequests");
  if (!Array.isArray(svc)) return null;
  const first = svc[0];
  if (typeof first !== "object" || first === null) return null;
  if (typeof field(first, "requesttype") !== "string") return null;
  return first as Record<string, unknown>;
}

/**
 * Classify a captured request. Returns null for asset legs and anything we do
 * not recognise — those are forwarded verbatim with no booking.
 */
/**
 * Our own ingress mirror: the game points `gameserviceurl` at
 * `${proxyOrigin}/tk/...`, so the same shapes arrive under a different host
 * and path prefix. Normalized to the provider's canonical path before any
 * discriminator runs.
 */
/** Monolith base for the demo surface. */
export const THUNDERKICK_BASE = "https://forfun.thunderkick.com";

/**
 * Rewrite a locally-addressed request onto the provider's canonical URL. The
 * game points its service URL at US, so `upstream` must re-aim it at the
 * provider — query (`?urid=`) and path included.
 */
export function canonicalUpstreamUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname === "forfun.thunderkick.com") return url;
    // `/tk/...` is OUR ingress mirror of the provider tree — strip it.
    const path = localizePath({ url } as CapturedRequest, u.hostname, u.pathname);
    return `${THUNDERKICK_BASE}${path}${u.search}`;
  } catch {
    return `${THUNDERKICK_BASE}/monolith`;
  }
}

function localizePath(req: CapturedRequest, host: string, path: string): string {
  if (host === "forfun.thunderkick.com") return path;
  return path.startsWith("/tk/") || path === "/tk" ? path.slice(3) || "/monolith" : path;
}

export function classifyThunderkick(req: CapturedRequest): ThunderkickRoute | null {
  const host = hostOf(req.url);
  if (host === "d10seqx7f7ksi7.cloudfront.net") return null;

  const query = queryOf(req.url);
  const path = localizePath(req, host, pathOf(req.url));

  // Bootstrap page shell: gameId rides the query string.
  if (req.method === "GET" && path === "/gamelauncher/play/generic") {
    const gameId = query.get("gameId") || query.get("gameid") || "unknown-game";
    return {
      kind: "bootstrap",
      requestType: "bootstrap-page",
      gameId,
      playerId: "",
      playerSessionId: "",
      requestId: "",
      parsedBody: null,
    };
  }

  // Bootstrap info: url-encoded form body.
  if (req.method === "POST" && path === "/gamelauncher/api/info/") {
    const gameId =
      formField(req.body, "gameId") || formField(req.body, "gameid") || "unknown-game";
    return {
      kind: "bootstrap",
      requestType: "bootstrap-info",
      gameId,
      playerId: "",
      playerSessionId: "",
      requestId: "",
      parsedBody: null,
    };
  }

  // Telemetry: fire-and-forget, always answered 204.
  if (req.method === "POST" && path === "/gamelauncher/api/report") {
    return {
      kind: "telemetry",
      requestType: "telemetry-report",
      gameId: "unknown-game",
      playerId: "",
      playerSessionId: "",
      requestId: "",
      parsedBody: tryParseJson(req.body),
    };
  }

  // Monolith: everything rides `servicerequests[0].requesttype`.
  if (req.method === "POST" && path === "/monolith") {
    const parsed = tryParseJson(req.body);
    const first = firstServiceRequest(parsed);
    if (!first) return null;
    const requestType = field(first, "requesttype") as ThunderkickRequestType;
    const gameId =
      strField(first, "gameid") || query.get("gameId") || query.get("gameid") || "unknown-game";
    const kind = kindFor(requestType);
    if (!kind) return null;
    const requestId = field(parsed, "requestid");
    return {
      kind,
      requestType,
      gameId,
      playerId: strField(first, "playerid"),
      playerSessionId: strField(first, "playersessionid"),
      requestId:
        typeof requestId === "number" || typeof requestId === "string" ? String(requestId) : "",
      parsedBody: parsed,
    };
  }

  return null;
}

function kindFor(requestType: string): ThunderkickRoute["kind"] | null {
  switch (requestType) {
    case "gs.getfreesession":
      return "bootstrap";
    case "gs.getconfig":
      return "config";
    case "gs.keepalive":
      return "telemetry";
    case "gs.newgameround":
      return "spin";
    case "gs.continuegameround":
      return "settle";
    default:
      return null;
  }
}

/**
 * Request-side idempotency anchor: `playerid:requesttype:requestid + body
 * hash`, with the session half hashed (never a raw token in a correlator).
 * `requestid` is monotone per session so anchors are unique per attempt;
 * `urid` is a ref only, never the anchor (it never repeats).
 */
export function buildAnchor(
  route: Pick<
    ThunderkickRoute,
    "gameId" | "playerId" | "playerSessionId" | "requestType" | "requestId" | "parsedBody"
  >,
): string {
  // The `leg` segment is our `requesttype` (not the coarser RouteKind): anchors
  // stay byte-stable and keep discriminating bootstrap/config/spin/settle.
  return buildProviderAnchor({
    providerId: "thunderkick",
    gameId: route.gameId,
    sessionHash: hashSessionParts([route.playerId, route.playerSessionId]),
    leg: route.requestType,
    requestId: route.requestId,
    body: route.parsedBody,
  });
}

/** Opaque per-session correlator for the serialisation queue. */
export function sessionKeyFor(gameId: string, playerId: string, playerSessionId: string): string {
  const hash =
    playerId || playerSessionId
      ? sha256HexShort(`tk-session:${playerId}:${playerSessionId}`, 32)
      : null;
  return providerSessionKey("thunderkick", gameId, hash);
}

/**
 * Adapter-facing `match`: the classified route projected onto the shared
 * `RouteMatch` shape. Unrecognised and asset legs return null (verbatim
 * forward, no booking).
 */
export function matchThunderkick(req: CapturedRequest): RouteMatch | null {
  const route = classifyThunderkick(req);
  if (!route) return null;
  return {
    kind: route.kind,
    gameId: route.gameId,
    sessionKey: sessionKeyFor(route.gameId, route.playerId, route.playerSessionId),
    // requestid is monotone per session and the body hash covers the rest:
    // identical requests share the anchor (genuine retry dedupe), distinct
    // spins never do — no sequencer needed.
    requestAnchor: buildAnchor(route),
  };
}
