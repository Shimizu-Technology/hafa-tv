import { createButtonGuard } from '/tap-guard.js'
import {
  TV_CONFIRM_HASH, TV_MAYBE_SENT_TEXT, TV_READING_MAX_AGE_MS, forgetTvQuestion, openTvQuestion, readTvNow,
  setAriaDisabled, setTextIfChanged, tvAskErrorText, tvBlockedText, tvOutcomeText, tvPauseOverText, tvRefusedText
} from '/tv-shared.js'

const GAMES_POLL_MS = 1_000
const GAMES_STATE_MAX_AGE_MS = 5_000
const GAMES_FEEDBACK_TTL_MS = 8_000
const GAMES_SHADE_MS = 600 // how long a tap where a message just was still does nothing
const GAMES_RETURN_WAIT_MS = 45_000
const GAMES_GO_WAIT_MS = 20_000 // how long a start may go unheard of before the page says so
const GAMES_OPENED_MS = 10_000 // from the TV opening a game to its room being there
const GAMES_CLOSING_MS = 20_000 // from a room ending to the TV having left the game
const GAMES_OPENED_TEXT = 'Games are on the TV now.'
const GAMES_OPENING_TEXT = 'Opening games on the TV…'
const GAMES_BACK_TEXT = 'Hafa TV is back. Check the game, then try again.'
const GAMES_CHECKING_TEXT = 'Checking what happened…'
const GAMES_ENDED_TEXT = 'That game already ended.'
const GAMES_PLAYER_LEFT_TEXT = 'That player already left.'
const GAMES_OUTDATED_TEXT = 'Update Hafa TV to use games.'
const GAMES_GROUPS = [['little', 'Little kids'], ['everyone', 'Everyone'], ['grown', 'Teens and adults']]
const GAMES_ANIMALS = [
  'Lion', 'Bear', 'Monkey', 'Elephant', 'Rabbit', 'Frog', 'Owl', 'Penguin', 'Panda', 'Giraffe', 'Tiger', 'Whale'
]

const gamesAnimal = avatar => GAMES_ANIMALS[Number(avatar?.slice('avatar-'.length)) - 1] ?? 'Player'

