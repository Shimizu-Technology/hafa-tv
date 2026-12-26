// The page of somebody who plays from far away: the door, waiting, the lobby, the games, the results and goodbye.
// What it hears and says is at the top of games/far/evening.mjs, and its line in talk.js.

import { createHands } from './hands.js'
import { checkName, checkPlace } from './names.js'
import { add, art, calm, createPlay, el, nameOf } from './play.js'
import { createTalk } from './talk.js'

const App = window.HafaGameApp
const at = id => document.getElementById(id)
const [far, bar, headEl, timeEl, pictureBox, frame, over, root, sky] = ['far', 'far-line', 'far-head', 'far-time', 'far-picture', 'far-frame', 'far-over', 'far-root', 'far-sky'].map(at)

const ANIMALS = Array.from({ length: 12 }, (_, n) => `avatar-${String(n + 1).padStart(2, '0')}`)
const WAVES = [['wave', 'Wave'], ['heart', 'Heart'], ['laugh', 'Laugh'], ['star', 'Star']]
const LINK = /^[\w-]{16,64}$/
const KEPT = 'hafa-far-me'
const KEPT_LINK = 'hafa-far-link'
const AGAIN_MS = { busy: 5_000, quiet: 10_000 } // When many people knock, the house doesn't even answer.
const WIFI_MS = 10_000
const SEAT_MS = 4 * 60_000 // The house keeps it a little longer.
const BACK_MS = 2_000
const TRAY_MS = 6_000
const WAVE_GAP_MS = 1_100
const WAVE_MS = 2_600
const wide = matchMedia('(min-width: 900px) and (min-height: 501px)')

const storageOf = name => { try { return window[name] } catch { return null } }
const [forGood, forTab] = ['localStorage', 'sessionStorage'].map(storageOf)
const read = storage => { try { return JSON.parse(storage.getItem(KEPT)) ?? null } catch { return null } }
const keep = (storage, value) => {
  try {
    if (value) storage.setItem(KEPT, JSON.stringify(value))
    else storage.removeItem(KEPT)
  } catch {} // Then they write it again next time.
}

let talk = null
let is = 'door' // 'door', 'knocked', 'in', 'bye' or 'no-link'
let wasIn = false
let ended = 'left' // One of ENDS.
let animal = null // The one they really have: the family may have theirs.
let waits = null
let screen = null
let me = null
let shown = null // What's in root now, so that nothing is made anew under a finger.
let zone = null
try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? null } catch {}
const guest = { name: '', place: null, avatar: ANIMALS[Math.floor(Math.random() * ANIMALS.length)], ...(read(forTab) ?? read(forGood)) }
if (!ANIMALS.includes(guest.avatar)) guest.avatar = ANIMALS[0]
let remember = read(forGood) !== null

const button = (className, text, run) => {
  const node = el('button', className, text)
  node.type = 'button'
  node.addEventListener('click', run)
  return node
}

// ---- A question before something that can't be taken back

let asking = null
function ask({ title, yes, more = '', no = 'No', stage }) {
  asking?.close()
  return new Promise(resolve => {
    const box = el('dialog', 'far-ask')
    const name = el('h2', 'far-title', title)
    name.id = 'far-ask-title'
    box.setAttribute('aria-labelledby', name.id)
    // At once, not with the box's own event: somebody may close the page right after.
    const answer = value => () => { resolve(value === 'yes'); box.close() }
    add(box, name, more && el('p', 'far-copy', more), add(el('div', 'far-two'), button('btn btn-secondary', no, answer('no')), button('btn btn-primary', yes, answer('yes'))))
    box.addEventListener('close', () => {
      box.remove()
      if (asking === mine) asking = null
      resolve(false) // Escape.
    })
    const mine = { stage, close: answer('no') }
    asking = mine
    document.body.append(box)
    box.showModal()
  })
}

// ---- The top: who I am, what's on, a wave, and the way out

