import { icon } from './parts.js'

// The TV's own remote. It shows only the keys the TV service lists right now.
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
  back: 'Back', home: 'TV’s own menu', volumeDown: 'Volume down', mute: 'Mute', volumeUp: 'Volume up'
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
  if (error.message === 'tv-unavailable') return 'The TV controls aren’t working right now. Nothing was sent.'
  return "Couldn't send it. Nothing was sent."
}

const powerNote = name => name === 'powerOn' ? 'Turning the TV on…' : 'Turning the TV off…'

// Turning the TV on or off from Home. One tap is one key. `say(text, tone, forMs)` gets what to tell, or '' for nothing.
export function tvPower({ send, onAccessLost, onSent, say }) {
  let active = true
  let sending = false
  return {
    get sending() { return sending },
    async press(name) {
      if (sending) return
      sending = true
      say('Sending…', 'status', 30_000)
      try {
        const text = remoteAnswerText(await send(name))
        if (!active) return
        if (text) say(text, 'error', REMOTE_NOTE_MS)
        else say(powerNote(name), 'status', POWER_NOTE_MS)
        onSent(name)
      } catch (error) {
        if (!active) return
        if (error.message === 'access-denied') {
          say('')
          await onAccessLost()
          return
        }
        say(remoteErrorText(error), 'error', REMOTE_NOTE_MS)
        onSent(name)
      } finally {
        sending = false
      }
    },
    stop() { active = false }
  }
}

const isVolumeKey = key => key === 'volumeUp' || key === 'volumeDown' || key === 'mute'

// `onNote(there)` hears that there's something to say about a key, or no longer.
export function tvRemote({ node, guard, send, onAccessLost, onSent, onNote }) {
  const buttons = new Map()
  const waiting = []
  let active = true
  let sending = false
  let held = null
  let skipClick = null
  let offered = []
  let blocked = { all: true, screen: true }
  let whyBlocked = '' // Said while there's nothing about a key to say.
  let note = null
  let noteTimer = null
  let slowTimer = null
  let showsOff = null

  function key(name, picture, text, className = '') {
    const control = node('button', '', ('remote-key ' + className).trim())
    control.type = 'button'
    control.dataset.control = 'tv-key:' + name
    control.dataset.key = name
    if (picture) control.append(icon(picture))
    if (text) control.append(node('span', text, 'remote-label'))
    if (text !== REMOTE_LABELS[name]) control.setAttribute('aria-label', REMOTE_LABELS[name])
    buttons.set(name, control)
    return control
  }

  // Power is the one key that hurts by accident: it waits until the button stood still for a moment,
  // and a second tap never turns the TV straight back on.
  const powerOn = key('powerOn', 'power', REMOTE_LABELS.powerOn, 'primary remote-power-on')
  const powerOff = key('powerOff', 'power', REMOTE_LABELS.powerOff, 'remote-named remote-power-off')
  for (const control of [powerOn, powerOff]) {
    guard.register(control, { key: control.dataset.control, onActivate: () => press(control.dataset.key) })
  }

  const top = node('div', '', 'remote-top') // For the title row of the page.
  top.append(key('input', 'input', REMOTE_LABELS.input, 'remote-named'), powerOff)

  const pad = node('div', '', 'remote-pad')
  pad.setAttribute('role', 'group')
  pad.setAttribute('aria-label', 'Move around the TV')
  for (const name of ['up', 'left', 'ok', 'right', 'down']) {
    pad.append(key(name, name === 'ok' ? null : name, name === 'ok' ? 'OK' : '', 'remote-pad-' + name))
  }

  const steps = node('div', '', 'remote-steps')
  steps.append(key('back', 'back', 'Back'), key('home', 'menu', 'TV’s own menu'))

  const sound = node('div', '', 'remote-sound')
  sound.setAttribute('role', 'group')
  sound.setAttribute('aria-label', 'Volume')
  sound.append(key('volumeDown', 'minus', 'Volume'), key('mute', 'mute', 'Mute'), key('volumeUp', 'plus', 'Volume'))

  const side = node('div', '', 'remote-side')
  side.append(steps, sound)
  const keys = node('div', '', 'remote-keys')

  const onHint = node('p', 'Hafa TV comes up by itself, unless the TV starts on another input or app.', 'details')
  const wake = node('div', '', 'remote-wake')
  wake.append(powerOn, onHint)

  const homeHint = node('p', '', 'details remote-hint')
  const feedback = node('p', '', 'remote-feedback')
  feedback.role = 'status'
  keys.append(pad, side)

  const element = node('section', '', 'remote')
  element.setAttribute('aria-label', 'Keys')
  element.append(wake, keys)
  element.hidden = top.hidden = homeHint.hidden = true

  // --- Sending ---

  function say(text, tone = 'error', forMs = REMOTE_NOTE_MS) {
    clearTimeout(noteTimer)
    note = text ? { text, tone } : null
    if (note) noteTimer = setTimeout(() => say(''), forMs)
    onNote(Boolean(note))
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
      if (!text && (name === 'powerOn' || name === 'powerOff')) say(powerNote(name), 'status', POWER_NOTE_MS)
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
    // Each has a place of its own on the page: the keys, the two for the title row, what Home does, how a key went.
    element, top, homeHint, feedback,
    release: stopAll,
    // `list` is what the TV service offers now, or null while it doesn't answer.
    // `sayBusy`: nothing else on the page says that the TV is busy.
    render({ list, busy = false, sayBusy = busy, paused = false }) {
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
      whyBlocked = sayBusy && !blocked.all && !list.includes('powerOn') ? 'The TV is busy for a moment.' : ''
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
        ? 'The TV stays in its own menu for now. Back to photos ends that.'
        : 'The photos come back by themselves after the TV’s own menu. To stay there, choose how long here.'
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
      for (const part of [element, top, homeHint, feedback]) part.remove()
    }
  }
}
