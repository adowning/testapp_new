<script setup vapor lang="ts">
/**
 * Slot panel: the launcher iframe plus the REST spin controls.
 *
 * The spin deliberately uses plain REST (`store.spin`), not the typed client —
 * this is exactly the call a slot game issues, so keeping it untyped is the
 * point. The iframe points at the proxy's `/play/:gameId` shell; Thunderkick
 * shells get the `deferredready`/`launchgame` boot dance, BGaming games boot
 * themselves from their rewritten `window.__OPTIONS__` (see `gameHandshake`).
 */
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from "vue";
import type { GameT } from "@rgs/shared";

import { bootHandshakeFor, launchGameReply, parseBgamingRoundEvent, parseShellMessage, parseThunderkickRoundEvent, startGameCommand } from "../lib/gameHandshake";
import { TK_PRESENTATION_TAIL_MS } from "../lib/displayBalance";
import { parseMinorInput } from "../money";
import type { PlaySession } from "../stores/session";
import { cancelStagedRelease, roundFinished, roundStarted, scheduleStagedRelease, spin, state } from "../stores/session";

const props = defineProps<{
  game: GameT;
  session: PlaySession;
}>();

const emit = defineEmits<{ (event: "close"): void }>();

const stakeText = ref("100");

const stakeMinor = computed(() => parseMinorInput(stakeText.value));
const stakeInvalid = computed(() => stakeMinor.value === null);
/**
 * Plinko-only options; the server defaults (low / 8 rows) apply when untouched.
 * Local id check, not the provider's `isPlinkoGame`: the client imports types
 * only from `@rgs/shared` (its barrel includes node-only modules the browser
 * build cannot bundle), so the wire predicate stays server-side.
 */
const isPlinko = computed(() => props.game.id === "Plinko");
const riskLevel = ref<"low" | "medium" | "high">("low");
const rowsText = ref("8");
const rowsValue = computed(() => {
  const n = Number(rowsText.value);
  return Number.isSafeInteger(n) && n >= 8 && n <= 16 ? n : null;
});
const rowsInvalid = computed(() => isPlinko.value && rowsValue.value === null);
/** Only Thunderkick shells need the postMessage boot dance. */
const needsHandshake = bootHandshakeFor(props.game.providerId) === "thunderkick";
/** `playUrl` comes back relative; resolve it against wherever we're served from. */
const frameSrc = computed(() => new URL(props.session.playUrl, window.location.origin).href);

const frameRef = useTemplateRef<HTMLIFrameElement>("gameFrame");
/** Shells already answered: a duplicate `deferredready` must not double-boot. */
let launchedSrc: string | null = null;
/** Shells already started: `startgame` goes out exactly once per shell. */
let startedSrc: string | null = null;

/**
 * Shell posts, double-gated: only from OUR iframe (source + origin checked),
 * and each provider's vocabulary only for that provider's games. Thunderkick
 * gets the boot dance (`deferredready` → `launchgame`, `gameinitialized` →
 * `startgame`); BGaming shells relay round-lifecycle timing so the header can
 * stage the win behind the celebration.
 */
function onShellMessage(event: MessageEvent): void {
  const frame = frameRef.value;
  if (!frame || event.source !== frame.contentWindow) return;
  if (event.origin !== new URL(frameSrc.value).origin) return;
  const msg = parseShellMessage(event.data);
  if (!msg) return;
  if (props.game.providerId === "bgaming") {
    const roundEvent = parseBgamingRoundEvent(msg);
    if (roundEvent === "pre_play") roundStarted();
    else if (roundEvent === "finish_round_animations") roundFinished();
    return;
  }
  if (props.game.providerId === "thunderkick") {
    // No animation-end signal exists here, so the win releases on the last
    // `spinended` plus a measured tail. A new round implies the previous
    // presentation is over (finish-then-start pairs autospin rounds without
    // leaking the in-flight count); a new leg cancels the pending tail.
    const roundEvent = parseThunderkickRoundEvent(msg);
    if (roundEvent === "roundstarted") {
      cancelStagedRelease();
      roundFinished();
      roundStarted();
    } else if (roundEvent === "spinstarted") {
      cancelStagedRelease();
    } else if (roundEvent === "spinended") {
      scheduleStagedRelease(TK_PRESENTATION_TAIL_MS);
    } else if (roundEvent === "finish") {
      cancelStagedRelease();
      roundFinished();
    }
  }
  if (!needsHandshake) return;
  if (msg.eventid === "deferredready") {
    if (launchedSrc === frameSrc.value) return;
    launchedSrc = frameSrc.value;
    frame.contentWindow?.postMessage(launchGameReply(msg.data), new URL(frameSrc.value).origin);
  } else if (msg.eventid === "gameinitialized") {
    if (startedSrc === frameSrc.value) return;
    startedSrc = frameSrc.value;
    frame.contentWindow?.postMessage(startGameCommand(), new URL(frameSrc.value).origin);
  }
}

