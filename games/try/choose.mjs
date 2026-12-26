// Choosing and starting a game the way people do it: with the TV's remote, over the control page's private
// socket, or (before the wall of games there was) with the crown player's old lobby.
//
// Every step is checked by itself. When the way that was asked for doesn't work, the socket does it, so that
// one broken button doesn't hide what comes after it.
//
//   'tv'        everything with the remote
//   'control'   everything over the socket
//   'both'      choosing and settings with the remote, starting over the socket

import { pause, until } from './server.mjs'

const KEY_MS = 160 // Between two presses on a remote.
const isHowTo = state => state.status === 'playing' && state.game?.stage === 'how-to'

// Presses the arrows until the thing is marked, as somebody does who looks at the TV and not at the code.
export async function moveTo(tv, key) {
  const look = () => tv.page.evaluate(wanted => {
    const keyOf = node => node.dataset.focusKey ?? (node.id === 'sound-toggle-btn' ? 'action:sound' : null)
    const place = node => {
      const { left, top, width, height } = node.getBoundingClientRect()
      return { x: left + width / 2, y: top + height / 2, height, key: keyOf(node) }
    }
    // With the settings open, only what's in them counts.
    const opened = [...document.querySelectorAll('[data-focus-key="settings:done"]')].find(node => node.offsetParent !== null)
    const isIn = node => !opened || /^(opt|settings):/.test(keyOf(node) ?? '')
    const seen = [...document.querySelectorAll('.is-focused, [data-focus-key]')].filter(node => node.offsetParent !== null && isIn(node))
    const [on, to] = [seen.find(node => node.classList.contains('is-focused')), seen.find(node => keyOf(node) === wanted)]
    return { on: on ? place(on) : null, to: to ? place(to) : null }
  }, key)
  const way = []
  for (let presses = 0; presses < 40; presses++) {
    const { on, to } = await look()
    if (!to) throw new Error(`there is no "${key}" on the TV`)
    if (on?.key === key) return presses
    const [dx, dy] = on ? [to.x - on.x, to.y - on.y] : [0, 1]
    const arrow = Math.abs(dy) > Math.min(on?.height ?? 0, to.height) / 2 ? (dy > 0 ? 'ArrowDown' : 'ArrowUp') : dx > 0 ? 'ArrowRight' : 'ArrowLeft'
    way.push(`${on?.key} ${arrow.slice(5)}`)
    await tv.page.keyboard.press(arrow)
    await pause(KEY_MS)
  }
  throw new Error(`"${key}" can't be reached with the arrows: ${way.slice(-4).join(', ')}`)
}

async function press(tv, key) {
  await moveTo(tv, key)
  await pause(KEY_MS)
  await tv.page.keyboard.press('Enter')
}

const works = (promise, ms, what) => until(promise, what, ms).then(() => true, () => false)

export async function startWith({ by, again, server, room, tv, crown, gameId, title, set, BadSetting, module, check, takePictures, say }) {
  const settings = () => room.getState().settings
  const isSet = ([key, value]) => settings().options[gameId][key] === value
  const isStarted = () => room.getState().status === 'playing'
  const wall = await tv.page.evaluate(() => Boolean(document.querySelector('[data-focus-key]')))

  if (!wall) {
    const refused = []
    for (const [key, value] of Object.entries(set)) {
      const result = server.hub.dispatch({ type: 'set-up', game: gameId, key, value })
      if (!result.ok) refused.push(`${key}=${value}: ${result.code}`)
    }
    if (refused.length > 0) {
      const rows = (module?.manifest.options ?? []).map(({ key, values }) => `${key}=${values.map(({ value }) => value).join('|')}`)
      throw new BadSetting(`The room refused ${refused.join(', ')}.${rows.length > 0 ? ` This game has ${rows.join(', ')}` : ''}`)
    }
    const startButton = crown.page.getByRole('button', { name: title }).first()
    if (await startButton.count() === 0) await crown.hand.tap(crown.page.getByRole('button', { name: 'More games' }))
    await crown.hand.tap(startButton)
    await until(isStarted, `${title} to start`)
  } else {
    const byControl = {
      choose: () => server.control('/choose', { game: gameId }),
      set: ([key, value]) => server.control('/set', { game: gameId, key, value }),
      start: () => server.control('/start', { game: gameId, room: room.getState().id, stage: room.getState().stageNumber }),
    }
    // One step by the remote, and by the socket when that doesn't do it.
    async function step(name, remote, socket, done, bySocket = by === 'control') {
      let problem = null
      if (bySocket) problem = await socket().then(({ status, text }) => (status === 200 ? null : `the socket said ${text}`))
      else {
        problem = await remote().then(() => null, error => String(error.message).split('\n')[0])
        if (!await works(done, 5_000, name)) problem ??= 'nothing happened after OK'
      }
      const did = await works(done, 1_000, name)
      check(name, did && !problem, problem ?? 'nothing changed')
      if (did || bySocket) return
      const { status, text } = await socket()
      if (status !== 200) throw new Error(`${name}, and the socket said ${text}`)
      say(`  the socket did it instead: ${name}`)
    }
    const how = by === 'control' ? 'the control page' : 'the remote'
    if (!again) {
      if (by !== 'control' && await tv.showing() === 'results') {
        await pause(1_600) // Right after the end the TV takes no OK.
        await press(tv, 'results:another')
        check('"Another game" shows the games', await works(async () => await tv.page.locator('[data-game-id]').count() > 0, 3_000, 'the games'), 'the TV shows no games')
      }
      if (settings().chosen !== gameId) {
        await step(`${how} chooses a game`, () => press(tv, `game:${gameId}`), byControl.choose, () => settings().chosen === gameId)
      }
      const rows = Object.entries(set).filter(row => !isSet(row))
      for (const row of rows) {
        await step(`${how} changes a setting`, async () => {
          await press(tv, 'action:settings')
          await until(() => tv.page.evaluate(() => Boolean(document.querySelector('.tv-set-opt')?.offsetParent)), 'the settings', 3_000)
          await press(tv, `opt:${row.join(':')}`)
          await until(() => isSet(row), 'the setting', 4_000)
          await takePictures('settings', room.getState().stageNumber, 200)
          await press(tv, 'settings:done')
        }, () => byControl.set(row), () => isSet(row))
      }
      await takePictures('choosing', room.getState().stageNumber, 400)
    }
    const starter = by === 'tv' ? 'the remote' : 'the control page'
    await step(again ? `${starter} plays it again` : `${starter} starts the game`, () => press(tv, again ? 'results:again' : 'action:start'), byControl.start, isStarted, by !== 'tv')
    await until(isStarted, `${title} to start`)
  }

  if (!isHowTo(room.getState())) return
  const stage = room.getState().stageNumber
  const since = Date.now()
  await takePictures('how-to', stage, 900)
  await pause(Math.max(0, 900 - (Date.now() - since))) // The TV takes a second OK right after the start for a double press.
  const isOver = () => !isHowTo(room.getState())
  if (wall && by === 'tv' && !isOver()) {
    await tv.page.keyboard.press('Enter')
    check('OK goes on from the how-to', await works(isOver, 4_000, 'the game'), 'it stayed')
  }
  if (!isOver()) {
    await crown.hand.tap(crown.page.getByRole('button', { name: /play/i })).catch(() => {})
    check('the crown phone goes on from the how-to', await works(isOver, 3_000, 'the game'), 'it stayed')
  }
}
