<script setup vapor lang="ts">
/**
 * Header: wallet balance (formatted at render time) plus the loyalty level
 * and its XP progress. Thresholds come from `../progression`, which mirrors
 * the shared engine's curve, so the bar can never disagree with the server.
 */
import { computed } from "vue";
import type { PlayerProgressionT, SessionUserT } from "@rgs/shared";
import { formatMinor } from "../money";
import { xpToReachLevel } from "../progression";

const props = defineProps<{
  user: SessionUserT;
  progression: PlayerProgressionT | null;
  /** Staged header number; defaults to the wallet when no round animates. */
  displayBalanceMinor?: number;
}>();

const emit = defineEmits<{ (event: "logout"): void }>();

const level = computed(() => props.progression?.level ?? 1);
const xp = computed(() => props.progression?.xp ?? 0);

/** XP earned inside the current level, and how wide that level is. */
const floorXp = computed(() => xpToReachLevel(level.value));
const ceilXp = computed(() => xpToReachLevel(level.value + 1));
const spanXp = computed(() => Math.max(1, ceilXp.value - floorXp.value));
const xpPercent = computed(() => {
  const done = xp.value - floorXp.value;
  return Math.min(100, Math.max(0, Math.round((done / spanXp.value) * 100)));
});
const xpLabel = computed(() => {
  const done = Math.max(0, xp.value - floorXp.value);
  return `${String(done)} / ${String(spanXp.value)} XP`;
});
</script>

<template>
  <header class="header">
    <div class="who">
      <span class="name">{{ props.user.username }}</span>
      <span class="tag">{{ props.user.currency }}</span>
    </div>

    <div class="wallet">
      <span class="label">Balance</span>
      <span class="amount">{{ formatMinor(props.displayBalanceMinor ?? props.user.balanceMinor, props.user.currency) }}</span>
    </div>

    <div class="loyalty">
      <span class="label">Level {{ String(level) }}</span>
      <div class="bar">
        <div class="fill" :style="{ width: `${String(xpPercent)}%` }"></div>
      </div>
      <span class="xp">{{ xpLabel }}</span>
    </div>

    <button type="button" @click="emit('logout')">Sign out</button>
  </header>
</template>

<style scoped>
.header {
  display: flex;
  align-items: center;
  gap: 24px;
  padding: 12px 20px;
  border-bottom: 1px solid #26314a;
  background: #0f172a;
}

.who {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.name {
  font-weight: 600;
}

.tag {
  color: #94a3b8;
  font-size: 12px;
}

.wallet,
.loyalty {
  display: grid;
  gap: 2px;
}

.loyalty {
  min-width: 180px;
}

.label {
  color: #94a3b8;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.amount {
  font-size: 18px;
  font-variant-numeric: tabular-nums;
}

.bar {
  height: 8px;
  border-radius: 999px;
  background: #1e293b;
  overflow: hidden;
}

.fill {
  height: 100%;
  background: linear-gradient(90deg, #38bdf8, #6366f1);
}

.xp {
  color: #cbd5e1;
  font-size: 12px;
}

button {
  margin-left: auto;
  padding: 8px 12px;
  border: 1px solid #334060;
  border-radius: 6px;
  background: transparent;
  color: #e2e8f0;
  cursor: pointer;
}
</style>
