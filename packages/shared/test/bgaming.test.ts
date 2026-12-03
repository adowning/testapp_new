/**
 * BGaming adapter units: match / anchor / session / parse / rewrite / money /
 * legs — through the adapter surface, not its internals.
 *
 * Anchor byte-compat is pinned against the harvested reference vectors
 * (session `7`, token `11111111-1111-4111-8111-111111111111`): the full
 * expected anchor strings below are the reference `expected.json` values,
 * reproduced here from concrete URLs. The money-leg golden bodies live in
 * `apps/server/test/fixtures/bgaming/`; the compact bodies here cover the
 * edge paths (review, telemetry, faults) those pairs cannot.
 */

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  bgamingBindingFor,
  bgamingLegs,
  createBgamingAdapter,
  gameByProviderGameId,
  gameBySlug,
  GAME_CATALOG,
  registry,
  type CapturedRequest,
  type GatewayContext,
  type NormalizedRound,
  type UpstreamResponse,
} from "@rgs/shared";

const SESSION = "7";
const TOKEN = "11111111-1111-4111-8111-111111111111";
const ORIGIN = "http://localhost:3000";
const UPSTREAM = "https://demo.bgaming-network.com";

const enc = new TextEncoder();
const dec = new TextDecoder();

function bodyOf(value: unknown): Uint8Array {
  return enc.encode(JSON.stringify(value));
}

function captured(
  game: string,
  value: unknown,
  opts: { mirror?: boolean; headers?: Record<string, string>; method?: string } = {},
): CapturedRequest {
  const path = `/api/${game}/${SESSION}/${TOKEN}`;
  return {
    url: opts.mirror === false ? `${UPSTREAM}${path}` : `${ORIGIN}/bg${path}`,
    method: opts.method ?? "POST",
    headers: { "content-type": "application/json", ...(opts.headers ?? {}) },
    body: bodyOf(value),
  };
}

function upstream(body: unknown, status = 200): UpstreamResponse {
  return {
    status,
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? enc.encode(body) : bodyOf(body),
  };
}

const SERIES = 1795710836337;

function ctxFor(userId: string): GatewayContext {
  return { userId, gameId: "BonanzaBillion", providerId: "bgaming", sessionKey: "s", balanceBefore: 500_000 };
}

const SPIN_REQ = { command: "spin", options: { bet: 20 }, extra_data: { round_series_id: SERIES } };

function slotsRes(opts: { bet?: number; win?: number; roundId?: number | string; state?: string; extra?: Record<string, unknown> }): Record<string, unknown> {
  return {
    api_version: "2",
    outcome: { bet: opts.bet ?? 20, win: opts.win ?? 28, wins: [], storage: { super_spin: false } },
    balance: { game: opts.win ?? 28, wallet: 99980 },
    flow: {
      round_id: opts.roundId ?? 18599255132,
      last_action_id: "18599255132_1",
      state: opts.state ?? "closed",
      command: "spin",
      available_actions: ["init", "spin"],
      purchased_feature: {},
    },
    ...(opts.extra ?? {}),
  };
}

const PLAY_REQ = {
  command: "play",
  options: { bet: 100, risk_level: "low", rows: 8 },
  extra_data: { round_series_id: 1795707088477 },
};

function plinkoRes(opts: { bet?: number; result?: number; state?: string }): Record<string, unknown> {
  return {
    bets: { bet: opts.bet ?? 100, risk_level: "low", rows: 8 },
    game: { outcome: [0, 0, 1, 0, 1, 0, 0, 0], state: opts.state ?? "closed", action: "play" },
    result: opts.result ?? 110,
    balance: 99960,
    extra_data: { provable_data: [{ hash: "abc" }] },
    available_commands: ["init", "play"],
  };
}

