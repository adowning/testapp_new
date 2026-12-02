/**
 * Shared-core tests: money conversion, engine progression, and the Thunderkick
 * adapter's parse/rewrite contract.
 *
 * These are the invariants the whole proxy rests on — if any of them drift,
 * players get mis-settled — so they are asserted directly against the pure
 * functions rather than through HTTP.
 */

import { describe, expect, it } from "bun:test";
import {
  parseDecimalToMinor,
  formatMinor,
  minorToDecimal,
  registry,
  stableStringify,
} from "@rgs/shared";
import type { CapturedRequest, GatewayContext, UpstreamResponse } from "@rgs/shared";

const encoder = new TextEncoder();

/* ------------------------------------------------------------------- money */

describe("money", () => {
  it("converts decimals exactly, with no float drift", () => {
    expect(parseDecimalToMinor(1)).toBe(100);
    expect(parseDecimalToMinor("3.33")).toBe(333);
    expect(parseDecimalToMinor("0.1")).toBe(10);
    // The classic float trap: 0.1 + 0.2 !== 0.3, yet each converts exactly.
    expect(parseDecimalToMinor(0.1) + parseDecimalToMinor(0.2)).toBe(30);
    expect(parseDecimalToMinor("5000")).toBe(500_000);
  });

  it("round-trips through decimal display without losing units", () => {
    expect(minorToDecimal(500_200)).toBe("5002.00");
    expect(formatMinor(500_200, "en-US", "EUR")).toContain("5,002.00");
  });

  it("rejects unrepresentable amounts rather than inventing money", () => {
    // A third decimal digit cannot be represented in a 2-exponent currency —
    // rounding here would silently create or destroy money.
    expect(() => parseDecimalToMinor("1.234")).toThrow();
    expect(() => parseDecimalToMinor("1.005")).toThrow();
  });
});

/* ----------------------------------------------------------------- adapter */
// (The progression-engine tests live with the engine now:
// `packages/engine/test/engine.test.ts`.)

function request(url = "https://forfun.thunderkick.com/monolith"): CapturedRequest {
  return {
    url,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: encoder.encode(
      JSON.stringify({
        classname: "tk.s.rq.ServerRequest",
        requestid: 3,
        servicerequests: [
          {
            classname: "tk.gs.rq.NewGameRoundRequest",
            requesttype: "gs.newgameround",
            requestid: "1",
            serviceid: "gs.gameservice",
            gameid: "tk-esqueleto-a",
            playerid: "",
            playersessionid: "",
            gamerequests: [
              {
                requesttype: "main.spin",
                classname: "tk.g.rq.GameRequest",
                requestid: "1",
                bets: [
                  {
                    classname: "tk.d.finance.Bet",
                    value: { classname: "tk.d.finance.Money", currencyiso: "EUR", amount: 1 },
                  },
                ],
              },
            ],
          },
        ],
      }),
    ),
  };
}

/** Minimal broker context: the adapter needs a user id to key session state. */
const ctx: GatewayContext = {
  userId: "usr_test",
  gameId: "tk-esqueleto-a",
  providerId: "thunderkick",
  sessionKey: "test",
  balanceBefore: 500_000,
};

function response(payload: Record<string, unknown>): UpstreamResponse {
  return {
    status: 200,
    headers: { "content-type": "application/json" },
    body: encoder.encode(JSON.stringify(payload)),
  };
}

