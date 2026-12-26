import {
  TV_CONFIRM_HASH, TV_MAYBE_SENT_TEXT, TV_NOT_SENT_TEXT, TV_PAUSE_OVER_TEXT, TV_READING_MAX_AGE_MS, forgetTvQuestion, openTvQuestion,
  readTvNow, setAriaDisabled, setTextIfChanged, tvAskErrorText, tvBlockedText, tvOutcomeText, tvPauseOverText, tvRefusedText
} from '/tv-shared.js'
import { CANT_SEE_TV } from './live.js'
import { can, familyTv } from './rights.js'

// What TV and Settings know about the TV and do with it: read it, open an app, go back to the photos, and pause Hafa TV
// coming back by itself. What it says about that is kept here too. The screens only draw it.

const TV_UNCONFIRMED_MS = 60 * 60 * 1000 // How long an unconfirmed switch is worth telling.
const TV_MESSAGE_TTL_MS = 8_000
const TV_BUSY_READ_MS = 4_000
const TV_PAUSE_COOLDOWN_MS = 1_000

export const TV_APPS = ['YouTube', 'Disney+', 'Netflix', 'Hulu', 'Spotify', 'Peacock', 'Paramount+', 'Starz']
const PAUSE_OPTIONS = [
  [15, '15 min'],
  [60, '1 hour'],
  [120, '2 hours'],
  [240, '4 hours']
]

const TV_UNAVAILABLE_TEXT = 'The TV controls aren’t working right now. Photos and messages still work.'
export const TV_NO_ACTIONS_TEXT = 'No TV actions are ready yet. Use the TV remote.'

// What's on the TV, in one line. With the remote on this page nobody has to look for the TV's own.
export function tvOnNowText(live, keys = []) {
  const blocked = tvBlockedText(live)
  if (blocked === tvRefusedText('off') && keys.includes('powerOn')) return 'The TV is off.'
  if (blocked === tvRefusedText('otherInput') && (keys.includes('input') || keys.includes('home'))) return 'The TV is on another input.'
  if (blocked) return blocked
  const { reading, game } = live.state
  if (reading.on === 'game' || game === 'on') return 'A game is on.'
  if (reading.on === 'hafaTV') return 'Hafa TV is on.'
  if (reading.on === 'app' && reading.app) return reading.app + ' is on.'
  if (reading.on === 'web') return "Hafa TV or Jellyfin is on. The TV can't say which."
  if (reading.on === 'vizioHome') return 'The TV is in its own menu.'
  return "The TV is on. We can't tell what's showing."
}

function tvRefusalText(why, what, state) {
  const shared = tvRefusedText(why)
  if (shared) return shared
  if (why === 'alreadyOpen') return what === 'return' ? 'Hafa TV is on.' : what === 'game' ? 'A game is already on the TV.' : what + ' is on already.'
  if (why === 'notListed') return state?.actions?.length ? "That action isn't ready yet. Use the TV remote." : TV_NO_ACTIONS_TEXT
  return TV_NOT_SENT_TEXT
}

function tvWorkingText(what) {
  if (what === 'return') return 'Going back to the photos…'
  if (what === 'game') return 'Opening games on the TV…'
  return 'Opening ' + what + '…'
}

function tvResultText(result) {
  let text = tvOutcomeText(result.outcome)
  if (result.outcome === 'working') {
    text = tvWorkingText(result.what ?? 'return')
  } else if (result.outcome === 'opened') {
    text = result.what === 'return'
      ? 'Hafa TV is on.'
      : result.what === 'game'
        ? 'The game is on the TV.'
        : result.what + ' is open.'
  } else if (result.outcome === 'throughHome') {
    text = 'Going through Vizio Home. Hafa TV opens next.'
  }
  return text + tvPauseOverText(result)
}

function tvResultTone(outcome) {
  if (outcome === 'opened' || outcome === 'alreadyLive' || outcome === 'throughHome' || outcome === 'working') {
    return 'status'
  }
  return 'error'
}

export function tvPauseText(leftMs) {
  const minutes = Math.max(1, Math.ceil(leftMs / 60_000))
  return minutes === 1
    ? "Hafa TV won't come back by itself for 1 minute."
    : "Hafa TV won't come back by itself for " + minutes + ' minutes.'
}

function tvRefusalClaim(why, what) {
  if (why === 'busy') return { kind: 'busy' }
  if (why === 'off' || why === 'otherInput' || why === 'unreachable' || why === 'needsPairing') {
    return { kind: 'tv-on', on: why }
  }
  if (why === 'alreadyOpen') {
    return what === 'return' ? { kind: 'hafa-live' } : { kind: 'app-open', app: what }
  }
  if (why === 'notListed') return { kind: 'not-listed', what }
  return { kind: 'transient' }
}

function tvResultClaim(result) {
  if (result.outcome === 'working') return { kind: 'progress' }
  if (result.outcome === 'unconfirmed') return { kind: 'unconfirmed', resultId: result.id }
  if (result.outcome === 'opened') {
    return result.what === 'return'
      ? { kind: 'hafa-live' }
      : result.what === 'game'
        ? { kind: 'game-on' }
        : { kind: 'app-open', app: result.what }
  }
  if (result.outcome === 'alreadyLive') return { kind: 'hafa-live' }
  if (result.outcome === 'throughHome') return { kind: 'through-home' }
  if (result.outcome === 'busy') return { kind: 'busy' }
  return { kind: 'transient' }
}

