/**
 * Thunderkick response → ParsedRound (06 §5, §7).
 *
 * Key on `serviceresponses[0].requesttype`, then branch on shape: probe
 * `gameresponses[0].data.srd.sue` first (Pink S1 has no gameresponse
 * classname), else `state.totalwinamount` (vanilla). Stake lives ONLY in the
 * request (continue legs carry none), so terminal continuations resolve it
 * from the opener leg of the same `gameroundid` chain.
 */
import { parseDecimalToMinor } from "../../../../shared/money";
import type { CapturedRequest, ParsedRound, UpstreamResponse } from "../../core/types";
import { buildAnchor, classifyThunderkick, type ThunderkickRoute } from "./match";

/** Unknown-shape markers (06 §7): any truthy appearance fails closed. */
const FUTURE_MARKERS: Record<string, true> = {
  freespins: true,
  extraspins: true,
  picksWon: true,
  hasinwinityspins: true,
  iscapped: true,
};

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

function firstOf(obj: unknown, name: string): Record<string, unknown> | null {
  const all = field(obj, name);
  if (!Array.isArray(all)) return null;
  const first = all[0];
  return typeof first === "object" && first !== null
    ? (first as Record<string, unknown>)
    : null;
}

interface MoneyRead {
  minor: number;
  path: string;
  raw: string;
}

function moneyOf(raw: unknown, path: string): MoneyRead | null {
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  return { minor: parseDecimalToMinor(raw), path, raw: String(raw) };
}

/** Vanilla: `bets[0].value.amount`. Pink S1: `data.bet.value.amount`. */
function readStake(route: ThunderkickRoute): MoneyRead | null {
  const gameReq = firstOf(firstOf(route.parsedBody, "servicerequests"), "gamerequests");
  if (!gameReq) return null;
  const bets = field(gameReq, "bets");
  if (Array.isArray(bets) && bets.length > 0) {
    return moneyOf(
      field(field(bets[0], "value"), "amount"),
      "servicerequests[0].gamerequests[0].bets[0].value.amount",
    );
  }
  return moneyOf(
    field(field(field(field(gameReq, "data"), "bet"), "value"), "amount"),
    "servicerequests[0].gamerequests[0].data.bet.value.amount",
  );
}

/**
 * Absolute EUR credit (06 §6: RESOLVED absolute — never stake × multiplier).
 * Pink `sue.twa` first, vanilla `state.totalwinamount` second.
 */
function readWin(game: Record<string, unknown>): MoneyRead | null {
  const pink = field(field(field(field(game, "data"), "srd"), "sue"), "twa");
  const pinkRead = moneyOf(pink, "serviceresponses[0].gameresponses[0].data.srd.sue.twa");
  if (pinkRead) return pinkRead;
  return moneyOf(
    field(field(game, "state"), "totalwinamount"),
    "serviceresponses[0].gameresponses[0].state.totalwinamount",
  );
}