const head = (() => {
  const animal = el('img')
  animal.alt = ''
  const score = el('span', 'far-score')
  const pill = el('p', 'far-pill')
  const waveButton = button('far-round', undefined, () => tray.toggle())
  waveButton.setAttribute('aria-label', 'Send a wave')
  waveButton.setAttribute('aria-expanded', 'false')
  add(waveButton, picOf('wave'))
  const leave = button('far-round far-leave', '×', async () => {
    if (await ask({ title: 'Stop playing?', yes: 'Yes, stop', no: 'Stay' })) goodbye()
  })
  leave.setAttribute('aria-label', 'Stop playing')
  add(headEl, add(el('div', 'far-me'), animal, score), pill, waveButton, leave)
  return {
    set({ you, pill: text = '', canWave = true }) {
      const src = App.safeArtSrc(you.avatar)
      if (animal.getAttribute('src') !== src) animal.src = src
      const points = me.status === 'playing' && you.score !== null ? String(you.score) : ''
      score.textContent = points
      score.setAttribute('aria-label', points && `${points} points`)
      pill.textContent = text
      const can = canWave && !me.thumb
      waveButton.classList.toggle('is-off', !can) // Its place stays, so nothing moves.
      waveButton.disabled = !can
      if (!can) tray.close()
    },
    waveButton,
  }
})()

function picOf(what) {
  const img = el('img')
  img.src = `/far/${what}.svg`
  img.alt = ''
  return img
}

let wavedAt = -Infinity
function waveRow() {
  const row = el('div', 'far-waves')
  row.setAttribute('role', 'group')
  row.setAttribute('aria-label', 'Say something to everybody')
  for (const [what, label] of WAVES) {
    row.append(add(button('far-wave', undefined, () => {
      if (performance.now() - wavedAt < WAVE_GAP_MS || !talk.say({ wave: what })) return
      wavedAt = performance.now()
      navigator.vibrate?.(15)
      tray.close()
    }), picOf(what), el('span', '', label)))
  }
  return row
}

const tray = (() => {
  const box = add(el('div', 'far-tray'), waveRow())
  box.hidden = true
  headEl.append(box) // Under it, however tall it is.
  let late = null
  const set = open => {
    clearTimeout(late)
    box.hidden = !open
    head?.waveButton.setAttribute('aria-expanded', String(open))
    if (open) late = setTimeout(() => set(false), TRAY_MS)
  }
  addEventListener('keydown', ev => {
    if (ev.key !== 'Escape' || box.hidden) return
    const isInside = box.contains(document.activeElement)
    set(false)
    if (isInside) head.waveButton.focus()
  })
  addEventListener('pointerdown', ev => { if (!box.hidden && !box.contains(ev.target) && !head.waveButton.contains(ev.target)) set(false) }, true)
  return { toggle: () => set(box.hidden), close: () => { if (!box.hidden) set(false) } }
})()

function showWave({ id, what }) {
  const from = screen?.players?.find(player => player.id === id)
  if (!from || !WAVES.some(([one]) => one === what) || document.hidden) return
  const one = add(el('div', 'far-flying'), art(from.avatar), picOf(what))
  one.style.left = `${12 + Math.random() * 62}%`
  sky.append(one)
  setTimeout(() => one.remove(), WAVE_MS)
}

// ---- The screens around the games

function show(key, make) {
  if (shown?.key !== key) {
    shown?.stop?.()
    root.replaceChildren()
    shown = { key, ...make() }
    root.scrollTop = 0
    scrollTo(0, 0)
  }
  shown.update?.()
}

const card = (...parts) => {
  const box = add(el('section', 'far-card'), ...parts)
  root.replaceChildren(box)
  return box
}

