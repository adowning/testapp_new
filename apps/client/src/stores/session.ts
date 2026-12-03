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
  emptyStage,
  REST_WIN_DELAY_MS,
  stagePush,
  stageRelease,
  stageRoundFinish,
  stageRoundStart,
  stageShown,
  stageStakeHold,
  stageTailMs,
  STAGE_RELEASE_TIMEOUT_MS,
  TK_BIG_WIN_EXTRA_MS,
  TK_PRESENTATION_TAIL_MS,
  type StageState,
} from "../lib/displayBalance";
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
  /** Header staging: which in-game rounds are animating + any withheld win. */
  stage: StageState;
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
  stage: emptyStage(),
});

export const isAuthed = computed(() => state.token !== null && state.user !== null);

export const selectedGame = computed<GameT | null>(
  () => state.games.find((game) => game.id === state.selectedGameId) ?? null,
);

export const currency = computed(() => state.user?.currency ?? "EUR");

/** The header number: server truth minus any win still animating in-game. */
export const displayBalance = computed(() =>
  state.user === null ? 0 : stageShown(state.user.balanceMinor, state.stage),
);

/* ------------------------------------------------- header balance staging */

let releaseTimer: ReturnType<typeof setTimeout> | null = null;

function clearReleaseTimer(): void {
  if (releaseTimer !== null) {
    clearTimeout(releaseTimer);
    releaseTimer = null;
  }
}

/** Arm the failsafe release (idempotent): a hold without a finish signal still converges. */
function armReleaseTimer(): void {
  if (releaseTimer !== null) return;
  releaseTimer = setTimeout(releaseStage, STAGE_RELEASE_TIMEOUT_MS);
}

/** An in-game round started (`pre_play`/`roundstarted` from the shell). */
export function roundStarted(): void {
  state.stage = stageRoundStart(state.stage);
  clearReleaseTimer();
  releaseTimer = setTimeout(releaseStage, STAGE_RELEASE_TIMEOUT_MS);
}

/** An in-game round finished celebrating: show the held truth, if last. */
export function roundFinished(): void {
  state.stage = stageRoundFinish(state.stage);
  if (state.stage.inflight === 0) clearReleaseTimer();
}

/**
 * Presentation tail (Thunderkick has no animation-end signal): release this
 * `delayMs` after the last leg ends. Each new leg cancels the pending tail;
 * the failsafe release timer from `roundStarted` still bounds everything.
 */
let tailTimer: ReturnType<typeof setTimeout> | null = null;

function clearTailTimer(): void {
  if (tailTimer !== null) {
    clearTimeout(tailTimer);
    tailTimer = null;
  }
}

export function scheduleStagedRelease(delayMs: number): void {
  clearTailTimer();
  tailTimer = setTimeout(() => {
    tailTimer = null;
    roundFinished();
  }, delayMs);
}
/** A Thunderkick leg ended: run the base tail, or the long one on a big win. */
export function tkLegEnded(): void {
  scheduleStagedRelease(stageTailMs(state.stage));
}

export function cancelStagedRelease(): void {
  clearTailTimer();
}

/**
 * REST-panel round timing (no shell events exist here): each spin pairs one
 * start with one delayed finish, so rapid spins converge to the latest truth
 * within the delay past the last response — never a stranded hold.
 */
let restTimer: ReturnType<typeof setTimeout> | null = null;

function clearRestTimer(): void {
  if (restTimer !== null) {
    clearTimeout(restTimer);
    restTimer = null;
  }
}

export function restSpinStart(): void {
  if (restTimer !== null) {
    clearRestTimer();
    roundFinished();
  }
  roundStarted();
}

export function restSpinSettled(delayMs: number = REST_WIN_DELAY_MS): void {
  clearRestTimer();
  restTimer = setTimeout(() => {
    restTimer = null;
    roundFinished();
  }, delayMs);
}

/** Drop all staging and show truth (timeout, panel close, logout, switch). */
export function releaseStage(): void {
  clearReleaseTimer();
  clearTailTimer();
  clearRestTimer();
  state.stage = stageRelease(state.stage);
}

/**
 * Fold a `balance_change` push into the wallet view. The push balance is
 * authoritative settlement output, so it lands directly (no wait for the
 * `loadMe` round-trip); the staging rule then decides whether the header
 * shows it at once or holds the win back for the finish signal. A big-win
 * push stretches a pending Thunderkick tail by the big-win extra.
 */
export function applyPushBalance(
  balanceMinor: number | null,
  winMinor: number | null,
  stakeMinor: number | null = null,
): void {
  if (balanceMinor !== null && state.user !== null) {
    state.user.balanceMinor = balanceMinor;
  }
  state.stage = stagePush(state.stage, winMinor, stakeMinor);
  if (state.stage.big && tailTimer !== null) {
    scheduleStagedRelease(TK_PRESENTATION_TAIL_MS + TK_BIG_WIN_EXTRA_MS);
  }
}
function pushMinor(frame: Record<string, unknown>, key: string): number | null {
  const v = frame[key];
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

/**
 * Fold a `stake_hold` push into the wallet view. Nothing settled (the wallet
 * truth is untouched — no `loadMe` needed), but the opener named the stake,
 * so the header shows it as spent until the terminal `balance_change`
 * replaces the hold with the win staging. Bounds a hold whose round never
 * reports back with the same release timeout as a started round.
 */
export function applyStakeHold(stakeMinor: number | null): void {
  const before = state.stage.heldStake;
  state.stage = stageStakeHold(state.stage, stakeMinor);
  if (state.stage.heldStake !== before) armReleaseTimer();
}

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
    // In-game legs (the iframe's own spin button) book without touching this
    // store, so a push refreshes the wallet AND the history behind it. Data
    // refreshes at once; the header number stages behind any animation.
    const push = frame as Record<string, unknown>;
    applyPushBalance(pushMinor(push, "balance"), pushMinor(push, "winMinor"), pushMinor(push, "stakeMinor"));
    void loadMe().catch(() => undefined);
    void loadHistory().catch(() => undefined);
  } else if (type === "stake_hold") {
    applyStakeHold(pushMinor(frame as Record<string, unknown>, "stakeMinor"));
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
    releaseStage();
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
  releaseStage();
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
  releaseStage();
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
  /** Plinko-only; omitted for slots (server ignores them there). */
  riskLevel?: "low" | "medium" | "high";
  rows?: number;
}

/**
 * Game-shaped spin: plain REST, deliberately not the typed surface. Afterwards
 * wallet and progression are refreshed through `/rpc` so the loyalty engine's
 * output is visible immediately.
 */
export async function spin(gameId: string, request: SpinRequest = {}): Promise<void> {
  state.spinning = true;
  // REST spins stage like in-game ones: the stake deducts at once (the push
  // withholds the win while a round is in flight), then the win counts in
  // on the fixed delay — no shell animation exists to wait for here.
  restSpinStart();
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
    restSpinSettled();
    state.spinning = false;
  }
}
