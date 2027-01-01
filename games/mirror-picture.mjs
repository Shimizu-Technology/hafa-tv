// The picture of whoever stands in front of the camera, on its way from the camera page to the TV. It shows a
// family in their living room, so there's only ever one of it, the newest, and only here in memory:
//
//   the camera page -> POST /api/camera/mirror, or /api/mirror from a player's seat (http.mjs) -> hub.mirror() (stream.mjs) -> createMirror() here
//   the TV's stream says `mirror` with its number and its address -> GET /mirror/... (screen.mjs)
//
// It's never in the room's state, a view, a frame, a report or an error, and never on disk.

import { phonesOf } from './who.mjs'
import { randomBytes } from 'node:crypto'
import { isFar } from './far/seat.mjs'
import { HOUSE } from './house-camera.mjs'

export const MIRROR_MAX_BYTES = 32 * 1024
export const LARGE_PICTURE_MAX_BYTES = 96 * 1024
export const MIRROR_PER_SEC_LIMIT = 12
export const MIRROR_READ_MS = 1_000 // One that takes longer to arrive is too old to be a mirror.
export const MIRROR_QUIET_MS = 2_000
const TV_READ_MS = 400

// `n` counts up on each connection, also when a picture failed, so a late one never comes back over a newer one.
const SEND_ADDRESS = /^\/api\/(camera\/)?mirror\?connection=([\w-]{1,64})&round=([1-9]\d{0,8})&n=([1-9]\d{0,8})$/
const TV_ADDRESS = /^\/mirror\/([0-9a-f]{32})\/([1-9]\d{0,14})$/

export function readSendAddress(path) {
  const [, house, connection, round, n] = SEND_ADDRESS.exec(path) ?? []
  return connection === undefined ? null : { connection, round: Number(round), n: Number(n), ...(house ? { house: true } : {}) }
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

function hasRightSize(part, large) {
  if (part.length !== 19 || part[4] !== 8 || part[9] !== 3) return false
  const [height, width] = [part.readUInt16BE(5), part.readUInt16BE(7)]
  if (large) return (width === 480 && height === 640) || (width === 640 && height === 480)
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

// The JPEG as the TV gets it, or null when it isn't a plain one in the game's declared size. It's read part by part and
// never decoded. Only what draws the picture is copied: whatever a phone writes beside it (a place, a time, the
// device, a smaller picture, words) stays out.
export function cleanPicture(bytes, large = false) {
  if (bytes.length < 4 || bytes.length > (large ? LARGE_PICTURE_MAX_BYTES : MIRROR_MAX_BYTES) || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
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
    if (marker === SOF0 && (seen.has(SOF0) || !hasRightSize(part, large))) return null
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

export const takesLargePicture = state => state?.games?.get(state.game?.kind)?.body?.mirror === 'large'
const canShowLarge = ({ game: { state } }) => state?.step === 'play' && state.on && !state.closed && !state.turning

// The outline belongs to the same capture as the JPEG. Only this small, fixed shape can accompany it.
export function readPicturePose(header) {
  if (typeof header !== 'string' || header.length > 230) return null
  const fields = header.split(',')
  if (fields.length !== 54 || !fields.every(field => /^(?:-1|0|[1-9][0-9]{0,2})$/.test(field))) return null
  const [wide, age, ...joints] = fields.map(Number)
  if (wide < 40 || wide > 250 || age < 0 || age > 750 || joints.some(n => n > 100)) return null
  for (let i = 0; i < joints.length; i += 2) {
    if ((joints[i] < 0) !== (joints[i + 1] < 0)) return null
  }
  return { wide, age, joints }
}

// Whose device is the game's camera right now: from "getting ready" until the camera is off or the game is over.
export const cameraSeat = state => (state?.status === 'playing' && state.game && hasCamera(state.game, state.games) ? state.game.state?.camera ?? null : null)

// here()          is this TV's page there? Without it no picture is taken
// changed(gone)   there's news for the TV's page
// house()         the house's camera as a player would be: { id, connected, connectionId }, or null
export function createMirror({ now, here, changed, house = () => null, autoTimer = true, newName = () => randomBytes(16).toString('hex') }) {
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
    const { seat, connection, round, pose } = picture
    const player = seat === HOUSE ? house() : state && phonesOf(state).find(({ id }) => id === seat)
    return cameraSeat(state) === seat && (!pose || canShowLarge(state)) && state.stageNumber === round && player?.connected === true && player.connectionId === connection
  }

  return {
    drop,
    has: () => picture !== null,
    // Why this player's picture isn't taken now, or null.
    refuse(state, player, ask) {
      if (!here()) return 'no-tv'
      if (isFar(player) || cameraSeat(state) !== player.id) return 'not-camera'
      if (ask.round !== state.stageNumber || (takesLargePicture(state) && !canShowLarge(state))) return 'old-round'
      return isLate(ask) ? 'old-number' : null
    },
    waiting: () => Boolean(picture?.pose && !picture.read && now() - picture.at < TV_READ_MS),
    keep(player, { connection, round, n }, bytes, pose = null) {
      last = { connection, n }
      picture = { bytes, seat: player.id, connection, round, at: now(), pose }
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
      if (isFar(player) || cameraSeat(state) !== player.id) return 'not-camera'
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
      if (n === 0) return { n }
      const src = `/mirror/${name}/${n}`
      const { pose, round, at } = picture
      return pose ? { n, src, round, wide: pose.wide, age: pose.age + Math.max(0, Math.round(now() - at)), joints: pose.joints } : { n, src }
    },
    // Small pictures can substitute the newest. Large pictures must match the exact outline sent with their URL.
    find(ask) {
      if (!picture || ask.name !== name || (picture.pose ? ask.number !== number : ask.number > number)) return null
      picture.read = true
      return picture.bytes
    },
  }
}
