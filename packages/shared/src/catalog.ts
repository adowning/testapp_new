/**
 * Provider + game catalog. Thunderkick first; new providers extend
 * `PROVIDER_IDS` and `GAME_CATALOG` without touching consumers.
 *
 * Two identities per game, kept distinct on purpose:
 * - `slug` — OUR id, used in URLs and sessions.
 * - `providerGameId` — the PROVIDER-side game id (Thunderkick `gameid`).
 */

import type { ProviderId } from "./types";

export const PROVIDER_IDS = ["thunderkick", "bgaming"] as const;

export interface GameInfo {
  /** Our slug, used in URLs and sessions. */
  slug: string;
  providerId: ProviderId;
  /** Provider-side game id (Thunderkick `gameid` query value). */
  providerGameId: string;
  name: string;
  studio: string;
  currency: string;
}

export const THUNDERKICK_GAMES: GameInfo[] = [
  {
    slug: "esqueleto-explosivo",
    providerId: "thunderkick",
    providerGameId: "tk-esqueleto-a",
    name: "Esqueleto Explosivo",
    studio: "Thunderkick",
    currency: "EUR",
  },
  {
    slug: "pink-elephants-2",
    providerId: "thunderkick",
    providerGameId: "tk-s1-g29",
    name: "Pink Elephants 2",
    studio: "Thunderkick",
    currency: "EUR",
  },
  {
    slug: "uncharted-seas",
    providerId: "thunderkick",
    providerGameId: "tk-uncharted",
    name: "1429 Uncharted Seas",
    studio: "Thunderkick",
    currency: "EUR",
  },
];

export const BGAMING_GAMES: GameInfo[] = [
  {
    slug: "bonanza-billion",
    providerId: "bgaming",
    providerGameId: "BonanzaBillion",
    name: "Bonanza Billion",
    studio: "BGaming",
    currency: "FUN",
  },
  {
    slug: "aviamasters",
    providerId: "bgaming",
    providerGameId: "Aviamasters",
    name: "Aviamasters",
    studio: "BGaming",
    currency: "FUN",
  },
  {
    slug: "plinko",
    providerId: "bgaming",
    providerGameId: "Plinko",
    name: "Plinko",
    studio: "BGaming",
    currency: "FUN",
  },
];

export const GAME_CATALOG: GameInfo[] = [...THUNDERKICK_GAMES, ...BGAMING_GAMES];

export function gameBySlug(slug: string): GameInfo | null {
  return GAME_CATALOG.find((g) => g.slug === slug) ?? null;
}

export function gameByProviderGameId(providerGameId: string): GameInfo | null {
  return GAME_CATALOG.find((g) => g.providerGameId === providerGameId) ?? null;
}

export const THUNDERKICK_UPSTREAM_ORIGIN = "https://forfun.thunderkick.com";

/** BGaming demo surface. Demo-only by design — no production host is known. */
export const BGAMING_UPSTREAM_ORIGIN = "https://demo.bgaming-network.com";
