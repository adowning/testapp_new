/**
 * Shared provider base (`providers/common`) + the round/marker seams every
 * future adapter builds on. These pin the extraction contract: Thunderkick's
 * reusable halves moved here verbatim, its anchors/keys stay byte-stable, and
 * the next providers import rather than fork.
 */

import { describe, expect, it } from "bun:test";
import {
  AnchorSequencer,
  assertWinWithinBalance,
  buildProviderAnchor,
  CappedMap,
  cloneJsonObject,
  FUTURE_MARKERS,
  hashSessionParts,
  hasFutureMarkers,
  HOP_BY_HOP_HEADERS,
  hostOf,
  isMoneyKind,
  isRetryableKind,
  numField,
  pathOf,
  providerSessionKey,
  queryOf,
  sanitizeUpstreamHeaders,
  throwRewritePathError,
  UserSessionStore,
} from "@rgs/shared";
import type { RouteKind } from "@rgs/shared";
import { buildAnchor, sessionKeyFor } from "../src/providers/thunderkick/match";
import { bodyText, formField, tryParseJson } from "../src/providers/common/url";

/* ------------------------------------------------------------------ anchor */

describe("common/anchor", () => {
  const parts = {
    providerId: "thunderkick",
    gameId: "tk-esqueleto-a",
    sessionHash: hashSessionParts(["FPI-1", "FPS-1"]),
    leg: "gs.newgameround",
    requestId: "7",
    body: { b: 2, a: 1 },
  };

  it("builds provider:game:session:leg:request:body anchors", () => {
    const anchor = buildProviderAnchor(parts);
    expect(anchor).toMatch(/^thunderkick:tk-esqueleto-a:[0-9a-f]{16}:gs\.newgameround:7:[0-9a-f]{16}$/);
  });

  it("is stable for genuine retries, distinct for distinct spins", () => {
    const retry = buildProviderAnchor({ ...parts, body: { a: 1, b: 2 } });
    expect(retry).toBe(buildProviderAnchor(parts));
    expect(buildProviderAnchor({ ...parts, requestId: "8" })).not.toBe(retry);
    expect(buildProviderAnchor({ ...parts, body: { a: 1, b: 3 } })).not.toBe(retry);
  });

  it("keeps Thunderkick anchors byte-stable across the extraction", () => {
    const route = {
      gameId: parts.gameId,
      playerId: "FPI-1",
      playerSessionId: "FPS-1",
      requestType: "gs.newgameround" as const,
      requestId: "7",
      parsedBody: { b: 2, a: 1 },
    };
    expect(buildAnchor(route)).toBe(buildProviderAnchor(parts));
  });

  it("keys sessions, with a bootstrap form when no session exists yet", () => {
    expect(providerSessionKey("thunderkick", "g", null)).toBe("thunderkick:g:bootstrap");
    expect(providerSessionKey("thunderkick", "g", "")).toBe("thunderkick:g:bootstrap");
    const keyed = providerSessionKey("thunderkick", "g", "abc123");
    expect(keyed).toBe("thunderkick:g:abc123");
    expect(sessionKeyFor("g", "", "")).toBe("thunderkick:g:bootstrap");
    expect(sessionKeyFor("g", "FPI-1", "FPS-1")).toMatch(/^thunderkick:g:[0-9a-f]{32}$/);
  });

  it("sequences identical bodies per session for providers without attempt ids", () => {
    const seq = new AnchorSequencer();
    expect(seq.sequencedAnchor("base", "s1")).toBe("base#1");
    expect(seq.sequencedAnchor("base", "s1")).toBe("base#2");
    expect(seq.sequencedAnchor("base", "s2")).toBe("base#1");
    const tiny = new AnchorSequencer(2);
    tiny.next("a");
    tiny.next("b");
    tiny.next("c");
    expect(tiny.size).toBe(2);
  });
});

/* ------------------------------------------------------------ sessionStore */

describe("common/sessionStore", () => {
  it("evicts oldest-first at capacity and keeps first writes on setIfAbsent", () => {
    const map = new CappedMap<string, number>(2);
    map.set("a", 1);
    map.set("b", 2);
    map.set("c", 3);
    expect([...map.keys()]).toEqual(["b", "c"]);
    map.setIfAbsent("b", 99);
    expect(map.get("b")).toBe(2);
    // Updating an existing key must not evict a neighbour.
    map.set("b", 20);
    expect([...map.keys()]).toEqual(["b", "c"]);
  });

  it("learns per-user bindings, rejecting empty users and invalid bindings", () => {
    const store = new UserSessionStore<{ playerId: string }>({
      isValid: (b) => b.playerId !== "",
    });
    store.learn("", { playerId: "FPI-1" });
    store.learn("u1", { playerId: "" });
    expect(store.size).toBe(0);
    store.learn("u1", { playerId: "FPI-1" });
    expect(store.get("u1")).toEqual({ playerId: "FPI-1" });
    expect(store.get("nobody")).toBeUndefined();
  });

  it("caps users FIFO", () => {
    const store = new UserSessionStore<number>({ cap: 2 });
    store.learn("a", 1);
    store.learn("b", 2);
    store.learn("c", 3);
    expect(store.size).toBe(2);
    expect(store.get("a")).toBeUndefined();
    expect(store.get("c")).toBe(3);
  });
});