function isTvClaimContradicted(claim, { live, state, readingAge, serverReachable }) {
  if (!claim || claim.kind === 'progress' || claim.kind === 'transient') return false
  if (claim.kind === 'server-down') return Boolean(serverReachable)
  if (claim.kind === 'tv-unavailable') return Boolean(live)
  if (claim.kind === 'unconfirmed') {
    if (!live || !state) return false
    const last = state.last
    if (!last || last.id !== claim.resultId || last.outcome !== 'unconfirmed') return true
    return last.age >= TV_UNCONFIRMED_MS
  }
  if (!live || !state) return true
  const reading = state.reading
  const readingFresh = readingAge !== null && readingAge <= TV_READING_MAX_AGE_MS
  if (claim.kind === 'hafa-live') {
    return readingFresh && (reading.on !== 'hafaTV' || !state.live)
  }
  if (claim.kind === 'app-open') {
    return readingFresh && (reading.on !== 'app' || reading.app !== claim.app)
  }
  if (claim.kind === 'game-on') {
    return readingFresh && reading.on !== 'game' && state.game !== 'on'
  }
  if (claim.kind === 'through-home') {
    return readingFresh && !state.busy && reading.on !== 'vizioHome' && reading.on !== 'unknown' && reading.on !== 'web'
  }
  if (claim.kind === 'tv-on') {
    if (claim.on === 'unreachable' || claim.on === 'needsPairing') return reading.on !== claim.on
    return readingFresh && reading.on !== claim.on
  }
  if (claim.kind === 'busy') {
    return !state.busy
  }
  if (claim.kind === 'not-listed') {
    return state.actions.includes(claim.what)
  }
  return false
}

