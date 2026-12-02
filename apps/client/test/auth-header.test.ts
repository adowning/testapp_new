/**
 * Regression test for the dropped-Authorization-header bug.
 *
 * `hc` reads per-call headers from `args.header` (singular) — a
 * `{ headers: ... }` first arg typechecks but is silently dropped, 401ing
 * every authenticated call from the UI. These tests assert the bearer token
 * actually reaches `fetch` for every authed `api` method.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";

/* ------------------------------------------------------------------ setup */

// Bun has no `localStorage` — minimal in-memory polyfill for the api module.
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

const { api, setToken } = await import("../src/api");

interface SeenCall {
  url: string;
  init: RequestInit;
}

let seen: SeenCall[] = [];
const realFetch = globalThis.fetch;

function authOf(init: RequestInit): string | null {
  return new Headers(init.headers ?? {}).get("authorization");
}

beforeEach(() => {
  seen = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit): Promise<Response> => {
    seen.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;
  setToken("test-token-123");
});

afterEach(() => {
  globalThis.fetch = realFetch;
  setToken(null);
  localStorage.clear();
});

/* ------------------------------------------------------------------ tests */

describe("authed api calls send the Authorization header", () => {
  it("me() sends Bearer token", async () => {
    await api.me();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toContain("/rpc/auth/me");
    expect(authOf(seen[0]?.init ?? {})).toBe("Bearer test-token-123");
  });

  it("openSession() sends Bearer token", async () => {
    await api.openSession("game-1");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toContain("/rpc/sessions");
    expect(authOf(seen[0]?.init ?? {})).toBe("Bearer test-token-123");
  });

  it("closeSession() sends Bearer token", async () => {
    await api.closeSession();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toContain("/rpc/sessions/close");
    expect(authOf(seen[0]?.init ?? {})).toBe("Bearer test-token-123");
  });

  it("progression() sends Bearer token", async () => {
    await api.progression();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toContain("/rpc/player/progression");
    expect(authOf(seen[0]?.init ?? {})).toBe("Bearer test-token-123");
  });

  it("history() sends Bearer token", async () => {
    await api.history();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toContain("/rpc/player/history");
    expect(authOf(seen[0]?.init ?? {})).toBe("Bearer test-token-123");
  });

  it("restFetch() still sends Bearer token (plain-REST path)", async () => {
    const { restFetch } = await import("../src/api");
    await restFetch("/rest/spin/game-1", { method: "POST", body: "{}" });
    expect(seen).toHaveLength(1);
    expect(authOf(seen[0]?.init ?? {})).toBe("Bearer test-token-123");
  });

  it("sends no Authorization header when logged out", async () => {
    setToken(null);
    await api.me();
    expect(seen).toHaveLength(1);
    expect(authOf(seen[0]?.init ?? {})).toBeNull();
  });
});
