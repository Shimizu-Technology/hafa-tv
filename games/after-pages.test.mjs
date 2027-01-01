// The screen after a game, on the TV, in the cases that could break it: steps or a list, long names, no points, medals.
// PICTURES=<folder> keeps a picture of each.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { encodeQR } from './qr.mjs'
import { startFixtureServer } from './fixture-server.mjs'
import { openBrowser } from './test-browser.mjs'

const NAMES = ['Kai', 'Lani', 'Tano', 'Isa', 'Malia', 'Sina', 'Maximilian W', 'WWWWWWWWWWWW']
const PRIZES = ['Most likely to become famous on the island', 'Most likely to talk to every dog', 'Most likely to sleep through a storm', 'Life of the party']
const seat = (i, more) => ({ id: `p${i}`, avatar: `avatar-0${i + 1}`, colorSlot: i, name: NAMES[i], away: false, isHost: i === 0, ...more })
const ended = (rows, more = {}) => {
  const standings = rows.map(([place, score, note], i) => seat(i, { place, score, ...(note ? { note } : {}) }))
  return { viewer: 'tv', status: 'results', game: 'match', title: 'Picture Match-Up', stageNumber: 9, code: 'BCDF', seatsMax: 8, players: standings, standings, ...more }
}
const bubbles = (...counts) => counts.map(([place, count]) => [place, count, `${count} bubbles`])
const medals = (...won) => won.map((count, i) => ({ person: `h${i}`, name: NAMES[i], avatar: `avatar-0${i + 1}`, colorSlot: i, won: count }))
const CASES = {
  'one': ended(bubbles([1, 35])),
  'two': ended(bubbles([1, 35], [2, 32]), { medals: medals(2, 1) }),
  'wide-first': (view => ({ ...view, players: view.standings }))((view => ({ ...view, standings: view.standings.map((one, i) => ({ ...one, name: ['WWWWWWWWWWWW', 'Maximilian W', 'MMMMMMMMMMMM'][i] })) }))(ended(bubbles([1, 35], [2, 32], [3, 29])))),
  'two-first': ended(bubbles([1, 35], [1, 35])),
  'three': ended([[1, 4200, '7 right'], [2, 3100, '5 right'], [3, 900]], { medals: medals(3, 1, 12) }),
  'five': ended(bubbles([1, 35], [2, 32], [3, 29], [4, 26], [5, 3])),
  'eight': ended(NAMES.map((_, i) => [i + 1, 4200 - i * 500]), { medals: medals(1, 2, 3, 4, 5, 6, 7, 8), endMessage: 'Great drawings everyone!' }),
  'eight-tied': ended(NAMES.map((_, i) => [i < 5 ? 1 : 6, i < 5 ? 3000 : 0])),
  'no-points': ended(NAMES.map((_, i) => [null, null, PRIZES[i % 4]]), { moment: { ids: ['p0'], text: 'What an evening!' } }),
  'nobody-scored': ended([[1, 0], [1, 0], [1, 0]]),
  'newcomer': (view => ({ ...view, players: [...view.players, seat(6, {})] }))(ended(bubbles([1, 35], [2, 32], [3, 29], [4, 26]), { medals: medals(1) })),
  'computer': ended([[1, 4], [2, 1]], { againstComputer: true, moment: { ids: ['p0'], text: 'Kai and Lani beat the computer!' } }),
  'everybody-left': ended([], { players: [], endReason: 'everyone-left' })
}

// Words that are cut, smaller than somebody on the sofa can read, over one another or off the picture's safe part.
const WRONG = `(() => {
  const zoom = innerWidth / 1280
  const nodes = [...document.querySelectorAll('#stage *')].filter(node => node.offsetParent && [...node.childNodes].some(one => one.nodeType === 3 && one.textContent.trim()))
    .filter(node => getComputedStyle(node).visibility !== 'hidden' && Number(getComputedStyle(node).opacity) > 0)
  const boxes = nodes.map(node => { const range = document.createRange(); range.selectNodeContents(node); const { left, top, right, bottom } = range.getBoundingClientRect(); const air = (bottom - top) * 0.16 / range.getClientRects().length; return { text: node.textContent, node, left, top: top + air, right, bottom: bottom - air } })
  const wrong = []
  boxes.forEach((one, i) => {
    if (parseFloat(getComputedStyle(one.node).fontSize) * (one.node.closest('.results-layout') ? 1 : 1 / zoom) < 23.9) wrong.push('small: ' + one.text)
    if (one.left < innerWidth * 0.05 - 1 || one.right > innerWidth * 0.95 + 1 || one.top < innerHeight * 0.05 - 1 || one.bottom > innerHeight * 0.95 + 1) wrong.push('outside: ' + one.text)
    const plate = one.node.closest('.standing-name, .standing-deed, .results-medal, .newcomer-chip, .tv-cta-btn, .standing-row')
    if (plate) { const at = plate.getBoundingClientRect(); if (one.left < at.left - 1 || one.right > at.right + 1) wrong.push('cut: ' + one.text) }
    boxes.slice(i + 1).forEach(two => {
      if (!one.node.contains(two.node) && !two.node.contains(one.node) && Math.min(one.right, two.right) - Math.max(one.left, two.left) > 2 && Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > 2) wrong.push('over: ' + one.text + ' / ' + two.text)
    })
  })
  return wrong
})()`

