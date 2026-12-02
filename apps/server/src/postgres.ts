/**
 * Postgres implementations of the server repositories, over `bun:sql`.
 * Auto-migrates on boot. This is the ONLY production backend — the
 * in-memory doubles in `./store.ts` are for hermetic tests.
 */

import { SQL } from "bun";
import { password as bunPassword } from "bun";
import type { ProgressionState, ProgressionStore } from "@rgs/engine";
import type {
  AuthStore,
  GameSessionRecord,
  GameSessionStore,
  Ledger,
  PasswordService,
  PostInput,
  PostResult,
  RoundLog,
  RoundRow,
  UserRecord,
} from "./store";
import { DEMO_PASSWORD, DEMO_USER_ID, DEMO_USERNAME, newId } from "./store";
import { KeyedLock } from "./lock";
import type { Currency, Minor } from "@rgs/shared";

export type Db = SQL;

export function openDb(url: string): Db {
  return new SQL(url);
}

export async function migrate(sql: Db): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS users(
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    secret_hash TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'EUR',
    balance_cents BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  await sql`CREATE TABLE IF NOT EXISTS sessions(
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ NULL
  )`;
  await sql`CREATE TABLE IF NOT EXISTS game_sessions(
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    game_slug TEXT NOT NULL,
    provider TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at TIMESTAMPTZ NULL
  )`;
  await sql`CREATE TABLE IF NOT EXISTS round_receipts(
    anchor TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    game_id TEXT NOT NULL,
    round_id TEXT NOT NULL,
    stake_minor BIGINT NOT NULL,
    win_minor BIGINT NOT NULL,
    booked_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  // One booking per provider round per user: retries with a fresh requestid
  // (fresh anchor) still collapse to the first booking.
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS round_receipts_round
    ON round_receipts(user_id, provider, round_id)`;
  await sql`CREATE TABLE IF NOT EXISTS round_history(
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    round_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    game_id TEXT NOT NULL,
    currency TEXT NOT NULL,
    stake_minor BIGINT NOT NULL,
    win_minor BIGINT NOT NULL,
    net_minor BIGINT NOT NULL,
    balance_after BIGINT NOT NULL,
    terminal BOOLEAN NOT NULL,
    review BOOLEAN NOT NULL DEFAULT FALSE,
    at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  await sql`CREATE INDEX IF NOT EXISTS round_history_user ON round_history(user_id, at DESC)`;
  await sql`CREATE TABLE IF NOT EXISTS progression(
    user_id TEXT PRIMARY KEY REFERENCES users(id),
    xp INTEGER NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 1,
    rounds INTEGER NOT NULL DEFAULT 0,
    wagered_minor BIGINT NOT NULL DEFAULT 0,
    won_minor BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  await sql`CREATE TABLE IF NOT EXISTS ledger_entries(
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    amount_minor BIGINT NOT NULL,
    anchor TEXT NOT NULL,
    round_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
}

export function createBunPasswords(): PasswordService {
  return {
    hash: (password: string) => bunPassword.hash(password),
    verify: (hash: string, password: string) => bunPassword.verify(password, hash),
  };
}

const DEMO_START_BALANCE = 500_000; // 5,000.00 EUR in minor units

export async function seedDemo(sql: Db, passwords: PasswordService): Promise<void> {
  const existing = await sql`SELECT id FROM users WHERE username = 'demo' LIMIT 1`;
  if (existing.length > 0) return;
  await sql`INSERT INTO users(id, username, secret_hash, currency, balance_cents)
    VALUES(${DEMO_USER_ID}, ${DEMO_USERNAME}, ${await passwords.hash(DEMO_PASSWORD)}, 'EUR', ${DEMO_START_BALANCE})`;
}

interface UserRow {
  id: string;
  username: string;
  secret_hash: string;
  currency: string;
  balance_cents: number | string | bigint;
}

const num = (v: number | string | bigint): number => Number(v);

function toUserRecord(row: UserRow): UserRecord {
  return {
    id: row.id,
    username: row.username,
    secretHash: row.secret_hash,
    currency: row.currency,
  };
}

export function createPostgresAuth(sql: Db): AuthStore {
  return {
    findById: async (id: string) => {
      const rows = await sql`SELECT * FROM users WHERE id = ${id} LIMIT 1`;
      return rows.length > 0 ? toUserRecord(rows[0] as UserRow) : null;
    },
    findByUsername: async (username: string) => {
      const rows = await sql`SELECT * FROM users WHERE username = ${username} LIMIT 1`;
      return rows.length > 0 ? toUserRecord(rows[0] as UserRow) : null;
    },
    findByTokenHash: async (tokenHash: string) => {
      const rows = await sql`SELECT u.* FROM users u
        JOIN sessions s ON s.user_id = u.id
        WHERE s.token_hash = ${tokenHash} AND s.revoked_at IS NULL LIMIT 1`;
      return rows.length > 0 ? toUserRecord(rows[0] as UserRow) : null;
    },
    createSession: async (userId: string, tokenHash: string) => {
      await sql`INSERT INTO sessions(token_hash, user_id) VALUES(${tokenHash}, ${userId})
        ON CONFLICT(token_hash) DO NOTHING`;
    },
  };
}

interface GameSessionRow {
  id: string;
  user_id: string;
  game_slug: string;
  provider: string;
  status: string;
}

const toSession = (r: GameSessionRow): GameSessionRecord => ({
  id: r.id, userId: r.user_id, gameSlug: r.game_slug, provider: r.provider,
  status: r.status === "closed" ? "closed" : "open",
});

export function createPostgresGameSessions(sql: Db): GameSessionStore {
  return {
    closeOpenForUser: async (userId: string) => {
      const rows = await sql`UPDATE game_sessions SET status = 'closed', closed_at = now()
        WHERE user_id = ${userId} AND status = 'open' RETURNING id`;
      return rows.length > 0;
    },
    create: async (userId: string, slug: string, provider: string) => {
      const id = newId("gsess");
      const rows = await sql`INSERT INTO game_sessions(id, user_id, game_slug, provider, status)
        VALUES(${id}, ${userId}, ${slug}, ${provider}, 'open') RETURNING *`;
      return toSession(rows[0] as GameSessionRow);
    },
    findOpenForUser: async (userId: string) => {
      const rows = await sql`SELECT * FROM game_sessions
        WHERE user_id = ${userId} AND status = 'open'
        ORDER BY created_at DESC LIMIT 1`;
      return rows.length > 0 ? toSession(rows[0] as GameSessionRow) : null;
    },
  };
}

// Sentinel: aborts the booking transaction when funds vanished between the
// gateway pre-check and the guarded update (concurrent-spin race).
class InsufficientFundsAbort extends Error {}

export function createPostgresLedger(sql: Db, currency: Currency = "EUR"): Ledger {
  // Per-process serialisation on top of the guarded UPDATE: the database
  // stays correct under concurrency even without it, but serialising avoids
  // burning upstream calls on legs that are doomed to lose the race.
  const locks = new KeyedLock();
  const getBalance = async (userId: string): Promise<Minor> => {
    const rows = await sql`SELECT balance_cents FROM users WHERE id = ${userId} LIMIT 1`;
    return rows.length > 0 ? num((rows[0] as { balance_cents: bigint }).balance_cents) : 0;
  };
  return {
    defaultCurrency: currency,
    balance: getBalance,
    // ONE transaction: receipt insert first (bare ON CONFLICT catches BOTH
    // the anchor PK and the per-round unique index, so same-round retries
    // with fresh anchors still dedupe), then a GUARDED balance update that
    // refuses to overdraw. A lost race aborts the whole transaction — the
    // receipt vanishes with it, so a funded retry can still book.
    post: async (userId: string, input: PostInput): Promise<PostResult> => {
      try {
        const fresh = await sql.begin(async (tx): Promise<PostResult | null> => {
          const ins = await tx`INSERT INTO round_receipts(anchor, user_id, provider, game_id, round_id, stake_minor, win_minor)
            VALUES(${input.anchor}, ${userId}, ${input.providerId}, ${input.gameId}, ${input.roundId}, ${input.stakeMinor}, ${input.winMinor})
            ON CONFLICT DO NOTHING RETURNING anchor`;
          if (ins.length === 0) return null;
          const upd = await tx`UPDATE users
            SET balance_cents = balance_cents - ${input.stakeMinor} + ${input.winMinor}
            WHERE id = ${userId} AND balance_cents >= ${input.stakeMinor}
            RETURNING balance_cents`;
          if (upd.length === 0) throw new InsufficientFundsAbort();
          if (input.stakeMinor !== 0) {
            await tx`INSERT INTO ledger_entries(id, user_id, kind, amount_minor, anchor, round_id)
              VALUES(${newId("entry")}, ${userId}, 'stake', ${-input.stakeMinor}, ${input.anchor}, ${input.roundId})`;
          }
          if (input.winMinor !== 0) {
            await tx`INSERT INTO ledger_entries(id, user_id, kind, amount_minor, anchor, round_id)
              VALUES(${newId("entry")}, ${userId}, 'win', ${input.winMinor}, ${input.anchor}, ${input.roundId})`;
          }
          return {
            balanceAfter: num((upd[0] as { balance_cents: bigint }).balance_cents),
            duplicate: false,
            netMinor: input.winMinor - input.stakeMinor,
          };
        });
        if (fresh) return fresh;
        // Duplicate: the receipt already existed — re-read the authoritative
        // balance and the original net, moving nothing.
        const rows = await sql`SELECT stake_minor, win_minor FROM round_receipts
          WHERE user_id = ${userId} AND provider = ${input.providerId} AND round_id = ${input.roundId} LIMIT 1`;
        const prior = rows[0] as { stake_minor: bigint; win_minor: bigint } | undefined;
        return {
          balanceAfter: await getBalance(userId),
          duplicate: true,
          netMinor: prior ? num(prior.win_minor) - num(prior.stake_minor) : 0,
        };
      } catch (err) {
        if (err instanceof InsufficientFundsAbort) {
          throw Object.assign(new Error(`ledger: insufficient funds for ${userId}`), {
            code: "ERR_INSUFFICIENT_FUNDS",
          });
        }
        throw err;
      }
    },
    seen: async (userId: string, roundId: string): Promise<boolean> => {
      const rows = await sql`SELECT 1 FROM round_receipts
        WHERE user_id = ${userId} AND round_id = ${roundId} LIMIT 1`;
      return rows.length > 0;
    },
    withWallet: async <T>(userId: string, fn: () => Promise<T>): Promise<T> => {
      return locks.run(userId, fn);
    },
    entries: async (): Promise<number> => {
      const rows = await sql`SELECT COUNT(*)::int AS n FROM round_receipts`;
      return num((rows[0] as { n: number }).n);
    },
  };
}

interface HistoryRow {
  round_id: string;
  provider: string;
  game_id: string;
  currency: string;
  stake_minor: number | string | bigint;
  win_minor: number | string | bigint;
  net_minor: number | string | bigint;
  balance_after: number | string | bigint;
  terminal: boolean;
  review: boolean;
  at: Date | string;
}

export function createPostgresRoundLog(sql: Db): RoundLog {
  return {
    add: async (row: RoundRow): Promise<void> => {
      await sql`INSERT INTO round_history(id, user_id, round_id, provider, game_id, currency, stake_minor, win_minor, net_minor, balance_after, terminal, review, at)
        VALUES(${newId("hist")}, ${row.userId}, ${row.roundId}, ${row.providerId}, ${row.gameId}, ${row.currency}, ${row.stakeMinor}, ${row.winMinor}, ${row.netMinor}, ${row.balanceAfter}, ${row.terminal}, ${row.review ?? false}, ${new Date(row.at).toISOString()})`;
    },
    forUser: async (userId: string, limit = 50): Promise<RoundRow[]> => {
      const rows = await sql`SELECT round_id, provider, game_id, currency, stake_minor, win_minor, net_minor, balance_after, terminal, review, at
        FROM round_history WHERE user_id = ${userId} ORDER BY at DESC LIMIT ${limit}`;
      return (rows as HistoryRow[]).map((r) => ({
        userId,
        roundId: r.round_id,
        providerId: r.provider,
        gameId: r.game_id,
        currency: r.currency,
        stakeMinor: num(r.stake_minor),
        winMinor: num(r.win_minor),
        netMinor: num(r.net_minor),
        balanceAfter: num(r.balance_after),
        terminal: r.terminal,
        ...(r.review ? { review: true as const } : {}),
        at: r.at instanceof Date ? r.at.getTime() : Date.parse(String(r.at)),
      }));
    },
  };
}

export function createPostgresProgression(sql: Db): ProgressionStore {
  return {
    load: async (userId: string): Promise<ProgressionState | null> => {
      const rows = await sql`SELECT xp, level, rounds, wagered_minor, won_minor, updated_at
        FROM progression WHERE user_id = ${userId} LIMIT 1`;
      if (rows.length === 0) return null;
      const r = rows[0] as {
        xp: number; level: number; rounds: number;
        wagered_minor: number | string | bigint; won_minor: number | string | bigint;
        updated_at: Date | string;
      };
      return {
        xp: Number(r.xp), level: Number(r.level), rounds: Number(r.rounds),
        wageredMinor: num(r.wagered_minor), wonMinor: num(r.won_minor),
        updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
      };
    },
    // Atomic increment: concurrent rounds cannot lose progression updates.
    recordRound: async (userId: string, delta): Promise<ProgressionState> => {
      const rows = await sql`INSERT INTO progression(user_id, xp, level, rounds, wagered_minor, won_minor, updated_at)
        VALUES(${userId}, ${delta.xpGained}, 1, ${delta.rounds}, ${delta.wageredMinor}, ${delta.wonMinor}, now())
        ON CONFLICT(user_id) DO UPDATE SET
          xp = progression.xp + ${delta.xpGained},
          rounds = progression.rounds + ${delta.rounds},
          wagered_minor = progression.wagered_minor + ${delta.wageredMinor},
          won_minor = progression.won_minor + ${delta.wonMinor},
          updated_at = now()
        RETURNING xp, level, rounds, wagered_minor, won_minor, updated_at`;
      const r = rows[0] as {
        xp: number | string | bigint; level: number; rounds: number | string | bigint;
        wagered_minor: number | string | bigint; won_minor: number | string | bigint;
        updated_at: Date | string;
      };
      return {
        xp: Number(r.xp), level: Number(r.level), rounds: Number(r.rounds),
        wageredMinor: num(r.wagered_minor), wonMinor: num(r.won_minor),
        updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
      };
    },
  };
}