describe("bgaming match", () => {
  test("claims direct and /bg-mirror api legs; kinds follow the command", () => {
    const adapter = createBgamingAdapter();
    const direct = adapter.match(captured("BonanzaBillion", SPIN_REQ, { mirror: false }))!;
    expect(direct.kind).toBe("spin");
    expect(direct.gameId).toBe("BonanzaBillion");
    const mirror = adapter.match(captured("BonanzaBillion", SPIN_REQ))!;
    expect(mirror.kind).toBe("spin");
    expect(mirror.requestAnchor).toBe(direct.requestAnchor);
    expect(adapter.match(captured("Plinko", PLAY_REQ))!.kind).toBe("spin");
    expect(
      adapter.match(captured("BonanzaBillion", { command: "init", extra_data: { round_series_id: SERIES } }))!.kind,
    ).toBe("config");
    expect(
      adapter.match(captured("BonanzaBillion", { command: "init", options: { balance: true } }))!.kind,
    ).toBe("telemetry");
    expect(adapter.match(captured("BonanzaBillion", { command: "timer" }))!.kind).toBe("telemetry");
  });

  test("ignores GET, off-path and malformed legs (verbatim forward)", () => {
    const adapter = createBgamingAdapter();
    expect(adapter.match(captured("BonanzaBillion", SPIN_REQ, { method: "GET" }))).toBeNull();
    expect(
      adapter.match({ url: `${ORIGIN}/bg/games/BonanzaBillion`, method: "GET", headers: {}, body: null }),
    ).toBeNull();
    // Non-numeric session and non-token path segments never match the api shape.
    expect(
      adapter.match({ url: `${ORIGIN}/bg/api/BonanzaBillion/abc/not-a-token!!`, method: "POST", headers: {}, body: bodyOf(SPIN_REQ) }),
    ).toBeNull();
    // Thunderkick legs are not ours.
    expect(
      adapter.match({ url: `${ORIGIN}/tk/monolith`, method: "POST", headers: {}, body: bodyOf({ servicerequests: [] }) }),
    ).toBeNull();
  });

  test("request anchors reproduce the harvested reference vectors byte-for-byte", () => {
    const adapter = createBgamingAdapter();
    const cases: Array<[string, unknown, string]> = [
      ["BonanzaBillion", SPIN_REQ, "bgaming:BonanzaBillion:470c746b2abee8ba:1795710836337:spin:1d51ed271982479a"],
      ["BonanzaBillion", { ...SPIN_REQ, options: { bet: 40 } }, "bgaming:BonanzaBillion:470c746b2abee8ba:1795710836337:spin:d0dbd5d47da2dc2b"],
      ["Plinko", PLAY_REQ, "bgaming:Plinko:470c746b2abee8ba:1795707088477:play:0e71f18da3c50f15"],
      ["Aviamasters", { command: "spin", options: { bet: 20 }, extra_data: { round_series_id: 1795605262891 } }, "bgaming:Aviamasters:470c746b2abee8ba:1795605262891:spin:b430cfe652fc0c6e"],
    ];
    for (const [game, reqBody, want] of cases) {
      expect(adapter.match(captured(game, reqBody))!.requestAnchor).toBe(want);
    }
  });

  test("anchors are stable per attempt, isolated per session, free of raw tokens", () => {
    const adapter = createBgamingAdapter();
    const a = adapter.match(captured("BonanzaBillion", SPIN_REQ))!;
    const b = adapter.match(captured("BonanzaBillion", SPIN_REQ))!;
    expect(a.requestAnchor).toBe(b.requestAnchor);
    expect(a.sessionKey).toBe(b.sessionKey);
    // A different upstream session hashes differently…
    const other = adapter.match({
      ...captured("BonanzaBillion", SPIN_REQ),
      url: `${ORIGIN}/bg/api/BonanzaBillion/9/22222222-2222-4222-8222-222222222222`,
    })!;
    expect(other.requestAnchor).not.toBe(a.requestAnchor);
    expect(other.sessionKey).not.toBe(a.sessionKey);
    // …and neither correlator embeds the raw token.
    expect(a.requestAnchor).not.toContain(TOKEN);
    expect(a.sessionKey).not.toContain(TOKEN);
    // Session key shape: provider:game:32-hex.
    expect(a.sessionKey).toMatch(/^bgaming:BonanzaBillion:[0-9a-f]{32}$/);
  });

  test("session hash segment matches an independent sha256 computation", () => {
    const adapter = createBgamingAdapter();
    const anchor = adapter.match(captured("BonanzaBillion", SPIN_REQ))!.requestAnchor;
    const want = createHash("sha256").update(`${SESSION}:${TOKEN}`, "utf8").digest("hex").slice(0, 16);
    expect(anchor.split(":")[2]).toBe(want);
  });
});

describe("bgaming readStake", () => {
  test("prices spin/play legs, nothing else", () => {
    const adapter = createBgamingAdapter();
    expect(adapter.readStake(captured("BonanzaBillion", SPIN_REQ))).toBe(20);
    expect(adapter.readStake(captured("Plinko", PLAY_REQ))).toBe(100);
    expect(adapter.readStake(captured("BonanzaBillion", { command: "init", extra_data: {} }))).toBeNull();
    expect(adapter.readStake(captured("BonanzaBillion", { command: "init", options: { balance: true } }))).toBeNull();
    expect(adapter.readStake(captured("BonanzaBillion", { command: "timer" }))).toBeNull();
    // Unparseable stake prices nothing — parse then fails closed to review.
    expect(adapter.readStake(captured("BonanzaBillion", { command: "spin", options: { bet: 2.5 } }))).toBeNull();
    expect(adapter.readStake(captured("BonanzaBillion", { command: "spin", options: {} }))).toBeNull();
  });
});

