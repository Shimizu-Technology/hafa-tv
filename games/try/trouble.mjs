// What goes wrong at home, one thing in one game: node games/try/play.mjs <game> --trouble <name>
//
// Each has `what`, one line, and run(context), which makes the trouble during the game and calls
// `check(name, pass, detail)`. The checks of an ordinary game run as well: it still has to end, show everybody
// the results, give the right points and stop with End game.

import { pause, until } from './server.mjs'

const LET_IN_MS = 240_000 // In some games a latecomer waits for the next word, and the word before it can take minutes.
const TURN_MS = 150_000 // Where one acts at a time, the crown may well go first.
const FLASH_MS = 250 // As long as the design lets a live game freeze.
const LOST = ['', 'loading', 'code-entry', 'avatar-pick', 'replaced', 'closed', 'removed']

const stageNow = room => room.getState().stageNumber
const scoreOf = phone => phone.seat()?.score ?? null

async function rest(phone) {
  phone.busy = true
  await until(() => phone.resting, `${phone.name} to put a finger down`, 8_000)
}

// Not the crown, and nobody who is slow to begin with.
const someone = ({ phones }) => phones[Math.min(1, phones.length - 1)]

// The same, but whoever has something to do first: in some games that's one player at a time. Null when it's over.
async function someoneBusy(context, fits = () => true) {
  const { phones, isOn, turnOf } = context
  const others = phones.length > 1 ? phones.slice(1) : phones
  const next = () => others.find(phone => !phone.gone && fits(phone) && turnOf(phone))
  return until(() => (isOn() ? next() : 'over'), 'something to do', TURN_MS).then(found => (found === 'over' ? null : found))
}

// Is this screen showing what's on now, and no "Reconnecting"? Returns what is wrong, or null.
async function whatIsWrong(screen, room) {
  const showing = await screen.showing()
  if (LOST.includes(showing)) return `it shows "${showing}"`
  const { stage, waiting } = await screen.page.evaluate(() => ({
    stage: window.__try.events.filter(({ type }) => type === 'state').at(-1)?.stage ?? null,
    waiting: document.querySelector('#reconnect-bar, #reconnect-banner')?.hidden === false,
  }))
  if (stage !== stageNow(room)) return `it's at stage ${stage} and the game at ${stageNow(room)}`
  return waiting ? 'it still says it is reconnecting' : null
}

async function comesBack({ check, room }, screen, seconds) {
  const since = Date.now()
  let wrong = null
  const back = await until(async () => !(wrong = await whatIsWrong(screen, room)), 'it', seconds * 1_000).then(() => true, () => false)
  check(`${screen.name} is back in the game within ${seconds} s`, back, wrong ?? '')
  return (Date.now() - since) / 1_000
}

// After coming back, the next thing this player is asked for must work: a tap, or a thumb in a live round.
// Only a minute with something to do counts: it may be somebody else's turn now.
async function playsOn({ check, isOn, didSince, turnOf }, phone) {
  const since = Date.now()
  let asked = 0
  let last = since
  phone.busy = false
  while (isOn() && asked < 60_000) {
    if (didSince(phone, since)) return check(`${phone.name} can play on`, true)
    await pause(40)
    const now = Date.now()
    if (turnOf(phone)) asked += now - last
    last = now
  }
  if (isOn()) check(`${phone.name} can play on`, false, 'nothing they pressed was taken for a minute')
}

