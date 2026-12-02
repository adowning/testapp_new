/**
 * Ambient declarations for the plain `tsc` pass (the root `bun run typecheck`).
 *
 * `tsc` cannot read `.vue` files, so every SFC import would be unresolved
 * there. `vue-tsc` (the client's own `bun run typecheck`) reads the SFCs
 * natively and does the real checking; this shim only keeps the root pass
 * honest about the fact that a module exists, typed as the Vapor component
 * `createVaporApp` expects.
 */

declare module "*.vue" {
  import type { VaporComponent } from "vue";
  const component: VaporComponent;
  export default component;
}
