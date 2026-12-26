// TV with the text size somebody has set on their phone, in a real browser: every word grows with it, and nothing lies
// over anything else.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { openBrowser } from '../games/test-browser.mjs'
import { startHouse } from './house.fixture.mjs'
import { person } from './photo-library.fixture.mjs'

const KEYS = ['powerOff', 'volumeUp', 'volumeDown', 'mute', 'home', 'back', 'up', 'down', 'left', 'right', 'ok', 'input']

// The words of the doors, the volume and the tabs, how large they are, and what is wrong with them.
const look = `(() => {
  const words = [...document.querySelectorAll('.tv-door span:not(.count), .tv-dock .remote-label, .tv-more-button, .tab-links a > span:not(.count)')].filter(item => item.offsetParent)
  const wrong = []
  const sizes = {}
  for (const item of words) {
    const name = item.textContent.trim()
    sizes[name] = parseFloat(getComputedStyle(item).fontSize)
    const range = document.createRange()
    range.selectNodeContents(item)
    const text = range.getBoundingClientRect()
    const around = item.closest('button, a').getBoundingClientRect()
    if (text.left < around.left - .5 || text.right > around.right + .5 || text.top < around.top - .5 || text.bottom > around.bottom + .5) wrong.push(name + ' sticks out')
    // A word that is on the screen can be seen: nothing lies over any of its corners.
    for (const x of [text.left + 2, text.right - 2]) for (const y of [text.top + 2, text.bottom - 2]) {
      if (y < 0 || y >= innerHeight || item.closest('nav')) continue
      const on = document.elementFromPoint(x, y)
      if (!on) continue // Past the edge.
      const tabs = on.closest('nav')
      if (!tabs && !item.closest('button, a').contains(on)) wrong.push(name + ' is covered by ' + (on.className || on.tagName))
    }
  }
  if (document.documentElement.scrollWidth > innerWidth) wrong.push('the page is wider than the screen')
  return { sizes, wrong: [...new Set(wrong)], pinned: getComputedStyle(document.querySelector('.tv-dock')).position === 'fixed',
    seen: words.filter(item => item.closest('.tv-door') && item.getBoundingClientRect().bottom < innerHeight).length }
})()`

test('on TV every word grows with the person’s text size, and large text puts the volume in the page', { timeout: 180_000 }, async t => {
  const someone = person('Someone')
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome')
  const house = await startHouse({ people: [someone] })
  t.after(() => house.close())
  house.tv.state.keys = KEYS
  const [name, value] = someone.cookie.split('=')

  // Letters are wider on one phone than on another.
  for (const [width, height, wider] of [[320, 568, 0], [320, 568, .06], [320, 568, .12], [320, 568, .25], [390, 664, 0], [390, 664, .1], [390, 844, 0]]) {
    const page = await browser.page({ width, height, mobile: true, url: 'about:blank' })
    await page.send('Network.setCookie', { name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' })
    await page.send('Page.navigate', { url: house.control.origin + '/' })
    await page.until(`document.querySelector('.tv-dock .remote-label')?.offsetParent && document.querySelectorAll('.tv-door').length === 3`)
    const seen = {}
    await page.run(`{ const sheet = new CSSStyleSheet(); sheet.replaceSync('* { letter-spacing: ${wider}em !important }'); document.adoptedStyleSheets = [sheet] }`)
    for (const percent of process.env.HAFA_TEXT_SIZES?.split(',') ?? [100, 110, 120, 130, 200, 300]) {
      await page.run(`document.documentElement.style.fontSize = '${percent}%'; window.dispatchEvent(new Event('resize'))`)
      await new Promise(resolve => setTimeout(resolve, 300))
      const what = seen[percent] = await page.run(look)
      const where = `${width} by ${height}, ${percent}%, letters ${wider} em wider`
      if (process.env.HAFA_SHOTS) await page.shot(join(process.env.HAFA_SHOTS, `${width}-${height}-${wider}-${percent}.png`))
      assert.deepEqual(what.wrong, [], where)
      for (const [word, size] of Object.entries(what.sizes)) {
        assert.ok(Math.abs(size - seen[100].sizes[word] * percent / 100) < .1, `${where}: ${word} is ${size} px`)
      }
    }
    // More buttons with the text of 300%, the last one: the arrows can be reached, and nothing stays lying over them.
    await page.run(`document.querySelector('[data-control="more-buttons"]').click()`)
    await page.until(`document.querySelector('dialog[open] .more-end .remote-label')`)
    assert.equal(await page.run(`getComputedStyle(document.querySelector('.more-end')).position`), 'static')
    if (width === 390) assert.equal(seen[100].pinned, true, 'with the usual text the volume stays where it is')
    assert.equal(seen[200].pinned, false, 'with large text it stands in the page')
    assert.ok(seen[100].sizes.Photos >= 15 && seen[100].sizes.Louder >= 15 && seen[100].sizes['Add photos'] >= 17)
  }
})

test('on a phone on its side the tabs and the initial stay apart with every text size, and each does what it says', { timeout: 120_000 }, async t => {
  const someone = person('Someone with a long name')
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome')
  const house = await startHouse({ people: [someone] })
  t.after(() => house.close())
  house.tv.state.keys = KEYS
  const [name, value] = someone.cookie.split('=')
  for (const [width, height] of [[844, 390], [932, 430], [1280, 800]]) {
    const page = await browser.page({ width, height, mobile: true, url: 'about:blank' })
    await page.send('Network.setCookie', { name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' })
    await page.send('Page.navigate', { url: house.control.origin + '/' })
    await page.until(`document.querySelector('.bar-me .initial') && document.querySelectorAll('.tab-links a').length === 3`)
    for (const percent of [100, 125, 150, 200, 300]) {
      await page.run(`document.documentElement.style.fontSize = '${percent}%'; window.dispatchEvent(new Event('resize'))`)
      await new Promise(resolve => setTimeout(resolve, 300))
      if (process.env.HAFA_SHOTS) await page.shot(join(process.env.HAFA_SHOTS, `side-${width}-${height}-${percent}.png`))
      assert.deepEqual(await page.run(`(() => {
        const wrong = []
        const bar = document.querySelector('.tabs').getBoundingClientRect()
        for (const item of [...document.querySelectorAll('.tab-links a'), document.querySelector('.bar-me')]) {
          const { left, right, top, bottom } = item.getBoundingClientRect()
          if (left < 0 || right > innerWidth || top < bar.top - .5 || bottom > bar.bottom + .5) wrong.push(item.textContent + ' is cut off')
          for (const x of [left + 4, (left + right) / 2, right - 4]) if (document.elementFromPoint(x, (top + bottom) / 2)?.closest('a, button') !== item) wrong.push(item.textContent + ' is covered')
          for (const word of item.querySelectorAll('.tab-name')) if (word.getBoundingClientRect().right > right + .5) wrong.push(item.textContent + ' sticks out')
        }
        return wrong
      })()`), [], `${width} by ${height}, ${percent}%`)
    }
  }
})
