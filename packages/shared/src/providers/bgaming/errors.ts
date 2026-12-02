/**
 * Error & timeout mapping. Every fault class comes back as the provider's
 * own `{errors:[{code,desc}]}` envelope — our `ERR_*` codes never reach the
 * client.
 *
 * Status policy: semantic failures (anything about the request itself) use
 * the observed universal semantic error `422 {code:203, desc:"invalid_options"}`
 * — live probes show off-ladder bets, absurd bets AND bogus commands all
 * answering 422/203, so there is no observed `400/201 unknown_action` row to
 * emit. Transport and internal faults use `502 {code:500}`, conflicts 409.
 */

import type { GatewayErrorCode } from "../../types";

export function errorShape(code: GatewayErrorCode): {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
} {
  const json = (status: number, errorCode: number, desc: string) => ({
    status,
    headers: { "content-type": "application/json" },
    body: new TextEncoder().encode(JSON.stringify({ errors: [{ code: errorCode, desc }] })),
  });
  switch (code) {
    case "ERR_INSUFFICIENT_FUNDS":
    case "ERR_INVALID_AMOUNT":
    case "ERR_UNKNOWN_SHAPE":
    case "ERR_NO_SESSION":
    case "ERR_UNAUTHORIZED":
      return json(422, 203, "invalid_options");
    case "ERR_CONFLICT":
      return json(409, 409, "conflict");
    case "ERR_UPSTREAM":
    case "ERR_TIMEOUT":
    case "ERR_INTERNAL":
    case "ERR_REWRITE_PATH":
      return json(502, 500, "internal_error");
  }
}
