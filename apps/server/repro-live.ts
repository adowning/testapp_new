import { createMiddleware } from "hono/factory";
import { createMemoryProgressionStore } from "@rgs/engine";
import { buildApp } from "./src/app";
import { buildGameRoutes } from "./src/gameRoutes";
import { createMemoryStores, type User } from "./src/store";

const user: User = { id: "repro-u1", username: "repro-u1", currency: "EUR" };
const stores = createMemoryStores();
stores.ledger.set(user.id, 500_000);
const app = buildApp({
  ledger: stores.ledger,
  roundLog: stores.roundLog,
  sessions: stores.sessions,
  authStore: stores.authStore,
  passwords: stores.passwords,
  progression: createMemoryProgressionStore(),
});
const guard = createMiddleware<{ Variables: { user: User; token: string } }>(
  async (c, next) => {
    c.set("user", user);
    c.set("token", "test-token");
    await next();
  },
);
const routes = buildGameRoutes(app, guard as never);

async function post(path: string, body: unknown) {
  const res = await routes.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, text: text.slice(0, 2000) };
}

console.log("== session ==");
console.log(JSON.stringify(await post("/session/tk-esqueleto-a", {}), null, 2).slice(0, 1000));
console.log("== spin 1 ==");
const s1 = await post("/spin/tk-esqueleto-a", { stakeMinor: 100 });
console.log("status", s1.status);
console.log(JSON.stringify(s1.json, null, 2).slice(0, 3000));
console.log("balance after s1:", await app.ledger.balance(user.id));
console.log("== spin 2 ==");
const s2 = await post("/spin/tk-esqueleto-a", { stakeMinor: 100 });
console.log("status", s2.status);
console.log(JSON.stringify(s2.json, null, 2).slice(0, 3000));
console.log("balance after s2:", await app.ledger.balance(user.id));
