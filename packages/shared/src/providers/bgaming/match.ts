/**
 * BGaming path-shape matcher + request-side idempotency anchors.
 *
 * The demo backend is a single per-session JSON endpoint,
 * `POST /api/{Game}/{numericSessionId}/{uuidPlayToken}`, learned per page
 * load from the entry page's `window.__OPTIONS__` (never constructed from
 * parts we invent). Discrimination is on the body's `command` ONLY:
 * `init` (open/configure), `spin` (slots), `play` (Plinko). There is no
 * settle/rollback/cancel vocabulary — a single POST resolves immediately.
 *
 * Anchor recipe (shared `buildProviderAnchor` segments):
 *   `bgaming:{game}:{sha16(sessionId:playToken)}:{round_series_id}:{command}:{sha16(canonical body)}`
 * Session ids are hashed, never embedded raw, and volatile ids
 * (`launch_token`, csrf values) never enter the anchor — the Thunderkick
 * `urid` rule, same hazard.
 */

import type { CapturedRequest, RouteKind, RouteMatch } from "../../types";
import { sha256HexShort, stableStringify } from "../../hash";
import { field } from "../../round";
import { providerSessionKey } from "../common/anchor";
import { CappedMap } from "../common/sessionStore";
import { hostOf, pathOf, tryParseJson } from "../common/url";
import { BGAMING_UPSTREAM_ORIGIN } from "../../catalog";

export const BGAMING_HOSTS = ["demo.bgaming-network.com"] as const;

/** Ingress prefix our `/bg/*` passthrough mirrors (cf. Thunderkick `/tk/`). */
export const BGAMING_INGRESS_PREFIX = "/bg/";

const API_RE = /^\/api\/([^/]+)\/(\d+)\/([0-9a-f-]+)\/?$/i;

export interface MatchedApi {
  gameId: string;
  sessionId: string;
  playToken: string;
}

export function matchApiPath(pathname: string): MatchedApi | null {
  const m = API_RE.exec(pathname);
  if (!m || !m[1] || !m[2] || !m[3]) return null;
  return { gameId: m[1], sessionId: m[2], playToken: m[3] };
}

/**
 * Wire commands. There is no `timer` member on purpose: a sweep of every
 * harvested BGaming log found no `{"command":"timer"}` leg (the only HAR
 * hits are JS timer identifiers inside the game bundle), so a timer leg —
 * like any other unknown command — is `other`/telemetry and forwards
 * verbatim with no booking.
 */
export type BgCommand = "init" | "spin" | "play" | "telemetry-init" | "other";

/**
 * Command discriminator. `{command:"init",options:{balance:true}}` is a
 * balance-poll telemetry leg, not an open — same envelope, no money, so it
 * must not ride the config path's retry policy into a duplicate open.
 */
export function classifyCommand(body: unknown): BgCommand {
  if (typeof body !== "object" || body === null) return "other";
  const cmd = field(body, "command");
  if (cmd === "spin") return "spin";
  if (cmd === "play") return "play";
  if (cmd === "init") {
    const options = field(body, "options");
    if (
      typeof options === "object" &&
      options !== null &&
      (options as { balance?: unknown }).balance === true
    ) {
      return "telemetry-init";
    }
    return "init";
  }
  return "other";
}

export interface BgamingRoute {
  kind: Exclude<RouteKind, "ws-handshake" | "ws-frame">;
  command: BgCommand;
  gameId: string;
  sessionId: string;
  playToken: string;
  /** Provider api path as addressed (`/api/{Game}/{session}/{token}`). */
  apiPath: string;
  roundSeriesId: string | number;
  parsedBody: unknown;
}

function localizePath(host: string, path: string): string {
  if (host === "demo.bgaming-network.com") return path;
  if (path.startsWith(BGAMING_INGRESS_PREFIX)) return path.slice("/bg".length) || "/api";
  return path;
}

/**
 * Rewrite a locally-addressed request onto the provider's canonical URL. The
 * game points its api URL at US, so `upstream` must re-aim it at the
 * provider — path and query included.
 */
export function canonicalUpstreamUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname.toLowerCase() === "demo.bgaming-network.com") return url;
    const path = localizePath(u.hostname.toLowerCase(), u.pathname);
    return `${BGAMING_UPSTREAM_ORIGIN}${path}${u.search}`;
  } catch {
    return `${BGAMING_UPSTREAM_ORIGIN}/api`;
  }
}

/**
 * Classify a captured request. Returns null for anything off the api path
 * and for non-POST legs — those are forwarded verbatim with no booking.
 */
