/**
 * Server entrypoint. Boots Postgres, then owns the whole HTTP surface:
 *
 * - `/rpc/**` and `/rest/**` — our typed + REST surfaces (`buildRoutes`,
 *   `buildGameRoutes`). `/rest` brokers live provider rounds: session setup,
 *   spins, continues, and spin series.
 * - `/play/:gameId` — the launcher shell for the game iframe.
 * - `/tk/**` and `/bg/**` — the provider-shaped passthroughs the real game
 *   clients talk to. Anything an adapter claims is brokered through the
 *   `Gateway`; anything the adapter doesn't claim is forwarded verbatim
 *   upstream untouched, so assets and telemetry keep working while money
 *   legs are accounted for.
 * - `/notifications` — per-user WS push (balance_change/progression frames).
 *
 * `AppType` is exported for the client's `hc<AppType>` typed client — that
 * export IS the end-to-end type contract.
 */

import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { registry } from "@rgs/shared";
import { authMiddleware, buildApp, type App } from "./app";
import { buildRoutes } from "./routes";
import { buildGameRoutes } from "./gameRoutes";
import { handleSocketMessage, type SocketLike } from "./hub";
import { playShell } from "./play";
import {
  createBunPasswords,
  createPostgresAuth,
  createPostgresGameSessions,
  createPostgresLedger,
  createPostgresProgression,
  createPostgresRoundLog,
  migrate,
  openDb,
  seedDemo,
} from "./postgres";
import { forwardRaw, TransportError } from "./transport";
import type { CapturedRequest } from "@rgs/shared";

/** The type the client builds `hc<AppType>` against. */
export type AppType = ReturnType<typeof buildRoutes>["rpc"];

/** Dev convenience: the vite dev server origin, nothing else. */
function allowLocalHost(origin: string): boolean {
  return /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);
}

const DATABASE_URL = process.env["DATABASE_URL"] ?? "postgres://rgs:rgs@localhost:5432/rgs";
const PORT = Number(process.env["PORT"] ?? 3000);

interface SocketData {
  userId: string;
}

/**
 * Path-embedded token for worker XHR (no Authorization header there):
 * `/tk/t/<playToken>/...` or `/bg/t/<playToken>/...` — survives query
 * appending. Returns the token (if any) and the URL with the `/t/<token>`
 * segment stripped so adapter matching sees the canonical provider path.
 * The ingress prefix is preserved: each adapter localizes its own mirror.
 */
/** Default provider path when a `/t/<token>/` URL carries no remainder. */
const INGRESS_ROOTS: Record<string, string> = { tk: "/monolith", bg: "/api" };

export function stripPathToken(inboundUrl: string): { token: string | null; url: string } {
  let parsed: URL;
  try {
    parsed = new URL(inboundUrl);
  } catch {
    return { token: null, url: inboundUrl };
  }
  const m = /^\/(tk|bg)\/t\/([^/]+)(\/.*|$)/.exec(parsed.pathname);
  if (!m) return { token: null, url: inboundUrl };
  const prefix = m[1]!;
  const token = decodeURIComponent(m[2]!);
  const rest = m[3] || INGRESS_ROOTS[prefix]!;
  return { token, url: `${parsed.origin}/${prefix}${rest}${parsed.search}` };
}

export function buildServer(app: App): Hono {
  const guard = authMiddleware(app);
  const server = new Hono();

  // Reflect the request origin, and only ever alongside credentials when an
  // explicit allow-list is configured. Wildcard + credentials is what lets any
  // page spend this player's wallet, so the default is origin-less CORS.
  const allowedOrigin = process.env["CLIENT_ORIGIN"];
  server.use(
    "*",
    cors({
      // With no allow-list, echo nothing back: cross-origin reads are refused
      // while same-origin calls (our client through vite) work untouched.
      origin: allowedOrigin ?? ((origin: string) => (allowLocalHost(origin) ? origin : null)),
      credentials: allowedOrigin !== undefined,
    }),
  );

  server.get("/health", (c) =>
    c.json({
      ok: true,
      providers: registry.ids(),
      defaultCurrency: app.ledger.defaultCurrency,
    }),
  );

  /* ------------------------------------------------- typed + REST surfaces */

  const { rpc } = buildRoutes(app, guard);
  const rest = buildGameRoutes(app, guard);

  server.route("/rpc", rpc);
  server.route("/rest", rest);

  /* ----------------------------- play shell (boots the real game proxied) */

  server.get("/play/:gameId", guard, playShell(app));

  /* --------------------------------------- provider ingress passthrough */

  /**
   * The real game client posts provider-shaped envelopes at a single URL. Rather
   * than guessing at each shape, we route structurally: every registered adapter
   * gets a chance to claim the request. First claim wins, everything else is
   * forwarded verbatim.
   *
   * Auth comes from `playToken` (query) or the `/t/<token>/` path form, because
   * a cross-origin iframe and its Web Worker can't set headers.
   */
  server.all("/tk/*", providerIngress(app, "tk"));
  server.all("/bg/*", providerIngress(app, "bg"));

  return server;
}

