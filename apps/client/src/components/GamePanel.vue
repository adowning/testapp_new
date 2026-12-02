<script setup vapor lang="ts">
/**
 * Slot panel: the launcher iframe plus the REST spin controls.
 *
 * The spin deliberately uses plain REST (`store.spin`), not the typed client —
 * this is exactly the call a slot game issues, so keeping it untyped is the
 * point. The iframe points at the proxy's `/play/:gameId` shell, and this
 * panel answers its `deferredready` post with `launchgame` so the game boots.
 */
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from "vue";
import type { GameT } from "@rgs/shared";

import { launchGameReply, parseShellMessage, startGameCommand } from "../lib/gameHandshake";
import { parseMinorInput } from "../money";
import type { PlaySession } from "../stores/session";
import { spin, state } from "../stores/session";

const props = defineProps<{
  game: GameT;
  session: PlaySession;
}>();

const emit = defineEmits<{ (event: "close"): void }>();

const stakeText = ref("100");

const stakeMinor = computed(() => parseMinorInput(stakeText.value));
const stakeInvalid = computed(() => stakeMinor.value === null);
/** `playUrl` comes back relative; resolve it against wherever we're served from. */
const frameSrc = computed(() => new URL(props.session.playUrl, window.location.origin).href);

const frameRef = useTemplateRef<HTMLIFrameElement>("gameFrame");
/** Shells already answered: a duplicate `deferredready` must not double-boot. */
let launchedSrc: string | null = null;
/** Shells already started: `startgame` goes out exactly once per shell. */
let startedSrc: string | null = null;

/**
 * Drive the shell boot: answer `deferredready` with `launchgame`, then send
 * `startgame` once the game reports `gameinitialized` (without it the game
 * sits initialized forever — this mirrors the upstream launcher chain).
 * Accepts only posts from OUR iframe (source + origin checked).
 */
function onShellMessage(event: MessageEvent): void {
  const frame = frameRef.value;
  if (!frame || event.source !== frame.contentWindow) return;
  if (event.origin !== new URL(frameSrc.value).origin) return;
  const msg = parseShellMessage(event.data);
  if (!msg) return;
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
  }).catch(() => undefined);
}

function onStakeInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) stakeText.value = target.value;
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

      <button class="primary" type="button" :disabled="stakeInvalid || state.spinning" @click="doSpin">
        {{ state.spinning ? "Spinning…" : "Spin (REST)" }}
      </button>
    </div>

    <p v-if="stakeInvalid" class="error">Stake must be a whole number of minor units.</p>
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
