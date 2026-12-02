/**
 * Fresh-login banner behavior.
 *
 * After a successful login the UI must never open on the red unauthorized
 * banner just because an auxiliary load (progression/history) hit a stale
 * 401 — while genuine failures (bad credentials, 5xx) must stay visible.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";

function installLocalStorage(): void {
  if (typeof localStorage !== "undefined") return;
  const store = new Map<string, string>();
  (globalThis as unknown as Record<string, unknown>)["localStorage"] = {
    getItem: (key: string): string | null => store.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      store.set(key, value);
    },
    removeItem: (key: string): void => {
      store.delete(key);
    },
    clear: (): void => {
      store.clear();
    },
  };
}

installLocalStorage();
process.env["VITE_API_URL"] = "http://127.0.0.1:1";

const { login, state } = await import("../src/stores/session");
const { stopNotificationsSocket } = await import("../src/lib/notifications");
const { setToken } = await import("../src/api");

const realFetch = globalThis.fetch;

const USER = { id: "u1", username: "demo", balanceMinor: 1000, currency: "EUR" };

type RouteHandler = (url: string) => Response | null;

let handler: RouteHandler = () => null;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(() => {
  globalThis.fetch = (async (url: unknown): Promise<Response> => {
    return handler(String(url)) ?? json({ error: "unmocked" }, 500);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  stopNotificationsSocket();
  setToken(null);
  localStorage.clear();
  state.token = null;
  state.user = null;
  state.games = [];
  state.progression = null;
  state.history = [];
  state.error = null;
  state.loading = false;
});

describe("fresh login never shows a stale 401 banner", () => {
  it("login succeeds with no banner when progression/history 401", async () => {
    handler = (url: string): Response | null => {
      if (url.endsWith("/rpc/auth/login")) return json({ token: "tok-1", user: USER });
      if (url.endsWith("/rpc/games")) return json({ games: [] });
      if (url.endsWith("/rpc/player/progression"))
        return new Response("unauthorized", { status: 401 });
      if (url.endsWith("/rpc/player/history")) return new Response("unauthorized", { status: 401 });
      return null;
    };

    await login("demo", "demo");

    expect(state.token).toBe("tok-1");
    expect(state.user?.username).toBe("demo");
    expect(state.error).toBeNull();
  });

  it("genuine failures stay visible: bad credentials still set the banner", async () => {
    handler = (url: string): Response | null => {
      if (url.endsWith("/rpc/auth/login"))
        return new Response("invalid credentials", { status: 401 });
      return null;
    };

    await expect(login("demo", "wrong")).rejects.toThrow();
    expect(state.error).toBe("invalid credentials");
  });

  it("genuine failures stay visible: 5xx on an aux load still sets the banner", async () => {
    handler = (url: string): Response | null => {
      if (url.endsWith("/rpc/auth/login")) return json({ token: "tok-1", user: USER });
      if (url.endsWith("/rpc/games")) return json({ games: [] });
      if (url.endsWith("/rpc/player/progression"))
        return new Response("engine exploded", { status: 500 });
      if (url.endsWith("/rpc/player/history")) return json({ rounds: [] });
      return null;
    };

    await expect(login("demo", "demo")).rejects.toThrow();
    expect(state.token).toBe("tok-1");
    expect(state.error).toBe("engine exploded");
  });
});
