// One reservation per tab. The server enforces the deadline and authenticates
// the seat. Never persist the room PIN, host creation secret, beta code or URLs.
const storageKey = 'moontogether.room.v1'
const grace = 15 * 60 * 1000

export type RoomSession = {
  host: boolean
  invitation: string
  resume: string
  name: string
  generated: boolean
  position: number
  solo: boolean
}

export function forgetRoom() {
  try { sessionStorage.removeItem(storageKey) } catch { /* storage blocked */ }
}

export function rememberRoom(room: RoomSession) {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({ ...room, until: Date.now() + grace }))
    return true
  } catch { return false }
}

export function savedRoom(): RoomSession | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) || 'null')
    if (value && typeof value.host === 'boolean' &&
        typeof value.invitation === 'string' && /^(?:[a-f0-9]{64}|v2-[a-f0-9]{20})$/.test(value.invitation) &&
        typeof value.resume === 'string' && /^[a-f0-9]{64}$/.test(value.resume) &&
        typeof value.name === 'string' && value.name.length <= 32 &&
        typeof value.generated === 'boolean' && typeof value.solo === 'boolean' &&
        Number.isFinite(value.position) && value.position >= 0 &&
        Number.isFinite(value.until) && value.until > Date.now()) return value
    if (value) forgetRoom()
  } catch { forgetRoom() }
}