describe("bgaming upstream", () => {
  test("re-aims the mirror at the provider, verbatim when already there", async () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor("u-up-1");
    const mirrored = await adapter.upstream(captured("BonanzaBillion", SPIN_REQ), ctx);
    expect(mirrored.url).toBe(`${UPSTREAM}/api/BonanzaBillion/${SESSION}/${TOKEN}`);
    expect(mirrored.method).toBe("POST");
    expect(dec.decode(mirrored.body!)).toBe(JSON.stringify(SPIN_REQ));
    const directReq = captured("BonanzaBillion", SPIN_REQ, { mirror: false });
    const direct = await adapter.upstream(directReq, ctx);
    expect(direct.url).toBe(directReq.url);
  });

  test("money legs are single-attempt, init may retry", async () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor("u-up-2");
    expect((await adapter.upstream(captured("BonanzaBillion", SPIN_REQ), ctx)).singleAttempt).toBe(true);
    expect((await adapter.upstream(captured("Plinko", PLAY_REQ), ctx)).singleAttempt).toBe(true);
    expect(
      (await adapter.upstream(captured("BonanzaBillion", { command: "timer" }), ctx)).singleAttempt,
    ).toBe(true);
    expect(
      (await adapter.upstream(captured("BonanzaBillion", { command: "init", extra_data: {} }), ctx)).singleAttempt,
    ).toBe(false);
  });

  test("strips hop-by-hop headers, keeps provider content-type, never adds xff", async () => {
    const adapter = createBgamingAdapter();
    const up = await adapter.upstream(
      captured("BonanzaBillion", SPIN_REQ, {
        headers: { Host: "x", Connection: "keep-alive", "Content-Length": "9", "X-CSRF-Token": "csrf-1" },
      }),
      ctxFor("u-up-3"),
    );
    expect(up.headers["X-CSRF-Token"]).toBe("csrf-1");
    expect(up.headers["content-type"]).toBe("application/json");
    for (const name of Object.keys(up.headers)) {
      expect(["host", "connection", "content-length", "x-forwarded-for"]).not.toContain(name.toLowerCase());
    }
  });
});

describe("bgaming session binding", () => {
  const INIT_REQ = { command: "init", extra_data: { round_series_id: SERIES } };
  const INIT_RES = {
    api_version: "2",
    options: { default_bet: 20 },
    balance: { game: 0, wallet: 100000 },
    flow: { round_id: null, state: "ready", command: "init", available_actions: ["init", "spin"] },
  };

  test("learns the binding from a brokered init; nothing without one", () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor("u-bind-1");
    expect(bgamingBindingFor(adapter, "u-bind-1")).toBeUndefined();
    const req = captured("BonanzaBillion", INIT_REQ, {
      headers: { "X-CSRF-Token": "csrf-9", Cookie: "a=b; c=d" },
    });
    // Init parses to a moneyless sync round now (balance rewrite), and the
    // binding is still learned from the same leg.
    const sync = adapter.parseRound(req, upstream(INIT_RES), ctx) as NormalizedRound;
    expect(sync.reason).toBe("balance.sync");
    expect(sync.terminal).toBe(false);
    const binding = bgamingBindingFor(adapter, "u-bind-1")!;
    expect(binding.sessionId).toBe(SESSION);
    expect(binding.playToken).toBe(TOKEN);
    expect(binding.apiPath).toBe(`/api/BonanzaBillion/${SESSION}/${TOKEN}`);
    expect(binding.csrfValue).toBe("csrf-9");
    expect(binding.cookie).toBe("a=b; c=d");
    expect(binding.roundSeriesId).toBe(String(SERIES));
    // Other users are unaffected.
    expect(bgamingBindingFor(adapter, "u-bind-2")).toBeUndefined();
  });

  test("refused inits and non-init legs learn nothing", () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor("u-bind-3");
    const req = captured("BonanzaBillion", INIT_REQ, { headers: { "X-CSRF-Token": "csrf-9" } });
    adapter.parseRound(req, upstream({ errors: [{ code: 203, desc: "invalid_options" }] }, 422), ctx);
    expect(bgamingBindingFor(adapter, "u-bind-3")).toBeUndefined();
    adapter.parseRound(captured("BonanzaBillion", SPIN_REQ), upstream(slotsRes({})), ctx);
    expect(bgamingBindingFor(adapter, "u-bind-3")).toBeUndefined();
  });

  test("upstream fills missing csrf/cookie/series, never overwrites, byte-identical when healthy", async () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor("u-bind-4");
    adapter.parseRound(
      captured("BonanzaBillion", INIT_REQ, { headers: { "X-CSRF-Token": "csrf-4", Cookie: "s=1" } }),
      upstream(INIT_RES),
      ctx,
    );
    // Bare leg gains the binding.
    const bare = captured("BonanzaBillion", { command: "spin", options: { bet: 20 } });
    const filled = await adapter.upstream(bare, ctx);
    expect(filled.headers["X-CSRF-Token"]).toBe("csrf-4");
    expect(filled.headers["Cookie"]).toBe("s=1");
    expect(JSON.parse(dec.decode(filled.body!)).extra_data.round_series_id).toBe(SERIES);
    // Caller values win.
    const own = captured("BonanzaBillion", SPIN_REQ, {
      headers: { "X-CSRF-Token": "csrf-own", Cookie: "s=own" },
    });
    const kept = await adapter.upstream(own, ctx);
    expect(kept.headers["X-CSRF-Token"]).toBe("csrf-own");
    expect(kept.headers["Cookie"]).toBe("s=own");
    expect(kept.body).toBe(own.body);
    // Healthy legs pass through untouched (same body reference).
    const healthy = captured("BonanzaBillion", SPIN_REQ, {
      headers: { "X-CSRF-Token": "csrf-4", Cookie: "s=1" },
    });
    const verbatim = await adapter.upstream(healthy, ctx);
    expect(verbatim.body).toBe(healthy.body);
  });

  test("thunderkick adapters expose no bgaming binding (capability check)", () => {
    expect(bgamingBindingFor(registry.get("thunderkick")!, "anyone")).toBeUndefined();
  });
});

