import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// Pure Vapor app: force every <script setup> SFC into Vapor mode.
// Per-file `<script setup vapor>` markers in src/ keep this explicit
// and working even if the plugin-level flag changes.
export default defineConfig({
  plugins: [
    vue({
      features: {
        vapor: true,
      },
    }),
  ],
})
