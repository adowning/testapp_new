/**
 * Game catalog for the proxy, driven by the shared `GAME_CATALOG` typed
 * table. Extend per provider — the `providerId` decides which adapter
 * brokers the game's traffic.
 *
 * RPC stability note: the typed `GameT.id` is the PROVIDER game id
 * (`tk-esqueleto-a`), matching what the adapter reports as `gameId` on every
 * normalized round. Our own `slug` (`esqueleto-explosivo`) is accepted
 * wherever a game is named — lookups match id, slug, or provider game id.
 */

import type { GameT } from "@rgs/shared";
import {
  GAME_CATALOG,
  gameByProviderGameId,
  gameBySlug,
  type GameInfo,
} from "@rgs/shared";

export { GAME_CATALOG, gameByProviderGameId, gameBySlug };
export type { GameInfo };

function toGame(info: GameInfo): GameT {
  return {
    id: info.providerGameId,
    name: info.name,
    studio: info.studio,
    providerId: info.providerId,
    entry: "generic",
    width: 1360,
    height: 850,
  };
}

/** Games this proxy fronts, derived from the shared catalog. */
export const GAMES: readonly GameT[] = GAME_CATALOG.map(toGame);

/** Match an RPC id, a catalog slug, or a provider game id. */
export function findGame(idOrSlug: string): GameT | undefined {
  const direct = GAMES.find((g) => g.id === idOrSlug);
  if (direct) return direct;
  const info = gameBySlug(idOrSlug) ?? gameByProviderGameId(idOrSlug);
  return info ? toGame(info) : undefined;
}

/** Catalog row (slug/provider/currency) for anything named by id or slug. */
export function catalogFor(idOrSlug: string): GameInfo | null {
  const game = findGame(idOrSlug);
  if (!game) return null;
  return gameByProviderGameId(game.id);
}
