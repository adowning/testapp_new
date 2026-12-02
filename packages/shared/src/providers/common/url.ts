/**
 * Provider-agnostic inbound URL/body helpers.
 *
 * Every adapter parses the same things out of a captured request (host, path,
 * query, JSON or form bodies); this module is the single home so the Nth
 * provider does not grow its own subtly different copies.
 *
 * NOTE on the `@rgs/shared` surface: `hostOf`/`pathOf`/`queryOf` stay exported
 * through `providers/registry` (which re-exports them) and are deliberately
 * NOT star-exported from `providers/common/index` — providing the same names
 * from two star-export chains would make them ambiguous and drop them from the
 * package namespace. Adapters import this module directly (`../common/url`).
 */

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export function queryOf(url: string): URLSearchParams {
  try {
    return new URL(url).searchParams;
  } catch {
    return new URLSearchParams();
  }
}

export function bodyText(body: Uint8Array | string | null): string {
  if (body === null) return "";
  return typeof body === "string" ? body : new TextDecoder().decode(body);
}

/** Lenient JSON decode: null for empty/unparseable bodies, never throws. */
export function tryParseJson(body: Uint8Array | string | null): unknown {
  if (body === null) return null;
  const text = typeof body === "string" ? body : new TextDecoder().decode(body);
  if (text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** One url-encoded form field out of a raw body. */
export function formField(body: Uint8Array | string | null, name: string): string {
  if (body === null) return "";
  for (const pair of bodyText(body).split("&")) {
    const [k, v = ""] = pair.split("=");
    if (k === name) return decodeURIComponent(v.replace(/\+/g, " "));
  }
  return "";
}