// `onChange` is called whenever there may be something new to draw, `mayAsk()` says whether this person may know about the
// TV, `pollMs(isActing)` how soon to look again, and `hasAddress()` whether the address is this screen's, for its question.
export function tvNow({
  path, node, box, api, guard, viewer, awake, openModal, closeModal, onAccessLost, onChange, mayAsk = () => true, pollMs = () => 1_000, questionTitle, hasAddress = () => true
}) {
  // Discard any stale #confirm fragment from a reload or Back navigation.
  if (hasAddress()) forgetTvQuestion(path)
  let active = true
  const tv = {
    loaded: false,
    available: false,
    everHadActions: false,
    serverDown: false,
    noAnswer: '',
    state: null,
    stateAge: 0,
    fetchedAt: performance.now(),
    heard: -Infinity, // When the last look that got an answer, or none, began.
    refreshing: false,
    sequence: 0,
    timer: null,
    epoch: 0,
    asking: false,
    sending: false,
    reconciling: false,
    busyPause: false,
    pauseCooldownUntil: 0,
    pauseCooldownTimer: null,
    question: null,
    tracked: null,
    ended: null, // How the last action from here ended: { id, outcome, at }, with when it was sent.
    message: null,
    pauseMessage: null,
    messageTimer: null,
    lastSelfMessageAt: -Infinity,
    supersededUnconfirmedId: null,
    eventSeq: 0,
    stateSeq: 0,
    serverAnswerSeq: 0
  }

  function clearPauseCooldownTimer() {
    clearTimeout(tv.pauseCooldownTimer)
    tv.pauseCooldownTimer = null
  }

  function isPauseButtonsDisabled(now = performance.now()) {
    return tv.busyPause || tv.pauseCooldownUntil > now
  }

  function startPauseCooldown() {
    clearPauseCooldownTimer()
    tv.pauseCooldownUntil = performance.now() + TV_PAUSE_COOLDOWN_MS
    if (!active) return
    const arm = delayMs => {
      tv.pauseCooldownTimer = setTimeout(() => {
        tv.pauseCooldownTimer = null
        if (!active) return
        const remaining = tv.pauseCooldownUntil - performance.now()
        if (remaining > 0) {
          arm(Math.ceil(remaining))
          return
        }
        changed()
      }, delayMs)
    }
    arm(TV_PAUSE_COOLDOWN_MS)
  }

  function clearMessageTimer() {
    clearTimeout(tv.messageTimer)
    tv.messageTimer = null
  }

  function scheduleMessageTimer() {
    clearMessageTimer()
    if (!active) return
    const now = performance.now()
    let nextDelay = Infinity
    for (const msg of [tv.message, tv.pauseMessage]) {
      if (!msg || msg.inProgress) continue
      if (msg.claim?.kind === 'unconfirmed') {
        const left = TV_UNCONFIRMED_MS - (msg.originAgeMs + Math.max(0, now - msg.at))
        nextDelay = Math.min(nextDelay, Math.max(0, left))
      } else {
        const left = TV_MESSAGE_TTL_MS - Math.max(0, now - msg.at)
        nextDelay = Math.min(nextDelay, Math.max(0, left))
      }
    }
    if (Number.isFinite(nextDelay)) {
      tv.messageTimer = setTimeout(() => {
        tv.messageTimer = null
        if (!active) return
        pruneTvMessages()
        changed()
      }, Math.ceil(nextDelay))
    }
  }

  function setSelfMessage({ text, tone = 'error', claim = { kind: 'transient' }, inProgress = false, resultId = null, originAgeMs = 0, stateSeq }) {
    const now = performance.now()
    const currentLast = tv.state?.last
    if (currentLast && currentLast.outcome === 'unconfirmed' && currentLast.id !== resultId) {
      tv.supersededUnconfirmedId = currentLast.id
    }
    tv.lastSelfMessageAt = now
    tv.message = {
      owner: 'self',
      at: now,
      seq: stateSeq ?? ++tv.eventSeq,
      text,
      tone,
      claim,
      inProgress,
      resultId,
      originAgeMs
    }
    scheduleMessageTimer()
  }

  function clearTvMessage() {
    tv.message = null
    scheduleMessageTimer()
  }

  function setPauseMessage(text, claim = { kind: 'transient' }) {
    if (!text) {
      tv.pauseMessage = null
    } else {
      const now = performance.now()
      tv.pauseMessage = {
        owner: 'self',
        at: now,
        seq: ++tv.eventSeq,
        text,
        tone: 'error',
        claim,
        inProgress: false,
        resultId: null,
        originAgeMs: 0
      }
    }
    scheduleMessageTimer()
  }

  function maybeAdoptOtherUnconfirmed(last, sentAt, pollSeq) {
    if (!last || last.outcome !== 'unconfirmed') return
    const now = performance.now()
    const elapsed = Math.max(0, Math.round(now - sentAt))
    const totalAge = last.age + elapsed
    if (totalAge >= TV_UNCONFIRMED_MS) return
    if (last.id === tv.supersededUnconfirmedId) return
    const cur = tv.message
    if (cur?.owner === 'self') {
      if (cur.inProgress) return
      if (cur.resultId === last.id) return
      const lastOriginAt = now - totalAge
      if (lastOriginAt < tv.lastSelfMessageAt) return
    }
    if (cur?.owner === 'other' && cur.resultId === last.id) {
      cur.originAgeMs = totalAge
      cur.at = now
      cur.seq = pollSeq
      scheduleMessageTimer()
      return
    }
    tv.message = {
      owner: 'other',
      at: now,
      seq: pollSeq,
      text: tvResultText(last),
      tone: 'error',
      claim: { kind: 'unconfirmed', resultId: last.id },
      inProgress: false,
      resultId: last.id,
      originAgeMs: totalAge
    }
    scheduleMessageTimer()
  }

  function shouldExpireMessage(msg, now, live) {
    if (!msg || msg.inProgress) return false
    const msgSeq = msg.seq ?? 0
    if (msg.claim?.kind === 'unconfirmed') {
      if (msg.originAgeMs + Math.max(0, now - msg.at) >= TV_UNCONFIRMED_MS) return true
      if (live && tv.stateSeq >= msgSeq) {
        return isTvClaimContradicted(msg.claim, {
          live: Boolean(live),
          state: live.state,
          readingAge: live.readingAge,
          serverReachable: tv.serverAnswerSeq >= msgSeq
        })
      }
      return false
    }
    if (now - msg.at >= TV_MESSAGE_TTL_MS) return true
    // The TV is often free again by the next read. Leave time to read why the tap did nothing.
    if (msg.claim?.kind === 'busy' && now - msg.at < TV_BUSY_READ_MS) return false
    if (msg.claim?.kind === 'server-down' && tv.serverAnswerSeq >= msgSeq) return true
    if (tv.stateSeq >= msgSeq) {
      return isTvClaimContradicted(msg.claim, {
        live: Boolean(live),
        state: live?.state ?? null,
        readingAge: live?.readingAge ?? null,
        serverReachable: tv.serverAnswerSeq >= msgSeq
      })
    }
    return false
  }

  function pruneTvMessages(now = performance.now()) {
    const live = currentTvView()
    if (shouldExpireMessage(tv.message, now, live)) {
      tv.message = null
    }
    if (shouldExpireMessage(tv.pauseMessage, now, live)) {
      tv.pauseMessage = null
    }
    scheduleMessageTimer()
  }

  function invalidateTvPolls() {
    tv.sequence += 1
    tv.refreshing = false
  }

  function tvElapsed() {
    return Math.max(0, Math.round(performance.now() - tv.fetchedAt))
  }

  function currentTvView() {
    if (!tv.available || navigator.onLine === false) return null
    const live = readTvNow(tv.state, tv.stateAge, tvElapsed())
    return live && { ...live, pauseLeft: live.state.pause ? Math.max(0, live.state.pause.left - tvElapsed()) : 0 }
  }

  // Why there's nothing to say about the TV: nobody has heard yet, or not for a while (''), or it doesn't work.
  function whyUnknown() {
    if (!tv.loaded) return ''
    if (tv.serverDown) return tv.noAnswer || TV_UNAVAILABLE_TEXT // Without a connection it isn't the TV controls.
    return tv.available ? '' : TV_UNAVAILABLE_TEXT
  }

  function isTvActionBusy() {
    return tv.asking || tv.sending || tv.reconciling ||
      Boolean(tv.tracked && !tv.tracked.settled && tv.tracked.outcome === 'working')
  }

  function discardQuestion({ closeDialog = true, fromHistory = false } = {}) {
    const question = tv.question
    if (!question) return
    tv.question = null
    tv.epoch += 1
    question.close({ closeDialog, fromHistory })
    if (!closeDialog) guard.resetAll() // It closed by itself. What was behind it may be under a finger.
  }

  function openQuestion(ticket, opener, epoch, askSentAt = performance.now()) {
    discardQuestion()
    tv.question = openTvQuestion({
      ticket, askSentAt, opener, path: hasAddress() ? path : null, keyPrefix: 'tv-confirm', titleText: questionTitle, node, box, guard, openModal, closeModal,
      onSwitch() {
        const question = tv.question
        if (!active || !question) return
        tv.question = null
        question.close()
        guard.resetAll()
        void sendGo(ticket, epoch)
      },
      onCancel(options) {
        discardQuestion(options)
        changed()
      }
    })
    guard.resetAll()
  }

  function applyActionResult(result, { render = true, resultAgeMs = result.age ?? 0, stateSeq } = {}) {
    const text = tvResultText(result)
    const tone = tvResultTone(result.outcome)
    const claim = tvResultClaim(result)
    if (result.outcome === 'working') {
      if (!tv.tracked || tv.tracked.id !== result.id) {
        tv.tracked = {
          id: result.id,
          what: result.what,
          outcome: 'working',
          settled: false,
          lostReply: false,
          checkedGoOnce: true,
          sawInState: false,
          sawUnavailable: false,
          goSentAt: performance.now(),
          prevLastId: tv.state?.last?.id ?? null
        }
      } else {
        tv.tracked.outcome = 'working'
        tv.tracked.settled = false
      }
      setSelfMessage({ text, tone, claim, inProgress: true, resultId: result.id, stateSeq })
    } else {
      tv.tracked = {
        id: result.id,
        what: result.what,
        outcome: result.outcome,
        settled: true,
        lostReply: false,
        checkedGoOnce: true,
        sawInState: Boolean(tv.tracked?.sawInState),
        sawUnavailable: Boolean(tv.tracked?.sawUnavailable),
        goSentAt: tv.tracked?.goSentAt ?? performance.now(),
        prevLastId: tv.tracked?.prevLastId ?? (tv.state?.last?.id ?? null)
      }
      tv.ended = { id: result.id, outcome: result.outcome, at: tv.tracked.goSentAt }
      setSelfMessage({
        text,
        tone,
        claim,
        inProgress: false,
        resultId: result.id,
        originAgeMs: result.outcome === 'unconfirmed' ? resultAgeMs : 0,
        stateSeq
      })
    }
    if (render) changed()
  }

  async function sendGo(ticket, epoch) {
    if (!active || tv.epoch !== epoch) return
    const goSentAt = performance.now()
    invalidateTvPolls()
    tv.sending = true
    tv.reconciling = false
    tv.tracked = {
      id: ticket.id,
      what: ticket.what,
      outcome: 'working',
      settled: false,
      lostReply: false,
      checkedGoOnce: false,
      sawInState: false,
      sawUnavailable: false,
      goSentAt,
      prevLastId: tv.state?.last?.id ?? null
    }
    setSelfMessage({
      text: tvWorkingText(ticket.what),
      tone: 'status',
      claim: { kind: 'progress' },
      inProgress: true,
      resultId: ticket.id
    })
    changed()
    try {
      const reply = await api('/api/tv/go', { ticket: ticket.id })
      if (!active || tv.epoch !== epoch) return
      tv.sending = false
      tv.serverDown = false
      tv.serverAnswerSeq = ++tv.eventSeq
      invalidateTvPolls()
      applyActionResult(reply.result)
      void refreshTv('background')
    } catch (error) {
      if (!active || tv.epoch !== epoch) return
      tv.sending = false
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === 404 && error.message === 'invalid-ticket') {
        tv.serverDown = false
        tv.serverAnswerSeq = ++tv.eventSeq
        tv.tracked = null
        setSelfMessage({ text: 'That question is no longer open. Nothing was sent.', tone: 'error', claim: { kind: 'transient' } })
        changed()
        return
      }
      if (error.status === 429 && error.message === 'slow-down') {
        tv.serverDown = false
        tv.serverAnswerSeq = ++tv.eventSeq
        tv.tracked = null
        setSelfMessage({ text: 'Wait a minute and try again.', tone: 'error', claim: { kind: 'transient' } })
        changed()
        return
      }
      // Reply was lost or timed out after go started: never ask for a second ticket.
      if (tv.tracked && tv.tracked.id === ticket.id) {
        tv.tracked.lostReply = true
      }
      tv.reconciling = true
      setSelfMessage({
        text: 'Checking what happened…',
        tone: 'status',
        claim: { kind: 'progress' },
        inProgress: true,
        resultId: ticket.id
      })
      invalidateTvPolls()
      changed()
      void refreshTv('background')
    }
  }

  async function checkLostGoOnce(tracked, epoch) {
    if (!active || tv.epoch !== epoch || !tracked || tracked.checkedGoOnce) return
    tracked.checkedGoOnce = true
    invalidateTvPolls()
    try {
      const reply = await api('/api/tv/go', { ticket: tracked.id })
      if (!active || tv.epoch !== epoch) return
      tv.reconciling = false
      tv.serverDown = false
      tv.serverAnswerSeq = ++tv.eventSeq
      tracked.lostReply = false
      invalidateTvPolls()
      applyActionResult(reply.result)
      void refreshTv('background')
    } catch (error) {
      if (!active || tv.epoch !== epoch) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      tv.reconciling = false
      tracked.lostReply = false
      tracked.outcome = 'mayHaveSent'
      tracked.settled = true
      setSelfMessage({
        text: TV_MAYBE_SENT_TEXT,
        tone: 'error',
        claim: { kind: 'transient' },
        resultId: tracked.id
      })
      changed()
    }
  }

  async function startTvAction(what, opener) {
    if (!active || isTvActionBusy() || tv.question) return
    const live = currentTvView()
    if (!live || !live.state.actions.includes(what)) return
    const askSentAt = performance.now()
    const epoch = ++tv.epoch
    tv.asking = true
    tv.tracked = tv.ended = null
    setSelfMessage({ text: 'Checking the TV…', tone: 'status', claim: { kind: 'progress' }, inProgress: true })
    changed()
    try {
      const reply = what === 'return'
        ? await api('/api/tv/return', {})
        : await api('/api/tv/open', { app: what })
      if (!active || tv.epoch !== epoch) return
      tv.asking = false
      tv.serverDown = false
      tv.serverAnswerSeq = ++tv.eventSeq
      if ('refused' in reply) {
        if (reply.refused === 'alreadyOpen') tv.ended = { id: null, outcome: 'alreadyLive', at: askSentAt }
        setSelfMessage({
          text: tvRefusalText(reply.refused, what, tv.state),
          tone: reply.refused === 'alreadyOpen' ? 'status' : 'error', // That's what they wanted.
          claim: tvRefusalClaim(reply.refused, what)
        })
        invalidateTvPolls()
        changed()
        void refreshTv('background')
        return
      }
      const ticket = reply.ticket
      if (ticket.question) {
        clearTvMessage()
        changed()
        openQuestion(ticket, opener, epoch, askSentAt)
      } else {
        void sendGo(ticket, epoch)
      }
    } catch (error) {
      if (!active || tv.epoch !== epoch) return
      tv.asking = false
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status !== undefined) {
        tv.serverDown = false
        tv.serverAnswerSeq = ++tv.eventSeq
      } else {
        tv.serverDown = true
      }
      setSelfMessage({ text: tvAskErrorText(error), tone: 'error', claim: { kind: 'transient' } })
      changed()
    }
  }

  // Both say whether it's saved, or nothing when nothing was sent.
  async function requestPause(minutes) {
    if (!active || isPauseButtonsDisabled() || !can(viewer, 'tv')) return
    const sentAt = performance.now()
    invalidateTvPolls()
    tv.busyPause = true
    setPauseMessage('')
    changed()
    try {
      const reply = await api('/api/tv/pause', { minutes })
      if (!active) return
      tv.serverDown = false
      tv.serverAnswerSeq = ++tv.eventSeq
      invalidateTvPolls()
      if ('refused' in reply) {
        setPauseMessage("That didn’t save. Try again.", { kind: 'transient' })
      } else if (tv.state) {
        const pauseElapsed = Math.max(0, Math.round(performance.now() - sentAt))
        const left = Math.max(0, reply.pause.left - pauseElapsed)
        const stateElapsed = tvElapsed()
        tv.state = {
          ...tv.state,
          pause: left > 0 ? { left: left + stateElapsed } : null
        }
      }
      void refreshTv('background')
      return !('refused' in reply)
    } catch (error) {
      if (!active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status !== undefined) {
        tv.serverDown = false
        tv.serverAnswerSeq = ++tv.eventSeq
      } else {
        tv.serverDown = true
      }
      const text = error.status === undefined
        ? "Couldn't reach Hafa TV. Check the TV status, then try again."
        : error.message === 'slow-down'
          ? 'Wait a minute and try again.'
          : error.message === 'tv-unavailable'
            ? TV_UNAVAILABLE_TEXT
            : "That didn’t save. Try again."
      const claim = error.status === undefined
        ? { kind: 'server-down' }
        : error.message === 'tv-unavailable'
          ? { kind: 'tv-unavailable' }
          : { kind: 'transient' }
      setPauseMessage(text, claim)
      return false
    } finally {
      tv.busyPause = false
      if (active) {
        startPauseCooldown()
        changed()
      }
    }
  }

  async function requestResume() {
    if (!active || isPauseButtonsDisabled() || !can(viewer, 'tv')) return
    invalidateTvPolls()
    tv.busyPause = true
    setPauseMessage('')
    changed()
    try {
      const reply = await api('/api/tv/resume', {})
      if (!active) return
      tv.serverDown = false
      tv.serverAnswerSeq = ++tv.eventSeq
      invalidateTvPolls()
      if ('refused' in reply) {
        setPauseMessage("That didn’t save. Try again.", { kind: 'transient' })
      } else if (tv.state) {
        tv.state = { ...tv.state, pause: null }
      }
      void refreshTv('background')
      return !('refused' in reply)
    } catch (error) {
      if (!active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status !== undefined) {
        tv.serverDown = false
        tv.serverAnswerSeq = ++tv.eventSeq
      } else {
        tv.serverDown = true
      }
      const text = error.status === undefined
        ? "Couldn't reach Hafa TV. Check the TV status, then try again."
        : error.message === 'slow-down'
          ? 'Wait a minute and try again.'
          : error.message === 'tv-unavailable'
            ? TV_UNAVAILABLE_TEXT
            : "That didn’t save. Try again."
      const claim = error.status === undefined
        ? { kind: 'server-down' }
        : error.message === 'tv-unavailable'
          ? { kind: 'tv-unavailable' }
          : { kind: 'transient' }
      setPauseMessage(text, claim)
      return false
    } finally {
      tv.busyPause = false
      if (active) {
        startPauseCooldown()
        changed()
      }
    }
  }

  function reconcileTvState(data, sentAt = performance.now(), pollSeq = ++tv.eventSeq) {
    tv.loaded = true
    tv.serverDown = false
    tv.heard = sentAt
    tv.serverAnswerSeq = pollSeq
    tv.stateSeq = pollSeq
    if (data.available && data.state) {
      tv.available = true
      tv.state = data.state
      const reportedStateAge = typeof data.stateAge === 'number' ? data.stateAge : 0
      tv.stateAge = reportedStateAge
      tv.fetchedAt = sentAt

      const elapsed = Math.max(0, Math.round(performance.now() - sentAt))
      const stateOriginAt = sentAt - reportedStateAge
      const last = data.state.last
      const tracked = tv.tracked
      if (tracked && last && last.id === tracked.id) {
        tv.reconciling = false
        tracked.lostReply = false
        tracked.sawInState = true
        if (!tracked.settled) {
          applyActionResult(last, { render: false, resultAgeMs: last.age + elapsed, stateSeq: pollSeq })
        } else if (last.outcome === 'unconfirmed' && tv.message?.resultId === last.id) {
          tv.message.originAgeMs = last.age + elapsed
          tv.message.at = performance.now()
          tv.message.seq = pollSeq
        }
      } else if (tracked && tracked.lostReply && !data.state.busy) {
        void checkLostGoOnce(tracked, tv.epoch)
      } else if (tracked && !tracked.settled && tracked.outcome === 'working' &&
        !tv.sending && !tracked.lostReply && !data.state.busy &&
        (tracked.sawInState || tracked.sawUnavailable || stateOriginAt >= tracked.goSentAt)) {
        tracked.outcome = 'mayHaveSent'
        tracked.settled = true
        setSelfMessage({
          text: TV_MAYBE_SENT_TEXT,
          tone: 'error',
          claim: { kind: 'transient' },
          resultId: tracked.id
        })
      } else if (tracked && tracked.settled &&
        ((tracked.sawInState && (!last || last.id !== tracked.id)) ||
         (last && last.id !== tracked.id && last.id !== tracked.prevLastId))) {
        tv.tracked = null
        if (tv.message?.resultId === tracked.id && tv.message.claim?.kind === 'unconfirmed') {
          clearTvMessage()
        }
        maybeAdoptOtherUnconfirmed(last, sentAt, pollSeq)
      } else if (!tracked && !tv.asking && !tv.sending) {
        maybeAdoptOtherUnconfirmed(last, sentAt, pollSeq)
      }
    } else {
      tv.available = false
      tv.state = null
      tv.stateAge = 0
      tv.fetchedAt = sentAt
      if (tv.tracked && !tv.tracked.settled) {
        tv.tracked.sawUnavailable = true
      }
    }
    pruneTvMessages()
    changed()
  }

  // Puts what's known in order, and lets the screen draw it.
  function changed() {
    if (!active) return
    tv.question?.checkExpiry()
    pruneTvMessages()
    const live = currentTvView()
    if (tv.loaded && !live) {
      if (tv.tracked && !tv.tracked.settled) tv.tracked.sawUnavailable = true
      if (tv.message?.inProgress && !tv.asking) tv.message.text = 'Checking what happened…'
    }
    if (live?.state.actions.some(what => what === 'return' || TV_APPS.includes(what))) tv.everHadActions = true
    onChange()
    guard.syncAll()
  }

  async function refreshTv(mode = 'background') {
    if (!active || !mayAsk() || (mode === 'background' && tv.refreshing)) return
    const sequence = ++tv.sequence
    const pollSeq = ++tv.eventSeq
    const sentAt = performance.now()
    const current = () => active && tv.sequence === sequence
    tv.refreshing = true
    try {
      const data = await api('/api/tv')
      if (!current()) return
      reconcileTvState(data, sentAt, pollSeq)
    } catch (error) {
      if (!current()) return
      if (error.message === 'access-denied') {
        await onAccessLost()
      } else {
        tv.loaded = true
        tv.serverDown = true
        tv.heard = sentAt
        tv.noAnswer = error.reason ?? '' // Then it's the way to Hafa TV, and not the TV service.
        changed()
      }
    } finally {
      if (current()) tv.refreshing = false
    }
  }

  function scheduleTvPoll() {
    clearTimeout(tv.timer)
    if (!active) return
    tv.timer = setTimeout(() => {
      if (!active) return
      if (awake()) {
        changed()
        void refreshTv('background')
      }
      scheduleTvPoll()
    }, pollMs(isTvActionBusy()))
  }

  scheduleTvPoll()
  void refreshTv('initial')

  return {
    // The last answer with its age, or null while it's too old to act on.
    live: currentTvView,
    get loaded() { return tv.loaded },
    get heard() { return tv.heard },
    get everHadActions() { return tv.everHadActions },
    get said() { return tv.message },
    get ended() { return tv.ended }, // What happened. The words above are only to read.
    whyUnknown,
    get pauseSaid() { return tv.pauseMessage?.text ?? '' },
    get asks() { return Boolean(tv.question) },
    // What's on, in a line.
    onNow() {
      const live = currentTvView()
      if (!live) return whyUnknown() || 'Checking the TV…'
      return tvOnNowText(live, can(viewer, familyTv) ? live.state.keys : [])
    },
    // Whether an app can be opened now, or the photos brought back.
    canAct() {
      const live = currentTvView()
      return Boolean(live && !tvBlockedText(live) && !isTvActionBusy() && !tv.question)
    },
    // Whether the TV is known not to open an app: it's off, on another input, or nobody can tell. Being busy passes.
    cantOpen() {
      const live = currentTvView()
      if (!live) return Boolean(whyUnknown()) || navigator.onLine === false
      return Boolean(tvBlockedText({ ...live, state: { ...live.state, busy: false } }))
    },
    isActing: isTvActionBusy,
    pauseWaits: isPauseButtonsDisabled,
    start: startTvAction,
    pause: requestPause,
    resume: requestResume,
    refresh: refreshTv,
    // A key was pressed: what was read before that is old.
    pressed() {
      invalidateTvPolls()
      void refreshTv('background')
    },
    changed,
    onHashChange() {
      if (!tv.question || location.hash === TV_CONFIRM_HASH) return
      discardQuestion({ closeDialog: true, fromHistory: true })
      changed()
    },
    // Nothing that was only asked goes on. What was sent stays sent.
    onHide() {
      discardQuestion({ closeDialog: false, fromHistory: true })
      if (!tv.asking) return
      tv.epoch += 1
      tv.asking = false
      clearTvMessage()
      changed()
    },
    stop() {
      active = false
      clearTimeout(tv.timer)
      clearPauseCooldownTimer()
      clearMessageTimer()
      discardQuestion({ closeDialog: false, fromHistory: true })
    }
  }
}