describe("bgaming parse", () => {
  test("terminal slots round: stake, absolute win, provider round id", () => {
    const adapter = createBgamingAdapter();
    const parsed = adapter.parseRound(
      captured("BonanzaBillion", SPIN_REQ),
      upstream(slotsRes({})),
      ctxFor("u-parse-1"),
    ) as NormalizedRound;
    expect(parsed.terminal).toBe(true);
    expect(parsed.stakeMinor).toBe(20);
    expect(parsed.winMinor).toBe(28);
    expect(parsed.roundId).toBe("18599255132");
    expect(parsed.currency).toBe("FUN");
    expect(parsed.review).toBeUndefined();
    expect(parsed.refs.map((r) => r.path)).toContain("flow.round_id");
  });

  test("terminal plinko round: request anchor is the round id", () => {
    const adapter = createBgamingAdapter();
    const req = captured("Plinko", PLAY_REQ);
    const base = adapter.match(req)!.requestAnchor;
    const parsed = adapter.parseRound(req, upstream(plinkoRes({})), ctxFor("u-parse-2")) as NormalizedRound;
    expect(parsed.terminal).toBe(true);
    expect(parsed.stakeMinor).toBe(100);
    expect(parsed.winMinor).toBe(110);
    expect(parsed.roundId).toBe(base);
    expect(parsed.anchor).toBe(base);
  });

  test("identical consecutive plays book as separate rounds (#n suffix)", () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor("u-parse-3");
    const first = adapter.parseRound(captured("Plinko", PLAY_REQ), upstream(plinkoRes({ result: 110 })), ctx) as NormalizedRound;
    const second = adapter.parseRound(captured("Plinko", PLAY_REQ), upstream(plinkoRes({ result: 50 })), ctx) as NormalizedRound;
    expect(first.roundId).not.toBe(second.roundId);
    expect(second.roundId).toBe(`${first.roundId}#1`);
    expect(first.winMinor).toBe(110);
    expect(second.winMinor).toBe(50);
    // The audit ref keeps the BASE anchor on both.
    expect(first.refs.find((r) => r.path === "request.anchor")!.value).toBe(first.roundId);
    expect(second.refs.find((r) => r.path === "request.anchor")!.value).toBe(first.roundId);
  });

  test("non-closed legs are filed without posting", () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor("u-parse-4");
    const open = adapter.parseRound(
      captured("BonanzaBillion", SPIN_REQ),
      upstream(slotsRes({ state: "open" })),
      ctx,
    ) as NormalizedRound;
    expect(open.terminal).toBe(false);
    expect(open.review).toBeUndefined();
    expect(open.reason).toBe("bonus.pending");
    expect(open.stakeMinor).toBe(20);
    const pOpen = adapter.parseRound(
      captured("Plinko", PLAY_REQ),
      upstream(plinkoRes({ state: "open" })),
      ctx,
    ) as NormalizedRound;
    expect(pOpen.terminal).toBe(false);
    expect(pOpen.reason).toBe("bonus.pending");
  });

  test("bonus filings name the firing signal with its path", () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor("u-parse-10");
    // Non-empty purchased_feature on a closed leg → freespin review.
    const bought = adapter.parseRound(
      captured("BonanzaBillion", SPIN_REQ),
      upstream(slotsRes({ extra: { flow: { round_id: 7, state: "closed", purchased_feature: { spins: 10 } } } })),
      ctx,
    ) as NormalizedRound;
    expect(bought.review).toBe(true);
    expect(bought.reason).toBe("bonus.freespin");
    expect(bought.refs.map((r) => r.path)).toContain("flow.purchased_feature");
    // Plain legs still book: empty markers are not signals.
    const plain = adapter.parseRound(
      captured("BonanzaBillion", SPIN_REQ),
      upstream(slotsRes({})),
      ctx,
    ) as NormalizedRound;
    expect(plain.terminal).toBe(true);
    expect(plain.review).toBeUndefined();
  });

  test("fail-closed reviews: error envelope, echo mismatch, unpriced stake, markers, bad money", () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor("u-parse-5");
    // Semantic refusal on a money leg → review trail, wallet untouched.
    const refused = adapter.parseRound(
      captured("BonanzaBillion", SPIN_REQ),
      upstream({ errors: [{ code: 203, desc: "invalid_options" }] }, 422),
      ctx,
    ) as NormalizedRound;
    expect(refused.terminal).toBe(false);
    expect(refused.review).toBe(true);
    expect(refused.reason).toBe("upstream.error");
    // Same envelope on init → verbatim null, not a round.
    expect(
      adapter.parseRound(
        captured("BonanzaBillion", { command: "init", extra_data: {} }),
        upstream({ errors: [{ code: 203, desc: "invalid_options" }] }, 422),
        ctx,
      ),
    ).toBeNull();
    // Request/response stake contradiction.
    const echo = adapter.parseRound(
      captured("BonanzaBillion", SPIN_REQ),
      upstream(slotsRes({ bet: 40 })),
      ctx,
    ) as NormalizedRound;
    expect(echo.review).toBe(true);
    expect(echo.reason).toBe("stake.echo-mismatch");
    // Terminal leg we cannot price.
    const unpriced = adapter.parseRound(
      captured("BonanzaBillion", { command: "spin", options: {}, extra_data: {} }),
      upstream(slotsRes({})),
      ctx,
    ) as NormalizedRound;
    expect(unpriced.review).toBe(true);
    expect(unpriced.reason).toBe("round.unpriced-stake");
    // Bonus markers we do not model.
    const marked = adapter.parseRound(
      captured("BonanzaBillion", SPIN_REQ),
      upstream(slotsRes({ extra: { flow: { round_id: 1, state: "closed", super_spin: true } } })),
      ctx,
    ) as NormalizedRound;
    expect(marked.review).toBe(true);
    expect(marked.reason).toBe("bonus.freespin");
    expect(marked.refs.map((r) => r.path)).toContain("flow.super_spin");
    // Float money is a contract violation, never a booking — and never a throw.
    const floaty = adapter.parseRound(
      captured("BonanzaBillion", SPIN_REQ),
      upstream(slotsRes({ win: 2.5 })),
      ctx,
    ) as NormalizedRound;
    expect(floaty.review).toBe(true);
  });

  test("empty markers on plain spins do not fail closed", () => {
    const adapter = createBgamingAdapter();
    const parsed = adapter.parseRound(
      captured("BonanzaBillion", SPIN_REQ),
      upstream(slotsRes({})),
      ctxFor("u-parse-6"),
    ) as NormalizedRound;
    // `super_spin:false` + `purchased_feature:{}` ride every plain spin.
    expect(parsed.terminal).toBe(true);
    expect(parsed.review).toBeUndefined();
  });

  test("balance-sync: init-shaped responses on config/telemetry legs parse moneyless for rewrite", () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor("u-parse-8");
    const initRes = {
      api_version: "2",
      options: { available_bets: [20, 40], default_bet: 20 },
      balance: { game: 0, wallet: 100000 },
      flow: { round_id: null, state: "ready", command: "init", available_actions: ["init", "spin"] },
    };
    // Plain init (config kind).
    const sync = adapter.parseRound(
      captured("BonanzaBillion", { command: "init", extra_data: { round_series_id: SERIES } }),
      upstream(initRes),
      ctx,
    ) as NormalizedRound;
    expect(sync.terminal).toBe(false);
    expect(sync.review).toBeUndefined();
    expect(sync.reason).toBe("balance.sync");
    expect(sync.stakeMinor).toBe(0);
    expect(sync.winMinor).toBe(0);
    expect(sync.currency).toBe("FUN");
    expect(sync.refs.map((r) => r.path)).toContain("balance.wallet");
    // Balance poll (telemetry kind) — same treatment.
    const poll = adapter.parseRound(
      captured("BonanzaBillion", { command: "init", options: { balance: true }, extra_data: { round_series_id: SERIES } }),
      upstream(initRes),
      ctx,
    ) as NormalizedRound;
    expect(poll.reason).toBe("balance.sync");
    expect(poll.review).toBeUndefined();
    // Plinko scalar balance.
    const pSync = adapter.parseRound(
      captured("Plinko", { command: "init", extra_data: { round_series_id: 5 } }),
      upstream({ options: {}, balance: 100000 }),
      ctx,
    ) as NormalizedRound;
    expect(pSync.reason).toBe("balance.sync");
    expect(pSync.refs.map((r) => r.path)).toContain("balance");
    // Malformed balances stay verbatim.
    expect(
      adapter.parseRound(
        captured("BonanzaBillion", { command: "init", extra_data: {} }),
        upstream({ options: {}, balance: { game: 0, wallet: 1.5 } }),
        ctx,
      ),
    ).toBeNull();
  });

  test("unobserved commands (timer) stay telemetry and forward verbatim", () => {
    const adapter = createBgamingAdapter();
    const req = captured("BonanzaBillion", { command: "timer", extra_data: {} });
    expect(adapter.match(req)!.kind).toBe("telemetry");
    expect(adapter.parseRound(req, upstream({ ok: true }), ctxFor("u-parse-9"))).toBeNull();
  });

  test("transport faults and unknown shapes parse to null (verbatim)", () => {
    const adapter = createBgamingAdapter();
    const ctx = ctxFor("u-parse-7");
    const req = captured("BonanzaBillion", SPIN_REQ);
    expect(adapter.parseRound(req, upstream("<html>502</html>", 502), ctx)).toBeNull();
    expect(adapter.parseRound(req, { status: 200, headers: {}, body: null }, ctx)).toBeNull();
    expect(adapter.parseRound(req, upstream({ surprise: true }), ctx)).toBeNull();
    expect(
      adapter.parseRound(
        captured("BonanzaBillion", { command: "init", extra_data: {} }),
        upstream({ options: {}, balance: {} }),
        ctx,
      ),
    ).toBeNull();
  });
});

