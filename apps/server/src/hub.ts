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
  broadcastBalance(userId: string, balanceMinor: number): void;
  broadcastProgression(
    userId: string,
    payload: { xp: number; level: number; leveledUp: boolean },
  ): void;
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
    broadcastBalance(userId: string, balanceMinor: number): void {
      send(userId, { type: "balance_change", balance: balanceMinor });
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
