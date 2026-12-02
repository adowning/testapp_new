/**
 * Wire contract shared by the typed Hono RPC surface and the REST surface
 * used by games. These zod schemas are the single source of truth: the server
 * validates against them and the client infers its types from the same tree,
 * so a change here breaks the build on both sides instead of at runtime.
 *
 * Amounts crossing this boundary are INTEGER MINOR UNITS (cents) unless the
 * field is explicitly named `*Decimal`.
 */

import { z } from "zod";

/* ------------------------------------------------------------------ shared */

export const ProviderIdSchema = z.string().min(1);
export const CurrencySchema = z.string().length(3).regex(/^[A-Z]{3}$/);
/** Integer minor units — never floats on the wire. */
export const MinorSchema = z.number().int().nonnegative();

export const RoundRefSchema = z.object({
  path: z.string(),
  value: z.string(),
});

export const NormalizedRoundSchema = z.object({
  providerId: ProviderIdSchema,
  gameId: z.string(),
  roundId: z.string(),
  currency: CurrencySchema,
  terminal: z.boolean(),
  stakeMinor: MinorSchema,
  winMinor: MinorSchema,
  anchor: z.string(),
  refs: z.array(RoundRefSchema),
  review: z.boolean().optional(),
  reason: z.string().optional(),
});

export const SettlementSchema = z.object({
  userId: z.string(),
  roundId: z.string(),
  providerId: ProviderIdSchema,
  gameId: z.string(),
  currency: CurrencySchema,
  stakeMinor: MinorSchema,
  winMinor: MinorSchema,
  netMinor: z.number().int(),
  balanceAfter: MinorSchema,
  duplicate: z.boolean(),
});

export const PlayerProgressionSchema = z.object({
  userId: z.string(),
  xp: z.number().int().nonnegative(),
  level: z.number().int().positive(),
  rounds: z.number().int().nonnegative(),
  wageredMinor: MinorSchema,
  wonMinor: MinorSchema,
});

/* -------------------------------------------------------------------- auth */

export const LoginInput = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export const SessionUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  balanceMinor: MinorSchema,
  currency: CurrencySchema,
});

export const LoginOutput = z.object({
  token: z.string(),
  user: SessionUserSchema,
});

export const MeOutput = z.object({ user: SessionUserSchema });

/* ------------------------------------------------------------------- games */

export const GameSchema = z.object({
  id: z.string(),
  name: z.string(),
  studio: z.string(),
  providerId: ProviderIdSchema,
  /** Launcher entry the game iframe loads through our proxy. */
  entry: z.string(),
  width: z.number().int().positive().default(1360),
  height: z.number().int().positive().default(850),
});

export const GameListOutput = z.object({ games: z.array(GameSchema) });

export const OpenSessionInput = z.object({ gameId: z.string().min(1) });

export const OpenSessionOutput = z.object({
  sessionId: z.string(),
  /** Relative URL for the iframe — same origin, goes through the proxy. */
  playUrl: z.string(),
  game: GameSchema,
});

export const CloseSessionOutput = z.object({ closed: z.boolean() });

/* --------------------------------------------------------- gameplay (REST) */

/**
 * Game-originated spin. Games cannot use the typed RPC client, so this is the
 * plain REST shape. The proxy maps it onto the provider adapter, forwards the
 * leg to the live provider backend (the sole source of spin outcomes),
 * settles the ledger from the normalized round, and returns the outcome plus
 * the provider response (balance rewritten to OUR wallet).
 */
export const SpinInput = z.object({
  stakeMinor: MinorSchema.optional(),
  /** Plinko-only: risk level (default `low`). Ignored by slots games. */
  riskLevel: z.enum(["low", "medium", "high"]).optional(),
  /** Plinko-only: board rows 8–16 (default 8). Ignored by slots games. */
  rows: z.number().int().min(8).max(16).optional(),
});

/**
 * Series of live spins: `count` sequential provider rounds at one stake. Each
 * leg settles on its own; the response carries every leg plus the final wallet
 * and progression state.
 */
export const SpinSeriesInput = z.object({
  stakeMinor: MinorSchema.optional(),
  count: z.number().int().min(1).max(25),
  /** Plinko-only: risk level (default `low`). Ignored by slots games. */
  riskLevel: z.enum(["low", "medium", "high"]).optional(),
  /** Plinko-only: board rows 8–16 (default 8). Ignored by slots games. */
  rows: z.number().int().min(8).max(16).optional(),
});

/**
 * Continue an open multi-leg round (e.g. a vanilla respin chain). The
 * `gameroundid` comes from the opener's normalized round; the provider decides
 * the outcome of every continuation leg.
 */
export const ContinueInput = z.object({
  gameroundid: z.string().min(1),
});

/** One settled live leg, as returned by the REST spin surfaces. */
export const LiveLegSchema = z.object({
  round: NormalizedRoundSchema.nullable(),
  booked: z.boolean(),
  duplicate: z.boolean(),
  balanceMinor: MinorSchema,
  progression: z
    .object({ xp: z.number().int().nonnegative(), level: z.number().int().positive(), leveledUp: z.boolean() })
    .nullable(),
  providerResponse: z.unknown(),
});

export const SpinSeriesOutput = z.object({
  legs: z.array(LiveLegSchema),
  balanceMinor: MinorSchema,
  progression: PlayerProgressionSchema,
});

/**
 * Upstream session setup. `force` bypasses the server's cached session and
 * re-brokers bootstrap+config — the recovery path when a live free-play
 * session is spent and every leg faults. Default (absent/false) reuses the
 * cached session exactly as before.
 */
export const SessionSetupInput = z.object({
  force: z.boolean().optional(),
});

/** Upstream session bootstrap result for one user + game. */
export const SessionSetupOutput = z.object({
  gameId: z.string(),
  bootstrapped: z.boolean(),
  configOk: z.boolean(),
});

export const SpinOutput = z.object({
  round: NormalizedRoundSchema,
  settlement: SettlementSchema,
  progression: PlayerProgressionSchema,
});

export const HistoryOutput = z.object({
  rounds: z.array(
    z.object({
      roundId: z.string(),
      providerId: ProviderIdSchema,
      gameId: z.string(),
      currency: CurrencySchema,
      stakeMinor: MinorSchema,
      winMinor: MinorSchema,
      netMinor: z.number().int(),
      balanceAfter: MinorSchema,
      terminal: z.boolean(),
      review: z.boolean().optional(),
      at: z.number(),
    }),
  ),
});

/* ------------------------------------------------------------------ engine */

export const EngineEventOutput = z.object({
  userId: z.string(),
  progression: PlayerProgressionSchema,
  /** Awards applied by this round, for UI feedback. */
  awarded: z.object({
    xp: z.number().int().nonnegative(),
    leveledUp: z.boolean(),
    newLevel: z.number().int().positive(),
  }),
});

export type LoginInputT = z.infer<typeof LoginInput>;
export type SessionUserT = z.infer<typeof SessionUserSchema>;
export type GameT = z.infer<typeof GameSchema>;
export type NormalizedRoundT = z.infer<typeof NormalizedRoundSchema>;
export type SettlementT = z.infer<typeof SettlementSchema>;
export type PlayerProgressionT = z.infer<typeof PlayerProgressionSchema>;
export type SpinOutputT = z.infer<typeof SpinOutput>;
export type HistoryOutputT = z.infer<typeof HistoryOutput>;
