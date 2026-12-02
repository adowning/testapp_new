/**
 * Repository interfaces + in-memory implementations.
 *
 * PostgreSQL is the ONLY production backend (`./postgres.ts`). The in-memory
 * implementations in this file exist for hermetic tests (no database, no
 * network) — the server never boots on them, so there is exactly one source
 * of truth in production and one seam (`createMemoryStores`) in tests.
 */

import { createHash } from "node:crypto";
import { KeyedLock } from "./lock";
import type { Currency, Minor } from "@rgs/shared";

export interface User {
  id: string;
  username: string;
  currency: Currency;
}

/** What the auth layer persists per user. Balances live in the ledger. */
export interface UserRecord {
  id: string;
  username: string;
  secretHash: string;
  currency: Currency;
}

export interface AuthStore {
  findById(id: string): Promise<UserRecord | null>;
  findByUsername(username: string): Promise<UserRecord | null>;
  findByTokenHash(tokenHash: string): Promise<UserRecord | null>;
  createSession(userId: string, tokenHash: string): Promise<void>;
}

export interface PasswordService {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

/**
 * Wallet + ledger.
 *
 * `post` is the ONLY balance mutation path and it is idempotent on
 * `(userId, roundId)`: a replayed round returns the original result with
 * `duplicate: true` instead of moving money twice. This is the backstop for
 * the double-credit hazard even if an adapter's terminal detection misfires.
 */
export interface PostInput {
  roundId: string;
  providerId: string;
  gameId: string;
  anchor: string;
  stakeMinor: Minor;
  winMinor: Minor;
}

export interface PostResult {
  balanceAfter: Minor;
  duplicate: boolean;
  netMinor: Minor;
}

export interface Ledger {
  readonly defaultCurrency: Currency;
  balance(userId: string): Promise<Minor>;
  /**
   * Debit `stakeMinor`, credit `winMinor`. Returns the resulting balance and
   * whether this exact round was already booked.
   */
  post(userId: string, input: PostInput): Promise<PostResult>;
  seen(userId: string, roundId: string): Promise<boolean>;
  /**
   * Serialises money movement for one wallet.
   *
   * Check-balance and settle sit either side of an `await` on upstream, so two
   * concurrent legs can both pass the check and both debit. The gateway wraps
   * its whole handle() in this; see KeyedLock for the mechanism.
   */
  withWallet<T>(userId: string, fn: () => Promise<T>): Promise<T>;
  entries(): Promise<number>;
}

export interface RoundRow {
  userId: string;
  roundId: string;
  providerId: string;
  gameId: string;
  currency: Currency;
  stakeMinor: Minor;
  winMinor: Minor;
  netMinor: Minor;
  balanceAfter: Minor;
  terminal: boolean;
  review?: boolean;
  at: number;
}

export interface RoundLog {
  add(row: RoundRow): Promise<void>;
  forUser(userId: string, limit?: number): Promise<RoundRow[]>;
}

export interface GameSessionRecord {
  id: string;
  userId: string;
  gameSlug: string;
  provider: string;
  status: "open" | "closed";
}

/** One game session per user at a time — mirrors provider single-open rules. */
export interface GameSessionStore {
  closeOpenForUser(userId: string): Promise<boolean>;
  create(userId: string, slug: string, provider: string): Promise<GameSessionRecord>;
  findOpenForUser(userId: string): Promise<GameSessionRecord | null>;
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
}

/* ------------------------------------------------------- in-memory (tests) */

/** Bounded audit memory: oldest booking evicted past this many entries. */
const LEDGER_CAP = 20_000;

export class InMemoryLedger implements Ledger {
  private readonly balances = new Map<string, Minor>();
  private readonly posted = new Map<string, { netMinor: Minor; balanceAfter: Minor }>();
  /** Serialises money movement for one wallet across concurrent awaits. */
  private readonly locks = new KeyedLock();

  constructor(readonly defaultCurrency: Currency = "EUR") {}

  async balance(userId: string): Promise<Minor> {
    return this.balances.get(userId) ?? 0;
  }

  /** Test seam: seed a wallet. Production balances come from Postgres. */
  set(userId: string, minor: Minor): void {
    this.balances.set(userId, minor);
  }

