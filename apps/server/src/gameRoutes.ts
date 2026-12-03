/**
 * Game-facing REST surface — live provider rounds only.
 *
 * These endpoints exist because a slot game can only issue plain HTTP — it
 * cannot use the typed Hono client. They are intentionally NOT under `/rpc`:
 * keeping the two surfaces physically separated stops anyone from assuming the
 * typed client's conveniences apply here.
 *
 * Every leg below goes through the `Gateway` to the LIVE provider backend,
 * which is the sole source of spin outcomes. The normalized round settles the
 * local ledger and feeds the progression engine (XP / loyalty); the response
 * carries the settled outcome plus the provider's own (balance-rewritten)
 * envelope for inspection.
 *
 * Provider shapes are dispatched, not branched: each provider owns its leg
 * builders (see the `RestLegs` table below — Thunderkick's inline,
 * BGaming's in its adapter module), and these routes only map provider id
 * → legs. A new provider adds a table row.
 *
 * Routes:
 *  1. `POST /rest/session/:gameId` — open (or reuse) the upstream provider
 *     session for this user + game. This is the "setup a round or series"
 *     step: it brokers the provider's bootstrap legs through the gateway so
 *     the adapter learns the session binding every later money leg must
 *     echo. `{"force":true}` re-brokers a fresh session even when one is
 *     cached — the recovery path for a spent session.
 *  2. `POST /rest/spin/:gameId` — one live spin. Ensures the session, then
 *     brokers a spin leg and settles it.
 *  3. `POST /rest/continue/:gameId` — one live continuation leg for an open
 *     multi-leg round, settled when terminal. Providers without a
 *     continuation vocabulary answer 422.
 *  4. `POST /rest/spins/:gameId` — a series of `count` live spins at one
 *     stake, each settled on its own. Stops early when the wallet runs dry
 *     or the provider faults.
 */

import { Hono } from "hono";
import {
  bgamingLegs,
  ContinueInput,
  minorToDecimal,
  minorUnit,
  registry,
  SessionSetupInput,
  SpinInput,
  SpinSeriesInput,
  type CapturedRequest,
  type Minor,
  type NormalizedRound,
  type ProviderAdapter,
} from "@rgs/shared";
import type { App } from "./app";
import type { GatewayResult } from "./gateway";
import { findGame } from "./games";
import type { User } from "./store";

type Env = { Variables: { user: User; token: string } };

const DEFAULT_STAKE_MINOR = 100; // 1.00 EUR (Thunderkick default)

/** Games whose spin legs use the S1 (`spin` + `data.bet`) shape. */
const S1_GAMES = new Set(["tk-s1-g29"]);

function isS1Game(providerGameId: string): boolean {
  return S1_GAMES.has(providerGameId);
}

/* --------------------------------------------- provider leg dispatch (REST)
 *
 * Each provider owns its REST leg shapes (bootstrap/spin/continue builders
 * live in the adapter module); this table only maps provider id → legs. A
 * new provider adds a ROW — never a `switch (providerId)` or an `if
 * (isXGame)` here. Providers without a `captureContinue` (BGaming: no
 * continuation vocabulary observed) answer `/rest/continue` with 422.
 */

interface RestLegs {
  defaultStake(gameId: string): Minor;
  ensureSession(
    app: App,
    adapter: ProviderAdapter,
    user: User,
    gameId: string,
    origin: string,
    opts?: { force?: boolean },
  ): Promise<SessionSetup>;
  captureSpin(
    origin: string,
    adapter: ProviderAdapter,
    user: User,
    gameId: string,
    stakeMinor: Minor,
    opts: { riskLevel?: string; rows?: number },
  ): CapturedRequest | null;
  captureContinue?(
    origin: string,
    adapter: ProviderAdapter,
    user: User,
    gameId: string,
    gameroundid: string,
  ): CapturedRequest | null;
}

/* ------------------------------------------------------------------ builders
 *
 * Shapes below are byte-compatible with the captured live legs in
 * `docs/thunderkick.md` + research/harness/logs: the session fields a REST
 * caller cannot know (account/player/session ids, client version, …) are
 * filled in by the adapter's session binding at `upstream` time, from the
 * bootstrap this module brokered first.
 */

