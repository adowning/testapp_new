/**
 * Thunderkick golden replay (02 §5 + 06 §10). Fixtures harvested from live
 * captures in `harness/logs/` (Esqueleto/Pink/Uncharted) — session tokens
 * redacted to FIXTURE values, money/balance fields byte-faithful.
 *
 * The terminal-continuation golden pins the multi-step rule (06 §7): the
 * opener MUST be fed first so the adapter ledgers the stake; the terminal
 * leg then books exactly one `−stake + win`.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Account } from "../../../auth-and-hierarchy/types";
import { AccountRepository } from "../../../auth-and-hierarchy/repository";
import { WalletRepository } from "../../../wallet-and-ledger/repository";
import { WalletService } from "../../../wallet-and-ledger/service";
import { newUuidV7 } from "../../../../shared/uuid";
import { bookParsedRound } from "../../booking/bookRound";
import { Gateway } from "../../core/gateway";
import { AdapterRegistry } from "../index";
import { FixtureTransport } from "../../transport/upstream";
import type { ProviderRoundReceipt } from "../../../wallet-and-ledger/types";
import type { CapturedRequest, ParsedRound, ProviderAdapter, UpstreamResponse } from "../../core/types";
import { createThunderkickAdapter } from "./index";
import { errorShape } from "./errors";
import { applyBalancePatches, rewrite } from "./rewrite";

const FIXTURES = join(import.meta.dir, "..", "..", "fixtures", "thunderkick");

interface Golden {
  dir: string;
  request: { method: string; url: string; headers: Record<string, string>; body: string };
  response: { status: number; headers: Record<string, string>; body: string };
  expected?: ParsedRound;
}

function load(game: string, outcome: string, withExpected = true): Golden {
  const dir = join(FIXTURES, game, outcome);
  const request = JSON.parse(readFileSync(join(dir, "request.json"), "utf8"));
  const response = JSON.parse(readFileSync(join(dir, "response.json"), "utf8"));
  const expected = withExpected
    ? (JSON.parse(readFileSync(join(dir, "expected.json"), "utf8")) as ParsedRound)
    : undefined;
  return { dir, request, response, expected };
}

function loadDir(dir: string): Golden {
  const request = JSON.parse(readFileSync(join(dir, "request.json"), "utf8"));
  const response = JSON.parse(readFileSync(join(dir, "response.json"), "utf8"));
  return { dir, request, response };
}

function toCaptured(g: Golden): { req: CapturedRequest; res: UpstreamResponse } {
  return {
    req: {
      url: g.request.url,
      method: g.request.method,
      headers: { ...g.request.headers },
      body: new TextEncoder().encode(g.request.body),
    },
    res: {
      status: g.response.status,
      headers: { ...g.response.headers },
      body: new TextEncoder().encode(g.response.body),
    },
  };
}

function parseWith(adapter: ProviderAdapter, g: Golden): ParsedRound | null {
  const { req, res } = toCaptured(g);
  return adapter.parseRound(req, res);
}

describe("thunderkick golden replay", () => {
  test("esqueleto/loss: terminal, stake 100, win 0 (06 §10.2)", () => {
    const adapter = createThunderkickAdapter();
    const g = load("tk-esqueleto-a", "loss");
    const parsed = parseWith(adapter, g);
    expect(parsed).toEqual(g.expected!);
    expect(parsed?.terminal).toBe(true);
    expect(parsed?.stakeMinor).toBe(100);
    expect(parsed?.winMinor).toBe(0);
    expect(parsed?.currency).toBe("EUR");
  });

  test("esqueleto/terminal: opener-first chain, one booking +190 (06 §10.1, §10.9)", () => {
    const adapter = createThunderkickAdapter();
    const opener = parseWith(adapter, load("tk-esqueleto-a", "opener"));
    expect(opener?.terminal).toBe(false);
    expect(opener?.stakeMinor).toBe(100);
    expect(opener?.winMinor).toBe(90);

    const mid = parseWith(adapter, load("tk-esqueleto-a", "continue"));
    expect(mid?.terminal).toBe(false);
    // Continuations carry no stake — the win is cumulative, never a delta.
    expect(mid?.stakeMinor).toBe(0);
    expect(mid?.winMinor).toBe(290);

    const g = load("tk-esqueleto-a", "terminal");
    const parsed = parseWith(adapter, g);
    expect(parsed).toEqual(g.expected!);
    expect(parsed?.terminal).toBe(true);
    expect(parsed?.stakeMinor).toBe(100);
    expect(parsed?.winMinor).toBe(290);
  });

  test("terminal continuation without opener fails closed: no post (06 §7)", () => {
    // Gateway restart mid-chain: the opener stake was never ledgered, so the
    // cumulative win must NOT book against stake 0 (that would credit 2.90
    // free). Non-terminal routes it to review instead.
    const adapter = createThunderkickAdapter();
    const parsed = parseWith(adapter, load("tk-esqueleto-a", "terminal"));
    expect(parsed?.terminal).toBe(false);
    expect(parsed?.stakeMinor).toBe(0);
    expect(parsed?.winMinor).toBe(0);
    expect(parsed?.refs.some((r) => r.path === "stake.missing-opener")).toBe(true);
  });

  test("pink/win + pink/loss: S1 data.bet path, no wwge on loss (06 §10.3)", () => {
    const adapter = createThunderkickAdapter();
    const loss = parseWith(adapter, load("tk-s1-g29", "loss"));
    expect(loss?.terminal).toBe(true);
    expect(loss?.stakeMinor).toBe(100);
    expect(loss?.winMinor).toBe(0);
    expect(loss?.refs[0]?.path).toBe("servicerequests[0].gamerequests[0].data.bet.value.amount");

    const win = load("tk-s1-g29", "win");
    const parsed = parseWith(adapter, win);
    expect(parsed).toEqual(win.expected!);
    expect(parsed?.winMinor).toBe(90);
    expect(parsed?.refs[1]?.path).toBe("serviceresponses[0].gameresponses[0].data.srd.sue.twa");
  });

  test("uncharted/win (twa 12) + uncharted/loss (06 §10.4)", () => {
    const adapter = createThunderkickAdapter();
    const loss = parseWith(adapter, load("tk-uncharted", "loss"));
    expect(loss?.terminal).toBe(true);
    expect(loss?.winMinor).toBe(0);

    const win = load("tk-uncharted", "win");
    const parsed = parseWith(adapter, win);
    expect(parsed).toEqual(win.expected!);
    expect(parsed?.stakeMinor).toBe(100);
    expect(parsed?.winMinor).toBe(1200);
  });
  test("absolute-vs-multiplier trap: 0.9 at bet 0.10 → 90, not 9 (06 §10.8)", () => {
    const adapter = createThunderkickAdapter();
    const parsed = parseWith(adapter, loadDir(join(FIXTURES, "trap")));
    expect(parsed?.stakeMinor).toBe(10);
    expect(parsed?.winMinor).toBe(90);
  });

  test("launch chain: no booking on info/session/config (06 §10.5)", () => {
    const adapter = createThunderkickAdapter();
    const infoReq: CapturedRequest = {
      url: "https://forfun.thunderkick.com/gamelauncher/api/info/",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
      body: new TextEncoder().encode(
        "gameid=tk-esqueleto-a&playmode=demo&operatorId=2&operatorid=2&playMode=demo&operator=generic&device=desktop&gameId=tk-esqueleto-a&langIso=en",
      ),
    };
    expect(adapter.match(infoReq)?.kind).toBe("bootstrap");

    const session = load("bootstrap", "session", false);
    const { req: sessReq, res: sessRes } = toCaptured(session);
    expect(adapter.match(sessReq)?.kind).toBe("bootstrap");
    expect(adapter.parseRound(sessReq, sessRes)).toBeNull();

    const config = load("bootstrap", "config", false);
    const { req: cfgReq, res: cfgRes } = toCaptured(config);
    expect(adapter.match(cfgReq)?.kind).toBe("config");
    expect(adapter.parseRound(cfgReq, cfgRes)).toBeNull();
  });

  test("error envelope: no post, non-terminal review trail (06 §10.6)", () => {
    const adapter = createThunderkickAdapter();
    // Fixture lives flat: error/request.json + error/response.json.
    const { req, res } = toCaptured(loadDir(join(FIXTURES, "error")));
    expect(adapter.match(req)?.kind).toBe("spin");
    // Not null: the booking sink files non-terminal rounds for review, so
    // the fault leaves a trail instead of forwarding silently.
    const parsed = adapter.parseRound(req, res);
    expect(parsed?.terminal).toBe(false);
    expect(parsed?.stakeMinor).toBe(100);
    expect(parsed?.winMinor).toBe(0);
    expect(parsed?.refs.some((r) => r.path === "upstream.error")).toBe(true);

    const shaped = errorShape("UPSTREAM_ERROR");
    expect(shaped.status).toBe(200);
    const body = JSON.parse(new TextDecoder().decode(shaped.body));
    expect(body.serviceresponses[0].classname).toBe("tk.gs.rs.e.GameServiceErrorResponse");
    expect(body.serviceresponses[0].error.code).toBe(0);
    expect(body.serviceresponses[0].error.message).toMatch(/^\d{19}$/);
  });

  test("idempotency: same request replays to the same anchor (06 §10.7)", () => {
    const adapter = createThunderkickAdapter();
    const { req } = toCaptured(load("tk-s1-g29", "win"));
    const a = adapter.match(req)?.requestAnchor;
    const b = adapter.match(req)?.requestAnchor;
    expect(a).toBeString();
    expect(a).toBe(b);
  });

  test("asset passthrough: cloudfront legs never parse (06 §10.10)", () => {
    const adapter = createThunderkickAdapter();
    const asset: CapturedRequest = {
      url: "https://d10seqx7f7ksi7.cloudfront.net/games/tk-esqueleto-a/2.49.6/html/game.js",
      method: "GET",
      headers: {},
      body: null,
    };
    expect(adapter.match(asset)).toBeNull();
  });

  test("request fidelity: verbatim URL/method/content-type/body (06 §10.11)", async () => {
    const adapter = createThunderkickAdapter();
    for (const [game, outcome, single] of [
      ["tk-esqueleto-a", "loss", true],
      ["tk-esqueleto-a", "terminal", true],
      ["tk-s1-g29", "win", true],
    ] as const) {
      const g = load(game, outcome);
      const { req } = toCaptured(g);
      const up = await adapter.upstream(req, { requestId: "fidelity-test" });
      expect(up.url).toBe(req.url);
      expect(up.url).toContain("?urid=");
      expect(up.method).toBe(g.request.method);
      expect(new TextDecoder().decode(up.body ?? new Uint8Array())).toBe(g.request.body);
      expect(up.headers["content-type"]).toBe(g.request.headers["content-type"]);
      expect(up.singleAttempt).toBe(single);
    }
    const { req: cfgReq } = toCaptured(load("bootstrap", "config", false));
    expect((await adapter.upstream(cfgReq, { requestId: "fidelity-test" })).singleAttempt).toBe(false);
  });

  test("balance rewrite: all mirrors equal our wallet, replay/symbols untouched (06 §10.12)", () => {
    const g = load("tk-esqueleto-a", "terminal");
    const parsed = g.expected!;
    // Our wallet after posting −100 + 290.
    const patches = rewrite(parsed, 499_690);
    expect(patches).toEqual([
      { path: "totalbalance.amount", value: "499690" },
      { path: "totalbalanceafterbet.amount", value: "499400" },
      { path: "updatedaccounts.balance", value: "499690" },
      { path: "updatedaccountsafterbet.balance", value: "499400" },
    ]);
    const body = JSON.parse(g.response.body);
    const before = JSON.stringify({ s: body.serviceresponses[0].gameresponses[0].state });
    const replayBefore = body.serviceresponses[0].replayid;
    const patched = applyBalancePatches(body, patches) as {
      serviceresponses: Array<{
        totalbalance: { amount: number };
        updatedaccounts: Array<{ balance: number }>;
        updatedaccountsafterbet: unknown;
        totalbalanceafterbet: unknown;
        replayid: string;
        gameresponses: Array<{ state: unknown }>;
      }>;
    };
    const svc = patched.serviceresponses[0]!;
    expect(svc.totalbalance.amount).toBe(4996.9);
    expect(svc.updatedaccounts[0]!.balance).toBe(4996.9);
    // Absent on terminal continuations: skipped, never invented.
    expect(svc.totalbalanceafterbet).toBeUndefined();
    expect(svc.updatedaccountsafterbet).toBeUndefined();
    expect(svc.replayid).toBe(replayBefore);
    expect(JSON.stringify({ s: svc.gameresponses[0]!.state })).toBe(before);
  });

  test("rewrite rejects non-allow-listed paths", () => {
    expect(() => applyBalancePatches({}, [{ path: "state.totalwinamount", value: "999" }])).toThrow(
      /allow-listed/,
    );
  });

  test("telemetry: report classifies telemetry, keepalive never books", () => {
    const adapter = createThunderkickAdapter();
    const report: CapturedRequest = {
      url: "https://forfun.thunderkick.com/gamelauncher/api/report",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode('{"message":"started"}'),
    };
    expect(adapter.match(report)?.kind).toBe("telemetry");
    const keepalive: UpstreamResponse = {
      status: 200,
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode(
        '{"classname":"tk.ServerResponse","requestid":"0","serviceresponses":[{"classname":"tk.gs.rs.KeepAliveResponse","requesttype":"gs.keepalive","serviceid":"gameservice"}]}',
      ),
    };
    expect(adapter.parseRound(report, keepalive)).toBeNull();
  });
});

/**
 * Booking-level closure of §10 cases 1/6/7/9: parses alone cannot prove the
 * double-credit hazard is dead (0.9+1.7+2.9+2.9+2.9 booked per-leg would be
 * 11.30, not 2.90). These run the real legs through `bookParsedRound` and
 * the real `Gateway`, hermetic via fixture wallets and transports.
 */
