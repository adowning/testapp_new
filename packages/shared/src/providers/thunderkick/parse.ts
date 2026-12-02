/**
 * Thunderkick upstream response → shared `NormalizedRound`.
 *
 * Key on `serviceresponses[0].requesttype`, then branch on shape: probe
 * `gameresponses[0].data.srd.sue` first (Pink S1 shapes keep their win there),
 * else `srd.twa` (S1-variant), else `state.totalwinamount` (vanilla). Stake
 * lives ONLY in the request (continue legs carry none), so terminal
 * continuations resolve it from the opener leg of the same `gameroundid`
 * chain — and the response-echoed stake cross-checks it before booking.
 */

import { field, firstMoney, firstOf, hasFutureMarkers, moneyRef, strField } from "../../round";
import type { Minor } from "../../money";
import type { CapturedRequest, NormalizedRound, RoundRef, UpstreamResponse } from "../../types";
import { isMoneyKind } from "../common/kinds";
import { buildAnchor, classifyThunderkick, type ThunderkickRoute } from "./match";

/** Depth ceiling for the unknown-shape marker scan. */
const MARKER_DEPTH = 3;

/** Opener-stake ledger cap (~20k rounds of headroom, then FIFO evict). */
const LEDGER_CAP = 20_000;

interface MoneyRead {
  minor: Minor;
  path: string;
  raw: string;
}

/**
 * Vanilla: `bets[0].value.amount`. Pink S1: `data.bet.value.amount`.
 * First candidate that parses wins; a wire value that is not an exact decimal
 * yields null (fail closed — never invent a stake).
 */
export function readStakeFromRoute(route: ThunderkickRoute): MoneyRead | null {
  const gameReq = firstOf(firstOf(route.parsedBody, "servicerequests"), "gamerequests");
  if (!gameReq) return null;
  const bets = field(gameReq, "bets");
  const firstBet = Array.isArray(bets) && bets.length > 0 ? bets[0] : null;
  return firstMoney([
    {
      path: "servicerequests[0].gamerequests[0].bets[0].value.amount",
      raw: field(field(firstBet, "value"), "amount"),
    },
    {
      path: "servicerequests[0].gamerequests[0].data.bet.value.amount",
      raw: field(field(field(field(gameReq, "data"), "bet"), "value"), "amount"),
    },
  ]);
}

/**
 * Absolute EUR credit — RESOLVED absolute, never stake × multiplier.
 * Pink `sue.twa` first, S1-variant `srd.twa` second, vanilla
 * `state.totalwinamount` third.
 */
function readWin(game: Record<string, unknown>): MoneyRead | null {
  return firstMoney([
    {
      path: "serviceresponses[0].gameresponses[0].data.srd.sue.twa",
      raw: field(field(field(field(game, "data"), "srd"), "sue"), "twa"),
    },
    {
      path: "serviceresponses[0].gameresponses[0].data.srd.twa",
      raw: field(field(field(game, "data"), "srd"), "twa"),
    },
    {
      path: "serviceresponses[0].gameresponses[0].state.totalwinamount",
      raw: field(field(game, "state"), "totalwinamount"),
    },
  ]);
}

/**
 * Response-echoed stake, present on every observed terminal response:
 * vanilla `state.bets[0].value.amount` (incl. terminal continuations),
 * Pink `sue.bet`, S1-variant `srd.ba`. A second source for the stake,
 * used to cross-check the request-side value before booking.
 */
function readStakeEcho(game: Record<string, unknown>): MoneyRead | null {
  const bets = field(field(game, "state"), "bets");
  if (Array.isArray(bets) && bets.length > 0) {
    const echo = firstMoney([
      {
        path: "serviceresponses[0].gameresponses[0].state.bets[0].value.amount",
        raw: field(field(bets[0], "value"), "amount"),
      },
    ]);
    if (echo) return echo;
  }
  return firstMoney([
    {
      path: "serviceresponses[0].gameresponses[0].data.srd.sue.bet",
      raw: field(field(field(field(game, "data"), "srd"), "sue"), "bet"),
    },
    {
      path: "serviceresponses[0].gameresponses[0].data.srd.ba",
      raw: field(field(field(game, "data"), "srd"), "ba"),
    },
  ]);
}

