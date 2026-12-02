/**
 * Regression tests for two server gaps, hermetic (only the network stubbed):
 *
 * GAP-4 — spent upstream sessions: once the live Thunderkick free-play
 * session is spent, the cached ensured-key keeps serving the dead binding and
 * every spin faults until restart. `POST /rest/session/:gameId` with
 * `{"force":true}` must bypass the cache and re-broker bootstrap+config, with
 * the fresh binding taking effect on the very next leg. Default behavior
 * (absent/false) must reuse the cache exactly as before.
 *
 * GAP-5 — noisy player history: transient intermediate legs are logged
 * stake-0 non-terminal before their chain settles and read as "-0.00/+0.00"
 * noise in the UI. The history response must exclude them while the roundLog
 * keeps the full review/audit trail; settled legs and review filings stay
 * visible.
 *
 * Each test uses a distinct user id: the registry adapter is a singleton and
 * its session bindings persist across tests in the file.
 */

import { describe, expect, test } from "bun:test";
import { createMiddleware } from "hono/factory";
import { createMemoryProgressionStore } from "@rgs/engine";
import type { UpstreamRequest, UpstreamResponse } from "@rgs/shared";
import { buildApp, type App } from "../src/app";
import { buildGameRoutes } from "../src/gameRoutes";
import { buildRoutes } from "../src/routes";
import { Gateway } from "../src/gateway";
import { createMemoryStores, DEMO_START_BALANCE, type RoundRow, type User } from "../src/store";

const enc = new TextEncoder();

function upstream(body: unknown): UpstreamResponse {
  return {
    status: 200,
    headers: { "content-type": "application/json" },
    body: enc.encode(JSON.stringify(body)),
  };
}

/** `gs.getfreesession` reply — mints the ids every later leg must echo. */
function bootstrapRes(tag: string, gameId: string): UpstreamResponse {
  return upstream({
    classname: "tk.ServerResponse",
    requestid: "0",
    serviceresponses: [
      {
        classname: "tk.gs.rs.GetFreeGameSessionResponse",
        requesttype: "gs.getfreesession",
        serviceid: "gs.gameservice",
        playersessionid: `FPS-${tag}`,
        playerid: `FPI-${tag}`,
        freeplayaccount: {
          classname: "tk.d.finance.Account",
          id: `FPA-${tag}`,
          type: "FREE",
          balance: 5000,
          currencyiso: "EUR",
          locked: false,
          priority: 0,
        },
        newsession: {
          classname: "tk.d.session.NewGameSession",
          gamesessionid: `FGS-${tag}`,
          availableaccounts: [`FPA-${tag}`],
          gameid: gameId,
        },
      },
    ],
  });
}

function configRes(): UpstreamResponse {
  return upstream({
    classname: "tk.ServerResponse",
    requestid: "0",
    serviceresponses: [
      {
        classname: "tk.gs.rs.GetConfigResponse",
        requesttype: "gs.getconfig",
        serviceid: "gameservice",
      },
    ],
  });
}

