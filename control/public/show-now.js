import { TV_CONFIRM_HASH, forgetTvQuestion, readTvNow, tvRefusedText } from './tv-shared.js'
import { createButtonGuard } from './tap-guard.js'
import { photoImagePath, photoOrigin, photoState } from './photo-changes.js'
import { photoViewer } from './photo-viewer.js'
import { can, familyTv } from './rights.js'
import { tvPower } from './remote.js'
import { TV_APPS, tvNow, tvOnNowText } from './tv-now.js'

const SHOW_SOON_MS = 1_000 // How often to look while the photo is on its way,
const SHOW_CALM_MS = 3_000 // and while it's on.
const SHOW_FRESH_MS = 8_000 // How long an "it's on" counts. Without a new one, nobody knows any more.
const SHOW_MISSED_MS = 15_000 // The server knows by then whether the TV took it.
const SHOW_GIVE_UP_MS = 25_000
const SHOW_FORGET_MS = 90_000 // By then it's over, whatever anybody heard.

const SHOW_WORDS = { ready: 'Show on TV', sending: 'Sending to the TV…', on: 'On the TV now' }
const NOT_SENT = ' The photo wasn’t sent.'
const SWITCHING_MS = 40_000 // From Switch until the photos play. Later nobody expects the photo any more.
const PLAYS_FRESH_MS = 15_000 // How new the TV's report about its photos must be. The server asks the same.
const WENT_BACK = ['opened', 'alreadyLive', 'throughHome'] // How going back to the photos ends well.

// One photo over the whole screen with "Show on TV" on it, for the library, an album and Just played. It's the viewer of
// photo-viewer.js, with the button first in the row and the TV followed for as long as the photo is open.
//   path              the page it's on, for the address of the question about the TV
//   actions(photo, showable)  the other buttons. `showable`: the button is there, so on a phone Turn is in More.
//   isOnTV(photo)     what the list says, or no when nobody knows
//   about(photo)      other words for the top, for a page that says something else there: { state, details }. While it's on
//                     the TV that's still what it says.
//   tv                what showNow() needs from the page
export function photoViewerWithTv({ node, path, find, actions, isOnTV, tv, onClose, about = () => ({}), ...options }) {
  const viewing = photoViewer({
    ...options, node, find, onMove: () => theTV.sync(), borrowed: () => location.hash === TV_CONFIRM_HASH,
    onClose(id) {
      theTV.sync()
      onClose(id)
    },
    picture: (photo, size) => photo.fileMissing ? null : photoImagePath(photo, size),
    words(photo) {
      const onTV = isOnTV(photo) || theTV.isOn(photo) // The list may come a little later.
      const other = about(photo)
      const state = !onTV && other.state || photoState({ ...photo, onTV })
      const details = other.details ?? photoOrigin(photo)
      return { state, details, label: ['Photo', details, state].filter(Boolean).join('. ') }
    },
    actions(photo) {
      const show = theTV.action(photo)
      return [...(show ? [show] : []), ...actions(photo, Boolean(show))]
    }
  })
  const theTV = showNow({
    ...tv, node, path, photo: () => find(viewing.current()), onChange: viewing.update, hear: viewing.tell
  })
  // An address of a question that nobody asks any more, such as after somebody leaves.
  const forget = () => { if (location.pathname === path) forgetTvQuestion(path) }
  return {
    ...viewing,
    showable: photo => Boolean(theTV.action(photo)),
    // The list, the rights or the time changed.
    update() {
      viewing.update()
      theTV.sync()
    },
    // True while the address is the question's. The photo and the page under it stay as they are. Forward leads to one
    // that was closed, too: back to where it was asked.
    onHashChange() {
      theTV.onHashChange()
      if (location.hash !== TV_CONFIRM_HASH) return false
      if (!theTV.asks()) history.back()
      return true
    },
    onShow: forget,
    onVisibilityChange() {
      theTV.sync()
      viewing.update()
    },
    onHide() {
      viewing.hide()
      theTV.onHide()
      forget()
    },
    stop() {
      viewing.hide()
      theTV.stop()
      forget()
    }
  }
}