function door() {
  const form = el('form', 'far-door')
  form.noValidate = true
  const face = art(guest.avatar)
  const field = (label, id, value, fills) => {
    const input = el('input', 'far-field')
    Object.assign(input, { id, value, type: 'text', autocomplete: fills, enterKeyHint: 'done', spellcheck: false })
    input.setAttribute('autocapitalize', 'words')
    input.setAttribute('aria-describedby', `${id}-say`)
    const words = el('label', 'far-label', label)
    words.htmlFor = id
    const say = el('p', 'far-wrong')
    say.id = `${id}-say`
    input.addEventListener('input', () => {
      say.textContent = ''
      input.removeAttribute('aria-invalid')
    })
    return { input, say, box: add(el('div', 'far-ask-for'), words, input, say) }
  }
  const name = field('What’s your name?', 'far-name', guest.name, 'given-name')
  const place = field('Where are you? If you like', 'far-place', guest.place ?? '', 'off')

  const animals = el('fieldset', 'far-animals')
  add(animals, el('legend', 'far-label', 'Pick your animal'))
  const grid = el('div', 'far-grid')
  for (const id of ANIMALS) {
    const pick = el('input')
    Object.assign(pick, { type: 'radio', name: 'animal', value: id, checked: id === guest.avatar })
    pick.setAttribute('aria-label', App.avatarLabel(id))
    pick.addEventListener('change', () => {
      guest.avatar = id
      face.src = App.safeArtSrc(id)
    })
    grid.append(add(el('label', 'far-animal'), pick, art(id)))
  }
  animals.append(grid)

  const check = el('input')
  Object.assign(check, { type: 'checkbox', checked: remember })
  const box = add(el('label', 'far-check'), check, add(el('span'), el('span', 'for-thumbs', 'Remember me on this phone'), el('span', 'for-keys', 'Remember me here')))
  const knock = el('button', 'far-knock', 'Knock on the door')
  knock.type = 'submit'

  form.addEventListener('submit', ev => {
    ev.preventDefault()
    const [named, placed] = [checkName(name.input.value), checkPlace(place.input.value)]
    for (const [one, { say = '' }] of [[place, placed], [name, named]]) {
      one.say.textContent = say
      if (!say) continue
      one.input.setAttribute('aria-invalid', 'true')
      one.input.focus()
      one.box.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' })
    }
    if (named.say || placed.say) return
    Object.assign(guest, { name: named.name, place: placed.place })
    remember = check.checked
    keep(forGood, remember ? guest : null)
    keep(forTab, guest)
    is = 'knocked'
    document.activeElement?.blur()
    knockNow()
    render()
  })

  add(form, add(el('div', 'far-hello'), face, add(el('div'), el('h1', 'far-title', 'Come play with us!'), el('p', 'far-copy', 'Knock, and the family lets you in.'))),
    name.box, place.box, animals, box,
    el('p', 'far-small', 'The family sees your name, and what time it is where you are.'), add(el('div', 'far-dock'), knock))
  root.append(form)
}

function waiting() {
  const again = el('p', 'far-copy')
  again.setAttribute('role', 'status')
  const face = add(el('div', 'far-hero is-knocking'), art(guest.avatar))
  card(face, el('h1', 'far-title', 'You knocked!'), again, el('p', 'far-tip', 'Not on a call with them yet? It’s more fun with one.'),
    button('btn btn-secondary', 'Change my name', () => {
      talk.end() // Another name is another visitor: the old knock goes.
      start()
      is = 'door'
      render()
    }))
  return { update: () => { again.textContent = waits === 'busy' ? 'Somebody else is at the door too. One moment!' : 'The family is being asked. Keep this page open.' } }
}

const WHY = {
  full: ['Every seat is taken', 'You get the next free one.'],
  home: ['They’re playing a living room game', 'That one only works at home. You’re in the next one.'],
  over: ['The games are taking a break', 'Stay here. You’re in when they start again.'],
}

function hold(why) {
  const [title, more] = WHY[why] ?? WHY.over
  card(add(el('div', 'far-hero'), art(animal ?? guest.avatar)), el('h1', 'far-title', title), el('p', 'far-copy', more),
    button('btn btn-secondary', 'Stop playing', async () => { if (await ask({ title: 'Stop playing?', yes: 'Yes, stop', no: 'Stay' })) goodbye() }))
}

