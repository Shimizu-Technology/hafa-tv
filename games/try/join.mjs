// Puts every open branch of the party games together, from the newest heads:
//
//   node games/try/join.mjs                joins them and says what came of it
//   node games/try/join.mjs --push         adds what is new to integration/p7-all-games, where others may stand on it
//   node games/try/join.mjs --out <dir>    and checks it out in a new folder, to play it
//   node games/try/join.mjs --at feature/p7.20-choosing=392d430    not its newest head but this one
//   node games/try/join.mjs --settle       shows the exact text of what collides, for `settled.mjs`
//
// It stops at the first collision and says which two branches it's between. One that somebody has decided is
// in settled.mjs, and holds only as long as both branches (or the second one) still say exactly the same there.
// Nothing here touches your branch, your files or another worktree.

import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { SETTLED } from './settled.mjs'

export const BRANCHES = [
  ['feature/p7.01-game-contract', 'contract #95'],
  ['feature/p7.03-game-look', 'look #96'],
  ['feature/p7.04-game-words', 'words #94'],
  ['feature/p7.24-word-pictures', 'word pictures #123'],
  ['feature/p7.20-choosing', 'choosing #99'],
  ['feature/p7.01b-live-path', 'live path #101'],
  ['feature/p7-game-likely', "Who's Most Likely To #97"],
  ['feature/p7-game-charades', 'Charades #98'],
  ['feature/p7-game-imposter', 'Imposter #100'],
  ['feature/p7-game-fake', 'Fake Answer #104'],
  ['feature/p7-game-year', 'Guess the Year #109'],
  ['feature/p7-game-photo', 'Photo Reveal #110'],
  ['feature/p7-game-splash', 'Color Splash #103'],
  ['feature/p7-game-sumo', 'Crab Sumo #113'],
  ['feature/p7-game-coconut', 'Coconut Catch #114'],
  ['feature/p7-game-canoe', 'Canoe Race #115'],
  ['feature/p7.21-control-games', 'Games page #102'],
  ['feature/p7.23-install-game-files', 'installing the games #121'],
  ['feature/p7.02-harness', 'harness #105'],
  ['feature/p7.30-together', 'this script and the evening'],
]
const INTO = 'integration/p7-all-games'

const HUNK = /^<{7} [^\n]*\n([\s\S]*?)^={7}\n([\s\S]*?)^>{7} [^\n]*\n/gm
export const nameOf = (file, ours, theirs) => createHash('sha256').update([file, ours, theirs].join('\0')).digest('hex').slice(0, 12)

// Puts the decided text in for every collision in a file. `open` are the ones nobody has decided.
export function settle(file, text, settled = SETTLED) {
  const open = []
  const used = []
  const done = text.replace(HUNK, (all, ours, theirs) => {
    // For a decision that holds whatever the first side says, the name is `any-` and the second side's.
    const [exact, any] = [nameOf(file, ours, theirs), `any-${nameOf(file, '', theirs)}`]
    const name = Object.hasOwn(settled, exact) ? exact : any
    const how = settled[name]
    if (!how) {
      open.push({ name: `${exact} or ${any}`, ours, theirs })
      return all
    }
    used.push(name)
    return how.text ?? { both: ours + (how.between ?? '') + theirs, first: ours, second: theirs }[how.keep]
  })
  return { text: done, open, used }
}

// Both sides can be right and the two together no program.
function broken(at, file, text) {
  if (!/\.m?js$/.test(file)) return
  writeFileSync(at, text)
  const { status, stderr } = spawnSync(process.execPath, ['--check', at], { encoding: 'utf8' })
  if (status !== 0) throw new Error(`${file} doesn't parse as settled.mjs has it: ${stderr.split('\n').find(line => /Error/.test(line))}`)
}