/** `gs.getfreesession` bootstrap — mints the player/session/account ids. */
export function buildBootstrapBody(gameId: string, currency: string): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      classname: "tk.s.rq.ServerRequest",
      operatorid: 2,
      requestid: 0,
      servicerequests: [
        {
          accounttypes: ["FREE"],
          classname: "tk.gs.rq.GetFreeGameSessionRequest",
          clienttype: 3,
          distributionchannel: "web",
          gameid: gameId,
          gameinstanceid: "",
          regulator: "DOTCOM",
          serviceid: "gs.gameservice",
          requesttype: "gs.getfreesession",
          requestid: "1",
          operatorid: 2,
          operatordata: [],
          extradata: null,
          playerid: "",
          playersessionid: "",
          freeaccountsetup: {
            currencyiso: currency,
            amount: 5000,
            classname: "tk.d.finance.AccountSetup",
          },
          currencies: [],
        },
      ],
    }),
  );
}

/** `gs.getconfig` — bet levels / game config for a bootstrapped player. */
export function buildConfigBody(gameId: string, currency: string, playerId: string): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      classname: "tk.ServerRequest",
      operatorid: 2,
      requestid: 0,
      servicerequests: [
        {
          classname: "tk.gs.rq.GetConfigRequest",
          serviceid: "gameservice",
          requesttype: "gs.getconfig",
          gameinstanceid: "",
          gameid: gameId,
          operatorid: "2",
          playerid: playerId,
          regulator: "DOTCOM",
          currencies: [currency],
          operatordata: null,
          extradata: null,
        },
      ],
    }),
  );
}

/**
 * `gs.newgameround` spin leg. Vanilla games (`main.spin` + `bets`) and S1
 * games (`spin` + `data.bet`) diverge here — the stake readers in the adapter
 * accept both, so the funds check prices exactly what the provider will.
 */
export function buildSpinBody(opts: {
  gameId: string;
  user: User;
  stakeMinor: Minor;
}): { body: Uint8Array; roundKey: string } {
  const roundKey = `rgs-${crypto.randomUUID()}`;
  // Numeric on the wire, exactly like the game client sends: the S1 handler
  // (Pink Elephants 2) faults a string amount with GameServiceErrorResponse
  // while vanilla tolerates both. The literal is spliced from the exact
  // minor→decimal text — never a float division — so no precision is lost.
  const decimal = minorToDecimal(opts.stakeMinor);
  const money = {
    classname: "tk.d.finance.Money",
    currencyiso: opts.user.currency,
    amount: `__AMOUNT__${decimal}`,
  };
  const gamerequests = isS1Game(opts.gameId)
    ? [
      {
        classname: "tk.g.slots.s1.rq.S1Request",
        requesttype: "spin",
        data: {
          bet: {
            value: money,
            id: "ante",
            classname: "tk.d.finance.Bet",
          },
        },
      },
    ]
    : [
      {
        requesttype: "main.spin",
        classname: "tk.g.slots.vanilla.rq.SpinRequest",
        requestid: "1",
        regulator: "DOTCOM",
        bets: [
          {
            classname: "tk.d.finance.Bet",
            id: "ante",
            value: money,
          },
        ],
      },
    ];
  const body = JSON.stringify({
    classname: "tk.s.rq.ServerRequest",
    operatorid: 2,
    requestid: 1,
    servicerequests: [
      {
        classname: "tk.gs.rq.NewGameRoundRequest",
        requesttype: "gs.newgameround",
        requestid: "1",
        operatorid: 2,
        serviceid: "gs.gameservice",
        gameid: opts.gameId,
        gameroundid: roundKey,
        currencyiso: opts.user.currency,
        gamerequests,
      },
    ],
  }).replace(`"__AMOUNT__${decimal}"`, decimal);
  return { body: new TextEncoder().encode(body), roundKey };
}

/**
 * `gs.continuegameround` leg for an open vanilla round (respin chains). The
 * gameroundid is the opener's provider round id; the continuation carries no
 * stake — the adapter resolves it from the opener ledger before booking.
 */
export function buildContinueBody(opts: {
  gameId: string;
  user: User;
  gameroundid: string;
}): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      classname: "tk.ServerRequest",
      operatorid: "2",
      requestid: 1,
      servicerequests: [
        {
          classname: "tk.gs.rq.ContinueGameRoundRequest",
          requesttype: "gs.continuegameround",
          requestid: "1",
          operatorid: "2",
          serviceid: "gameservice",
          gameid: opts.gameId,
          gameroundid: opts.gameroundid,
          currencyiso: opts.user.currency,
          gamerequests: [
            {
              classname: "tk.g.slots.vanilla.rq.RespinRequest",
              regulator: "DOTCOM",
              requesttype: "main.respin",
            },
          ],
        },
      ],
    }),
  );
}

function capture(origin: string, body: Uint8Array): CapturedRequest {
  return {
    url: `${origin}/tk/monolith?urid=${crypto.randomUUID()}`,
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  };
}

