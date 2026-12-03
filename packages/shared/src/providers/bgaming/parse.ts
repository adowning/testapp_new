/**
 * BGaming upstream response → shared `NormalizedRound`.
 *
 * Two response shapes, keyed structurally (never on `command` echo):
 * slots (`outcome` + `flow`, round id is `flow.round_id`) and Plinko (`bets`
 * + `game` + `result`, no provider round id — the request anchor, sequenced,
 * is the round id). Both are single-shot: `state === "closed"` is terminal,
 * anything else is filed without posting. Money is integer FUN units on the
 * wire already; `bgToMinor` is the single integer boundary and fails closed
 * on anything that is not a non-negative safe integer.
 */

import type { Minor } from "../../money";
import { minorUnit } from "../../money";
import { FUTURE_MARKERS } from "../../errors";
import { field, hasFutureMarkers, isTruthyMarker, strField } from "../../round";
import type {
  CapturedRequest,
  NormalizedRound,
  RoundRef,
  UpstreamResponse,
} from "../../types";
import { isMoneyKind } from "../common/kinds";
import {
  BgamingAnchorSequencer,
  buildAnchor,
  classifyBgaming,
  sessionKeyFor,
  type BgamingRoute,
} from "./match";

/** BGaming money: integer wallet units, fixed adapter constant, no FX. */
export const FUN_CURRENCY = "FUN";

/** Depth ceiling for the unknown-shape marker scan. */
const MARKER_DEPTH = 3;

interface MoneyRead {
  minor: Minor;
  path: string;
  raw: string;
}

/**
 * Wire value → minor units. BGaming sends integers; a float, a numeric
 * string, or anything non-integral is a contract violation, not a rounding
 * puzzle — fail closed instead of inventing money.
 */
export function bgToMinor(raw: unknown, path: string): MoneyRead {
  if (typeof raw !== "number") {
    throw Object.assign(new Error(`BGaming: non-integer money field at ${path}: ${String(raw)}`), {
      code: "ERR_INVALID_AMOUNT",
    });
  }
  return { minor: minorUnit(raw, path), path, raw: String(raw) };
}

function tryMoney(raw: unknown, path: string): MoneyRead | null {
  try {
    return bgToMinor(raw, path);
  } catch {
    return null;
  }
}

/**
 * Request-side stake, in minor units — what the LOCAL balance check needs
 * BEFORE we spend anything upstream. Only `spin`/`play` legs carry one;
 * everything else (init, balance polls, unknown commands) prices nothing.
 * Null when the leg carries no usable stake — the parse step then fails
 * closed to review rather than booking an unpriced terminal leg.
 */
export function readStake(req: CapturedRequest): Minor | null {
  const route = classifyBgaming(req);
  if (!route) return null;
  return readStakeFromRoute(route)?.minor ?? null;
}

export function readStakeFromRoute(route: BgamingRoute): MoneyRead | null {
  if (route.command !== "spin" && route.command !== "play") return null;
  return tryMoney(field(field(route.parsedBody, "options"), "bet"), "options.bet");
}

function isSlotsBody(body: Record<string, unknown>): boolean {
  return (
    typeof body["outcome"] === "object" && body["outcome"] !== null &&
    typeof body["flow"] === "object" && body["flow"] !== null
  );
}

function isPlinkoBody(body: Record<string, unknown>): boolean {
  return (
    typeof body["bets"] === "object" && body["bets"] !== null &&
    typeof body["game"] === "object" && body["game"] !== null && "result" in body
  );
}

/**
 * Parse one upstream reply. Returns null when there is nothing to book
 * (init/config legs, telemetry, unparseable bodies, unknown shapes).
 *
 * Upstream fault envelopes (`{errors:[...]}`) on money legs come back as a
 * non-terminal review round — post nothing, but keep a trail. A null here
 * would forward verbatim with no record that the provider refused the leg.
 * Transport faults (Cloudflare HTML, empty bodies) stay null: there is no
 * provider statement to file, and the gateway forwards the bytes untouched.
 *
 * `sequencer` is the adapter instance's per-session occurrence counter (see
 * `match.ts`): every parsed money leg takes the next `#n` booking anchor so
 * identical consecutive bodies still book as separate rounds.
 */
