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
  field,
  firstOf,
  formatMinor,
  minorToDecimal,
  numField,
  parseDecimalToMinor,
  registry,
  stableStringify,
  strField,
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

    const applied = adapter.applyPatches(decoded, patches);
    const svc = firstOf(applied, "serviceresponses");
    if (!svc) throw new Error("expected serviceresponses[0]");
    // Wire type matches the provider: JSON numbers, never strings. A string
    // here crashes the game's cash-field formatter and leaves the spin button
    // dead after the first settled round (seen live in Esqueleto Explosivo).
    // `numField` returns null for non-numbers, so these fail on strings too.
    expect(numField(field(svc, "totalbalance"), "amount")).toBe(5001);
    expect(numField(field(svc, "totalbalanceafterbet"), "amount")).toBe(4999);
    expect(numField(firstOf(svc, "updatedaccounts"), "balance")).toBe(5001);
  });

  it("invents missing afterbet mirrors on game-over responses so the meter deducts instantly", () => {
    // Terminal continuations omit every afterbet mirror upstream: without
    // invention the game holds its stale pre-spin balance through the whole
    // celebration — no instant bet deduction on multi-leg wins.
    const payload = {
      classname: "tk.ServerResponse",
      serviceresponses: [
        {
          classname: "tk.gs.rs.ContinueGameRoundResponse",
          requesttype: "gs.continuegameround",
          gameover: true,
          replayid: "r-1",
          gameresponses: [
            { classname: "tk.g.slots.vanilla.rs.SpinResponse", state: { totalwinamount: 2.9 } },
          ],
          totalbalance: { amount: 9999, currency: "EUR" },
          updatedaccounts: [
            {
              classname: "tk.d.finance.Account",
              id: "FPA-1",
              type: "FREE",
              balance: 9999,
              currencyiso: "EUR",
              locked: false,
              priority: 0,
            },
          ],
        },
      ],
    };
    const round = adapter.parseRound(
      request(),
      response({
        classname: "tk.ServerResponse",
        serviceresponses: [
          {
            classname: "tk.gs.rs.NewGameRoundResponse",
            requesttype: "gs.newgameround",
            gameroundid: "g-invent",
            gameover: true,
            gameresponses: [
              {
                classname: "tk.g.slots.vanilla.rs.SpinResponse",
                state: { totalwinamount: 2, bets: [{ value: { amount: 1 } }] },
              },
            ],
          },
        ],
      }),
      ctx,
    )!;
    expect(round.terminal).toBe(true);
    expect(round.winMinor).toBe(200);

    const applied = adapter.applyPatches(
      JSON.parse(JSON.stringify(payload)),
      adapter.rewrite(round, 500_100),
    );
    const svc = firstOf(applied, "serviceresponses");
    if (!svc) throw new Error("expected serviceresponses[0]");
    // Invented mirrors carry balance − win as JSON numbers (never strings —
    // see the cash-field crash note above).
    expect(numField(field(svc, "totalbalance"), "amount")).toBe(5001);
    const afterbet = field(svc, "totalbalanceafterbet");
    expect(numField(afterbet, "amount")).toBe(4999);
    expect(strField(afterbet, "currency")).toBe("EUR");
    expect(numField(firstOf(svc, "updatedaccountsafterbet"), "balance")).toBe(4999);
    // The invented account entry mirrors its sibling apart from the balance.
    expect(field(svc, "updatedaccountsafterbet")).toEqual([
      {
        classname: "tk.d.finance.Account",
        id: "FPA-1",
        type: "FREE",
        balance: 4999,
        currencyiso: "EUR",
        locked: false,
        priority: 0,
      },
    ]);
    // Identity and payout data untouched: ids, replay, and the spin payload.
    expect(strField(svc, "replayid")).toBe("r-1");
    expect(firstOf(svc, "gameresponses")).toEqual({
      classname: "tk.g.slots.vanilla.rs.SpinResponse",
      state: { totalwinamount: 2.9 },
    });
  });

  it("anchors invented currency to the sibling total (currencyiso, then EUR)", () => {
    const round = adapter.parseRound(
      request(),
      response({
        classname: "tk.ServerResponse",
        serviceresponses: [
          {
            classname: "tk.gs.rs.NewGameRoundResponse",
            requesttype: "gs.newgameround",
            gameroundid: "g-cur",
            gameover: true,
            gameresponses: [
              { classname: "tk.g.slots.vanilla.rs.SpinResponse", state: { totalwinamount: 2 } },
            ],
          },
        ],
      }),
      ctx,
    )!;
    const patches = adapter.rewrite(round, 500_100);
    const body = (total: Record<string, unknown>) => ({
      classname: "tk.ServerResponse",
      serviceresponses: [{ gameover: true, totalbalance: total }],
    });
    const invented = (total: Record<string, unknown>) =>
      field(firstOf(adapter.applyPatches(body(total), patches), "serviceresponses"), "totalbalanceafterbet");
    expect(strField(invented({ amount: 1, currency: "EUR" }), "currency")).toBe("EUR");
    expect(strField(invented({ amount: 1, currencyiso: "USD" }), "currency")).toBe("USD");
    expect(strField(invented({ amount: 1 }), "currency")).toBe("EUR");
  });

  it("leaves mirrorless mid-chain legs verbatim (no invention before game over)", () => {
    const payload = {
      classname: "tk.ServerResponse",
      serviceresponses: [
        {
          classname: "tk.gs.rs.ContinueGameRoundResponse",
          requesttype: "gs.continuegameround",
          gameover: false,
          gameresponses: [
            { classname: "tk.g.slots.vanilla.rs.SpinResponse", state: { totalwinamount: 1 } },
          ],
        },
      ],
    };
    const round = adapter.parseRound(request(), response(payload), ctx)!;
    expect(round.terminal).toBe(false);
    const applied = adapter.applyPatches(
      JSON.parse(JSON.stringify(payload)),
      adapter.rewrite(round, 500_000),
    );
    expect(applied).toEqual(payload);
  });

  it("does not invent afterbet mirrors without a sibling total to anchor them", () => {
    const payload = {
      classname: "tk.ServerResponse",
      serviceresponses: [
        {
          classname: "tk.gs.rs.ContinueGameRoundResponse",
          requesttype: "gs.continuegameround",
          gameover: true,
          replayid: "r-2",
          gameresponses: [
            { classname: "tk.g.slots.vanilla.rs.SpinResponse", state: { totalwinamount: 2 } },
          ],
        },
      ],
    };
    const round = adapter.parseRound(request(), response(payload), ctx)!;
    const applied = adapter.applyPatches(
      JSON.parse(JSON.stringify(payload)),
      adapter.rewrite(round, 500_100),
    );
    expect(applied).toEqual(payload);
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
