<script setup vapor lang="ts">
/**
* Slot panel: the launcher iframe for the selected game.
*
* Spins come only from the game's own UI inside the iframe (true player
* experience). The shell never places its own spin. The iframe points at
* the proxy's `/play/:gameId` shell; Thunderkick
 * shells get the `deferredready`/`launchgame` boot dance, BGaming games boot
 * themselves from their rewritten `window.__OPTIONS__` (see `gameHandshake`).
 */
import { computed, onMounted, onUnmounted, useTemplateRef } from "vue";
import type { GameT } from "@rgs/shared";

import { bootHandshakeFor, launchGameReply, parseBgamingRoundEvent, parseShellMessage, parseThunderkickRoundEvent, startGameCommand } from "../lib/gameHandshake";
import { cancelStagedRelease, roundFinished, roundStarted, state, tkLegEnded } from "../stores/session";
import type { PlaySession } from "../stores/session";

const props = defineProps<{
  game: GameT;
  session: PlaySession;
}>();

const emit = defineEmits<{ (event: "close"): void }>();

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
      tkLegEnded();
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

.error {
  margin: 0;
  color: #fca5a5;
  font-size: 13px;
}

</style>
