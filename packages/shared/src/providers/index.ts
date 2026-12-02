/**
 * Registry bootstrap: import this module to get every built-in provider.
 * `AdapterRegistry.register` is the only thing a new provider needs.
 */

import { thunderkickAdapter } from "./thunderkick/index";
import { bgamingAdapter } from "./bgaming/index";
import { registry } from "./registry";

registry.register(thunderkickAdapter);
registry.register(bgamingAdapter);

export { registry };
// Shared provider base (anchors, session stores, header hygiene, kind policy,
// rewrite guards) — every adapter builds on this instead of forking it.
export * from "./common";
// Factory (not just the singleton): the opener-stake ledger holds per-round
// state, so tests take a fresh adapter per case.
export { createThunderkickAdapter } from "./thunderkick/index";
export { createBgamingAdapter } from "./bgaming/index";
// BGaming REST leg builders (namespaced — the server's REST surface builds
// provider-shaped legs through these, never inline per-provider bodies).
export * as bgamingLegs from "./bgaming/legs";
export { bgamingBindingFor, type BgamingBinding } from "./bgaming/session";