test('after a game: whoever won stands highest, only the first has a number, and nothing is cut', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer()
  t.after(() => server.close())
  const games = [{ id: 'match', title: 'Picture Match-Up', icon: 'match', uses: 'phones', ok: true, min: 1, max: 8 }]
  const said = {}
  const wrong = {}
  for (const [width, height] of [[1280, 720], [1920, 1080]]) {
    const tv = await browser.page({ width, height, url: 'about:blank' })
    await tv.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.EventSource = class { addEventListener() {} close() {} }' })
    await tv.send('Page.navigate', { url: `${server.screenUrl}/` })
    await tv.until(`typeof HafaGameScreen === 'object' && document.readyState === 'complete'`)
    await tv.run(`(() => {
      const at = id => document.getElementById(id)
      at('stage').classList.add('tv-mode')
      at('screen-root').replaceChildren()
      window.__r = HafaGameScreen.createScreenRenderer({ stageEl: at('stage'), screenRoot: at('screen-root'), headerContext: at('header-context'), roundPill: at('round-pill'),
        joinLine: at('join-line'), joinLetters: at('join-letters'), backHint: at('back-hint') }, { onSignal() {}, onPhotos() {} })
      window.__r.setRoomInfo(${JSON.stringify({ address: 'https://games.example.test:8756/', code: 'BCDF', qr: encodeQR('https://games.example.test:8756/#BCDF') })})
    })()`)
    await tv.until(`document.getElementById('stage').hasAttribute('data-warm') || (window.__r.setView(${JSON.stringify(CASES.one)}), false)`)
    await tv.until(`document.fonts.size === 0 || [...document.fonts].every(one => one.status === 'loaded')`)
    for (const [name, view] of Object.entries(CASES)) {
      await tv.run(`window.__r.setView(${JSON.stringify({ ...view, setup: { v: 2, chosen: 'match', games, options: [], connected: view.players.length } })})`)
      if (process.env.PICTURES) await tv.shot(join(process.env.PICTURES, `after-${name}-${width}.png`))
      const found = await tv.run(WRONG)
      if (found.length > 0) wrong[`${name} at ${width}`] = found
      said[name] = await tv.run(`({
        steps: [...document.querySelectorAll('.is-step')].filter(node => node.offsetParent).map(node => [node.querySelector('.standing-name').textContent, Math.round(node.getBoundingClientRect().height / (innerWidth / 1280)), node.querySelector('.standing-place').textContent]),
        medals: [...document.querySelectorAll('.results-medal')].filter(node => node.offsetParent).map(node => node.getAttribute('aria-label')),
        code: Boolean(document.querySelector('.results-layout .qr-panel').offsetParent)
      })`)
    }
  }
  assert.deepEqual(wrong, {})
  const heights = said.five.steps.map(([, high]) => high)
  assert.ok(heights[0] > heights[1] && heights[1] > heights[2], JSON.stringify(heights))
  assert.deepEqual(said.five.steps.map(([name, , place]) => [name, place]), [['Kai', '1'], ['Lani', ''], ['Tano', '']])
  const [one, two] = said['two-first'].steps
  assert.equal(one[1], two[1], 'the same height for both who are first')
  for (const name of ['eight-tied', 'no-points', 'nobody-scored']) assert.deepEqual(said[name].steps, [], name)
  assert.deepEqual(said.two.medals, ['Kai, 2 medals', 'Lani, 1 medal'])
  assert.deepEqual(said.newcomer.medals, [], 'whoever just came in has that line')
})