export function parseRound(
  req: CapturedRequest,
  res: UpstreamResponse,
  sequencer: BgamingAnchorSequencer = new BgamingAnchorSequencer(),
): NormalizedRound | null {
  if (!res.body || res.body.byteLength === 0) return null;
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(res.body));
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;
  const obj = body as Record<string, unknown>;

  const route = classifyBgaming(req);
  if (!route) return null;

  // Semantic fault envelope: file for review on money legs, verbatim
  // (null) everywhere else — an init refusal is not a round.
  if (Array.isArray(obj["errors"])) {
    if (!isMoneyKind(route.kind)) return null;
    const anchor = buildAnchor(route);
    const stake = readStakeFromRoute(route);
    const first = obj["errors"][0];
    const desc = typeof first === "object" && first !== null
      ? `code=${String((first as Record<string, unknown>)["code"] ?? "?")} desc=${
        String((first as Record<string, unknown>)["desc"] ?? "?")
      }`
      : "unknown";
    return {
      providerId: "bgaming",
      gameId: route.gameId,
      roundId: anchor,
      currency: FUN_CURRENCY,
      terminal: false,
      stakeMinor: stake?.minor ?? 0,
      winMinor: 0,
      anchor,
      refs: [
        ...(stake ? [{ path: stake.path, value: stake.raw }] : []),
        { path: "upstream.error", value: desc },
        { path: "request.anchor", value: anchor },
      ],
      review: true,
      reason: "upstream.error",
    };
  }

  if (isSlotsBody(obj)) return parseSlots(route, obj, sequencer);
  if (isPlinkoBody(obj)) return parsePlinko(route, obj, sequencer);
  // Balance-sync: init-shaped responses (config + balance-poll telemetry)
  // carry the UPSTREAM demo wallet, which the game displays. Parse them into
  // a moneyless, non-terminal round so the gateway rewrites the balance to
  // ours. No review flag: this is healthy traffic, and the history filter
  // (terminal || stake > 0 || review) keeps it out of the player view while
  // the trail keeps the provenance. Money legs keep the old rule — a spin
  // answered without a money shape stays verbatim (fail-safe, no booking).
  if (!isMoneyKind(route.kind)) return parseBalanceSync(route, obj);
  return null;
}

/**
 * Init-shaped body → moneyless sync round, or null when there is no usable
 * balance to rewrite (malformed mirrors stay verbatim, never invented).
 * The `balance.sync` reason is the rewrite dispatch key (see `rewrite.ts`):
 * wallet-only patches, so the in-game meter keeps its upstream value.
 */
function parseBalanceSync(route: BgamingRoute, body: Record<string, unknown>): NormalizedRound | null {
  const anchor = buildAnchor(route);
  const balance = body["balance"];
  let ref: RoundRef | null = null;
  if (typeof balance === "number") {
    if (!Number.isSafeInteger(balance) || balance < 0) return null;
    ref = { path: "balance", value: String(balance) };
  } else if (typeof balance === "object" && balance !== null) {
    const wallet = (balance as Record<string, unknown>)["wallet"];
    if (typeof wallet !== "number" || !Number.isSafeInteger(wallet) || wallet < 0) return null;
    ref = { path: "balance.wallet", value: String(wallet) };
  } else {
    return null;
  }
  return {
    providerId: "bgaming",
    gameId: route.gameId,
    roundId: anchor,
    currency: FUN_CURRENCY,
    terminal: false,
    stakeMinor: 0,
    winMinor: 0,
    anchor,
    refs: [ref, { path: "request.anchor", value: anchor }],
    reason: "balance.sync",
  };
}

function baseRefs(route: BgamingRoute, anchor: string, state: string): RoundRef[] {
  return [
    { path: "state", value: state },
    { path: "request.anchor", value: anchor },
  ];
}

/**
 * BGaming bonus vocabulary with firing paths, for precise review filings.
 * Same key table, truthiness, and depth as `hasFutureMarkers` — so a bonus
 * reason always agrees with the fail-closed scan — but reports WHERE each
 * signal fired (`flow.purchased_feature`, `outcome.storage.super_spin`)
 * instead of a bare boolean.
 */