export function classifyBgaming(req: CapturedRequest): BgamingRoute | null {
  if (req.method !== "POST") return null;
  const host = hostOf(req.url);
  const apiPath = localizePath(host, pathOf(req.url));
  const api = matchApiPath(apiPath);
  if (!api) return null;
  const parsedBody = tryParseJson(req.body);
  const command = classifyCommand(parsedBody);
  const extra = field(parsedBody, "extra_data");
  const series = typeof extra === "object" && extra !== null
    ? (extra as { round_series_id?: unknown }).round_series_id
    : undefined;
  return {
    kind: kindFor(command),
    command,
    gameId: api.gameId,
    sessionId: api.sessionId,
    playToken: api.playToken,
    apiPath,
    roundSeriesId: typeof series === "number" || typeof series === "string" ? series : "none",
    parsedBody: parsedBody ?? {},
  };
}

function kindFor(command: BgCommand): BgamingRoute["kind"] {
  // `init` opens/configures the session (retryable); the balance-poll and any
  // unknown command are telemetry — both parse to null and forward verbatim,
  // and both stay single-attempt so a stray retry can never double a side
  // effect we do not model.
  switch (command) {
    case "spin":
    case "play":
      return "spin";
    case "init":
      return "config";
    case "telemetry-init":
    case "other":
      return "telemetry";
  }
}

/**
 * Request-side (base) idempotency anchor. NOTE on the `#n` suffix: unlike
 * Thunderkick's monotone `requestid` legs, BGaming request bodies carry no
 * per-round nonce — N identical consecutive plays share command +
 * round_series_id + body hash (observed: 7 identical Plinko `play` bodies →
 * 7 different results). The bare base anchor would collapse them into one
 * booking key, so the adapter's parse step appends the per-session `#n`
 * occurrence suffix (see `BgamingAnchorSequencer`) to the BOOKING anchor.
 * `match()` stays pure on purpose: it runs outside the gateway's per-wallet
 * critical section, so sequencing there could pair the wrong suffix with a
 * leg under concurrency. The base anchor is still what `request.anchor` refs
 * carry for audit.
 */
export function buildAnchor(route: Pick<
  BgamingRoute,
  "gameId" | "sessionId" | "playToken" | "roundSeriesId" | "command" | "parsedBody"
>): string {
  // Joined by hand (not via the common builder): the established BGaming
  // anchor orders the segments `series:command`, and byte-compat with the
  // harvested golden anchors pins that order. Same ingredients — hashed
  // session, canonical body hash — same guarantees.
  return [
    "bgaming",
    route.gameId,
    sha256HexShort(`${route.sessionId}:${route.playToken}`),
    String(route.roundSeriesId),
    route.command,
    sha256HexShort(stableStringify(route.parsedBody ?? null)),
  ].join(":");
}

/** Opaque per-session correlator for the serialisation queue. */
export function sessionKeyFor(gameId: string, sessionId: string, playToken: string): string {
  return providerSessionKey(
    "bgaming",
    gameId,
    sha256HexShort(`bgw-session:${sessionId}:${playToken}`, 32),
  );
}

/**
 * Per-session anchor sequencer. Keyed by session + base anchor so unrelated
 * legs never share a counter; the first occurrence keeps the bare base
 * anchor and later identical legs take `#1`, `#2`, … Safe because money
 * legs are single-attempt (never retried): every parsed spin/play request
 * IS a new round, so the counter cannot fork a genuine retry. Bounded
 * (FIFO) so a long-lived adapter cannot grow without bound.
 */
export class BgamingAnchorSequencer {
  private readonly counts: CappedMap<string, number>;

  constructor(cap = 20_000) {
    this.counts = new CappedMap<string, number>(cap);
  }

  /** Booking anchor for one parsed money leg. */
  next(sessionKey: string, base: string): string {
    const key = `${sessionKey}\n${base}`;
    const n = this.counts.get(key) ?? 0;
    this.counts.set(key, n + 1);
    return n === 0 ? base : `${base}#${n}`;
  }

  get size(): number {
    return this.counts.size;
  }
}

/**
 * Adapter-facing `match`: the classified route projected onto the shared
 * `RouteMatch` shape. Unrecognised legs return null (verbatim forward, no
 * booking). Pure — see `buildAnchor` for why sequencing lives in parse.
 */
export function matchBgaming(req: CapturedRequest): RouteMatch | null {
  const route = classifyBgaming(req);
  if (!route) return null;
  return {
    kind: route.kind,
    gameId: route.gameId,
    sessionKey: sessionKeyFor(route.gameId, route.sessionId, route.playToken),
    requestAnchor: buildAnchor(route),
  };
}
