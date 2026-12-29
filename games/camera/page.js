// The camera page: an ordinary player whose thumb is a jump in front of the camera. README.md has the whole picture.
//
// The camera's pictures go to worker.js, joints come back, jump.mjs says when somebody takes off, and that is a press
// through the same line as any thumb (live/phone.js). Only the press leaves the device. Nothing is stored.

import { createJumps } from '/camera/jump.mjs'
import { createNumbers, rowsOf, share, textOf } from '/camera/numbers.mjs'
import { SIGNS, createSign, whereTheyStand } from '/camera/signs.mjs'

const { GIVE_UP_MS, createThumb } = window.HafaInput
const GAME = 'reef'
const HOLD_MS = 350 // A held press is Reef Run's high jump.
const TRY_MS = 3_000 // For the processor and for the graphics chip, with somebody in the picture.
const TRY_ALONE_MS = 8_000 // Or this long with nobody.
const WARM_UP = 5 // The first pictures are slow for everybody.
const GIVE_UP_TRY_MS = 15_000 // Each, so 30 s when neither works. A graphics chip can hang. Then its worker goes, and the other one is taken.
const QUIET_MS = 20_000 // The line brings nothing of the body model for so long: it's given up. However slow it is, it may go on.
const GIVE_UP_START_MS = 30_000 // The camera, and the model that was chosen, up to its first answer.
const GIVE_UP_ALL_MS = 60_000 // From the camera to the count, whatever has to be tried on the way.
const GIVE_UP_MODEL_MS = 5_000 // Nothing for so long while it runs: it hangs.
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

// --- The body model's files. They come while somebody reads the page, and the camera waits for them. So a slow line never
// looks like a phone that can't do it ---

const FILES = { library: 'vision_bundle.mjs', loader: 'vision_wasm_module_internal.js', wasm: 'vision_wasm_module_internal.wasm', model: 'pose_landmarker_lite.task' }
const got = {} // For each: { size, have, bytes }. What has come once stays while this page is open.
let getting = null

async function getFile(name, { signal, heardFrom }) {
  if (got[name]?.bytes) return
  const file = got[name] = { size: null, have: 0, bytes: null }
  // The worker asks for the first two itself. They're here so that the browser has them by then.
  const answer = await fetch(`/camera/model/${FILES[name]}`, { credentials: 'same-origin', signal })
  if (!answer.ok) throw new Error(String(answer.status))
  heardFrom()
  file.size = Number(answer.headers.get('Hafa-Size')) || null // The browser may still have one from before it said so.
  const parts = []
  const reader = answer.body.getReader()
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    heardFrom()
    parts.push(part.value)
    file.have += part.value.length
    showGetting()
  }
  if (file.size !== null && file.have !== file.size) throw new Error('not all of it')
  file.bytes = new Uint8Array(await new Blob(parts).arrayBuffer())
}

// The files share one line, so one may wait long for another. It's gone when nothing comes of any of them.
function lineWatch() {
  const line = new AbortController()
  let quiet
  const heardFrom = () => {
    clearTimeout(quiet)
    quiet = setTimeout(() => line.abort(), QUIET_MS)
  }
  heardFrom()
  return { signal: line.signal, heardFrom, end: () => clearTimeout(quiet) }
}

function getFiles() {
  // All of them come to an end before the next try, so none is ever asked for twice at a time.
  if (getting) return getting
  const watch = lineWatch()
  getting = Promise.allSettled(Object.keys(FILES).map(name => getFile(name, watch))).then(ends => {
    watch.end()
    const failed = ends.find(({ status }) => status === 'rejected')
    if (failed) getting = null
    showGetting(!failed)
    if (failed) throw failed.reason
  })
  return getting
}

function percent() {
  const files = Object.keys(FILES).map(name => got[name])
  if (files.some(file => !file?.size)) return null
  const add = what => files.reduce((sum, file) => sum + file[what], 0)
  return Math.min(99, Math.floor(100 * add('have') / add('size')))
}

function showGetting(done = false) {
  const text = done ? 'Ready.' : `Getting ready${percent() === null ? '' : `: ${percent()}%`}`
  if ($('getting').textContent !== text) $('getting').textContent = text
  if (camera?.step === 'get') showLive()
}

// --- The camera. All that belongs to it is in `camera`, and goes with it ---

