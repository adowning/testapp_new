<script setup vapor lang="ts">
/**
 * Root shell.
 *
 * No router: `isAuthed` decides between the login view and the app shell, and
 * `selectedGameId` decides whether the slot panel is open. Everything reads
 * from the hand-rolled store module.
 */
import { onMounted } from "vue";
import AppHeader from "./components/AppHeader.vue";
import GameGrid from "./components/GameGrid.vue";
import GamePanel from "./components/GamePanel.vue";
import HistoryPanel from "./components/HistoryPanel.vue";
import LoginView from "./components/LoginView.vue";
import ProgressionPanel from "./components/ProgressionPanel.vue";
import {
  bootstrap,
  closePanel,
  currency,
  displayBalance,
  isAuthed,
  logout,
  openSession,
  selectedGame,
  state,
} from "./stores/session";

onMounted(() => {
  void bootstrap().catch(() => undefined);
});

function onSelect(gameId: string): void {
  void openSession(gameId).catch(() => undefined);
}

function onLogout(): void {
  void logout().catch(() => undefined);
}
</script>

<template>
  <LoginView v-if="!isAuthed" />

  <div v-else class="shell">
    <AppHeader
      v-if="state.user !== null"
      :user="state.user"
      :progression="state.progression"
      :display-balance-minor="displayBalance"
      @logout="onLogout"
    />

    <main class="main">
      <p v-if="state.error !== null" class="banner">{{ state.error }}</p>

      <GameGrid :games="state.games" :selected-id="state.selectedGameId" @select="onSelect" />

      <div class="columns">
        <GamePanel
          v-if="selectedGame !== null && state.session !== null"
          :game="selectedGame"
          :session="state.session"
          @close="closePanel"
        />

        <div class="side">
          <ProgressionPanel :progression="state.progression" :currency="currency" />
          <HistoryPanel :rounds="state.history" :currency="currency" />
        </div>
      </div>
    </main>
  </div>
</template>

<style scoped>
.shell {
  min-height: 100vh;
}

.main {
  display: grid;
  gap: 16px;
  padding: 16px 20px;
}

.banner {
  margin: 0;
  padding: 8px 12px;
  border: 1px solid #7f1d1d;
  border-radius: 8px;
  background: #2a1113;
  color: #fca5a5;
  font-size: 13px;
}

.columns {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(280px, 1fr);
  gap: 16px;
  align-items: start;
}

.side {
  display: grid;
  gap: 16px;
}

@media (max-width: 900px) {
  .columns {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
