/**
 * Shell handshake protocol: parsing the game's `deferredready` post and
 * building the `launchgame` reply that boots it past LOADING.
 */

import { describe, expect, test } from "bun:test";
import { bootHandshakeFor, launchGameReply, parseBgamingRoundEvent, parseShellMessage, parseThunderkickRoundEvent, startGameCommand } from "../src/lib/gameHandshake";

describe("parseShellMessage", () => {
  test("parses the shell's JSON-string deferredready post", () => {
    const msg = parseShellMessage(
      JSON.stringify({ eventid: "deferredready", data: { gameserviceurl: "http://x/tk/monolith" } }),
    );
    expect(msg).toEqual({
      eventid: "deferredready",
      data: { gameserviceurl: "http://x/tk/monolith" },
    });
  });

  test("accepts an already-object payload", () => {
    expect(parseShellMessage({ eventid: "gamestarted", data: null })).toEqual({
      eventid: "gamestarted",
      data: null,
    });
  });

  test("rejects garbage, non-JSON strings, and missing eventid", () => {
    expect(parseShellMessage(null)).toBeNull();
    expect(parseShellMessage(42)).toBeNull();
    expect(parseShellMessage("not json")).toBeNull();
    expect(parseShellMessage(JSON.stringify({ data: 1 }))).toBeNull();
    expect(parseShellMessage({ eventid: 7 })).toBeNull();
  });
});

describe("launchGameReply", () => {
  test("echoes init data back as a launchgame object", () => {
    const init = { gameserviceurl: "http://x/tk/monolith", gameid: "tk-esqueleto-a" };
    const reply = launchGameReply(init);
    expect(reply.eventid).toBe("launchgame");
    expect(reply.data).toEqual(init);
    // The shell reads message.data.eventid directly: this must be posted as
    // an object, never stringified.
    expect(typeof reply).toBe("object");
  });
});

describe("startGameCommand", () => {
  test("is a bare startgame object like the upstream launcher sends", () => {
    expect(startGameCommand()).toEqual({ eventid: "startgame" });
  });
});

describe("bootHandshakeFor", () => {
  test("thunderkick needs the postMessage dance, bgaming boots itself", () => {
    expect(bootHandshakeFor("thunderkick")).toBe("thunderkick");
    expect(bootHandshakeFor("bgaming")).toBe("none");
    expect(bootHandshakeFor("some-future-provider")).toBe("none");
  });
});

describe("parseThunderkickRoundEvent", () => {
  test("maps the observed lifecycle; interrupts and unseen finish names release", () => {
    expect(parseThunderkickRoundEvent({ eventid: "roundstarted", data: {} })).toBe("roundstarted");
    expect(parseThunderkickRoundEvent({ eventid: "spinstarted", data: {} })).toBe("spinstarted");
    expect(parseThunderkickRoundEvent({ eventid: "spinended", data: {} })).toBe("spinended");
    for (const id of ["skip", "quickstopped", "wpaborted", "wpcomplete", "roundended"]) {
      expect(parseThunderkickRoundEvent({ eventid: id, data: {} })).toBe("finish");
    }
  });

  test("ignores boot, balance, and acceptance traffic", () => {
    for (const id of ["deferredready", "gameinitialized", "gamestarted", "balancechanged", "betchanged", "roundaccepted", "readyforplay", "idlestateentered", "preloaderprogress"]) {
      expect(parseThunderkickRoundEvent({ eventid: id, data: {} })).toBeNull();
    }
  });
});

describe("parseBgamingRoundEvent", () => {
  test("accepts the forwarder's two lifecycle phases, rejects everything else", () => {
    expect(parseBgamingRoundEvent({ eventid: "bgaming-game-event", data: { name: "pre_play" } })).toBe("pre_play");
    expect(parseBgamingRoundEvent({ eventid: "bgaming-game-event", data: { name: "finish_round_animations" } })).toBe(
      "finish_round_animations",
    );
    expect(parseBgamingRoundEvent({ eventid: "bgaming-game-event", data: { name: "balance_update" } })).toBeNull();
    expect(parseBgamingRoundEvent({ eventid: "bgaming-game-event", data: { name: "finish_round_animations", amount: 5 } })).toBe(
      "finish_round_animations",
    );
    expect(parseBgamingRoundEvent({ eventid: "bgaming-game-event", data: null })).toBeNull();
    expect(parseBgamingRoundEvent({ eventid: "deferredready", data: {} })).toBeNull();
  });
});
