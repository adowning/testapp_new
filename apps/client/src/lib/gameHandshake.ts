/**
 * Parent side of the Thunderkick shell boot handshake.
 *
 * Protocol, read from the live `/play` shell source: once its dependencies
 * load, the shell posts `JSON.stringify({eventid: "deferredready", data:
 * initDataObject})` to `window.parent` and starts a 30s `deferred-timeout`.
 * The parent must answer with `{eventid: "launchgame" | "creategame", data:
 * initGameData}` — as an OBJECT, because the shell reads
 * `message.data.eventid` directly (a JSON string would land in the
 * "bridge not set" branch and the game would sit on LOADING forever). The
 * shell then clears its timeout and calls `createGame`.
 *
 * We echo the received init data back verbatim: it already carries our
 * `/tk/monolith?playToken=` service URL from the shell rewrite, and the
 * shell re-attaches its own `handlemessagefunc` on receipt (functions do not
 * survive the JSON round-trip anyway).
 *
 * Pure functions so the protocol is unit-testable without a DOM; GamePanel
 * owns the listener lifecycle and the reply-once guard.
 */

export interface ShellMessage {
  eventid: string;
  data: unknown;
}

/** Parse a shell payload: JSON string from the game, or an object already. */
export function parseShellMessage(raw: unknown): ShellMessage | null {
  let obj: unknown = raw;
  if (typeof obj === "string") {
    try {
      obj = JSON.parse(obj);
    } catch {
      return null;
    }
  }
  if (typeof obj !== "object" || obj === null) return null;
  const eventid = (obj as Record<string, unknown>)["eventid"];
  if (typeof eventid !== "string") return null;
  return { eventid, data: (obj as Record<string, unknown>)["data"] };
}

/** Build the boot reply. Post with `postMessage(reply, frameOrigin)`. */
export function launchGameReply(initData: unknown): { eventid: "launchgame"; data: unknown } {
  return { eventid: "launchgame", data: initData };
}

/**
 * The start trigger. The real launcher posts `{eventid: "startgame"}` once
 * the game reports `gameinitialized`, then waits for `gamestarted` — without
 * it the game sits initialized forever. No data: upstream sends none.
 */
export function startGameCommand(): { eventid: "startgame" } {
  return { eventid: "startgame" };
}
