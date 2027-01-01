// The games as they are in the repo, but some of them with `"shelf": false`: what keeps a game hidden is tested with a real one,
// also while no game in the repo is hidden.
import { constants, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = fileURLToPath(new URL('..', import.meta.url))

// -> { dir, remove }. `dir` is for moduleDirs, instead of MODULES_DIR.
export function hide(...ids) {
  const top = mkdtempSync(join(tmpdir(), 'hafa-hidden-')), dir = join(top, 'games/modules')
  mkdirSync(join(top, 'games'))
  // What their rules import is where they expect it.
  for (const [folder, own] of [['', 'games'], ['games', 'modules']]) {
    for (const name of readdirSync(join(REPO, folder))) if (name !== own) symlinkSync(join(REPO, folder, name), join(top, folder, name))
  }
  cpSync(join(REPO, 'games/modules'), dir, { recursive: true, mode: constants.COPYFILE_FICLONE, filter: path => !path.endsWith('.test.mjs') })
  for (const id of ids) {
    const path = join(dir, id, 'game.json')
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), shelf: false }))
  }
  return { dir, remove: () => rmSync(top, { recursive: true, force: true }) }
}