// One button per app the TV service lists. They stay in place while it doesn't answer.
//   list(names, heading)    which ones there are. One that was there and isn't any more stays, and says so. When one with the
//                           focus goes, the next one gets it, or the heading.
//   render({ enabled, on }) whether they work now, and which one is on
export function appButtons({ node, guard, onApp }) {
  const element = node('div', '', 'tv-app-grid')
  element.setAttribute('role', 'group')
  element.setAttribute('aria-label', 'Open an app on the TV')
  const buttons = new Map(TV_APPS.map(app => {
    const control = node('button', '', 'tv-app-button')
    control.type = 'button'
    control.append(node('span', app), node('span', '', 'tv-app-note'))
    control.dataset.control = 'tv-app:' + app
    guard.register(control, { key: control.dataset.control, getMeaning: () => app, onActivate: opener => onApp(app, opener) })
    return [app, control]
  }))
  let listed = ''
  let offered = []
  return {
    element,
    list(names, heading) {
      offered = names
      names = TV_APPS.filter(app => names.includes(app) || (names.length > 0 && buttons.get(app).isConnected && element.contains(buttons.get(app))))
      if (names.join() === listed) return
      listed = names.join()
      const focused = element.contains(document.activeElement) ? document.activeElement : null
      const now = names.map(app => buttons.get(app))
      element.replaceChildren(...now)
      element.hidden = !now.length
      if (focused) (now.includes(focused) ? focused : now[0] ?? heading).focus({ preventScroll: true })
    },
    render({ enabled, on }) {
      for (const [app, control] of buttons) {
        const gone = !offered.includes(app)
        setAriaDisabled(control, !enabled || gone)
        setTextIfChanged(control.lastChild, gone ? 'Not on this TV now' : app === on ? 'On now' : '')
        if (app === on) control.setAttribute('aria-current', 'true')
        else control.removeAttribute('aria-current')
      }
    }
  }
}

