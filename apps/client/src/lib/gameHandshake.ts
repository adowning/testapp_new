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
 * Boot handshake per provider. Thunderkick shells post `deferredready` and
 * stall on LOADING until the parent answers `launchgame`/`startgame`;
 * BGaming games boot themselves from the rewritten `window.__OPTIONS__` and
 * need no postMessage dance. A new provider adds a ROW; unknown providers
 * default to none — silence never stalls a game that boots itself.
 */
export type BootHandshake = "thunderkick" | "none";

const BOOT_HANDSHAKES = new Map<string, BootHandshake>([
  ["thunderkick", "thunderkick"],
  ["bgaming", "none"],
]);

export function bootHandshakeFor(providerId: string): BootHandshake {
  return BOOT_HANDSHAKES.get(providerId) ?? "none";
}

/**
 * BGaming round-lifecycle timing, as relayed by the shell forwarder (see
 * `play.ts`): `pre_play` when a round starts animating,
 * `finish_round_animations` when its celebration ends. Timing only — the
 * payload carries no amounts, and anything else shaped is rejected.
 */
export type BgamingRoundEvent = "pre_play" | "finish_round_animations";

export function parseBgamingRoundEvent(msg: ShellMessage): BgamingRoundEvent | null {
  if (msg.eventid !== "bgaming-game-event") return null;
  if (typeof msg.data !== "object" || msg.data === null) return null;
  const name = (msg.data as Record<string, unknown>)["name"];
  return name === "pre_play" || name === "finish_round_animations" ? name : null;
}

/**
 * Thunderkick round lifecycle, as the shell relays it (no injection needed —
 * the launcher forwards every unhandled game event to the parent). Observed
 * live: `roundstarted` at click, `spinstarted`/`spinended` per leg,
 * `balancechanged` at click and at response. `roundended`/`wpcomplete` never
 * arrive (vanilla or S1, win or loss), so the panel releases on the last
 * `spinended` plus a tail; the interrupt events (`skip`, `quickstopped`,
 * `wpaborted`) and the never-seen-but-correct finish names release at once.
 */
export type ThunderkickRoundEvent = "roundstarted" | "spinstarted" | "spinended" | "finish";

export function parseThunderkickRoundEvent(msg: ShellMessage): ThunderkickRoundEvent | null {
  switch (msg.eventid) {
    case "roundstarted":
      return "roundstarted";
    case "spinstarted":
      return "spinstarted";
    case "spinended":
      return "spinended";
    case "skip":
    case "quickstopped":
    case "wpaborted":
    case "wpcomplete":
    case "roundended":
      return "finish";
    default:
      return null;
  }
}

/**
 * The start trigger. The real launcher posts `{eventid: "startgame"}` once
 * the game reports `gameinitialized`, then waits for `gamestarted` — without
 * it the game sits initialized forever. No data: upstream sends none.
 */
export function startGameCommand(): { eventid: "startgame" } {
  return { eventid: "startgame" };
}
