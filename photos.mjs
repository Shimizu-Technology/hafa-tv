// Household photos for the home screen backdrop. Nothing is uploaded over HTTP.
// The operator adds pictures on the Mac with `node photos.mjs add <files>`. Adding converts each
// picture (including iPhone HEIC) to a TV-sized JPEG, so the host only reads small files at start.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, open, readdir, readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// A photo folder is read into memory at start, so it holds far fewer photos than a published set.
export const MAX_PHOTOS = 150
const MAX_SERVED = 4 * 1024 * 1024
const NAME = /^[0-9a-f]{16}\.jpg$/

// Outside Pictures, Desktop and Documents so macOS never pauses the host for a folder prompt.
export function photoFolder(home = homedir()) {
  return join(home, 'Library', 'Application Support', 'Hafa TV', 'Photos')
}

// Trust the bytes, not the file name. Walk the JPEG segments: quantization tables and a frame
// header with real dimensions come before the first scan, each scan header matches the frame and
// is followed by coded image data, and the file ends in EOI after at least one scan.
// This rejects truncated, padded-out and header-only files without a decoder dependency.
// The TV still decodes each picture, and the backdrop skips any it cannot show.
export function isJpeg(data) {
  if (!Buffer.isBuffer(data) || data.length < 128 || data[0] !== 0xff || data[1] !== 0xd8) return false
  let end = data.length
  while (end > 2 && data[end - 1] === 0) end--
  let i = 2, frame = null, tables = false, scans = 0
  while (i + 2 <= end) {
    if (data[i] !== 0xff) return false
    const marker = data[i + 1]
    if (marker === 0xff) { i++; continue }
    if (marker === 0xd9) return scans > 0 && i + 2 === end
    // Other standalone markers never appear between segments of a valid file.
    if (marker === 0x00 || marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) return false
    if (i + 4 > end) return false
    const length = data.readUInt16BE(i + 2)
    if (length < 2 || i + 2 + length > end) return false
    if (marker === 0xdb) tables = true
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (frame || length < 11) return false
      const height = data.readUInt16BE(i + 5), width = data.readUInt16BE(i + 7), components = data[i + 9]
      if (!height || !width || !components || length !== 8 + 3 * components) return false
      frame = new Set()
      for (let c = 0; c < components; c++) frame.add(data[i + 10 + 3 * c])
      if (frame.size !== components) return false
    }
    if (marker === 0xda) {
      if (!frame || !tables) return false
      // The scan header names 1 to 4 distinct components of the frame, two bytes each, then three bytes.
      const count = data[i + 4]
      if (!count || count > 4 || count > frame.size || length !== 6 + 2 * count) return false
      const named = new Set()
      for (let c = 0; c < count; c++) named.add(data[i + 5 + 2 * c])
      if (named.size !== count || [...named].some(id => !frame.has(id))) return false
      // Coded data runs to the next marker. Stuffed 0xFF00 bytes and restart markers belong to it.
      // An arithmetic-coded refinement scan can hold nothing but restart markers.
      let j = i + 2 + length, coded = 0
      while (j < end) {
        if (data[j] !== 0xff) { coded++; j++; continue }
        const next = data[j + 1]
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) { coded++; j += 2; continue }
        if (next === 0xff) { j++; continue }
        break
      }
      if (!coded || j + 2 > end) return false
      scans++
      i = j
      continue
    }
    i += 2 + length
  }
  return false
}