// "Show on TV" on the open photo: send it, follow it until it's over, and help when the TV shows something else. The
// server decides. Here "On the TV now" is only said after it said so for this request, and only while that's fresh.
//   photo()     the photo somebody looks at, or nothing
//   onChange()  the button may read differently now
//   hear(text)  for a screen reader, because the button says it to everybody else
export function showNow({
  viewer, node, box, api, sendOnce, awake, openModal, closeModal, onAccessLost, toast, photo, onChange, hear, path
}) {
  let stopped = false
  // The last one asked for here: { photo, state: 'sending' | 'sent' | 'on', request, at, heard, away, unsure, listed }.
  // `away` while nobody looks at it, `unsure` from then until the next answer, `listed` when the list said it's on.
  let show = null
  let line = Promise.resolve() // One at a time, so an answer that got lost never puts an earlier photo over a later one.
  let looking = null // The look that's on its way. One from before somebody was away doesn't count.
  let timer = null
  let staleTimer = null
  // The TV is going back to the photos for one photo in this viewer: { id, tv, waits, away, inTime, end }. First its question, then the
  // switch, then the wait until the photos play. It ends when somebody closes that photo or looks at another one.
  let help = null
  let onOtherTab = false // What's said about a photo isn't for there.
  let note = null
  forgetTvQuestion(path)

  const now = () => performance.now()
  const may = () => can(viewer, familyTv)
  const offered = item => may() && item.state === 'shown' && !item.fileMissing
  const isFresh = mine => now() - mine.heard < SHOW_FRESH_MS

  function phase(id) {
    if (help?.id === id && !help.tv.asks) return 'sending' // The TV is being looked at or switched for it.
    if (show?.photo !== id) return 'ready'
    if (show.state === 'on') return isFresh(show) ? 'on' : 'ready'
    return show.state === 'sent' && show.unsure && now() - show.at > SHOW_MISSED_MS ? 'ready' : 'sending'
  }

  function say(text, options = {}) {
    note?.close()
    note = text && !onOtherTab ? toast({ text, ...options }) : null
  }

  function forget() {
    show = null
    onChange()
  }

  // --- Sending ---

  // `switched`: the TV was just switched for this photo, so there's no second question about that.
  function send(item, control, switched = false) {
    if (stopped || !offered(item) || phase(item.id) !== 'ready') return
    const mine = { photo: item.id, state: 'sending', request: null, at: now(), heard: -Infinity, switched }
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
        await explain(refused, control, isMine, mine)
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

  const inSight = () => Boolean(!stopped && show && awake() && photo()?.id === show.photo)
  const wanted = () => inSight() && ['sent', 'on'].includes(show.state)

  // What was heard until now no longer counts. The next answer says how it is.
  function doubt() {
    clearTimeout(timer)
    timer = looking = null
    show.unsure = true
    show.heard = -Infinity
  }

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
    const look = looking = {}
    try {
      const { show: live } = await api('/api/tv/showing')
      if (looking === look && !stopped && show === mine) heard(mine, live, askedAt)
    } catch (error) {
      if (looking !== look || stopped || show !== mine) return
      if (error.message === 'access-denied') return void await onAccessLost()
      const waited = now() - mine.at
      if (mine.state === 'sent' && waited > SHOW_GIVE_UP_MS) {
        forget()
        say('No answer from Hafa TV. Look at the TV before you try again.', { tone: 'bad' })
      } else if (waited > SHOW_FORGET_MS) forget()
    } finally {
      if (looking === look) {
        looking = null
        follow()
      }
    }
  }

  function heard(mine, live, askedAt) {
    const was = mine.state
    const ours = live?.photo === mine.photo // Somebody may have asked for the same one again.
    if (ours && (live.state === 'sent' || live.state === 'on')) {
      if (live.state === 'sent' && was === 'on' && live.request === mine.request) return // An older answer.
      Object.assign(mine, { state: live.state, request: live.request, heard: askedAt, unsure: false })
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

  // Says what's on, and what somebody can do about it here. When it's an app or a game, it asks once whether to switch, and
  // then the photo goes by itself.
  async function explain(why, control, isMine, mine) {
    let live = null
    if (why === 'notLive' || why === 'off') {
      const askedAt = now()
      try {
        const { state, stateAge } = await api('/api/tv')
        live = readTvNow(state, stateAge ?? 0, now() - askedAt)
      } catch (error) { // Then the refusal alone has to do.
        if (error.message === 'access-denied') await onAccessLost()
      }
      if (!isMine() || photo()?.id !== mine.photo) return // Nothing is said over the library or another photo.
    }
    const { on } = live?.state.reading ?? {}
    if (why === 'off') {
      const turnOn = awake() && on === 'off' && live.state.keys.includes('powerOn')
      return say((turnOn ? 'The TV is off.' : tvRefusedText('off')) + NOT_SENT, turnOn && { action: { label: 'Turn on', onClick: () => void power.press('powerOn') } })
    }
    if (why === 'notLive' && live && !['off', 'otherInput', 'unreachable', 'needsPairing'].includes(on)) {
      const back = awake() && live.state.actions.includes('return')
      if (back && !mine.switched && photo()?.id === mine.photo) return switchFor(mine.photo, control)
      return say(insteadText(live) + NOT_SENT + (back ? '' : ' ' + tvRefusedText('notLive')))
    }
    say((tvRefusedText(why) || 'The TV didn’t take it.') + (why.startsWith('photo') ? '' : NOT_SENT), { tone: 'bad' })
  }

  const power = tvPower({
    send: key => sendOnce('/api/tv/key', { key }), onAccessLost, onSent() {},
    say: (text, tone) => { if (!stopped) say(text, { tone: tone === 'error' ? 'bad' : 'info' }) }
  })

  const insteadText = live => live.state.reading.on === 'hafaTV' && live.state.game !== 'on' ? tvRefusedText('notShowing') : tvOnNowText(live)

  // The same steps as on Home, with a question that's about this photo too. It reads the TV only until that's done.
  function switchFor(id, control) {
    if (stopped || help || !may()) return
    const guard = createButtonGuard()
    let started = false
    let asked = false
    let told = ''
    let began, beganAt
    const startClock = () => { [began, beganAt] = [now(), Date.now()] }
    startClock()
    const tell = (text, options) => {
      if (told !== text) say(text, options)
      told = text
    }
    const tv = tvNow({
      path, node, box, api, guard, viewer, awake, closeModal, onAccessLost, mayAsk: may, questionTitle: 'Switch the TV and show this photo?',
      openModal: (opener, content, options) => openModal(opener, content, { ...options, needs: familyTv }),
      onChange: () => queueMicrotask(step) // It opens its question right after it said that something changed.
    })
    const mine = help = {
      id, tv, waits: false, away: false,
      // A phone may stop its own clock while it's locked.
      timeLeft: () => SWITCHING_MS - Math.max(now() - began, Date.now() - beganAt),
      end() {
        tv.stop()
        guard.stop()
        help = null
        onChange()
      }
    }
    tell('Checking the TV…', { stays: true })
    function step() {
      if (help !== mine || mine.waits || !tv.loaded) return
      if (!started) {
        started = true
        if (tv.canAct() && tv.live().state.actions.includes('return')) return void tv.start('return', control)
        mine.end()
        return tell(tv.onNow())
      }
      if (tv.asks) {
        if (!asked) onChange()
        asked = true
        return tell('')
      }
      const { text, tone } = tv.said ?? {}
      if (tv.isActing()) {
        if (asked) startClock() // Somebody tapped Switch.
        asked = false
        onChange()
        return text && tell(text, { stays: true })
      }
      if (WENT_BACK.includes(tv.ended?.outcome)) {
        tell('')
        return void waitForPhotos(mine, control)
      }
      mine.end()
      tell(text ?? '', { tone: tone === 'error' ? 'bad' : 'info' })
    }
  }

  // Reads what the TV does until its photos play, and then sends the photo, once: only a few actions a minute count for the
  // TV. Whatever anybody else started or sent since Switch stays on.
  async function waitForPhotos(mine, control) {
    const { id: ticket, at: switched } = mine.tv.ended
    const began = now()
    mine.waits = true
    mine.tv.stop()
    onChange()
    let live = null
    let unheard = false
    let looked = false
    let asking = Infinity // Since when it waits for an answer.
    const over = text => {
      mine.end()
      say(text + NOT_SENT)
    }
    const giveUp = () => {
      if (help !== mine) return
      if (now() - asking > SHOW_SOON_MS) unheard = true
      over(mine.away || !looked ? 'That took too long.' : unheard ? 'No answer from Hafa TV.'
        : live ? insteadText(live) : 'The TV controls aren’t working right now.')
    }
    setTimeout(giveUp, Math.max(0, mine.timeLeft())) // Also while no answer comes.
    while (mine.timeLeft() > 0) {
      if (awake()) {
        looked = true
        // An answer's ages count from when it was made. That's never before it was asked for, however long it took.
        const askedAt = asking = now()
        try {
          const { age, showing, tv } = await api('/api/now')
          if (help !== mine) return
          unheard = false
          live = readTvNow(tv?.state, tv?.stateAge ?? 0, now() - askedAt)
          const instead = live && startedInstead(live, ticket, age => askedAt - age > switched, began)
          if (instead) return over(instead)
          if (showing && live && !live.state.busy && age !== null && now() - askedAt + age < PLAYS_FRESH_MS && askedAt - age > switched) {
            const lookedAt = asking = now()
            const { show: last } = await api('/api/tv/showing')
            if (help !== mine) return
            if (mine.timeLeft() <= 0) break
            if (last && last.photo !== mine.id && lookedAt - last.age > switched) return over('Somebody just sent another photo to the TV.')
            const item = photo()
            mine.end()
            return item?.id === mine.id ? send(item, control, true) : undefined
          }
        } catch (error) {
          if (help !== mine) return
          if (error.message === 'access-denied') {
            mine.end()
            return void await onAccessLost()
          }
          live = null
          unheard = error.status === undefined
        } finally { asking = Infinity }
      }
      await new Promise(resolve => setTimeout(resolve, SHOW_SOON_MS))
      if (help !== mine) return
    }
    giveUp()
  }

  // What somebody put on the TV after it went back to the photos, in words, or ''. `began` is when it was known to be back:
  // what was read before that may still be the app from before.
  function startedInstead(live, ticket, isSince, began) {
    const { reading, game, last } = live.state
    const isNew = live.readingAge !== null && now() - live.readingAge > began
    if (isNew && (game === 'on' || ['app', 'game', 'off', 'otherInput'].includes(reading.on))) return tvOnNowText(live)
    const started = last && last.id !== ticket && isSince(last.age) && (last.what === 'game' || TV_APPS.includes(last.what)) &&
      ['working', 'opened', 'unconfirmed'].includes(last.outcome)
    return started ? 'Somebody just opened ' + (last.what === 'game' ? 'the games' : last.what) + ' on the TV.' : ''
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
    isOn: item => phase(item.id) === 'on',
    // Another photo, another tab, the screen is on again, other rights: look again, or stop.
    sync() {
      if (stopped) return
      const open = photo()
      if (help && !awake()) help.away = true
      // An open question has the page for itself. It closes when it's answered, or with the right to the TV.
      if (help && !help.tv.asks && (open?.id !== help.id || !offered(open))) {
        help.end()
        say('')
      }
      if (!may()) {
        clearTimeout(timer)
        timer = looking = show = null
        return
      }
      if (awake()) onOtherTab = false
      if (show && open?.id === show.photo && !offered(open)) show = null // Hidden or deleted: it leaves the TV as well.
      if (!show) return follow()
      if (!inSight()) {
        show.away = true
        return doubt()
      }
      const listed = Boolean(open.onTV)
      const left = show.state === 'on' && show.listed && !listed // The list knows before the next look.
      show.listed = listed
      if (left) {
        doubt()
        onChange()
      }
      if (show.away || left) {
        show.away = false
        return follow(0)
      }
      if (!timer) follow(!isFresh(show) && show.state === 'on' ? 0 : undefined)
    },
    asks: () => Boolean(help?.tv.asks),
    onHashChange() { help?.tv.onHashChange() },
    onHide() {
      help?.end()
      say('') // Its button is about a photo nobody looks at any more.
      onOtherTab = true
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
  if (error.message === 'tv-unavailable') return 'The TV controls aren’t working right now.' + NOT_SENT
  if (error.status === 404) return 'This photo is no longer available.'
  return 'Couldn’t send it. Try again.'
}
