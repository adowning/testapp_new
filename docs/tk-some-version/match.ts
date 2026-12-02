/**
 * Thunderkick host/path table (06 §2) + request-side idempotency anchors (06 §4).
 * Discriminates ONLY on `servicerequests[0].requesttype` — envelope `classname`
 * varies per game and call, so it is useless as a discriminator.
 */

import { createHash } from "node:crypto";
import type { CapturedRequest, RouteKind } from "../../core/types";

export const THUNDERKICK_HOSTS = ["forfun.thunderkick.com", "d10seqx7f7ksi7.cloudfront.net"] as const;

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

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function queryOf(url: string): URLSearchParams {
  try {
    return new URL(url).searchParams;
  } catch {
    return new URLSearchParams();
  }
}

export function tryParseJson(body: Uint8Array | null): unknown {
  if (!body || body.byteLength === 0) return null;
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
}

/** One-off unknown-shape field read: `in`-narrowed, never an inline cast. */
function field(obj: unknown, name: string): unknown {
  if (typeof obj === "object" && obj !== null && name in obj) {
    return (obj as Record<string, unknown>)[name];
  }
  return undefined;
}

function strField(obj: unknown, name: string): string {
  const v = field(obj, name);
  return typeof v === "string" ? v : "";
}

function formField(body: Uint8Array | null, name: string): string {
  if (!body) return "";
  const text = new TextDecoder().decode(body);
  for (const pair of text.split("&")) {
    const [k, v = ""] = pair.split("=");
    if (k === name) return decodeURIComponent(v.replace(/\+/g, " "));
  }
  return "";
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
 * not recognise — the gateway forwards those verbatim with no booking.
 * Zero cookies on the wire (06 §2): session state is body tokens only.
 */
export function classifyThunderkick(req: CapturedRequest): ThunderkickRoute | null {
  const host = hostOf(req.url);
  if (host === "d10seqx7f7ksi7.cloudfront.net") return null;
  if (host !== "forfun.thunderkick.com") return null;

  const path = pathOf(req.url);
  const query = queryOf(req.url);

  // Bootstrap page shell (06 §3.1): gameId rides the query string.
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

  // Bootstrap info (06 §3.2): url-encoded form body.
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

  // Telemetry (06 §2): fire-and-forget, always answered 204.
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
      requestId: typeof requestId === "number" || typeof requestId === "string" ? String(requestId) : "",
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

/** Stable stringify with sorted keys — canonical form for anchor hashing. */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
  return `{${entries.join(",")}}`;
}

export function sha256HexShort(input: string, chars = 16): string {
  return createHash("sha256").update(input, "utf8").digest("hex").slice(0, chars);
}

/**
 * Request-side idempotency anchor (06 §4): `playerid:requesttype:requestid +
 * body hash`, with the session half hashed (never a raw token in captures).
 * `requestid` is monotone per session so anchors are unique per attempt;
 * `urid` is recorded as a ref, never used as the anchor (it never repeats).
 */
export function buildAnchor(
  route: Pick<
    ThunderkickRoute,
    "gameId" | "playerId" | "playerSessionId" | "requestType" | "requestId" | "parsedBody"
  >,
): string {
  const session = sha256HexShort(`${route.playerId}:${route.playerSessionId}`);
  const bodyHash = sha256HexShort(stableStringify(route.parsedBody ?? null));
  return ["thunderkick", route.gameId, session, route.requestType, route.requestId, bodyHash].join(
    ":",
  );
}

/** Opaque per-session correlator for the gateway serialisation queue. */
export function sessionKeyFor(gameId: string, playerId: string, playerSessionId: string): string {
  if (!playerId && !playerSessionId) return `thunderkick:${gameId}:bootstrap`;
  return `thunderkick:${gameId}:${sha256HexShort(`tk-session:${playerId}:${playerSessionId}`, 32)}`;
}
