<script setup vapor lang="ts">
/**
 * Login panel — rendered instead of the shell while there is no session.
 * Calls the typed RPC login; errors surface from the store's `state.error`.
 */
import { ref } from "vue";

import { login, state } from "../stores/session";

/** The seed user — matches the server's seeded demo account. */
const DEMO_CREDS = { username: "demo", password: "changeme" } as const;

const username = ref(DEMO_CREDS.username);
const password = ref(DEMO_CREDS.password);

async function submit(): Promise<void> {
  // `login` records the failure in `state.error` — swallow the throw here so
  // the form stays mounted and the message is rendered instead.
  await login(username.value, password.value).catch(() => undefined);
}
</script>

<template>
  <div class="login">
    <form class="card" @submit.prevent="submit">
      <h1>RGS test client</h1>
      <p class="hint">Demo user is prefilled — <code>{{ DEMO_CREDS.username }}</code> / <code>{{ DEMO_CREDS.password }}</code></p>

      <label>
        <span>Username</span>
        <input v-model="username" name="username" autocomplete="username" required />
      </label>

      <label>
        <span>Password</span>
        <input v-model="password" name="password" type="password" autocomplete="current-password" required />
      </label>

      <button class="primary" type="submit" :disabled="state.loading">
        {{ state.loading ? "Signing in…" : "Sign in" }}
      </button>

      <p v-if="state.error !== null" class="error">{{ state.error }}</p>
    </form>
  </div>
</template>

<style scoped>
.login {
  display: grid;
  place-items: center;
  min-height: 100vh;
  padding: 24px;
}

.card {
  display: grid;
  gap: 12px;
  width: min(380px, 100%);
  padding: 24px;
  border: 1px solid #26314a;
  border-radius: 10px;
  background: #111827;
}

h1 {
  margin: 0;
  font-size: 20px;
}

.hint {
  margin: 0;
  color: #94a3b8;
  font-size: 13px;
}

label {
  display: grid;
  gap: 4px;
  font-size: 13px;
  color: #cbd5e1;
}

input {
  padding: 8px 10px;
  border: 1px solid #334060;
  border-radius: 6px;
  background: #0b1120;
  color: #e2e8f0;
  font: inherit;
}

button.primary {
  padding: 10px;
  border: 0;
  border-radius: 6px;
  background: #3b82f6;
  color: white;
  font: inherit;
  cursor: pointer;
}

button.primary:disabled {
  opacity: 0.6;
  cursor: progress;
}

.error {
  margin: 0;
  color: #fca5a5;
  font-size: 13px;
}
</style>