let camera = null
let last = null // What it was opened for.
let best = null // Which of the two was faster here, while this page is open.

async function open(what) {
  const facing = new FormData($('how')).get('facing')
  note('')
  const mine = camera = {
    what, facing, media: null, worker: null, busy: false, next: null, step: 'get', clock: 'camera',
    sign: createSign(), jumps: createJumps(), numbers: createNumbers(clock()), goodSince: null, flashUntil: 0, began: null, tries: null,
  }
  last = what
  forgetNumbers()
  $('stopped').hidden = true
  if (awaySince !== null) awaySince = clock() // Its own 10 seconds.
  only('live')
  showLive()
  try {
    await getFiles()
  } catch {
    if (camera === mine) finish('The connection is too slow or gone, so the body model didn’t get here.', { again: true })
    return
  }
  if (camera !== mine) return
  mine.step = 'load'
  showLive()
  try {
    const media = await navigator.mediaDevices.getUserMedia({
      audio: false,
      // 4:3 sees more of a person than 16:9, and the model makes it small anyway.
      video: { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: $('fast').checked ? 60 : 30 } },
    })
    if (camera !== mine || document.hidden) {
      for (const track of media.getTracks()) track.stop()
      if (camera === mine) finish('The page was hidden.')
      return
    }
    mine.media = media
    mine.settings = media.getVideoTracks()[0].getSettings()
    $('on').hidden = false
    media.getVideoTracks()[0].addEventListener('ended', () => { if (camera === mine) finish('The camera stopped by itself.') })
    mine.startBy = clock() + GIVE_UP_ALL_MS
    waitFor(mine, GIVE_UP_START_MS, () => finish('The camera did not start.', { again: true }))
    const video = $('video')
    video.srcObject = media
    $('view').classList.toggle('is-mirror', facing === 'user')
    await video.play()
    void stayAwake()
    newWorker(mine)
    mine.tries = best ? { left: [], ...best } : { left: ['CPU', 'GPU'], speeds: {} }
    startModel(mine, best ? best.used : mine.tries.left.shift())
    everyPicture(mine)
  } catch (error) {
    if (camera !== mine) return
    finish(error.name === 'NotAllowedError' ? 'This page may not use the camera. Allow it in the browser’s settings for this address.'
      : error.name === 'NotFoundError' ? 'No camera was found.' : 'The camera could not be opened.', { again: true })
  }
}

function newWorker(mine) {
  mine.worker?.terminate()
  const worker = mine.worker = new Worker('/camera/worker.js', { type: 'module' })
  worker.onerror = () => { if (camera === mine && mine.worker === worker) finish('The body model could not be loaded.', { again: true }) }
  worker.onmessage = ({ data }) => { if (camera === mine && mine.worker === worker) heard(mine, data) }
  worker.postMessage({ files: { wasm: got.wasm.bytes, model: got.model.bytes } })
}

// One thing at a time is waited for, and this is what happens when it doesn't come.
function waitFor(mine, ms, late) {
  clearTimeout(mine.late)
  mine.late = setTimeout(() => { if (camera === mine) late() }, ms)
}

function giveUp(why) {
  finish(why, { again: true })
  best = null // The next start tries both again: it may be the chip that hangs.
}

function waitForAnswer(mine) {
  waitFor(mine, GIVE_UP_MODEL_MS, () => giveUp(mine.busy
    ? 'The body model stopped answering, so the camera stopped.' : 'The camera sent no more pictures, so it stopped.'))
}

function startModel(mine, delegate) {
  const atMost = ms => Math.min(ms, Math.max(0, mine.startBy - clock()))
  if (mine.tries.speeds[delegate]) waitFor(mine, atMost(GIVE_UP_START_MS), () => giveUp('The body model did not start, so the camera stopped.'))
  else {
    waitFor(mine, atMost(GIVE_UP_TRY_MS), () => {
      mine.tries.speeds[delegate] = { error: 'too slow' }
      newWorker(mine)
      nextTry(mine)
    })
  }
  Object.assign(mine, { step: 'load', trying: delegate, seen: 0, times: [], withBody: [], tryUntil: null, busy: false, next: null })
  mine.worker.postMessage({ start: delegate })
  showLive()
}

