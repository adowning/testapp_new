/**
 * BGaming REST leg builders + server-side session bootstrap.
 *
 * A game client cannot use the typed RPC surface, so the server's REST
 * endpoints build provider-shaped legs and broker them through the gateway.
 * Everything BGaming-shaped about those legs lives here (the adapter owns
 * its wire format); `gameRoutes.ts` only holds the provider-keyed dispatch
 * table, never a `switch (providerId)`.
 *
 * Bootstrap has two stages because the session is minted by a PAGE LOAD, not
 * by an api call: (1) GET the entry page and scrape `window.__OPTIONS__`
 * (`api` url + csrf token), capturing the demo cookies; (2) POST the `init`
 * leg through the gateway so the adapter learns the binding every later leg
 * needs. When a binding is already learned (a game client played, or a test
 * brokered init directly), stage 1 is skipped — the binding is authoritative.
 */

import type {
  CapturedRequest,
  GatewayErrorCode,
  ProviderAdapter,
  RouteMatch,
} from "../../types";
import { BGAMING_UPSTREAM_ORIGIN } from "../../catalog";
import { bgamingBindingFor, type BgamingBinding } from "./session";

/** Minimal gateway surface `ensureBgamingSession` needs (structural). */
export interface LegGateway {
  handle(
    req: CapturedRequest,
    adapter: ProviderAdapter,
    match: RouteMatch,
    userId: string,
  ): Promise<{ body: Uint8Array | null }>;
}

export interface SessionSetup {
  bootstrapped: boolean;
  configOk: boolean;
}

/** Plinko options carried on the REST spin input (defaults: low / 8 rows). */
export interface PlinkoOptions {
  riskLevel?: string;
  rows?: number;
}

export function isPlinkoGame(providerGameId: string): boolean {
  return providerGameId === "Plinko";
}

/**
 * Default REST stake per game (integer FUN units): each game's own default
 * bet where observed (Plinko `min_bet` 100, Aviamasters default 50), else
 * the Bonanza default 20. Off-ladder defaults would fault every default
 * spin upstream with 422, so the default is provider-owned data, not a
 * guess at the call site.
 */
export function defaultStakeFor(providerGameId: string): number {
  if (providerGameId === "Plinko") return 100;
  if (providerGameId === "Aviamasters") return 50;
  return 20;
}

/** Entry page that mints the session (`window.__OPTIONS__` lives here). */
export function entryUrl(providerGameId: string): string {
  return `${BGAMING_UPSTREAM_ORIGIN}/play/${providerGameId}/FUN?server=demo`;
}

export interface ScrapedOptions {
  /** Full upstream api url (`/api/{Game}/{session}/{token}`). */
  api: string;
  csrfName: string;
  csrfValue: string;
}

/**
 * Pulls `window.__OPTIONS__` out of entry-page HTML. Tolerates the keys we
 * need appearing in any order with single or double quotes; returns null
 * when the page does not carry a usable session descriptor.
 */
