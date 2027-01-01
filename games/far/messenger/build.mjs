// Puts what Cloudflare would need in a new folder: the program, the page's files with their headers, and the settings.
// It sends nothing anywhere, and there's no account, address or key in it.
//
//   node games/far/messenger/build.mjs --out ../messenger-build
//
// To try it on this computer, in the program Cloudflare runs (wrangler stays outside the repo), see games/try/README.md.

import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { loadContent } from '../../content.mjs'
import { MODULES_DIR, loadModules, onShelf } from '../../modules.mjs'
import { siteFiles, siteHeaders } from '../site.mjs'

const FAR_DIR = fileURLToPath(new URL('..', import.meta.url))
const PROGRAM = ['rules.mjs', 'messenger/messenger.mjs', 'messenger/worker.mjs']
const PICTURE = '/far/picture.html'

export const SETTINGS = {
  name: 'far-messenger',
  main: 'program/messenger/worker.mjs',
  compatibility_date: '2026-10-01',
  compatibility_flags: ['nodejs_compat'],
  workers_dev: true,
  preview_urls: false,
  observability: { enabled: false },
  assets: { directory: 'site', binding: 'ASSETS', html_handling: 'none', not_found_handling: 'none', run_worker_first: ['/', '/line', '/house'] },
  durable_objects: { bindings: [{ name: 'MESSENGER', class_name: 'Messenger' }] },
  migrations: [{ tag: 'v1', new_sqlite_classes: ['Messenger'] }],
}

// Two rules that both fit are joined, so the picture's own rule first takes away what it says anew.
export function headersFile() {
  const all = siteHeaders('/')
  const picture = Object.entries(siteHeaders(PICTURE)).filter(([name, value]) => value !== all[name])
  return [
    '/*', ...Object.entries(all).map(([name, value]) => `  ${name}: ${value}`), '',
    PICTURE, ...picture.flatMap(([name, value]) => [`  ! ${name}`, `  ${name}: ${value}`]), '',
  ].join('\n')
}

export async function build(out) {
  mkdirSync(out) // A new one, so that nothing old is in it.
  const { modules } = await loadModules([MODULES_DIR])
  for (const [path, { bytes }] of siteFiles({ art: loadContent().art, modules: onShelf(modules) })) {
    const file = join(out, 'site', path === '/' ? 'index.html' : path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, bytes)
  }
  writeFileSync(join(out, 'site/_headers'), headersFile())
  for (const file of PROGRAM) cpSync(join(FAR_DIR, file), join(out, 'program', file))
  writeFileSync(join(out, 'wrangler.json'), `${JSON.stringify(SETTINGS, null, 2)}\n`)
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values: { out } } = parseArgs({ options: { out: { type: 'string' } } })
  if (!out) throw new Error('Say where with --out.')
  await build(resolve(out))
  console.log(resolve(out))
}
