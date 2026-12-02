/**
 * Provider transport: forwards to the real provider backend, verbatim.
 *
 * Money legs are `singleAttempt` — never retried. Tests that need no network
 * inject a `transportOverride` at the gateway (stubbed upstream bytes): the
 * settle path under test is always the live one.
 */

import {
  BGAMING_UPSTREAM_ORIGIN,
  HOP_BY_HOP_HEADERS,
  registry,
  THUNDERKICK_UPSTREAM_ORIGIN,
} from "@rgs/shared";
import type {
  CapturedRequest,
  GatewayErrorCode,
  UpstreamRequest,
  UpstreamResponse,
} from "@rgs/shared";

/**
 * Encodings `fetch` transparently decodes before we ever see the bytes. When
 * the upstream reply carries one of these, `arrayBuffer()` below is already
 * plaintext — forwarding `content-encoding` would describe bytes we no longer
 * hold, and browsers fail the response with ERR_CONTENT_DECODING_FAILED.
 * Anything else is left alone so an encoding fetch cannot decode still
 * describes the verbatim bytes on the asset path.
 */
const FETCH_DECODED_ENCODINGS = new Set(["gzip", "x-gzip", "deflate", "br"]);

function isFetchDecoded(value: string): boolean {
  const tokens = value
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);
  return tokens.length > 0 && tokens.every((t) => FETCH_DECODED_ENCODINGS.has(t));
}

/** Strip hop-by-hop headers before replaying a request upstream. */
export function sanitizeHeaders(
  headers: Record<string, string>,
  body: Uint8Array | null,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [rawKey, value] of Object.entries(headers)) {
    const key = rawKey.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(key)) continue;
    out[key] = value;
  }
  if (body && body.byteLength > 0 && !("content-length" in out)) {
    out["content-length"] = String(body.byteLength);
  }
  return out;
}

export class TransportError extends Error {
  readonly code: GatewayErrorCode;
  constructor(code: GatewayErrorCode, message: string) {
    super(message);
    this.name = "TransportError";
    this.code = code;
  }
}

export interface TransportOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Forward one upstream request. Throws `TransportError("ERR_TIMEOUT")` on
 * timeout and `TransportError("ERR_UPSTREAM")` on any other failure — callers
 * translate that into the adapter's own fault envelope.
 */
export async function forward(
  req: UpstreamRequest,
  opts: TransportOptions = {},
): Promise<UpstreamResponse> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const doFetch = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch(req.url, {
      method: req.method,
      headers: req.headers,
      ...(req.body && req.body.byteLength > 0 ? { body: req.body as unknown as BodyInit } : {}),
      redirect: "follow",
      signal: controller.signal,
    } as RequestInit);
    const buf = new Uint8Array(await res.arrayBuffer());
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      const key = k.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(key)) return;
      // Stale after fetch's transparent decode — the bytes we forward are
      // already plaintext (verified live: upstream gzip + plain JSON body).
      if (key === "content-encoding" && isFetchDecoded(v)) return;
      // Origin-server fingerprint; we are the server now.
      if (key === "server") return;
      headers[key] = v;
    });
    return { status: res.status, headers, body: buf };
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new TransportError("ERR_TIMEOUT", `upstream timeout after ${timeoutMs}ms`);
    }
    throw new TransportError("ERR_UPSTREAM", e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Hosts we are willing to send an unclaimed request to. Anything else is
 * refused — otherwise an attacker-chosen `Host` turns this proxy into an
 * open relay (SSRF), and worse, "forward to the host it was aimed at" would
 * loop straight back into our own listener.
 */
export function allowedUpstreams(): readonly string[] {
  return registry.all().flatMap((a) => [...a.hosts]);
}

export function isAllowedUpstream(url: string, allowed: readonly string[] = allowedUpstreams()): boolean {
  try {
    return allowed.includes(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Verbatim passthrough for anything no adapter claims.
 *
 * The captured URL is deliberately NOT the target: the game addresses *us*
 * (`/tk/**` is our ingress mirror), so re-forwarding to `req.url` would loop
 * forever. We re-aim at the configured upstream and only accept it when its
 * host belongs to a registered adapter. Bodies are untouched — assets,
 * telemetry and unknown shapes must survive intact.
 */
export async function forwardRaw(
  req: CapturedRequest,
  opts: ForwardRawOptions = {},
): Promise<UpstreamResponse> {
  const url = buildUpstreamUrl(req.url, opts);
  if (!isAllowedUpstream(url, opts.allowedHosts)) {
    throw new TransportError("ERR_UPSTREAM", `refusing to forward to untrusted host: ${url}`);
  }
  return forward(
    {
      url,
      method: req.method,
      headers: sanitizeHeaders(req.headers, req.body),
      body: req.body,
      // Non-money traffic: a dropped image script is worse than a duplicate.
      singleAttempt: false,
    },
    opts,
  );
}

export interface ForwardRawOptions extends TransportOptions {
  /** Base the upstream re-aim on (defaults to the configured upstream base). */
  base?: string;
  /** Override the trusted host set (tests). */
  allowedHosts?: readonly string[];
}

/**
 * Ingress prefix → upstream base it mirrors. Data, not a branch: a new
 * provider adds a row here the way it registers an adapter. Unknown prefixes
 * fall through to the default base below.
 */
const INGRESS_BASES: Record<string, { base: string; root: string }> = {
  tk: { base: THUNDERKICK_UPSTREAM_ORIGIN, root: "/monolith" },
  bg: { base: BGAMING_UPSTREAM_ORIGIN, root: "/api" },
};

/**
 * `/tk/...` / `/bg/...` → the upstream each mirrors. Already-absolute
 * provider URLs pass through unchanged.
 */
function buildUpstreamUrl(inbound: string, opts: ForwardRawOptions): string {
  try {
    const u = new URL(inbound);
    const prefix = /^\/(tk|bg)(\/|$)/.exec(u.pathname)?.[1];
    const row = prefix ? INGRESS_BASES[prefix]! : undefined;
    const stripped = row ? u.pathname.slice(prefix!.length + 1) || row.root : u.pathname;
    const base = opts.base ?? process.env["UPSTREAM_BASE"] ?? row?.base ?? defaultUpstreamBase();
    return `${base}${stripped.startsWith("/") ? stripped : `/${stripped}`}${u.search}`;
  } catch {
    const base = opts.base ?? process.env["UPSTREAM_BASE"] ?? defaultUpstreamBase();
    return `${base}/monolith`;
  }
}

function defaultUpstreamBase(): string {
  const host = allowedUpstreams()[0];
  return host ? `https://${host}` : "https://forfun.thunderkick.com";
}
