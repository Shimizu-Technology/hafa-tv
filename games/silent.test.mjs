import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

// Tests, films and the stage run on computers somebody is using. A browser nobody sees must not be heard either.
// The stage's own sound is taken from the page, so the flag doesn't touch what it sends.
test('every hidden browser started here is silent', () => {
  const self = fileURLToPath(import.meta.url)
  const root = fileURLToPath(new URL('..', import.meta.url))
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile() && /\.m?js$/.test(file.name))
    .map(file => join(file.parentPath, file.name))
    .filter(file => file !== self && !/\/(node_modules|\.git)\//.test(file))
  let found = 0
  for (const file of files) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!/\['--headless|, '--headless/.test(line)) continue
      found++
      assert.match(line, /--mute-audio/, `${file.slice(root.length)} starts a browser that can be heard`)
    }
  }
  assert.ok(found >= 5, `only ${found} places found`)
})