onMounted(() => window.addEventListener("message", onShellMessage));
onUnmounted(() => window.removeEventListener("message", onShellMessage));

async function doSpin(): Promise<void> {
  const stake = stakeMinor.value;
  await spin(props.game.id, {
    stakeMinor: stake ?? undefined,
    ...(isPlinko.value ? { riskLevel: riskLevel.value, rows: rowsValue.value ?? undefined } : {}),
  }).catch(() => undefined);
}

function onStakeInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) stakeText.value = target.value;
}

function onRowsInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) rowsText.value = target.value;
}

function onRiskInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLSelectElement && (target.value === "low" || target.value === "medium" || target.value === "high")) {
    riskLevel.value = target.value;
  }
}
</script>

<template>
  <section class="panel">
    <header>
      <h2>{{ props.game.name }}</h2>
      <span class="meta">{{ props.game.providerId }} · {{ props.game.entry }}</span>
      <button type="button" class="ghost" @click="emit('close')">Close</button>
    </header>

    <div class="frame-wrap" :style="{ aspectRatio: `${String(props.game.width)} / ${String(props.game.height)}` }">
      <iframe ref="gameFrame" class="frame" :src="frameSrc" :title="props.game.name" loading="lazy"></iframe>
    </div>

    <p class="play">
      playUrl: <a :href="frameSrc" target="_blank" rel="noreferrer">{{ props.session.playUrl }}</a>
    </p>

    <div class="controls">
      <label>
        <span>Stake (minor units)</span>
        <input :value="stakeText" inputmode="numeric" @input="onStakeInput" />
      </label>

      <label v-if="isPlinko">
        <span>Risk</span>
        <select :value="riskLevel" @input="onRiskInput">
          <option value="low">low</option>
          <option value="medium">medium</option>
          <option value="high">high</option>
        </select>
      </label>

      <label v-if="isPlinko">
        <span>Rows (8–16)</span>
        <input :value="rowsText" inputmode="numeric" @input="onRowsInput" />
      </label>

      <button class="primary" type="button" :disabled="stakeInvalid || rowsInvalid || state.spinning" @click="doSpin">
        {{ state.spinning ? "Spinning…" : "Spin (REST)" }}
      </button>
    </div>

    <p v-if="stakeInvalid" class="error">Stake must be a whole number of minor units.</p>
    <p v-if="rowsInvalid" class="error">Rows must be a whole number from 8 to 16.</p>
    <p v-if="state.error !== null" class="error">{{ state.error }}</p>

    <details v-if="state.lastSpin !== null">
      <summary>Last response</summary>
      <pre>{{ state.lastSpin }}</pre>
    </details>
  </section>
</template>

<style scoped>
.panel {
  display: grid;
  gap: 10px;
  padding: 14px;
  border: 1px solid #26314a;
  border-radius: 10px;
  background: #0f172a;
}

header {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

h2 {
  margin: 0;
  font-size: 16px;
}

.meta {
  color: #94a3b8;
  font-size: 12px;
}

button.ghost {
  margin-left: auto;
  padding: 4px 8px;
  border: 1px solid #334060;
  border-radius: 6px;
  background: transparent;
  color: #cbd5e1;
  cursor: pointer;
}

.frame-wrap {
  width: 100%;
  border: 1px solid #26314a;
  border-radius: 8px;
  overflow: hidden;
  background: #060b16;
}

.frame {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}

.play {
  margin: 0;
  font-size: 12px;
  color: #94a3b8;
  overflow-wrap: anywhere;
}

.play a {
  color: #38bdf8;
}

.controls {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 12px;
}

label {
  display: grid;
  gap: 4px;
  font-size: 12px;
  color: #cbd5e1;
}

input {
  width: 140px;
  padding: 8px 10px;
  border: 1px solid #334060;
  border-radius: 6px;
  background: #0b1120;
  color: #e2e8f0;
  font: inherit;
}

button.primary {
  padding: 9px 14px;
  border: 0;
  border-radius: 6px;
  background: #3b82f6;
  color: white;
  cursor: pointer;
}

button.primary:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.error {
  margin: 0;
  color: #fca5a5;
  font-size: 13px;
}

pre {
  max-height: 200px;
  margin: 0;
  padding: 8px;
  overflow: auto;
  border-radius: 6px;
  background: #060b16;
  font-size: 11px;
}
</style>
