/**
 * Vite config for the Vapor-mode client.
 *
 * `vue({ features: { vapor: true } })` is what makes `<script setup vapor>`
 * compile to Vapor output — without it every SFC silently falls back to the
 * vdom runtime.
 *
 * The dev server proxies the proxy's own surfaces so the game iframe and every
 * call are same-origin (no CORS fiddling in the browser).
 */

import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

const API_TARGET = process.env["VITE_API_URL"] ?? "http://localhost:3000";

export default defineConfig({
  plugins: [vue({ features: { vapor: true } })],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/rpc": { target: API_TARGET, changeOrigin: true },
      "/rest": { target: API_TARGET, changeOrigin: true },
      "/play": { target: API_TARGET, changeOrigin: true },
      "/tk": { target: API_TARGET, changeOrigin: true },
      "/bg": { target: API_TARGET, changeOrigin: true },
      "/health": { target: API_TARGET, changeOrigin: true },
      "/notifications": { target: API_TARGET, changeOrigin: true, ws: true },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
