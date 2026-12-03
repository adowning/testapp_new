/**
 * BGaming golden replay: request/response pairs harvested untruncated from
 * live demo captures (see the reference `fixtures/bgaming/` pairs + harness
 * logs they were lifted from byte-identical). Provenance per case:
 * bonanza-win/loss <- BonanzaBillion fixtures (bet 20→win 28 / bet 40→win 0),
 * plinko-win/loss <- Plinko fixtures (bet 100→110 / →50, identical request
 * bodies), avia-win/loss <- Aviamasters fixtures (bet 20→win 7 / →0),
 * init-slots <- DIRECT_BonanzaBillion_fault.jsonl tag=init,
 * init-plinko <- DIRECT_Plinko_play.jsonl kind=init,
 * balance-poll <- bgaming_Bonanza_Billion.jsonl (`init` + `{balance:true}`),
 * fault-422 <- live fault log (absurd bet → 422/203).
 * Demo session tokens below are the inert fixture session (7/1111…).
 *
 * These fixtures are the booking spec: single-shot terminal rounds settle
 * once, identical Plinko plays book as separate rounds, and the 422 refusal
 * files a review with the wallet untouched.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createMemoryProgressionStore } from "@rgs/engine";
import {
  createBgamingAdapter,
  type CapturedRequest,
  type GatewayContext,
  type NormalizedRound,
  type UpstreamRequest,
  type UpstreamResponse,
} from "@rgs/shared";
import { createEngine } from "../src/engineAdapter";
import { Gateway } from "../src/gateway";
import { createNullHub } from "../src/hub";
import { createMemoryStores, DEMO_USER_ID } from "../src/store";

const FIX = join(import.meta.dir, "fixtures", "bgaming");

interface FixtureFile {
  method: string;
  url: string;
  status: number;
  headers: Record<string, string>;
  body: string;
}

function loadPair(dir: string): { req: CapturedRequest; res: UpstreamResponse } {
  const request = JSON.parse(readFileSync(join(FIX, dir, "request.json"), "utf8")) as FixtureFile;
  const response = JSON.parse(readFileSync(join(FIX, dir, "response.json"), "utf8")) as FixtureFile;
  return {
    req: {
      url: request.url,
      method: request.method,
      headers: { ...request.headers },
      body: new TextEncoder().encode(request.body),
    },
    res: {
      status: response.status,
      headers: { ...response.headers },
      body: new TextEncoder().encode(response.body),
    },
  };
}

function decode(res: UpstreamResponse): any {
  return JSON.parse(new TextDecoder().decode(res.body!));
}

const SESSION_ANCHOR = "470c746b2abee8ba";

function ctxFor(userId: string): GatewayContext {
  return { userId, gameId: "BonanzaBillion", providerId: "bgaming", sessionKey: "golden", balanceBefore: 500_000 };
}

describe("bgaming goldens (harvested)", () => {
  test("bonanza win: terminal, stake 20, win 28, provider round id", () => {
    const adapter = createBgamingAdapter();
    const { req, res } = loadPair("bonanza-win");
    const match = adapter.match(req)!;
    expect(match.kind).toBe("spin");
    expect(match.requestAnchor).toBe(
      `bgaming:BonanzaBillion:${SESSION_ANCHOR}:1795710836337:spin:1d51ed271982479a`,
    );
    const parsed = adapter.parseRound(req, res, ctxFor(DEMO_USER_ID)) as NormalizedRound;
    expect(parsed.terminal).toBe(true);
    expect(parsed.stakeMinor).toBe(20);
    expect(parsed.winMinor).toBe(28);
    expect(parsed.currency).toBe("FUN");
    expect(parsed.roundId).toBe("18599255132");
    expect(parsed.roundId).toBe(String(decode(res).flow.round_id));
    expect(parsed.anchor).toBe(match.requestAnchor);
    expect(parsed.refs).toEqual([
      { path: "outcome.bet", value: "20" },
      { path: "outcome.win", value: "28" },
      { path: "flow.round_id", value: "18599255132" },
      { path: "state", value: "closed" },
      { path: "request.anchor", value: match.requestAnchor },
    ]);
  });

  test("bonanza loss: terminal, stake 40, win 0", () => {
    const adapter = createBgamingAdapter();
    const { req, res } = loadPair("bonanza-loss");
    expect(adapter.match(req)!.requestAnchor).toBe(
      `bgaming:BonanzaBillion:${SESSION_ANCHOR}:1795710836337:spin:d0dbd5d47da2dc2b`,
    );
    const parsed = adapter.parseRound(req, res, ctxFor(DEMO_USER_ID)) as NormalizedRound;
    expect(parsed.terminal).toBe(true);
    expect(parsed.stakeMinor).toBe(40);
    expect(parsed.winMinor).toBe(0);
    expect(parsed.roundId).toBe("18599255672");
  });

  test("avia win/loss share the request body but not the provider round", () => {
    const win = loadPair("avia-win");
    const loss = loadPair("avia-loss");
    // Identical legs (bet 20, same series) — the provider told them apart.
    expect(new TextDecoder().decode(win.req.body!)).toBe(new TextDecoder().decode(loss.req.body!));
    const adapter = createBgamingAdapter();
    const ctx = ctxFor(DEMO_USER_ID);
    const w = adapter.parseRound(win.req, win.res, ctx) as NormalizedRound;
    const l = adapter.parseRound(loss.req, loss.res, ctx) as NormalizedRound;
    expect([w.stakeMinor, w.winMinor, w.roundId]).toEqual([20, 7, "18562486212"]);
    expect([l.stakeMinor, l.winMinor, l.roundId]).toEqual([20, 0, "18562487740"]);
    expect(w.anchor).toBe(`bgaming:Aviamasters:${SESSION_ANCHOR}:1795605262891:spin:b430cfe652fc0c6e`);
    expect(l.anchor).toBe(`${w.anchor}#1`);
  });

  test("plinko win/loss: identical bodies, anchor round ids, sequenced booking", () => {
    const win = loadPair("plinko-win");
    const loss = loadPair("plinko-loss");
    expect(new TextDecoder().decode(win.req.body!)).toBe(new TextDecoder().decode(loss.req.body!));
    const adapter = createBgamingAdapter();
    const ctx = ctxFor(DEMO_USER_ID);
    const w = adapter.parseRound(win.req, win.res, ctx) as NormalizedRound;
    expect(w.terminal).toBe(true);
    expect(w.stakeMinor).toBe(100);
    expect(w.winMinor).toBe(110);
    expect(w.roundId).toBe(`bgaming:Plinko:${SESSION_ANCHOR}:1795707088477:play:0e71f18da3c50f15`);
    const l = adapter.parseRound(loss.req, loss.res, ctx) as NormalizedRound;
    expect(l.winMinor).toBe(50);
    expect(l.roundId).toBe(`${w.roundId}#1`);
  });

  test("init legs: config kind, moneyless sync parse, binding learned", () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor(DEMO_USER_ID);
    for (const dir of ["init-slots", "init-plinko"]) {
      const { req, res } = loadPair(dir);
      expect(adapter.match(req)!.kind).toBe("config");
      expect(adapter.readStake(req)).toBeNull();
      const parsed = adapter.parseRound(req, res, ctx) as NormalizedRound;
      expect(parsed.reason).toBe("balance.sync");
      expect(parsed.terminal).toBe(false);
      expect(parsed.review).toBeUndefined();
      expect(parsed.stakeMinor).toBe(0);
      expect(parsed.winMinor).toBe(0);
    }
    // The brokered inits taught the adapter both sessions.
    expect(adapter.bgamingBindingFor(DEMO_USER_ID)).toBeDefined();
  });

  test("balance-poll: harvested pair rewrites to our wallet, moves nothing", async () => {
    const adapter = createBgamingAdapter();
    const { req, res } = loadPair("balance-poll");
    expect(adapter.match(req)!.kind).toBe("telemetry");
    expect(adapter.readStake(req)).toBeNull();

    const stores = createMemoryStores();
    const userId = "u-bg-sync-1";
    stores.ledger.set(userId, 499585);
    const engine = createEngine(createMemoryProgressionStore());
    const gateway = new Gateway({
      ledger: stores.ledger,
      roundLog: stores.roundLog,
      engine,
      hub: createNullHub(),
      transportOverride: async (_up: UpstreamRequest) => res,
    });
    const result = await gateway.handle(req, adapter, adapter.match(req)!, userId);
    expect(result.round?.reason).toBe("balance.sync");
    // The game sees OUR wallet; its own meter is preserved, not zeroed.
    const out = JSON.parse(new TextDecoder().decode(result.body)) as {
      balance: { game: number; wallet: number };
    };
    expect(out.balance).toEqual({ game: 0, wallet: 499585 });
    // Nothing booked, no XP, no progression frame.
    expect(await stores.ledger.balance(userId)).toBe(499585);
    expect(result.progression).toBeNull();
    expect((await engine.get(userId)).rounds).toBe(0);
    // Filed for provenance, but filtered from the player history view.
    const rows = await stores.roundLog.forUser(userId, 10);
    expect(rows).toHaveLength(1);
    expect(rows.filter((r) => r.terminal || r.stakeMinor > 0 || r.review === true)).toHaveLength(0);
  });

  test("422 refusal: review filing with the upstream reason, wallet untouched", async () => {
    const adapter = createBgamingAdapter();
    const { req, res } = loadPair("fault-422");
    expect(adapter.match(req)!.kind).toBe("spin");
    const parsed = adapter.parseRound(req, res, ctxFor(DEMO_USER_ID)) as NormalizedRound;
    expect(parsed.terminal).toBe(false);
    expect(parsed.review).toBe(true);
    expect(parsed.reason).toBe("upstream.error");

    // Through the gateway: filed, not posted. The wallet covers the stake so
    // the precheck passes and the provider's own refusal is what files it.
    const stores = createMemoryStores();
    const userId = "u-bg-fault-1";
    stores.ledger.set(userId, 200_000_000);
    let calls = 0;
    const gateway = new Gateway({
      ledger: stores.ledger,
      roundLog: stores.roundLog,
      engine: createEngine(createMemoryProgressionStore()),
      hub: createNullHub(),
      transportOverride: async (_up: UpstreamRequest) => {
        calls++;
        return res;
      },
    });
    const match = adapter.match(req)!;
    const result = await gateway.handle(req, adapter, match, userId);
    expect(calls).toBe(1);
    expect(result.round?.review).toBe(true);
    expect(result.round?.reason).toBe("upstream.error");
    expect(await stores.ledger.balance(userId)).toBe(200_000_000);
  });

  test("upstream request equality: verbatim body, kept headers, single attempt", async () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor(DEMO_USER_ID);
    for (const dir of ["bonanza-win", "plinko-win"]) {
      const { req } = loadPair(dir);
      const up = await adapter.upstream(req, ctx);
      expect(up.url).toBe(req.url);
      expect(up.method).toBe("POST");
      expect(new TextDecoder().decode(up.body!)).toBe(new TextDecoder().decode(req.body!));
      expect(up.headers["content-type"]).toBe("application/json");
      expect(up.singleAttempt).toBe(true);
    }
  });

  test("rewrite round-trip: balance mirrors only, outcome provably untouched", () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor(DEMO_USER_ID);
    const { req, res } = loadPair("bonanza-win");
    const parsed = adapter.parseRound(req, res, ctx) as NormalizedRound;
    const patches = adapter.rewrite(parsed, 99980);
    const out = adapter.applyPatches(decode(res), patches) as Record<string, Record<string, unknown>>;
    expect(out["balance"]).toEqual({ game: 28, wallet: 99980 });
    expect(JSON.stringify(out["outcome"])).toBe(JSON.stringify(decode(res).outcome));
    expect(JSON.stringify(out["flow"])).toBe(JSON.stringify(decode(res).flow));

    const plinko = loadPair("plinko-win");
    const pParsed = adapter.parseRound(plinko.req, plinko.res, ctx) as NormalizedRound;
    const pOut = adapter.applyPatches(decode(plinko.res), adapter.rewrite(pParsed, 99960)) as Record<string, unknown>;
    expect(pOut["balance"]).toBe(99960);
    expect(JSON.stringify(pOut["extra_data"])).toBe(JSON.stringify(decode(plinko.res).extra_data));
  });

  test("gateway settle: books once, replays dedupe, progression awarded once", async () => {
    const adapter = createBgamingAdapter();
    const stores = createMemoryStores();
    const userId = "u-bg-settle-1";
    stores.ledger.set(userId, 500_000);
    const engine = createEngine(createMemoryProgressionStore());
    const gateway = new Gateway({
      ledger: stores.ledger,
      roundLog: stores.roundLog,
      engine,
      hub: createNullHub(),
      transportOverride: async (_up: UpstreamRequest) => loadPair("bonanza-win").res,
    });
    const { req } = loadPair("bonanza-win");
    const match = adapter.match(req)!;
    const first = await gateway.handle(req, adapter, match, userId);
    expect(first.round?.terminal).toBe(true);
    expect(first.duplicate).toBe(false);
    expect(first.balanceAfter).toBe(500_000 - 20 + 28);
    expect(first.progression).not.toBeNull();

    // Exact replay: same provider round → duplicate, no double post, no XP.
    const replay = await gateway.handle(req, adapter, match, userId);
    expect(replay.duplicate).toBe(true);
    expect(replay.progression).toBeNull();
    expect(await stores.ledger.balance(userId)).toBe(500_000 - 20 + 28);
    expect((await engine.get(userId)).rounds).toBe(1);
  });

  test("gateway: identical plinko plays settle as separate rounds", async () => {
    const adapter = createBgamingAdapter();
    const stores = createMemoryStores();
    const userId = "u-bg-settle-2";
    stores.ledger.set(userId, 500_000);
    const queue = [loadPair("plinko-win").res, loadPair("plinko-loss").res];
    const gateway = new Gateway({
      ledger: stores.ledger,
      roundLog: stores.roundLog,
      engine: createEngine(createMemoryProgressionStore()),
      hub: createNullHub(),
      transportOverride: async (_up: UpstreamRequest) => queue.shift()!,
    });
    const { req } = loadPair("plinko-win");
    const match = adapter.match(req)!;
    const first = await gateway.handle(req, adapter, match, userId);
    const second = await gateway.handle(req, adapter, match, userId);
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(false);
    expect(first.round?.roundId).not.toBe(second.round?.roundId);
    expect(await stores.ledger.balance(userId)).toBe(500_000 - 100 + 110 - 100 + 50);
  });

  test("gateway precheck blocks the upstream call when the wallet is short", async () => {
    const adapter = createBgamingAdapter();
    const stores = createMemoryStores();
    const userId = "u-bg-settle-3";
    stores.ledger.set(userId, 50);
    let calls = 0;
    const gateway = new Gateway({
      ledger: stores.ledger,
      roundLog: stores.roundLog,
      engine: createEngine(createMemoryProgressionStore()),
      hub: createNullHub(),
      transportOverride: async (_up: UpstreamRequest) => {
        calls++;
        return loadPair("plinko-win").res;
      },
    });
    const { req } = loadPair("plinko-win");
    const result = await gateway.handle(req, adapter, adapter.match(req)!, userId);
    expect(calls).toBe(0);
    expect(result.status).toBe(422);
    expect(await stores.ledger.balance(userId)).toBe(50);
  });
});