export function scrapeOptions(html: string): ScrapedOptions | null {
  const api = /["']api["']\s*:\s*["']([^"']*\/api\/[^"']+)["']/.exec(html)?.[1] ?? "";
  const csrfName =
    /["']csrfTokenHeaderName["']\s*:\s*["']([^"']+)["']/.exec(html)?.[1] ?? "X-CSRF-Token";
  const csrfValue = /["']csrfTokenHeaderValue["']\s*:\s*["']([^"']+)["']/.exec(html)?.[1] ?? "";
  if (api === "" || csrfValue === "") return null;
  return { api, csrfName, csrfValue };
}

/**
 * Points a fetched entry page's api URL at our `/bg` broker, stamping our
 * `playToken` alongside it (query form — the api path itself keeps the
 * UPSTREAM play token the demo backend requires). Returns null when the
 * page carries no api URL to rewrite.
 *
 * Only `api` is re-aimed: the init payload's `provable_fair.verify_url`
 * and `websocket_url` stay direct to the provider — read-only auxiliaries
 * with no balance to substitute and nothing to book.
 */
export function rewriteBgamingApi(src: string, origin: string, playToken: string): string | null {
  const m = /(["']api["']\s*:\s*["'])https?:\/\/demo\.bgaming-network\.com(\/api\/[^"']+)(["'])/.exec(src);
  if (!m) return null;
  const sep = m[2]!.includes("?") ? "&" : "?";
  return (
    src.slice(0, m.index) +
    `${m[1]}${origin}/bg${m[2]}${sep}playToken=${playToken}${m[3]}` +
    src.slice(m.index + m[0].length)
  );
}

/** `init` leg — opens/configures the bound session. */
export function buildInitBody(roundSeriesId: number): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({ command: "init", extra_data: { round_series_id: roundSeriesId } }),
  );
}

/** Slots `spin` leg. Integers on the wire — never floats. */
export function buildSpinBody(opts: { bet: number; roundSeriesId: number }): Uint8Array {
  assertBet(opts.bet);
  return new TextEncoder().encode(
    JSON.stringify({
      command: "spin",
      options: { bet: opts.bet },
      extra_data: { round_series_id: opts.roundSeriesId },
    }),
  );
}

/** Plinko `play` leg. */
export function buildPlayBody(opts: {
  bet: number;
  riskLevel: string;
  rows: number;
  roundSeriesId: number;
}): Uint8Array {
  assertBet(opts.bet);
  return new TextEncoder().encode(
    JSON.stringify({
      command: "play",
      options: { bet: opts.bet, risk_level: opts.riskLevel, rows: opts.rows },
      extra_data: { round_series_id: opts.roundSeriesId },
    }),
  );
}

function assertBet(bet: number): void {
  if (!Number.isSafeInteger(bet) || bet < 0) {
    throw Object.assign(new Error(`BGaming: non-integer bet: ${String(bet)}`), {
      code: "ERR_INVALID_AMOUNT" satisfies GatewayErrorCode,
    });
  }
}

/**
 * Capture a leg against our own `/bg` ingress mirror, addressed at the
 * bound session. Null when no binding is learned yet — callers ensure the
 * session first.
 */
export function captureForBinding(
  origin: string,
  adapter: ProviderAdapter,
  userId: string,
  body: Uint8Array,
): CapturedRequest | null {
  const binding = bgamingBindingFor(adapter, userId);
  if (!binding) return null;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (binding.csrfValue !== "") headers[binding.csrfName] = binding.csrfValue;
  if (binding.cookie !== "") headers["Cookie"] = binding.cookie;
  return { url: `${origin}/bg${binding.apiPath}`, method: "POST", headers, body };
}

/**
 * Capture a spin/play leg against the bound session: Plinko games get the
 * `play` shape (with validated risk/rows), everything else the slots `spin`
 * shape. The series id is the binding's own — one id per session.
 */
export function captureSpin(
  origin: string,
  adapter: ProviderAdapter,
  userId: string,
  providerGameId: string,
  stakeMinor: number,
  opts: PlinkoOptions = {},
): CapturedRequest | null {
  const binding = bgamingBindingFor(adapter, userId);
  if (!binding) return null;
  const seriesId = /^\d+$/.test(binding.roundSeriesId)
    ? Number(binding.roundSeriesId)
    : Date.now();
  const body = isPlinkoGame(providerGameId)
    ? buildPlayBody({
      bet: stakeMinor,
      riskLevel: opts.riskLevel ?? "low",
      rows: opts.rows ?? 8,
      roundSeriesId: seriesId,
    })
    : buildSpinBody({ bet: stakeMinor, roundSeriesId: seriesId });
  return captureForBinding(origin, adapter, userId, body);
}

/** Minimal fetch surface the bootstrap scrape needs (structural). */
export interface ScrapeFetch {
  (url: string, init?: { redirect?: RequestRedirect; headers?: Record<string, string> }): Promise<{
    text(): Promise<string>;
    headers: { get(name: string): string | null; getSetCookie?(): string[] };
  }>;
}

function cookiesOf(res: { headers: { get(n: string): string | null; getSetCookie?(): string[] } }): string {
  const jar = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const parts = jar
    .map((line) => line.split(";")[0]?.trim() ?? "")
    .filter((pair) => pair.includes("="));
  return parts.join("; ");
}

/**
 * Ensure the live upstream session for this user + game: scrape the entry
 * page for `__OPTIONS__` (unless a binding is already learned), then broker
 * the `init` leg through the gateway so the adapter learns the binding from
 * the same reply the game client would see. `force` re-scrapes + re-inits
 * even when a binding exists — the recovery path for a spent session.
 */
export async function ensureBgamingSession(
  gateway: LegGateway,
  adapter: ProviderAdapter,
  userId: string,
  providerGameId: string,
  origin: string,
  opts?: { force?: boolean; fetchImpl?: ScrapeFetch },
): Promise<SessionSetup> {
  if (!opts?.force && bgamingBindingFor(adapter, userId)) {
    return { bootstrapped: true, configOk: true };
  }

  const doFetch: ScrapeFetch = opts?.fetchImpl ?? (fetch as unknown as ScrapeFetch);
  let html: string;
  let cookie = "";
  try {
    const page = await doFetch(entryUrl(providerGameId), { redirect: "follow" });
    html = await page.text();
    cookie = cookiesOf(page);
  } catch {
    return { bootstrapped: false, configOk: false };
  }
  const scraped = scrapeOptions(html);
  if (!scraped) return { bootstrapped: false, configOk: false };

  let apiPath: string;
  try {
    apiPath = new URL(scraped.api).pathname;
  } catch {
    return { bootstrapped: false, configOk: false };
  }

  const seriesId = Date.now();
  const captured: CapturedRequest = {
    url: `${origin}/bg${apiPath}`,
    method: "POST",
    headers: {
      "content-type": "application/json",
      [scraped.csrfName]: scraped.csrfValue,
      ...(cookie !== "" ? { Cookie: cookie } : {}),
    },
    body: buildInitBody(seriesId),
  };
  const match = adapter.match(captured);
  if (!match) return { bootstrapped: false, configOk: false };
  const result = await gateway.handle(captured, adapter, match, userId);

  // The gateway's parse step learns the binding; confirm it landed — and
  // confirm the init reply carried the session's config surface.
  const learned = bgamingBindingFor(adapter, userId);
  if (!learned) return { bootstrapped: false, configOk: false };
  return { bootstrapped: true, configOk: isInitReply(result.body) };
}

function isInitReply(body: Uint8Array | null): boolean {
  if (!body || body.byteLength === 0) return false;
  let decoded: unknown = null;
  try {
    decoded = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return false;
  }
  if (typeof decoded !== "object" || decoded === null) return false;
  const obj = decoded as Record<string, unknown>;
  if (Array.isArray(obj["errors"])) return false;
  return obj["balance"] !== undefined;
}

export type { BgamingBinding };