function decodeBody(body: Uint8Array | null | undefined): unknown {
  if (!body || body.byteLength === 0) return null;
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
}

function playerIdOfBootstrap(body: unknown): string {
  if (typeof body !== "object" || body === null) return "";
  const all = (body as Record<string, unknown>)["serviceresponses"];
  const first = Array.isArray(all) ? all[0] : null;
  if (typeof first !== "object" || first === null) return "";
  const id = (first as Record<string, unknown>)["playerid"];
  return typeof id === "string" ? id : "";
}

function isConfigResponse(body: unknown): boolean {
  if (typeof body !== "object" || body === null) return false;
  const all = (body as Record<string, unknown>)["serviceresponses"];
  const first = Array.isArray(all) ? all[0] : null;
  if (typeof first !== "object" || first === null) return false;
  return (first as Record<string, unknown>)["requesttype"] === "gs.getconfig";
}

/**
 * Upstream sessions already bootstrapped through THIS adapter instance. The
 * adapter's own binding store is authoritative; this set only avoids
 * re-minting a free-play session on every spin. Keyed weakly by adapter so a
 * fresh adapter (tests, restart) re-bootstraps instead of sending legs the
 * provider would fault for lack of session.
 */
const ensuredSessions = new WeakMap<ProviderAdapter, Set<string>>();

function ensuredFor(adapter: ProviderAdapter): Set<string> {
  let set = ensuredSessions.get(adapter);
  if (!set) {
    set = new Set();
    ensuredSessions.set(adapter, set);
  }
  return set;
}

export interface SessionSetup {
  bootstrapped: boolean;
  configOk: boolean;
}

/**
 * Thunderkick session ensure: brokers the `gs.getfreesession` bootstrap (+
 * `gs.getconfig`) through the gateway so the adapter learns the session
 * binding every later money leg must echo.
 */
async function tkEnsureSession(
  app: App,
  adapter: ProviderAdapter,
  user: User,
  gameId: string,
  origin: string,
): Promise<SessionSetup> {
  const bootstrap = capture(origin, buildBootstrapBody(gameId, user.currency));
  const bootMatch = adapter.match(bootstrap);
  if (!bootMatch) return { bootstrapped: false, configOk: false };
  const bootResult = await app.gateway.handle(bootstrap, adapter, bootMatch, user.id);
  const bootBody = decodeBody(bootResult.body);
  const playerId = playerIdOfBootstrap(bootBody);
  if (playerId === "") return { bootstrapped: false, configOk: false };

  let configOk = false;
  const config = capture(origin, buildConfigBody(gameId, user.currency, playerId));
  const configMatch = adapter.match(config);
  if (configMatch) {
    const configResult = await app.gateway.handle(config, adapter, configMatch, user.id);
    configOk = isConfigResponse(decodeBody(configResult.body));
  }

  return { bootstrapped: true, configOk };
}

const thunderkickLegs: RestLegs = {
  defaultStake: () => DEFAULT_STAKE_MINOR,
  ensureSession: (app, adapter, user, gameId, origin) =>
    tkEnsureSession(app, adapter, user, gameId, origin),
  captureSpin: (origin, _adapter, user, gameId, stakeMinor) => {
    const { body } = buildSpinBody({ gameId, user, stakeMinor });
    return capture(origin, body);
  },
  captureContinue: (origin, _adapter, user, gameId, gameroundid) =>
    capture(origin, buildContinueBody({ gameId, user, gameroundid })),
};

const bgamingLegsEntry: RestLegs = {
  defaultStake: (gameId) => bgamingLegs.defaultStakeFor(gameId),
  ensureSession: (app, adapter, user, gameId, origin, opts) =>
    bgamingLegs.ensureBgamingSession(app.gateway, adapter, user.id, gameId, origin, {
      force: opts?.force,
    }),
  captureSpin: (origin, adapter, user, gameId, stakeMinor, opts) =>
    bgamingLegs.captureSpin(origin, adapter, user.id, gameId, stakeMinor, opts),
  // No `captureContinue`: BGaming has no continuation vocabulary, so
  // `/rest/continue` answers 422 for its games (see the route below).
};

const restLegs = new Map<string, RestLegs>([
  ["thunderkick", thunderkickLegs],
  ["bgaming", bgamingLegsEntry],
]);

/**
 * Ensure the live upstream session for this user + game, brokering the
 * provider's bootstrap legs through the gateway so the adapter learns the
 * session binding from the same responses the game client would see.
 *
 * `force` bypasses the ensured-cache and re-brokers the session: once a
 * live session is spent, the cached key keeps serving the dead binding and
 * every spin faults until restart. The adapter's binding store is keyed by
 * user id and overwrites on learn, so the fresh session takes effect for
 * the very next leg. Default (no opts) reuses the cache as before.
 */