/** Depth-limited scan for future round modifiers we must not book. */
function hasFutureMarkers(game: Record<string, unknown>, depth = 3): boolean {
  if (depth < 0) return false;
  for (const [key, value] of Object.entries(game)) {
    if (
      FUTURE_MARKERS[key] &&
      value !== 0 &&
      value !== false &&
      value !== null &&
      value !== undefined &&
      (!Array.isArray(value) || value.length > 0)
    ) {
      return true;
    }
    if (
      typeof value === "object" &&
      value !== null &&
      hasFutureMarkers(value as Record<string, unknown>, depth - 1)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Parse one upstream reply. Returns null when there is nothing to book
 * (bootstrap/config/telemetry legs, unparseable bodies). Upstream fault
 * envelopes on money legs return `terminal: false` (no post, review trail).
 * Non-terminal and unknown-shape rounds return `terminal: false` — the
 * booking sink posts nothing and files them for review (06 §7).
 * `openerStakes` is the adapter instance's `gameroundid → stakeMinor` ledger,
 * filled from every `gs.newgameround` leg so terminal continuations (which
 * carry no stake) book `−stake + win` exactly once.
 */
export function parseRound(
  req: CapturedRequest,
  res: UpstreamResponse,
  openerStakes: Map<string, number> = new Map(),
): ParsedRound | null {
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
  // Verified live 2026-11-26: `error.code` is 0 even on failure — key on the
  // response classname, never on `code` (06 §9).
  const isUpstreamError = strField(svc, "classname") === "tk.gs.rs.e.GameServiceErrorResponse";

  const responseType = strField(svc, "requesttype");
  if (!isUpstreamError && responseType !== "gs.newgameround" && responseType !== "gs.continuegameround") {
    return null;
  }

  const route = classifyThunderkick(req);
  if (!route) return null;
  const reqSvc = firstOf(route.parsedBody, "servicerequests");
  const anchor = buildAnchor(route);
  const currency = (reqSvc ? strField(reqSvc, "currencyiso") : "") || "EUR";
  // Upstream fault envelope on a money leg: post nothing, but return a
  // non-terminal round so the booking sink files it for review (06 §9) —
  // a null here would forward verbatim with no trail at all.
  if (isUpstreamError) {
    if (route.kind !== "spin" && route.kind !== "settle") return null;
    const stake = readStake(route);
    return {
      providerId: "thunderkick" as const,
      gameId: route.gameId,
      roundId: anchor,
      currency,
      terminal: false,
      stakeMinor: stake?.minor ?? 0,
      winMinor: 0,
      refs: [
        ...(stake ? [{ path: stake.path, value: stake.raw }] : []),
        { path: "upstream.error", value: "GameServiceErrorResponse" },
        { path: "request.anchor", value: anchor },
      ],
    };
  }
  const game = firstOf(svc, "gameresponses");
  if (!game) return null;

  const terminal = field(svc, "gameover") === true;
  const responseRoundId = strField(svc, "gameroundid");
  const requestRoundId = reqSvc ? strField(reqSvc, "gameroundid") : "";
  const roundId = responseRoundId || requestRoundId || anchor;

  const refs = [
    { path: "serviceresponses[0].gameover", value: String(field(svc, "gameover")) },
    { path: "serviceresponses[0].gameroundid", value: responseRoundId || requestRoundId },
    { path: "request.anchor", value: anchor },
  ];
  const base = { providerId: "thunderkick" as const, gameId: route.gameId, roundId, currency, refs };

  const win = readWin(game);
  const stake = readStake(route);

  // Future round modifiers (free spins, gamble, …): capture + terminal:false,
  // never post (06 §7).
  if (!win || hasFutureMarkers(game)) {
    return {
      ...base,
      terminal: false,
      stakeMinor: stake?.minor ?? 0,
      winMinor: 0,
      refs: [
        ...(stake ? [{ path: stake.path, value: stake.raw }] : []),
        { path: "round.unknown-shape", value: "true" },
        ...refs,
      ],
    };
  }

  const winRef = { path: win.path, value: win.raw };

  if (!terminal) {
    // Intermediate legs carry cumulative totals — read them, post nothing
    // (06 §7). The opener's stake is ledgered for the terminal leg.
    if (responseType === "gs.newgameround" && responseRoundId && stake) {
      rememberStake(openerStakes, responseRoundId, stake.minor);
    }
    return {
      ...base,
      terminal: false,
      stakeMinor: stake?.minor ?? 0,
      winMinor: win.minor,
      refs: [...(stake ? [{ path: stake.path, value: stake.raw }] : []), winRef, ...refs],
    };
  }

  // Terminal leg: book exactly once (06 §7 double-credit hazard).
  if (responseType === "gs.newgameround") {
    if (!stake) return null;
    if (responseRoundId) rememberStake(openerStakes, responseRoundId, stake.minor);
    return {
      ...base,
      terminal: true,
      stakeMinor: stake.minor,
      winMinor: win.minor,
      refs: [{ path: stake.path, value: stake.raw }, winRef, ...refs],
    };
  }

  // Terminal continuation: stake comes from the opener ledger.
  const openerStake = openerStakes.get(requestRoundId);
  if (requestRoundId && openerStake !== undefined) {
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
  };
}

function rememberStake(ledger: Map<string, number>, roundId: string, stakeMinor: number): void {
  if (ledger.size > 20_000) {
    const oldest = ledger.keys().next();
    if (!oldest.done) ledger.delete(oldest.value);
  }
  if (!ledger.has(roundId)) ledger.set(roundId, stakeMinor);
}
