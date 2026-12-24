// The TV's own remote, on the TV page. It shows only the keys the TV service lists right now.
//
// A key is sent once. When its answer gets lost nobody knows whether the TV heard it, and pressing again
// by itself could turn the TV off or jump a step too far. So the page says so and leaves it to the person.

const HOLD_AFTER_MS = 350
const HOLD_GAP_MS = 120
const HOLD_SLOP_PX = 14
const QUEUE_MAX = 4 // Quick taps wait for the one before them, for a second at most.
const QUEUE_MS = 1_000
const SLOW_MS = 700
const REMOTE_NOTE_MS = 8_000
const POWER_NOTE_MS = 15_000

const REMOTE_LABELS = {
  powerOn: 'Turn on the TV', powerOff: 'Turn off', input: 'Input',
  up: 'Up', down: 'Down', left: 'Left', right: 'Right', ok: 'OK',
  back: 'Back', home: 'Home', volumeDown: 'Volume down', mute: 'Mute', volumeUp: 'Volume up'
}

// Drawn on a 24 by 24 grid.
const REMOTE_ICONS = {
  power: 'M12 3v8M7.1 6.3a7 7 0 1 0 9.8 0',
  input: 'M4 9V5h16v14H4v-4M3 12h11M10.5 8.5 14 12l-3.5 3.5',
  up: 'm6 14.5 6-6 6 6', down: 'm6 9.5 6 6 6-6', left: 'm14.5 6-6 6 6 6', right: 'm9.5 6 6 6-6 6',
  back: 'M9 7 5 11l4 4M5 11h9a5 5 0 0 1 0 10h-2',
  home: 'm4 11 8-7 8 7M6.5 9.5V20h11V9.5',
  volumeDown: 'M6 12h12', volumeUp: 'M6 12h12M12 6v12',
  mute: 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5'
}

function remoteIcon(name) {
  const drawing = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [key, value] of Object.entries({
    viewBox: '0 0 24 24', class: 'remote-icon', fill: 'none', stroke: 'currentColor',
    'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'
  })) drawing.setAttribute(key, value)
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  line.setAttribute('d', REMOTE_ICONS[name])
  drawing.append(line)
  return drawing
}

export function remoteAnswerText(reply) {
  if (reply.key === 'sent') return ''
  if (reply.key === 'notTaken') return "The TV didn't take it."
  if (reply.key === 'mayHaveSent') return "The TV didn't answer. Look at it before you press again."
  return {
    busy: 'The TV is busy. Try again in a few seconds.',
    off: 'The TV is off.',
    unreachable: "Can't reach the TV. Nothing was sent.",
    needsPairing: "The TV needs pairing again. That's done on the Mac mini.",
    alreadyOpen: 'The TV is already on.',
    notListed: "This TV's remote doesn't have that key here."
  }[reply.refused] ?? "Couldn't send it. Nothing was sent."
}

export function remoteErrorText(error) {
  if (error.status === undefined) return 'No answer from Hafa TV. Look at the TV before you press again.'
  if (error.status === 429) return 'That was a lot at once. Wait a minute and try again.'
  if (error.message === 'tv-unavailable') return "The TV service isn't answering. Nothing was sent."
  return "Couldn't send it. Nothing was sent."
}

const isVolumeKey = key => key === 'volumeUp' || key === 'volumeDown' || key === 'mute'