function lobby() {
  const title = el('h1', 'far-title')
  const note = el('p', 'far-copy')
  const family = el('ul', 'far-people')
  let last = null
  card(title, note, family, waveRow())
  return {
    update() {
      const isHome = me.status === 'home'
      title.textContent = isHome ? WHY.home[0] : `Hafa adai, ${nameOf(me.you)}!`
      note.textContent = isHome ? WHY.home[1]
        : me.you.avatar !== guest.avatar ? `Your animal was taken, so you’re the ${App.avatarLabel(me.you.avatar)}. A game starts soon.`
        : 'You’re in! A game starts soon.'
      head.set({ you: me.you, canWave: false })
      const key = JSON.stringify(screen.players.map(({ id, avatar, name, connected }) => [id, avatar, name, connected]))
      if (key === last) return
      last = key
      family.replaceChildren(...screen.players.map(player => {
        const mine = player.id === me.you.id
        return add(el('li', `far-face${mine ? ' is-me' : ''}${player.connected === false ? ' is-away' : ''}`), art(player.avatar), el('span', '', mine ? 'You' : nameOf(player)))
      }))
    },
  }
}

function results() {
  let last = null
  return {
    update() {
      const view = { ...screen, you: me.you, score: me.score }
      const key = JSON.stringify([screen.standings, screen.moment, screen.againstComputer, me.you])
      if (key === last) return
      last = key
      const { title, reason, winners } = App.resultsWinnerLine(view)
      const isNew = App.playedFor(view) === 'nothing' // They came in at the end.
      head.set({ you: me.you, pill: me.title ?? '', canWave: false })
      const hasPoints = screen.standings.some(({ score }) => score !== null)
      const list = el('ol', 'far-list')
      for (const { id, avatar, name, place, note, score } of screen.standings) {
        add(list, add(el('li', `far-line-of${id === me.you.id ? ' is-me' : ''}`), hasPoints && el('span', 'far-place', place), art(avatar),
          add(el('span', 'far-who'), el('b', '', id === me.you.id ? 'You' : nameOf({ avatar, name })), note && el('small', '', note)),
          score !== null && el('span', 'far-points', score)))
      }
      card(winners.length > 0 && add(el('div', 'far-winners'), ...winners.slice(0, 4).map(({ avatar }) => art(avatar))), el('h1', 'far-title', title), reason && el('p', 'far-goal', reason),
        !screen.againstComputer && list, isNew && el('p', 'far-goal', 'You’re in for the next game.'),
        el('p', 'far-copy', 'Stay here. The family picks the next game.'), waveRow())
    },
  }
}

// How it ended -> what it says, and whether knocking again can work.
const ENDS = {
  left: () => ['See you soon!', `Thanks for playing, ${guest.name}!`, true],
  over: () => ['That was it for now', `The family is done playing. Thanks for coming, ${guest.name}!`, false],
  removed: () => ['Time for a break', `The family goes on without you for now. Thanks for playing, ${guest.name}!`, false],
  unheard: () => ['Nobody could open right now', 'Give them a call, and then knock again.', true],
  elsewhere: () => ['You’re playing in another tab', 'You can close this one.', false],
  stopped: () => ['Something went wrong', 'The game stopped on this page. Call the family if you want to play on.', false],
}

function bye() {
  const [title, more, canKnock] = ENDS[ended]()
  card(add(el('div', 'far-hero'), art(animal ?? guest.avatar)), el('h1', 'far-title', title), el('p', 'far-copy', more),
    canKnock && button('btn btn-primary', 'Knock again', () => {
      wasIn = false
      is = 'knocked' // The house knows their name. The knock goes out with the new line.
      start()
      render()
    }))
}

