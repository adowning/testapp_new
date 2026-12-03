<script setup vapor lang="ts">
/**
 * Recent rounds, straight from `GET /rpc/player/history`. Amounts are integer
 * minor units on the wire and are formatted only here, at render time.
 * Stake/win/net render in the ROUND's currency (FUN for BGaming); the running
 * balance stays in the WALLET currency — it is our ledger balance, not the
 * provider's.
 */
import type { HistoryRound } from "../stores/session";
import { formatMinor } from "../money";

const props = defineProps<{
  rounds: readonly HistoryRound[];
  currency: string;
}>();

function time(at: number): string {
  return new Date(at).toLocaleTimeString("en-GB");
}

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-3)}` : id;
}
</script>

<template>
  <section class="panel">
    <h2>History</h2>

    <p v-if="props.rounds.length === 0" class="empty">No rounds yet — spin something.</p>

    <ol v-else class="list">
      <li v-for="round in props.rounds" :key="round.roundId">
        <span class="time">{{ time(round.at) }}</span>
        <span class="mono">{{ shortId(round.roundId) }}</span>
        <span class="stake">-{{ formatMinor(round.stakeMinor, round.currency) }}</span>
        <span class="win">+{{ formatMinor(round.winMinor, round.currency) }}</span>
        <span class="net" :class="{ up: round.netMinor >= 0, down: round.netMinor < 0 }">
          {{ round.netMinor >= 0 ? "+" : "" }}{{ formatMinor(round.netMinor, round.currency) }}
        </span>
        <span class="bal">{{ formatMinor(round.balanceAfter, props.currency) }}</span>
        <span v-if="round.currency !== props.currency" class="mono">{{ round.currency }}</span>
        <span v-if="round.review === true" class="flag">review</span>
        <span v-else-if="!round.terminal" class="flag">partial</span>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.panel {
  padding: 14px;
  border: 1px solid #26314a;
  border-radius: 10px;
  background: #0f172a;
}

h2 {
  margin: 0 0 10px;
  font-size: 14px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #94a3b8;
}

.empty {
  margin: 0;
  color: #94a3b8;
  font-size: 13px;
}

.list {
  display: grid;
  gap: 4px;
  max-height: 320px;
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;
}

li {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: baseline;
  padding: 6px 8px;
  border-radius: 6px;
  background: #0b1120;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.time,
.mono {
  color: #94a3b8;
  font-family: ui-monospace, monospace;
}

.stake {
  color: #fca5a5;
}

.win {
  color: #86efac;
}

.net {
  font-weight: 600;
}

.bal {
  margin-left: auto;
  color: #cbd5e1;
}

.flag {
  padding: 1px 6px;
  border-radius: 999px;
  background: #422006;
  color: #fde68a;
  font-size: 10px;
  text-transform: uppercase;
}
</style>
