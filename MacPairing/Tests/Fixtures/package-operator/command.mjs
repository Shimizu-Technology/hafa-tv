import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const [launcher, ...args] = process.argv.slice(2)
const command = basename(launcher)
const env = process.env
appendFileSync(env.TEST_LOG, JSON.stringify([command, ...args]) + '\n')

switch (command) {
  case 'swift': {
    assert.deepEqual(args.slice(0, 5), ['build', '--package-path', 'MacPairing', '-c', 'release'])
    if (args[5] === '--scratch-path') {
      const mode = { '-DHAFATV_JELLYFIN': 'jellyfin', '-DHAFATV_FAVORITES': 'favorites' }[args[8]] ?? 'fixed'
      assert.deepEqual(args.splice(5, 4), [
        '--scratch-path', join(env.PWD, 'MacPairing/.build', mode),
        '-Xswiftc', { jellyfin: '-DHAFATV_JELLYFIN', favorites: '-DHAFATV_FAVORITES', fixed: '-DHAFATV_FIXED_REHEARSAL' }[mode]
      ])
    }
    if (args[5] === '--show-bin-path') {
      assert.equal(args.length, 6)
      console.log(env.TEST_BIN)
    } else {
      assert.equal(args[5], '--product')
      assert.equal(args.length, 7)
      writeFileSync(join(env.TEST_BIN, args[6]), args[6], { mode: 0o755 })
    }
    break
  }
  case 'node':
    if (args[0] === '-p') {
      assert.deepEqual(args, ['-p', 'process.execPath'])
      console.log(join(env.PATH, 'node'))
    } else {
      assert.equal(args[0], '-e')
      assert.equal(args.length, 2)
      if (env.TEST_FAILURE === 'node-version') process.exitCode = 1
      else if (args[1].includes('node:sqlite')) console.log('/opt/homebrew/bin/node')
    }
    break
  case 'plutil': {
    // Model plist updates as JSON. Only Apple's plutil can validate the real plist output.
    const [operation, key, type, value, path] = args
    if (operation === '-create') {
      assert.equal(key, 'xml1')
      assert.equal(args.length, 3)
      writeFileSync(type, '{}', { flag: 'wx' })
    } else {
      const fields = JSON.parse(readFileSync(path, 'utf8'))
      assert.equal(args.length, 5)
      assert.equal(Object.hasOwn(fields, key), operation === '-replace')
      assert.ok(operation === '-insert' || operation === '-replace')
      assert.ok(type === '-string' || type === '-json')
      fields[key] = type === '-json' ? JSON.parse(value) : value
      writeFileSync(path, JSON.stringify(fields))
    }
    break
  }
  case 'codesign':
    assert.ok(existsSync(join(args.at(-1), 'Contents', 'Info.plist')))
    assert.ok(args[0] === '--sign' || args[0] === '--verify')
    if (args[0] === env.TEST_FAILURE) process.exitCode = 1
    break
  default:
    assert.fail('Unexpected packaging command')
}