function findBonusSignals(body: Record<string, unknown>): RoundRef[] {
  const refs: RoundRef[] = [];
  const visit = (value: unknown, path: string, depth: number): void => {
    if (depth < 0 || typeof value !== "object" || value === null) return;
    const entries = Array.isArray(value)
      ? value.map((v, i) => [String(i), v] as const)
      : Object.entries(value as Record<string, unknown>);
    for (const [key, v] of entries) {
      const at = path === "" ? key : `${path}.${key}`;
      if (FUTURE_MARKERS[key] === true && isTruthyMarker(v)) {
        refs.push({ path: at, value: summarizeMarker(v) });
      }
      if (typeof v === "object" && v !== null) visit(v, at, depth - 1);
    }
  };
  visit(body, "", MARKER_DEPTH);
  return refs;
}

function summarizeMarker(v: unknown): string {
  if (typeof v === "object" && v !== null) {
    const keys = Object.keys(v);
    return keys.length <= 4 ? keys.join(",") : `${String(keys.length)} keys`;
  }
  return String(v);
}

function parseSlots(
  route: BgamingRoute,
  body: Record<string, unknown>,
  sequencer: BgamingAnchorSequencer,
): NormalizedRound | null {
  const outcome = body["outcome"] as Record<string, unknown>;
  const flow = body["flow"] as Record<string, unknown>;
  const state = strField(flow, "state");
  const baseAnchor = buildAnchor(route);
  const sessionKey = sessionKeyFor(route.gameId, route.sessionId, route.playToken);
  const roundIdRaw = flow["round_id"];
  if (typeof roundIdRaw !== "number" && typeof roundIdRaw !== "string") return null;

  const base = {
    providerId: "bgaming",
    gameId: route.gameId,
    roundId: String(roundIdRaw),
    currency: FUN_CURRENCY,
    anchor: baseAnchor,
    refs: baseRefs(route, baseAnchor, state),
  };

  const stake = readStakeFromRoute(route);
  const win = tryMoney(outcome["win"], "outcome.win");
  const betEcho = tryMoney(outcome["bet"], "outcome.bet");

  // Non-terminal legs (bonus continuations we do not model — none observed in
  // any log): read what we can, post nothing. Filed as pending (visible as
  // "partial", not review) with any firing bonus signals attached.
  if (state !== "closed") {
    return {
      ...base,
      terminal: false,
      stakeMinor: stake?.minor ?? 0,
      winMinor: win?.minor ?? 0,
      refs: [
        ...(stake ? [{ path: stake.path, value: stake.raw }] : []),
        ...(win ? [{ path: win.path, value: win.raw }] : []),
        ...findBonusSignals(body),
        ...base.refs,
      ],
      reason: "bonus.pending",
    };
  }

  // Future round modifiers (free spins, super spins, purchased features):
  // capture + terminal:false, never post. A firing bonus signal names the
  // filing; anything else keeps the generic unknown-shape reason.
  const bonus = findBonusSignals(body);
  if (!win || !betEcho || bonus.length > 0 || hasFutureMarkers(body, MARKER_DEPTH)) {
    const freespin = bonus.length > 0;
    return {
      ...base,
      terminal: false,
      stakeMinor: stake?.minor ?? 0,
      winMinor: 0,
      refs: [
        ...(stake ? [{ path: stake.path, value: stake.raw }] : []),
        ...bonus,
        ...(freespin ? [] : [{ path: "round.unknown-shape", value: "true" }]),
        ...base.refs,
      ],
      review: true,
      reason: freespin ? "bonus.freespin" : "round.unknown-shape",
    };
  }

  // No usable stake is NOT "no stake": booking the win without the debit
  // would print money. File it for review instead.
  if (!stake) {
    return {
      ...base,
      terminal: false,
      stakeMinor: 0,
      winMinor: 0,
      refs: [
        { path: "round.unpriced-stake", value: "true" },
        { path: win.path, value: win.raw },
        ...base.refs,
      ],
      review: true,
      reason: "round.unpriced-stake",
    };
  }

  // Response-echoed stake contradicts the request: fail closed. A missing
  // echo is impossible here (`betEcho` is required above), so any mismatch
  // is a genuine contradiction.
  if (betEcho.minor !== stake.minor) {
    return {
      ...base,
      terminal: false,
      stakeMinor: stake.minor,
      winMinor: 0,
      refs: [
        {
          path: "stake.echo-mismatch",
          value: `request:${stake.minor} response:${betEcho.minor}`,
        },
        { path: betEcho.path, value: betEcho.raw },
        { path: win.path, value: win.raw },
        ...base.refs,
      ],
      review: true,
      reason: "stake.echo-mismatch",
    };
  }

  return {
    ...base,
    anchor: sequencer.next(sessionKey, baseAnchor),
    terminal: true,
    stakeMinor: stake.minor,
    winMinor: win.minor,
    refs: [
      { path: betEcho.path, value: betEcho.raw },
      { path: win.path, value: win.raw },
      { path: "flow.round_id", value: String(roundIdRaw) },
      ...base.refs,
    ],
  };
}

