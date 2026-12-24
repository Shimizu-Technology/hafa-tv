// What goes wrong at home, one thing in one game: node games/try/play.mjs <game> --trouble <name>
//
// Each has `what`, one line, and run(context), which makes the trouble during the game and calls
// `check(name, pass, detail)`. What couldn't be tried is a failure too, never a pass. The checks of an ordinary game run as well: it still has to end, show everybody
// the results, give the right points and stop with End game.

import { pause, until } from './server.mjs'

const LET_IN_MS = 240_000 // In some games a latecomer waits for the next word, and the word before it can take minutes.
const TURN_MS = 150_000 // Where one acts at a time, the crown may well go first.
const MOST_TRIES = 6
const LIVE_STEPS = 90 // Three seconds of a live round.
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

// The same with their finger off the screen, and still something to do.
async function readyToTap(context, fits) {
  for (;;) {
    const phone = await someoneBusy(context, fits)
    if (!phone) return null
    await rest(phone)
    const doing = context.turnOf(phone)
    if (doing) return { phone, doing }
    phone.busy = false
    await pause(100)
  }
}

const LONGER = 'the game was over before that. Longer games: --set'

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
  check(`${phone.name} can play on`, false, isOn() ? 'nothing they pressed was taken for a minute' : LONGER)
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
  phone.relay.mend()
  if (locked) await lock(false)
  const since = Date.now()
  say(`  and is back ${(await comesBack(context, phone, 12)).toFixed(1)} s after that`)
  check('it is the same seat with the same points', phone.seat()?.id === id && scoreOf(phone) >= score, `${id} had ${score} and has ${scoreOf(phone)}`)
  await playsOn(context, phone)
}

