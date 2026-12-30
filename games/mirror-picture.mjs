// The small picture of whoever stands in front of the camera, on its way from the camera page to the TV. It shows a
// family in their living room, so there's only ever one of it, the newest, and only here in memory:
//
//   the camera page -> POST /api/mirror (http.mjs) -> hub.mirror() (stream.mjs) -> createMirror() here
//   the TV's stream says `mirror` with its number and its address -> GET /mirror/... (screen.mjs)
//
// It's never in the room's state, a view, a frame, a report or an error, and never on disk.

import { randomBytes } from 'node:crypto'
import { isFar } from './far/seat.mjs'

export const MIRROR_MAX_BYTES = 32 * 1024
export const MIRROR_PER_SEC_LIMIT = 12
export const MIRROR_READ_MS = 1_000 // One that takes longer to arrive is too old to be a mirror.
export const MIRROR_QUIET_MS = 2_000

// `n` counts up on each connection, also when a picture failed, so a late one never comes back over a newer one.
const SEND_ADDRESS = /^\/api\/mirror\?connection=([\w-]{1,64})&round=([1-9]\d{0,8})&n=([1-9]\d{0,8})$/
const TV_ADDRESS = /^\/mirror\/([0-9a-f]{32})\/([1-9]\d{0,14})$/

export function readSendAddress(path) {
  const [, connection, round, n] = SEND_ADDRESS.exec(path) ?? []
  return connection === undefined ? null : { connection, round: Number(round), n: Number(n) }
}

export function readTvAddress(path) {
  const [, name, number] = TV_ADDRESS.exec(path) ?? []
  return name === undefined ? null : { name, number: Number(number) }
}

// ---------------------------------------------------------------- is it a picture?

const SOF0 = 0xc0 // A plain picture. Every other kind has another marker.
const DHT = 0xc4
const DQT = 0xdb
const DRI = 0xdd
const SOS = 0xda
const EOI = 0xd9
const NEEDED = [DQT, DHT, SOF0]
const isExtra = marker => (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe

function hasRightSize(part) {
  if (part.length !== 19 || part[4] !== 8 || part[9] !== 3) return false
  const [height, width] = [part.readUInt16BE(5), part.readUInt16BE(7)]
  return (width === 240 && height === 320) || (width === 320 && height === 240)
}

// From here to the end there's one picture and nothing after it.
function isOneScan(bytes, from) {
  for (let at = bytes.indexOf(0xff, from); at !== -1; at = bytes.indexOf(0xff, at + 2)) {
    const next = bytes[at + 1]
    if (next === EOI) return at > from && at + 2 === bytes.length
    if (next !== 0 && !(next >= 0xd0 && next <= 0xd7)) return false
  }
  return false
}

// The JPEG as the TV gets it, or null when it isn't a plain one of 240 x 320 or 320 x 240. It's read part by part and
// never decoded. Only what draws the picture is copied: whatever a phone writes beside it (a place, a time, the
// device, a smaller picture, words) stays out.
export function cleanPicture(bytes) {
  if (bytes.length < 4 || bytes.length > MIRROR_MAX_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  const parts = [bytes.subarray(0, 2)]
  const seen = new Set()
  for (let at = 2; at + 4 <= bytes.length;) {
    const marker = bytes[at + 1]
    const end = at + 2 + bytes.readUInt16BE(at + 2)
    if (bytes[at] !== 0xff || end < at + 4 || end > bytes.length) return null
    const part = bytes.subarray(at, end)
    if (marker === SOS) {
      const isWhole = NEEDED.every(one => seen.has(one)) && part.length === 14 && part[4] === 3 && isOneScan(bytes, end)
      return isWhole ? Buffer.concat([...parts, bytes.subarray(at)]) : null
    }
    if (marker === SOF0 && (seen.has(SOF0) || !hasRightSize(part))) return null
    if (NEEDED.includes(marker) || marker === DRI) parts.push(part)
    else if (!isExtra(marker)) return null
    seen.add(marker)
    at = end
  }
  return null
}

// ---------------------------------------------------------------- the one picture

// Pier Run, and every game with "body" in its game.json. All of them keep the camera's seat in `state.camera`.
const hasCamera = ({ kind }, games) => kind === 'pier' || Boolean(games?.get(kind)?.body)

// Whose device is the game's camera right now: from "getting ready" until the camera is off or the game is over.
export const cameraSeat = state => (state?.status === 'playing' && state.game && hasCamera(state.game, state.games) ? state.game.state?.camera ?? null : null)

// here()          is this TV's page there? Without it no picture is taken
// changed(gone)   there's news for the TV's page
export function createMirror({ now, here, changed, autoTimer = true, newName = () => randomBytes(16).toString('hex') }) {
  let picture = null // { bytes, seat, connection, round, at }
  let number = 0 // Of the newest one. It only goes up, so 0 is free to mean "none".
  let name = null // New after every time there was none, so an address from before is worth nothing.
  let told = 0
  let last = null // { connection, n }: what the camera sent last.
  let timer = null

  function drop() {
    clearTimeout(timer)
    if (!picture) return
    picture = name = null
    changed(true)
  }

  const isLate = ({ connection, n }) => last?.connection === connection && n <= last.n

  function isStillRight(state) {
    const { seat, connection, round } = picture
    const player = state?.players.find(({ id }) => id === seat)
    return cameraSeat(state) === seat && state.stageNumber === round && player?.connected === true && player.connectionId === connection
  }

  return {
    drop,
    has: () => picture !== null,
    // Why this player's picture isn't taken now, or null.
    refuse(state, player, ask) {
      if (!here()) return 'no-tv'
      if (isFar(player) || cameraSeat(state) !== player.id) return 'not-camera'
      if (ask.round !== state.stageNumber) return 'old-round'
      return isLate(ask) ? 'old-number' : null
    },
    keep(player, { connection, round, n }, bytes) {
      last = { connection, n }
      picture = { bytes, seat: player.id, connection, round, at: now() }
      number += 1
      name ??= newName()
      clearTimeout(timer)
      if (autoTimer) {
        timer = setTimeout(drop, MIRROR_QUIET_MS)
        timer.unref?.()
      }
      changed(false)
    },
    // "Outline only". One that's still on its way is late now, and isn't taken any more.
    off(state, player, { connection, n }) {
      if (!here()) return 'no-tv'
      if (cameraSeat(state) !== player.id) return 'not-camera'
      if (isLate({ connection, n })) return 'old-number'
      last = { connection, n }
      drop()
      return null
    },
    // After everything that happens in the room, and before a picture leaves.
    check(state) {
      if (picture && (now() - picture.at >= MIRROR_QUIET_MS || !isStillRight(state))) drop()
    },
    // The TV's page is gone, or another one is there. That one has been told nothing.
    screenGone() {
      drop()
      told = 0
    },
    // What the TV's page hasn't heard yet, or null.
    news() {
      const n = picture ? number : 0
      if (n === told) return null
      told = n
      return n === 0 ? { n } : { n, src: `/mirror/${name}/${n}` }
    },
    // A slow TV asks for one that has been replaced by now. Then it gets the newest, and never an older one.
    find: ask => (picture && ask.name === name && ask.number <= number ? picture.bytes : null),
  }
}
