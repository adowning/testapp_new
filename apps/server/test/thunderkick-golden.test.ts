/**
 * Thunderkick golden replay: request/response pairs harvested untruncated
 * from live Playwright captures. Provenance:
 * vanilla-loss + vanilla-chain/* <- thunderkick_Esqueleto_Explosivo.jsonl,
 * pink-win/pink-loss <- thunderkick_Pink_Elephants_2.jsonl,
 * error <- DIRECT_TK_stake.jsonl (over-stake probe; paired with the
 * vanilla-loss request since the probe logged responses only).
 * Demo session tokens (FPI/FPS/FGS-*) are long-expired free-play ids.
 *
 * These fixtures are the multi-leg spec: the vanilla chain (opener →
 * continues → terminal) is exactly the shape the gateway must settle once.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createMemoryProgressionStore } from "@rgs/engine";
import {
  createThunderkickAdapter,
  type CapturedRequest,
  type GatewayContext,
  type NormalizedRound,
  type ProviderAdapter,
  type UpstreamRequest,
  type UpstreamResponse,
} from "@rgs/shared";
import { AuthService } from "../src/auth";
import { createEngine } from "../src/engineAdapter";
import { Gateway } from "../src/gateway";
import { createNullHub, type Hub } from "../src/hub";
import { createMemoryStores, DEMO_START_BALANCE, DEMO_USER_ID } from "../src/store";

const FIX = join(import.meta.dir, "fixtures", "thunderkick");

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

const ctx: GatewayContext = {
  userId: DEMO_USER_ID,
  gameId: "tk-esqueleto-a",
  providerId: "thunderkick",
  sessionKey: "golden",
  balanceBefore: DEMO_START_BALANCE,
};

describe("thunderkick goldens (harvested)", () => {
  test("vanilla loss: terminal, stake 100, win 0", () => {
    const adapter = createThunderkickAdapter();
    const { req, res } = loadPair("vanilla-loss");
    expect(adapter.match(req)?.kind).toBe("spin");
    const parsed = adapter.parseRound(req, res, ctx) as NormalizedRound;
    expect(parsed.terminal).toBe(true);
    expect(parsed.stakeMinor).toBe(100);
    expect(parsed.winMinor).toBe(0);
    expect(parsed.currency).toBe("EUR");
    expect(parsed.roundId).toBe(decode(res).serviceresponses[0].gameroundid);
  });

  test("chain: opener + 3 continues read cumulative wins, terminal books -100 +290", () => {
    const adapter: ProviderAdapter = createThunderkickAdapter();
    const op = loadPair("vanilla-chain/opener");
    const opener = adapter.parseRound(op.req, op.res, ctx) as NormalizedRound;
    expect(opener.terminal).toBe(false);
    expect(opener.stakeMinor).toBe(100);
    expect(opener.winMinor).toBe(90);

    // Continue requests carry the chain gameroundid and no stake.
    const c1p = loadPair("vanilla-chain/continue-1");
    const c1 = adapter.parseRound(c1p.req, c1p.res, ctx) as NormalizedRound;
    expect(c1.terminal).toBe(false);
    expect(c1.stakeMinor).toBe(0);
    expect(c1.winMinor).toBe(170);

    const c2p = loadPair("vanilla-chain/continue-2");
    const c2 = adapter.parseRound(c2p.req, c2p.res, ctx) as NormalizedRound;
    expect(c2.winMinor).toBe(290);

    const { req: tReq, res: tRes } = loadPair("vanilla-chain/terminal");
    // Terminal continue responses carry NO gameroundid: roundId must fall
    // back to the request leg.
    expect(decode(tRes).serviceresponses[0].gameroundid).toBeUndefined();
    const terminal = adapter.parseRound(tReq, tRes, ctx) as NormalizedRound;
    expect(terminal.terminal).toBe(true);
    expect(terminal.stakeMinor).toBe(100);
    expect(terminal.winMinor).toBe(290);
    expect(terminal.roundId).toBe(
      JSON.parse(new TextDecoder().decode(tReq.body!)).servicerequests[0].gameroundid,
    );
  });

  test("chain through the gateway books exactly once, net +190, replay dedupes", async () => {
    const adapter = createThunderkickAdapter();
    const legs = ["opener", "continue-1", "continue-2", "continue-3", "terminal"].map((n) =>
      loadPair(`vanilla-chain/${n}`),
    );
    const queue = legs.map((l) => l.res);
    const stores = createMemoryStores();
    const auth = new AuthService(stores.authStore, stores.passwords, stores.ledger);
    const user = (await auth.byId(DEMO_USER_ID))!;
    const gateway = new Gateway({
      ledger: stores.ledger,
      roundLog: stores.roundLog,
      engine: createEngine(createMemoryProgressionStore()),
      hub: createNullHub(),
      transportOverride: async (_req: UpstreamRequest) => queue.shift()!,
    });

    let terminals = 0;
    for (const leg of legs) {
      const match = adapter.match(leg.req)!;
      const out = await gateway.handle(leg.req, adapter, match, user.id);
      if (out.round?.terminal) terminals++;
    }
    expect(terminals).toBe(1);
    expect(await stores.ledger.entries()).toBe(1);
    expect(await stores.ledger.balance(DEMO_USER_ID)).toBe(DEMO_START_BALANCE - 100 + 290);

    // Replay the terminal leg: same round, no second move.
    const last = legs[legs.length - 1]!;
    queue.push(last.res);
    const match = adapter.match(last.req)!;
    const again = await gateway.handle(last.req, adapter, match, user.id);
    expect(again.duplicate).toBe(true);
    expect(await stores.ledger.entries()).toBe(1);
    expect(await stores.ledger.balance(DEMO_USER_ID)).toBe(DEMO_START_BALANCE - 100 + 290);
  });

  test("chain through the gateway holds the stake at the opener, settles at the terminal", async () => {
    const adapter = createThunderkickAdapter();
    const legs = ["opener", "continue-1", "continue-2", "continue-3", "terminal"].map((n) =>
      loadPair(`vanilla-chain/${n}`),
    );
    const queue = legs.map((l) => l.res);
    const stores = createMemoryStores();
    const auth = new AuthService(stores.authStore, stores.passwords, stores.ledger);
    const user = (await auth.byId(DEMO_USER_ID))!;
    const holds: { stakeMinor: number; roundId: string }[] = [];
    const balances: { balance: number; winMinor?: number; stakeMinor?: number }[] = [];
    const hub: Hub = {
      broadcastBalance: (_userId, balance, details) => {
        balances.push({ balance, winMinor: details?.winMinor, stakeMinor: details?.stakeMinor });
      },
      broadcastStakeHold: (_userId, payload) => {
        holds.push({ ...payload });
      },
      broadcastProgression: () => undefined,
    };
    const gateway = new Gateway({
      ledger: stores.ledger,
      roundLog: stores.roundLog,
      engine: createEngine(createMemoryProgressionStore()),
      hub,
      transportOverride: async (_req: UpstreamRequest) => queue.shift()!,
    });

    const rounds: (NormalizedRound | null | undefined)[] = [];
    for (const leg of legs) {
      const match = adapter.match(leg.req)!;
      const out = await gateway.handle(leg.req, adapter, match, user.id);
      rounds.push(out.round);
    }
    // One hold from the opener (stake known, nothing settled); the stake-free
    // continuations stay silent; the terminal settles with the win details.
    expect(holds.length).toBe(1);
    expect(holds[0]?.stakeMinor).toBe(100);
    expect(holds[0]?.roundId).toBe(rounds[rounds.length - 1]?.roundId);
    expect(balances.length).toBe(1);
    expect(balances[0]).toEqual({
      balance: DEMO_START_BALANCE - 100 + 290,
      winMinor: 290,
      stakeMinor: 100,
    });
    // The error envelope (review, settles nothing) must not hold either.
    const err = loadPair("error");
    queue.push(err.res);
    await gateway.handle(err.req, adapter, adapter.match(err.req)!, user.id);
    expect(holds.length).toBe(1);
    expect(balances.length).toBe(1);
  });

  test("terminal continuation response gains afterbet mirrors (instant in-game deduction)", async () => {
    const adapter = createThunderkickAdapter();
    const legs = ["opener", "continue-1", "continue-2", "continue-3", "terminal"].map((n) =>
      loadPair(`vanilla-chain/${n}`),
    );
    const queue = legs.map((l) => l.res);
    const stores = createMemoryStores();
    const auth = new AuthService(stores.authStore, stores.passwords, stores.ledger);
    const user = (await auth.byId(DEMO_USER_ID))!;
    const gateway = new Gateway({
      ledger: stores.ledger,
      roundLog: stores.roundLog,
      engine: createEngine(createMemoryProgressionStore()),
      hub: createNullHub(),
      transportOverride: async (_req: UpstreamRequest) => queue.shift()!,
    });

    let terminalBody: any = null;
    for (const leg of legs) {
      const match = adapter.match(leg.req)!;
      const out = await gateway.handle(leg.req, adapter, match, user.id);
      if (out.round?.terminal) {
        terminalBody = JSON.parse(new TextDecoder().decode(out.body));
      }
    }
    // Upstream omits every afterbet mirror on terminal continuations; the
    // gateway invents them from the settled integers so the game meter can
    // deduct the stake at response and count the win at animation end.
    const svc = terminalBody.serviceresponses[0];
    expect(svc.totalbalance.amount).toBe(5001.9);
    expect(typeof svc.totalbalance.amount).toBe("number");
    expect(svc.totalbalanceafterbet).toEqual({ amount: 4999, currency: "EUR" });
    expect(svc.updatedaccounts[0].balance).toBe(5001.9);
    expect(svc.updatedaccountsafterbet[0].balance).toBe(4999);
    expect(typeof svc.updatedaccountsafterbet[0].balance).toBe("number");
    // Payout and identity data pass through untouched.
    const upstreamSvc = decode(legs[legs.length - 1]!.res).serviceresponses[0];
    expect(svc.replayid).toBe(upstreamSvc.replayid);
    expect(svc.gameresponses).toEqual(upstreamSvc.gameresponses);
  });

  test("pink win/loss: data.bet stake, sue.twa win, no gameresponse classname", () => {
    const adapter = createThunderkickAdapter();
    const lossPair = loadPair("pink-loss");
    expect(decode(lossPair.res).serviceresponses[0].gameresponses[0].classname).toBeUndefined();
    const loss = adapter.parseRound(lossPair.req, lossPair.res, ctx) as NormalizedRound;
    expect(loss.terminal).toBe(true);
    expect(loss.stakeMinor).toBe(100);
    expect(loss.winMinor).toBe(0);
    expect(loss.refs[0]?.path).toBe("servicerequests[0].gamerequests[0].data.bet.value.amount");

    const winPair = loadPair("pink-win");
    const win = adapter.parseRound(winPair.req, winPair.res, ctx) as NormalizedRound;
    expect(win.terminal).toBe(true);
    expect(win.stakeMinor).toBe(100);
    expect(win.winMinor).toBe(90);
    expect(win.refs[1]?.path).toBe("serviceresponses[0].gameresponses[0].data.srd.sue.twa");
  });

  test("provider error envelope: non-terminal review trail, wallet untouched", async () => {
    const adapter = createThunderkickAdapter();
    const { req, res } = loadPair("error");
    expect(adapter.match(req)?.kind).toBe("spin");
    const parsed = adapter.parseRound(req, res, ctx) as NormalizedRound;
    expect(parsed.terminal).toBe(false);
    expect(parsed.review).toBe(true);
    expect(parsed.stakeMinor).toBe(100);
    expect(parsed.winMinor).toBe(0);
    expect(parsed.refs.some((r) => r.path === "upstream.error")).toBe(true);

    const stores = createMemoryStores();
    const auth = new AuthService(stores.authStore, stores.passwords, stores.ledger);
    const user = (await auth.byId(DEMO_USER_ID))!;
    const gateway = new Gateway({
      ledger: stores.ledger,
      roundLog: stores.roundLog,
      engine: createEngine(createMemoryProgressionStore()),
      hub: createNullHub(),
      transportOverride: async () => res,
    });
    const match = adapter.match(req)!;
    const out = await gateway.handle(req, adapter, match, user.id);
    expect(out.round?.terminal).toBe(false);
    expect(await stores.ledger.entries()).toBe(0);
    expect(await stores.ledger.balance(DEMO_USER_ID)).toBe(DEMO_START_BALANCE);
  });

  test("echo contradiction fails closed; missing echo still books", () => {
    const adapter = createThunderkickAdapter();
    const { req, res } = loadPair("vanilla-loss");

    const tampered = decode(res);
    tampered.serviceresponses[0].gameresponses[0].state.bets[0].value.amount = 2;
    const conflicted = adapter.parseRound(req, {
      ...res, body: new TextEncoder().encode(JSON.stringify(tampered)),
    }, ctx) as NormalizedRound;
    expect(conflicted.terminal).toBe(false);
    expect(conflicted.review).toBe(true);
    expect(conflicted.winMinor).toBe(0);
    expect(conflicted.refs.some((r) => r.path === "stake.echo-mismatch")).toBe(true);

    const stripped = decode(res);
    delete stripped.serviceresponses[0].gameresponses[0].state.bets;
    const noEcho = adapter.parseRound(req, {
      ...res, body: new TextEncoder().encode(JSON.stringify(stripped)),
    }, ctx) as NormalizedRound;
    expect(noEcho.terminal).toBe(true);
    expect(noEcho.stakeMinor).toBe(100);
  });
});