async function reload(context) {
  const { room, check, say, isOn } = context
  const whens = context.isLive ? ['in a round'] : ['before an answer', 'right after an answer']
  for (const when of context.hasPoints ? [...whens, 'with points'] : whens) {
    // The last one once there's something to lose.
    let found
    for (let pressed = false; !pressed;) {
      found = await readyToTap(context, when === 'with points' ? one => scoreOf(one) > 0 : undefined)
      if (!found) return check(`a reload ${when}`, false, LONGER)
      pressed = when !== 'right after an answer' || await found.doing.press().then(() => true, () => false)
      if (!pressed) found.phone.busy = false
    }
    const { phone } = found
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
  const whens = [['just before', 0], ['while', 1_500]]
  for (let tries = 1; whens.length > 0; tries++) {
    const [when, waitMs] = whens[0]
    const found = tries <= MOST_TRIES ? await readyToTap(context) : null
    if (!found) return check(`a tap ${when} another tab opens counts once`, false, isOn() ? `the game had gone on ${MOST_TRIES} times before the tap was there` : LONGER)
    const { phone, doing } = found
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
    say(`  it counted ${once.length} times`)
    // None because the game went on without it says nothing, so it's tried again.
    if (same.length > 0 || stageNow(room) === stage) {
      check(`a tap ${when} another tab opens counts once`, once.length === 1, `it counted ${once.length} times`)
      whens.shift()
      tries = 0
    }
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
  // A live round is one stage, and a race may be only one: there the picture has to go on.
  const goesOn = async name => {
    const [stage, from] = [stageNow(room), context.progress()]
    const wentOn = await until(() => stageNow(room) > stage || context.progress() > from + LIVE_STEPS || !isOn(), 'it', 60_000).then(() => true, () => false)
    check(name, wentOn, `it was still at stage ${stage} 60 s later`)
  }
  await goesOn('the game goes on without somebody who closed the page')
  if (phones.length < 4) return say('  nobody is taken out: that needs 4 players')
  const goes = phones.at(-1)
  await until(() => context.turnOf(goes) || !isOn(), 'something to do', TURN_MS).catch(() => {}) // Waiting is no reason to stay.
  if (!isOn()) return check('somebody who was taken out is told so', false, LONGER)
  await rest(goes)
  say(`  ${goes.name} is taken out from the Control page`)
  const result = server.hub.dispatch({ type: 'operator-remove', targetPlayerId: goes.id })
  const told = await until(async () => await goes.showing() === 'removed', 'it', 5_000).then(() => true, () => false)
  check('somebody who was taken out is told so', result.ok && told, result.code ?? `the phone shows "${await goes.showing()}"`)
  await goesOn('the game goes on without them')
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
  const { room, tv, phones, check, say, isOn, isLive, stages } = context
  await until(() => stages.filter(({ stage }) => stage > 0).length >= 2 || !isOn(), 'the game to get going', 60_000)
  if (isLive) await until(() => phones.some(phone => context.turnOf(phone)) || !isOn(), 'a round', 60_000)
  await pause(1_000)
  const stage = stageNow(room)
  const kind = stages.at(-1).label
  say(`  the TV stops reading at stage ${stage}`)
  tv.relay.stopReading()
  const since = Date.now()
  // Until the same kind of stage comes again, and long enough that the TV has noticed. A race may be only one
  // round, so there it's no longer than that.
  await until(() => !isOn() || (Date.now() - since > 12_000 && stages.some(next => next.stage > stage && next.label === kind)), 'the next round', isLive ? 40_000 : TURN_MS).catch(() => {})
  const wentOn = stageNow(room) > stage || (isLive && phones.some(phone => context.didSince(phone, Date.now() - 3_000)))
  check('the game goes on while the TV is stuck', wentOn, `it was still at stage ${stage}`)
  if (!isOn()) check('the TV comes back in the middle of a game', false, LONGER)
  // By the page's own clock: what it wrote down is in that.
  const cameBackAt = await tv.page.evaluate(() => performance.timeOrigin + performance.now())
  const now = stageNow(room)
  const away = Date.now() - since
  tv.relay.readAgain()
  say(`  and reads again ${(away / 1_000).toFixed(0)} s later, at stage ${now}`)
  await comesBack(context, tv, 12)
  // Between two rounds there's nothing to draw yet.
  if (isLive) await until(() => phones.some(phone => context.turnOf(phone)) || !isOn(), 'a round', 60_000).catch(() => {})
  // Old frames may still come in: they were on their way. What counts is what the TV draws from them.
  const place = ({ stage: round, step }) => round * 1e6 + step
  const movedOn = drawn => {
    const before = drawn.filter(({ at }) => at < cameBackAt).at(-1)
    return moment => moment.stage >= now && (!before || place(moment) > place(before) + LIVE_STEPS)
  }
  if (isLive) await until(async () => { const { drawn } = await tv.log(); return !isOn() || drawn.some(movedOn(drawn)) }, 'the newest picture', 12_000).catch(() => {})
  await pause(2_000)
  const { painted, drawn } = await tv.log()
  // What waited in the line comes all at once, in order. It may flash by, but not stay.
  const flash = (list, isNew) => {
    const after = list.filter(({ at }) => at >= cameBackAt)
    const fresh = after.find(isNew)
    return { fresh, late: fresh ? fresh.at - after[0].at : null, first: after[0] }
  }
  const stagesSeen = flash(painted, ({ stage: shown }) => shown >= now)
  if (now > stage) {
    check('the TV shows no old stage', stagesSeen.fresh && stagesSeen.late <= FLASH_MS, stagesSeen.fresh
      ? `for ${stagesSeen.late.toFixed(0)} ms it showed stage ${stagesSeen.first.stage} when the game was at ${now}`
      : `it never drew stage ${now}`)
  }
  check('the TV never goes back', painted.every(({ stage: shown }, i) => i === 0 || shown >= painted[i - 1].stage), painted.map(({ stage: shown }) => shown).join(', '))
  if (!isLive) return
  // An old picture is one it has to jump from later on. The new one goes on step by step.
  const jumps = drawn.filter((moment, i) => i > 0 && moment.stage === drawn[i - 1].stage && moment.step - drawn[i - 1].step > LIVE_STEPS)
  const last = drawn.at(-1)
  const live = flash(drawn, moment => movedOn(drawn)(moment) && !jumps.some(jump => jump.at > moment.at))
  check('the TV draws the round where it is now', live.fresh && live.late <= FLASH_MS, live.fresh
    ? `for ${live.late.toFixed(0)} ms it drew step ${live.first.step} of stage ${live.first.stage}`
    : `the last one was ${last ? `step ${last.step} of stage ${last.stage}` : 'never drawn'}, and the game was at stage ${now}`)
  if (live.fresh) say(`  it draws the newest picture ${Math.round(live.fresh.at - cameBackAt)} ms later`)
  check('the picture never goes back', drawn.every((moment, i) => i === 0 || place(moment) >= place(drawn[i - 1])), 'an older frame came after a newer one')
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