async function away(context, { ms, locked }) {
  const { room, check, say, isOn } = context
  const phone = await someoneBusy(context) ?? someone(context)
  await rest(phone)
  const [before, score, id] = [context.progress(), scoreOf(phone), phone.id]
  const lock = on => phone.page.evaluate(value => window.__try.lock(value), on)
  say(`  ${phone.name} ${locked ? 'locks the phone' : 'loses the Wi-Fi'} for ${ms / 1_000} s`)
  if (locked) await lock(true)
  phone.relay.cut()
  const backAt = Date.now() + ms
  while (Date.now() < backAt && isOn()) await pause(100)
  check('the others play on meanwhile', context.progress() > before || !isOn(), `it was still at stage ${stageNow(room)}`)
  if (!isOn()) check('the game is long enough to come back into', false, 'use more rounds: --set')
  phone.relay.mend()
  if (locked) await lock(false)
  const since = Date.now()
  say(`  and is back ${(await comesBack(context, phone, 12)).toFixed(1)} s after that`)
  check('it is the same seat with the same points', phone.seat()?.id === id && scoreOf(phone) >= score, `${id} had ${score} and has ${scoreOf(phone)}`)
  await playsOn(context, phone)
}

async function reload(context) {
  const { room, check, say, isOn } = context
  for (const when of context.isLive ? ['in a round', 'with points'] : ['before an answer', 'right after an answer', 'with points']) {
    // The last one once there's something to lose. A short game may not get that far.
    const points = when === 'with points'
    const phone = await someoneBusy(context, points ? one => scoreOf(one) > 0 : undefined).catch(error => { if (!points) throw error })
    if (!phone) return points || check(`a reload ${when}`, false, 'the game was over before that')
    await rest(phone)
    const next = context.turnOf(phone)
    if (when === 'right after an answer' && next) await next.press().catch(() => {})
    const [id, score] = [phone.id, scoreOf(phone)]
    say(`  ${phone.name} reloads ${when}`)
    await phone.page.reload({ waitUntil: 'load' })
    await comesBack(context, phone, 8)
    check(`a reload ${when} keeps the seat and the points`, phone.seat()?.id === id && scoreOf(phone) >= score && room.getState().players.filter(seat => seat.tokenHash === phone.token).length === 1,
      `${id} had ${score} and has ${scoreOf(phone)}`)
    await playsOn(context, phone)
  }
}

// Every line between the phone and the server is slow, so the tap is still on its way when the other tab opens.
async function secondTab(context) {
  if (context.isLive) return secondTabLive(context)
  const { room, check, say, isOn, commands, film } = context
  for (const [when, waitMs] of [['just before', 0], ['while', 1_500]]) {
    const phone = await someoneBusy(context)
    if (!phone) return check(`a tap ${when} another tab opens`, false, 'the game was over before that')
    await rest(phone)
    const doing = context.turnOf(phone)
    if (!doing) { phone.busy = false; continue }
    const [stage, from] = [stageNow(room), commands.length]
    const old = phone.page
    const { connection } = JSON.parse(await old.evaluate(() => window.__try.connection))
    phone.relay.set({ delayMs: 350 })
    say(`  ${phone.name} taps ${when} another tab opens`)
    const tab = () => phone.open(old.url().split('#')[0])
    const opening = waitMs > 0 ? tab() : null
    await pause(waitMs)
    await doing.press().catch(() => {}) // The old tab may have closed its buttons by now, and that's right.
    const page = await (opening ?? tab())
    phone.relay.set({ delayMs: 0 })
    phone.page = page
    await film?.again(phone)
    await comesBack(context, phone, 12)
    const said = await until(async () => (await old.evaluate(() => document.querySelector('[data-screen]').getAttribute('data-screen'))) === 'replaced', 'it', 5_000).then(() => true, () => false)
    check('the old tab says the game is in another tab', said)

    // The same tap once more, as a page sends it when the answer got lost: from the old tab, then from the new one.
    const before = commands.length
    const send = (from, stage) => from.evaluate(async ([old, body]) => {
      const connection = old ?? JSON.parse(window.__try.connection).connection
      const post = (path, more) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ connection, ...more }) })
      return [(await post('/api/do', body)).status, (await post('/api/here')).status]
    }, [from === old ? connection : null, { stage, ...doing.command }])
    const answers = await send(old, stageNow(room))
    check('the old tab controls nothing', answers.every(answer => answer === 409) && !commands.slice(before).some(({ who, changed }) => who === phone.id && changed), `the server answered ${answers}`)
    await send(phone.page, stage)
    const same = commands.slice(from).filter(({ who, stage: at, action, type, changed }) =>
      who === phone.id && at === stage && (action ?? type) === doing.action && changed)
    const once = same.filter(({ fields }) => JSON.stringify(fields) === JSON.stringify(same[0].fields))
    check(`a tap ${when} another tab opens counts once`, once.length === 1 || (same.length === 0 && stageNow(room) !== stage), `it counted ${once.length} times`)
    await old.close()
    phone.busy = false
    await until(() => stageNow(room) !== stage || !isOn(), 'the next stage', 60_000)
  }
}

