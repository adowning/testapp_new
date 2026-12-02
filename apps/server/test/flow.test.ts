/**
 * End-to-end settlement flow.
 *
 * Exercises the real chain — classify → local balance check → upstream →
 * parse → settle (ledger + engine) → rewrite → response — against the honest
 * shared core, with only the network stubbed.
 *
 * The properties that matter most are asserted explicitly:
 *   - we never spend upstream money the local wallet cannot cover
 *   - the same round settled twice moves the ledger exactly once
 *   - non-terminal rounds never post, but always leave a review trail
 */

import { describe, expect, it } from "bun:test";
import { createMemoryProgressionStore } from "@rgs/engine";
import { AuthService } from "../src/auth";
import { createEngine } from "../src/engineAdapter";
import { Gateway } from "../src/gateway";
import { createNullHub } from "../src/hub";
import { settleRound, type SettleDeps } from "../src/settle";
import { createMemoryStores } from "../src/store";
import { registry } from "@rgs/shared";
import type {
  CapturedRequest,
  GatewayContext,
  ProviderAdapter,
  UpstreamRequest,
  UpstreamResponse,
} from "@rgs/shared";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function deps(balanceMinor?: number): SettleDeps & { auth: AuthService } {
  const stores = createMemoryStores(balanceMinor);
  return {
    ledger: stores.ledger,
    roundLog: stores.roundLog,
    engine: createEngine(createMemoryProgressionStore()),
    auth: new AuthService(stores.authStore, stores.passwords, stores.ledger),
  };
}

const calls: string[] = [];

/** Minimal broker context: the adapter needs a user id to key session state. */
const ctx: GatewayContext = {
  userId: "usr_demo",
  gameId: "tk-esqueleto-a",
  providerId: "thunderkick",
  sessionKey: "test",
  balanceBefore: 500_000,
};

function adapter(): ProviderAdapter {
  return registry.get("thunderkick")!;
}

function request(url = "https://forfun.thunderkick.com/monolith"): CapturedRequest {
  const body = JSON.stringify({
    classname: "tk.s.rq.ServerRequest",
    operatorid: 2,
    requestid: 7,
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
  });
  return {
    url,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: encoder.encode(body),
  };
}

/** `win` is the provider's ABSOLUTE win in major units (3 → 3.00 EUR). */
function spinResponse(
  win: number,
  mutate?: (res: Record<string, any>) => void,
): UpstreamResponse {
  const parsed: Record<string, any> = {
    classname: "tk.ServerResponse",
    requestid: 7,
    serviceresponses: [
      {
        classname: "tk.gs.rs.NewGameRoundResponse",
        requesttype: "gs.newgameround",
        serviceid: "gs.gameservice",
        gameroundid: "r1",
        gameover: true,
        totalbetmultiplier: 1,
        totalwinamount: win,
        gameresponses: [
          {
            classname: "tk.g.slots.vanilla.rs.SpinResponse",
            state: { totalbetmultiplier: 1, totalwinamount: win },
          },
        ],
      },
    ],
  };
  mutate?.(parsed);
  return {
    status: 200,
    headers: { "content-type": "application/json" },
    body: encoder.encode(JSON.stringify(parsed)),
  };
}

async function handle(opts: {
  response?: UpstreamResponse;
  balanceMinor?: number;
  url?: string;
} = {}) {
  const base = deps(opts.balanceMinor);
  const gateway = new Gateway({
    ledger: base.ledger,
    roundLog: base.roundLog,
    engine: base.engine,
    hub: createNullHub(),
    transportOverride: async (req: UpstreamRequest) => {
      calls.push(req.url);
      return opts.response ?? spinResponse(0);
    },
  });
  const user = (await base.auth.byId("usr_demo"))!;

  const req = request(opts.url);
  const a = adapter();
  const match = a.match(req)!;
  const res = await gateway.handle(req, a, match, user.id);
  return { res, base, user };
}

describe("gateway settlement", () => {
  it("rejects before spending upstream when the local wallet can't cover the stake", async () => {
    calls.length = 0;
    const { res, base, user } = await handle({ balanceMinor: 50 });

    expect(calls.length).toBe(0); // the provider was never touched
    expect(await base.ledger.balance(user.id)).toBe(50); // nothing moved
    expect(res.status).toBe(200); // faults ride the provider's own envelope

    const fault = JSON.parse(decoder.decode(res.body));
    expect(fault.serviceresponses[0].classname).toBe("tk.gs.rs.e.GameServiceErrorResponse");
  });

  it("settles from the provider's absolute win and reports OUR balance back", async () => {
    const { res, base, user } = await handle({ response: spinResponse(3) });

    // stake 1.00 debited, the reported 3.00 win credited — never stake × multiplier.
    expect(await base.ledger.balance(user.id)).toBe(500_200);
    expect(res.headers["x-rgs-balance-minor"]).toBe("500200");

    const round = (await base.roundLog.forUser(user.id))[0];
    expect(round?.stakeMinor).toBe(100);
    expect(round?.winMinor).toBe(300);
    expect(round?.netMinor).toBe(200);
  });

  it("awards XP once for a round and never again on replay", async () => {
    const { base, user } = await handle({ response: spinResponse(0) });
    expect((await base.engine.get(user.id)).rounds).toBe(1);
    expect((await base.engine.get(user.id)).wageredMinor).toBe(100);

    // Same response twice: the ledger is idempotent on roundId.
    const round = adapter().parseRound(request(), spinResponse(0), ctx)!;
    await settleRound(user.id, round, base);

    expect((await base.engine.get(user.id)).rounds).toBe(1);
    // Only ONE debit AND one audit row despite two settlements of the same
    // roundId. Logging a replay would double every wagered total in the
    // history view and make a no-op look like it moved twice.
    expect(await base.ledger.balance(user.id)).toBe(499_900);
    expect((await base.roundLog.forUser(user.id)).length).toBe(1);
  });

  it("keeps non-terminal rounds out of the ledger but on the review trail", async () => {
    const open = spinResponse(0, (r) => {
      r.serviceresponses[0].gameover = false;
      r.serviceresponses[0].gameresponses[0].state.freespinsleft = 2;
    });
    const { res, base, user } = await handle({ response: open });

    expect(await base.ledger.balance(user.id)).toBe(500_000); // nothing posted yet
    expect((await base.engine.get(user.id)).rounds).toBe(0); // no XP for open rounds
    expect((await base.roundLog.forUser(user.id)).some((row) => row.terminal === false)).toBe(true);
    expect(res.status).toBe(200);
  });

  it("re-aims our own ingress mirror at the canonical provider URL", async () => {
    calls.length = 0;
    await handle({ url: "http://localhost:3000/tk/monolith?urid=abc" });
    expect(calls[0]).toBe("https://forfun.thunderkick.com/monolith?urid=abc");
  });

  it("leaves unrecognised traffic to a verbatim forward", () => {
    const a = adapter();
    expect(a.match(request("https://d10seqx7f7ksi7.cloudfront.net/launcher/1.0/generic.js"))).toBeNull();
    expect(a.match({ ...request(), method: "GET" })).toBeNull();
  });
});
