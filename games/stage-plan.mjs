import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, unlinkSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

const widths = new Map([[360, 640], [480, 854], [540, 960], [720, 1280], [1080, 1920]])
const maxBytes = 4096
const int = (n, min, max) => Number.isInteger(n) && n >= min && n <= max
const oneOf = (...values) => value => values.includes(value)
const onOff = oneOf('on', 'off')
const fields = {
  path: oneOf('mse', 'rtc'), codec: oneOf('baseline', 'high', 'vp8', 'vp9'),
  height: height => widths.has(height), rate: n => int(n, 1, 20), fps: oneOf(30, 60),
  behind: n => int(n, 20, 1500), start: n => int(n, 1, 60), jump: onOff, steer: onOff,
  duration: oneOf('live', 'long'), group: n => int(n, 1, 8), tiles: oneOf(1, 2, 4),
  seconds: n => int(n, 2, 50), walk: onOff,
  pace: n => Number.isFinite(n) && n >= 1.1 && n <= 2, floor: n => int(n, 20, 1500),
  catch: oneOf('rate', 'jump', 'prefill'), gap: n => int(n, 0, 500),
}
const defaults = {
  path: 'mse', codec: 'baseline', height: 720, rate: 6, fps: 60, behind: 1000, start: 30,
  jump: 'on', steer: 'off', duration: 'live', group: 1, tiles: 1, seconds: 3, walk: 'off', catch: null, gap: 0, pace: 2,
}

// A demo of a game, in place of any measuring: one part alone, as in [{ "show": "lantern", "seconds": 60 }]. games/demo.mjs plays it.
// `level` is for a game that has some. Without it, it's the course that's always been measured.
// `kill` is the second of the run in which the stage's Chrome is killed.
const demoFields = {
  show: id => typeof id === 'string' && /^[a-z][a-z0-9-]{1,19}$/.test(id), seconds: n => int(n, 10, 60), people: oneOf(1, 2),
  pace: oneOf('easy', 'standard', 'fast'), level: n => int(n, 1, 12), height: oneOf(1080, 720), kill: n => int(n, 1, 59), sound: oneOf(true, false),
  early: n => int(n, 0, 300), // HafaSound.early in live/sound.js, for this demo.
  // Made-up holes in the line, in ms, one every 8 s of the run. And what the TV's player does about one (stage/media.js): it waits before it runs dry,
  // it only shows one picture in place of the second that it then needs, or neither.
  holes: list => Array.isArray(list) && list.length >= 1 && list.length <= 7 && list.every(ms => int(ms, 50, 5000)), player: oneOf('brake', 'hold', 'wait'),
}
const demoDefaults = { seconds: 60, people: 1, pace: 'standard', level: null, height: 1080, kill: null, sound: false, early: null, holes: [], player: null }
function demoPlan(raw) {
  const [part] = raw
  if (raw.length !== 1 || !Object.entries(part).every(([key, value]) => Object.hasOwn(demoFields, key) && demoFields[key](value))) return null
  return { demo: { ...demoDefaults, ...part } }
}

export function stagePlan(text) {
  if (!text) return null
  const line = text.replace(/\r?\n$/, '')
  if (!line || /[\r\n]/.test(line)) return null
  let raw
  try { raw = JSON.parse(line) } catch { return null }
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 8) return null
  if (raw.some(item => item && Object.hasOwn(item, 'show'))) return demoPlan(raw)
  const parts = []
  for (const item of raw) {
    if (!item || Object.getPrototypeOf(item) !== Object.prototype ||
        !Object.entries(item).every(([key, value]) => Object.hasOwn(fields, key) && fields[key](value))) return null
    const part = { ...defaults, ...item }
    part.floor ??= Math.min(35, part.behind)
    if (part.floor > part.behind || (part.walk === 'on' && part.floor > 35)) return null
    const { path, codec, height, tiles, walk, group } = part
    const width = widths.get(height)
    if (path === 'mse' && (tiles > 1 || codec === 'vp8' || codec === 'vp9')) return null
    if (path === 'rtc' && (walk === 'on' || group !== 1 || part.catch || part.gap || (tiles > 1 && width % 4 !== 0))) return null
    parts.push({ ...part, mode: path, width })
  }
  return parts.filter(part => part.gap > 0).length <= 1 ? parts : null
}

const parse = items => stagePlan(JSON.stringify(items))
export const DEFAULT_STAGE_PLAN = parse([
  { catch: 'rate', behind: 150, floor: 60, seconds: 12 },
  { catch: 'rate', behind: 150, floor: 60, pace: 1.25, seconds: 10 },
  { catch: 'rate', behind: 150, floor: 60, pace: 1.5, seconds: 10 },
  { catch: 'rate', behind: 90, floor: 45, seconds: 12, height: 1080, rate: 10 },
])
export const STAGE_PROBE_PLAN = parse([{ start: 4, behind: 120, steer: 'on' }])

// The service owner can arm one private Stage marker. Read at most one bounded line.
// One that isn't wanted stays where it is.
export function takeStagePlan(dir, report, isWanted = () => true) {
  if (typeof dir !== 'string' || !isAbsolute(dir)) return null
  const file = join(dir, 'tv-stage.once')
  let fd
  try {
    const uid = process.geteuid()
    const folder = lstatSync(dir)
    if (!folder.isDirectory() || folder.uid !== uid || (folder.mode & 0o777) !== 0o700) return null
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const mark = fstatSync(fd)
    if (!mark.isFile() || mark.uid !== uid || (mark.mode & 0o777) !== 0o600) return null
    const bytes = Buffer.alloc(maxBytes + 1)
    let size = 0
    while (size < bytes.length) {
      const count = readSync(fd, bytes, size, bytes.length - size, null)
      if (!count) break
      size += count
    }
    const current = lstatSync(file)
    if (current.dev !== mark.dev || current.ino !== mark.ino || current.uid !== uid ||
        (current.mode & 0o777) !== 0o600) return null
    const plan = size === 0 ? DEFAULT_STAGE_PLAN : size <= maxBytes && stagePlan(bytes.toString('utf8', 0, size))
    if (!isWanted(plan)) return null
    unlinkSync(file)
    if (!plan) report('gamesStage:plan:invalid')
    return plan || DEFAULT_STAGE_PLAN
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
