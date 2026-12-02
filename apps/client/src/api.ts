/**
 * The typed client. Everything our own UI does goes through `hc<AppType>`, so
 * request bodies, query params and response payloads are the server's own
 * inferred types — change a route on the server and this file breaks the build
 * until it's updated. No hand-written request/response shapes anywhere.
 *
 * Game traffic deliberately does NOT use this: a slot game can't import a
 * typed client, so it talks plain REST at `/rest/**` and `/tk/**` (see
 * `restFetch` below).
 */

import { hc } from "hono/client";
import type { AppType } from "@rgs/server";

const BASE = (import.meta.env["VITE_API_URL"] as string | undefined) ?? window.location.origin;

/** API origin — shared with the notification socket so both hit one host. */
export function apiBase(): string {
  return BASE;
}

export const client = hc<AppType>(`${BASE}/rpc`);

export const TOKEN_KEY = "rgs-token";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null): void {
  if (token === null) localStorage.removeItem(TOKEN_KEY);
  else localStorage.setItem(TOKEN_KEY, token);
}

/**
 * Attach the bearer token to anything that has to be authenticated.
 *
 * NOTE: `hc` reads per-call headers from `args.header` (singular) — see
 * hono's `ClientRequestImpl.fetch` (`...args?.header`) — so this must stay
 * `{ header: ... }`. A `{ headers: ... }` shape typechecks (all hc arg keys
 * are optional) but is silently dropped, 401ing every authed call.
 */
function authorized(): { header: Record<string, string> } {
  const token = getToken();
  return { header: token ? { authorization: `Bearer ${token}` } : {} };
}

export const api = {
  login(username: string, password: string) {
    return client.auth.login.$post({ json: { username, password } });
  },
  me() {
    return client.auth.me.$get(authorized());
  },
  games() {
    return client.games.$get();
  },
  openSession(gameId: string) {
    return client.sessions.$post({ json: { gameId }, ...authorized() });
  },
  closeSession() {
    return client.sessions.close.$post(authorized());
  },
  progression() {
    return client.player.progression.$get(authorized());
  },
  history() {
    return client.player.history.$get(authorized());
  },
  providers() {
    return client.meta.providers.$get();
  },
};


/**
 * Plain REST for anything game-shaped. Deliberately untyped on the wire: this
 * is the surface a slot game (or the `/rest/spin/:gameId` demo trigger) speaks.
 * Returns the raw `Response` — a provider envelope can be anything, and we
 * inspect it rather than pretend to have a type for it.
 */
export async function restFetch(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...authorized().header,
      ...(init.headers ?? {}),
    },
  });
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number = 0,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Anything `hc` returns. Not the DOM `Response` — hono's own `ClientResponse`
 * carries the payload types, so we accept its shape rather than widening to a
 * type that would throw them away.
 */
interface TypedResponse {
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

/** Unwrap an `hc` response, normalising failures to `ApiError`. */
export async function unwrap<T>(res: TypedResponse): Promise<T> {
  if (res.status < 200 || res.status >= 300) throw new ApiError(await res.text(), res.status);
  return (await res.json()) as T;
}

/** Drop the error branches of a route's inferred payload union. */
type Ok<T> = T extends { error: unknown } ? never : T;

/** The success payload an `api` method resolves to. */
export type Payload<F> = F extends (...args: never[]) => Promise<{ json(): Promise<infer J> }>
  ? Ok<J>
  : never;

export type SessionUser = Payload<typeof api.me>["user"];
export type Game = Payload<typeof api.games>["games"][number];
