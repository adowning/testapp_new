/**
 * Composition root: wires the stores, the progression engine and the
 * gateway together, and owns the auth middleware.
 *
 * Everything here is swappable — route handlers depend on these interfaces,
 * never on concrete singletons. Production boots on Postgres (`./postgres`);
 * tests inject the in-memory doubles (`createMemoryStores`).
 */

import { createMiddleware } from "hono/factory";
import { registry } from "@rgs/shared";
import type { ProgressionStore } from "@rgs/engine";
import { AuthService } from "./auth";
import { createEngine, Engine } from "./engineAdapter";
import { Gateway } from "./gateway";
import { createHub, type HubState } from "./hub";
import { settleRound, type SettleDeps } from "./settle";
import type {
  AuthStore,
  GameSessionStore,
  Ledger,
  PasswordService,
  RoundLog,
} from "./store";
import { forward } from "./transport";

export interface AppStores {
  ledger: Ledger;
  roundLog: RoundLog;
  sessions: GameSessionStore;
  authStore: AuthStore;
  passwords: PasswordService;
  progression: ProgressionStore;
}

export interface App {
  auth: AuthService;
  ledger: Ledger;
  roundLog: RoundLog;
  progression: ProgressionStore;
  engine: Engine;
  sessions: GameSessionStore;
  gateway: Gateway;
  hub: HubState;
  settleDeps: SettleDeps;
}

export function buildApp(stores: AppStores): App {
  const engine = createEngine(stores.progression);
  const auth = new AuthService(stores.authStore, stores.passwords, stores.ledger);
  const hub = createHub();

  const settleDeps: SettleDeps = { ledger: stores.ledger, roundLog: stores.roundLog, engine };
  const gateway = new Gateway({
    ...settleDeps,
    hub,
    transportOverride: forward,
  });

  return {
    auth,
    ledger: stores.ledger,
    roundLog: stores.roundLog,
    progression: stores.progression,
    engine,
    sessions: stores.sessions,
    gateway,
    hub,
    settleDeps,
  };
}

/** Bearer token → user. Games pass the same token as `playToken`. */
export function authMiddleware(app: App) {
  return createMiddleware<{ Variables: { user: import("./store").User; token: string } }>(async (c, next) => {
    const header = c.req.header("authorization");
    const scheme = "Bearer ";
    const headerToken = header?.startsWith(scheme) ? header.slice(scheme.length) : header;
    const token = headerToken ?? c.req.query("playToken");
    const user = token ? await app.auth.userForToken(token) : null;
    if (!user) return c.json({ error: "unauthorized" } as const, 401);
    c.set("user", user);
    c.set("token", token!);
    await next();
  });
}

export { registry, settleRound };
