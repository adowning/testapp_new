// Shared API + session-token helper for the devtest client.
// Token is cached in localStorage; a 401 clears it and retries once with a
// fresh demo login (server restarts wipe in-memory sessions).
export const API_BASE = import.meta.env.VITE_API_URL ?? 'http://localhost:3000'
const API = API_BASE
const TOKEN_KEY = 'casino-token'
// Devtest page signs in as the seeded demo player (demo/changeme).
const DEMO_CREDS = { username: 'demo', password: 'changeme' }

let inflightLogin: Promise<string> | null = null

async function login(): Promise<string> {
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(DEMO_CREDS),
  })
  if (!res.ok) throw new Error(`login failed: ${res.status}`)
  const data = (await res.json()) as { token: string }
  localStorage.setItem(TOKEN_KEY, data.token)
  return data.token
}

export async function getToken(): Promise<string> {
  const cached = localStorage.getItem(TOKEN_KEY)
  if (cached) return cached
  if (!inflightLogin) {
    inflightLogin = login().finally(() => {
      inflightLogin = null
    })
  }
  return inflightLogin
}

async function authedOnce(path: string, init: RequestInit, token: string): Promise<Response> {
  return fetch(`${API}${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), authorization: `Bearer ${token}` },
  })
}

/** Authenticated request against the API. Retries once with a fresh login on 401. */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = { 'content-type': 'application/json', ...(init.headers ?? {}) }
  let res = await authedOnce(path, { ...init, headers }, await getToken())
  if (res.status === 401) {
    localStorage.removeItem(TOKEN_KEY)
    res = await authedOnce(path, { ...init, headers }, await getToken())
  }
  return res
}