function parsePlinko(
  route: BgamingRoute,
  body: Record<string, unknown>,
  sequencer: BgamingAnchorSequencer,
): NormalizedRound | null {
  const game = body["game"] as Record<string, unknown>;
  const bets = body["bets"] as Record<string, unknown>;
  const state = strField(game, "state");
  const baseAnchor = buildAnchor(route);
  const sessionKey = sessionKeyFor(route.gameId, route.sessionId, route.playToken);

  const stake = readStakeFromRoute(route);
  const win = tryMoney(body["result"], "result");
  const betEcho = tryMoney(bets["bet"], "bets.bet");

  const refs: RoundRef[] = [
    ...(stake ? [{ path: stake.path, value: stake.raw }] : []),
    ...(win ? [{ path: win.path, value: win.raw }] : []),
    ...baseRefs(route, baseAnchor, state),
  ];

  // No `flow`: the request anchor IS the round id. Sequenced on the terminal
  // path so identical consecutive plays book as separate rounds.
  if (state !== "closed") {
    return {
      providerId: "bgaming",
      gameId: route.gameId,
      roundId: baseAnchor,
      currency: FUN_CURRENCY,
      terminal: false,
      stakeMinor: stake?.minor ?? 0,
      winMinor: win?.minor ?? 0,
      anchor: baseAnchor,
      refs: [...refs, ...findBonusSignals(body)],
      reason: "bonus.pending",
    };
  }

  const bonus = findBonusSignals(body);
  if (!win || !betEcho || bonus.length > 0 || hasFutureMarkers(body, MARKER_DEPTH)) {
    const freespin = bonus.length > 0;
    return {
      providerId: "bgaming",
      gameId: route.gameId,
      roundId: baseAnchor,
      currency: FUN_CURRENCY,
      terminal: false,
      stakeMinor: stake?.minor ?? 0,
      winMinor: 0,
      anchor: baseAnchor,
      refs: [
        ...(stake ? [{ path: stake.path, value: stake.raw }] : []),
        ...bonus,
        ...(freespin ? [] : [{ path: "round.unknown-shape", value: "true" }]),
        ...baseRefs(route, baseAnchor, state),
      ],
      review: true,
      reason: freespin ? "bonus.freespin" : "round.unknown-shape",
    };
  }

  if (!stake) {
    return {
      providerId: "bgaming",
      gameId: route.gameId,
      roundId: baseAnchor,
      currency: FUN_CURRENCY,
      terminal: false,
      stakeMinor: 0,
      winMinor: 0,
      anchor: baseAnchor,
      refs: [
        { path: "round.unpriced-stake", value: "true" },
        { path: win.path, value: win.raw },
        ...baseRefs(route, baseAnchor, state),
      ],
      review: true,
      reason: "round.unpriced-stake",
    };
  }

  if (betEcho.minor !== stake.minor) {
    return {
      providerId: "bgaming",
      gameId: route.gameId,
      roundId: baseAnchor,
      currency: FUN_CURRENCY,
      terminal: false,
      stakeMinor: stake.minor,
      winMinor: 0,
      anchor: baseAnchor,
      refs: [
        {
          path: "stake.echo-mismatch",
          value: `request:${stake.minor} response:${betEcho.minor}`,
        },
        { path: betEcho.path, value: betEcho.raw },
        { path: win.path, value: win.raw },
        ...baseRefs(route, baseAnchor, state),
      ],
      review: true,
      reason: "stake.echo-mismatch",
    };
  }

  const booked = sequencer.next(sessionKey, baseAnchor);
  return {
    providerId: "bgaming",
    gameId: route.gameId,
    roundId: booked,
    currency: FUN_CURRENCY,
    terminal: true,
    stakeMinor: stake.minor,
    winMinor: win.minor,
    anchor: booked,
    refs: [
      { path: betEcho.path, value: betEcho.raw },
      { path: win.path, value: win.raw },
      { path: "request.anchor", value: baseAnchor },
    ],
  };
}