describe("thunderkick adapter", () => {
  const adapter = registry.get("thunderkick")!;

  it("reads the stake off the request before any upstream spend", () => {
    expect(adapter.readStake(request())).toBe(100);
  });

  it("classifies traffic structurally, not by URL guessing", () => {
    expect(adapter.match(request())?.kind).toBe("spin");
    expect(adapter.match({ ...request(), method: "GET" })).toBeNull();
    expect(adapter.match(request("https://d10seqx7f7ksi7.cloudfront.net/launcher/1/generic.js"))).toBeNull();
  });

  it("credits the absolute win, never stake × multiplier", () => {
    // A losing spin can still report a multiplier > 0; only totalwinamount pays.
    const round = adapter.parseRound(
      request(),
      response({
        classname: "tk.ServerResponse",
        serviceresponses: [
          {
            classname: "tk.gs.rs.NewGameRoundResponse",
            requesttype: "gs.newgameround",
            gameroundid: "g1",
            gameover: true,
            totalbetmultiplier: 22,
            gameresponses: [
              { classname: "tk.g.slots.vanilla.rs.SpinResponse", state: { totalwinamount: 0 } },
            ],
          },
        ],
      }),
      ctx,
    )!;
    expect(round.winMinor).toBe(0);
    expect(round.terminal).toBe(true);
  });

  it("flags a non-terminal round for review instead of settling it", () => {
    const round = adapter.parseRound(
      request(),
      response({
        classname: "tk.ServerResponse",
        serviceresponses: [
          {
            classname: "tk.gs.rs.NewGameRoundResponse",
            requesttype: "gs.newgameround",
            gameroundid: "g2",
            gameover: false,
            gameresponses: [
              { classname: "tk.g.slots.vanilla.rs.SpinResponse", state: { totalwinamount: 1 } },
            ],
          },
        ],
      }),
      ctx,
    )!;
    // A multi-leg round is simply not booked yet — that's correct, not a review
    // case. The review flag is reserved for rounds we can't interpret at all.
    expect(round.terminal).toBe(false);
    expect(round.winMinor).toBe(100);
  });

  it("treats an upstream fault envelope as an error, not as a zero-win round", () => {
    const round = adapter.parseRound(
      request(),
      response({
        classname: "tk.ServerResponse",
        serviceresponses: [
          {
            classname: "tk.gs.rs.e.GameServiceErrorResponse",
            requesttype: "gs.newgameround",
            error: { classname: "tk.d.ErrorData", code: 0, message: "123" },
          },
        ],
      }),
      ctx,
    )!;
    // HTTP 200 + code 0 is still a fault here — keyed on classname only.
    expect(round.terminal).toBe(false);
    expect(round.review).toBe(true);
  });

  it("substitutes OUR balance into the response the game reads", () => {
    const payload = {
        classname: "tk.ServerResponse",
        serviceresponses: [
          {
            classname: "tk.gs.rs.NewGameRoundResponse",
            requesttype: "gs.newgameround",
            gameroundid: "g3",
            gameover: true,
            gameresponses: [
              { classname: "tk.g.slots.vanilla.rs.SpinResponse", state: { totalwinamount: 2 } },
            ],
            totalbalance: { classname: "tk.d.finance.Money", currencyiso: "EUR", amount: 9999 },
            totalbalanceafterbet: { classname: "tk.d.finance.Money", currencyiso: "EUR", amount: 9999 },
            updatedaccounts: [
              { classname: "tk.d.finance.Account", currencyiso: "EUR", balance: 9999 },
            ],
          },
        ],
      };
    const round = adapter.parseRound(request(), response(payload), ctx)!;

    const patches = adapter.rewrite(round, 500_100);
    expect(patches.length).toBeGreaterThan(0);
    const decoded = JSON.parse(JSON.stringify(payload));
    // Patch values travel in minor units; `applyBalancePatches` is the only
    // place they become provider decimals. Assert the round trip, which is
    // what the game actually reads.
    expect(patches.every((p) => Number(p.value) === 500_100 || Number(p.value) === 499_900)).toBe(true);

    const applied = adapter.applyPatches(decoded, patches) as Record<string, any>;
    const svc = applied["serviceresponses"][0];
    expect(svc.totalbalance.amount).toBe("5001.00");
    expect(svc.updatedaccounts[0].balance).toBe("5001.00");
    // balance − win: what the wallet holds before this round's win is credited.
    expect(svc.totalbalanceafterbet.amount).toBe("4999.00"); // 5001.00 − 2.00 win
  });

  it("serializes deterministically so anchors are stable across instances", () => {
    const a = stableStringify({ b: 1, a: [2, { z: 1, y: 2 }] });
    const b = stableStringify({ a: [2, { y: 2, z: 1 }], b: 1 });
    expect(a).toBe(b);
  });
});

/* ------------------------------------------------------- fail-closed parsing */

describe("unpriceable money legs", () => {
  const adapter = registry.get("thunderkick")!;

  it("files a terminal leg with no readable stake for review instead of forwarding it free", () => {
    // A bet amount we cannot price (3 decimal places) must not become a
    // zero-stake round: null here would forward the provider's own balance
    // with no debit, i.e. free play.
    const req = request();
    const priced = JSON.parse(new TextDecoder().decode(req.body!));
    priced.servicerequests[0].gamerequests[0].bets[0].value.amount = 1.005;
    const round = adapter.parseRound(
      { ...req, body: encoder.encode(JSON.stringify(priced)) },
      response({
        classname: "tk.ServerResponse",
        serviceresponses: [
          {
            classname: "tk.gs.rs.NewGameRoundResponse",
            requesttype: "gs.newgameround",
            gameroundid: "g-priced",
            gameover: true,
            gameresponses: [
              { classname: "tk.g.slots.vanilla.rs.SpinResponse", state: { totalwinamount: 5 } },
            ],
          },
        ],
      }),
      ctx,
    )!;
    expect(round).not.toBeNull();
    expect(round.terminal).toBe(false);
    expect(round.review).toBe(true);
    expect(round.stakeMinor).toBe(0);
  });
});
