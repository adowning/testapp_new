/**
 * Session store — a hand-rolled reactive module, NOT Pinia.
 *
 * Everything the UI needs lives in one `reactive` object with plain exported
 * accessor functions. There is no router either: `App.vue` renders the login
 * view or the shell based on `isAuthed`, and the slot panel toggles on
 * `selectedGameId`.
 *
 * Money is integer minor units end to end (`balanceMinor`, `wageredMinor`,
 * `stakeMinor`). Formatting happens only in components, via `formatMinor`.
 */

import { computed, reactive } from "vue";
import type { GameT, HistoryOutputT, PlayerProgressionT, SessionUserT } from "@rgs/shared";
import { api, getToken, setToken, restFetch, unwrap, ApiError } from "../api";
import type { Payload } from "../api";
import {
  ensureNotificationsSocket,
  onNotificationFrame,
  stopNotificationsSocket,
} from "../lib/notifications";

export type HistoryRound = HistoryOutputT["rounds"][number];

/** Every payload is inferred from the server route itself — nothing restated. */
type LoginResponse = Payload<typeof api.login>;
type MeResponse = Payload<typeof api.me>;
type GamesResponse = Payload<typeof api.games>;
type OpenSessionResponse = Payload<typeof api.openSession>;
type CloseSessionResponse = Payload<typeof api.closeSession>;
type ProgressionResponse = Payload<typeof api.progression>;
type HistoryResponse = Payload<typeof api.history>;

export interface PlaySession {
  sessionId: string;
  /** Relative to the proxy origin; promoted to absolute for the iframe. */
  playUrl: string;
  gameId: string;
}

export interface SessionState {
  token: string | null;
  user: SessionUserT | null;
  games: readonly GameT[];
  selectedGameId: string | null;
  session: PlaySession | null;
  progression: PlayerProgressionT | null;
  history: readonly HistoryRound[];
  /** Raw provider-shaped spin response, kept for inspection only. */
  lastSpin: string | null;
  loading: boolean;
  spinning: boolean;
  error: string | null;
}

export const state = reactive<SessionState>({
  token: getToken(),
  user: null,
  games: [],
  selectedGameId: null,
  session: null,
  progression: null,
  history: [],
  lastSpin: null,
  loading: false,
  spinning: false,
  error: null,
});

export const isAuthed = computed(() => state.token !== null && state.user !== null);

export const selectedGame = computed<GameT | null>(
  () => state.games.find((game) => game.id === state.selectedGameId) ?? null,
);

export const currency = computed(() => state.user?.currency ?? "EUR");

/* ------------------------------------------------------- realtime refresh */

/**
 * Push frames from `/notifications` refresh the wallet/progression views in
 * place — no spin-time re-fetch needed. Subscribed once per module load; the
 * socket itself is the idempotent singleton.
 */
onNotificationFrame((frame: unknown) => {
  if (state.token === null) return;
  if (typeof frame !== "object" || frame === null) return;
  const type = (frame as Record<string, unknown>)["type"];
  if (type === "balance_change") {
    void loadMe().catch(() => undefined);
  } else if (type === "progression") {
    void loadProgression().catch(() => undefined);
  }
});

function watchLive(): void {
  if (state.token !== null) ensureNotificationsSocket();
}

/* ------------------------------------------------------------------ helpers */

/** Record the failure for the UI, then rethrow as a typed error. */
function fail(err: unknown, fallback: string): never {
  const message = err instanceof Error ? err.message : fallback;
  state.error = message;
  throw err instanceof ApiError ? err : new ApiError(message);
}

function clearError(): void {
  state.error = null;
}

/* -------------------------------------------------------------- auth + boot */

export async function login(username: string, password: string): Promise<void> {
  state.loading = true;
  clearError();
  try {
    const data = await unwrap<LoginResponse>(await api.login(username, password));

    state.token = data.token;
    state.user = data.user;
    setToken(data.token);
    watchLive();
    // A fresh login that just minted a token must never open on a stale 401
    // banner from an auxiliary load — swallow those. Anything else is a
    // genuine failure and still fails visibly via the catch below.
    await Promise.all(
      [loadGames(), loadProgression(), loadHistory()].map((p) =>
        p.catch((err: unknown) => {
          if (err instanceof ApiError && err.status === 401) return;
          throw err;
        }),
      ),
    );
  } catch (err) {
    fail(err, "login failed");
  } finally {
    state.loading = false;
  }
}

export async function logout(): Promise<void> {
  clearError();
  try {
    if (state.token !== null) {
      await unwrap<CloseSessionResponse>(await api.closeSession()).catch(() => undefined);
    }
  } finally {
    stopNotificationsSocket();
    state.token = null;
    state.user = null;
    state.session = null;
    state.selectedGameId = null;
    state.progression = null;
    state.history = [];
    state.lastSpin = null;
    setToken(null);
  }
}

/** Reload everything for an existing token — used on boot and after a spin. */
export async function bootstrap(): Promise<void> {
  if (state.token === null) return;
  state.loading = true;
  clearError();
  try {
    await loadMe();
    watchLive();
    await Promise.all([loadGames(), loadProgression(), loadHistory()]);
  } catch (err) {
    fail(err, "session restore failed");
  } finally {
    state.loading = false;
  }
}

export async function loadMe(): Promise<void> {
  const data = await unwrap<MeResponse>(await api.me());
  state.user = data.user;
}

/* -------------------------------------------------------------------- games */

export async function loadGames(): Promise<void> {
  const data = await unwrap<GamesResponse>(await api.games());
  state.games = data.games;
}

export async function openSession(gameId: string): Promise<void> {
  state.loading = true;
  clearError();
  try {
    const data = await unwrap<OpenSessionResponse>(await api.openSession(gameId));

    state.selectedGameId = gameId;
    state.session = { sessionId: data.sessionId, playUrl: data.playUrl, gameId };
  } catch (err) {
    fail(err, "could not open session");
  } finally {
    state.loading = false;
  }
}

export function closePanel(): void {
  state.selectedGameId = null;
  state.session = null;
  state.lastSpin = null;
}

/* ------------------------------------------------------------------ player */

export async function loadProgression(): Promise<void> {
  state.progression = await unwrap<ProgressionResponse>(await api.progression());
}

export async function loadHistory(): Promise<void> {
  const data = await unwrap<HistoryResponse>(await api.history());
  state.history = data.rounds;
}

export interface SpinRequest {
  /** Whole minor units; omitted when the input is empty (server picks default). */
  stakeMinor?: number;
}

/**
 * Game-shaped spin: plain REST, deliberately not the typed surface. Afterwards
 * wallet and progression are refreshed through `/rpc` so the loyalty engine's
 * output is visible immediately.
 */
export async function spin(gameId: string, request: SpinRequest = {}): Promise<void> {
  state.spinning = true;
  clearError();
  try {
    const res = await restFetch(`/rest/spin/${encodeURIComponent(gameId)}`, {
      method: "POST",
      body: JSON.stringify(request),
    });
    const text = await res.text();
    state.lastSpin = text;
    if (!res.ok) throw new ApiError(text === "" ? `HTTP ${String(res.status)}` : text, res.status);
    await Promise.all([loadMe(), loadProgression(), loadHistory()]);
  } catch (err) {
    fail(err, "spin failed");
  } finally {
    state.spinning = false;
  }
}
