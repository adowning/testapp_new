/**
 * The play surface: an HTML shell that boots the real provider game client
 * with its service URL pointed at THIS proxy instead of the provider.
 *
 * How it works (per docs/thunderkick.md + the captured launcher page):
 *   upstream shell → `gamelauncher/api/launch/generic/` → the game page, whose
 *   inline `initDataObject` carries `gameserviceurl`, `assetsbaseurl`,
 *   `metricsUrl` and `launcherReportingUrl`. Every monolith call the game makes
 *   must therefore hit our `/tk/**` passthrough, where the adapter brokers the
 *   money legs and rewrites the balance.
 *
 * So we fetch that page and do the minimum surgical rewrite:
 *   - `gameserviceurl` → `${origin}/tk/monolith?playToken=…`   ← the broker
 *   - asset + CDN URLs stay upstream (they are static; no reason to proxy bytes)
 *   - reporting URLs keep working verbatim through `/tk/**`
 *
 * WHY THE TOKEN RIDES IN THE URL: the game's spin requests come from a Web
 * Worker that our injected fetch/XHR patch cannot reach, so no header-based
 * attribution survives. Stamping `?playToken=` into the rewritten
 * `gameserviceurl` makes the worker authenticate natively on every call —
 * headers would silently drop it and every money leg would 401. (The `/tk`
 * route additionally accepts a path-embedded `/t/<token>/` form for callers
 * that mangle query strings.)
 *
 * If the upstream shell can't be fetched (offline, blocked), we fall back to
 * a self-contained shell that boots the same game assets directly.
 */

import { bgamingLegs } from "@rgs/shared";
import { findGame } from "./games";
import type { App } from "./app";

type Env = { Variables: { user: import("./store").User; token: string } };

const UPSTREAM_LAUNCH = "https://forfun.thunderkick.com/gamelauncher/api/launch/generic/";
const PROXY_TIMEOUT_MS = 8_000;

/**
 * Point the game's service URL at our broker. Everything else in
 * `initDataObject` stays byte-identical — we are a proxy, not a reauthor.
 *
 * Substitute the service URL. The upstream page emits `initDataObject` as a
 * loose JS literal — keys are sometimes unquoted — so accept both spellings.
 */
function rewriteInit(src: string, monolithUrl: string, launcherUrl: string): string | null {
  if (!src.includes("gameserviceurl")) return null;
  const key = /"?gameserviceurl"?\s*:\s*"[^"]*"/;
  const launcher = /"?gamelauncherurl"?\s*:\s*"[^"]*"/;
  const out = src.replace(key, `"gameserviceurl": "${monolithUrl}"`);
  return launcher.test(out)
    ? out.replace(launcher, `"gamelauncherurl": "${launcherUrl}"`)
    : out;
}

/**
 * Pin document-relative URLs back at the shell's own CDN game directory.
 *
 * Upstream serves this shell from its CDN game directory, so relative asset
 * paths (sprite sheets, fonts, configs) resolve to CloudFront. Served from
 * our `/play/:gameId` URL they would 404 (single-segment names even hit the
 * guarded `/play/:gameId` route and 401), stalling the preloader forever.
 * The base is derived from the shell's own absolute asset URL — never
 * hardcoded per game or version — and every API URL in the shell is absolute
 * (`gameserviceurl` rewritten above, metrics/launcher upstream), so only
 * asset resolution moves. No match or an existing `<base>` leaves the shell
 * untouched.
 */
