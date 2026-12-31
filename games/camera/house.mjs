// What the camera page needs to be the house's camera ("The house camera" in README.md): what this device is called, the
// browser's permission between two games, and a screen that stays on.
import { isIPad } from './capture.mjs'

export const deviceName = (who = navigator) => isIPad() ? 'iPad' : /iPhone|iPod/.test(who.userAgent) ? 'iPhone'
  : /Android/.test(who.userAgent) && !/Mobile/.test(who.userAgent) ? 'tablet' : 'phone'

// #CODE, and from the family's page on this device also the way back there.
export function readHash(hash) {
  const [, code, home] = /^#([\w-]{12})(?:&home=([^&]+))?$/.exec(hash) ?? []
  let back = null
  try {
    const url = new URL(decodeURIComponent(home))
    if (url.protocol === 'https:') back = `${url.origin}/games#camera` // The family page's games, which lead back here (control/public/camera-row.js).
  } catch {}
  return { code: code ?? null, home: back }
}

// May the camera turn on without anybody touching this device? Safari forgets its Yes a minute after the last picture on
// an iPhone, and with the page. So the track of the last game stays open for a while, switched off: nothing is
// connected to it and nothing reads it. With "Allow" in Safari's settings for this address, or in a browser that remembers
// by itself, there's no need to.
export const KEEP_MS = 30 * 60_000
export function createPermission({ changed }) {
  const { mediaDevices, permissions, vendor } = navigator
  const forgets = /Apple/.test(vendor ?? '')
  let forever = false
  let isOn = false
  let kept = null
  let timer = null

  const ask = async () => {
    try { return (await permissions.query({ name: 'camera' })).state === 'granted' } catch { return false }
  }
  function letGo() {
    clearTimeout(timer)
    kept?.stop()
    kept = null
  }
  function keep(track) {
    letGo()
    if (!track || track.readyState === 'ended') return
    if (forever) return track.stop()
    track.enabled = false
    kept = track
    track.addEventListener('ended', () => { if (kept === track) { kept = null; changed() } })
    timer = setTimeout(() => { letGo(); changed() }, KEEP_MS)
  }
  return {
    forgets,
    async look() { forever = await ask() }, // Before any camera was on here, Safari's Yes can only be a lasting one.
    ok: () => forever || isOn || kept !== null,
    keeps: () => kept !== null,
    isForever: () => forever,
    // The camera of a game is on. Only a browser that doesn't forget may say now that it's for good.
    opened() {
      if (isOn) return
      isOn = true
      letGo()
      if (!forgets && !forever) void ask().then(yes => { forever = yes })
    },
    closed(track) {
      isOn = false
      keep(track)
    },
    // Inside a tap, long before a game.
    async ask() {
      const media = await mediaDevices.getUserMedia({ video: true, audio: false })
      if (!forgets) forever = await ask()
      keep(media.getVideoTracks()[0])
    },
    letGo,
  }
}

// The browser takes the lock away with every look somewhere else.
export function createAwake({ changed }) {
  let lock = null
  let wanted = false
  let works = true
  async function hold() {
    if (!wanted || lock || document.hidden) return
    try {
      const got = await navigator.wakeLock.request('screen')
      if (!wanted) return void got.release()
      lock = got
      got.addEventListener('release', () => { if (lock === got) lock = null })
      if (!works) { works = true; changed() }
    } catch {
      if (works) { works = false; changed() }
    }
  }
  return {
    set(on) {
      wanted = on
      if (on) void hold()
      else { void lock?.release(); lock = null }
    },
    works: () => works,
  }
}

// The same phone may be a player's too. Its place in the game stays while this page is the camera.
export function createSeat() {
  let stream = null
  let connection = null
  const ask = async (path, body) => {
    try {
      const answer = await fetch(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(5_000),
      })
      return answer.ok ? await answer.json().catch(() => ({})) : null
    } catch { return null }
  }
  function close() {
    stream?.close()
    stream = connection = null
  }
  return {
    // Whenever a game begins, and as the page opens.
    async open() {
      if (stream) return
      const said = await ask('/api/session', {})
      if (!said?.you || said.open === false || stream || document.hidden) return
      const mine = stream = new EventSource('/api/stream')
      mine.addEventListener('connection', event => { connection = JSON.parse(event.data).connection })
      mine.addEventListener('replaced', close) // The game is open in another tab.
      mine.onerror = () => { if (stream === mine) close() }
    },
    async beat() {
      const mine = connection
      if (mine && await ask('/api/here', { connection: mine }) === null && connection === mine) close()
    },
    close,
  }
}