// How long Hafa TV doesn't come back by itself. Settings opens it as a sheet. Like every setting's sheet it saves with
// a tap, closes, and says so below. When it didn't work, it stays and says why.
export const STAY_IN_MENU = 'Stay in the TV’s own menu'
export function pauseSheet({ node, box, guard, tv, closeModal, toast }) {
  const title = node('h2', STAY_IN_MENU)
  title.id = 'dialog-title'
  title.tabIndex = -1
  const status = node('p', '', 'tv-pause-status')
  status.role = 'status'
  const current = node('div', '', 'tv-current')
  const row = node('div', '', 'even-choices tv-choices')
  row.setAttribute('role', 'group')
  row.setAttribute('aria-label', 'How long')
  function guarded(text, key, onActivate, className) {
    const control = node('button', text, className)
    control.type = 'button'
    control.dataset.control = key
    guard.register(control, { key, onActivate })
    return control
  }
  let openings = 0
  async function save(change, text) {
    const opening = openings
    const saved = await change
    if (saved === undefined) return
    const isOpen = Boolean(content.parentElement?.open) // Somebody may have closed it meanwhile. Then it's said above the tabs.
    if (!saved) return isOpen || !tv.pauseSaid ? undefined : void toast({ text: tv.pauseSaid, tone: 'bad' })
    if (isOpen && opening === openings) { // One that was opened again since then stays.
      closeModal(content)
      guard.resetAll() // It closed by itself. What was behind it may be under a finger.
    }
    toast({ text, tone: 'good' })
  }
  const choices = PAUSE_OPTIONS.map(([minutes, label]) => guarded(label, 'tv-pause:' + minutes,
    () => void save(tv.pause(minutes), 'The TV can stay in its own menu for ' + label.replace('min', 'minutes') + '.')))
  for (const choice of choices) choice.dataset.quick = ''
  row.append(...choices)
  const resume = guarded('Let it come back', 'tv-resume', () => void save(tv.resume(), TV_PAUSE_OVER_TEXT))
  resume.hidden = true
  current.append(status, resume)
  const error = node('p', '', 'inline-error sheet-said tv-pause-error')
  error.role = 'status'
  const content = box(title,
    node('p', 'When somebody opens the TV’s own menu, the photos come back by themselves after a moment. Here you can keep them away longer. Apps such as Netflix are never closed.'),
    current, row, error)

  function render() {
    const live = tv.live()
    const paused = live?.pauseLeft > 0
    current.classList.toggle('tv-empty', !paused)
    setTextIfChanged(status, !live ? tv.onNow() : paused ? tvPauseText(live.pauseLeft) : 'The photos come back by themselves.')
    for (const control of [...choices, resume]) setAriaDisabled(control, !live || tv.pauseWaits())
    if (live && !paused && document.activeElement === resume) choices[0].focus({ preventScroll: true })
    if (live) resume.hidden = !paused
    setTextIfChanged(error, tv.pauseSaid)
  }

  return {
    content,
    // It's opened to choose, and a choice is easily undone, so a quick one counts.
    open(opener, openModal) {
      openings++
      guard.own(() => {
        render()
        openModal(opener, content, { needs: 'tv', focus: () => title.focus({ preventScroll: true }) })
      })
    },
    render
  }
}

