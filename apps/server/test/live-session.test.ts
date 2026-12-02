/**
 * Live Thunderkick path through the REST surface: upstream session setup,
 * spins, continues, and spin series — with only the network stubbed.
 *
 * Every leg here travels the production route: REST handler → Gateway →
 * adapter (`upstream` with session binding) → transport → `parseRound` →
 * settle (ledger + progression engine) → `rewrite`. The stub stands in for
 * `https://forfun.thunderkick.com/monolith` and answers with the same shapes
 * the demo backend serves (see `docs/thunderkick.md` + golden fixtures), so a
 * passing suite means the live wiring brokers, prices, and settles correctly.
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
import { Gateway } from "../src/gateway";
import { createMemoryStores, DEMO_START_BALANCE, type User } from "../src/store";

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

function pinkSpinRes(roundId: string, win: number): UpstreamResponse {
  return upstream({
    classname: "tk.ServerResponse",
    requestid: "1",
    serviceresponses: [
      {
        classname: "tk.gs.rs.NewGameRoundResponse",
        requesttype: "gs.newgameround",
        serviceid: "gameservice",
        gameroundid: roundId,
        gameover: true,
        totalbalance: { amount: 4999.0, currency: "EUR" },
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
            requesttype: "spin",
            data: {
              srd: {
                sue: { na: "spin", go: true, tbm: 0, twa: win, ptbm: 0, ptwa: 0, pa: "spin", bet: 1.0 },
              },
            },
          },
        ],
      },
    ],
  });
}

interface Harness {
  app: App;
  routes: ReturnType<typeof buildGameRoutes>;
  sent: UpstreamRequest[];
  queue: UpstreamResponse[];
}

function harnessFor(user: User, seedBalance = DEMO_START_BALANCE): Harness {
  const stores = createMemoryStores();
  stores.ledger.set(user.id, seedBalance);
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
  return { app, routes: buildGameRoutes(app, guard as never), sent, queue };
}

function sentBody(req: UpstreamRequest): Record<string, any> {
  return JSON.parse(new TextDecoder().decode(req.body!)) as Record<string, any>;
}

function user(id: string): User {
  return { id, username: id, currency: "EUR" };
}

describe("live thunderkick REST path (stubbed network)", () => {
  test("session setup bootstraps once; the spin echoes the binding and settles", async () => {
    const u = user("u-live-1");
    const h = harnessFor(u);
    h.queue.push(bootstrapRes("u1", "tk-esqueleto-a"), configRes());

    const session = await h.routes.request("/session/tk-esqueleto-a", { method: "POST" });
    expect(session.status).toBe(200);
    expect(await session.json()).toEqual({
      gameId: "tk-esqueleto-a",
      bootstrapped: true,
      configOk: true,
    });
    expect(h.sent.length).toBe(2);

    h.queue.push(vanillaSpinRes({ roundId: "live-r1", gameover: true, stakeEcho: 1, win: 3 }));
    const spin = await h.routes.request("/spin/tk-esqueleto-a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stakeMinor: 100 }),
    });
    expect(spin.status).toBe(200);
    const done = (await spin.json()) as {
      parsed: { stakeMinor: number; winMinor: number; terminal: boolean };
      booked: boolean;
      balanceMinor: number;
      progression: { xp: number; level: number; leveledUp: boolean } | null;
    };
    expect(done.parsed).toMatchObject({ stakeMinor: 100, winMinor: 300, terminal: true });
    expect(done.booked).toBe(true);
    expect(done.balanceMinor).toBe(DEMO_START_BALANCE - 100 + 300);
    expect(done.progression).toMatchObject({ xp: 2, level: 1, leveledUp: false });

    // The spin leg carried the bootstrapped session — no re-bootstrap.
    expect(h.sent.length).toBe(3);
    const spinLeg = sentBody(h.sent[2]!).servicerequests[0] as Record<string, unknown>;
    expect(spinLeg["playerid"]).toBe("FPI-u1");
    expect(spinLeg["gamesessionid"]).toBe("FGS-u1");
    expect(spinLeg["serviceid"]).toBe("gameservice");

    // Wallet + engine agree with the settled round.
    expect(await h.app.ledger.balance(u.id)).toBe(DEMO_START_BALANCE - 100 + 300);
    const prog = await h.app.engine.get(u.id);
    expect(prog.rounds).toBe(1);
    expect(prog.wageredMinor).toBe(100);
    expect(prog.wonMinor).toBe(300);
  });

  test("spin series settles every leg and reports the final wallet", async () => {
    const u = user("u-live-2");
    const h = harnessFor(u);
    h.queue.push(
      bootstrapRes("u2", "tk-esqueleto-a"),
      configRes(),
      vanillaSpinRes({ roundId: "live-s1", gameover: true, stakeEcho: 1, win: 0 }),
      vanillaSpinRes({ roundId: "live-s2", gameover: true, stakeEcho: 1, win: 2.5 }),
      vanillaSpinRes({ roundId: "live-s3", gameover: true, stakeEcho: 1, win: 0 }),
    );

    const res = await h.routes.request("/spins/tk-esqueleto-a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stakeMinor: 100, count: 3 }),
    });
    expect(res.status).toBe(200);
    const series = (await res.json()) as {
      legs: { parsed: { winMinor: number } | null; booked: boolean }[];
      balanceMinor: number;
      progression: { rounds: number; wageredMinor: number; wonMinor: number; xp: number };
    };
    expect(series.legs.length).toBe(3);
    expect(series.legs.map((l) => l.parsed?.winMinor)).toEqual([0, 250, 0]);
    expect(series.legs.every((l) => l.booked)).toBe(true);
    expect(series.balanceMinor).toBe(DEMO_START_BALANCE - 300 + 250);
    expect(series.progression).toMatchObject({ rounds: 3, wageredMinor: 300, wonMinor: 250, xp: 6 });
  });

  test("continue completes an open vanilla round exactly once", async () => {
    const u = user("u-live-3");
    const h = harnessFor(u);
    h.queue.push(
      bootstrapRes("u3", "tk-esqueleto-a"),
      configRes(),
      vanillaSpinRes({ roundId: "chain-1", gameover: false, stakeEcho: 1, win: 0.9 }),
    );
    const opener = await h.routes.request("/spin/tk-esqueleto-a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stakeMinor: 100 }),
    });
    expect(opener.status).toBe(200);
    const opened = (await opener.json()) as {
      parsed: { terminal: boolean; roundId: string };
      booked: boolean;
      balanceMinor: number;
    };
    expect(opened.parsed.terminal).toBe(false);
    expect(opened.booked).toBe(false);
    expect(opened.balanceMinor).toBe(DEMO_START_BALANCE);

    h.queue.push(
      vanillaSpinRes({ gameover: true, stakeEcho: 1, win: 2.9, requesttype: "gs.continuegameround" }),
    );
    const cont = await h.routes.request("/continue/tk-esqueleto-a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ gameroundid: "chain-1" }),
    });
    expect(cont.status).toBe(200);
    const finished = (await cont.json()) as {
      parsed: { terminal: boolean; stakeMinor: number; winMinor: number };
      booked: boolean;
      balanceMinor: number;
    };
    expect(finished.parsed).toMatchObject({ terminal: true, stakeMinor: 100, winMinor: 290 });
    expect(finished.booked).toBe(true);
    expect(finished.balanceMinor).toBe(DEMO_START_BALANCE - 100 + 290);
    expect(await h.app.ledger.balance(u.id)).toBe(DEMO_START_BALANCE - 100 + 290);
    expect((await h.app.engine.get(u.id)).rounds).toBe(1);
  });

  test("S1 spins use the data.bet shape and settle from sue.twa", async () => {
    const u = user("u-live-4");
    const h = harnessFor(u);
    h.queue.push(bootstrapRes("u4", "tk-s1-g29"), configRes(), pinkSpinRes("pink-live-1", 0.9));

    const spin = await h.routes.request("/spin/tk-s1-g29", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stakeMinor: 100 }),
    });
    expect(spin.status).toBe(200);
    const done = (await spin.json()) as {
      parsed: { stakeMinor: number; winMinor: number };
      balanceMinor: number;
    };
    expect(done.parsed).toMatchObject({ stakeMinor: 100, winMinor: 90 });
    expect(done.balanceMinor).toBe(DEMO_START_BALANCE - 100 + 90);

    const spinLeg = sentBody(h.sent[2]!).servicerequests[0] as Record<string, any>;
    expect(spinLeg["gamerequests"][0]["requesttype"]).toBe("spin");
    // Numeric, like the game client sends — the live S1 handler faults a
    // string amount with GameServiceErrorResponse.
    expect(spinLeg["gamerequests"][0]["data"]["bet"]["value"]["amount"]).toBe(1);
  });

  test("insufficient funds never touches the provider", async () => {
    const u = user("u-live-5");
    const h = harnessFor(u, 50);
    const spin = await h.routes.request("/spin/tk-esqueleto-a", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stakeMinor: 100 }),
    });
    expect(spin.status).toBe(402);
    expect(h.sent.length).toBe(0);
    expect(await h.app.ledger.balance(u.id)).toBe(50);
  });

  test("S1 continuations are rejected as unmodelled", async () => {
    const u = user("u-live-6");
    const h = harnessFor(u);
    const cont = await h.routes.request("/continue/tk-s1-g29", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ gameroundid: "whatever" }),
    });
    expect(cont.status).toBe(422);
    expect(h.sent.length).toBe(0);
  });
});