export function gamesScreen({
  main, node, box, panel, api, enterScreen, viewer, openModal, closeModal, setDialogBusy, onRoleChange, onAccessLost
}) {
  forgetTvQuestion('/games')

  const view = {
    active: true,
    loaded: false,
    configured: Boolean(viewer.games),
    outdated: false,
    failed: false, // the last look at the games got no answer about them
    serverDown: false,
    guestUrl: null,
    state: null,
    stateAge: 0,
    fetchedAt: 0,
    pollSeq: 0,
    refreshing: false,
    timer: null,
    writeSeq: 0,
    changes: [], // taps on games and settings, sent one after another
    changing: false,
    actionBusy: false,
    feedback: null,
    feedbackTimer: null,
    shadeTimer: null,
    dialog: null,
    openedUntil: 0,
    endedAt: -Infinity, // when this page saw a room end
    kept: { key: '', turn: false, skip: false },
    tv: { loaded: false, failed: false, state: null, stateAge: 0, fetchedAt: 0, seq: 0, refreshing: false }
  }

  // What's on the page now. A tap acts on this, never on something newer that nobody has seen yet.
  let drawn = null

  const guard = createButtonGuard({ main })

  function guardedButton(text, key, onActivate, className, { getMeaning, pinned } = {}) {
    const control = node('button', text, className)
    control.type = 'button'
    control.dataset.control = key
    guard.register(control, { key, getMeaning, onActivate, pinned })
    return control
  }

  // --- Words ---

  // A name written by a guest. It's plain text, and its direction stays its own.
  const nameOf = player => ({ name: player.name || gamesAnimal(player.avatar) })
  const plain = parts => parts.map(part => part.name ?? part).join('')
  // For labels that can't hold a <bdi>.
  const spoken = parts => parts.map(part => part.name === undefined ? part : '\u2068' + part.name + '\u2069').join('')

  function fill(element, parts) {
    if (element.textContent === plain(parts)) return element
    element.replaceChildren(...parts.map(part => part.name === undefined ? node('span', part) : node('bdi', part.name)))
    return element
  }

  const gameById = (state, id) => state?.games.find(game => game.id === id)
  const gameTitle = (state, id) => gameById(state, id)?.title ?? 'A game'

  const players = count => count + (count === 1 ? ' player' : ' players')

  function shortReason(game) {
    if (game.why === 'players') return 'Needs ' + players(game.min)
    return game.why === 'photos' ? 'Needs photos' : 'Needs words'
  }

  function refusalText(error, what, state) {
    const chosen = gameById(state, state?.chosen)
    if (error.status === undefined) return (error.reason ?? "Can't reach Hafa TV.") + ' This may not have gone through.'
    switch (error.message) {
      case 'no-room': return GAMES_ENDED_TEXT
      // Another room's id gets the same word as an old stage. Remove and End name only the room.
      case 'stage-changed': return what === 'remove' || what === 'end' ? GAMES_ENDED_TEXT : 'The game moved on before that tap arrived.'
      case 'game-changed': return what === 'start'
        ? 'Someone chose another game first. Check the game, then start.'
        : "Someone chose another game first. That setting wasn't changed."
      case 'needs-players': return chosen ? chosen.title + ' needs ' + players(chosen.min) + '.' : 'More players need to join first.'
      case 'needs-photos': return (chosen?.title ?? 'This game') + ' needs photos.'
      case 'needs-words': return (chosen?.title ?? 'This game') + ' needs words.'
      case 'game-problem': return 'That game had a problem. Choose another one.'
      case 'not-now': return "That can't be done right now."
      case 'unknown-setting': return "That option isn't available."
      case 'unknown-player': return GAMES_PLAYER_LEFT_TEXT
      case 'slow-down': return 'Wait a minute and try again.'
      case 'games-unavailable': return "The games service isn't answering. Try again in a moment."
      case 'games-outdated': return GAMES_OUTDATED_TEXT
      default: return "Couldn't update the game. Try again."
    }
  }

  // `text` is words, or a list of words and names. An error is over once the room is another one or at another
  // point than `room`. An `away` one, about a service that didn't answer, is over as soon as it does.
  function setFeedback(text, tone = 'status', { sticky = false, away = false, room = roomNow(view.state) } = {}) {
    clearTimeout(view.feedbackTimer)
    view.feedback = text ? { parts: [text].flat(), tone, sticky, away, room, at: performance.now() } : null
    if (text && !sticky) {
      view.feedbackTimer = setTimeout(() => {
        view.feedback = null
        if (view.active) render()
      }, GAMES_FEEDBACK_TTL_MS)
    }
    renderFeedback()
  }

  function showRefusal(error, command) {
    const away = error.status === undefined || ['games-unavailable', 'games-outdated'].includes(error.message)
    // The next look shows what the refusal was about, so only a change after that one ends it.
    setFeedback(refusalText(error, command, view.state), 'error', away ? { away } : { room: null })
  }

  function endOldError(state, fetchedAt) {
    const { feedback } = view
    if (feedback?.tone !== 'error') return
    const room = roomNow(state)
    feedback.room ??= room
    if (feedback.room !== room) setFeedback('')
    else if (feedback.away && fetchedAt > feedback.at) setFeedback(GAMES_BACK_TEXT)
  }

  // --- What's known now ---

  const roomNow = state => state?.room ? state.room.id + ':' + state.room.status : ''

  const since = at => Math.max(0, Math.round(performance.now() - at))

  function currentState() {
    return view.state && view.stateAge + since(view.fetchedAt) <= GAMES_STATE_MAX_AGE_MS ? view.state : null
  }

  const currentTv = () => readTvNow(view.tv.state, view.tv.stateAge, since(view.tv.fetchedAt))
  const isGameOnTv = tv => tv.state.reading.on === 'game' || tv.state.game === 'on'
  const isHafaLive = ({ state, readingAge }) => readingAge !== null && readingAge <= TV_READING_MAX_AGE_MS &&
    state.reading.on === 'hafaTV' && state.live && state.game !== 'on'

  // "Games are on the TV now" is over once it starts, or ends.
  function forgetOpened() {
    if (view.feedback && plain(view.feedback.parts) === GAMES_OPENED_TEXT) setFeedback('')
  }

  function keepState(state, fetchedAt, stateAge = 0) {
    const before = view.state?.room
    Object.assign(view, { loaded: true, failed: false, outdated: false, serverDown: false, state, stateAge, fetchedAt })
    endOldError(state, fetchedAt)
    if (state.room) {
      view.endedAt = -Infinity
    } else if (before) {
      forgetOpened()
      // The page stopped looking at the TV while the game was on, so look before saying anything about it.
      view.endedAt = performance.now()
      view.openedUntil = 0
      view.tv.loaded = false
      void refreshTv('now')
    }
  }

  function keepFailure({ outdated = false, serverDown = false } = {}) {
    Object.assign(view, { loaded: true, failed: true, outdated, serverDown })
    if (!serverDown) view.state = null
  }

  // --- Start on the TV: Return if something else is on, wait for Hafa TV, then the game. One way out of all of it. ---

  const idle = {
    active: false,
    phase: 'idle', // asking-return, confirm-return, return-go, waiting-live, asking-game, game-go
    returnTicketId: null,
    ticketId: null,
    waitTimer: null,
    question: null,
    lostReply: false,
    checkedAgain: false,
    replied: false,
    sawAny: false,
    goSentAt: 0,
    prevLastId: null
  }
  const flow = { runId: 0, ...idle }
  const isRun = runId => view.active && flow.runId === runId

  function closeQuestion(options) {
    const { question } = flow
    flow.question = null
    question?.close(options)
  }

  function cancelStart({ closeDialog = true, fromHistory = false, clearMessage = false } = {}) {
    const wasActive = flow.active
    clearTimeout(flow.waitTimer)
    flow.runId += 1
    closeQuestion({ closeDialog, fromHistory })
    Object.assign(flow, idle)
    if (clearMessage && view.feedback?.sticky) setFeedback('')
    if (wasActive && view.active) {
      guard.resetAll()
      render()
    }
  }

  function finishStart(runId, message, tone = 'error', options) {
    if (!isRun(runId)) return
    cancelStart()
    if (message === GAMES_OPENED_TEXT) view.openedUntil = performance.now() + GAMES_OPENED_MS
    setFeedback(message, tone, options)
    render()
  }

  function showOpening(text = GAMES_OPENING_TEXT) {
    setFeedback(text, 'status', { sticky: true })
    render()
  }

  // Something was sent and the page is waiting to hear how it went. Each word about it buys more time.
  function armGoDeadline(runId) {
    clearTimeout(flow.waitTimer)
    flow.waitTimer = setTimeout(() => finishStart(runId, TV_MAYBE_SENT_TEXT), GAMES_GO_WAIT_MS)
  }

  async function askTv(runId, path, otherwise) {
    try {
      const reply = await api(path, {})
      return isRun(runId) ? reply : null
    } catch (error) {
      if (!isRun(runId)) return null
      if (error.message === 'access-denied') {
        cancelStart()
        await onAccessLost()
      } else finishStart(runId, tvAskErrorText(error, otherwise), 'error', { away: error.status === undefined })
      return null
    }
  }

  async function beginStartOnTv(opener) {
    const tv = currentTv()
    if (!view.active || flow.active || view.actionBusy || drawn?.room !== null || !tv || startOnTvBlock()) return
    const runId = ++flow.runId
    Object.assign(flow, idle, { active: true, prevLastId: tv.state.last?.id ?? null })
    if (isHafaLive(tv)) await askGameAndGo(runId, { mayReturn: true, opener })
    else await askReturnForGame(runId, opener)
  }

  async function askReturnForGame(runId, opener) {
    if (!isRun(runId)) return
    flow.phase = 'asking-return'
    const askSentAt = performance.now()
    showOpening('Checking the TV…')
    const reply = await askTv(runId, '/api/tv/return')
    if (!reply) return
    if (reply.refused && reply.refused !== 'alreadyOpen') {
      finishStart(runId, startRefusedText(reply.refused, 'return'))
      void refreshTv()
      return
    }
    // Hafa TV came back on while asking, so there's nothing to return from.
    if (reply.refused || !reply.ticket.question) {
      await askGameAndGo(runId)
      return
    }
    setFeedback('')
    flow.phase = 'confirm-return'
    render()
    const { ticket } = reply
    flow.question = openTvQuestion({
      ticket, askSentAt, opener, target: 'game', path: '/games', keyPrefix: 'games-confirm',
      node, box, guard, openModal, closeModal,
      onSwitch() {
        if (!isRun(runId) || !flow.question) return
        closeQuestion()
        guard.resetAll()
        void sendStartGo(ticket, runId, 'return')
      },
      onCancel: ({ closeDialog }) => cancelStart({ closeDialog, clearMessage: true })
    })
    guard.resetAll()
  }

  async function askGameAndGo(runId, { mayReturn = false, opener = null } = {}) {
    if (!isRun(runId)) return
    clearTimeout(flow.waitTimer)
    flow.phase = 'asking-game'
    showOpening()
    const reply = await askTv(runId, '/api/tv/game', "Games didn't open. Try again in a few seconds.")
    if (!reply) return
    if (reply.refused) {
      if (reply.refused === 'notLive' && mayReturn && view.tv.state?.actions.includes('return')) {
        await askReturnForGame(runId, opener)
        return
      }
      finishStart(runId, reply.refused === 'notLive' && !mayReturn
        ? "Hafa TV didn't stay open. Try again once Hafa TV is on."
        : startRefusedText(reply.refused, 'game'))
      void refreshTv()
      return
    }
    // A ticket with a question means Hafa TV isn't on any more. Nobody was asked, so nothing is sent.
    if (reply.ticket.question) {
      finishStart(runId, tvOutcomeText('changed'))
      void refreshTv()
      return
    }
    await sendStartGo(reply.ticket, runId, 'game')
  }

  function startRefusedText(why, what) {
    if (why === 'alreadyOpen') return 'A game is already on the TV.'
    if (why === 'notListed') {
      return what === 'return' ? tvRefusedText('notLive')
        : "Starting games from a phone isn't ready yet. Open Games on the TV with the remote."
    }
    return tvRefusedText(why) || (what === 'game' ? "Games didn't open. Try again in a few seconds." : tvOutcomeText('notSent'))
  }

  async function sendStartGo(ticket, runId, what) {
    if (!isRun(runId)) return
    Object.assign(flow, {
      phase: what + '-go', ticketId: ticket.id, lostReply: false, checkedAgain: false, replied: false, sawAny: false,
      goSentAt: performance.now(), prevLastId: view.tv.state?.last?.id ?? null
    })
    if (what === 'return') flow.returnTicketId = ticket.id
    armGoDeadline(runId)
    showOpening()
    await askHowItWent(runId, what)
  }

  // The same ticket never sends twice, so this may be asked again: once, after a lost reply.
  async function askHowItWent(runId, what) {
    const again = flow.lostReply
    const { ticketId } = flow
    // A look at the TV may have moved the start along while this answer was on its way.
    const isStep = () => isRun(runId) && flow.phase === what + '-go' && flow.ticketId === ticketId
    if (again) {
      if (flow.checkedAgain) return
      flow.checkedAgain = true
    }
    try {
      const { result } = await api('/api/tv/go', { ticket: ticketId })
      if (!isStep()) return
      flow.lostReply = false
      flow.replied = true
      finishStep(result, runId, what)
    } catch (error) {
      if (!isStep()) return
      if (error.message === 'access-denied') {
        cancelStart()
        await onAccessLost()
      } else if (again) {
        finishStart(runId, TV_MAYBE_SENT_TEXT)
      } else if (error.status === 404 && error.message === 'invalid-ticket') {
        finishStart(runId, 'That question is no longer open. Nothing was sent.')
      } else if (error.status === 429) {
        finishStart(runId, tvAskErrorText(error))
      } else {
        flow.lostReply = true
        showOpening(GAMES_CHECKING_TEXT)
        void refreshTv()
      }
    }
  }

  function finishStep(result, runId, what) {
    if (!isRun(runId)) return
    const { outcome } = result
    if (outcome === 'working') {
      armGoDeadline(runId)
      showOpening()
      void refreshTv()
    } else if (what === 'return' && (outcome === 'alreadyLive' || outcome === 'opened')) {
      void askGameAndGo(runId)
    } else if (what === 'return' && outcome === 'throughHome') {
      waitForHafaLive(runId)
    } else if (what === 'game' && outcome === 'opened') {
      finishStart(runId, GAMES_OPENED_TEXT, 'status')
      void refreshGames()
      void refreshTv()
    } else {
      const text = what === 'game' && outcome === 'notSent'
        ? "Games didn't open. Try again in a few seconds."
        : what === 'game' && outcome === 'throughHome' ? TV_MAYBE_SENT_TEXT : tvOutcomeText(outcome)
      finishStart(runId, text + tvPauseOverText(result))
    }
  }

  function waitForHafaLive(runId) {
    clearTimeout(flow.waitTimer)
    flow.phase = 'waiting-live'
    flow.waitTimer = setTimeout(() => {
      finishStart(runId, "Hafa TV didn't come back in time. Try again once Hafa TV is on.")
    }, GAMES_RETURN_WAIT_MS)
    showOpening()
    void refreshTv()
  }

  // Every look at the TV may move the start along.
  function stepStart(state, readAt) {
    if (!flow.active) return
    const { runId } = flow
    const going = flow.phase === 'return-go' ? 'return' : flow.phase === 'game-go' ? 'game' : null
    if (!state) {
      if (!going) return
      flow.sawAny = true
      setFeedback(GAMES_CHECKING_TEXT, 'status', { sticky: true })
      return
    }
    const { last, reading, busy } = state
    if (going) {
      if (last?.id === flow.ticketId) {
        flow.sawAny = true
        flow.lostReply = false
        if (last.outcome === 'working') armGoDeadline(runId)
        else finishStep(last, runId, going)
      } else if (flow.lostReply) {
        if (!busy) void askHowItWent(runId, going)
      } else if (flow.replied && !busy && (flow.sawAny || readAt >= flow.goSentAt)) {
        finishStart(runId, TV_MAYBE_SENT_TEXT)
      }
      return
    }
    if (flow.phase !== 'waiting-live') return
    const fresh = reading.age !== null && reading.age <= TV_READING_MAX_AGE_MS
    if (reading.on === 'game' || state.game === 'on') {
      finishStart(runId, GAMES_OPENED_TEXT, 'status')
      void refreshGames()
    } else if (reading.on === 'needsPairing') {
      finishStart(runId, tvRefusedText('needsPairing'))
    } else if (fresh && reading.on === 'off') {
      finishStart(runId, "The TV turned off. Games weren't started.")
    } else if (fresh && reading.on === 'otherInput') {
      finishStart(runId, "The TV switched to another input. Games weren't started.")
    } else if (fresh && reading.on === 'app' && reading.app) {
      finishStart(runId, 'Someone opened ' + reading.app + ". Games weren't started.")
    } else if (last && last.id !== flow.returnTicketId && last.id !== flow.prevLastId &&
        last.what !== 'return' && last.what !== 'game') {
      finishStart(runId, "Someone else used the TV. Games weren't started.")
    } else if (fresh && reading.on === 'hafaTV' && state.live && !busy) {
      void askGameAndGo(runId)
    }
  }

  // --- Choosing, and the owner's controls ---

  // Sends one write. Its answer is the new state, unless a newer write has gone out since.
  async function sendWrite(command, payload) {
    const write = ++view.writeSeq
    view.pollSeq += 1 // a look that began before this one may show how things were
    view.refreshing = false
    const sentAt = performance.now()
    try {
      const state = await api('/api/games/' + command, payload)
      if (!view.active) return null
      if (write === view.writeSeq && view.fetchedAt > sentAt) {
        // A look came back meanwhile. This may be the answer to an earlier try, so nobody can say which is newer.
        await refreshGames('now')
        if (!view.active) return null
      } else if (write === view.writeSeq) {
        view.pollSeq += 1
        view.refreshing = false
        keepState(state, sentAt)
      }
      return { state }
    } catch (error) {
      if (!view.active) return null
      if (error.message === 'access-denied') {
        cancelStart()
        await onAccessLost()
        return null
      }
      if (error.message === 'games-outdated') keepFailure({ outdated: true })
      void refreshGames('now')
      return { error }
    }
  }

  // Taps on games and settings go one at a time, in order. A later tap on the same thing takes the place of one
  // that hasn't gone out yet.
  async function change(command, payload, key) {
    view.changes = view.changes.filter((item, index) => item.key !== key || (view.changing && index === 0))
    view.changes.push({ command, payload, key })
    render()
    if (view.changing) return
    view.changing = true
    try {
      while (view.active && view.changes.length) {
        const [{ command, payload }] = view.changes
        const reply = await sendWrite(command, payload)
        view.changes.shift()
        if (!reply) return
        if (reply.error) showRefusal(reply.error, command)
        else if (command === 'set' && reply.state.chosen !== payload.game) {
          setFeedback('Someone chose another game first. That setting was saved for ' + gameTitle(reply.state, payload.game) + '.')
        } else if (view.feedback?.tone === 'error') setFeedback('')
        render()
      }
    } finally {
      view.changing = false
      view.changes = []
      if (view.active) render()
    }
  }

  async function act(command, payload, done, dialog) {
    if (!view.active || view.actionBusy) return
    view.actionBusy = true
    if (dialog) holdDialog(dialog)
    render()
    try {
      const reply = await sendWrite(command, payload)
      if (!reply) return
      if (dialog) closeAction(dialog)
      if (reply.error) showRefusal(reply.error, command)
      else setFeedback(done)
      // On a phone Start is a screen or more below what a game shows.
      if (command === 'start' && !reply.error) window.scrollTo(0, 0)
    } finally {
      if (dialog) setDialogBusy(false, dialog.content)
      view.actionBusy = false
      if (view.active) {
        guard.resetAll()
        render()
      }
    }
  }

  // It can't be taken back once it's sent, so nothing may look as if it could.
  function holdDialog(dialog) {
    dialog.sent = true
    setDialogBusy(true, dialog.content)
    setAriaDisabled(dialog.cancel, true)
    setAriaDisabled(dialog.confirm, true)
    dialog.confirm.textContent = dialog.sending
  }

  function closeAction(dialog, { closeDialog = true } = {}) {
    if (!dialog || view.dialog !== dialog) return
    view.dialog = null
    guard.unregister(dialog.confirm)
    guard.unregister(dialog.cancel)
    if (closeDialog) closeModal(dialog.content)
  }

  // A question about this room, and maybe one player in it. It closes by itself when either is gone.
  function askFirst({ opener, room, playerId = null, title, text, label, sending, key, command, payload, done }) {
    if (!view.active || viewer.role !== 'owner' || view.actionBusy) return
    closeAction(view.dialog)
    const heading = fill(node('h2'), title)
    heading.id = 'dialog-title'
    const actions = node('div', '', 'actions')
    const dialog = { room, playerId, sending, sent: false }
    dialog.cancel = guardedButton('Cancel', key + '-cancel', () => { if (!dialog.sent) closeAction(dialog) })
    dialog.confirm = guardedButton(label, key + '-confirm', () => {
      if (view.dialog === dialog && !dialog.sent) void act(command, payload, done, dialog)
    }, 'danger')
    actions.append(dialog.cancel, dialog.confirm)
    dialog.content = box(heading, fill(node('p'), text), actions)
    actions.classList.add('games-asking')
    view.dialog = dialog
    openModal(opener, dialog.content, {
      focus: () => dialog.cancel.focus({ preventScroll: true }),
      discard: () => closeAction(dialog, { closeDialog: false })
    })
    guard.resetAll()
  }

  function askRemove(id, opener) {
    const player = drawn?.room?.players.find(item => item.id === id)
    if (!player) return
    askFirst({
      opener, room: drawn.room.id, playerId: id,
      title: ['Remove ', nameOf(player), '?'],
      text: [nameOf(player), ' will be removed from this game.'],
      label: 'Remove', sending: 'Removing…', key: 'games-remove-player',
      command: 'remove', payload: { room: drawn.room.id, playerId: id }, done: [nameOf(player), ' removed.']
    })
  }

  function askEnd(opener) {
    if (!drawn?.room) return
    askFirst({
      opener, room: drawn.room.id,
      title: ['End game?'], text: ['This closes the game on the TV for everyone.'],
      label: 'End game', sending: 'Ending…', key: 'games-end-game',
      command: 'end', payload: { room: drawn.room.id }, done: 'Game ended.'
    })
  }

  function checkDialog(room) {
    const { dialog } = view
    if (!dialog || dialog.sent) return
    const sameRoom = room?.id === dialog.room
    if (sameRoom && (!dialog.playerId || room.players.some(player => player.id === dialog.playerId))) return
    closeAction(dialog)
    setFeedback(sameRoom ? GAMES_PLAYER_LEFT_TEXT : GAMES_ENDED_TEXT, 'error')
  }

  // --- The page, built once. Every update changes only what's different, so taps, focus and scroll stay put. ---

  const heading = node('h1', 'Games')
  const refreshButton = guardedButton('Refresh', 'games-refresh', () => {
    void refreshGames('now')
    void refreshTv('now')
  })
  const header = node('div', '', 'heading')
  header.append(heading, refreshButton)
  const subtitle = node('p', '', 'games-sub')
  const feedbackLine = node('p', '', 'games-feedback')
  feedbackLine.role = 'status'
  // The line keeps the same room, and its words lie over the page, so nothing moves when they come and go.
  // A tap on them closes them, and never reaches what they cover. The shade keeps that so for a moment after.
  const feedbackWords = node('span', '', 'games-feedback-words')
  feedbackWords.addEventListener('click', () => setFeedback(''))
  const feedbackShade = node('span', '', 'games-feedback-shade')
  feedbackShade.hidden = true
  feedbackLine.append(feedbackShade, feedbackWords)
  const notice = node('p', '', 'inline-error games-unavailable')
  notice.role = 'status'

  // A plain link, there before it's tapped: iPhones block one opened after a wait. The code is never in it.
  const guestLink = node('a', 'Play on this phone', 'games-play-link')
  guestLink.target = '_blank'
  guestLink.rel = 'noopener noreferrer'
  const guestLinkWrap = node('div', '', 'games-guest-wrap')
  guestLinkWrap.append(guestLink)

  const turnLine = node('p', '', 'games-turn')
  const playersHeading = node('h2', 'Players')
  const playersEmpty = node('p', 'No players yet.', 'details')
  const playersList = node('ul', '', 'rows games-players')
  const playersPanel = panel(playersHeading, playersEmpty, playersList)
  const playerRows = new Map()

  const setupNote = node('p', 'Changes apply to the next game.', 'details games-setup-note')
  const wall = node('div', '', 'games-wall')
  const cards = new Map()
  let wallKey = ''
  const optionsHeading = node('h2')
  const optionsList = node('div', '', 'games-options-list')
  const optionsPanel = panel(optionsHeading, optionsList)
  const optionRows = new Map() // key -> value -> button
  let optionsKey = ''

  const startTitle = node('p', '', 'games-start-title')
  const startHint = node('p', '', 'details games-start-hint')
  const startMeaning = () => 'start:' + [drawn?.chosen, drawn?.room?.id, drawn?.room?.status, drawn?.room?.stage].join(':')
  const startButton = guardedButton('Start on the TV', 'games-start', opener => {
    if (!drawn) return
    const { room, chosen } = drawn
    if (!room) void beginStartOnTv(opener)
    else if (room.status !== 'playing') {
      void act('start', { game: chosen, room: room.id, stage: room.stage }, gameTitle(drawn, chosen) + ' started.')
    }
  }, 'primary games-start', { getMeaning: startMeaning, pinned: true })
  // On a phone the settings are a long way down, under all the pictures.
  const settingsButton = guardedButton('Change settings', 'games-settings', () => {
    optionsPanel.scrollIntoView({ block: 'start' })
    optionRows.values().next().value?.values().next().value.focus({ preventScroll: true })
  }, 'games-settings-button', { pinned: true })
  const startLine = node('div', '', 'games-start-line')
  startLine.append(startTitle, settingsButton)
  const startBar = node('div', '', 'games-bar')
  startBar.append(startLine, startButton, startHint) // The hint is last, so it can't push the button away.

  const side = node('div', '', 'games-side')
  side.append(optionsPanel, startBar)
  const setup = node('div', '', 'games-setup')
  setup.append(setupNote, wall, side)
  const content = node('div', '', 'games-content')
  content.append(guestLinkWrap, turnLine, playersPanel, setup)
  notice.hidden = content.hidden = true

  optionsPanel.classList.add('games-options')
  playersPanel.classList.add('games-players-panel')

  let ownerBar = null

  function mountOwnerBar() {
    if (ownerBar) return ownerBar
    const skip = guardedButton('Skip turn', 'games-skip', () => {
      const room = drawn?.room
      if (room?.canSkip) void act('skip', { room: room.id, stage: room.stage }, 'Skipped.')
    }, '', { getMeaning: () => 'skip:' + drawn?.room?.id + ':' + drawn?.room?.stage })
    const end = guardedButton('End game', 'games-end', askEnd, 'danger', { getMeaning: () => 'end:' + drawn?.room?.id })
    const bar = node('div', '', 'actions games-owner')
    bar.append(skip, end)
    playersPanel.append(bar)
    return ownerBar = { bar, skip, end }
  }

  function unmountOwnerBar() {
    if (!ownerBar) return
    guard.unregister(ownerBar.skip)
    guard.unregister(ownerBar.end)
    ownerBar.bar.remove()
    ownerBar = null
  }

  // --- Drawing ---

  // Runs `update`, and if that took the focused control away, moves focus to `next()` or Refresh.
  function keepingFocus(area, next, update) {
    if (!area.contains(document.activeElement)) {
      update()
      return
    }
    update()
    for (let element = document.activeElement; ; element = element.parentElement) {
      if (!element || element.hidden) break
      if (element === main) return
    }
    ;(next?.() ?? refreshButton).focus({ preventScroll: true })
  }

  function setPressed(button, on) {
    if (button.getAttribute('aria-pressed') !== String(on)) button.setAttribute('aria-pressed', String(on))
  }

  function renderFeedback() {
    const { parts = [], tone } = view.feedback ?? {}
    if (feedbackWords.textContent && feedbackWords.textContent !== plain(parts)) {
      const { width, height } = feedbackWords.getBoundingClientRect()
      Object.assign(feedbackShade.style, { width: width + 'px', height: height + 'px' })
      feedbackShade.hidden = false
      clearTimeout(view.shadeTimer)
      view.shadeTimer = setTimeout(() => { feedbackShade.hidden = true }, GAMES_SHADE_MS)
    }
    fill(feedbackWords, parts)
    feedbackLine.classList.toggle('inline-error', tone === 'error')
    feedbackLine.classList.toggle('tv-status', tone === 'status')
  }

  function buildCard({ id, title }) {
    const picture = node('span', '', 'games-picture')
    const image = node('img')
    image.alt = ''
    image.draggable = false
    image.width = image.height = 96
    image.addEventListener('error', () => { picture.textContent = title.slice(0, 1) })
    image.src = '/game-icons/' + id + '.svg'
    picture.append(image)
    const details = node('span', '', 'games-card-details')
    const card = guardedButton('', 'games-choose:' + id, () => {
      const game = gameById(drawn, id)
      if (game && canChoose(game)) void change('choose', { game: id }, 'choose')
    }, 'games-card')
    card.append(picture, node('span', title, 'games-card-title'), details)
    return { card, details }
  }

  // Too few players is no reason to stop someone choosing: the rest may be about to join.
  const canChoose = game => game.why !== 'photos' && game.why !== 'words'

  function renderWall(state) {
    const key = JSON.stringify(state.games.map(({ id, title, group }) => [id, title, group]))
    if (key !== wallKey) {
      wallKey = key
      keepingFocus(wall, () => cards.get(state.chosen)?.card, () => {
        for (const { card } of cards.values()) guard.unregister(card)
        cards.clear()
        wall.replaceChildren(...GAMES_GROUPS.flatMap(([group, label]) => {
          const games = state.games.filter(game => game.group === group)
          if (!games.length) return []
          const title = node('h2', label)
          title.id = 'games-group-' + group
          const grid = node('div', '', 'games-cards')
          grid.setAttribute('role', 'group')
          grid.setAttribute('aria-labelledby', title.id)
          for (const game of games) {
            cards.set(game.id, buildCard(game))
            grid.append(cards.get(game.id).card)
          }
          const section = node('section', '', 'games-group')
          section.append(title, grid)
          return [section]
        }))
      })
    }
    const waiting = view.changes.findLast(item => item.command === 'choose')?.payload.game
    for (const game of state.games) {
      const { card, details } = cards.get(game.id)
      // With no room there are no players yet, so that says nothing about a game.
      const grey = !game.ok && !(game.why === 'players' && !state.room)
      setTextIfChanged(details, grey ? shortReason(game)
        : game.min === game.max ? players(game.min) : game.min + '–' + players(game.max))
      setPressed(card, game.id === state.chosen)
      setAriaDisabled(card, !canChoose(game))
      card.classList.toggle('games-grey', grey)
      card.classList.toggle('games-waiting', game.id === waiting)
    }
  }

  function renderOptions(state) {
    const rows = state.options.filter(row => row.values.length > 1)
    const key = JSON.stringify([state.chosen, rows.map(row => [row.key, row.label, row.values])])
    if (key !== optionsKey) {
      optionsKey = key
      const focusedRow = [...optionRows].find(([, buttons]) => [...buttons.values()].includes(document.activeElement))?.[0]
      const pressedIn = row => row && optionRows.get(row.key)?.get(row.value)
      keepingFocus(optionsPanel,
        () => pressedIn(rows.find(row => row.key === focusedRow)) ?? cards.get(state.chosen)?.card,
        () => {
          for (const buttons of optionRows.values()) for (const button of buttons.values()) guard.unregister(button)
          optionRows.clear()
          optionsList.replaceChildren(...rows.map(row => buildOption(state.chosen, row)))
          optionsPanel.hidden = !rows.length
          setTextIfChanged(optionsHeading, gameTitle(state, state.chosen))
        })
    }
    for (const row of rows) {
      const waiting = view.changes.findLast(item => item.key === state.chosen + ' ' + row.key)?.payload.value
      for (const [value, button] of optionRows.get(row.key)) {
        setPressed(button, value === row.value)
        button.classList.toggle('games-waiting', value === waiting)
      }
    }
  }

  function buildOption(game, row) {
    const label = node('p', row.label, 'games-option-label')
    label.id = 'games-option-' + row.key
    const list = node('div', '', 'games-values')
    list.dataset.count = row.values.length > 4 ? 'many' : String(row.values.length)
    list.setAttribute('role', 'group')
    list.setAttribute('aria-labelledby', label.id)
    const buttons = new Map()
    for (const { value, label } of row.values) {
      const button = guardedButton(label, 'games-set:' + row.key + ':' + value,
        () => { if (drawn) void change('set', { game, key: row.key, value }, game + ' ' + row.key) },
        'games-value', { getMeaning: () => ['set', game, row.key, value].join(':') })
      buttons.set(value, button)
      list.append(button)
    }
    optionRows.set(row.key, buttons)
    const element = node('div', '', 'games-option')
    element.append(label, list)
    return element
  }

  function buildPlayer(id) {
    const place = node('span', '', 'games-place')
    const name = node('bdi')
    const strong = node('strong', '', 'games-player-name')
    strong.append(place, name)
    const details = node('p', '', 'details')
    const info = node('div', '', 'games-player-info')
    info.append(strong, details)
    const score = node('span', '', 'games-score')
    const right = node('div', '', 'actions games-player-right')
    right.append(score)
    const line = node('div', '', 'row games-player-row')
    line.append(info, right)
    const item = node('li')
    item.dataset.playerId = id
    item.append(line)
    return { item, place, name, details, score, right, remove: null }
  }

  function renderPlayers(room) {
    playersPanel.hidden = !room
    // In the results they already come in the order of their places, which need not follow the points.
    const list = room?.players ?? []
    // Some games have no points. Then there are only names, also in the results.
    const hasScores = room?.status !== 'lobby' && list.some(player => player.score !== null)
    setTextIfChanged(playersHeading, hasScores && room.status === 'results' ? 'Scores' : 'Players')
    playersEmpty.hidden = list.length > 0
    for (const [id, row] of playerRows) {
      if (list.some(player => player.id === id)) continue
      guard.unregister(row.remove)
      row.item.remove()
      playerRows.delete(id)
    }
    list.forEach((player, index) => {
      const { id } = player
      if (!playerRows.has(id)) playerRows.set(id, buildPlayer(id))
      const row = playerRows.get(id)
      setTextIfChanged(row.place, room.status === 'results' && player.score !== null && player.place ? '#' + player.place + ' ' : '')
      setTextIfChanged(row.name, nameOf(player).name)
      const details = [
        player.name && gamesAnimal(player.avatar),
        player.isHost && 'Crown',
        room.turnPlayerId === id && (room.game === 'draw' ? 'Drawing' : 'Their turn'),
        player.away ? 'Away' : !player.connected && 'Reconnecting'
      ].filter(Boolean).join(' · ')
      setTextIfChanged(row.details, details)
      row.details.hidden = !details
      row.score.hidden = room.status === 'lobby' || player.score === null
      setTextIfChanged(row.score, player.score + (player.score === 1 ? ' pt' : ' pts'))
      if (viewer.role === 'owner' && !row.remove) {
        // What it means includes the room: the next room's first player has the same id.
        row.remove = guardedButton('Remove', 'games-remove:' + id, opener => askRemove(id, opener), 'danger games-remove',
          { getMeaning: () => 'remove:' + drawn?.room?.id + ':' + id })
        row.right.append(row.remove)
      } else if (viewer.role !== 'owner' && row.remove) {
        guard.unregister(row.remove)
        row.remove.remove()
        row.remove = null
      }
      if (row.remove) {
        setAriaDisabled(row.remove, view.actionBusy)
        const label = spoken(['Remove ', nameOf(player)])
        if (row.remove.getAttribute('aria-label') !== label) row.remove.setAttribute('aria-label', label)
      }
      const there = playersList.children[index]
      if (there !== row.item) playersList.insertBefore(row.item, there ?? null)
    })
  }

  // A game that takes turns, or can be skipped, does so on some of its screens only. Its line and button stay
  // for the whole game, so nothing under a finger moves when the screen changes.
  function renderTurn(room) {
    const playing = room?.status === 'playing'
    const key = playing ? room.id + ':' + room.game : ''
    if (view.kept.key !== key) view.kept = { key, turn: false, skip: false }
    view.kept.turn ||= playing && room.turnPlayerId !== null
    view.kept.skip ||= playing && room.canSkip
    const player = playing && room.players.find(item => item.id === room.turnPlayerId)
    turnLine.hidden = !view.kept.turn
    fill(turnLine, !player ? ['Next turn soon.']
      : room.game === 'draw' ? ['Drawing now: ', nameOf(player)] : [nameOf(player), "'s turn"])

    if (viewer.role !== 'owner') {
      unmountOwnerBar()
      return
    }
    const { skip, end } = mountOwnerBar()
    skip.hidden = !view.kept.skip
    setTextIfChanged(skip, view.kept.turn ? 'Skip turn' : 'Skip this one')
    setAriaDisabled(skip, view.actionBusy || !room?.canSkip)
    setAriaDisabled(end, view.actionBusy)
  }

  // Why the TV can't be asked to open games right now, or ''.
  function startOnTvBlock() {
    if (!view.tv.loaded) return 'Checking the TV…'
    const tv = currentTv()
    if (!tv) {
      return view.tv.failed ? "The TV service isn't answering. Use the TV remote to open Games." : 'Checking the TV…'
    }
    if (!tv.state.actions.includes('game')) return startRefusedText('notListed', 'game')
    if (tv.state.game === 'down') return tvRefusedText('gamesDown')
    if (isGameOnTv(tv)) {
      if (performance.now() < view.openedUntil) return GAMES_OPENING_TEXT
      return since(view.endedAt) < GAMES_CLOSING_MS
        ? 'The game is closing on the TV. Try again in a few seconds.'
        : 'The TV is opening or closing a game. If it stays like this, press Home on the TV remote.'
    }
    const blocked = tvBlockedText(tv)
    if (blocked) return blocked
    return isHafaLive(tv) || tv.state.actions.includes('return') ? '' : tvRefusedText('notLive')
  }

  // What the big button says, and why it can't be pressed.
  function startState({ room, chosen, games }) {
    if (!room) return flow.active ? { text: GAMES_OPENING_TEXT, off: true } : { text: 'Start on the TV', hint: startOnTvBlock() }
    const text = room.status === 'results' && room.game === chosen ? 'Play again' : 'Start game'
    const game = games.find(item => item.id === chosen)
    const here = room.players.filter(player => player.connected).length
    if (!canChoose(game)) return { text, hint: game.title + ' ' + shortReason(game).toLowerCase() + '.' }
    if (!here) return { text, hint: room.players.length ? 'Everyone is away. Open the game on a phone again.' : 'Somebody needs to join first.' }
    if (here < room.needed) return { text, hint: game.title + ' needs ' + players(room.needed) + '.' }
    return { text, off: view.actionBusy }
  }

  function renderStart(state) {
    startBar.hidden = state.room?.status === 'playing'
    if (startBar.hidden) return
    const { text, hint = '', off = false } = startState(state)
    setTextIfChanged(startTitle, gameTitle(state, state.chosen))
    settingsButton.hidden = optionsPanel.hidden
    setTextIfChanged(startButton, text)
    setTextIfChanged(startHint, hint)
    startHint.hidden = !hint
    setAriaDisabled(startButton, off || Boolean(hint) || view.changes.length > 0)
  }

  function renderContent(state) {
    const { room } = state
    if (room && room.status !== 'lobby') forgetOpened()
    checkDialog(room)
    setTextIfChanged(subtitle, !room ? 'Ready to play'
      : room.status === 'lobby' ? 'Scan the code on the TV to join.'
        : gameTitle(state, room.game) + (room.status === 'results' ? ' · Results' : ''))

    guestLinkWrap.hidden = !view.guestUrl || (!room && performance.now() >= view.openedUntil)
    if (view.guestUrl && guestLink.href !== view.guestUrl) guestLink.href = view.guestUrl
    setupNote.hidden = room?.status !== 'playing'

    keepingFocus(playersPanel, () => playerRows.get(room?.players[0]?.id)?.remove, () => {
      renderPlayers(room)
      renderTurn(room)
    })
    renderWall(state)
    renderOptions(state)
    keepingFocus(startBar, null, () => renderStart(state))
  }

  function render() {
    flow.question?.checkExpiry()
    const state = view.configured ? currentState() : null
    // A look that's on its way says more in a moment, so what's there stays until it fails.
    const waiting = !state && view.configured && !view.failed
    drawn = state
    refreshButton.hidden = !view.configured
    subtitle.hidden = !state && !waiting
    if (waiting) setTextIfChanged(subtitle, 'Checking games…')
    setTextIfChanged(notice, !view.configured ? "Games aren't set up on this Hafa TV yet."
      : view.outdated ? GAMES_OUTDATED_TEXT
        : view.serverDown ? "Can't reach Hafa TV. Trying again."
          : "The games service isn't answering. Trying again.")
    notice.hidden = Boolean(state) || waiting
    notice.classList.toggle('inline-error', view.configured && !view.outdated)
    // With nothing to show there's nothing to ask about either. One already sent waits for its answer.
    if (!state && !waiting && !view.dialog?.sent) closeAction(view.dialog)
    keepingFocus(content, null, () => {
      if (!state && !waiting) content.hidden = true
      content.classList.toggle('games-stale', waiting)
      if (!state) return
      content.hidden = false
      renderContent(state)
    })
    renderFeedback()
    guard.syncAll()
  }

  // --- Looking ---

  // A look at the games. 'now' starts a new one even if another is still out.
  async function refreshGames(mode) {
    if (!view.active || !view.configured || (mode !== 'now' && view.refreshing)) return
    const seq = ++view.pollSeq
    const sentAt = performance.now()
    view.refreshing = true
    let data = null
    try {
      data = await api('/api/games')
      if (!view.active || seq !== view.pollSeq) return
    } catch (error) {
      if (!view.active || seq !== view.pollSeq) return
      if (error.message === 'access-denied') {
        cancelStart()
        await onAccessLost()
        return
      }
    } finally {
      if (seq === view.pollSeq) view.refreshing = false
    }
    if (!data) keepFailure({ serverDown: true })
    else {
      if (viewer.role === 'owner' && data.canManage === false) {
        onRoleChange('member')
        closeAction(view.dialog)
      }
      view.configured = Boolean(data.configured)
      view.guestUrl = data.guestUrl ?? null
      if (!data.configured) cancelStart()
      else if (data.available && data.state) {
        keepState(data.state, sentAt, data.stateAge ?? 0)
        if (data.state.room && flow.active) finishStart(flow.runId, GAMES_OPENED_TEXT, 'status')
      } else keepFailure({ outdated: Boolean(data.outdated) })
    }
    render()
  }

  async function refreshTv(mode) {
    const { tv } = view
    if (!view.active || !view.configured || (mode !== 'now' && tv.refreshing)) return
    const seq = ++tv.seq
    const sentAt = performance.now()
    tv.refreshing = true
    let data = null
    try {
      data = await api('/api/tv')
      if (!view.active || seq !== tv.seq) return
    } catch (error) {
      if (!view.active || seq !== tv.seq) return
      if (error.message === 'access-denied') {
        cancelStart()
        await onAccessLost()
        return
      }
    } finally {
      if (seq === tv.seq) tv.refreshing = false
    }
    const state = data?.available ? data.state : null
    // When the server itself can't be reached the last answer stays, and grows old by itself.
    if (data) Object.assign(tv, { state, stateAge: data.stateAge ?? 0, fetchedAt: sentAt })
    tv.loaded = true
    tv.failed = !state
    stepStart(state, sentAt - (data?.stateAge ?? 0))
    render()
  }

  // The TV matters only while there's no room, or while a start is under way.
  const needsTv = () => !view.state?.room || flow.active

  function schedulePoll() {
    if (!view.active || !view.configured) return
    view.timer = setTimeout(() => {
      if (document.visibilityState === 'visible') {
        render()
        void refreshGames()
        if (needsTv()) void refreshTv()
      }
      schedulePoll()
    }, GAMES_POLL_MS)
  }

  main.replaceChildren(header, subtitle, feedbackLine, notice, content)
  enterScreen(heading)
  render()
  void refreshGames()
  void refreshTv()
  schedulePoll()

  return {
    refresh() {
      void refreshGames()
      if (needsTv()) void refreshTv()
    },
    onHashChange() {
      if (flow.question && location.hash !== TV_CONFIRM_HASH) cancelStart({ fromHistory: true, clearMessage: true })
    },
    fallbackFocus: () => refreshButton,
    stop() {
      view.active = false
      clearTimeout(view.timer)
      clearTimeout(view.feedbackTimer)
      clearTimeout(view.shadeTimer)
      cancelStart({ closeDialog: false, fromHistory: true })
      closeAction(view.dialog, { closeDialog: false })
      guard.stop()
    }
  }
}
