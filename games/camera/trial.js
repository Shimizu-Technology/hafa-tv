// The camera page: an ordinary player whose thumb is a jump in front of the camera. README.md has the whole picture.
//
// The camera's pictures go to worker.js, joints come back, jump.mjs says when somebody takes off, and that is a press
// through the same line as any thumb (live/phone.js). Only the press leaves the device. Nothing is stored.

import { createCamera, isIPad } from '/camera/capture.mjs'
import { createJumps } from '/camera/jump.mjs'
import { createNumbers, rowsOf, textOf } from '/camera/numbers.mjs'
import { SIGNS, createSign, whereTheyStand } from '/camera/signs.mjs'

const { GIVE_UP_MS, createThumb } = window.HafaInput
const GAME = 'reef'
const HOLD_MS = 350 // A held press is Reef Run's high jump.
const HELLO_MS = 1_000
const FLASH_MS = 450
const WALK_MS = 60_000
const HERE_MS = 3_000
const AWAY_SAY_MS = 2_000 // Without the TV for so long, and the page says so.
const AWAY_STOP_MS = 10_000 // And for so long, and the camera stops.
const ANIMALS = ['Lion', 'Bear', 'Monkey', 'Elephant', 'Rabbit', 'Frog', 'Owl', 'Penguin', 'Panda', 'Giraffe', 'Tiger', 'Whale']
const BONES = [[11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]]

const $ = id => document.getElementById(id)
const clock = () => performance.now()
const only = id => { for (const main of document.querySelectorAll('main')) main.hidden = main.id !== id }
function note(text) {
  $('note').hidden = !text
  $('note').textContent = text
}

// --- The room: the same requests as the play page ---

let view = null
let connection = null
let stream = null
let retry = null
let over = '' // Why this phone has no seat any more.
let wasPlaying = false
let heardAt = clock() // The last time the TV's server surely had this page.
let awaySince = null // Since when it hasn't, or null.

// Only an answer to a question asked since the TV was lost brings it back. A line that opens and drops again doesn't.
function hasTv(at) {
  heardAt = Math.max(heardAt, at)
  if (awaySince !== null && at >= awaySince) awaySince = null
}
const isAway = ms => camera?.what === 'play' && awaySince !== null && clock() - awaySince >= ms

// A dropped line says so itself. Wi-Fi that just goes quiet doesn't, and then this is how the page notices.
async function sayHere() {
  const at = clock()
  const mine = connection
  const { ok, status } = await post('/api/here', { connection })
  if (connection !== mine) return // Another one has taken its place.
  if (ok) return hasTv(at)
  if (at >= heardAt) awaySince ??= heardAt
  if (status >= 400 && status < 500 && status !== 429) await askSeat() // The TV is there and says no.
}

// False when this phone has no seat any more. Then the camera has stopped already.
async function askSeat() {
  const { data } = await post('/api/session', {})
  if (!data || (data.open !== false && data.you)) return true
  take(data)
  return false
}

async function post(path, body, { timeoutMs = 5_000, ...more } = {}) {
  try {
    const answer = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs), ...more,
    })
    return { ok: answer.ok, status: answer.status, data: await answer.json().catch(() => null) }
  } catch {
    return { ok: false, status: 0, data: null }
  }
}

const isLive = () => Boolean(connection && view?.status === 'playing' && view.game === GAME && view.panel?.step === 'play')

function lost(why) {
  over = why
  connection = null
  stream?.close()
  stream = null
  clearTimeout(retry)
  view = null
  if (camera && camera.what === 'play') finish(why)
  showStart()
  note(why)
}

function take(next) {
  view = next
  if (next.status === 'closed' || next.open === false) return lost('The games are over.')
  if (next.status === 'removed') return lost('You’re out of this game.')
  if (next.status === 'unjoined') {
    stream?.close()
    stream = null
    connection = null
    if (camera?.what === 'play') finish('This phone has no place in the game any more, so the camera stopped.')
    return showStart()
  }
  over = ''
  const playing = next.status === 'playing' && next.game === GAME && next.stage !== 'how-to'
  // The rounds are over for good: the camera has nothing more to look for.
  if (wasPlaying && !playing && camera?.what === 'play') finish('The game is over.')
  wasPlaying = playing
  thumb.refresh()
  showStart()
  showLive()
}