/**
 * Response echo contradicts the resolved stake: fail closed (review, no
 * post). A MISSING echo is fine — only a contradiction blocks booking —
 * so future response variants without an echo keep working.
 */
function echoConflict(
  game: Record<string, unknown>,
  stakeMinor: Minor,
  winRef: RoundRef,
  refs: RoundRef[],
): Pick<NormalizedRound, "terminal" | "stakeMinor" | "winMinor" | "refs" | "review" | "reason"> | null {
  const echo = readStakeEcho(game);
  if (!echo || echo.minor === stakeMinor) return null;
  return {
    terminal: false,
    stakeMinor,
    winMinor: 0,
    refs: [
      { path: "stake.echo-mismatch", value: `request:${stakeMinor} response:${echo.minor}` },
      { path: echo.path, value: echo.raw },
      winRef,
      ...refs,
    ],
    review: true,
    reason: "stake.echo-mismatch",
  };
}

/** FIFO eviction so a long-lived adapter cannot grow without bound. */
function rememberStake(ledger: Map<string, Minor>, roundId: string, stakeMinor: Minor): void {
  if (ledger.size > LEDGER_CAP) {
    const oldest = ledger.keys().next();
    if (!oldest.done) ledger.delete(oldest.value);
  }
  if (!ledger.has(roundId)) ledger.set(roundId, stakeMinor);
}

/**
 * Request-side stake, in minor units — what the LOCAL balance check needs
 * BEFORE we spend anything upstream. Null when the leg carries no stake
 * (bootstrap/config/telemetry, and continue legs — their stake was already
 * booked by the opener).
 */
export function readStake(req: CapturedRequest): Minor | null {
  const route = classifyThunderkick(req);
  if (!route) return null;
  return readStakeFromRoute(route)?.minor ?? null;
}

/**
 * Parse one upstream reply. Returns null when there is nothing to book
 * (bootstrap/config/telemetry legs, unparseable bodies).
 *
 * Upstream fault envelopes on money legs come back as a non-terminal round
 * (post nothing, keep a review trail). Unknown-shape rounds do the same —
 * the booking sink posts nothing and files them.
 *
 * `openerStakes` is the adapter instance's `gameroundid → stakeMinor` ledger,
 * filled from every `gs.newgameround` leg so terminal continuations (which
 * carry no stake) book `−stake + win` exactly once.
 */