describe("bgaming rewrite", () => {
  function round(over: Partial<NormalizedRound>): NormalizedRound {
    return {
      providerId: "bgaming",
      gameId: "BonanzaBillion",
      roundId: "r",
      currency: "FUN",
      terminal: true,
      stakeMinor: 20,
      winMinor: 28,
      anchor: "a",
      refs: [],
      ...over,
    };
  }

  test("slots: wallet=balance, game=win; plinko: scalar balance", () => {
    const adapter = createBgamingAdapter();
    expect(adapter.rewrite(round({}), 99980)).toEqual([
      { path: "balance.wallet", value: "99980" },
      { path: "balance.game", value: "28" },
    ]);
    expect(adapter.rewrite(round({ gameId: "Plinko", stakeMinor: 100, winMinor: 110 }), 99960)).toEqual([
      { path: "balance", value: "99960" },
    ]);
  });

  test("balance-sync rounds rewrite the wallet only; the game meter is preserved", () => {
    const adapter = createBgamingAdapter();
    expect(
      adapter.rewrite(round({ terminal: false, stakeMinor: 0, winMinor: 0, reason: "balance.sync" }), 499585),
    ).toEqual([{ path: "balance.wallet", value: "499585" }]);
    expect(
      adapter.rewrite(
        round({ gameId: "Plinko", terminal: false, stakeMinor: 0, winMinor: 0, reason: "balance.sync" }),
        499585,
      ),
    ).toEqual([{ path: "balance", value: "499585" }]);
  });

  test("win above the wallet is rejected, never posted", () => {
    const adapter = createBgamingAdapter();
    expect(() => adapter.rewrite(round({ winMinor: 50 }), 20)).toThrow();
  });

  test("applier touches balance mirrors only; unknown paths throw", () => {
    const adapter = createBgamingAdapter();
    const out = adapter.applyPatches(slotsRes({}), [
      { path: "balance.wallet", value: "99980" },
      { path: "balance.game", value: "28" },
    ]) as Record<string, Record<string, unknown>>;
    expect(out["balance"]).toEqual({ game: 28, wallet: 99980 });
    // Payout commitments survive byte-identical.
    expect((out["outcome"] as Record<string, unknown>)["win"]).toBe(28);
    const scalar = adapter.applyPatches(plinkoRes({}), [{ path: "balance", value: "99960" }]) as Record<string, unknown>;
    expect(scalar["balance"]).toBe(99960);
    expect(scalar["result"]).toBe(110);
    // Absent mirrors are skipped, never invented (error envelopes stay clean).
    expect(adapter.applyPatches({ errors: [{ code: 203 }] }, [{ path: "balance.wallet", value: "1" }])).toEqual({
      errors: [{ code: 203 }],
    });
    expect(() => adapter.applyPatches({}, [{ path: "outcome.win", value: "1" }])).toThrow(
      expect.objectContaining({ code: "ERR_REWRITE_PATH" }),
    );
  });
});