function everyPicture(mine) {
  const video = $('video')
  const take = (now, { captureTime } = {}) => {
    if (camera !== mine) return
    // When the camera took it. Not every browser says so, or says something that can be true.
    const told = Number.isFinite(captureTime) && captureTime <= clock() && clock() - captureTime < 1_000
    if (!told) mine.clock = 'page'
    mine.next = { at: told ? captureTime : now }
    if (!mine.busy) void send(mine)
    video.requestVideoFrameCallback(take)
  }
  video.requestVideoFrameCallback(take)
}

// One picture at a time, always the newest. What came while the model was busy is left out.
async function send(mine) {
  if (mine.step === 'load' || !mine.next) return
  const { at } = mine.next
  mine.next = null
  mine.busy = true
  try {
    const picture = await createImageBitmap($('video'))
    if (camera !== mine) return picture.close()
    mine.worker.postMessage({ picture, at }, [picture])
  } catch { mine.busy = false }
}

function heard(mine, { started, error, at, joints, width, model }) {
  if (started) {
    mine.step = mine.tries.speeds[started] ? 'stand' : 'try'
    return showLive()
  }
  if (error) {
    if (!mine.trying || mine.tries.speeds[mine.trying]) return finish(`The body model stopped: ${error}`)
    mine.tries.speeds[mine.trying] = { error }
    return nextTry(mine)
  }
  if (mine.step === 'load') return // A picture from before the other chip.
  mine.busy = false
  void send(mine)
  const now = clock()
  if (mine.step === 'try') tryOut(mine, now, model, joints)
  else {
    waitForAnswer(mine)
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
}

// How long the model takes on this chip, on this camera's pictures.
function tryOut(mine, now, model, joints) {
  if (++mine.seen <= WARM_UP) return
  mine.tryUntil ??= now + TRY_ALONE_MS
  mine.times.push(model)
  if (joints) {
    mine.bodyUntil ??= now + TRY_MS
    mine.withBody.push(model)
  }
  if (now < Math.min(mine.tryUntil, mine.bodyUntil ?? Infinity)) return
  const bodies = mine.withBody.length >= 3
  mine.tries.speeds[mine.trying] = { half: share(bodies ? mine.withBody : mine.times, 0.5), bodies }
  mine.bodyUntil = undefined
  nextTry(mine)
}

function nextTry(mine) {
  clearTimeout(mine.late)
  const { left, speeds } = mine.tries
  if (left.length > 0) return startModel(mine, left.shift())
  const worked = Object.keys(speeds).filter(name => !speeds[name].error).sort((a, b) => speeds[a].half - speeds[b].half)
  if (worked.length === 0) {
    const why = ['CPU', 'GPU'].map(name => speeds[name].error)
    return finish(why.every(error => error === 'too slow') ? 'The body model didn’t start in time. Close other apps and pages, then try again.'
      : `This browser can’t run the body model. Processor: ${why[0]}. Graphics chip: ${why[1]}.`, { again: true })
  }
  best = { speeds, used: worked[0] }
  mine.numbers = createNumbers(clock()) // The trying-out isn't part of the numbers.
  if (mine.trying === best.used) {
    mine.step = 'stand'
    waitForAnswer(mine)
    showLive()
  } else startModel(mine, best.used)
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
  for (const track of mine.media?.getTracks() ?? []) track.stop()
  clearTimeout(mine.late)
  mine.worker?.terminate() // And with it the last picture and joints.
  $('video').srcObject = null
  $('lines').width = $('lines').height = 1
  $('on').hidden = true
  clearTimeout(letGo)
  waiting = null
  thumb.release()
  awake?.release().catch(() => {})
  awake = null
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

let awake = null
async function stayAwake() {
  try {
    const lock = await navigator.wakeLock.request('screen')
    if (camera) awake = lock
    else await lock.release()
  } catch { /* Then the person keeps it awake. */ }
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
  best = null
  only('start')
})
// An iPad says it's a Mac, and no Mac has a touch screen.
$('ipad').hidden = !(/iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1))

showGetting()
getFiles().catch(() => {}) // Pressing a button tries again, and says what's wrong.

const { data: first } = await post('/api/session', {})
if (!first) note('Could not reach the TV. The counting tests still work.')
else if (first.you) { take(first); if (!over) listen() }
else {
  if (first.open === false || first.status === 'closed') note('No game is open on the TV right now. The counting tests still work.')
  $('code').value = /^#[a-z]{4}$/i.test(location.hash) ? location.hash.slice(1).toUpperCase() : ''
  showStart()
}