  async post(userId: string, input: PostInput): Promise<PostResult> {
    // Keyed on (userId, roundId), not roundId alone: the round id is chosen by
    // the caller, so a roundId-only key lets any request collide with another
    // player's booking and read back THEIR balanceAfter while debiting nobody.
    const key = `${userId}\t${input.roundId}`;
    const prior = this.posted.get(key);
    if (prior) {
      return { balanceAfter: prior.balanceAfter, duplicate: true, netMinor: prior.netMinor };
    }
    const before = this.balances.get(userId) ?? 0;
    const after = before - input.stakeMinor + input.winMinor;
    if (after < 0) {
      throw Object.assign(new Error(`ledger: insufficient funds for ${userId}`), {
        code: "ERR_INSUFFICIENT_FUNDS",
      });
    }
    const netMinor = input.winMinor - input.stakeMinor;
    this.balances.set(userId, after);
    // Bounded: a demo ledger would otherwise grow this map without limit.
    if (this.posted.size >= LEDGER_CAP) {
      const oldest = this.posted.keys().next().value;
      if (oldest !== undefined) this.posted.delete(oldest);
    }
    this.posted.set(key, { netMinor, balanceAfter: after });
    return { balanceAfter: after, duplicate: false, netMinor };
  }

  async seen(userId: string, roundId: string): Promise<boolean> {
    return this.posted.has(`${userId}\t${roundId}`);
  }

  async withWallet<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    return this.locks.run(userId, fn);
  }

  async entries(): Promise<number> {
    return this.posted.size;
  }
}

export class InMemoryRoundLog implements RoundLog {
  private readonly rows: RoundRow[] = [];
  private static readonly MAX = 500;

  async add(row: RoundRow): Promise<void> {
    this.rows.unshift(row);
    if (this.rows.length > InMemoryRoundLog.MAX) this.rows.length = InMemoryRoundLog.MAX;
  }

  async forUser(userId: string, limit = 50): Promise<RoundRow[]> {
    return this.rows.filter((r) => r.userId === userId).slice(0, limit);
  }
}

export class InMemoryGameSessions implements GameSessionStore {
  private readonly byUser = new Map<string, GameSessionRecord>();

  async closeOpenForUser(userId: string): Promise<boolean> {
    const open = this.byUser.get(userId);
    if (!open || open.status !== "open") return false;
    this.byUser.set(userId, { ...open, status: "closed" });
    return true;
  }

  async create(userId: string, slug: string, provider: string): Promise<GameSessionRecord> {
    const rec: GameSessionRecord = {
      id: newId("gsess"),
      userId,
      gameSlug: slug,
      provider,
      status: "open",
    };
    this.byUser.set(userId, rec);
    return rec;
  }

  async findOpenForUser(userId: string): Promise<GameSessionRecord | null> {
    const rec = this.byUser.get(userId);
    return rec && rec.status === "open" ? rec : null;
  }
}

export const DEMO_USERNAME = "demo";
export const DEMO_PASSWORD = "changeme";
export const DEMO_USER_ID = "usr_demo";
export const DEMO_START_BALANCE = 500_000; // 5,000.00 EUR in minor units

/** Deterministic test-only password hashing (sha256, NOT a KDF). */
export function memoryPasswordHash(password: string): string {
  return `memsha:${createHash("sha256").update(`memory-password:${password}`, "utf8").digest("hex")}`;
}

export function createMemoryPasswords(): PasswordService {
  return {
    hash: async (password: string) => memoryPasswordHash(password),
    verify: async (hash: string, password: string) => hash === memoryPasswordHash(password),
  };
}

export function createMemoryAuth(): AuthStore & {
  users: Map<string, UserRecord>;
  sessions: Map<string, string>;
} {
  const users = new Map<string, UserRecord>([
    [
      DEMO_USER_ID,
      {
        id: DEMO_USER_ID,
        username: DEMO_USERNAME,
        secretHash: memoryPasswordHash(DEMO_PASSWORD),
        currency: "EUR",
      },
    ],
  ]);
  const sessions = new Map<string, string>();
  return {
    users,
    sessions,
    findById: async (id: string) => users.get(id) ?? null,
    findByUsername: async (username: string) =>
      [...users.values()].find((u) => u.username === username) ?? null,
    findByTokenHash: async (tokenHash: string) => {
      const userId = sessions.get(tokenHash);
      if (!userId) return null;
      return users.get(userId) ?? null;
    },
    createSession: async (userId: string, tokenHash: string) => {
      sessions.set(tokenHash, userId);
    },
  };
}

export interface MemoryStores {
  ledger: InMemoryLedger;
  roundLog: InMemoryRoundLog;
  sessions: InMemoryGameSessions;
  authStore: AuthStore;
  passwords: PasswordService;
}

/** Hermetic test seam: every repository in-memory, demo wallet seeded. */
export function createMemoryStores(seedBalance = DEMO_START_BALANCE): MemoryStores {
  const ledger = new InMemoryLedger("EUR");
  ledger.set(DEMO_USER_ID, seedBalance);
  return {
    ledger,
    roundLog: new InMemoryRoundLog(),
    sessions: new InMemoryGameSessions(),
    authStore: createMemoryAuth(),
    passwords: createMemoryPasswords(),
  };
}
