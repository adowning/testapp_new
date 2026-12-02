<script setup vapor lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { apiFetch } from '../lib/api'
import { ensureNotificationsSocket, onNotificationFrame } from '../lib/notifications'

const { sessionId = null } = defineProps<{
  sessionId?: string | null
}>()

interface MeUser {
  id: string
  username: string
  balanceCents: number
  bonusCents: number
}

const username = ref<string | null>(null)
const balanceCents = ref<number | null>(null)
const failed = ref(false)

const balance = computed(() =>
  balanceCents.value === null
    ? '—'
    : (balanceCents.value / 100).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
)

async function load(): Promise<void> {
  failed.value = false
  try {
    const res = await apiFetch('/api/auth/me')
    if (!res.ok) throw new Error(`me failed: ${res.status}`)
    const data = (await res.json()) as { user: MeUser }
    username.value = data.user.username
    balanceCents.value = data.user.balanceCents
  } catch {
    username.value = null
    balanceCents.value = null
    failed.value = true
  }
}

let poll: ReturnType<typeof setInterval> | null = null
let offFrame: (() => void) | null = null
onMounted(() => {
  void load()
  // Idempotent: the app owns the one socket; this only subscribes to it.
  ensureNotificationsSocket()
  offFrame = onNotificationFrame((msg) => {
    const frame = (msg as { frame?: unknown })?.frame ?? msg
    const f = frame as { type?: string; balance?: number } | null
    if (f && typeof f === 'object' && f.type === 'balance_change' && typeof f.balance === 'number') {
      balanceCents.value = f.balance
    }
  })
  // Spins now originate inside the game iframe, so poll our ledger outright.
  // Kept as a fallback; live balance_change frames update the bar instantly.
  poll = setInterval(() => {
    void load()
  }, 5000)
})
onUnmounted(() => {
  if (poll !== null) clearInterval(poll)
  if (offFrame !== null) offFrame()
})
</script>

<template>
  <div class="player-bar">
    <span class="brand">Devtest Casino</span>
    <span class="spacer"></span>
    <template v-if="username !== null">
      <span class="username">{{ username }}</span>
      <span class="session" :class="{ none: sessionId === null }" title="Open game session">{{ sessionId ?? 'no session' }}</span>
      <span class="balance" title="Balance">{{ balance }}</span>
      <button class="refresh" @click="load" title="Refresh balance">↻</button>
    </template>
    <span v-else-if="failed" class="offline">Offline — API unreachable</span>
    <span v-else class="loading">Signing in…</span>
  </div>
</template>

<style scoped>
.player-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 16px;
  border-bottom: 1px solid #ddd;
  background: #f5f5f5;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 14px;
  color: #1a1a1a;
  flex-shrink: 0;
}
.brand { font-weight: 600; }
.spacer { flex: 1; }
.username { font-weight: 600; }
.session {
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  color: #555;
  background: #eee;
  border-radius: 6px;
  padding: 2px 8px;
}
.session.none { color: #999; background: transparent; }
.balance {
  font-variant-numeric: tabular-nums;
  background: #fff;
  border: 1px solid #ddd;
  border-radius: 6px;
  padding: 2px 10px;
}
.refresh {
  border: 1px solid #ddd;
  border-radius: 6px;
  background: #fff;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 3px 8px;
  color: #1a1a1a;
}
.offline { color: #a00; }
.loading { color: #666; }
</style>