export function tvRemote({ node, guard, send, onAccessLost, onSent }) {
  const buttons = new Map()
  const waiting = []
  let active = true
  let sending = false
  let held = null
  let skipClick = null
  let offered = []
  let blocked = { all: true, screen: true }
  let whyBlocked = ''
  let note = null
  let noteTimer = null
  let slowTimer = null
  let showsOff = null

  function face(key, icon, text) {
    const control = buttons.get(key)
    const label = node('span', text, 'remote-label')
    control.replaceChildren(...(icon ? [remoteIcon(icon)] : []), ...(text ? [label] : []))
    if (text !== REMOTE_LABELS[key]) control.setAttribute('aria-label', REMOTE_LABELS[key])
  }

  function key(name, icon, text, className = '') {
    const control = node('button', '', ('remote-key ' + className).trim())
    control.type = 'button'
    control.dataset.control = 'tv-key:' + name
    control.dataset.key = name
    buttons.set(name, control)
    face(name, icon, text)
    return control
  }

  // Power is the one key that hurts by accident: it waits until the button stood still for a moment,
  // and a second tap never turns the TV straight back on.
  const powerOn = key('powerOn', 'power', REMOTE_LABELS.powerOn, 'primary remote-power-on')
  const powerOff = key('powerOff', 'power', REMOTE_LABELS.powerOff, 'remote-power-off')
  for (const control of [powerOn, powerOff]) {
    guard.register(control, { key: control.dataset.control, onActivate: () => press(control.dataset.key) })
  }

  const heading = node('h2', 'Remote')
  const inputKey = key('input', 'input', 'Input')
  const top = node('div', '', 'remote-top')
  top.append(powerOff, inputKey)

  const pad = node('div', '', 'remote-pad')
  pad.setAttribute('role', 'group')
  pad.setAttribute('aria-label', 'Move around the TV')
  for (const name of ['up', 'left', 'ok', 'right', 'down']) {
    pad.append(key(name, name === 'ok' ? null : name, name === 'ok' ? 'OK' : '', 'remote-pad-' + name))
  }

  const steps = node('div', '', 'remote-steps')
  steps.append(key('back', 'back', 'Back'), key('home', 'home', 'Home'))

  const sound = node('div', '', 'remote-sound')
  sound.setAttribute('role', 'group')
  sound.setAttribute('aria-label', 'Volume')
  sound.append(key('volumeDown', 'volumeDown', 'Volume'), key('mute', 'mute', 'Mute'), key('volumeUp', 'volumeUp', 'Volume'))

  const side = node('div', '', 'remote-side')
  side.append(steps, sound)
  const keys = node('div', '', 'remote-keys')

  const onHint = node('p', 'Hafa TV comes up by itself, unless the TV starts on another input or app.', 'details')
  const wake = node('div', '', 'stack remote-wake')
  wake.append(powerOn, onHint)

  const homeHint = node('p', '', 'details remote-hint')
  const feedback = node('p', '', 'remote-feedback')
  feedback.role = 'status'
  keys.append(pad, feedback, side) // In the middle: on a small phone that's in view whatever key was pressed.

  const element = node('section', '', 'panel stack remote')
  element.append(heading, top, wake, keys, homeHint)
  element.hidden = true

  // --- Sending ---

  function say(text, tone = 'error', forMs = REMOTE_NOTE_MS) {
    clearTimeout(noteTimer)
    note = text ? { text, tone } : null
    if (note) noteTimer = setTimeout(() => say(''), forMs)
    showFeedback()
  }

  function showFeedback() {
    const text = note?.text ?? whyBlocked
    if (feedback.textContent !== text) feedback.textContent = text
    feedback.classList.toggle('inline-error', note?.tone === 'error')
  }

  function mayPress(name) {
    if (!offered.includes(name) || blocked.all) return false
    return isVolumeKey(name) || !blocked.screen
  }

  function press(name) {
    if (!mayPress(name) || waiting.length >= QUEUE_MAX) return
    waiting.push({ name, at: performance.now() })
    void work()
  }

  function forget() {
    waiting.length = 0
    letGo()
  }

  async function work() {
    if (sending) return
    sending = true
    try {
      while (active && waiting.length) {
        const { name, at } = waiting.shift()
        // Late is worse than not at all: the TV would do it when nobody expects it any more.
        if (performance.now() - at > QUEUE_MS || !mayPress(name)) continue
        if (!await sendOne(name)) forget()
      }
    } finally {
      sending = false
    }
  }

  // Whether the next one may follow.
  async function sendOne(name) {
    const control = buttons.get(name)
    control.dataset.sending = ''
    slowTimer = setTimeout(() => say('Sending…', 'status', 30_000), SLOW_MS)
    try {
      const reply = await send(name)
      if (!active) return false
      const text = remoteAnswerText(reply)
      if (!text && name === 'powerOn') say('Turning the TV on…', 'status', POWER_NOTE_MS)
      else if (!text && name === 'powerOff') say('Turning the TV off…', 'status', POWER_NOTE_MS)
      else say(text)
      onSent(name)
      return !text
    } catch (error) {
      if (!active) return false
      if (error.message === 'access-denied') {
        say('')
        await onAccessLost()
        return false
      }
      say(remoteErrorText(error))
      onSent(name)
      return false
    } finally {
      clearTimeout(slowTimer)
      delete control.dataset.sending
    }
  }

  // --- Holding the volume ---

  // The next step follows the answer to the one before. So letting go stops it at once, wherever the TV is.
  async function repeat(hold) {
    while (held === hold && active) {
      if (!mayPress(hold.name)) return letGo()
      if (sending) { // The tap just before this.
        await rest(hold)
        continue
      }
      skipClick = hold.name
      sending = true
      let more
      try { more = await sendOne(hold.name) } finally { sending = false }
      if (!more) return forget()
      await rest(hold)
    }
  }

  const rest = hold => new Promise(resolve => {
    hold.wake = resolve
    hold.timer = setTimeout(resolve, HOLD_GAP_MS)
  })

  function letGo() {
    if (!held) return
    const { control, timer, wake: wakeUp } = held
    held = null
    clearTimeout(timer)
    delete control.dataset.held
    wakeUp?.()
  }

  function startHold(name, control, event) {
    letGo()
    skipClick = null
    if (event.button || !mayPress(name)) return
    const hold = { name, control, x: event.clientX, y: event.clientY, timer: null, wake: null }
    held = hold
    hold.timer = setTimeout(() => {
      if (held !== hold) return
      control.dataset.held = ''
      void repeat(hold)
    }, HOLD_AFTER_MS)
  }

  for (const [name, control] of buttons) {
    if (name === 'powerOn' || name === 'powerOff') continue
    control.dataset.steady = ''
    control.addEventListener('click', event => {
      if (skipClick === name && event.detail !== 0) { skipClick = null; return } // The end of a hold, already sent.
      press(name)
    })
    control.addEventListener('contextmenu', event => event.preventDefault())
    if (name !== 'volumeUp' && name !== 'volumeDown') continue
    control.addEventListener('pointerdown', event => startHold(name, control, event))
    control.addEventListener('pointermove', event => {
      if (!held || held.control !== control) return
      if (Math.hypot(event.clientX - held.x, event.clientY - held.y) > HOLD_SLOP_PX) letGo()
    })
    for (const end of ['pointerup', 'pointercancel', 'pointerleave', 'blur']) control.addEventListener(end, letGo)
  }
  const stopAll = () => forget()
  window.addEventListener('blur', stopAll)
  document.addEventListener('visibilitychange', stopAll)

  // --- Showing ---

  function setBlocked(control, on) {
    if (on) control.setAttribute('aria-disabled', 'true')
    else control.removeAttribute('aria-disabled')
  }

  return {
    element,
    release: stopAll,
    // `list` is what the TV service offers now, or null while it doesn't answer.
    render({ list, busy = false, paused = false }) {
      if (!list) {
        blocked = { all: true, screen: true }
      } else {
        // A TV that can't be reached offers nothing. That passes, so the keys stay in place until it does.
        blocked = { all: list.length === 0, screen: busy }
        if (list.length) {
          offered = list
          const off = list.includes('powerOn')
          if (showsOff !== off && note?.tone === 'status') say('') // It turned on, or off.
          showsOff = off
        }
      }
      whyBlocked = !list ? "The TV service isn't answering."
        : blocked.all ? "Can't reach the TV right now."
          : busy && !list.includes('powerOn') ? 'The TV is busy for a moment.' : ''
      showFeedback()
      if (blocked.all || (held && !mayPress(held.name))) forget()
      const focused = [...buttons.values()].find(control => control === document.activeElement)
      element.hidden = offered.length === 0
      for (const [name, control] of buttons) {
        control.hidden = !offered.includes(name)
        setBlocked(control, !mayPress(name))
      }
      const shows = names => names.some(name => offered.includes(name))
      wake.hidden = !shows(['powerOn'])
      top.hidden = !shows(['powerOff', 'input'])
      pad.hidden = !shows(['up', 'down', 'left', 'right', 'ok'])
      steps.hidden = !shows(['back', 'home'])
      sound.hidden = !shows(['volumeUp', 'volumeDown', 'mute'])
      side.hidden = steps.hidden && sound.hidden
      homeHint.hidden = !shows(['home'])
      const hint = paused
        ? 'Hafa TV is paused, so it won’t come back by itself after Home.'
        : 'After Home, Hafa TV comes back by itself. To stay there, pause it first.'
      if (homeHint.textContent !== hint) homeHint.textContent = hint
      if (focused?.hidden) {
        const next = [...buttons.values()].find(control => !control.hidden)
        next?.focus({ preventScroll: true })
      }
    },
    stop() {
      active = false
      forget()
      clearTimeout(noteTimer)
      clearTimeout(slowTimer)
      for (const control of [powerOn, powerOff]) guard.unregister(control)
      window.removeEventListener('blur', stopAll)
      document.removeEventListener('visibilitychange', stopAll)
      element.remove()
    }
  }
}
