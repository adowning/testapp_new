/**
 * BGaming through the server surfaces: REST session/spin/continue/spins with
 * only the network stubbed, the `/bg` ingress helpers, and the legs-level
 * entry-scrape bootstrap.
 *
 * Every leg here travels the production route: REST handler → Gateway →
 * adapter (`upstream` with session binding) → transport → `parseRound` →
 * settle (ledger + progression engine) → `rewrite` → per-user broadcast.
 *
 * Each test uses a distinct user id: the registry adapter is a singleton and
 * its session bindings persist across tests in the file.
 */

import { describe, expect, test } from "bun:test";
import { createMiddleware } from "hono/factory";
import { createMemoryProgressionStore } from "@rgs/engine";
import {
  bgamingBindingFor,
  bgamingLegs,
  registry,
  type CapturedRequest,
  type UpstreamRequest,
  type UpstreamResponse,
} from "@rgs/shared";
import { buildApp, type App } from "../src/app";
import { buildGameRoutes } from "../src/gameRoutes";
import { Gateway } from "../src/gateway";
import type { Hub } from "../src/hub";
import { buildServer, stripPathToken } from "../src/index";
import { createMemoryStores, DEMO_START_BALANCE, DEMO_USER_ID, type User } from "../src/store";
import { forwardRaw } from "../src/transport";

const enc = new TextEncoder();
const dec = new TextDecoder();

const SESSION = "7";
const TOKEN = "11111111-1111-4111-8111-111111111111";
const API = `/api/BonanzaBillion/${SESSION}/${TOKEN}`;
const PLINKO_API = `/api/Plinko/${SESSION}/${TOKEN}`;
const AVIA_API = `/api/Aviamasters/${SESSION}/${TOKEN}`;

function upstream(body: unknown, status = 200): UpstreamResponse {
  return {
    status,
    headers: { "content-type": "application/json" },
    body: enc.encode(typeof body === "string" ? body : JSON.stringify(body)),
  };
}

function initRes(): UpstreamResponse {
  return upstream({
    api_version: "2",
    options: { available_bets: [20, 40], default_bet: 20 },
    balance: { game: 0, wallet: 100000 },
    flow: { round_id: null, state: "ready", command: "init", available_actions: ["init", "spin"] },
  });
}

function slotsRes(opts: { bet: number; win: number; roundId: number }): UpstreamResponse {
  return upstream({
    api_version: "2",
    outcome: { bet: opts.bet, win: opts.win, wins: [], storage: { super_spin: false } },
    balance: { game: opts.win, wallet: 99980 },
    flow: {
      round_id: opts.roundId,
      last_action_id: `${opts.roundId}_1`,
      state: "closed",
      command: "spin",
      available_actions: ["init", "spin"],
      purchased_feature: {},
    },
  });
}

function plinkoRes(opts: { bet: number; result: number }): UpstreamResponse {
  return upstream({
    bets: { bet: opts.bet, risk_level: "low", rows: 8 },
    game: { outcome: [0, 0, 1, 0, 1, 0, 0, 0], state: "closed", action: "play" },
    result: opts.result,
    balance: 99960,
    extra_data: { provable_data: [{ hash: "abc" }] },
    available_commands: ["init", "play"],
  });
}

