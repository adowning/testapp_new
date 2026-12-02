/**
 * Session binding for Thunderkick.
 *
 * Why this exists: every `gs.newgameround` / `gs.continuegameround` leg is
 * rejected by the demo backend unless it carries the ids the `gs.getfreesession`
 * bootstrap minted. Verified live by removing one field at a time — dropping
 * ANY of accountid, accounttype, gamesessionid, playerid, playersessionid,
 * clientversion, or gameinstanceid faults the call, and so does
 * `serviceid: "gs.gameservice"` (round legs want plain `"gameservice"`).
 *
 * Normally the game client supplies those ids itself because it saw the
 * bootstrap response. That stops being true when WE open the round — the REST
 * spin endpoint has no game client behind it — so the adapter learns the ids
 * from the bootstrap it brokered and fills in whatever the request lacks.
 */

import { field, numField, strField } from "../../round";
import { isMoneyKind } from "../common/kinds";
import { UserSessionStore } from "../common/sessionStore";
import type { ThunderkickRoute } from "./match";

export interface SessionBinding {
  accountId: string;
  accountType: string;
  gameSessionId: string;
  playerId: string;
  playerSessionId: string;
  clientVersion: string;
  gameInstanceId: string;
  currency: string;
  clientType: number;
  distributionChannel: string;
}

/**
 * Client version sent when the leg carries none. This is the asset build the
 * demo currently serves; a wrong value faults the round.
 */
const DEFAULT_CLIENT_VERSION = "2.49.6";

/** Round legs reject the `gs.`-prefixed service id the bootstrap accepts. */
const ROUND_SERVICE_ID = "gameservice";

/**
 * Mandatory per the remove-one-field probe against the demo backend: dropping
 * `clienttype` or `distributionchannel` faults a round leg exactly like a
 * missing session id does. Both are fixed properties of our own client, so
 * they default here rather than being learned.
 */
const DEFAULT_CLIENT_TYPE = 3;
const DEFAULT_DISTRIBUTION_CHANNEL = "WEB";

/**
 * Learned bindings, keyed by OUR user id.
 *
 * Keyed by user rather than by provider session key on purpose: the bootstrap
 * request carries no player id (the provider mints it and hands it back in the
 * reply), so anything derived from the request — including `RouteMatch.sessionKey` —
 * has nothing to anchor to yet. Our own user id is the one thing that is
 * stable across bootstrap and every later leg for that player.
 */
export class SessionBindings extends UserSessionStore<SessionBinding> {
  constructor() {
    // A binding without the provider-minted player id is useless — every leg
    // we would fill from it still faults — so it is never learned.
    super({ isValid: (binding) => binding.playerId !== "" });
  }
}

/** Reads the binding a `gs.getfreesession` reply handed us, if any. */
export function bindingFromBootstrap(
  route: ThunderkickRoute,
  resBody: unknown,
): SessionBinding | null {
  if (route.kind !== "bootstrap") return null;
  const responses = field(resBody, "serviceresponses");
  const svc = Array.isArray(responses) ? responses[0] : null;
  if (typeof svc !== "object" || svc === null) return null;

  const playerId = strField(svc, "playerid");
  const free = field(svc, "freeplayaccount");
  const session = field(svc, "newsession");
  const accountId = strField(free, "id");
  const gameSessionId = strField(session, "gamesessionid");
  if (!playerId || !accountId || !gameSessionId) return null;

  return {
    accountId,
    accountType: strField(free, "type") || "FREE",
    gameSessionId,
    playerId,
    playerSessionId: strField(svc, "playersessionid"),
    clientVersion: strField(firstRequest(route.parsedBody), "clientversion") || DEFAULT_CLIENT_VERSION,
    // Client-generated "<gameid>-<uuid>". Invented here because a REST spin has
    // no launcher page to supply one; harmless when the game sent its own.
    gameInstanceId: `${route.gameId}-${crypto.randomUUID()}`,
    currency: strField(free, "currencyiso") || "EUR",
    clientType: numField(firstRequest(route.parsedBody), "clienttype") ?? DEFAULT_CLIENT_TYPE,
    distributionChannel:
      strField(firstRequest(route.parsedBody), "distributionchannel") || DEFAULT_DISTRIBUTION_CHANNEL,
  };
}

function firstRequest(parsedBody: unknown): unknown {
  const list = field(parsedBody, "servicerequests");
  return Array.isArray(list) ? list[0] : null;
}

/**
 * Fill in whatever a round leg is missing. Returns null when the leg needs no
 * change, so a healthy game request is forwarded byte-for-byte instead of being
 * re-serialized.
 */
export function applySessionBinding(
  body: Uint8Array | null,
  route: ThunderkickRoute | null,
  binding: SessionBinding | undefined,
): Uint8Array | null {
  if (!body || body.byteLength === 0) return null;
  if (route === null || !isMoneyKind(route.kind)) return null;

  const existing = firstRequest(route.parsedBody);
  if (typeof existing !== "object" || existing === null) return null;
  const target = existing as Record<string, unknown>;

  const needsServiceId =
    target["requesttype"] !== "gs.getfreesession" && target["serviceid"] !== ROUND_SERVICE_ID;
  const missing =
    binding !== undefined &&
    (blank(target["accountid"]) ||
      blank(target["gamesessionid"]) ||
      blank(target["playerid"]) ||
      blank(target["playersessionid"]) ||
      blank(target["accounttype"]) ||
      blank(target["clientversion"]) ||
      blank(target["currencyiso"]) ||
      blank(target["clienttype"]) ||
      blank(target["distributionchannel"]) ||
      blank(target["gameinstanceid"]));

  if (!needsServiceId && !missing) return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
  const list = field(decoded, "servicerequests");
  if (!Array.isArray(list) || typeof list[0] !== "object" || list[0] === null) return null;
  const first = list[0] as Record<string, unknown>;

  if (first["requesttype"] !== "gs.getfreesession") first["serviceid"] = ROUND_SERVICE_ID;
  if (first["operatorid"] !== undefined) first["operatorid"] = String(first["operatorid"]);

  if (binding) {
    if (blank(first["accountid"])) first["accountid"] = binding.accountId;
    if (blank(first["accounttype"])) first["accounttype"] = binding.accountType;
    if (blank(first["gamesessionid"])) first["gamesessionid"] = binding.gameSessionId;
    if (blank(first["playerid"])) first["playerid"] = binding.playerId;
    if (blank(first["playersessionid"])) first["playersessionid"] = binding.playerSessionId;
    if (blank(first["clientversion"])) first["clientversion"] = binding.clientVersion;
    if (blank(first["gameinstanceid"])) first["gameinstanceid"] = binding.gameInstanceId;
    if (blank(first["currencyiso"])) first["currencyiso"] = binding.currency;
    if (blank(first["clienttype"])) first["clienttype"] = binding.clientType;
    if (blank(first["distributionchannel"]))
      first["distributionchannel"] = binding.distributionChannel;
  }
  return new TextEncoder().encode(JSON.stringify(first === null ? {} : decoded));
}

function blank(v: unknown): boolean {
  return v === undefined || v === null || v === "";
}
