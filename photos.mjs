// Household photos for the home screen backdrop. Nothing is uploaded over HTTP.
// The operator adds pictures on the Mac with `node photos.mjs add <files>`. Adding converts each
// picture (including iPhone HEIC) to a TV-sized JPEG, so the host only reads small files at start.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const MAX_PHOTOS = 24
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
// Gives up with no photos at the deadline, even while a file system call is still pending,
// so slow storage never delays a launcher. Nothing read after the deadline is published.
export async function loadPhotos(folder = photoFolder(), { limit = MAX_PHOTOS, deadline = 2000, now = Date.now,
  fs = { readdir, lstat, readFile } } = {}) {
  const stop = now() + deadline
  // Shared with the timer, so giving up also releases every picture read so far,
  // even while a stalled call keeps the loader itself alive.
  const assets = new Map()
  let expired = false, timer
  const giveUp = new Promise(done => {
    timer = setTimeout(() => { expired = true; assets.clear(); done({ assets: new Map(), skipped: 0, expired: true }) }, deadline)
  })
  const late = () => expired || now() >= stop
  const work = (async () => {
    let skipped = 0
    let names
    try { names = (await fs.readdir(folder)).filter(name => !name.startsWith('.')).sort() } catch { return { assets, skipped } }
    for (const name of names) {
      if (late()) return { assets: new Map(), skipped: names.length, expired: true }
      if (!NAME.test(name) || assets.size >= limit) { skipped++; continue }
      const kept = await take(fs, join(folder, name), assets, late).catch(() => false)
      if (late()) return { assets: new Map(), skipped: names.length, expired: true }
      if (!kept) skipped++
    }
    if (late()) return { assets: new Map(), skipped: names.length, expired: true }
    return { assets, skipped }
  })()
  try {
    return await Promise.race([work, giveUp])
  } finally {
    clearTimeout(timer)
  }
}

// Reads one photo into the map. The buffer lives only in this call and the map, so a loader
// left waiting on a stalled read keeps no picture alive after the map is cleared.
async function take(fs, path, assets, late) {
  const info = await fs.lstat(path)
  if (late() || !info.isFile() || info.size > MAX_SERVED) return false
  const data = await fs.readFile(path)
  if (late() || !isJpeg(data) || data.length > MAX_SERVED) return false
  assets.set('/photos/' + assets.size, ['image/jpeg', data])
  return true
}

// Launchers start at once with no photos. The shared map fills in a single step once loading
// finishes, so a page sees either no photos or the full set.
export function photoSource(home, load = loadPhotos) {
  const source = { assets: new Map(), ready: Promise.resolve() }
  if (!home) return source
  source.ready = Promise.resolve().then(() => load(photoFolder(home))).then(({ assets }) => {
    for (const [path, value] of assets) source.assets.set(path, value)
  }, () => {})
  return source
}

// Wait briefly for a background load before serving the page, so it gets the real count.
// Never waits longer than `limit`; a slower load leaves that page with the plain background.
export function settled(source, limit = 1000) {
  if (!source?.ready) return Promise.resolve()
  let timer
  return Promise.race([source.ready, new Promise(done => { timer = setTimeout(done, limit) })])
    .finally(() => clearTimeout(timer))
}

// Tell the page how many photos exist. The count is the only value injected.
export function withPhotos(html, count) {
  if (!Number.isInteger(count) || count < 1 || count > 48) return html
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
