<script setup vapor lang="ts">
/**
 * Game catalog grid. Catalog entries come from the typed RPC surface, so a
 * server-side change to `GameT` breaks this component's props, not its runtime.
 */
import type { GameT } from "@rgs/shared";

const props = defineProps<{
  games: readonly GameT[];
  selectedId: string | null;
}>();

const emit = defineEmits<{ (event: "select", gameId: string): void }>();
</script>

<template>
  <section class="grid">
    <h2>Games</h2>
    <div class="cards">
      <button
        v-for="game in props.games"
        :key="game.id"
        type="button"
        class="card"
        :class="{ active: game.id === props.selectedId }"
        @click="emit('select', game.id)"
      >
        <span class="title">{{ game.name }}</span>
        <span class="meta">{{ game.studio }} · {{ game.providerId }}</span>
        <span class="id">{{ game.id }}</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.grid {
  display: grid;
  gap: 10px;
}

h2 {
  margin: 0;
  font-size: 14px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #94a3b8;
}

.cards {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.card {
  display: grid;
  gap: 2px;
  min-width: 200px;
  padding: 12px;
  border: 1px solid #26314a;
  border-radius: 8px;
  background: #111827;
  color: #e2e8f0;
  text-align: left;
  cursor: pointer;
}

.card:hover {
  border-color: #3b82f6;
}

.card.active {
  border-color: #6366f1;
  background: #17203a;
}

.title {
  font-weight: 600;
}

.meta {
  color: #94a3b8;
  font-size: 12px;
}

.id {
  color: #64748b;
  font-size: 11px;
  font-family: ui-monospace, monospace;
}
</style>