describe("thunderkick chain booking", () => {
  let svc: WalletService;
  let player: Account;

  const setup = async (funds = 100_000) => {
    const repos = new WalletRepository();
    const accRepos = new AccountRepository();
    svc = new WalletService(repos, accRepos);
    const rootId = newUuidV7();
    accRepos.saveAccount({
      id: rootId, parentId: null, ancestorPath: `/${rootId}/`, role: "SUPER_ADMIN",
      loginIdentifier: `root-${rootId}`, secretHash: "x", mustRotateSecret: false,
      status: "ACTIVE", totpSecretEncrypted: null, totpEnabled: false, ipAllowlist: [],
      failedAttempts: 0, lockedUntil: null, kycStatus: "NOT_REQUIRED", createdByAccountId: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    const pid = newUuidV7();
    player = {
      id: pid, parentId: rootId, ancestorPath: `/${rootId}/${pid}/`, role: "PLAYER",
      loginIdentifier: `player-${pid}`, secretHash: "x", mustRotateSecret: false,
      status: "ACTIVE", totpSecretEncrypted: null, totpEnabled: false, ipAllowlist: [],
      failedAttempts: 0, lockedUntil: null, kycStatus: "NOT_REQUIRED", createdByAccountId: rootId,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    accRepos.saveAccount(player);
    await svc.creditWin({
      idempotencyKey: `fund-${pid}`, playerId: player.id, amountMinor: funds,
      targetPocket: "WITHDRAWABLE", gameId: "setup", roundId: "setup",
    });
  };

  test("5-response chain books exactly once, net +190 (06 §10.1, §10.9)", async () => {
    await setup();
    const adapter = createThunderkickAdapter();
    const legs = ["opener", "continue-6", "continue", "continue-8", "terminal"];
    let bookings = 0;
    let firstReceipt: ProviderRoundReceipt | null = null;
    let terminalMatch: { kind: "spin"; requestAnchor: string } | null = null;
    let terminalParsed: ParsedRound | null = null;
    for (const leg of legs) {
      const { req, res } = toCaptured(load("tk-esqueleto-a", leg));
      const m = adapter.match(req);
      const p = adapter.parseRound(req, res);
      if (!m || !p) throw new Error(`unparseable leg ${leg}`);
      const out = await bookParsedRound({ wallet: svc, accountId: player.id, match: m, parsed: p });
      if (!p.terminal) {
        expect(out.booked).toBe(false);
      } else {
        expect(out.booked).toBe(true);
        if (!out.booked) throw new Error("unreachable");
        bookings++;
        firstReceipt = out.receipt;
        terminalMatch = m as { kind: "spin"; requestAnchor: string };
        terminalParsed = p;
      }
    }
    expect(bookings).toBe(1);
    expect((await svc.getWallet(player.id)).withdrawableMinor).toBe(100_000 - 100 + 290);

    // Replay the terminal leg (§10.7): same receipt, no second move.
    const again = await bookParsedRound({
      wallet: svc, accountId: player.id, match: terminalMatch!, parsed: terminalParsed!,
    });
    expect(again.booked).toBe(true);
    if (!again.booked) throw new Error("unreachable");
    expect(firstReceipt).not.toBeNull();
    expect(again.receipt).toEqual(firstReceipt!);
    expect((await svc.getWallet(player.id)).withdrawableMinor).toBe(100_000 - 100 + 290);
  });

  test("spin 5xx → provider error shape + UNKNOWN row, wallet untouched (06 §10.6)", async () => {
    await setup(50_000);
    const adapter = createThunderkickAdapter();
    const registry = new AdapterRegistry();
    registry.register(adapter);
    const unknown: Array<{ reason: string }> = [];
    let parsed = 0;
    const fixture = new FixtureTransport(() => ({ status: 500, headers: {}, body: new Uint8Array() }));
    const gw = new Gateway(() => fixture, {
      registry,
      sink: { onParsed: () => { parsed++; }, onUnknown: (i) => unknown.push(i) },
    });
    const { req } = toCaptured(load("tk-s1-g29", "win"));
    expect(adapter.match(req)?.kind).toBe("spin");
    const res = await gw.handle(req, { requestId: "tk-500-test" });
    expect(res.action).toBe("fulfill");
    expect(res.status).toBe(200);
    const body = JSON.parse(new TextDecoder().decode(res.body!));
    expect(body.serviceresponses[0].classname).toBe("tk.gs.rs.e.GameServiceErrorResponse");
    expect(body.serviceresponses[0].error.code).toBe(0);
    expect(unknown).toHaveLength(1);
    expect(parsed).toBe(0);
    expect((await svc.getWallet(player.id)).withdrawableMinor).toBe(50_000);
  });
});