export async function ensureUpstreamSession(
  app: App,
  adapter: ProviderAdapter,
  user: User,
  gameId: string,
  origin: string,
  opts?: { force?: boolean },
): Promise<SessionSetup> {
  const key = `${user.id}:${gameId}`;
  if (!opts?.force && ensuredFor(adapter).has(key)) {
    return { bootstrapped: true, configOk: true };
  }

  const legs = restLegs.get(adapter.id);
  if (!legs) return { bootstrapped: false, configOk: false };
  const setup = await legs.ensureSession(app, adapter, user, gameId, origin, opts);
  if (setup.bootstrapped) ensuredFor(adapter).add(key);
  return setup;
}

export interface LiveSpinResult {
  parsed: {
    providerId: string;
    gameId: string;
    roundId: string;
    currency: string;
    terminal: boolean;
    stakeMinor: number;
    winMinor: number;
  } | null;
  booked: boolean;
  duplicate: boolean;
  balanceMinor: number;
  progression: {
    xp: number;
    level: number;
    leveledUp: boolean;
  } | null;
  providerResponse: unknown;
}

function toLiveResult(
  round: NormalizedRound | undefined,
  result: GatewayResult,
  balanceMinor: number,
): LiveSpinResult {
  return {
    parsed: round
      ? {
        providerId: round.providerId,
        gameId: round.gameId,
        roundId: round.roundId,
        currency: round.currency,
        terminal: round.terminal,
        stakeMinor: round.stakeMinor,
        winMinor: round.winMinor,
      }
      : null,
    booked: round?.terminal ?? false,
    duplicate: result.duplicate ?? false,
    balanceMinor,
    progression: result.progression ?? null,
    providerResponse: decodeBody(result.body),
  };
}