// The same in a few words, for the row that opens it.
export function pauseValue(left) {
  if (!(left > 0)) return 'Off'
  const minutes = Math.max(1, Math.ceil(left / 60_000))
  return minutes < 60 ? minutes + ' min left' : Math.floor(minutes / 60) + ' h' + (minutes % 60 ? ' ' + minutes % 60 + ' min' : '') + ' left'
}

// Something else that's on, for the live picture: a name and a line. Without a title the photos speak for themselves.
// `sure` goes before a photo the TV has just reported. `on` is what the TV itself said. `heard` says which of two is newer.
// `down`: nobody can tell. `checking`: nobody knows yet.
export const tvForPicture = (tv, viewer) => ({ at: performance.now(), heard: tv.heard, ...otherOnTv(tv.live(), tv.whyUnknown(), viewer) })

// The same from one answer of /api/tv that was asked for at `heard`, for when TV isn't up.
export function tvAnswerForPicture({ available, state, stateAge = 0 }, heard, viewer) {
  const at = performance.now()
  const live = available ? readTvNow(state, stateAge, at - heard) : null
  return { at, heard, ...otherOnTv(live && { ...live, pauseLeft: state.pause?.left ?? 0 }, available ? '' : TV_UNAVAILABLE_TEXT, viewer) }
}