export function injectBaseTag(src: string): string {
  if (/<base[\s>]/i.test(src)) return src;
  const m = /https:\/\/[a-z0-9.-]+\.cloudfront\.net\/games\/[^"']+?\/html\//i.exec(src);
  if (!m) return src;
  return src.replace(/<head[^>]*>/i, (head) => `${head}\n<base href="${m[0]}">`);
}

/**
 * The forwarder the BGaming shell carries: the game fans every tracked event
 * to `window.trackGameEventListeners`, so we register one that relays the
 * round lifecycle (`pre_play` … `finish_round_animations`) to the parent
 * frame. Timing only — no amounts cross this channel; the client stages its
 * header against server truth, never against these payloads.
 *
 * Kept dependency-free and exception-proof: the bundle preserves a
 * pre-existing listener array, and a future bundle that drops the hook
 * simply never calls us — degrading to today's instant header (plus the
 * release timeout), never to a broken game.
 */
export const ROUND_EVENT_FORWARDER = `<script>(function(){try{var q=window.trackGameEventListeners=window.trackGameEventListeners||[];q.push(function(t){if(t==="pre_play"||t==="finish_round_animations"){window.parent.postMessage({eventid:"bgaming-game-event",data:{name:t}},"*");}});}catch(e){}})();</script>`;

/**
 * Append the round-event forwarder to a BGaming shell (BGaming shells only —
 * Thunderkick games neither emit these events nor need them). Idempotent:
 * an already-forwarded shell is returned unchanged.
 */
export function injectRoundEventForwarder(src: string): string {
  if (src.includes("bgaming-game-event")) return src;
  return src.includes("</body>")
    ? src.replace("</body>", `${ROUND_EVENT_FORWARDER}</body>`)
    : `${src}${ROUND_EVENT_FORWARDER}`;
}

function fallbackShell(opts: {
  gameId: string;
  playToken: string;
  currency: string;
  balance: number;
  ingress: string;
}): string {
  const init = {
    gameid: opts.gameId,
    operatorid: 2,
    langiso: "en",
    regulator: "DOTCOM",
    playmode: "demo",
    currencyiso: opts.currency,
    gameserviceurl: opts.ingress,
    keepaliveinterval: 240,
    token: opts.playToken,
    playerinfo: { currencyiso: opts.currency, balance: opts.balance },
  };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${opts.gameId} — RGS proxy</title>
<style>
  html,body{margin:0;height:100%;background:#0b0d12;color:#e8ecf5;
    font:14px system-ui,sans-serif;display:grid;place-items:center}
  .box{max-width:560px;padding:24px;border:1px solid #232838;border-radius:12px;background:#11141d}
  code{color:#8fd0ff}
</style></head>
<body>
<div class="box">
  <h2>RGS proxy shell</h2>
  <p>The upstream launcher could not be reached, so this shell exposes the
  negotiated session directly. Every money leg still goes through
  <code>${opts.ingress}</code> on this server.</p>
  <pre>${JSON.stringify(init, null, 2)}</pre>
</div>
</body></html>`;
}

/**
 * One shell fetcher per provider, selected by catalog provider id — a new
 * provider adds a ROW, never a branch here. Each returns the rewritten
 * upstream shell, or null when the upstream cannot be reached (the caller
 * degrades to the self-contained fallback shell, never a 500).
 */
type ShellFetcher = (meta: {
  id: string;
  entry: string;
  providerId: string;
}, playToken: string, origin: string) => Promise<string | null>;

const thunderkickShell: ShellFetcher = async (meta, playToken, origin) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);
  try {
    const upstream = await fetch(UPSTREAM_LAUNCH, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        gameId: meta.id,
        operatorId: "2",
        playMode: "demo",
        device: "desktop",
        entry: meta.entry,
      }).toString(),
      signal: controller.signal,
    });
    const html = await upstream.text();
    // Same-origin now: the iframe reaches /tk/** without CORS games, and the
    // token rides in the query because an iframe can't set headers.
    return rewriteInit(
      html,
      `${origin}/tk/monolith?playToken=${playToken}`,
      `${origin}/tk/`,
    );
  } finally {
    clearTimeout(timer);
  }
};

const bgamingShell: ShellFetcher = async (meta, playToken, origin) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);
  try {
    const upstream = await fetch(bgamingLegs.entryUrl(meta.id), {
      redirect: "follow",
      signal: controller.signal,
    });
    const html = await upstream.text();
    // The game reads its api url from `window.__OPTIONS__`: point it at our
    // `/bg` broker with the token riding alongside (an iframe cannot set
    // headers, same Worker rationale as Thunderkick).
    const reaimed = bgamingLegs.rewriteBgamingApi(html, origin, playToken);
    return reaimed === null ? null : injectRoundEventForwarder(reaimed);
  } finally {
    clearTimeout(timer);
  }
};

const shells = new Map<string, ShellFetcher>([
  ["thunderkick", thunderkickShell],
  ["bgaming", bgamingShell],
]);

const FALLBACK_INGRESS: Record<string, string> = {
  thunderkick: "/tk/monolith",
  bgaming: "/bg/api",
};

export function playShell(app: App) {
  return async (c: any) => {
    const gameId = c.req.param("gameId");
    const meta = findGame(gameId);
    if (!meta) return c.json({ error: "unknown game" } as const, 404);

    const user = c.get("user") as import("./store").User;
    const playToken = String(c.req.query("playToken") ?? "");
    const origin = new URL(c.req.url).origin;

    // Try the real shell. Failure here is not fatal — degrade, don't 500.
    try {
      const rewritten = await shells.get(meta.providerId)?.(meta, playToken, origin);
      if (rewritten) {
        return new Response(injectBaseTag(rewritten), {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
    } catch {
      /* fall through to the self-contained shell */
    }

    const balanceMinor = await app.ledger.balance(user.id);
    return new Response(
      fallbackShell({
        gameId: meta.id,
        playToken,
        currency: user.currency,
        balance: balanceMinor / 100,
        ingress: FALLBACK_INGRESS[meta.providerId] ?? `/play/${meta.id}`,
      }),
      {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      },
    );
  };
}

export type PlayEnv = Env;