/* ----------------------------------------------------------------- headers */

describe("common/headers", () => {
  it("strips the ten hop-by-hop headers case-insensitively, keeps the rest", () => {
    expect(HOP_BY_HOP_HEADERS.size).toBe(10);
    const out = sanitizeUpstreamHeaders({
      Host: "x",
      "Content-Length": "5",
      Connection: "keep-alive",
      "content-type": "application/x-www-form-urlencoded",
      "X-Custom": "kept",
    });
    expect(out).toEqual({
      "content-type": "application/x-www-form-urlencoded",
      "X-Custom": "kept",
    });
    expect("x-forwarded-for" in out).toBe(false);
  });
});

/* ------------------------------------------------------------------- kinds */

describe("common/kinds", () => {
  it("routes money and retries exactly", () => {
    const kinds: RouteKind[] = [
      "bootstrap",
      "config",
      "spin",
      "settle",
      "telemetry",
      "ws-handshake",
      "ws-frame",
    ];
    expect(kinds.filter(isMoneyKind)).toEqual(["spin", "settle"]);
    expect(kinds.filter(isRetryableKind)).toEqual(["bootstrap", "config"]);
  });
});

/* ----------------------------------------------------------------- rewrite */

describe("common/rewrite", () => {
  it("rejects wins the wallet cannot cover, accepts the rest", () => {
    try {
      assertWinWithinBalance(200, 100);
      expect.unreachable("win > balance must throw");
    } catch (e) {
      expect((e as { code?: string }).code).toBe("ERR_INVALID_AMOUNT");
    }
    expect(() => assertWinWithinBalance(100, 100)).not.toThrow();
    expect(() => assertWinWithinBalance(0, 0)).not.toThrow();
    expect(() => assertWinWithinBalance(1.5, 100)).toThrow();
  });

  it("clones before patching and throws outside the allow-list", () => {
    const body = { nested: { amount: "1.00" } };
    const clone = cloneJsonObject(body);
    expect(clone).toEqual(body);
    expect(clone).not.toBe(body);
    expect(cloneJsonObject(null)).toEqual({});
    expect(cloneJsonObject(42)).toEqual({});
    try {
      throwRewritePathError("outcome.wins");
      expect.unreachable("unknown path must throw");
    } catch (e) {
      expect((e as { code?: string }).code).toBe("ERR_REWRITE_PATH");
    }
  });
});

/* ------------------------------------------------- markers + fields + url */

describe("shared round seams", () => {
  it("fails closed on populated bonus markers, ignores empty/absent ones", () => {
    expect(hasFutureMarkers({ super_spin: true })).toBe(true);
    expect(hasFutureMarkers({ purchased_feature: { kinds: 1 } })).toBe(true);
    expect(hasFutureMarkers({ freespin_buy: 10000 })).toBe(true);
    expect(hasFutureMarkers({ purchased_feature: {} })).toBe(false);
    expect(hasFutureMarkers({ freespins: 0 })).toBe(false);
    expect(hasFutureMarkers({ freespins: 2 })).toBe(true);
    expect(FUTURE_MARKERS["purchased_feature"]).toBe(true);
  });

  it("reads numeric fields without casts", () => {
    expect(numField({ clienttype: 3 }, "clienttype")).toBe(3);
    expect(numField({ clienttype: "3" }, "clienttype")).toBeNull();
    expect(numField({}, "clienttype")).toBeNull();
  });

  it("keeps one URL/body surface (registry re-exports the helpers)", () => {
    expect(hostOf("https://ForFun.Thunderkick.com/monolith?x=1")).toBe("forfun.thunderkick.com");
    expect(hostOf("not a url")).toBe("");
    expect(pathOf("https://h/tk/monolith")).toBe("/tk/monolith");
    expect(queryOf("https://h/p?playToken=abc").get("playToken")).toBe("abc");
    expect(bodyText(new TextEncoder().encode("a=1"))).toBe("a=1");
    expect(bodyText(null)).toBe("");
    expect(tryParseJson('{"a":1}')).toEqual({ a: 1 });
    expect(tryParseJson("nope")).toBeNull();
    expect(tryParseJson(null)).toBeNull();
    expect(formField("gameId=tk-x&z=1", "gameId")).toBe("tk-x");
    expect(formField(null, "gameId")).toBe("");
  });
});