function noLink() {
  card(add(el('div', 'far-hero'), art(guest.avatar)), el('h1', 'far-title', 'This link doesn’t work any more'),
    el('p', 'far-copy', 'Ask the family for a new one. They can send it to you.'))
}

// ---- What's on the page now

const play = createPlay({ root, head, time: timeEl, pictureBox, frame, talk: () => talk, ask, isWide: () => wide.matches, hasKeys: () => hands.hasKeys() })
const showKeys = () => far.classList.toggle('has-keys', hands.hasKeys())
const hands = createHands({ over, pad: play.pad, kind: play.thumb, onKeys: () => { showKeys(); render() } }) // In a game too, its words change at once.
showKeys()

function age(view, since) {
  const past = performance.now() - since + talk.trip() / 2
  const next = { ...view }
  for (const key of ['timeLeftMs', 'drawTimeLeftMs']) if (typeof next[key] === 'number') next[key] = Math.max(0, next[key] - past)
  return next
}
let [screenAt, meAt] = [0, 0]

let isNew = false // The picture hasn't had this `screen` yet: it may have come before the `me` it belongs to.
let drawn = null // The last lines that could be drawn.

// A line can be whole and still make no sense in its game. Then what was on stays, until the next one that does.
function render() {
  try {
    draw()
    if (screen && me) drawn = { screen, screenAt, me, meAt }
  } catch (error) {
    console.warn(error)
    if (is !== 'in' || waits || !drawn) return
    const heard = { screen, screenAt, me, meAt }
    ;({ screen, screenAt, me, meAt } = drawn)
    isNew = true
    try { draw() } catch (again) { console.warn(again) }
    ;({ screen, screenAt, me, meAt } = heard)
    isNew = true
  }
}

function draw() {
  const isPlaying = is === 'in' && !waits && me?.status === 'playing'
  if (is === 'in' && !waits && (!me || !screen || me.stageNumber !== screen.stageNumber)) {
    if (shown === null || ['door', 'knocked'].includes(shown.key)) show('soon', () => { card(add(el('div', 'far-hero'), art(guest.avatar)), el('h1', 'far-title', 'You’re in!')) })
    far.dataset.is = shown?.key ?? 'play'
    return
  }
  if (asking?.stage !== undefined && asking.stage !== me?.stageNumber) asking.close()
  document.body.classList.toggle('playing-locked', isPlaying)
  if (isPlaying) {
    if (shown?.key !== 'play') {
      shown?.stop?.()
      shown = { key: 'play', stop: () => play.hide() }
      scrollTo(0, 0)
    }
    far.dataset.is = 'play'
    play.update(age(screen, screenAt), age(me, meAt), isNew)
    isNew = false
    return
  }
  tray.close()
  const key = is !== 'in' ? is : waits ? `wait ${waits}` : me.status === 'results' ? 'results' : 'lobby'
  far.dataset.is = key.split(' ')[0]
  show(key, { door, knocked: waiting, bye, 'no-link': noLink, lobby, results }[key] ?? (() => hold(waits)))
}

// ---- The line

let busy = null
const knockNow = () => {
  clearTimeout(busy)
  if (is !== 'knocked') return
  busy = setTimeout(knockNow, AGAIN_MS.quiet)
  talk.say({ knock: { name: guest.name, place: guest.place || null, zone, avatar: guest.avatar } })
}

// They were away for so long that the house gave their seat back.
let lost = null
function knockAnew() {
  is = 'knocked'
  wasIn = false
  waits = screen = me = drawn = null
  knockNow()
  render()
}

function goodbye() {
  is = 'bye'
  ended = 'left'
  finish({ last: { do: { n: 1e9, type: 'leave' } } })
}

function finish({ last = null } = {}) {
  clearTimeout(busy)
  clearTimeout(lost)
  asking?.close()
  talk.end({ last, keep: ended === 'elsewhere' && is === 'bye' }) // Loading this page again is how they say that they want to play here.
  if (is === 'no-link' || ['over', 'removed'].includes(ended)) keepLink(null)
  awake(false)
  line('good')
  render()
  screen = me = waits = drawn = null
}

