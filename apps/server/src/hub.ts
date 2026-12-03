/**
 * WS notification hub: per-user socket sets. Transport-agnostic (any
 * object with send/close); Bun.serve wires real sockets in index.ts.
 *
 * Per-user scoping is load-bearing: a global broadcast would leak every
 * player's balance and XP frames to every connected socket.
 */
export interface SocketLike {
  send(data: string): void;
}

export interface Hub {
  broadcastBalance(userId: string, balanceMinor: number, details?: BalanceDetails): void;
  /**
   * An opener leg landed (stake known, win unknown, nothing settled): the
   * wallet hasn't moved, but the client should show the stake as spent
   * until the terminal leg settles. Lets multi-leg celebrations deduct
   * upfront instead of holding the stale pre-spin balance to the very end.
   */
  broadcastStakeHold(userId: string, payload: StakeHoldDetails): void;
  broadcastProgression(
    userId: string,
    payload: { xp: number; level: number; leveledUp: boolean },
  ): void;
}

/**
 * What the credited round won — lets the client stage the header (deduct the
 * stake at once, count the win in when the game's celebration ends) instead
 * of flashing the full balance the instant the round books. The stake rides
 * along so the client can spot a big win (multiple of stake) and run the
 * long celebration tail for it.
 */
export interface BalanceDetails {
  winMinor: number;
  stakeMinor: number;
  roundId: string;
}

export interface StakeHoldDetails {
  stakeMinor: number;
  roundId: string;
}
export interface HubState extends Hub {
  add(userId: string, ws: SocketLike): void;
  remove(userId: string, ws: SocketLike): void;
  socketCount(userId: string): number;
}

export function createHub(): HubState {
  const byUser = new Map<string, Set<SocketLike>>();

  function send(userId: string, frame: unknown): void {
    const set = byUser.get(userId);
    if (!set) return;
    const data = JSON.stringify(frame);
    for (const ws of set) {
      try {
        ws.send(data);
      } catch {
        // A dead socket must never break broadcast to the others.
      }
    }
  }

  return {
    add(userId: string, ws: SocketLike): void {
      let set = byUser.get(userId);
      if (!set) {
        set = new Set();
        byUser.set(userId, set);
      }
      set.add(ws);
    },
    remove(userId: string, ws: SocketLike): void {
      const set = byUser.get(userId);
      if (!set) return;
      set.delete(ws);
      if (set.size === 0) byUser.delete(userId);
    },
    socketCount(userId: string): number {
      return byUser.get(userId)?.size ?? 0;
    },
    broadcastBalance(userId: string, balanceMinor: number, details?: BalanceDetails): void {
      send(userId, {
        type: "balance_change",
        balance: balanceMinor,
        ...(details
          ? { winMinor: details.winMinor, stakeMinor: details.stakeMinor, roundId: details.roundId }
          : {}),
      });
    },
    broadcastStakeHold(userId: string, payload: StakeHoldDetails): void {
      send(userId, {
        type: "stake_hold",
        stakeMinor: payload.stakeMinor,
        roundId: payload.roundId,
      });
    },
    broadcastProgression(
      userId: string,
      payload: { xp: number; level: number; leveledUp: boolean },
    ): void {
      send(userId, { type: "progression", ...payload });
    },
  };
}

/** A hub that drops every frame — for tests that never open a socket. */
export function createNullHub(): Hub {
  return {
    broadcastBalance(): void {},
    broadcastStakeHold(): void {},
    broadcastProgression(): void {},
  };
}

// Single-socket protocol: the client sends {type:'ping'} heartbeats.
export function handleSocketMessage(data: string, ws: SocketLike): void {
  let frame: unknown;
  try {
    frame = JSON.parse(data);
  } catch {
    return;
  }
  if (
    typeof frame === "object" && frame !== null &&
    (frame as Record<string, unknown>)["type"] === "ping"
  ) {
    try {
      ws.send(JSON.stringify({ type: "pong" }));
    } catch {
      // Client gone — close handler cleans up.
    }
  }
}
