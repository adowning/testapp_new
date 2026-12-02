/**
 * Session binding for BGaming — the Thunderkick `session.ts` shape with
 * BGaming's fields.
 *
 * Why this exists: every api leg is only accepted when it carries the
 * session the entry page minted, i.e.
 *   api path        (/api/{Game}/{numericSessionId}/{uuidPlayToken})
 *   X-CSRF-Token    (header, value from `window.__OPTIONS__`)
 *   cookies         (browser jar for the demo host)
 *   round_series_id (body `extra_data`, one id shared across init + all spins)
 * Normally the game client supplies all of these because it scraped the same
 * `__OPTIONS__` object. That stops being true when WE open the round — the
 * REST spin endpoint has no game client behind it — so the adapter learns the
 * session from the init leg it brokered and fills in whatever a later leg
 * lacks. Learned bindings are keyed by OUR user id, exactly like
 * Thunderkick's: the init request carries no player id of its own.
 */

import { field } from "../../round";
import type { CapturedRequest, ProviderAdapter } from "../../types";
import { isMoneyKind } from "../common/kinds";
import { UserSessionStore } from "../common/sessionStore";
import type { BgamingRoute } from "./match";

export interface BgamingBinding {
  /** Provider api path as addressed (`/api/{Game}/{session}/{token}`). */
  apiPath: string;
  sessionId: string;
  playToken: string;
  /** CSRF header name as the entry page spelled it (usually X-CSRF-Token). */
  csrfName: string;
  csrfValue: string;
  /** Raw `Cookie` header value to replay upstream (may be empty in tests). */
  cookie: string;
  roundSeriesId: string;
}

/**
 * Learned bindings, keyed by OUR user id (see the module header for why the
 * provider session key cannot anchor this: at learn time the only stable id
 * across bootstrap and later legs is our own user).
 */
export class BgamingBindings extends UserSessionStore<BgamingBinding> {
  constructor() {
    // A binding without the entry-minted session pair is useless — every leg
    // addressed from it 404s — so it is never learned.
    super({ isValid: (binding) => binding.sessionId !== "" && binding.playToken !== "" });
  }
}

/**
 * Extra capability the BGaming adapter carries so REST leg builders can
 * address the bound session. Capability-checked (never `switch (providerId)`)
 * — adapters without it simply yield undefined.
 */
export interface BgamingSessionAccessor {
  bgamingBindingFor(userId: string): BgamingBinding | undefined;
}

export function bgamingBindingFor(
  adapter: ProviderAdapter,
  userId: string,
): BgamingBinding | undefined {
  const maybe = adapter as Partial<BgamingSessionAccessor>;
  return typeof maybe.bgamingBindingFor === "function"
    ? maybe.bgamingBindingFor(userId)
    : undefined;
}

function headerValue(headers: Record<string, string>, name: string): { name: string; value: string } | null {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name.toLowerCase()) return { name: key, value };
  }
  return null;
}

/**
 * Reads the binding an `init` leg established, if any. The request carries
 * the session (path), the csrf token + cookies (headers) and the series id
 * (body); the response only has to prove the init was accepted — an object
 * with a `balance` and no `errors` envelope. Anything else learns nothing.
 */
export function bindingFromInit(
  route: BgamingRoute,
  req: CapturedRequest,
  resBody: unknown,
): BgamingBinding | null {
  if (route.command !== "init") return null;
  if (typeof resBody !== "object" || resBody === null) return null;
  if (Array.isArray(field(resBody, "errors"))) return null;
  if (field(resBody, "balance") === undefined) return null;

  const csrf = headerValue(req.headers, "x-csrf-token");
  const cookie = headerValue(req.headers, "cookie");
  const extra = field(route.parsedBody, "extra_data");
  const series = typeof extra === "object" && extra !== null
    ? (extra as { round_series_id?: unknown }).round_series_id
    : undefined;
  return {
    apiPath: route.apiPath,
    sessionId: route.sessionId,
    playToken: route.playToken,
    csrfName: csrf?.name ?? "X-CSRF-Token",
    csrfValue: csrf?.value ?? "",
    cookie: cookie?.value ?? "",
    roundSeriesId: typeof series === "number" || typeof series === "string" ? String(series) : "",
  };
}

export interface BoundUpstream {
  headers: Record<string, string>;
  body: Uint8Array | null;
}

/**
 * Fill in whatever a leg is missing from the learned binding: the csrf +
 * cookie headers when absent, and `extra_data.round_series_id` on money legs
 * that omit it. Returns null when the leg needs no change, so a healthy
 * game request is forwarded byte-for-byte instead of being re-serialized.
 * Never overwrites a caller-supplied value, and never invents a stake.
 */
export function applySessionBinding(
  req: CapturedRequest,
  route: BgamingRoute | null,
  binding: BgamingBinding | undefined,
): BoundUpstream | null {
  if (binding === undefined || route === null) return null;

  let headers: Record<string, string> | null = null;
  if (binding.csrfValue !== "" && headerValue(req.headers, binding.csrfName) === null) {
    headers = { ...req.headers, [binding.csrfName]: binding.csrfValue };
  }
  if (binding.cookie !== "" && headerValue(headers ?? req.headers, "cookie") === null) {
    headers = { ...(headers ?? req.headers), Cookie: binding.cookie };
  }

  let body: Uint8Array | null = null;
  if (
    isMoneyKind(route.kind) &&
    binding.roundSeriesId !== "" &&
    req.body &&
    req.body.byteLength > 0
  ) {
    const parsed: unknown = route.parsedBody;
    const extra = field(parsed, "extra_data");
    if (
      (typeof extra !== "object" || extra === null ||
        (extra as { round_series_id?: unknown }).round_series_id === undefined) &&
      typeof parsed === "object" && parsed !== null
    ) {
      let decoded: unknown;
      try {
        decoded = JSON.parse(new TextDecoder().decode(req.body));
      } catch {
        decoded = null;
      }
      if (typeof decoded === "object" && decoded !== null) {
        const obj = decoded as Record<string, unknown>;
        const objExtra = obj["extra_data"];
        if (typeof objExtra === "object" && objExtra !== null) {
          (objExtra as Record<string, unknown>)["round_series_id"] = /^\d+$/.test(binding.roundSeriesId)
            ? Number(binding.roundSeriesId)
            : binding.roundSeriesId;
        } else {
          obj["extra_data"] = {
            round_series_id: /^\d+$/.test(binding.roundSeriesId)
              ? Number(binding.roundSeriesId)
              : binding.roundSeriesId,
          };
        }
        body = new TextEncoder().encode(JSON.stringify(obj));
      }
    }
  }

  if (headers === null && body === null) return null;
  return { headers: headers ?? req.headers, body: body ?? req.body };
}
