<script setup vapor lang="ts">
import { onMounted, ref } from 'vue'
import { apiFetch, getToken, API_BASE } from '../lib/api'

interface Game {
  name: string
  studio: string
  slug: string
  /** Entry file path mirroring the R2 key path (relative game root). */
  entry: string
  key: string
  q?: string
  mint?: string
  fresh?: string
}

// Public base URL of the devtest R2 bucket (r2.dev public dev link).
const R2_BASE = 'https://pub-f18f10333465420296958aae5fd2a070.r2.dev'

// mint: official URL that mints a fresh demo session on every page load.
// The page fetches it, keeps the fresh query string, and opens the matching
// file on the bucket — sessions never go stale. q stays as offline fallback.
const GAMES: Game[] = [
  { name: 'Book of Dead', studio: "Play'n GO", slug: 'book-of-dead',
    entry: 'ContainerLauncher',
    key: 'playngo/book_of_dead/released.playngonetwork.com/casino/ContainerLauncher',
    q: '?pid=2&gid=bookofdead&lang=en_GB&practice=1&channel=desktop&demo=2&server=https%3A%2F%2Fasccw.playngonetwork.com%2F&coreWebUrl=https%3A%2F%2Fasccw.playngonetwork.com%2F&resourceRoot=https%3A%2F%2Fcdn.playngonetwork.com%2F10.8.1-bookofdead.916%2F' },
  { name: 'Wild Toro', studio: 'ELK Studios', slug: 'wild-toro',
    entry: 'ecf3/index.html',
    key: 'elk_studios/wild_toro/static-stage.contentmedia.eu/ecf3/index.html',
    q: '?gameid=10014&operatorid=44&currency=EUR&mode=demo&device=desktop&gamename=wildtoro&language=en_gb&xdm=0&token=EUR_1597926622061&capi=https%3A%2F%2Fgc5-stage.contentmedia.eu%2Fcapi&papi=https%3A%2F%2Fpapi-stage.contentmedia.eu' },
  { name: 'Gates of Hercules 10,000', studio: 'Booming Games', slug: 'gates-of-hercules-10000',
    entry: 'index.html',
    key: 'booming_games/gates_of_hercules_10000/assets.cdn.systems/engine/gci/12.0.267/index.html',
    mint: 'https://operator.play.booming-games.com/promotion/play/695f804369fdac19ca00000e/desktop/website/en',
    q: '?session=6ae2012596b40f7d626285b3&config=[REDACTED]&locale=en&rgs=wss%3A%2F%2Frouter.play.booming.games' },
  { name: 'Shark Park', studio: 'Thunderkick', slug: 'shark-park',
    entry: 'generic',
    key: 'thunderkick/shark_park/ext-qa-gameservice.thunderkick.com/gamelauncher/play/generic' },
]

const activeKey = ref<string>(GAMES[0].key)
const frameSrc = ref<string>('')
const mintingKey = ref<string | null>(null)

function bucketUrl(g: Game, search?: string): string {
  return R2_BASE + '/' + g.key + (search || g.q || '')
}

// Same-origin game URL through our RGS proxy (plus our attribution token),
// so the injected patch can redirect the game's backend calls to our relay.
// The entry path mirrors the R2 key path so relative assets resolve natively.
async function proxyUrl(g: Game, search?: string): Promise<string> {
  const token = await getToken()
  const params = new URLSearchParams((search || g.q || '').replace(/^\?/, ''))
  params.set('playToken', token)
  return `${API_BASE}/api/rgs/games/${g.slug}/${g.entry}?${params.toString()}`
}

// Server sessions are single-open per user: close the previous game before
// opening the new one, otherwise create answers 409. Session failures never
// block the demo page — they are logged and the R2 build still loads.
const emit = defineEmits<{
  opened: [id: string]
  closed: []
}>()

async function openServerSession(g: Game): Promise<void> {
  try {
    const closed = await apiFetch('/api/gaming/sessions/close', { method: 'POST', body: '{}' })
    if (closed.ok) emit('closed')
  } catch {
    // No open session to close — expected on first game start.
  }
  try {
    const res = await apiFetch(`/api/games/${g.slug}/sessions`, {
      method: 'POST',
      body: JSON.stringify({ slug: g.slug }),
    })
    if (!res.ok) {
      console.warn(`session create for ${g.slug} failed: ${res.status}`)
      return
    }
    const data = (await res.json()) as { session: { id: string } }
    emit('opened', data.session.id)
  } catch (e) {
    console.warn(`session create for ${g.slug} failed:`, e)
  }
}

async function selectGame(g: Game): Promise<void> {
  activeKey.value = g.key
  await openServerSession(g)
  if (!g.mint || g.fresh) {
    frameSrc.value = await proxyUrl(g, g.fresh)
    return
  }
  mintingKey.value = g.key
  fetch(g.mint)
    .then(async (r) => {
      // Percent-encode @ and ~: raw forms abort iframe navigation.
      g.fresh = new URL(r.url).search.replace(/@/g, '%40').replace(/~/g, '%7E')
      mintingKey.value = null
      frameSrc.value = await proxyUrl(g, g.fresh)
    })
    .catch(async () => {
      mintingKey.value = null
      frameSrc.value = await proxyUrl(g, undefined)
    })
}

onMounted(() => {
  selectGame(GAMES[0])
})
</script>

<template>
  <div class="slot-demos">
    <header>
      <h1>Devtest Slot Demos</h1>
      <p>Pick a game on the left; it loads from the <code>devtest</code> R2 bucket on the right.</p>
    </header>
    <main>
      <nav>
        <a
          v-for="g in GAMES"
          :key="g.key"
          :href="bucketUrl(g)"
          :class="{ active: g.key === activeKey, minting: g.key === mintingKey }"
          @click.prevent="selectGame(g)"
        >
          <strong>{{ g.name }}</strong>
          <small>{{ g.studio }}</small>
        </a>
      </nav>
      <section>
        <iframe title="Slot demo" :src="frameSrc" allowfullscreen></iframe>
      </section>
    </main>
  </div>
</template>

<style scoped>
.slot-demos,
.slot-demos *,
.slot-demos *::before,
.slot-demos *::after {
  box-sizing: border-box;
}
.slot-demos {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  margin: 0;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  color: #1a1a1a;
}
header {
  padding: 12px 20px;
  border-bottom: 1px solid #ddd;
  background: #f5f5f5;
}
header h1 { font-size: 18px; margin: 0 0 2px; }
header p { font-size: 13px; margin: 0; color: #555; }
main { flex: 1; display: flex; min-height: 0; }
nav {
  width: 240px;
  flex-shrink: 0;
  border-right: 1px solid #ddd;
  padding: 12px;
  background: #fafafa;
  overflow-y: auto;
}
nav a {
  display: block;
  padding: 10px 12px;
  margin-bottom: 6px;
  border: 1px solid #ddd;
  border-radius: 6px;
  color: #1a1a1a;
  text-decoration: none;
  font-size: 14px;
  background: #fff;
}
nav a small { display: block; color: #666; font-size: 12px; margin-top: 2px; }
nav a.active { border-color: #1a1a1a; background: #eee; }
nav a.minting { opacity: .5; }
section { flex: 1; min-width: 0; display: flex; }
section.stage { flex-direction: column; }
iframe { flex: 1; border: 0; background: #000; min-height: 0; }
</style>
