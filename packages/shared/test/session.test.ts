/**
 * Session binding, end to end against the real shape.
 *
 * Why these assertions exist rather than a happy-path unit test: every
 * post-bootstrap leg looked "correct" for a long time while silently faulting,
 * because Thunderkick answers HTTP 200 with a `GameServiceErrorResponse`. If a
 * required field stops being injected, the failure is invisible until a human
 * reads a response body — so we assert the injected body instead.
 *
 * The list itself is empirical: remove-one-field probes against the demo
 * backend showed a round leg faults without `accountid`, `accounttype`,
 * `currencyiso`, `clienttype`, `gameid`, `gamesessionid`, `playerid`,
 * `playersessionid` or `gamerequests`. Everything else is optional.
 */

import { describe, expect, it } from "bun:test";
import { registry } from "@rgs/shared";
import type { CapturedRequest, GatewayContext, UpstreamResponse } from "@rgs/shared";

const encoder = new TextEncoder();
const adapter = registry.get("thunderkick")!;

const ctx: GatewayContext = {
  userId: "usr_live",
  gameId: "tk-esqueleto-a",
  providerId: "thunderkick",
  sessionKey: "live",
  balanceBefore: 500_000,
};

const BOOTSTRAP = {
  classname: "tk.ServerResponse",
  requestid: "0",
  serviceresponses: [
    {
      classname: "tk.gs.rs.GetFreeGameSessionResponse",
      requesttype: "gs.getfreesession",
      serviceid: "gameservice",
      playersessionid: "FPS-1",
      playerid: "FPI-1",
      freeplayaccount: {
        classname: "tk.d.finance.Account",
        id: "FPA-1",
        type: "FREE",
        balance: 5000,
        currencyiso: "EUR",
      },
      newsession: {
        classname: "tk.d.session.NewGameSession",
        gamesessionid: "FGS-1",
        gameid: "tk-esqueleto-a",
      },
    },
  ],
};

function req(url = "http://localhost:3000/tk/monolith", body: unknown = SPIN_BODY()): CapturedRequest {
  return {
    url,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: encoder.encode(JSON.stringify(body)),
  };
}

const BOOTSTRAP_BODY = {
  classname: "tk.s.rq.ServerRequest",
  operatorid: 2,
  requestid: 0,
  servicerequests: [
    {
      classname: "tk.gs.rq.GetFreeGameSessionRequest",
      requesttype: "gs.getfreesession",
      serviceid: "gameservice",
      requestid: "1",
      operatorid: 2,
      gameid: "tk-esqueleto-a",
      gameinstanceid: "",
      clienttype: 3,
      clientversion: "2.49.6",
      freeaccountsetup: { currencyiso: "EUR", amount: 5000, classname: "tk.d.finance.AccountSetup" },
    },
  ],
};

const SPIN_BODY = () => ({
  classname: "tk.s.rq.ServerRequest",
  operatorid: 2,
  requestid: 0,
  serviceresponses: undefined,
  servicerequests: [
    {
      // Note `gs.gameservice`: the game's own bootstrap uses it, and round legs
      // are rejected with it. The adapter must normalize it away.
      classname: "tk.gs.rq.NewGameRoundRequest",
      requesttype: "gs.newgameround",
      requestid: "1",
      serviceid: "gs.gameservice",
      operatorid: 2,
      gameid: "tk-esqueleto-a",
      currencyiso: "EUR",
      gamerequests: [
        {
          requesttype: "main.spin",
          classname: "tk.g.slots.vanilla.rq.SpinRequest",
          bets: [
            {
              classname: "tk.d.finance.Bet",
              id: "ante",
              value: { classname: "tk.d.finance.Money", currencyiso: "EUR", amount: 1 },
            },
          ],
        },
      ],
    },
  ],
});

async function upstreamBody(r: CapturedRequest): Promise<Record<string, any>> {
  const up = await adapter.upstream(r, ctx);
  return JSON.parse(new TextDecoder().decode(up.body!));
}

async function learnThenSend(): Promise<Record<string, any>> {
  adapter.parseRound(
    req("http://localhost:3000/tk/monolith", BOOTSTRAP_BODY),
    { status: 200, headers: {}, body: encoder.encode(JSON.stringify(BOOTSTRAP)) } as UpstreamResponse,
    ctx,
  );
  return upstreamBody(req());
}

describe("thunderkick session binding", () => {
  it("requires no binding until a bootstrap has been brokered", async () => {
    const before = JSON.parse(new TextDecoder().decode(req().body!));
    // Fresh adapter instance per module: assert we don't invent session ids.
    const sent = await upstreamBody(req());
    expect(sent.servicerequests[0].serviceid).toBe("gameservice");
    expect(sent.servicerequests[0].accountid).toBeUndefined();
    expect(sent).not.toEqual(before);
  });

  it("injects every field the demo backend demands on a round leg", async () => {
    const sent = await learnThenSend();
    const first = sent.servicerequests[0];
    expect(first.accountid).toBe("FPA-1");
    expect(first.accounttype).toBe("FREE");
    expect(first.gamesessionid).toBe("FGS-1");
    expect(first.playerid).toBe("FPI-1");
    expect(first.playersessionid).toBe("FPS-1");
    expect(first.clientversion).toBe("2.49.6");
    expect(first.currencyiso).toBe("EUR");
    expect(first.clienttype).toBe(3);
    expect(first.distributionchannel).toBeTruthy();
    expect(first.gameinstanceid).toStartWith("tk-esqueleto-a-");
    // Round legs fault on the gs.-prefixed id even though bootstrap accepts it.
    expect(first.serviceid).toBe("gameservice");
  });

  it("re-aims an ingress-mirror URL at the canonical provider host", async () => {
    const up = await adapter.upstream(req(), ctx);
    expect(up.url).toBe("https://forfun.thunderkick.com/monolith");
  });

  it("leaves a leg that already carries the ids untouched apart from serviceid", async () => {
    const complete = SPIN_BODY();
    (complete.servicerequests[0] as Record<string, unknown>)["accountid"] = "FPA-2";
    (complete.servicerequests[0] as Record<string, unknown>)["playerid"] = "FPI-2";
    (complete.servicerequests[0] as Record<string, unknown>)["gamesessionid"] = "FGS-2";
    (complete.servicerequests[0] as Record<string, unknown>)["playersessionid"] = "FPS-2";
    (complete.servicerequests[0] as Record<string, unknown>)["accounttype"] = "FREE";
    (complete.servicerequests[0] as Record<string, unknown>)["clientversion"] = "9.9.9";
    const sent = await upstreamBody(req("http://localhost:3000/tk/monolith", complete));
    const first = sent.servicerequests[0];
    // Learned values must never overwrite what the caller actually sent.
    expect(first.accountid).toBe("FPA-2");
    expect(first.playerid).toBe("FPI-2");
    expect(first.clientversion).toBe("9.9.9");
  });

  it("does not bind non-round legs", async () => {
    const config = {
      classname: "tk.s.rq.ServerRequest",
      operatorid: 2,
      servicerequests: [
        {
          classname: "tk.gs.rq.GetConfigRequest",
          requesttype: "gs.getconfig",
          serviceid: "gs.gameservice",
          gameid: "tk-esqueleto-a",
        },
      ],
    };
    const sent = await upstreamBody(req("http://localhost:3000/tk/monolith", config));
    expect(sent.servicerequests[0].accountid).toBeUndefined();
    // Even here gs.gameservice is what the game sends and the backend accepts —
    // leave it alone rather than "correcting" it into a fault.
    expect(sent.servicerequests[0].serviceid).toBe("gs.gameservice");
  });
});
