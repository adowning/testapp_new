# client — Vue Vapor app

Pure [Vue Vapor Mode](https://github.com/vuejs/core) app (no Virtual DOM).
Vue `3.6.0-rc.13`, Vite 7, TypeScript.

## Run it

```sh
cd client
bun install
bun run dev
```

Then open http://localhost:5173 in a browser.

## Notes

- Every SFC uses `<script setup vapor>` (Composition API only).
- `src/main.ts` boots with `createVaporApp`.
- `vite.config.ts` sets `features.vapor: true`, so all `<script setup>` SFCs compile to Vapor.
- Vapor constraints apply: no Options API, no `getCurrentInstance()`, no `v-memo`, no `@vue:xxx` listeners.