export function buildGameRoutes(app: App, authGuard: ReturnType<typeof import("./app").authMiddleware>) {
  const game = new Hono<Env>();

  /* ------------------------------------------- upstream session setup (REST) */

  game.post("/session/:gameId", authGuard, async (c) => {
    const user = c.get("user");
    const meta = findGame(c.req.param("gameId"));
    if (!meta) return c.json({ error: "unknown game" } as const, 404);
    const adapter = registry.get(meta.providerId);
    if (!adapter) return c.json({ error: "no adapter for provider" } as const, 500);

    // Empty body (existing callers) parses as {} — cache reuse, unchanged.
    const parsed = SessionSetupInput.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "bad request" } as const, 400);

    const setup = await ensureUpstreamSession(
      app,
      adapter,
      user,
      meta.id,
      new URL(c.req.url).origin,
      { force: parsed.data.force === true },
    );
    if (!setup.bootstrapped) {
      return c.json({ error: "upstream session failed" } as const, 502);
    }
    return c.json({ gameId: meta.id, ...setup });
  });

  /* --------------------------------------------------- live spin (REST) */

  game.post("/spin/:gameId", authGuard, async (c) => {
    const user = c.get("user");
    const meta = findGame(c.req.param("gameId"));
    if (!meta) return c.json({ error: "unknown game" } as const, 404);
    const adapter = registry.get(meta.providerId);
    if (!adapter) return c.json({ error: "no adapter for provider" } as const, 500);

    const parsed = SpinInput.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "bad request" } as const, 400);
    const legs = restLegs.get(meta.providerId);
    if (!legs) return c.json({ error: "no legs for provider" } as const, 500);
    const stakeMinor: Minor = parsed.data.stakeMinor ?? legs.defaultStake(meta.id);
    minorUnit(stakeMinor, "stakeMinor");

    // Fail fast before touching the provider: the gateway re-checks anyway.
    if (stakeMinor > (await app.ledger.balance(user.id))) {
      return c.json({ error: "insufficient funds" } as const, 402);
    }

    const origin = new URL(c.req.url).origin;
    const setup = await ensureUpstreamSession(app, adapter, user, meta.id, origin);
    if (!setup.bootstrapped) {
      return c.json({ error: "upstream session failed" } as const, 502);
    }

    const captured = legs.captureSpin(origin, adapter, user, meta.id, stakeMinor, {
      riskLevel: parsed.data.riskLevel,
      rows: parsed.data.rows,
    });
    if (!captured) {
      return c.json({ error: "upstream session failed" } as const, 502);
    }
    const match = adapter.match(captured);
    if (!match) return c.json({ error: "request not routable" } as const, 422);

    const result = await app.gateway.handle(captured, adapter, match, user.id);
    if (!result.round) {
      return c.json(
        { error: "upstream spin failed", providerResponse: decodeBody(result.body) } as const,
        502,
      );
    }
    const balanceMinor = result.balanceAfter ?? (await app.ledger.balance(user.id));
    return c.json<LiveSpinResult>(toLiveResult(result.round, result, balanceMinor));
  });

  /* ------------------------------------------- live continue leg (REST) */

  game.post("/continue/:gameId", authGuard, async (c) => {
    const user = c.get("user");
    const meta = findGame(c.req.param("gameId"));
    if (!meta) return c.json({ error: "unknown game" } as const, 404);
    // S1 games have no observed continue shape (40/40 Pink legs were terminal
    // single spins); only vanilla respin chains are modelled.
    if (isS1Game(meta.id)) {
      return c.json({ error: "continuations not modelled for this game" } as const, 422);
    }
    const adapter = registry.get(meta.providerId);
    if (!adapter) return c.json({ error: "no adapter for provider" } as const, 500);

    const parsed = ContinueInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "bad request" } as const, 400);

    const legs = restLegs.get(meta.providerId);
    if (!legs?.captureContinue) {
      // No continuation vocabulary observed for this provider (BGaming's
      // single endpoint has no settle/continue command — bonus legs, if they
      // exist, arrive as further `spin`/`play` legs through the game ingress
      // and book there). Still 422: the caller must not retry as a spin.
      return c.json(
        { error: `continuations not modelled for provider "${meta.providerId}"` } as const,
        422,
      );
    }

    const origin = new URL(c.req.url).origin;
    const setup = await ensureUpstreamSession(app, adapter, user, meta.id, origin);
    if (!setup.bootstrapped) {
      return c.json({ error: "upstream session failed" } as const, 502);
    }

    const captured = legs.captureContinue(origin, adapter, user, meta.id, parsed.data.gameroundid);
    if (!captured) {
      return c.json({ error: "upstream session failed" } as const, 502);
    }
    const match = adapter.match(captured);
    if (!match) return c.json({ error: "request not routable" } as const, 422);

    const result = await app.gateway.handle(captured, adapter, match, user.id);
    if (!result.round) {
      return c.json(
        { error: "upstream continue failed", providerResponse: decodeBody(result.body) } as const,
        502,
      );
    }
    const balanceMinor = result.balanceAfter ?? (await app.ledger.balance(user.id));
    return c.json<LiveSpinResult>(toLiveResult(result.round, result, balanceMinor));
  });

  /* ------------------------------------------- live spin series (REST) */

  game.post("/spins/:gameId", authGuard, async (c) => {
    const user = c.get("user");
    const meta = findGame(c.req.param("gameId"));
    if (!meta) return c.json({ error: "unknown game" } as const, 404);
    const adapter = registry.get(meta.providerId);
    if (!adapter) return c.json({ error: "no adapter for provider" } as const, 500);

    const parsed = SpinSeriesInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "bad request" } as const, 400);
    const legs = restLegs.get(meta.providerId);
    if (!legs) return c.json({ error: "no legs for provider" } as const, 500);
    const stakeMinor: Minor = parsed.data.stakeMinor ?? legs.defaultStake(meta.id);
    minorUnit(stakeMinor, "stakeMinor");

    const origin = new URL(c.req.url).origin;
    const setup = await ensureUpstreamSession(app, adapter, user, meta.id, origin);
    if (!setup.bootstrapped) {
      return c.json({ error: "upstream session failed" } as const, 502);
    }

    const results: LiveSpinResult[] = [];
    for (let i = 0; i < parsed.data.count; i++) {
      if (stakeMinor > (await app.ledger.balance(user.id))) break;
      const captured = legs.captureSpin(origin, adapter, user, meta.id, stakeMinor, {
        riskLevel: parsed.data.riskLevel,
        rows: parsed.data.rows,
      });
      if (!captured) break;
      const match = adapter.match(captured);
      if (!match) break;
      const result = await app.gateway.handle(captured, adapter, match, user.id);
      if (!result.round) {
        results.push(toLiveResult(undefined, result, await app.ledger.balance(user.id)));
        break;
      }
      results.push(
        toLiveResult(result.round, result, result.balanceAfter ?? (await app.ledger.balance(user.id))),
      );
    }

    return c.json({
      legs: results,
      balanceMinor: await app.ledger.balance(user.id),
      progression: await app.engine.get(user.id),
    });
  });

  return game;
}