export function parseRound(
  req: CapturedRequest,
  res: UpstreamResponse,
  openerStakes: Map<string, Minor> = new Map(),
): NormalizedRound | null {
  if (!res.body || res.body.byteLength === 0) return null;
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(res.body));
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;

  const svc = firstOf(body, "serviceresponses");
  if (!svc) return null;
  // Verified live: `error.code` is 0 even on failure — key on the response
  // classname, never on `code`.
  const isUpstreamError = strField(svc, "classname") === "tk.gs.rs.e.GameServiceErrorResponse";

  const responseType = strField(svc, "requesttype");
  if (
    !isUpstreamError &&
    responseType !== "gs.newgameround" &&
    responseType !== "gs.continuegameround"
  ) {
    return null;
  }

  const route = classifyThunderkick(req);
  if (!route) return null;
  const reqSvc = firstOf(route.parsedBody, "servicerequests");
  const anchor = buildAnchor(route);
  const currency = (reqSvc ? strField(reqSvc, "currencyiso") : "") || "EUR";

  // Upstream fault envelope on a money leg: post nothing, but return a
  // non-terminal round so it is filed for review — a null here would forward
  // verbatim with no trail at all.
  if (isUpstreamError) {
    if (!isMoneyKind(route.kind)) return null;
    const stake = readStakeFromRoute(route);
    const refs: RoundRef[] = [
      ...(stake ? [moneyRef(stake)] : []),
      { path: "upstream.error", value: "GameServiceErrorResponse" },
      { path: "request.anchor", value: anchor },
    ];
    return {
      providerId: "thunderkick",
      gameId: route.gameId,
      roundId: anchor,
      currency,
      terminal: false,
      stakeMinor: stake?.minor ?? 0,
      winMinor: 0,
      anchor,
      refs,
      review: true,
      reason: "upstream.error",
    };
  }

  const game = firstOf(svc, "gameresponses");
  if (!game) return null;

  const terminal = field(svc, "gameover") === true;
  const responseRoundId = strField(svc, "gameroundid");
  const requestRoundId = reqSvc ? strField(reqSvc, "gameroundid") : "";
  const roundId = responseRoundId || requestRoundId || anchor;

  const refs: RoundRef[] = [
    { path: "serviceresponses[0].gameover", value: String(field(svc, "gameover")) },
    { path: "serviceresponses[0].gameroundid", value: responseRoundId || requestRoundId },
    { path: "request.anchor", value: anchor },
  ];
  const base = {
    providerId: "thunderkick",
    gameId: route.gameId,
    roundId,
    currency,
    anchor,
    refs,
  };

  const win = readWin(game);
  const stake = readStakeFromRoute(route);

  // Future round modifiers (free spins, gamble, …): capture + terminal:false,
  // never post.
  if (!win || hasFutureMarkers(game, MARKER_DEPTH)) {
    return {
      ...base,
      terminal: false,
      stakeMinor: stake?.minor ?? 0,
      winMinor: 0,
      refs: [
        ...(stake ? [moneyRef(stake)] : []),
        { path: "round.unknown-shape", value: "true" },
        ...refs,
      ],
      review: true,
      reason: "round.unknown-shape",
    };
  }

  const winRef = moneyRef(win);

  if (!terminal) {
    // Intermediate legs carry cumulative totals — read them, post nothing.
    // The opener's stake is ledgered here for the terminal leg.
    if (responseType === "gs.newgameround" && responseRoundId && stake) {
      rememberStake(openerStakes, responseRoundId, stake.minor);
    }
    return {
      ...base,
      terminal: false,
      stakeMinor: stake?.minor ?? 0,
      winMinor: win.minor,
      refs: [...(stake ? [moneyRef(stake)] : []), winRef, ...refs],
    };
  }

  // Terminal leg: book exactly once (double-credit hazard).
  if (responseType === "gs.newgameround") {
    // No usable stake is NOT "no stake": a terminal leg we cannot price was
    // returning null, which forwards the provider's own balance to the game
    // with no debit here — free play. File it for review instead.
    if (!stake) {
      return {
        ...base,
        terminal: false,
        stakeMinor: 0,
        winMinor: 0,
        refs: [{ path: "round.unpriced-stake", value: "true" }, winRef, ...refs],
        review: true,
        reason: "round.unpriced-stake",
      };
    }
    const echoMismatch = echoConflict(game, stake.minor, winRef, refs);
    if (echoMismatch) return { ...base, ...echoMismatch };
    if (responseRoundId) rememberStake(openerStakes, responseRoundId, stake.minor);
    return {
      ...base,
      terminal: true,
      stakeMinor: stake.minor,
      winMinor: win.minor,
      refs: [moneyRef(stake), winRef, ...refs],
    };
  }

  // Terminal continuation: stake comes from the opener ledger.
  const openerStake = openerStakes.get(requestRoundId);
  if (requestRoundId && openerStake !== undefined) {
    const echoMismatch = echoConflict(game, openerStake, winRef, refs);
    if (echoMismatch) return { ...base, ...echoMismatch };
    return {
      ...base,
      terminal: true,
      stakeMinor: openerStake,
      winMinor: win.minor,
      refs: [{ path: "servicerequests[0].gameroundid", value: requestRoundId }, winRef, ...refs],
    };
  }
  // Opener never seen (e.g. gateway restart mid-round): fail closed — review,
  // no posting. Crediting the win without the stake would print money.
  return {
    ...base,
    terminal: false,
    stakeMinor: 0,
    winMinor: 0,
    refs: [{ path: "stake.missing-opener", value: requestRoundId || "none" }, winRef, ...refs],
    review: true,
    reason: "stake.missing-opener",
  };
}
