<script setup vapor lang="ts">
/**
 * Loyalty panel — the observable output of the shared progression engine.
 * Counters come straight from `GET /rpc/player/progression`; XP thresholds come
 * from the same shared function the server uses.
 */
import { computed } from "vue";
import type { PlayerProgressionT } from "@rgs/shared";
import { formatMinor } from "../money";
import { tierForXp, xpToReachLevel } from "../progression";

const props = defineProps<{
  progression: PlayerProgressionT | null;
  currency: string;
}>();

const p = computed(() => props.progression);
const nextLevelXp = computed(() => xpToReachLevel((p.value?.level ?? 1) + 1));
const toNext = computed(() => Math.max(0, nextLevelXp.value - (p.value?.xp ?? 0)));
const tier = computed(() => tierForXp(p.value?.xp ?? 0));
</script>

<template>
  <section class="panel">
    <h2>Progression</h2>

    <p v-if="p === null" class="empty">No rounds yet.</p>

    <dl v-else class="stats">
      <div>
        <dt>Level</dt>
        <dd>{{ String(p.level) }}</dd>
      </div>
      <div>
        <dt>Tier</dt>
        <dd class="tier">{{ tier }}</dd>
      </div>
      <div>
        <dt>XP</dt>
        <dd>{{ String(p.xp) }} <small>(+{{ String(toNext) }} to next)</small></dd>
      </div>
      <div>
        <dt>Rounds</dt>
        <dd>{{ String(p.rounds) }}</dd>
      </div>
      <div>
        <dt>Wagered</dt>
        <dd>{{ formatMinor(p.wageredMinor, props.currency) }}</dd>
      </div>
      <div>
        <dt>Won</dt>
        <dd>{{ formatMinor(p.wonMinor, props.currency) }}</dd>
      </div>
      <div>
        <dt>User</dt>
        <dd class="mono">{{ p.userId }}</dd>
      </div>
    </dl>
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

.stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin: 0;
}

dt {
  color: #94a3b8;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

dd {
  margin: 0;
  font-size: 15px;
  font-variant-numeric: tabular-nums;
}

small {
  color: #94a3b8;
  font-size: 11px;
}

.mono {
  font-family: ui-monospace, monospace;
  font-size: 12px;
}

.tier {
  text-transform: capitalize;
}
</style>