describe("bgaming errorShape", () => {
  test("every fault maps onto the provider envelope; our codes never leak", () => {
    const adapter = createBgamingAdapter();
    const semantic = adapter.errorShape("ERR_INSUFFICIENT_FUNDS");
    expect(semantic.status).toBe(422);
    expect(JSON.parse(dec.decode(semantic.body))).toEqual({ errors: [{ code: 203, desc: "invalid_options" }] });
    for (const code of ["ERR_INVALID_AMOUNT", "ERR_UNKNOWN_SHAPE", "ERR_NO_SESSION"] as const) {
      expect(adapter.errorShape(code).status).toBe(422);
    }
    expect(adapter.errorShape("ERR_CONFLICT").status).toBe(409);
    for (const code of ["ERR_UPSTREAM", "ERR_TIMEOUT", "ERR_INTERNAL", "ERR_REWRITE_PATH"] as const) {
      const shape = adapter.errorShape(code);
      expect(shape.status).toBe(502);
      expect(JSON.parse(dec.decode(shape.body))).toEqual({ errors: [{ code: 500, desc: "internal_error" }] });
    }
    for (
      const code of [
        "ERR_UPSTREAM",
        "ERR_TIMEOUT",
        "ERR_INSUFFICIENT_FUNDS",
        "ERR_INVALID_AMOUNT",
        "ERR_UNKNOWN_SHAPE",
        "ERR_REWRITE_PATH",
        "ERR_NO_SESSION",
        "ERR_UNAUTHORIZED",
        "ERR_CONFLICT",
        "ERR_INTERNAL",
      ] as const
    ) {
      expect(dec.decode(adapter.errorShape(code).body)).not.toContain("ERR_");
    }
  });
});