// The same in a live round, with a thumb on the old tab's pad.
async function secondTabLive(context) {
  const { check, say, isOn, commands, film } = context
  const phone = someone(context)
  await until(() => context.turnOf(phone) || !isOn(), 'a round', 60_000)
  await rest(phone)
  const old = phone.page
  const { connection } = JSON.parse(await old.evaluate(() => window.__try.connection))
  const box = await old.locator('.live-pad').first().boundingBox()
  await old.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await old.mouse.down()
  say(`  another tab opens while ${phone.name} steers`)
  phone.page = await phone.open(old.url().split('#')[0])
  await film?.again(phone)
  await comesBack(context, phone, 12)
  const said = await until(async () => (await old.evaluate(() => document.querySelector('[data-screen]').getAttribute('data-screen'))) === 'replaced', 'it', 5_000).then(() => true, () => false)
  check('the old tab says the game is in another tab', said)
  const { stage } = context.turnOf(phone) ?? { stage: stageNow(context.room) }
  const before = commands.length
  const answers = await old.evaluate(async ([connection, round]) => {
    const post = (path, more) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ connection, ...more }) })
    return [(await post('/api/input', { round, n: 1e6, x: 100, y: 0, button: 1 })).status, (await post('/api/here')).status]
  }, [connection, stage])
  check('the old tab controls nothing', answers.every(answer => answer === 409) && !commands.slice(before).some(({ who, changed, type }) => who === phone.id && changed && type === 'act'), `the server answered ${answers}`)
  await old.close()
  await playsOn(context, phone)
}

async function leaver(context) {
  const { room, server, phones, check, say, isOn } = context
  await until(() => phones.some(phone => context.turnOf(phone)) || !isOn(), 'the game to get going')
  const closes = someone(context)
  await rest(closes)
  say(`  ${closes.name} closes the page and doesn't come back`)
  closes.gone = true
  await closes.page.close()
  const stage = stageNow(room)
  const roundMs = context.isLive ? 150_000 : 60_000 // A live round is one stage.
  const wentOn = await until(() => stageNow(room) > stage || !isOn(), 'it', roundMs).then(() => true, () => false)
  check('the game goes on without somebody who closed the page', wentOn, `it was still at stage ${stage} ${roundMs / 1_000} s later`)
  if (phones.length < 4 || !isOn()) return
  const goes = phones.at(-1)
  await until(() => context.turnOf(goes) || !isOn(), 'something to do', roundMs)
  if (!isOn()) return
  await rest(goes)
  say(`  ${goes.name} is taken out from the Control page`)
  const result = server.hub.dispatch({ type: 'operator-remove', targetPlayerId: goes.id })
  const told = await until(async () => await goes.showing() === 'removed', 'it', 5_000).then(() => true, () => false)
  check('somebody who was taken out is told so', result.ok && told, result.code ?? `the phone shows "${await goes.showing()}"`)
  const after = stageNow(room)
  const again = await until(() => stageNow(room) > after || !isOn(), 'it', roundMs).then(() => true, () => false)
  check('the game goes on without them', again, `it was still at stage ${after} ${roundMs / 1_000} s later`)
}

