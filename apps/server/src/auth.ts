/**
 * Auth: opaque bearer tokens in a session table.
 *
 * Deliberately minimal — this is a devtest proxy, not a money-handling auth
 * system. Tokens are stored hashed; the game iframe also gets a `playToken`
 * query param (or path token) that resolves the same way so game-originated
 * traffic is attributable without cookies.
 */

import type { SessionUserT } from "@rgs/shared";
import { sha256Hex } from "@rgs/shared";
import { newId, type AuthStore, type Ledger, type PasswordService, type User } from "./store";

/** Domain-separate token hashes from anything else we sha256. */
export function hashToken(token: string): string {
  return sha256Hex(`rgs-token:${token}`);
}

export class AuthService {
  constructor(
    private readonly store: AuthStore,
    private readonly passwords: PasswordService,
    private readonly ledger: Ledger,
  ) {}

  async login(username: string, password: string): Promise<{ token: string; user: SessionUserT } | null> {
    const record = await this.store.findByUsername(username);
    if (!record || !(await this.passwords.verify(record.secretHash, password))) return null;
    return this.issue({ id: record.id, username: record.username, currency: record.currency });
  }

  async issue(user: User): Promise<{ token: string; user: SessionUserT }> {
    const token = newId("tok");
    await this.store.createSession(user.id, hashToken(token));
    return { token, user: await this.toSessionUser(user) };
  }

  /** Resolve a token to a user, or null when absent/revoked. */
  async userForToken(token: string | undefined | null): Promise<User | null> {
    if (!token) return null;
    const record = await this.store.findByTokenHash(hashToken(token));
    if (!record) return null;
    return { id: record.id, username: record.username, currency: record.currency };
  }

  async byId(id: string): Promise<User | null> {
    const record = await this.store.findById(id);
    if (!record) return null;
    return { id: record.id, username: record.username, currency: record.currency };
  }

  async toSessionUser(user: User): Promise<SessionUserT> {
    return {
      id: user.id,
      username: user.username,
      balanceMinor: await this.ledger.balance(user.id),
      currency: user.currency,
    };
  }

  /** Reads the bearer header or the `playToken` query used by game iframes. */
  static tokenFrom(c: { req: { header(name: string): string | undefined; query(name: string): string | undefined } }): string | undefined {
    const auth = c.req.header("authorization");
    if (auth?.startsWith("Bearer ")) return auth.slice(7);
    const raw = c.req.header("authorization");
    if (raw) return raw;
    return c.req.query("playToken");
  }
}
