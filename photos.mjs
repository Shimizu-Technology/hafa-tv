// Household photos for the home screen backdrop. Nothing is uploaded over HTTP.
// The operator adds pictures on the Mac with `node photos.mjs add <files>`. Adding converts each
// picture (including iPhone HEIC) to a TV-sized JPEG, so the host only reads small files at start.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const MAX_PHOTOS = 24
const MAX_SERVED = 4 * 1024 * 1024
const NAME = /^[0-9a-f]{16}\.jpg$/

// Outside Pictures, Desktop and Documents so macOS never pauses the host for a folder prompt.
export function photoFolder(home = homedir()) {
  return join(home, 'Library', 'Application Support', 'Hafa TV', 'Photos')
}

// Trust the bytes, not the file name.
export function isJpeg(data) {
  return data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
}

// Read at most MAX_PHOTOS prepared JPEGs. Anything else in the folder is ignored and counted.
export function loadPhotos(folder = photoFolder(), { limit = MAX_PHOTOS } = {}) {
  const assets = new Map()
  let skipped = 0
  let names
  try { names = readdirSync(folder).sort() } catch { return { assets, skipped } }
  for (const name of names) {
    if (name.startsWith('.')) continue
    if (!NAME.test(name) || assets.size >= limit) { skipped++; continue }
    try {
      const path = join(folder, name)
      const info = lstatSync(path)
      if (!info.isFile() || info.size > MAX_SERVED) { skipped++; continue }
      const data = readFileSync(path)
      if (!isJpeg(data)) { skipped++; continue }
      assets.set('/photos/' + assets.size, ['image/jpeg', data])
    } catch {
      skipped++
    }
  }
  return { assets, skipped }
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
  const work = mkdtempSync(join(tmpdir(), 'hafa-tv-photo-'))
  const results = []
  try {
    for (const file of files) {
      const label = basename(file)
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
        results.push([label, true])
      } catch {
        results.push([label, false])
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
    for (const [label, ok] of addPhotos(rest)) console.log((ok ? 'Added ' : 'Could not add ') + label)
  } else if (command === 'list') {
    const names = listPhotos()
    console.log(names.length ? names.join('\n') : 'No photos yet.')
    if (names.length > MAX_PHOTOS) console.log(`Only the first ${MAX_PHOTOS} appear on the TV.`)
  } else if (command === 'remove' && rest.length === 1) {
    console.log(removePhoto(rest[0]) ? 'Removed.' : 'No photo with that name.')
  } else if (command === 'folder') {
    console.log(photoFolder())
  } else {
    console.log('Usage: node photos.mjs add <pictures…> | list | remove <name> | folder')
    process.exitCode = 1
  }
}
