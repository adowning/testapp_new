/**
 * Error & timeout mapping (06 §9, §12.2). Verified live 2026-11-26: every
 * fault class returns HTTP 200 + `GameServiceErrorResponse` with
 * `error.code: 0` — clients ignore `code`, so we keep it and key on the
 * response classname. One envelope for every fault class; `ERR_*` never
 * reaches the client.
 */

import { createHash } from "node:crypto";
import type { GatewayErrorCode } from "../../core/types";

function nineteenDigits(seed: string): string {
  const hex = createHash("sha256").update(`thunderkick-error:${seed}`, "utf8").digest("hex");
  let digits = "";
  for (const c of hex) digits += String(parseInt(c, 16) % 10);
  while (digits.length < 19) digits += digits;
  return digits.slice(0, 19);
}

export function errorShape(code: GatewayErrorCode): {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
} {
  const body = JSON.stringify({
    classname: "tk.ServerResponse",
    requestid: "0",
    serviceresponses: [
      {
        classname: "tk.gs.rs.e.GameServiceErrorResponse",
        requesttype: "gs.newgameround",
        serviceid: "gameservice",
        error: { classname: "tk.d.ErrorData", code: 0, message: nineteenDigits(code) },
      },
    ],
  });
  return {
    status: 200,
    headers: { "content-type": "application/json" },
    body: new TextEncoder().encode(body),
  };
}