function listen() {
  clearTimeout(retry)
  stream?.close()
  if (over || document.hidden) return
  const mine = stream = new EventSource('/api/stream')
  const on = (type, run) => mine.addEventListener(type, ev => { if (stream === mine) run(ev) })
  on('connection', ev => {
    connection = JSON.parse(ev.data).connection
    void sayHere()
  })
  on('state', ev => take(JSON.parse(ev.data)))
  on('replaced', () => lost('Playing in another tab. Reload this page to play here.'))
  mine.onerror = () => {
    if (stream !== mine) return
    mine.close()
    stream = null
    connection = null
    awaySince ??= clock()
    retry = setTimeout(async () => {
      if (await askSeat()) listen()
    }, 1_000)
  }
}
setInterval(() => { if (connection && !document.hidden) void sayHere() }, HERE_MS)
setInterval(() => {
  if (isAway(AWAY_STOP_MS)) finish('The TV couldn’t be reached for 10 seconds, so the camera stopped.', { again: true })
  else if (isAway(AWAY_SAY_MS)) showLive()
}, 250)

const thumb = createThumb({
  now: clock,
  aim: () => (isLive() ? { connection, round: view.stageNumber } : null),
  post(body, more) {
    const sentAt = clock()
    const jump = body.button % 2 === 1 ? waiting : null
    if (jump) {
      waiting = null
      jump.sentAt = sentAt
    }
    return post('/api/input', body, { ...more, timeoutMs: GIVE_UP_MS }).then(answer => {
      if (jump) camera?.numbers.answered(jump.number, clock() - sentAt, answer.ok)
      return answer
    })
  },
})
let waiting = null // The jump whose press is on its way out.
let letGo = null

function showStart() {
  const seated = Boolean(view?.you)
  $('join').hidden = seated || Boolean(over) || !$('who').hidden
  if (seated) $('who').hidden = true
  $('me').hidden = !seated
  if (seated) $('me').textContent = `You’re in, as ${view.you.name || ANIMALS[Number(view.you.avatar.slice(-2)) - 1] || 'a player'}.`
  $('play').disabled = !seated
}

$('join').addEventListener('submit', async ev => {
  ev.preventDefault()
  const code = $('code').value.replace(/[^a-z]/gi, '').toUpperCase()
  const { ok, status, data } = await post('/api/room', { code })
  if (!ok) return note(status === 429 ? 'Wait a moment, then try again.' : status === 404 ? 'Those letters aren’t right. Check the TV.' : 'Could not reach the TV. Try again.')
  if (data.full) return note('This game is full. 8 can play.')
  note('')
  $('join').hidden = true
  $('who').hidden = false
  const taken = new Set(data.takenAvatars)
  $('animals').replaceChildren(...ANIMALS.map((name, i) => {
    const avatar = `avatar-${String(i + 1).padStart(2, '0')}`
    const button = document.createElement('button')
    button.type = 'button'
    button.disabled = taken.has(avatar)
    const picture = document.createElement('img')
    picture.src = `/art/${avatar}.svg`
    picture.alt = ''
    button.append(picture, name)
    button.addEventListener('click', () => sitDown(code, avatar))
    return button
  }))
})
$('who').addEventListener('submit', ev => ev.preventDefault())

async function sitDown(code, avatar) {
  const { ok, data } = await post('/api/join', { code, avatar, little: false })
  if (!ok) {
    $('who').hidden = true
    $('join').hidden = false
    return note(data?.error === 'avatar-taken' ? 'Someone just took that one. Press Next and pick another.' : 'Could not join right now. Try again.')
  }
  note('')
  const name = $('name').value.trim()
  listen()
  if (!name) return
  for (let i = 0; i < 50 && !connection; i++) await new Promise(done => setTimeout(done, 100))
  const named = await post('/api/do', { connection, type: 'set-name', name })
  if (!named.ok) note('That name didn’t work, so you’re playing as your animal.')
}

$('go').addEventListener('click', () => {
  if (view && connection) void post('/api/do', { connection, type: 'start-game', game: GAME, stage: view.stageNumber })
})

// --- The trial uses the same camera and model as Pier Run. ---

let camera = null
let last = null // What it was opened for.
const capture = createCamera({
  video: $('video'),
  stopped: finish,
  change(source) {
    const mine = camera
    if (source && mine) {
      const { media, settings, trying, step } = source
      Object.assign(mine, { media, settings, trying })
      if (step === 'ready') {
        mine.step = 'stand'
        mine.numbers = createNumbers(clock()) // The trying-out isn't part of the numbers.
      } else mine.step = step
      $('on').hidden = !media
    }
    showGetting()
    showLive()
  },
  frame(source, { at, joints, width, model }, now, measuring) {
    const mine = camera
    mine.clock = source.clock
    if (!measuring) {
      mine.numbers.look({ at: now, model })
      const place = mine.sign.see(whereTheyStand(joints, width), at)
      if (mine.jumps.see({ at, joints })) jumped(mine, at, now)
      if (camera !== mine) return
      if (mine.step === 'stand') {
        mine.goodSince = place === 'good' ? mine.goodSince ?? now : null
        if (mine.goodSince !== null && now - mine.goodSince >= HELLO_MS && mine.jumps.isReady()) mine.step = 'jump'
      } else if (mine.step === 'jump' && place !== 'good') mine.step = 'stand'
      if (mine.step === 'go' && mine.what === 'still' && now - mine.began >= WALK_MS) return finish('One minute is over.')
    }
    drawLines(joints, width)
    showLive(now)
  },
})
const { percent } = capture