interface Harness {
  app: App;
  routes: ReturnType<typeof buildGameRoutes>;
  sent: UpstreamRequest[];
  queue: UpstreamResponse[];
  balances: Array<{ userId: string; balance: number; winMinor?: number; roundId?: string }>;
  progressions: Array<{ userId: string; xp: number }>;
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
  const balances: Harness["balances"] = [];
  const progressions: Harness["progressions"] = [];
  const hub: Hub = {
    broadcastBalance: (userId, balance, details) =>
      balances.push({ userId, balance, ...(details ? { winMinor: details.winMinor, roundId: details.roundId } : {}) }),
    broadcastStakeHold: () => undefined,
    broadcastProgression: (userId, p) => progressions.push({ userId, xp: p.xp }),
  };
  app.gateway = new Gateway({
    ledger: stores.ledger,
    roundLog: stores.roundLog,
    engine: app.engine,
    hub,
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
  return { app, routes: buildGameRoutes(app, guard as never), sent, queue, balances, progressions };
}

function user(id: string): User {
  return { id, username: id, currency: "EUR" };
}

/** Broker an init leg so the singleton adapter learns this user's binding. */
async function learnBinding(h: Harness, u: User, api = API, series = 555): Promise<void> {
  const adapter = registry.get("bgaming")!;
  const init: CapturedRequest = {
    url: `http://localhost:3000/bg${api}`,
    method: "POST",
    headers: { "content-type": "application/json", "X-CSRF-Token": `csrf-${u.id}`, Cookie: "s=1" },
    body: enc.encode(JSON.stringify({ command: "init", extra_data: { round_series_id: series } })),
  };
  h.queue.push(initRes());
  const result = await h.app.gateway.handle(init, adapter, adapter.match(init)!, u.id);
  expect(result.round?.reason).toBe("balance.sync");
  expect(bgamingBindingFor(adapter, u.id)?.roundSeriesId).toBe(String(series));
}

describe("bgaming REST path (stubbed network)", () => {
  test("session setup reuses a learned binding without touching the network", async () => {
    const u = user("u-bg-rest-1");
    const h = harnessFor(u);
    await learnBinding(h, u);
    const before = h.sent.length;

    const session = await h.routes.request("/session/BonanzaBillion", { method: "POST" });
    expect(session.status).toBe(200);
    expect(await session.json()).toEqual({ gameId: "BonanzaBillion", bootstrapped: true, configOk: true });
    expect(h.sent.length).toBe(before);
  });

  test("spin settles, rewrites the balance, and broadcasts per-user", async () => {
    const u = user("u-bg-rest-2");
    const h = harnessFor(u);
    await learnBinding(h, u);
    h.queue.push(slotsRes({ bet: 20, win: 28, roundId: 9001 }));

    const spin = await h.routes.request("/spin/BonanzaBillion", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stakeMinor: 20 }),
    });
    expect(spin.status).toBe(200);
    const done = (await spin.json()) as {
      parsed: { stakeMinor: number; winMinor: number; terminal: boolean; roundId: string };
      booked: boolean;
      duplicate: boolean;
      balanceMinor: number;
      progression: { xp: number } | null;
      providerResponse: { balance: { game: number; wallet: number }; outcome: { win: number } };
    };
    expect(done.parsed).toMatchObject({ stakeMinor: 20, winMinor: 28, terminal: true, roundId: "9001" });
    expect(done.booked).toBe(true);
    expect(done.duplicate).toBe(false);
    expect(done.balanceMinor).toBe(DEMO_START_BALANCE - 20 + 28);
    expect(done.progression).not.toBeNull();
    // Rewritten balance mirrors; the outcome survives intact.
    expect(done.providerResponse.balance).toEqual({ game: 28, wallet: DEMO_START_BALANCE - 20 + 28 });
    expect(done.providerResponse.outcome.win).toBe(28);
    // The leg reused the bound series id and carried the csrf token upstream.
    const sentBody = JSON.parse(dec.decode(h.sent[h.sent.length - 1]!.body!));
    expect(sentBody.extra_data.round_series_id).toBe(555);
    expect(h.sent[h.sent.length - 1]!.headers["X-CSRF-Token"]).toBe(`csrf-${u.id}`);
    // Per-user broadcast only, carrying the round win for header staging.
    expect(h.balances).toEqual([
      { userId: u.id, balance: DEMO_START_BALANCE - 20 + 28, winMinor: 28, roundId: "9001" },
    ]);
    expect(h.progressions.length).toBe(1);
    expect(h.progressions[0]!.userId).toBe(u.id);
  });

