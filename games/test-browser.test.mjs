import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import test from 'node:test'

const alive = pid => {
  try { return process.kill(pid, 0) } catch { return false }
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(`${signal} in the middle of a page test takes Chrome and its folder with it`, { timeout: 40_000 }, async t => {
    const script = `
      import { openBrowser } from ${JSON.stringify(new URL('./test-browser.mjs', import.meta.url).href)}
      const browser = await openBrowser({ after() {}, diagnostic() {} })
      console.log(JSON.stringify(browser && { pid: browser.pid, profile: browser.profile }))
      if (browser) setInterval(() => {}, 1_000)`
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] })
    const exit = once(child, 'exit')
    t.after(() => child.kill('SIGKILL'))
    const browser = JSON.parse(String((await once(child.stdout, 'data'))[0]))
    if (!browser) return t.skip('no Chrome here')
    t.after(() => alive(browser.pid) && process.kill(browser.pid, 'SIGKILL'))
    assert.ok(alive(browser.pid) && existsSync(browser.profile))
    child.kill(signal)
    await exit
    for (let i = 0; i < 100 && alive(browser.pid); i++) await new Promise(done => setTimeout(done, 50))
    assert.equal(alive(browser.pid), false, 'Chrome is gone')
    assert.equal(existsSync(browser.profile), false, 'and its folder too')
  })
}
