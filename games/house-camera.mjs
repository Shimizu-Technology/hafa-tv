// The house's one camera: a phone or iPad under the TV that's added once and stays until somebody changes it. This is the
// only owner of its state: which device it is, the code that can add one, and what the device itself last said.
// "The house camera" in games/camera/README.md has the states, who may do what, and what happens on each loss.
//
// The hub (stream.mjs) asks here before it takes anything from the camera's page, and passes on what changed.

import { randomBytes } from 'node:crypto'
import { chmodSync, constants, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

export const HOUSE = 'house' // What the rules call it where they'd have a player's id. Those are p1, p2, ...
export const HOUSE_NAMES = Object.freeze(['iPad', 'iPhone', 'tablet', 'phone'])
export const DOINGS = Object.freeze(['ready', 'tap', 'on', 'asleep'])
export const CODE_MS = 5 * 60_000
const CODE_LEFT_MS = 2 * 60_000 // Whoever asks again gets the same code, as long as there's this much time left to scan it.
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

// One small file, or only memory without a folder. What's wrong with it never keeps the server from starting.
export function createCameraFile(dir, report = () => {}) {
  if (typeof dir !== 'string' || !isAbsolute(dir)) {
    if (dir !== undefined && dir !== null) report('gamesStateFolderWrong')
    return { read: () => null, write() {} }
  }
  const path = join(dir, FILE)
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
    write(device) {
      const next = `${path}.new`
      try {
        if (!device) return rmSync(path, { force: true })
        writeFileSync(next, JSON.stringify({ v: 1, ...device }), { mode: 0o600 })
        chmodSync(next, 0o600)
        renameSync(next, path)
      } catch (error) {
        failed(error)
        // Better none after a restart than one that was taken away.
        try { rmSync(path, { force: true }) } catch {}
      }
    },
  }
}

export function createHouseCamera({ now, file = createCameraFile(null), newCode = () => randomBytes(9).toString('base64url') }) {
  let device = file.read() // { digest, name }
  let isNew = false // It has never been on, so whoever has it still needs the pictures for setting up.
  let code = null // { raw, until, asked }
  let line = null // { id, heardAt, doing }: its open page
  let goneAt = null // The line closed without a word. For a moment nobody hears of it.
  let doing = 'asleep'

  function sleep() {
    line = goneAt = null
    doing = 'asleep'
  }

  function currentCode() {
    if (code && code.until <= now()) code = null
    return code
  }

  return {
    // What everybody may know: null, or { name, doing, isNew }.
    who: () => (device ? { name: device.name, doing, ...(isNew ? { isNew } : {}) } : null),
    isMine: digest => device !== null && typeof digest === 'string' && device.digest === digest,

    // A code for one device. `asked` says that somebody who may asked for it, and not only a game that waits.
    giveCode(asked) {
      const old = currentCode()
      if (old && old.until - now() >= CODE_LEFT_MS) old.asked ||= asked
      else code = { raw: newCode(), until: now() + CODE_MS, asked }
      return { code: code.raw, msLeft: code.until - now() }
    },
    code: () => currentCode()?.raw ?? null,
    // The game that waited for a camera waits no more.
    gameHasCamera() {
      if (code && !code.asked) code = null
    },
    dropCode() { code = null },

    // Returns why not, or null. The same device with the same code again is one whose answer got lost.
    add(digest, raw, name) {
      if (!HOUSE_NAMES.includes(name)) return 'bad-name'
      if (typeof raw !== 'string' || !CODE_RE.test(raw)) return 'wrong-code'
      if (currentCode()?.raw !== raw) return device?.digest === digest && device.addedWith === raw ? null : 'wrong-code'
      code = null
      isNew = device?.digest !== digest
      if (isNew) sleep()
      device = { digest, name }
      file.write(device)
      device = { ...device, addedWith: raw }
      return null
    },
    remove() {
      device = code = null
      isNew = false
      sleep()
      file.write(null)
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
      line.heardAt = now()
      if (next === undefined || next === doing) return false
      doing = next
      if (doing === 'on') isNew = false
      return true
    },
    waitLonger(ms) { if (line) line.heardAt = Math.max(line.heardAt, now() - SILENT_MS + ms) },

    nextAt() {
      const times = [goneAt === null ? Infinity : goneAt + GONE_MS, line ? line.heardAt + SILENT_MS : Infinity, code?.until ?? Infinity]
      const next = Math.min(...times)
      return Number.isFinite(next) ? next : null
    },
    // Returns what's over: the line that fell silent, or null.
    check() {
      currentCode()
      const time = now()
      if (goneAt !== null && time >= goneAt + GONE_MS) sleep()
      if (!line || time < line.heardAt + SILENT_MS) return null
      const silent = line.id
      sleep()
      return silent
    },
  }
}
