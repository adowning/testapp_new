/**
 * The HTTP surface, split in two on purpose:
 *
 * - `/rpc/**` — our own client's typed surface (Hono RPC). The route tree type
 *   is exported from `index.ts` and the client builds `hc<AppType>` against
 *   it, so request and response types are inferred end to end.
 * - `/rest/**` and `/tk/**` — plain REST for anything a GAME calls. A slot
 *   game cannot import a typed client, so these take and return
 *   provider-shaped payloads and are validated with zod at the edge.
 *
 * Money funnels through `Gateway` → adapter → settle core on both surfaces.
 *
 * NOTE ON SHAPE: `rpc` is built as ONE chain of `.get/.post` calls rather than
 * assembled from sub-apps with `.route()`. Hono's `.route()` types the parent
 * schema as `MergeSchemaPath<SubSchema, Path> | Schema`, and `keyof` over a
 * union collapses to `never` — which silently degrades `hc<AppType>` to
 * `unknown`. Chaining keeps the schema a single object literal, and the client
 * stays fully typed. Keep it chained.
 */

import { Hono } from "hono";
import type { z } from "zod";
import {
  CloseSessionOutput,
  GameListOutput,
  HistoryOutput,
  LoginInput,
  LoginOutput,
  MeOutput,
  OpenSessionInput,
  OpenSessionOutput,
} from "@rgs/shared";
import { registry } from "@rgs/shared";
import type { App } from "./app";
import { catalogFor, findGame, GAMES } from "./games";

type Env = { Variables: { user: import("./store").User; token: string } };

/** Player history page size; the fetch window is wider (see handler). */
const HISTORY_PAGE_SIZE = 50;
const HISTORY_FETCH_LIMIT = 100;

export function buildRoutes(
  app: App,
  authGuard: ReturnType<typeof import("./app").authMiddleware>,
) {
  const rpc = new Hono<Env>()
    .post("/auth/login", async (c) => {
      const parsed = LoginInput.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "bad request" } as const, 400);
      const result = await app.auth.login(parsed.data.username, parsed.data.password);
      if (!result) return c.json({ error: "invalid credentials" } as const, 401);
      return c.json(result satisfies z.infer<typeof LoginOutput>);
    })
    .get("/auth/me", authGuard, async (c) =>
      c.json({ user: await app.auth.toSessionUser(c.get("user")) } satisfies z.infer<typeof MeOutput>),
    )
    .get("/games", (c) => c.json({ games: [...GAMES] } satisfies z.infer<typeof GameListOutput>))
    .post("/sessions", authGuard, async (c) => {
      const parsed = OpenSessionInput.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "bad request" } as const, 400);
      const game = findGame(parsed.data.gameId);
      if (!game) return c.json({ error: "unknown game" } as const, 404);
      const info = catalogFor(game.id);
      if (!info) return c.json({ error: "unknown game" } as const, 404);
      // Single open session per user, mirroring the provider's own rule.
      await app.sessions.closeOpenForUser(c.get("user").id);
      const rec = await app.sessions.create(c.get("user").id, info.slug, info.providerId);
      return c.json({
        sessionId: rec.id,
        playUrl: `/play/${game.id}?playToken=${c.get("token")}`,
        game,
      } satisfies z.infer<typeof OpenSessionOutput>);
    })
    .post("/sessions/close", authGuard, async (c) =>
      c.json({
        closed: await app.sessions.closeOpenForUser(c.get("user").id),
      } satisfies z.infer<typeof CloseSessionOutput>),
    )
    .get("/player/progression", authGuard, async (c) => c.json(await app.engine.get(c.get("user").id)))
    .get("/player/history", authGuard, async (c) => {
      // Player view, not the audit trail: transient intermediate legs logged
      // before their chain settles (non-terminal, stake-0) read as "-0.00 /
      // +0.00" noise in the UI. They stay in the roundLog (and the
      // round_history table) for review; the response only carries settled
      // legs, review filings, and anything with a real stake. Over-fetch keeps
      // the page full past the filtered rows.
      const rows = await app.roundLog.forUser(c.get("user").id, HISTORY_FETCH_LIMIT);
      const rounds = rows
        .filter((r) => r.terminal || r.stakeMinor > 0 || r.review === true)
        .slice(0, HISTORY_PAGE_SIZE);
      return c.json({ rounds } satisfies z.infer<typeof HistoryOutput>);
    })
    .get("/meta/providers", (c) => c.json({ providers: registry.ids() }));

  void authGuard;
  return { rpc };
}

export type RpcRoutes = ReturnType<typeof buildRoutes>["rpc"];
