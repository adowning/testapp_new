/**
 * Upstream header hygiene shared by adapters and the server transport.
 *
 * One strip-list, two call sites: adapters sanitize inside `upstream()` (which
 * preserves the provider's own header casing), the transport sanitizes again
 * at the edge (lowercasing + recomputing content-length). The SET is what must
 * never drift — a hop-by-hop header replayed upstream breaks framing, and an
 * `x-forwarded-for` we add ourselves fingerprints the proxy — so it lives here.
 */

export const HOP_BY_HOP_HEADERS: ReadonlySet<string> = new Set([
  "host",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "proxy-authorization",
  "proxy-authenticate",
  "content-length",
]);

/**
 * Verbatim headers minus hop-by-hop ones. The provider's own content-type is
 * preserved exactly — some spins are JSON carried under form-urlencoded, so
 * "fixing" it upstream would break the game. Never adds `x-forwarded-for`.
 */
export function sanitizeUpstreamHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (HOP_BY_HOP_HEADERS.has(name.toLowerCase())) continue;
    out[name] = value;
  }
  return out;
}