  test("plinko spin sends the play shape with risk/rows; defaults apply", async () => {
    const u = user("u-bg-rest-3");
    const h = harnessFor(u);
    await learnBinding(h, u, PLINKO_API, 777);
    h.queue.push(plinkoRes({ bet: 100, result: 110 }), plinkoRes({ bet: 100, result: 50 }));

    const first = await h.routes.request("/spin/Plinko", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stakeMinor: 100, riskLevel: "high", rows: 12 }),
    });
    expect(first.status).toBe(200);
    const sentPlay = JSON.parse(dec.decode(h.sent[h.sent.length - 1]!.body!));
    expect(sentPlay).toEqual({
      command: "play",
      options: { bet: 100, risk_level: "high", rows: 12 },
      extra_data: { round_series_id: 777 },
    });

    // Defaults (low / 8 rows / min-bet 100) when the caller sends nothing.
    const second = await h.routes.request("/spin/Plinko", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(second.status).toBe(200);
    const sentDefault = JSON.parse(dec.decode(h.sent[h.sent.length - 1]!.body!));
    expect(sentDefault.options).toEqual({ bet: 100, risk_level: "low", rows: 8 });
    const done = (await second.json()) as { booked: boolean; balanceMinor: number };
    expect(done.booked).toBe(true);
    expect(done.balanceMinor).toBe(DEMO_START_BALANCE - 100 + 110 - 100 + 50);
  });

  test("spin series settles each leg; short wallet stops the series", async () => {
    const u = user("u-bg-rest-4");
    const h = harnessFor(u, 50);
    await learnBinding(h, u);
    h.queue.push(slotsRes({ bet: 20, win: 0, roundId: 9101 }), slotsRes({ bet: 20, win: 5, roundId: 9102 }));

    const series = await h.routes.request("/spins/BonanzaBillion", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stakeMinor: 20, count: 5 }),
    });
    expect(series.status).toBe(200);
    const done = (await series.json()) as { legs: Array<{ booked: boolean }>; balanceMinor: number };
    // 50 covers two 20-stakes (20→0, then 30→5+…); the wallet stops the rest.
    expect(done.legs.length).toBe(2);
    expect(done.legs.every((l) => l.booked)).toBe(true);
    expect(done.balanceMinor).toBe(50 - 20 + 0 - 20 + 5);
  });

  test("continue is 422 for bgaming; short spin is 402 with upstream untouched", async () => {
    const u = user("u-bg-rest-5");
    const h = harnessFor(u);
    await learnBinding(h, u);

    const cont = await h.routes.request("/continue/BonanzaBillion", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ gameroundid: "whatever" }),
    });
    expect(cont.status).toBe(422);
    expect(await cont.json()).toEqual({ error: 'continuations not modelled for provider "bgaming"' });

    const before = h.sent.length;
    const poor = await h.routes.request("/spin/BonanzaBillion", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stakeMinor: DEMO_START_BALANCE + 1 }),
    });
    expect(poor.status).toBe(402);
    expect(h.sent.length).toBe(before);
  });

  test("aviamasters spins at its own default stake (50)", async () => {
    const u = user("u-bg-rest-7");
    const h = harnessFor(u);
    await learnBinding(h, u, AVIA_API, 888);
    h.queue.push(slotsRes({ bet: 50, win: 13, roundId: 9301 }));

    // Empty body: the server picks the game's own ladder default, not 20.
    const spin = await h.routes.request("/spin/Aviamasters", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(spin.status).toBe(200);
    const sentBody = JSON.parse(dec.decode(h.sent[h.sent.length - 1]!.body!));
    expect(sentBody.command).toBe("spin");
    expect(sentBody.options.bet).toBe(50);
    expect(sentBody.extra_data.round_series_id).toBe(888);
    const done = (await spin.json()) as {
      booked: boolean;
      balanceMinor: number;
      parsed: { stakeMinor: number; winMinor: number; terminal: boolean; roundId: string };
    };
    expect(done.booked).toBe(true);
    expect(done.parsed).toMatchObject({ stakeMinor: 50, winMinor: 13, terminal: true, roundId: "9301" });
    expect(done.balanceMinor).toBe(DEMO_START_BALANCE - 50 + 13);
  });

  test("unknown game is 404 on every bgaming-capable route", async () => {
    const u = user("u-bg-rest-6");
    const h = harnessFor(u);
    for (const path of ["/session/nope", "/spin/nope", "/continue/nope", "/spins/nope"]) {
      const res = await h.routes.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ count: 1, gameroundid: "x" }),
      });
      expect(res.status).toBe(404);
    }
  });
});

