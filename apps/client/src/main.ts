/**
 * Vapor boot.
 *
 * `createVaporApp` (not `createApp`) — every SFC in this app compiles in Vue
 * 3.6 Vapor mode, enabled by `vue({ features: { vapor: true } })` in
 * `vite.config.ts`.
 */

import { createVaporApp } from "vue";
import App from "./App.vue";
import "./styles.css";

createVaporApp(App).mount("#app");