/**
 * Shared game-client ingress for every `/tk/*` and `/bg/*` mirror. The
 * handler is provider-agnostic: `registry.match` claims the leg (or not),
 * the gateway brokers it, and the adapter shapes any fault. One route per
 * ingress prefix, one body for all of them.
 */
function providerIngress(app: App, tag: string) {
  return async (c: Context) => {
    const { token: pathToken, url } = stripPathToken(c.req.url);
    const body = new Uint8Array(await c.req.arrayBuffer());
    const captured: CapturedRequest = {
      url,
      method: c.req.method,
      headers: Object.fromEntries([...c.req.raw.headers].filter(([k]) => k.toLowerCase() !== "host")),
      body: body.byteLength > 0 ? body : null,
    };

    const claimed = registry.match(captured);

    // Unclaimed → verbatim forward. Never invent a booking for a shape we don't
    // understand; assets, telemetry and unknown calls must be untouched.
    if (!claimed) {
      const res = await forwardRaw(captured, {});
      return new Response(res.body as unknown as BodyInit, {
        status: res.status,
        headers: res.headers,
      });
    }

    const { adapter, match } = claimed;

    // Identity comes from a token ONLY. An earlier draft also accepted a bare
    // `?urid=<user id>`, i.e. "I am user X because I said so" — any anonymous
    // request could have settled another player's wallet. Tokens are opaque and
    // server-issued; nothing else is trusted here.
    const user = await app.auth.userForToken(pathToken ?? c.req.query("playToken"));

    // Non-money legs (bootstrap/config/telemetry) don't need a wallet, but they
    // still funnel through the gateway so the round chain stays coherent. Money
    // legs without a resolved user are rejected before anything upstream.
    if (!user) {
      return c.json({ error: "unauthorized" } as const, 401);
    }

    try {
      const result = await app.gateway.handle(captured, adapter, match, user.id);
      return new Response(result.body as unknown as BodyInit, {
        status: result.status,
        headers: result.headers,
      });
    } catch (err) {
      const code = err instanceof TransportError ? err.code : "ERR_INTERNAL";
      // Some fault envelopes are HTTP 200 by provider contract, so log the
      // otherwise-silent failure for the next transient-failure diagnosis.
      console.warn(
        `[${tag}] ${code} path=${new URL(c.req.url).pathname} message=${err instanceof Error ? err.message : String(err)}`,
      );
      const shape = adapter.errorShape(code);
      return new Response(shape.body as unknown as BodyInit, {
        status: shape.status,
        headers: shape.headers,
      });
    }
  };
}

async function boot(): Promise<void> {
  const sql = openDb(DATABASE_URL);
  await migrate(sql);
  const passwords = createBunPasswords();
  await seedDemo(sql, passwords);

  const app = buildApp({
    ledger: createPostgresLedger(sql),
    roundLog: createPostgresRoundLog(sql),
    sessions: createPostgresGameSessions(sql),
    authStore: createPostgresAuth(sql),
    passwords,
    progression: createPostgresProgression(sql),
  });
  const server = buildServer(app);

  Bun.serve<SocketData>({
    port: PORT,
    async fetch(req, wsServer) {
      const url = new URL(req.url);
      if (url.pathname === "/notifications") {
        const token = url.searchParams.get("token");
        const record = token
          ? await app.auth.userForToken(token)
          : null;
        if (!record) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          });
        }
        if (wsServer.upgrade(req, { data: { userId: record.id } })) {
          return undefined as unknown as Response;
        }
        return new Response("upgrade failed", { status: 500 });
      }
      return server.fetch(req);
    },
    websocket: {
      open(ws) {
        app.hub.add(ws.data.userId, ws as unknown as SocketLike);
      },
      close(ws) {
        app.hub.remove(ws.data.userId, ws as unknown as SocketLike);
      },
      message(ws, message) {
        handleSocketMessage(String(message), ws as unknown as SocketLike);
      },
    },
  });
  console.log(`rgs-proxy server on http://localhost:${PORT} (live provider backend)`);
}

if (import.meta.main) {
  await boot();
}
