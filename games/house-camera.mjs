// The house's one camera: a phone or iPad under the TV that's added once and stays until somebody changes it. This is the
// only owner of its state: which device it is, the code that can add one, and what the device itself last said.
// "The house camera" in games/camera/README.md has the states, who may do what, and what happens on each loss.
//
// The hub (stream.mjs) asks here before it takes anything from the camera's page, and passes on what changed.

import { createHash, randomBytes } from 'node:crypto'
import { accessSync, chmodSync, constants, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

export const HOUSE = 'house' // What the rules call it where they'd have a player's id. Those are p1, p2, ...
export const HOUSE_NAMES = Object.freeze(['iPad', 'iPhone', 'tablet', 'phone'])
export const DOINGS = Object.freeze(['ready', 'tap', 'stuck', 'on', 'asleep'])
export const CODE_MS = 5 * 60_000
const CODE_LEFT_MS = 2 * 60_000 // Whoever asks again gets the same code, as long as there's this much time left to scan it. The old one is good to its end.
const CODE_RE = /^[A-Za-z0-9_-]{12}$/ // 9 random bytes
const DIGEST_RE = /^[0-9a-f]{64}$/
export const GONE_MS = 4_000 // A page that loads again, or Wi-Fi that blinks, is no sleep.
export const SILENT_MS = 6_000 // It speaks every 3 s.
const FILE = 'house-camera.json'
const MOST_BYTES = 1024

// The address that adds a camera, to scan. It's longer than the one that leads into a room, so qr.mjs has no picture for
// it. The family's page draws codes of any size: `encode` is from control/public/qr.js, and only a server with the
// camera's page needs that file.
export const cameraQr = (encode, origin, code) => encode(`${origin}/camera#${code}`).modules.map(row => row.map(Number).join(''))

// One small file, or only memory without a folder. What's wrong with it never keeps the server from starting, but the
// log says so at once and not when a camera is forgotten.
export function createCameraFile(dir, report = () => {}) {
  if (dir === undefined || dir === null) return { read: () => null, write: device => (device ? 'lost' : 'kept') }
  if (typeof dir !== 'string' || !isAbsolute(dir)) {
    report('gamesStateFolderWrong')
    return { read: () => null, write: () => 'lost' }
  }
  const path = join(dir, FILE)
  try { accessSync(dir, constants.R_OK | constants.W_OK | constants.X_OK) } catch { report('gamesStateFolderWrong') }
  const failed = error => { if (error?.code !== 'ENOENT') report('gamesCameraFileFailed') }
  return {
    read() {
      try {
        const bytes = readFileSync(path, { flag: constants.O_RDONLY | constants.O_NOFOLLOW })
        const { v, digest, name } = bytes.length > MOST_BYTES ? {} : JSON.parse(bytes.toString('utf8'))
        if (v !== 1 || !DIGEST_RE.test(digest) || !HOUSE_NAMES.includes(name)) throw new Error('not a camera')
        return { digest, name }
      } catch (error) {
        failed(error)
        return null
      }
    },
    // What a restart finds: 'kept' is this one, 'lost' none, and 'old' whichever there was before.
    write(device) {
      const next = `${path}.new`
      try {
        if (device) {
          writeFileSync(next, JSON.stringify({ v: 1, ...device }), { mode: 0o600 })
          chmodSync(next, 0o600)
          renameSync(next, path)
        } else rmSync(path, { force: true })
        return 'kept'
      } catch {
        report('gamesCameraFileFailed')
      }
      // Better none after a restart than one that was taken away.
      try { rmSync(path, { force: true }) } catch { return 'old' }
      return device ? 'lost' : 'kept'
    },
  }
}

export function createHouseCamera({ now, file = createCameraFile(null), newCode = () => randomBytes(9).toString('base64url') }) {
  let device = file.read() // { digest, name }
  // Which one it is, for whoever changes or removes it: they say which they mean. The same after a restart, and no way in.
  const revOf = one => one && createHash('sha256').update(`rev:${one.digest}`).digest('base64url').slice(0, 8)
  let rev = revOf(device)
  let isNew = false // It has never been on, so whoever has it still needs the pictures for setting up.
  let codes = [] // { raw, until, asked }, the newest last
  let isKept = true // A restart finds it again.
  let line = null // { id, heardAt, waited }: its open page
  let goneAt = null // The line closed without a word. For a moment nobody hears of it.
  let doing = 'asleep'

  function sleep() {
    line = goneAt = null
    doing = 'asleep'
  }

  function currentCodes() {
    codes = codes.filter(({ until }) => until > now())
    return codes
  }

  return {
    // What everybody may know: null, or { rev, name, doing, isNew }.
    who: () => (device ? { rev, name: device.name, doing, ...(isNew ? { isNew } : {}) } : null),
    isMine: digest => device !== null && typeof digest === 'string' && device.digest === digest,

    isIt: of => of === rev,
    isKept: () => isKept,

    // A code for one device. `asked` says that somebody who may asked for it, and not only a game that waits. It's good
    // for as long as whoever got it was told.
    giveCode(asked) {
      let last = currentCodes().at(-1)
      if (last && last.until - now() >= CODE_LEFT_MS) last.asked ||= asked
      else codes.push(last = { raw: newCode(), until: now() + CODE_MS, asked })
      return { code: last.raw, msLeft: last.until - now() }
    },
    code: () => currentCodes().at(-1)?.raw ?? null,
    // The game that waited for a camera waits no more.
    gameHasCamera() {
      codes = codes.filter(({ asked }) => asked)
    },

    // Returns why not, or null. The same device with the same code again is one whose answer got lost.
    add(digest, raw, name) {
      if (!HOUSE_NAMES.includes(name)) return 'bad-name'
      if (typeof raw !== 'string' || !CODE_RE.test(raw)) return 'wrong-code'
      if (!currentCodes().some(code => code.raw === raw)) return device?.digest === digest && device.addedWith === raw ? null : 'wrong-code'
      // First where it stays, and then here. Otherwise a restart would bring back the one before.
      const said = file.write({ digest, name })
      if (said === 'old') return 'not-saved'
      isKept = said === 'kept'
      codes = []
      isNew = device?.digest !== digest
      if (isNew) sleep()
      device = { digest, name, addedWith: raw }
      rev = revOf(device)
      return null
    },
    // Returns why not, or null.
    remove() {
      if (file.write(null) === 'old') return 'not-saved'
      device = rev = null
      codes = []
      isNew = false
      isKept = true
      sleep()
      return null
    },

    // ---- Its open page
    opened(id) {
      // Until it says something itself, it's what it was: a page that only came back changes nothing.
      line = { id, heardAt: now() }
      goneAt = null
    },
    closed(id) {
      if (line?.id !== id) return
      line = null
      goneAt = doing === 'asleep' ? null : now()
    },
    isOpen: id => line !== null && line.id === id,
    connection: () => line?.id ?? null,
    // Its own last word. True when that's news.
    says(id, next) {
      if (line?.id !== id) return false
      Object.assign(line, { heardAt: now(), waited: false })
      if (next === undefined || next === doing) return false
      doing = next
      if (doing === 'on') isNew = false
      return true
    },
    // The server stood still, so its page gets time to speak. Once: a server that's always a little late still hears silence.
    waitLonger(ms) {
      const heardAt = now() - SILENT_MS + ms
      if (!line || line.waited || line.heardAt >= heardAt) return
      Object.assign(line, { heardAt, waited: true })
    },

    nextAt() {
      const times = [goneAt === null ? Infinity : goneAt + GONE_MS, line ? line.heardAt + SILENT_MS : Infinity, ...codes.map(({ until }) => until)]
      const next = Math.min(...times)
      return Number.isFinite(next) ? next : null
    },
    // Returns what's over: the line that fell silent, or null.
    check() {
      currentCodes()
      const time = now()
      if (goneAt !== null && time >= goneAt + GONE_MS) sleep()
      if (!line || time < line.heardAt + SILENT_MS) return null
      const silent = line.id
      sleep()
      return silent
    },
  }
}