// Read at most MAX_PHOTOS prepared JPEGs. Anything else in the folder is ignored and counted.
// At the deadline publish only completed reads, even if a disk call is stuck.
// A late read cannot change the set or renumber URLs already given to the TV.
export async function loadPhotos(folder = photoFolder(), { limit = MAX_PHOTOS, deadline = 8000, now = Date.now,
  fs = { readdir, lstat, readFile } } = {}) {
  const stop = now() + deadline
  const assets = new Map()
  let expired = false, total = 0, timer
  const finish = () => ({ assets, skipped: total - assets.size, expired })
  const expire = () => { expired = true; return finish() }
  const late = () => expired || now() >= stop
  const timeout = new Promise(done => { timer = setTimeout(() => done(expire()), deadline) })
  const work = (async () => {
    let names
    try { names = (await fs.readdir(folder)).filter(name => !name.startsWith('.')).sort() } catch { return finish() }
    total = names.length
    for (const name of names) {
      if (late()) return expire()
      if (assets.size >= Math.min(limit, MAX_PHOTOS)) break
      if (!NAME.test(name)) continue
      try {
        const path = join(folder, name)
        const info = await fs.lstat(path)
        if (late()) return expire()
        if (!info.isFile() || info.size > MAX_SERVED) continue
        const data = await fs.readFile(path, { flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK })
        if (late()) return expire()
        if (data.length > MAX_SERVED || !isJpeg(data)) continue
        if (late()) return expire()
        assets.set('/photos/' + assets.size, ['image/jpeg', data])
      } catch { /* Skip unreadable or replaced files. */ }
    }
    return late() ? expire() : finish()
  })()
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

// Paths are fixed at startup. Neither an HTTP request nor a directory
// listing can add a name. A bad or missing file leaves its vector in place.
export const ICON_NAMES = Object.freeze(['jellyfin', 'youtube', 'disney', 'netflix', 'hulu', 'spotify', 'peacock',
  'paramount', 'starz'])

export async function loadIcons(folder) {
  const icons = new Map()
  if (!folder) return icons
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const owner = process.geteuid()
  const safe = (stat, mode) => stat.uid === owner && (stat.mode & 0o7777) === mode
  let directory
  try {
    // Reject symlinks in ancestor components as well as the final name.
    if (await realpath(folder) !== resolve(folder)) return icons
    directory = await open(folder, flags | constants.O_DIRECTORY)
    const parent = await directory.stat()
    if (!parent.isDirectory() || !safe(parent, 0o700)) return icons
    for (const name of ICON_NAMES) {
      let file
      try {
        file = await open(join(folder, name + '.jpg'), flags)
        const stat = await file.stat()
        if (!stat.isFile() || !safe(stat, 0o600) || stat.nlink !== 1 || stat.size > MAX_SERVED) continue
        const current = await lstat(folder)
        if (!current.isDirectory() || current.ino !== parent.ino || current.dev !== parent.dev ||
            !safe(current, 0o700)) return new Map()
        const data = Buffer.alloc(stat.size)
        const { bytesRead } = await file.read(data, 0, data.length, 0)
        if (bytesRead === data.length && isJpeg(data)) icons.set(name, data)
      } catch { /* This icon remains a vector. */ }
      finally { await file?.close() }
    }
  } catch { return new Map() }
  finally { await directory?.close() }
  return icons
}

// What a tile without an app on this TV answers with instead: a title and three short steps, by app name.
// Off unless this file is in the service's own folder, private to it. The page checks the words once more.
export const TILE_CARDS = 'tile-cards.json'
export async function loadTileCards(folder) {
  let file
  try {
    file = await open(join(folder, TILE_CARDS), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await file.stat()
    if (!stat.isFile() || stat.uid !== process.geteuid() || (stat.mode & 0o7777) !== 0o600 || stat.nlink !== 1 || stat.size > 4096) return null
    const cards = JSON.parse(await file.readFile('utf8'))
    return cards && typeof cards === 'object' && !Array.isArray(cards) ? cards : null
  } catch { return null } finally { await file?.close() }
}

// Launchers start at once with no photos. The shared map fills in a single step once loading
// finishes, so a page sees either no photos or the completed set.
export function photoSource(home, load = loadPhotos) {
  const source = { assets: new Map(), ready: Promise.resolve() }
  if (!home) return source
  source.ready = Promise.resolve().then(() => load(photoFolder(home))).then(({ assets }) => {
    for (const [path, value] of assets) source.assets.set(path, value)
  }, () => {})
  return source
}

// Tell the page how many photos exist. The count is the only value injected.
export function withPhotos(html, count) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_PHOTOS) return html
  return html.replace(/<main([^>]*)>/, `<main$1 data-photos="${count}">`)
}

// macOS sips converts HEIC, PNG and large JPEGs to a 1920-pixel JPEG.
export function sipsConvert(source, out) {
  execFileSync('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', '-Z', '1920', source, '--out', out],
    { stdio: 'ignore', timeout: 30000 })
}

export function addPhotos(files, { folder = photoFolder(), convert = sipsConvert } = {}) {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  // Stage beside the destination so the final rename never crosses volumes.
  const work = mkdtempSync(join(folder, '.staging-'))
  const results = []
  try {
    for (const file of files) {
      try {
        if (!lstatSync(file).isFile()) throw Error()
        const staged = join(work, 'photo.jpg')
        convert(file, staged)
        const data = readFileSync(staged)
        if (!isJpeg(data) || data.length > MAX_SERVED) throw Error()
        const name = createHash('sha256').update(data).digest('hex').slice(0, 16) + '.jpg'
        const target = join(folder, name)
        writeFileSync(staged, data, { mode: 0o600 })
        renameSync(staged, target)
        results.push(true)
      } catch {
        results.push(false)
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  return results
}

export function listPhotos(folder = photoFolder()) {
  try { return readdirSync(folder).filter(name => NAME.test(name)).sort() } catch { return [] }
}

export function removePhoto(name, folder = photoFolder()) {
  if (!NAME.test(name)) return false
  try { rmSync(join(folder, name)); return true } catch { return false }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...rest] = process.argv.slice(2)
  if (command === 'add' && rest.length) {
    let results
    try { results = addPhotos(rest) } catch { console.log('Could not open the photo folder.'); process.exit(1) }
    results.forEach((ok, i) => console.log(`Photo ${i + 1} of ${results.length}: ${ok ? 'added' : 'could not be added'}`))
  } else if (command === 'list') {
    const names = listPhotos()
    console.log(names.length ? names.join('\n') : 'No photos yet.')
    if (names.length > MAX_PHOTOS) console.log(`Only the first ${MAX_PHOTOS} appear on the TV.`)
  } else if (command === 'remove' && rest.length === 1) {
    console.log(removePhoto(rest[0]) ? 'Removed.' : 'No photo with that name.')
  } else if (command === 'folder') {
    console.log('~/Library/Application Support/Hafa TV/Photos')
  } else {
    console.log('Usage: node photos.mjs add <pictures…> | list | remove <name> | folder')
    process.exitCode = 1
  }
}