describe("bgaming legs", () => {
  test("body builders emit integer wire shapes", () => {
    expect(JSON.parse(dec.decode(bgamingLegs.buildInitBody(123)))).toEqual({
      command: "init",
      extra_data: { round_series_id: 123 },
    });
    expect(JSON.parse(dec.decode(bgamingLegs.buildSpinBody({ bet: 20, roundSeriesId: 123 })))).toEqual({
      command: "spin",
      options: { bet: 20 },
      extra_data: { round_series_id: 123 },
    });
    expect(
      JSON.parse(dec.decode(bgamingLegs.buildPlayBody({ bet: 100, riskLevel: "low", rows: 8, roundSeriesId: 123 }))),
    ).toEqual({
      command: "play",
      options: { bet: 100, risk_level: "low", rows: 8 },
      extra_data: { round_series_id: 123 },
    });
    expect(() => bgamingLegs.buildSpinBody({ bet: 2.5, roundSeriesId: 1 })).toThrow();
  });

  test("defaults follow each game's own ladder; plinko detection is exact", () => {
    expect(bgamingLegs.defaultStakeFor("Plinko")).toBe(100);
    expect(bgamingLegs.defaultStakeFor("Aviamasters")).toBe(50);
    expect(bgamingLegs.defaultStakeFor("BonanzaBillion")).toBe(20);
    expect(bgamingLegs.isPlinkoGame("Plinko")).toBe(true);
    expect(bgamingLegs.isPlinkoGame("BonanzaBillion")).toBe(false);
  });

  test("entry scrape + api rewrite round-trip", () => {
    expect(bgamingLegs.entryUrl("Plinko")).toBe(`${UPSTREAM}/play/Plinko/FUN?server=demo`);
    const html = `<script>window.__OPTIONS__={"api":"${UPSTREAM}/api/Plinko/7/${TOKEN}","csrfTokenHeaderName":"X-CSRF-Token","csrfTokenHeaderValue":"csrf-1","play_token":"${TOKEN}","identifier":"i"};</script>`;
    expect(bgamingLegs.scrapeOptions(html)).toEqual({
      api: `${UPSTREAM}/api/Plinko/7/${TOKEN}`,
      csrfName: "X-CSRF-Token",
      csrfValue: "csrf-1",
    });
    expect(bgamingLegs.scrapeOptions("<html>no options</html>")).toBeNull();
    const rewritten = bgamingLegs.rewriteBgamingApi(html, ORIGIN, "play-1")!;
    expect(rewritten).toContain(`${ORIGIN}/bg/api/Plinko/7/${TOKEN}?playToken=play-1`);
    expect(rewritten).toContain('"csrfTokenHeaderValue":"csrf-1"');
    expect(bgamingLegs.rewriteBgamingApi("<html>no api</html>", ORIGIN, "play-1")).toBeNull();
  });

  test("api rewrite leaves provable-fair and socket urls direct to the provider", () => {
    const html = `<script>window.__OPTIONS__={"api":"${UPSTREAM}/api/Plinko/7/${TOKEN}","provable_fair":{"verify_url":"${UPSTREAM}/api/games/verify"},"websocket_url":"wss://demo.bgaming-network.com:443/cable?currency=FUN"};</script>`;
    const rewritten = bgamingLegs.rewriteBgamingApi(html, ORIGIN, "play-1")!;
    expect(rewritten).toContain(`${ORIGIN}/bg/api/Plinko/7/${TOKEN}?playToken=play-1`);
    // Read-only auxiliaries: the game calls them direct; there is no balance
    // to substitute and nothing to book, so they stay unbrokered.
    expect(rewritten).toContain(`${UPSTREAM}/api/games/verify`);
    expect(rewritten).toContain("wss://demo.bgaming-network.com:443/cable?currency=FUN");
  });

  test("captures need a learned binding; plinko captures play legs", () => {
    const adapter = createBgamingAdapter();
    expect(bgamingLegs.captureSpin(ORIGIN, adapter, "u-legs-1", "Plinko", 100)).toBeNull();
    adapter.parseRound(
      captured("Plinko", { command: "init", extra_data: { round_series_id: 5 } }, { headers: { "X-CSRF-Token": "c" } }),
      upstream({ options: {}, balance: 1 }),
      ctxFor("u-legs-1"),
    );
    const spin = bgamingLegs.captureSpin(ORIGIN, adapter, "u-legs-1", "Plinko", 100, { riskLevel: "high", rows: 12 })!;
    expect(spin.url).toBe(`${ORIGIN}/bg/api/Plinko/${SESSION}/${TOKEN}`);
    expect(JSON.parse(dec.decode(spin.body!))).toEqual({
      command: "play",
      options: { bet: 100, risk_level: "high", rows: 12 },
      extra_data: { round_series_id: 5 },
    });
    expect(spin.headers["X-CSRF-Token"]).toBe("c");
    expect(adapter.match(spin)!.kind).toBe("spin");
  });
});

