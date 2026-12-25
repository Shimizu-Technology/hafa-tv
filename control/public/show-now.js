import { TV_CONFIRM_HASH, forgetTvQuestion, readTvNow, tvRefusedText } from '/tv-shared.js'
import { createButtonGuard } from '/tap-guard.js'
import { can } from './rights.js'
import { tvPower } from './remote.js'
import { tvNow, tvOnNowText } from './tv-now.js'

const SHOW_SOON_MS = 1_000 // How often to look while the photo is on its way,
const SHOW_CALM_MS = 3_000 // and while it's on.
const SHOW_FRESH_MS = 8_000 // How long an "it's on" counts. Without a new one, nobody knows any more.
const SHOW_GIVE_UP_MS = 25_000
const SHOW_FORGET_MS = 90_000 // By then it's over, whatever anybody heard.

const SHOW_WORDS = { ready: 'Show on TV', sending: 'Sending to the TV…', on: 'On the TV now' }
const NOT_SENT = ' The photo wasn’t sent.'

// "Show on TV" on the open photo: send it, follow it until it's over, and help when the TV shows something else. The
// server decides. Here "On the TV now" is only said after it said so for this request, and only while that's fresh.
//   photo()     the photo somebody looks at, or nothing
//   onChange()  the button may read differently now
//   hear(text)  for a screen reader, because the button says it to everybody else
export function showNow({
  viewer, node, box, api, sendOnce, awake, openModal, closeModal, onAccessLost, toast, photo, onChange, hear, path = '/photos'
}) {
  let stopped = false
  let show = null // { photo, state: 'sending' | 'sent' | 'on', request, at, heard }: the last one asked for here
  let line = Promise.resolve() // One at a time, so an answer that got lost never puts an earlier photo over a later one.
  let looking = false
  let timer = null
  let staleTimer = null
  let help = null // Going back to the photos
  let note = null
  forgetTvQuestion(path)

  const now = () => performance.now()
  const may = () => can(viewer, 'tv')
  const offered = item => may() && item.state === 'shown' && !item.fileMissing
  const isFresh = mine => now() - mine.heard < SHOW_FRESH_MS

  function phase(id) {
    if (show?.photo !== id) return 'ready'
    return show.state === 'on' ? isFresh(show) ? 'on' : 'ready' : 'sending'
  }

  function say(text, options = {}) {
    note?.close()
    note = text ? toast({ text, ...options }) : null
  }

  function forget() {
    show = null
    onChange()
  }

  // --- Sending ---

  function send(item, control) {
    if (stopped || !offered(item) || phase(item.id) !== 'ready') return
    const mine = { photo: item.id, state: 'sending', request: null, at: now(), heard: -Infinity }
    const before = show
    show = mine
    say('')
    onChange()
    hear(SHOW_WORDS.sending)
    line = line.then(() => ask(mine, before, control)).catch(() => {})
  }

  async function ask(mine, before, control) {
    if (stopped || show !== mine) return // Another photo was chosen meanwhile, and that one goes.
    const isMine = () => !stopped && show === mine
    // What an earlier photo was doing still holds when this one isn't taken.
    const back = () => {
      show = ['sent', 'on'].includes(before?.state) ? before : null
      onChange()
    }
    try {
      // When its answer gets lost, api() sends it again with the same number, and the server does it once.
      const { sent, refused } = await api('/api/tv/show', { photo: mine.photo })
      if (refused) {
        mine.state = 'refused'
        if (!isMine()) return
        await explain(refused, control, isMine)
        if (isMine()) back()
        return
      }
      Object.assign(mine, { state: 'sent', request: sent.request, at: now() })
      if (isMine()) follow(sent.state === 'on' ? 0 : SHOW_SOON_MS)
    } catch (error) {
      mine.state = 'refused'
      if (!isMine()) return
      if (error.status === undefined) forget() // It may be on its way, or not.
      else back()
      if (error.message === 'access-denied') return void await onAccessLost()
      say(showErrorText(error), { tone: 'bad' })
    }
  }

  // --- Following it, while it's there to see ---

  const wanted = () => Boolean(!stopped && show && ['sent', 'on'].includes(show.state) && awake() && photo()?.id === show.photo)

  function follow(soon) {
    clearTimeout(timer)
    timer = null
    if (!wanted() || looking) return
    timer = setTimeout(look, soon ?? (show.state === 'on' ? SHOW_CALM_MS : SHOW_SOON_MS))
  }

  async function look() {
    timer = null
    if (!wanted()) return
    const mine = show
    const askedAt = now()
    looking = true
    try {
      const { show: live } = await api('/api/tv/showing')
      if (!stopped && show === mine) heard(mine, live, askedAt)
    } catch (error) {
      if (stopped || show !== mine) return
      if (error.message === 'access-denied') return void await onAccessLost()
      const waited = now() - mine.at
      if (mine.state === 'sent' && waited > SHOW_GIVE_UP_MS) {
        forget()
        say('No answer from Hafa TV. Look at the TV before you try again.', { tone: 'bad' })
      } else if (waited > SHOW_FORGET_MS) forget()
    } finally {
      looking = false
      follow()
    }
  }

  function heard(mine, live, askedAt) {
    const was = mine.state
    const ours = live?.photo === mine.photo // Somebody may have asked for the same one again.
    if (ours && (live.state === 'sent' || live.state === 'on')) {
      if (live.state === 'sent' && was === 'on' && live.request === mine.request) return // An older answer.
      Object.assign(mine, { state: live.state, request: live.request, heard: askedAt })
      if (live.state === 'on') {
        clearTimeout(staleTimer)
        staleTimer = setTimeout(onChange, askedAt + SHOW_FRESH_MS - now() + 1)
      }
      onChange()
      if (live.state === 'on' && was !== 'on') hear(SHOW_WORDS.on)
      return
    }
    const missed = was === 'sent' && (!live || (ours && live.state === 'missed')) && now() - mine.at < SHOW_FORGET_MS
    forget()
    if (missed) say('The TV didn’t show it. Try again.', { tone: 'bad' })
  }

  // --- When the TV shows something else ---

  // Says what's on, and what somebody can do about it here. The photo doesn't go by itself afterwards.
  async function explain(why, control, isMine) {
    let live = null
    if (why === 'notLive' || why === 'off') {
      const askedAt = now()
      try {
        const { state, stateAge } = await api('/api/tv')
        live = readTvNow(state, stateAge ?? 0, now() - askedAt)
      } catch {} // Then the refusal alone has to do.
      if (!isMine()) return
    }
    const { on } = live?.state.reading ?? {}
    if (why === 'off') {
      const turnOn = awake() && on === 'off' && live.state.keys.includes('powerOn')
      return say((turnOn ? 'The TV is off.' : tvRefusedText('off')) + NOT_SENT, turnOn && { action: { label: 'Turn on', onClick: () => void power.press('powerOn') } })
    }
    if (why === 'notLive' && live && !['off', 'otherInput', 'unreachable', 'needsPairing'].includes(on)) {
      const back = awake() && live.state.actions.includes('return')
      const what = on === 'hafaTV' && live.state.game !== 'on' ? tvRefusedText('notShowing') : tvOnNowText(live)
      return say(what + NOT_SENT + (back ? '' : ' ' + tvRefusedText('notLive')), back && { action: { label: 'Back to photos', onClick: () => goBack(control) } })
    }
    say((tvRefusedText(why) || 'The TV didn’t take it.') + (why.startsWith('photo') ? '' : NOT_SENT), { tone: 'bad' })
  }

  const power = tvPower({
    send: key => sendOnce('/api/tv/key', { key }), onAccessLost, onSent() {},
    say: (text, tone) => { if (!stopped) say(text, { tone: tone === 'error' ? 'bad' : 'info' }) }
  })

  // The same steps and the same question as on Home. It reads the TV only until that's done.
  function goBack(control) {
    if (stopped || help || !may()) return
    const guard = createButtonGuard()
    let started = false
    let told = ''
    const tell = (text, options) => {
      if (told !== text) say(text, options)
      told = text
    }
    const tv = tvNow({
      path, node, box, api, guard, viewer, awake, closeModal, onAccessLost, mayAsk: may,
      openModal: (opener, content, options) => openModal(opener, content, { ...options, needs: 'tv' }),
      onChange: () => queueMicrotask(step) // It opens its question right after it said that something changed.
    })
    const mine = help = { tv, end() {
      tv.stop()
      guard.stop()
      help = null
    } }
    tell('Checking the TV…', { stays: true })
    function step() {
      if (help !== mine || !tv.loaded) return
      if (!started) {
        started = true
        if (tv.canAct() && tv.live().state.actions.includes('return')) return void tv.start('return', control)
        mine.end()
        return tell(tv.onNow())
      }
      if (tv.asks) return tell('')
      const { text, tone } = tv.said ?? {}
      if (tv.isActing()) return text && tell(text, { stays: true })
      mine.end()
      tell(text === 'Hafa TV is on.' && photo() ? text + ' Now you can show the photo.' : text ?? '', { tone: tone === 'error' ? 'bad' : 'info' })
    }
  }

  return {
    // The button for this photo, or nothing when it can't go on the TV.
    action(item) {
      if (!offered(item)) return null
      const at = phase(item.id)
      return {
        key: 'show-now', icon: 'tv', text: SHOW_WORDS[at], room: SHOW_WORDS.sending, busy: at === 'sending', lit: at === 'on',
        onTap: send
      }
    },
    // Another photo, another tab, the screen is on again, other rights: look again, or stop.
    sync() {
      if (stopped) return
      if (!may()) {
        clearTimeout(timer)
        timer = show = null
        if (help && !help.tv.asks) { // The question closes by itself, because it's about this right.
          help.end()
          say('')
        }
        return
      }
      const open = photo()
      if (show && open?.id === show.photo && !offered(open)) show = null // Hidden or deleted: it leaves the TV as well.
      if (!timer) follow(show && !isFresh(show) && show.state === 'on' ? 0 : undefined)
      else if (!wanted()) follow()
    },
    // True while the address is the question's, and not a photo's.
    onHashChange() {
      help?.tv.onHashChange()
      return location.hash === TV_CONFIRM_HASH
    },
    onHide() {
      help?.end()
      say('') // Its button is about a photo nobody looks at any more.
      clearTimeout(timer)
      timer = null
    },
    stop() {
      help?.end()
      power.stop()
      stopped = true
      clearTimeout(timer)
      clearTimeout(staleTimer)
    }
  }
}

function showErrorText(error) {
  if (error.status === undefined) return 'No answer from Hafa TV. Look at the TV before you try again.'
  if (error.message === 'slow-down') return error.status === 503 ? tvRefusedText('busy') : 'Wait a minute and try again.'
  if (error.message === 'tv-unavailable') return 'The TV service isn’t answering.' + NOT_SENT
  if (error.status === 404) return 'This photo is no longer available.'
  return 'Couldn’t send it. Try again.'
}