async function latecomer(context) {
  const { room, check, say, isOn } = context
  await until(() => stageNow(room) >= 3 || (context.isLive && context.turnOf(context.phones[0])) || !isOn(), 'the game to get going', 60_000)
  const phone = await context.join()
  say(`  ${phone.name} comes late, at stage ${stageNow(room)}`)
  const joined = Date.now()
  await comesBack(context, phone, 8)
  const words = (await phone.text()).trim()
  check('the latecomer is told what happens', words.length > 10, `the phone only says "${words}"`)
  const played = await until(() => context.didSince(phone, joined) || !isOn(), 'it', LET_IN_MS)
    .then(() => isOn(), () => false)
  check('the latecomer gets to play', played, isOn() ? `they did nothing for ${LET_IN_MS / 1_000} s` : 'the game was over before they did anything. Longer games: --set')
}

async function tvStopsReading(context) {
  const { room, tv, check, say, isOn, stages } = context
  await until(() => stages.filter(({ stage }) => stage > 0).length >= 2 || !isOn(), 'the game to get going', 60_000)
  await pause(1_000)
  const stage = stageNow(room)
  const kind = stages.at(-1).label
  say(`  the TV stops reading at stage ${stage}`)
  tv.relay.stopReading()
  const since = Date.now()
  // Until the same kind of stage comes again, and long enough that the TV has noticed.
  await until(() => !isOn() || (Date.now() - since > 12_000 && stages.some(next => next.stage > stage && next.label === kind)), 'the next round', context.isLive ? 150_000 : 90_000).catch(() => {})
  check('the game goes on while the TV is stuck', stageNow(room) > stage, `it was still at stage ${stage}`)
  if (!isOn()) check('the game is long enough to come back into', false, 'use more rounds: --set')
  const cameBackAt = Date.now()
  const now = stageNow(room)
  tv.relay.readAgain()
  say(`  and reads again ${((cameBackAt - since) / 1_000).toFixed(0)} s later, at stage ${now}`)
  await comesBack(context, tv, 12)
  await pause(2_000)
  const { events, painted } = await tv.log()
  // What waited in the line comes all at once, in order. It may flash by, but not stay.
  const after = painted.filter(({ at }) => at >= cameBackAt)
  const late = (after.find(({ stage: shown }) => shown >= now)?.at ?? Infinity) - (after[0]?.at ?? 0)
  check('the TV shows no old stage', late <= FLASH_MS, `for ${late.toFixed(0)} ms it showed stage ${after[0]?.stage} when the game was at ${now}`)
  check('the TV never goes back', painted.every(({ stage: shown }, i) => i === 0 || shown >= painted[i - 1].stage), painted.map(({ stage: shown }) => shown).join(', '))
  const live = events.filter(({ at, type }) => at >= cameBackAt && (type === 'scene' || type === 'frame'))
  const old = live.filter(event => event.stage < now)
  const place = ({ stage: round, step }) => round * 1e6 + step
  if (events.some(({ type }) => type === 'scene')) {
    check('the TV gets no old frame, and a whole scene first', old.length === 0 && live[0]?.type === 'scene' && live.every((event, i) => i === 0 || place(event) >= place(live[i - 1])),
      `${old.length} old ones, and the first was a ${live[0]?.type}`)
  }
}

export const TROUBLES = {
  lock: { what: 'a phone is locked for 20 s', run: context => away(context, { ms: 20_000, locked: true }) },
  'off-wifi': { what: 'a phone is off the Wi-Fi for 30 s', run: context => away(context, { ms: 30_000, locked: false }) },
  reload: { what: 'a phone is reloaded', run: reload },
  'second-tab': { what: 'the game is opened in a second tab with a tap on its way', run: secondTab },
  leaver: { what: 'somebody leaves in the middle', run: leaver },
  latecomer: { what: 'somebody comes in the middle', run: latecomer },
  'tv-stops-reading': { what: 'the TV gets stuck and comes back in the next round', run: tvStopsReading },
}