describe("bgaming ingress helpers", () => {
  test("stripPathToken handles /bg/t/ and keeps /tk/ byte-identical", () => {
    expect(stripPathToken(`http://x/bg/t/play-1/api/Plinko/7/${TOKEN}`)).toEqual({
      token: "play-1",
      url: `http://x/bg/api/Plinko/7/${TOKEN}`,
    });
    expect(stripPathToken("http://x/bg/t/play-1/api/X?playToken=q")).toEqual({
      token: "play-1",
      url: "http://x/bg/api/X?playToken=q",
    });
    expect(stripPathToken("http://x/tk/t/play-2/monolith?urid=z")).toEqual({
      token: "play-2",
      url: "http://x/tk/monolith?urid=z",
    });
    expect(stripPathToken("http://x/tk/monolith")).toEqual({ token: null, url: "http://x/tk/monolith" });
    expect(stripPathToken("not a url")).toEqual({ token: null, url: "not a url" });
  });

  test("registry claims /bg mirror legs incl. ?playToken= query form", () => {
    const claimed = registry.match({
      url: `http://localhost:3000/bg/api/Plinko/7/${TOKEN}?playToken=play-9`,
      method: "POST",
      headers: {},
      body: enc.encode(JSON.stringify({ command: "play", options: { bet: 100 } })),
    })!;
    expect(claimed.adapter.id).toBe("bgaming");
    expect(claimed.match.gameId).toBe("Plinko");
  });

  test("game-client round trip: init then spin through /bg books off the learned binding", async () => {
    // The full in-game path, exactly as the iframe drives it: token-in-query
    // auth, provider-shaped bodies, one brokered init before the first spin.
    const h = harnessFor({ id: DEMO_USER_ID, username: "demo", currency: "EUR" });
    const server = buildServer(h.app);
    const login = await h.app.auth.login("demo", "changeme");
    const token = login!.token;

    h.queue.push(initRes());
    const init = await server.request(`/bg${API}?playToken=${token}`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-CSRF-Token": "csrf-game" },
      body: JSON.stringify({ command: "init", extra_data: { round_series_id: 4242 } }),
    });
    expect(init.status).toBe(200);
    // The game boots seeing OUR wallet, not the demo 100000.
    expect(((await init.json()) as { balance: { wallet: number } }).balance.wallet).toBe(DEMO_START_BALANCE);
    expect(bgamingBindingFor(registry.get("bgaming")!, DEMO_USER_ID)?.roundSeriesId).toBe("4242");

    h.queue.push(slotsRes({ bet: 20, win: 5, roundId: 9201 }));
    const spinLeg = await server.request(`/bg${API}?playToken=${token}`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-CSRF-Token": "csrf-game" },
      body: JSON.stringify({ command: "spin", options: { bet: 20 }, extra_data: { round_series_id: 4242 } }),
    });
    expect(spinLeg.status).toBe(200);
    const spun = (await spinLeg.json()) as { balance: { game: number; wallet: number }; flow: { round_id: number } };
    expect(spun.flow.round_id).toBe(9201);
    expect(spun.balance).toEqual({ game: 5, wallet: DEMO_START_BALANCE - 20 + 5 });
    expect(h.balances).toEqual([
      { userId: DEMO_USER_ID, balance: DEMO_START_BALANCE - 20 + 5, winMinor: 5, roundId: "9201" },
    ]);
    // No token, no booking — even for a well-formed money leg.
    h.queue.push(slotsRes({ bet: 20, win: 5, roundId: 9202 }));
    const anon = await server.request(`/bg${API}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "spin", options: { bet: 20 }, extra_data: { round_series_id: 4242 } }),
    });
    expect(anon.status).toBe(401);
  });

  test("forwardRaw re-aims /bg at the bgaming base, /tk unchanged", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: unknown) => {
      seen.push(String(url));
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    await forwardRaw(
      { url: "http://localhost:3000/bg/api/Plinko/7/x", method: "GET", headers: {}, body: null },
      { fetchImpl },
    );
    await forwardRaw(
      { url: "http://localhost:3000/tk/monolith?urid=z", method: "POST", headers: {}, body: enc.encode("{}") },
      { fetchImpl },
    );
    expect(seen).toEqual([
      "https://demo.bgaming-network.com/api/Plinko/7/x",
      "https://forfun.thunderkick.com/monolith?urid=z",
    ]);
  });
});

describe("bgaming entry-scrape bootstrap (legs-level)", () => {
  const OPTIONS_HTML =
    `<html><script>window.__OPTIONS__={"api":"https://demo.bgaming-network.com/api/Plinko/9/22222222-2222-4222-8222-222222222222",` +
    `"csrfTokenHeaderName":"X-CSRF-Token","csrfTokenHeaderValue":"csrf-scraped",` +
    `"play_token":"22222222-2222-4222-8222-222222222222","identifier":"id-1"};</script></html>`;

  function scrapeFetch(html: string, cookies: string[] = []): bgamingLegs.ScrapeFetch {
    return (async () => ({
      text: async () => html,
      headers: { get: () => null, getSetCookie: () => cookies },
    })) as unknown as bgamingLegs.ScrapeFetch;
  }

  test("scrape + brokered init learns the binding; cached after", async () => {
    const stores = createMemoryStores();
    const userId = "u-bg-boot-1";
    stores.ledger.set(userId, DEMO_START_BALANCE);
    const adapter = registry.get("bgaming")!;
    const sent: UpstreamRequest[] = [];
    const gateway = new Gateway({
      ledger: stores.ledger,
      roundLog: stores.roundLog,
      engine: undefined as never,
      hub: undefined as never,
      transportOverride: async (req: UpstreamRequest) => {
        sent.push(req);
        return initRes();
      },
    });
    const setup = await bgamingLegs.ensureBgamingSession(
      gateway,
      adapter,
      userId,
      "Plinko",
      "http://localhost:3000",
      { fetchImpl: scrapeFetch(OPTIONS_HTML, ["s=abc; Path=/", "t=def; Path=/"]) },
    );
    expect(setup).toEqual({ bootstrapped: true, configOk: true });
    const binding = bgamingBindingFor(adapter, userId)!;
    expect(binding.apiPath).toBe("/api/Plinko/9/22222222-2222-4222-8222-222222222222");
    expect(binding.csrfValue).toBe("csrf-scraped");
    expect(binding.cookie).toBe("s=abc; t=def");
    // The init leg went upstream re-aimed with the scraped csrf token.
    expect(sent.length).toBe(1);
    expect(sent[0]!.url).toBe("https://demo.bgaming-network.com/api/Plinko/9/22222222-2222-4222-8222-222222222222");
    expect(sent[0]!.headers["X-CSRF-Token"]).toBe("csrf-scraped");

    // Second ensure reuses the binding — no scrape, no upstream.
    const cached = await bgamingLegs.ensureBgamingSession(gateway, adapter, userId, "Plinko", "http://localhost:3000", {
      fetchImpl: () => {
        throw new Error("must not scrape");
      },
    });
    expect(cached).toEqual({ bootstrapped: true, configOk: true });
    expect(sent.length).toBe(1);
  });

  test("unscrapeable entry or refused init fails closed", async () => {
    const stores = createMemoryStores();
    const userId = "u-bg-boot-2";
    stores.ledger.set(userId, DEMO_START_BALANCE);
    const adapter = registry.get("bgaming")!;
    const gateway = new Gateway({
      ledger: stores.ledger,
      roundLog: stores.roundLog,
      engine: undefined as never,
      hub: undefined as never,
      transportOverride: async () => initRes(),
    });
    expect(
      await bgamingLegs.ensureBgamingSession(gateway, adapter, userId, "Plinko", "http://localhost:3000", {
        fetchImpl: scrapeFetch("<html>empty</html>"),
      }),
    ).toEqual({ bootstrapped: false, configOk: false });

    const refusing = new Gateway({
      ledger: stores.ledger,
      roundLog: stores.roundLog,
      engine: undefined as never,
      hub: undefined as never,
      transportOverride: async () => upstream({ errors: [{ code: 203, desc: "invalid_options" }] }, 422),
    });
    expect(
      await bgamingLegs.ensureBgamingSession(refusing, adapter, "u-bg-boot-3", "Plinko", "http://localhost:3000", {
        fetchImpl: scrapeFetch(OPTIONS_HTML),
      }),
    ).toEqual({ bootstrapped: false, configOk: false });
  });
});