function otherOnTv(live, whyUnknown, viewer) {
  if (!live) return whyUnknown ? { sure: true, down: true, title: CANT_SEE_TV, line: whyUnknown } : { checking: true }
  const { reading, game } = live.state
  const fresh = live.readingAge !== null && live.readingAge <= TV_READING_MAX_AGE_MS
  if (reading.on === 'needsPairing') return { sure: true, on: reading.on, title: 'Can’t reach the TV', line: 'It has to be connected to Hafa TV again. Tell somebody who can manage.' }
  if (reading.on === 'unreachable') return { sure: true, on: reading.on, title: 'Can’t reach the TV', line: 'Check that the TV is plugged in. This page keeps trying.' }
  if (!fresh) return { sure: true, down: true, title: CANT_SEE_TV, line: 'Trying again. It shows here by itself.' }
  if (reading.on === 'off') {
    return { sure: true, on: 'off', title: 'The TV is off', line: can(viewer, familyTv) && live.state.keys?.includes('powerOn') ? '' : 'Turn it on with the TV remote.' }
  }
  if (reading.on === 'otherInput') {
    return { sure: true, on: reading.on, title: 'Something plugged in', line: can(viewer, familyTv) && live.state.keys?.includes('home') ? 'For the photos, tap More buttons, then TV menu.' : 'Switch it back with the TV remote.' }
  }
  if (reading.on === 'game' || game === 'on') return { sure: true, on: 'game', title: 'A game', line: '' }
  if (reading.on === 'app' && reading.app) return { sure: true, on: 'app', title: reading.app, line: '' }
  if (reading.on === 'vizioHome') {
    return { sure: true, on: reading.on, title: 'The TV’s own menu', line: live.pauseLeft > 0 ? tvPauseText(live.pauseLeft) : 'The photos come back by themselves.' }
  }
  if (reading.on === 'web') return { on: reading.on, title: 'The TV is on', line: 'It can’t say whether the photos are showing.' }
  if (reading.on === 'hafaTV') return { on: reading.on }
  return { on: reading.on, title: 'The TV is on', line: 'We can’t tell what’s showing.' }
}