describe("bgaming registration + catalog", () => {
  test("registry claims bgaming by host and by shape", () => {
    expect(registry.ids()).toContain("bgaming");
    expect(registry.ids()).toContain("thunderkick");
    const claimed = registry.match(captured("Plinko", PLAY_REQ))!;
    expect(claimed.adapter.id).toBe("bgaming");
    expect(claimed.match.kind).toBe("spin");
    const direct = registry.match(captured("BonanzaBillion", SPIN_REQ, { mirror: false }))!;
    expect(direct.adapter.id).toBe("bgaming");
    expect(registry.byHost(captured("BonanzaBillion", SPIN_REQ, { mirror: false }))?.id).toBe("bgaming");
    // Thunderkick legs still route to thunderkick (first claim wins, no cross-talk).
    const tk = registry.match({
      url: `${ORIGIN}/tk/monolith`,
      method: "POST",
      headers: {},
      body: bodyOf({ servicerequests: [{ requesttype: "gs.newgameround" }] }),
    })!;
    expect(tk.adapter.id).toBe("thunderkick");
  });

  test("catalog carries the bgaming rows; lookups resolve all three id forms", () => {
    expect(GAME_CATALOG.length).toBe(6);
    expect(gameBySlug("plinko")!.providerGameId).toBe("Plinko");
    expect(gameByProviderGameId("BonanzaBillion")!.slug).toBe("bonanza-billion");
    expect(gameByProviderGameId("Aviamasters")!.currency).toBe("FUN");
    expect(gameBySlug("esqueleto-explosivo")!.providerId).toBe("thunderkick");
  });
});