export function joinBranches(branches, { cwd = process.cwd(), settled = SETTLED, say = () => {} } = {}) {
  const git = (args, options = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28, ...options })
  const merge = (a, b) => {
    const { status, stdout, stderr } = spawnSync('git', ['-c', 'merge.conflictStyle=merge', 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', a, b], { cwd, encoding: 'utf8' })
    if (status !== 0 && status !== 1) throw new Error(stderr.trim())
    const [tree, ...files] = stdout.split('\0').filter(Boolean)
    return { tree, files }
  }
  const joined = []
  let head = null
  for (const [ref, name] of branches) {
    const tip = git(['rev-parse', '--verify', `${ref}^{commit}`]).trim()
    if (head === null) {
      head = tip
      joined.push({ ref, name, tip })
      say(`${tip.slice(0, 7)}  ${name}`)
      continue
    }
    if (spawnSync('git', ['merge-base', '--is-ancestor', tip, head], { cwd }).status === 0) {
      joined.push({ ref, name, tip })
      say(`${tip.slice(0, 7)}  ${name}, in there already`)
      continue
    }
    let { tree, files } = merge(head, tip)
    const open = []
    const choices = []
    if (files.length > 0) {
      const folder = mkdtempSync(join(tmpdir(), 'hafa-join-'))
      try {
        const env = { ...process.env, GIT_INDEX_FILE: join(folder, 'index') }
        git(['read-tree', tree], { env })
        for (const file of files) {
          const [mode, , id] = git(['ls-tree', tree, '--', file]).split(/\s/)
          const result = id ? settle(file, git(['cat-file', 'blob', id]), settled) : { open: [], used: [] }
          choices.push(...result.used)
          // Without a hunk it's something else, like a file one branch deletes: nobody can settle that by its text.
          if (result.open.length > 0 || result.used.length === 0) open.push({ file, hunks: result.open })
          else {
            broken(join(folder, basename(file)), file, result.text)
            const blob = git(['hash-object', '-w', '--stdin'], { input: result.text }).trim()
            git(['update-index', '--cacheinfo', `${mode},${blob},${file}`], { env })
          }
        }
        tree = git(['write-tree'], { env }).trim()
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }
    if (open.length > 0) {
      const same = new Set(open.map(({ file }) => file))
      const between = joined.map(other => ({ ...other, files: merge(other.tip, tip).files.filter(file => same.has(file)) }))
        .filter(({ files: shared }) => shared.length > 0)
      return { joined, head: null, collision: { ref, name, open, between } }
    }
    const message = `Join ${name} (${tip.slice(0, 7)})${choices.length > 0 ? `\n\nDecided in games/try/settled.mjs: ${choices.join(', ')}` : ''}`
    head = git(['commit-tree', tree, '-p', head, '-p', tip, '-m', message]).trim()
    joined.push({ ref, name, tip, choices })
    say(`${tip.slice(0, 7)}  ${name}${choices.length > 0 ? `, ${choices.length} decided collisions` : ''}`)
  }
  return { joined, head, collision: null }
}

function main() {
  const { values } = parseArgs({ options: { push: { type: 'boolean' }, out: { type: 'string' }, settle: { type: 'boolean' }, at: { type: 'string', multiple: true, default: [] } } })
  const held = new Map(values.at.map(pair => pair.split('=')))
  for (const [ref, tip] of held) if (!tip || !BRANCHES.some(([one]) => one === ref)) throw new Error(`--at takes <branch>=<commit> of a branch in the list, not ${ref}`)
  const out = values.out && resolve(values.out)
  if (out && existsSync(out)) throw new Error(`${out} is there already`)
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
  git('fetch', '--quiet', 'origin')
  const there = values.push && git('ls-remote', 'origin', `refs/heads/${INTO}`) ? [[`origin/${INTO}`, 'what is there']] : []
  const { head, collision } = joinBranches([...there, ...BRANCHES.map(([ref, name]) => (held.has(ref) ? [held.get(ref), `${name}, held here`] : [`origin/${ref}`, name]))], { say: console.log })
  if (collision) {
    console.log(`\nSTOPPED at ${collision.name}.`)
    for (const { name, files } of collision.between) console.log(`  ${collision.name} and ${name} both change ${files.join(' and ')}`)
    if (collision.between.length === 0) console.log('  No two branches collide by themselves: it takes three of them.')
    for (const { file, hunks } of collision.open) {
      console.log(`  ${file}: ${hunks.length || 'not a text'} ${hunks.length === 1 ? 'place' : 'places'} nobody has decided`)
      if (values.settle) for (const { name, ours, theirs } of hunks) console.log(`\n--- ${name}, first\n${ours}--- second\n${theirs}`)
    }
    if (!values.settle) console.log('--settle shows them.')
    process.exitCode = 1
    return
  }
  console.log(`\nAll together: ${head}`)
  if (values.push) {
    git('push', '--quiet', 'origin', `${head}:refs/heads/${INTO}`)
    console.log(`It's on ${INTO}.`)
  }
  if (out) {
    git('clone', '--quiet', '--no-checkout', '--shared', '.', out)
    execFileSync('git', ['checkout', '--quiet', '--detach', head], { cwd: out })
    console.log(`It's in ${out}.`)
  }
}

if (import.meta.main ?? process.argv[1]?.endsWith('/try/join.mjs')) main()