function hear(m) {
  if (is === 'bye' || is === 'no-link') return
  if (m.ready) {
    isReady = true
    clearTimeout(lost)
    if (is === 'in') lost = setTimeout(knockAnew, BACK_MS)
    knockNow()
  } else if (m.out) {
    is = isReady ? 'bye' : 'no-link'
    ended = m.out === 'elsewhere' ? m.out : !wasIn ? 'unheard' : ['over', 'removed'].includes(m.out) ? m.out : 'stopped'
    finish()
  } else if (m.in) {
    clearTimeout(lost)
    is = 'in'
    wasIn = true
    awake(true)
    render()
  } else if (m.wait) {
    waits = m.wait
    clearTimeout(busy)
    if (m.wait === 'busy') busy = setTimeout(knockNow, AGAIN_MS.busy)
    render()
  } else if (m.screen) {
    screen = m.screen
    screenAt = performance.now()
    isNew = true
    render()
  } else if (m.me) {
    me = m.me
    animal = me.you?.avatar ?? animal
    meAt = performance.now()
    waits = null
    render()
  } else if (m.wave) showWave(m.wave)
  else for (const what of ['scene', 'frame', 'note', 'drawing', 'draw', 'clear']) if (m[what]) try { play.take(what, m[what]) } catch (error) { console.warn(error) }
}

let isReady = false
let wifi = null
let badSince = null
function line(how) {
  clearTimeout(wifi)
  far.dataset.line = how
  const say = text => {
    bar.firstElementChild.textContent = text
    bar.classList.toggle('is-on', Boolean(text)) // Its place is always there.
  }
  if (how === 'good') badSince = null
  if (how === 'good' || is === 'bye' || is === 'no-link') return say('')
  badSince ??= performance.now()
  const bad = performance.now() - badSince
  if (bad >= WIFI_MS) {
    const isTheirs = is === 'in' && bad < SEAT_MS
    say(isTheirs ? 'Check your Wi-Fi. Your seat stays yours.' : 'Check your Wi-Fi. It keeps trying.')
    if (isTheirs) wifi = setTimeout(() => line(how), SEAT_MS - bad)
  }
  else {
    say(how === 'slow' ? 'The connection is slow. Hold on.' : isReady ? 'The connection is gone. Hold on.' : 'Finding the house…')
    wifi = setTimeout(() => line(how), badSince + WIFI_MS - performance.now())
  }
  return undefined
}

// It goes out of the address at once, so that it's in no bookmark, no shared page and on nobody's screen. This tab keeps
// it, to be loaded again. Where a tab can't keep anything, it stays where it is.
const keepLink = link => { try { link ? forTab.setItem(KEPT_LINK, link) : forTab.removeItem(KEPT_LINK); return true } catch { return false } }
function readLink() {
  const given = location.hash.slice(1)
  if (!given) try { return forTab.getItem(KEPT_LINK) ?? '' } catch { return '' }
  if (LINK.test(given) && keepLink(given)) history.replaceState(null, '', location.pathname)
  return given
}

function start() {
  isReady = false
  waits = screen = me = drawn = animal = null
  const link = readLink()
  if (!LINK.test(link)) {
    is = 'no-link'
    return
  }
  talk = createTalk({ link, storage: forTab, hear, line })
}

// The screen stays on while they're in.
let lock = null
let wantsLock = false
async function awake(want) {
  wantsLock = want
  if (!want) return void lock?.release?.().catch(() => {})
  try { if (!document.hidden) lock = await navigator.wakeLock?.request('screen') } catch {}
}
document.addEventListener('visibilitychange', () => { if (wantsLock) awake(true) })
addEventListener('hashchange', () => location.reload())
wide.addEventListener('change', () => play.resize())

start()
render()
