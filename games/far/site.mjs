// Everything a guest's page is made of, by address: the page itself, what it borrows from the phone's page and the TV's,
// and the games they can play. All of it is in this public repo, and nothing in it is about a home. Nothing at home
// serves these files. The messenger will, and until then only games/try/far.mjs does.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { entryOf } from './list.mjs'

const GAMES_DIR = fileURLToPath(new URL('..', import.meta.url))
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', json: 'application/json' }

const FILES = {
  '/': 'far/page/index.html',
  '/far/page.css': 'far/page/page.css',
  '/far/page.js': 'far/page/page.js',
  '/far/talk.js': 'far/page/talk.js',
  '/far/heard.js': 'far/page/heard.js',
  '/far/play.js': 'far/page/play.js',
  '/far/names.js': 'far/page/names.js',
  '/far/hands.js': 'far/page/hands.js',
  '/far/wave.svg': 'far/page/wave.svg',
  '/far/heart.svg': 'far/page/heart.svg',
  '/far/laugh.svg': 'far/page/laugh.svg',
  '/far/star.svg': 'art/star.svg',
  '/far/picture.html': 'far/page/picture.html',
  '/far/picture.css': 'far/page/picture.css',
  '/far/slow.js': 'far/page/slow.js',
  '/far/picture.js': 'far/page/picture.js',
  '/app.js': 'public/app.js', // Without the phone's own page it only lends its functions.
  '/app.css': 'public/app.css',
  '/panel-host.js': 'panel-host.js',
  '/live/phone.js': 'live/phone.js',
  '/live/phone.css': 'live/phone.css',
  '/screen/live.js': 'live/tv.js',
  '/screen/screen.js': 'screen/screen.js',
  '/screen/screen.css': 'screen/screen.css',
}

// What every answer says. The picture is a page inside the page, and nobody else may put either in theirs.
export const siteHeaders = path => ({
  'Content-Security-Policy': "default-src 'none'; connect-src 'self'; img-src 'self'; script-src 'self'; style-src 'self'; frame-src 'self'; "
    + `form-action 'none'; base-uri 'none'; frame-ancestors ${path === '/far/picture.html' ? "'self'" : "'none'"}`,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex',
})

// -> Map of address -> { type, bytes }
export function siteFiles({ art, modules }) {
  const site = new Map()
  const add = (path, bytes, type = TYPES[path.split('.').pop()] ?? TYPES.html) => site.set(path, { type: `${type}; charset=utf-8`, bytes })
  for (const [path, file] of Object.entries(FILES)) add(path, readFileSync(join(GAMES_DIR, file)))
  for (const [key, svg] of art) add(`/art/${key}.svg`, Buffer.from(svg))
  add('/art/list.json', Buffer.from(JSON.stringify([...art.keys()])))
  for (const module of modules) {
    if (entryOf({ id: module.manifest.id, needs: module.manifest.needs, body: module.manifest.body }) === null) continue
    for (const list of ['phone', 'tv']) for (const [path, asset] of module.files[list]) site.set(path, asset)
  }
  return site
}