function showGetting() {
  const amount = percent()
  const text = capture.filesReady() ? 'Ready.' : `Getting ready${amount === null ? '' : `: ${amount}%`}`
  if ($('getting').textContent !== text) $('getting').textContent = text
}

function open(what) {
  const facing = new FormData($('how')).get('facing')
  note('')
  camera = {
    what, facing, step: 'get', clock: 'camera', sign: createSign(), jumps: createJumps(),
    numbers: createNumbers(clock()), goodSince: null, flashUntil: 0, began: null,
  }
  last = what
  forgetNumbers()
  $('stopped').hidden = true
  if (awaySince !== null) awaySince = clock() // Its own 10 seconds.
  only('live')
  $('view').classList.toggle('is-mirror', facing === 'user')
  void capture.open(facing, $('fast').checked)
}

function jumped(mine, takenAt, foundAt) {
  mine.flashUntil = foundAt + FLASH_MS
  if (mine.step === 'jump') { // The try. It's nobody's press yet.
    mine.step = 'go'
    mine.began = foundAt
    return
  }
  if (mine.step !== 'go') return
  if (mine.what !== 'play') return void mine.numbers.jump({ takenAt, foundAt, sentAt: null })
  if (!isLive()) return
  const jump = { takenAt, foundAt, sentAt: null }
  jump.number = mine.numbers.jump(jump)
  // For games/camera/measure.mjs and a browser's own time line: when the picture of this jump was taken.
  performance.mark('hafa-jump', { startTime: takenAt })
  waiting = jump
  clearTimeout(letGo)
  thumb.press(true, true) // Also when the last one is still held: two jumps are two presses.
  letGo = setTimeout(() => thumb.press(false), HOLD_MS)
}

// The numbers are there to be read and copied, and then they're gone.
function forgetNumbers() {
  performance.clearMarks('hafa-jump')
  $('rows').replaceChildren()
  $('why').textContent = ''
  $('copy').onclick = null
}

function stop() {
  const mine = camera
  if (!mine) return null
  camera = null
  mine.numbers.end(clock())
  performance.clearMarks('hafa-jump')
  capture.stop()
  $('lines').width = $('lines').height = 1
  $('on').hidden = true
  clearTimeout(letGo)
  waiting = null
  thumb.release()
  return mine
}

// With `again`, it stopped by itself and somebody may want it back: a big button for that.
function finish(why, { again = false } = {}) {
  const mine = stop()
  if (!mine) return
  if (again) {
    $('stopped').hidden = false
    $('stopped-why').textContent = why
    why = ''
  }
  const best = capture.best()
  if (!best || !mine.settings) { // It never got as far as counting.
    only('start')
    return note(why)
  }
  const { width, height, frameRate } = mine.settings
  const rows = rowsOf(mine.numbers.summary(clock()), {
    what: { play: 'Reef Run', jumps: 'Jump 20 times', still: 'Walk and wave for one minute' }[mine.what],
    ...best, sends: mine.what === 'play', clock: mine.clock,
    camera: `${mine.facing === 'user' ? 'front' : 'back'}, ${width} x ${height}, ${Math.round(frameRate ?? 0)} a second`,
  })
  $('why').textContent = why
  $('rows').replaceChildren(...rows.map(([what, value]) => {
    const row = document.createElement('div')
    const [dt, dd] = [document.createElement('dt'), document.createElement('dd')]
    dt.textContent = what
    dd.textContent = value
    row.append(dt, dd)
    return row
  }))
  $('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(textOf(rows))
      $('copy').textContent = 'Copied'
    } catch { $('why').textContent = 'Copying didn’t work. Select the numbers with your finger.' }
  }
  $('copy').textContent = 'Copy as text'
  only('numbers')
}

// --- What the person sees ---