function vanillaSpinRes(opts: {
  roundId?: string;
  gameover: boolean;
  stakeEcho: number;
  win: number;
  requesttype?: string;
}): UpstreamResponse {
  return upstream({
    classname: "tk.ServerResponse",
    requestid: "1",
    serviceresponses: [
      {
        classname:
          opts.requesttype === "gs.continuegameround"
            ? "tk.gs.rs.ContinueGameRoundResponse"
            : "tk.gs.rs.NewGameRoundResponse",
        requesttype: opts.requesttype ?? "gs.newgameround",
        serviceid: "gameservice",
        ...(opts.roundId !== undefined ? { gameroundid: opts.roundId } : {}),
        gameover: opts.gameover,
        totalbalance: { amount: 4999.0, currency: "EUR" },
        totalbalanceafterbet: { amount: 4999.0, currency: "EUR" },
        updatedaccounts: [
          {
            classname: "tk.d.finance.Account",
            id: "FPA-x",
            type: "FREE",
            balance: 4999.0,
            currencyiso: "EUR",
            locked: false,
            priority: 0,
          },
        ],
        gameresponses: [
          {
            requesttype: "main.spin",
            classname: "tk.g.slots.vanilla.rs.SpinResponse",
            state: {
              totalbetmultiplier: 1,
              totalwinamount: opts.win,
              bets: [
                {
                  id: "ante",
                  value: { classname: "tk.d.finance.Money", amount: opts.stakeEcho, currencyiso: "EUR" },
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

/** What the demo backend answers once the free-play session is spent. */
function spentSessionRes(): UpstreamResponse {
  return upstream({
    classname: "tk.ServerResponse",
    requestid: "1",
    serviceresponses: [
      {
        classname: "tk.gs.rs.e.GameServiceErrorResponse",
        requesttype: "gs.newgameround",
        serviceid: "gameservice",
        error: { code: 0, message: "session spent" },
      },
    ],
  });
}

interface Harness {
  app: App;
  routes: ReturnType<typeof buildGameRoutes>;
  rpc: ReturnType<typeof buildRoutes>["rpc"];
  sent: UpstreamRequest[];
  queue: UpstreamResponse[];
}

function harnessFor(user: User): Harness {
  const stores = createMemoryStores();
  stores.ledger.set(user.id, DEMO_START_BALANCE);
  const app = buildApp({
    ledger: stores.ledger,
    roundLog: stores.roundLog,
    sessions: stores.sessions,
    authStore: stores.authStore,
    passwords: stores.passwords,
    progression: createMemoryProgressionStore(),
  });
  const sent: UpstreamRequest[] = [];
  const queue: UpstreamResponse[] = [];
  app.gateway = new Gateway({
    ledger: stores.ledger,
    roundLog: stores.roundLog,
    engine: app.engine,
    hub: app.hub,
    transportOverride: async (req: UpstreamRequest) => {
      sent.push(req);
      const next = queue.shift();
      if (!next) throw new Error("transport queue empty — stub missing a leg");
      return next;
    },
  });
  const guard = createMiddleware<{ Variables: { user: User; token: string } }>(
    async (c, next) => {
      c.set("user", user);
      c.set("token", "test-token");
      await next();
    },
  );
  return {
    app,
    routes: buildGameRoutes(app, guard as never),
    rpc: buildRoutes(app, guard as never).rpc,
    sent,
    queue,
  };
}

function sentBody(req: UpstreamRequest): Record<string, any> {
  return JSON.parse(new TextDecoder().decode(req.body!)) as Record<string, any>;
}

function user(id: string): User {
  return { id, username: id, currency: "EUR" };
}

function sessionLeg(req: UpstreamRequest): Record<string, unknown> {
  return sentBody(req).servicerequests[0] as Record<string, unknown>;
}

describe("force session refresh (GAP-4)", () => {
  test("default reuses the cache; force:true re-brokers and rebinds the next leg", async () => {
    const u = user("u-refresh-1");
    const h = harnessFor(u);
    h.queue.push(bootstrapRes("r1a", "tk-esqueleto-a"), configRes());

    const first = await h.routes.request("/session/tk-esqueleto-a", { method: "POST" });
    expect(first.status).toBe(200);
    expect(h.sent.length).toBe(2);

    // Default behavior unchanged: no body, {}, and explicit false all reuse.
    for (const body of [undefined, {}, { force: false }]) {
      const res = await h.routes.request("/session/tk-esqueleto-a", {
        method: "POST",
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        gameId: "tk-esqueleto-a",
        bootstrapped: true,
        configOk: true,
      });
    }
    expect(h.sent.length).toBe(2);

    // Force bypasses the cache: fresh bootstrap + config go upstream.
    h.queue.push(bootstrapRes("r1b", "tk-esqueleto-a"), configRes());
    const forced = await h.routes.request("/session/tk-esqueleto-a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ force: true }),
    });
    expect(forced.status).toBe(200);
    expect(await forced.json()).toEqual({
      gameId: "tk-esqueleto-a",
      bootstrapped: true,
      configOk: true,
    });
    expect(h.sent.length).toBe(4);

    // The very next leg echoes the FRESH binding and settles.
    h.queue.push(vanillaSpinRes({ roundId: "r1-spin", gameover: true, stakeEcho: 1, win: 2 }));
    const spin = await h.routes.request("/spin/tk-esqueleto-a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stakeMinor: 100 }),
    });
    expect(spin.status).toBe(200);
    const leg = sessionLeg(h.sent[4]!);
    expect(leg["playerid"]).toBe("FPI-r1b");
    expect(leg["gamesessionid"]).toBe("FGS-r1b");
    const done = (await spin.json()) as { parsed: { stakeMinor: number; winMinor: number } };
    expect(done.parsed).toMatchObject({ stakeMinor: 100, winMinor: 200 });
  });

  test("force-refresh recovers a spent session without a restart", async () => {
    const u = user("u-refresh-2");
    const h = harnessFor(u);
    h.queue.push(bootstrapRes("r2a", "tk-esqueleto-a"), configRes());
    expect((await h.routes.request("/session/tk-esqueleto-a", { method: "POST" })).status).toBe(200);

    // The live session is spent: the provider faults the spin leg.
    h.queue.push(spentSessionRes());
    const faulted = await h.routes.request("/spin/tk-esqueleto-a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stakeMinor: 100 }),
    });
    expect(faulted.status).toBe(200);
    const filed = (await faulted.json()) as {
      parsed: { terminal: boolean; stakeMinor: number };
      booked: boolean;
    };
    expect(filed.parsed.terminal).toBe(false);
    expect(filed.booked).toBe(false);
    expect(await h.app.ledger.balance(u.id)).toBe(DEMO_START_BALANCE);

    // Plain re-setup would reuse the dead binding (no legs upstream); force
    // mints a fresh session instead.
    const cached = await h.routes.request("/session/tk-esqueleto-a", { method: "POST" });
    expect(cached.status).toBe(200);
    expect(h.sent.length).toBe(3);

    h.queue.push(bootstrapRes("r2b", "tk-esqueleto-a"), configRes());
    const forced = await h.routes.request("/session/tk-esqueleto-a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ force: true }),
    });
    expect(forced.status).toBe(200);
    expect(h.sent.length).toBe(5);

    h.queue.push(vanillaSpinRes({ roundId: "r2-spin", gameover: true, stakeEcho: 1, win: 0 }));
    const spin = await h.routes.request("/spin/tk-esqueleto-a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stakeMinor: 100 }),
    });
    expect(spin.status).toBe(200);
    expect(sessionLeg(h.sent[5]!)["playerid"]).toBe("FPI-r2b");
    const done = (await spin.json()) as { parsed: { terminal: boolean }; booked: boolean };
    expect(done.parsed.terminal).toBe(true);
    expect(done.booked).toBe(true);
    expect(await h.app.ledger.balance(u.id)).toBe(DEMO_START_BALANCE - 100);
  });

  test("a malformed setup body is rejected like the sibling REST inputs", async () => {
    const u = user("u-refresh-3");
    const h = harnessFor(u);
    const res = await h.routes.request("/session/tk-esqueleto-a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ force: "yes" }),
    });
    expect(res.status).toBe(400);
    expect(h.sent.length).toBe(0);
  });
});

describe("player history filtering (GAP-5)", () => {
  function row(over: Partial<RoundRow> & { roundId: string }): RoundRow {
    return {
      userId: "u-history-1",
      providerId: "thunderkick",
      gameId: "tk-esqueleto-a",
      currency: "EUR",
      stakeMinor: 0,
      winMinor: 0,
      netMinor: 0,
      balanceAfter: DEMO_START_BALANCE,
      terminal: false,
      at: Date.now(),
      ...over,
    };
  }

  test("history hides transient stake-0 legs but keeps settled legs, review filings, and the audit trail", async () => {
    const u = user("u-history-1");
    const h = harnessFor(u);
    await h.app.roundLog.add(
      row({ roundId: "settled-1", terminal: true, stakeMinor: 100, winMinor: 300, netMinor: 200 }),
    );
    await h.app.roundLog.add(row({ roundId: "intermediate-1" }));
    await h.app.roundLog.add(row({ roundId: "fault-1", review: true }));

    const res = await h.rpc.request("/player/history");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { rounds: { roundId: string }[] };
    const ids = body.rounds.map((r) => r.roundId).sort();
    expect(ids).toEqual(["fault-1", "settled-1"]);

    // The audit trail itself is untouched: all three rows remain in the log.
    expect((await h.app.roundLog.forUser(u.id)).map((r) => r.roundId).sort()).toEqual([
      "fault-1",
      "intermediate-1",
      "settled-1",
    ]);
  });

  test("an open chain stays out of history until its terminal leg settles", async () => {
    const u = user("u-history-2");
    const h = harnessFor(u);
    h.queue.push(
      bootstrapRes("h2", "tk-esqueleto-a"),
      configRes(),
      vanillaSpinRes({ roundId: "chain-9", gameover: false, stakeEcho: 1, win: 0.9 }),
    );
    const opener = await h.routes.request("/spin/tk-esqueleto-a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stakeMinor: 100 }),
    });
    expect(opener.status).toBe(200);

    // Intermediate leg logged (audit) but hidden from the player view.
    expect((await h.app.roundLog.forUser(u.id)).length).toBe(1);
    const during = (await (await h.rpc.request("/player/history")).json()) as {
      rounds: unknown[];
    };
    expect(during.rounds).toEqual([]);

    h.queue.push(
      vanillaSpinRes({ gameover: true, stakeEcho: 1, win: 2.9, requesttype: "gs.continuegameround" }),
    );
    const cont = await h.routes.request("/continue/tk-esqueleto-a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ gameroundid: "chain-9" }),
    });
    expect(cont.status).toBe(200);

    const after = (await (await h.rpc.request("/player/history")).json()) as {
      rounds: { roundId: string; stakeMinor: number; winMinor: number; terminal: boolean }[];
    };
    expect(after.rounds.length).toBe(1);
    expect(after.rounds[0]).toMatchObject({
      roundId: "chain-9",
      stakeMinor: 100,
      winMinor: 290,
      terminal: true,
    });
  });
});
