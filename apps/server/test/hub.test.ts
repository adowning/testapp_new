/**
 * Hub invariants: per-user scoping (a broadcast must never reach another
 * player's sockets), dead-socket isolation, and the ping/pong heartbeat.
 */

import { describe, expect, it } from "bun:test";
import { createHub, handleSocketMessage, type SocketLike } from "../src/hub";

function socket(frames: string[], dead = false): SocketLike {
  return {
    send(data: string): void {
      if (dead) throw new Error("gone");
      frames.push(data);
    },
  };
}

describe("hub", () => {
  it("scopes broadcasts to one user's sockets", () => {
    const hub = createHub();
    const alice: string[] = [];
    const bob: string[] = [];
    hub.add("alice", socket(alice));
    hub.add("bob", socket(bob));

    hub.broadcastBalance("alice", 12_300);
    hub.broadcastProgression("alice", { xp: 42, level: 2, leveledUp: true });

    expect(alice.length).toBe(2);
    expect(bob.length).toBe(0);
    expect(JSON.parse(alice[0]!)).toEqual({ type: "balance_change", balance: 12_300 });
    expect(JSON.parse(alice[1]!)).toEqual({ type: "progression", xp: 42, level: 2, leveledUp: true });
  });

  it("carries the round win on balance frames when given", () => {
    const hub = createHub();
    const frames: string[] = [];
    hub.add("u1", socket(frames));

    hub.broadcastBalance("u1", 5000, { winMinor: 120, stakeMinor: 100, roundId: "r-9" });
    hub.broadcastBalance("u1", 5000);

    expect(JSON.parse(frames[0]!)).toEqual({
      type: "balance_change",
      balance: 5000,
      winMinor: 120,
      stakeMinor: 100,
      roundId: "r-9",
    });
    expect(JSON.parse(frames[1]!)).toEqual({ type: "balance_change", balance: 5000 });
  });

  it("scopes stake holds to the round's user", () => {
    const hub = createHub();
    const alice: string[] = [];
    const bob: string[] = [];
    hub.add("alice", socket(alice));
    hub.add("bob", socket(bob));

    hub.broadcastStakeHold("alice", { stakeMinor: 100, roundId: "r-1" });

    expect(alice.length).toBe(1);
    expect(bob.length).toBe(0);
    expect(JSON.parse(alice[0]!)).toEqual({
      type: "stake_hold",
      stakeMinor: 100,
      roundId: "r-1",
    });
  });

  it("isolates a dead socket so the others still get the frame", () => {
    const hub = createHub();
    const live: string[] = [];
    hub.add("u1", socket(live));
    hub.add("u1", socket([], true));

    hub.broadcastBalance("u1", 100);

    expect(live.length).toBe(1);
  });

  it("forgets sockets on remove", () => {
    const hub = createHub();
    const frames: string[] = [];
    const ws = socket(frames);
    hub.add("u1", ws);
    expect(hub.socketCount("u1")).toBe(1);
    hub.remove("u1", ws);
    expect(hub.socketCount("u1")).toBe(0);
    hub.broadcastBalance("u1", 100);
    expect(frames.length).toBe(0);
  });

  it("answers ping with pong and ignores garbage", () => {
    const frames: string[] = [];
    const ws = socket(frames);
    handleSocketMessage(JSON.stringify({ type: "ping" }), ws);
    handleSocketMessage("not json", ws);
    handleSocketMessage(JSON.stringify({ type: "bogus" }), ws);
    expect(frames).toEqual([JSON.stringify({ type: "pong" })]);
  });
});
