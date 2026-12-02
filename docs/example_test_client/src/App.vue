<script setup vapor lang="ts">
import { onMounted, ref } from 'vue'
import PlayerBar from './components/PlayerBar.vue'
import SlotDemos from './components/SlotDemos.vue'
import { ensureNotificationsSocket } from './lib/notifications'

const openSessionId = ref<string | null>(null)

onMounted(() => {
  // App lifetime owns the single /notifications connection: one socket
  // while the client runs, healed automatically on drops.
  ensureNotificationsSocket()
})
</script>

<template>
  <div class="app">
    <PlayerBar :session-id="openSessionId" />
    <SlotDemos @opened="openSessionId = $event" @closed="openSessionId = null" />
  </div>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100vh;
}
</style>
