/**
 * Concurrency + identity invariants for the wallet.
 *
 * The gateway checks the balance, then `await`s upstream, then settles — so
 * without serialisation two legs can both see the same balance and both debit.
 */

import { describe, expect, it } from "bun:test";
import { AuthService } from "../src/auth";
import { createMemoryStores, InMemoryLedger } from "../src/store";

function postInput(roundId: string, stakeMinor: number, winMinor: number) {
  return {
    roundId,
    providerId: "thunderkick",
    gameId: "tk-esqueleto-a",
    anchor: `test:${roundId}`,
    stakeMinor,
    winMinor,
  };
}

describe("ledger", () => {
  it("books each (user, round) exactly once, even replayed", async () => {
    const ledger = new InMemoryLedger("EUR");
    ledger.set("u1", 1000);
    const first = await ledger.post("u1", postInput("r1", 100, 50));
    const second = await ledger.post("u1", postInput("r1", 100, 50));
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(await ledger.balance("u1")).toBe(950);
  });

  it("does not let another wallet's round id satisfy the dedupe", async () => {
    // The round id is caller-chosen; sharing it must not share a booking.
    const ledger = new InMemoryLedger("EUR");
    ledger.set("u1", 1000);
    ledger.set("u2", 1000);
    await ledger.post("u1", postInput("shared-round", 100, 0));
    const other = await ledger.post("u2", postInput("shared-round", 100, 0));
    expect(other.duplicate).toBe(false);
    expect(await ledger.balance("u2")).toBe(900);
    expect(await ledger.balance("u1")).toBe(900);
  });

  it("serialises concurrent legs for one wallet so they cannot both win", async () => {
    const ledger = new InMemoryLedger("EUR");
    ledger.set("u1", 1000);

    // Each leg: check, await, then debit the FULL wallet. Unserialised, both
    // checks pass and the balance goes negative.
    const leg = async () =>
      ledger.withWallet("u1", async () => {
        const seen = await ledger.balance("u1");
        await Bun.sleep(1);
        if (seen < 1000) return "refused";
        return (await ledger.post("u1", postInput(crypto.randomUUID(), 1000, 0))).balanceAfter;
      });

    const [a, b] = await Promise.all([leg(), leg()]);
    expect([a, b].sort()).toEqual([0, "refused"]);
    expect(await ledger.balance("u1")).toBe(0);
  });

  it("evicts old bookings instead of growing without bound", async () => {
    const ledger = new InMemoryLedger("EUR");
    ledger.set("u1", 10_000_000);
    for (let i = 0; i < 20_500; i++) await ledger.post("u1", postInput(`r${i}`, 0, 0));
    expect(await ledger.entries()).toBeLessThanOrEqual(20_000);
  });
});

describe("auth", () => {
  function auth() {
    const stores = createMemoryStores();
    return new AuthService(stores.authStore, stores.passwords, stores.ledger);
  }

  it("never resolves identity from a bare user id", async () => {
    const a = auth();
    const { token } = (await a.login("demo", "changeme"))!;
    expect((await a.userForToken(token))?.id).toBe("usr_demo");
    // A user id is not a credential.
    expect(await a.userForToken("usr_demo")).toBeNull();
    expect(await a.userForToken(undefined)).toBeNull();
  });

  it("rejects a wrong password", async () => {
    const a = auth();
    expect(await a.login("demo", "hunter2")).toBeNull();
  });
});