function showLive(now = clock()) {
  const mine = camera
  if (!mine) return
  const place = mine.sign.shown()
  const flash = now < mine.flashUntil
  const counting = mine.step === 'go' && mine.what !== 'play'
  let text = 'One moment'
  let good = false
  let hint = ''
  let step = 0
  if (mine.step === 'get') {
    text = 'Getting ready'
    hint = `${percent() === null ? '' : `${percent()}%. `}The camera starts after this.`
  } else if (mine.step === 'load' || mine.step === 'try') {
    hint = mine.media ? `Trying the ${mine.trying === 'GPU' ? 'graphics chip' : 'processor'}. Stand in the picture if you can.` : 'Allow the camera when the browser asks.'
  } else {
    step = mine.step === 'jump' ? 2 : mine.step === 'go' ? 3 : 1
    const shown = place === 'good' ? (mine.step === 'jump' ? SIGNS.jump : SIGNS.seen) : SIGNS[place]
    ;({ text, good } = shown)
    if (mine.step === 'go' && good) {
      const left = Math.max(0, Math.ceil((WALK_MS - (now - mine.began)) / 1000))
      if (mine.what === 'jumps') hint = 'Jump 20 times, with a short rest after each. Then press Stop.'
      else if (mine.what === 'still') { text = 'Walk and wave'; hint = `${left} s left. Don’t jump.` }
      else if (isLive()) text = 'Go!'
      else hint = view?.you?.isHost ? 'Start here, on another phone or on the TV.' : 'Waiting for the game to start.'
    }
  }
  if (flash) { text = 'Jump!'; good = true }
  if (isAway(AWAY_SAY_MS)) {
    text = 'No TV'
    good = false
    hint = `Can’t reach the TV. The camera stops in ${Math.max(0, Math.ceil((awaySince + AWAY_STOP_MS - now) / 1000))} s.`
  }
  $('live').className = flash && good ? 'is-good is-jump' : good ? 'is-good' : ''
  if ($('sign').textContent !== text) $('sign').textContent = text
  $('sign').className = text.length > 9 ? 'is-long' : ''
  $('hint').textContent = hint
  $('count').hidden = !counting
  if (counting) $('count').textContent = String(mine.numbers.count())
  $('steps').hidden = step === 3
  ;[...$('steps').children].forEach((item, i) => {
    item.classList.toggle('is-now', i === step)
    item.classList.toggle('is-done', i < step)
  })
  $('go').hidden = !(mine.what === 'play' && mine.step === 'go' && view?.you?.isHost && ['lobby', 'results'].includes(view.status))
}

function drawLines(joints, width) {
  const canvas = $('lines')
  const { videoWidth, videoHeight } = $('video')
  if (canvas.width !== videoWidth) canvas.width = videoWidth
  if (canvas.height !== videoHeight) canvas.height = videoHeight
  const g = canvas.getContext('2d')
  g.clearRect(0, 0, canvas.width, canvas.height)
  if (!joints) return
  g.lineWidth = videoHeight / 80
  g.lineCap = 'round'
  g.strokeStyle = $('live').classList.contains('is-good') ? '#7dffb0' : '#ffb23e'
  g.beginPath()
  for (const [a, b] of BONES) {
    if (joints[a][2] < 0.3 || joints[b][2] < 0.3) continue
    g.moveTo(joints[a][0] / width * canvas.width, joints[a][1] * canvas.height)
    g.lineTo(joints[b][0] / width * canvas.width, joints[b][1] * canvas.height)
  }
  g.stroke()
}

$('how').addEventListener('submit', ev => {
  ev.preventDefault()
  if (!camera) void open(ev.submitter?.value ?? 'jumps')
})
$('stop').addEventListener('click', () => finish('You pressed Stop.'))
$('again').addEventListener('click', () => {
  $('stopped').hidden = true
  forgetNumbers()
  only('start')
  note('')
})
$('restart').addEventListener('click', () => {
  if (camera) return
  if (last !== 'play' || view?.you) return void open(last)
  $('again').click()
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) finish('The page was hidden, so the camera stopped.')
  else if (view?.you && !stream) listen()
})
window.addEventListener('pagehide', () => { // The browser may keep the page and show it again.
  stop()
  forgetNumbers()
  $('stopped').hidden = true
  capture.forgetChip()
  only('start')
})
// An iPad says it's a Mac, and no Mac has a touch screen.
$('ipad').hidden = !isIPad()

showGetting()
capture.getFiles().catch(() => {}) // Pressing a button tries again, and says what's wrong.

const { data: first } = await post('/api/session', {})
if (!first) note('Could not reach the TV. The counting tests still work.')
else if (first.you) { take(first); if (!over) listen() }
else {
  if (first.open === false || first.status === 'closed') note('No game is open on the TV right now. The counting tests still work.')
  $('code').value = /^#[a-z]{4}$/i.test(location.hash) ? location.hash.slice(1).toUpperCase() : ''
  showStart()
}
