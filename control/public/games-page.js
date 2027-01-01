import { cameraRow } from './camera-row.js'
import { farRow } from './far-evening.js'
import { housePeople } from './house-people.js'
import { icon, initial, listCard, listRow, meButton } from './parts.js'
import { can } from './rights.js'
import { qrSvg } from './qr.js'
import { grownBy } from './screen-height.js'
import { BUTTON_STILL_MS, QUICK_STILL_MS, createButtonGuard } from './tap-guard.js'
import {
  TV_CONFIRM_HASH, TV_MAYBE_SENT_TEXT, TV_READING_MAX_AGE_MS, forgetTvQuestion, openTvQuestion, readTvNow,
  setAriaDisabled, setTextIfChanged, tvAskErrorText, tvBlockedText, tvOutcomeText, tvPauseOverText, tvRefusedText
} from './tv-shared.js'

const GAMES_POLL_MS = 1_000
const GAMES_JOIN_POLL_MS = 2_000
const GAMES_STATE_MAX_AGE_MS = 5_000
const GAMES_FEEDBACK_TTL_MS = 8_000
const GAMES_RETURN_WAIT_MS = 45_000
const GAMES_GO_WAIT_MS = 20_000 // how long a start may go unheard of before the page says so
const GAMES_OPENED_MS = 10_000 // from the TV opening a game to its room being there
const GAMES_CLOSING_MS = 20_000 // from a room ending to the TV having left the game
const GAMES_TV_WAIT_MS = 25_000 // how long a tap on Play waits for a TV that isn't ready yet
const GAMES_FAR_WAIT_MS = 1_000 // how long the page waits to hear whether there's a row about family off island
const GAMES_ASK_AGAIN_MS = 1_100 // a little more than the server wants between two asks
const GAMES_ASKS = 4 // how often one tap on Play asks the TV
const GAMES_ENTER_MS = 10_000 // from having a way in to the play page having taken over
const GAMES_CODE_MS = 40_000 // how long a guest's code stays up. It works for a while longer.
const GAMES_OPENED_TEXT = 'Games are on the TV now.'
const GAMES_OPENING_TEXT = 'Opening on the TV…'
const GAMES_ENTERING_TEXT = 'Getting you in…'
const GAMES_AT_HOME_TEXT = 'Games are played on the home Wi-Fi.'
const GAMES_PLAY_TEXT = 'Opens on the TV. This phone is your controller.'
const GAMES_PLAY_WIDE_TEXT = 'Opens on the TV. This device is your controller.'
const GAMES_FRONT_TEXT = 'Opens on the TV. Play in front of the camera.'
const GAMES_CALM_TEXTS = [GAMES_PLAY_TEXT, GAMES_PLAY_WIDE_TEXT, GAMES_FRONT_TEXT]
const GAMES_PAUSED_TEXTS = { asked: 'Paused', choosing: 'Paused. Somebody is choosing a game on the TV.' }
const LEFT_BEHIND = ['game', 'vizioHome']
const GAMES_BACK_TEXT = 'Hafa TV is back. Check the game, then try again.'
const GAMES_CHECKING_TEXT = 'Checking what happened…'
const GAMES_ENDED_TEXT = 'That game already ended.'
const GAMES_PLAYER_LEFT_TEXT = 'That player already left.'
const GAMES_OUTDATED_TEXT = 'Update Hafa TV to use games.'
// What a game is played with, which its card says too. A game server from before says nothing about it.
const GAMES_USES = {
  camera: { icon: 'camera', heading: 'Move: uses the camera', spoken: 'Uses the camera' },
  phones: { icon: 'phone', heading: 'Phones: no camera', spoken: 'Played on phones' }
}
const GAMES_FILTERS = [
  { key: 'all', label: 'All', has: () => true },
  { key: 'camera', label: 'Camera', has: game => game.uses === 'camera' },
  { key: 'phones', label: 'Phones', has: game => game.uses === 'phones' },
  { key: 'alone', label: 'Just me', has: game => game.alone },
  { key: 'little', label: 'Little kids', has: game => game.group === 'little' },
  { key: 'grown', label: 'Teens and adults', has: game => game.group === 'grown' }
]
const GAMES_ANIMALS = [
  'Lion', 'Bear', 'Monkey', 'Elephant', 'Rabbit', 'Frog', 'Owl', 'Penguin', 'Panda', 'Giraffe', 'Tiger', 'Whale'
]

const gamesAnimal = avatar => GAMES_ANIMALS[Number(avatar?.slice('avatar-'.length)) - 1] ?? 'Player'

const gameById = (state, id) => state?.games.find(game => game.id === id)
const gameTitle = (state, id) => gameById(state, id)?.title ?? 'A game'

const players = count => count + (count === 1 ? ' player' : ' players')
const seatsText = ({ plays, min, max }) => plays ?? (min === max ? players(min) : min + ' to ' + players(max))
// null when there's none anywhere.
const pictureOf = ({ id, picture }) => picture === undefined ? '/game-icons/' + id + '.svg' : picture

// A game's picture, or its first letter. It's drawn again when its address changes: a new one may come a moment later.
function drawPicture(node, picture, game) {
  const address = pictureOf(game)
  if (picture.dataset.address === String(address)) return
  picture.dataset.address = address
  const letter = (game.title ?? 'G').slice(0, 1)
  if (!address) return void (picture.textContent = letter)
  const image = node('img')
  image.alt = ''
  image.draggable = false
  image.width = image.height = 96
  image.addEventListener('error', () => { if (picture.dataset.address === String(address)) picture.textContent = letter })
  image.src = address
  picture.replaceChildren(image)
}

function shortReason(game) {
  if (game.why === 'players') return 'Needs ' + players(game.min)
  if (game.why === 'words') return 'Needs words'
  if (game.why === 'far') return 'Not off island'
  return 'Needs ' + (game.short?.what ?? 'photos')
}

function refusalText(error, what, state) {
  const chosen = gameById(state, state?.chosen)
  if (error.status === undefined) return (error.reason ?? 'Can’t reach Hafa TV.') + ' This may not have gone through.'
  switch (error.message) {
    case 'no-room': return GAMES_ENDED_TEXT
    // Another room's id gets the same word as an old stage. Remove and End name only the room.
    case 'stage-changed': return what === 'play' ? 'Someone started another game first.' : what === 'enter' ? 'A new game just began. Tap again.' : what === 'remove' || what === 'end' ? GAMES_ENDED_TEXT : 'The game moved on before that tap arrived.'
    case 'game-changed': return what === 'start'
      ? 'Someone chose another game first. Check the game, then start.'
      : 'Someone chose another game first. That setting wasn’t changed.'
    case 'needs-players': return chosen ? chosen.title + ' needs ' + players(chosen.min) + '.' : 'More players need to join first.'
    case 'needs-photos': return (chosen?.title ?? 'This game') + ' needs ' + (chosen?.short?.what ?? 'photos') + '.'
    case 'needs-words': return (chosen?.title ?? 'This game') + ' needs words.'
    case 'needs-far': return (chosen?.title ?? 'This game') + ' can’t be played while family off island is in.'
    case 'game-problem': return 'That game had a problem. Choose another one.'
    case 'not-now': return 'That can’t be done right now.'
    case 'unknown-setting': return 'That option isn’t available.'
    case 'unknown-player': return GAMES_PLAYER_LEFT_TEXT
    case 'slow-down': return 'Wait a minute and try again.'
    case 'games-unavailable': return 'The games service isn’t answering. Try again in a moment.'
    case 'games-outdated': return GAMES_OUTDATED_TEXT
    default: return what === 'enter' ? 'This phone didn’t get in. Try again.' : 'Couldn’t update the game. Try again.'
  }
}

// A way into the room for this phone. Several phones may come at once, and the games take only a few questions at a
// time. So once more.
export async function askPass(api, room) {
  const ask = () => api('/api/games/pass', { room, guest: false })
  try { return await ask() } catch (error) {
    if (error.message !== 'games-unavailable') throw error
    await new Promise(resolve => setTimeout(resolve, 500))
    return ask()
  }
}

export function gamesScreen({
  main, node, box, button, panel, api, enterScreen, viewer, openModal, closeModal, dismissDialog, setDialogBusy, onAccessLost, toast, isShown, awake, openThisPhone, visit, news, openEvening
}) {
  forgetTvQuestion('/games')

  // Here the settings stand beside the games. On anything smaller they're in the sheet.
  const small = window.matchMedia?.('(max-width: 69.99em)')

  const view = {
    active: true,
    loaded: false,
    configured: Boolean(viewer.games),
    outdated: false,
    failed: false, // the last look at the games got no answer about them
    serverDown: false,
    guestUrl: null,
    passes: false, // whether the game server lets this phone in without the letters
    seat: null, // the player this phone is in the room
    now: null, // { camera, paused, rest }, or null with a game server that can't change games or pause one
    entering: null, // this phone is on its way into the room, or only `play`, a game it starts there: { sent, timer, play }
    guestCode: { key: '', at: -Infinity, pass: null, asking: false },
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
    dialog: null,
    openedUntil: 0,
    endedAt: -Infinity, // when this page saw a room end
    kept: { key: '', turn: false, skip: false },
    tv: { loaded: false, failed: false, state: null, stateAge: 0, fetchedAt: 0, seq: 0, refreshing: false }
  }

  // What's on the page now. A tap acts on this, never on something newer that nobody has seen yet.
  let drawn = null

  const guard = createButtonGuard({ main, showWaits: true })

  function guardedButton(text, key, onActivate, className, { getMeaning, pinned, stillMs, onEarly } = {}) {
    const control = node('button', text, className)
    control.type = 'button'
    control.dataset.control = key
    guard.register(control, { key, getMeaning, onActivate, pinned, stillMs, onEarly })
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

  let said = null // The toast that says `view.feedback`.

  // `text` is words, or a list of words and names. An error is over once the room is another one or at another
  // point than `room`. An `away` one, about a service that didn't answer, is over as soon as it does.
  function setFeedback(text, tone = 'status', { sticky = false, away = false, room = roomNow(view.state) } = {}) {
    clearTimeout(view.feedbackTimer)
    const before = said
    said = null
    const feedback = view.feedback = text ? { parts: [text].flat(), tone, sticky, away, room, at: performance.now() } : null
    if (!text) return before?.close()
    if (!sticky) view.feedbackTimer = setTimeout(() => { if (view.feedback === feedback) setFeedback('') }, GAMES_FEEDBACK_TTL_MS)
    if (!isShown()) return // Another screen is up. It isn't about that one.
    said = toast({
      text: feedback.parts, tone: tone === 'error' ? 'bad' : 'info', stays: true,
      onClose() {
        if (view.feedback !== feedback) return
        view.feedback = said = null
        clearTimeout(view.feedbackTimer)
      }
    })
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
      if (view.entering) void enterRoom()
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
    phase: 'idle', // waiting-tv, asking-return, confirm-return, return-go, waiting-live, asking-game, game-go
    opener: null,
    until: 0, // how long it may wait for the TV
    notBefore: 0,
    readAfter: -Infinity, // a look at the TV from before this says nothing any more
    leftGame: false, // whether the TV has been seen away from the game page it showed at first
    asks: 0,
    retried: false,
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
    const opened = message === GAMES_OPENED_TEXT
    if (opened) view.openedUntil = performance.now() + GAMES_OPENED_MS
    const game = opened && view.state ? gameById(view.state, chosenNow(view.state)) : null
    if (game && !needsMe(game)) return goIn(game.id)
    if (opened && canEnter()) return goIn()
    setFeedback(message, tone, options)
    render()
    if (opened && isShown()) window.scrollTo(0, 0) // To the way in.
  }

  // --- This phone into the room, as a controller ---

  // The games have only a home address. A game server from before the passes wants the four letters.
  const canEnter = () => view.passes && Boolean(view.guestUrl) && viewer.place !== 'away'

  // Whether a phone is needed for it. Not for what's played in front of the house's camera: then this page stays what it
  // is, a remote control.
  const needsMe = game => game?.uses !== 'camera' || !view.now?.camera

  // Whether those who are here are enough to begin it, whatever this phone does.
  const isEnough = (room, game) => !needsMe(game) || room.players.filter(player => player.connected).length >= game.min

  function stopEntering() {
    clearTimeout(view.entering?.timer)
    view.entering = null
  }

  // Goes in now, or as soon as the room is there. With `play` it starts that game there and stays out.
  function goIn(play = null) {
    stopEntering()
    view.entering = { sent: false, play }
    waitToEnter()
    setFeedback('')
    render()
    void enterRoom()
  }

  // The play page takes over long before this. If not, the button works again.
  function waitToEnter() {
    clearTimeout(view.entering.timer)
    view.entering.timer = setTimeout(() => {
      const { play } = view.entering
      stopEntering()
      setFeedback(play ? 'The game didn’t start. Tap Play again.' : 'This phone didn’t get in. Tap Play again.', 'error')
      render()
    }, GAMES_ENTER_MS)
  }

  async function enterRoom() {
    const { entering } = view
    if (!entering || entering.sent || !view.state?.room) return
    entering.sent = true
    const { room } = view.state
    render()
    while (view.changing) await new Promise(resolve => setTimeout(resolve, 20)) // The game somebody just tapped comes first.
    if (view.entering !== entering) return
    if (entering.play) {
      stopEntering()
      return void await play(entering.play)
    }
    try {
      const { pass } = await askPass(api, room.id)
      if (view.entering !== entering || !view.active) return
      waitToEnter()
      // Behind the #, so it's never in a request or a log. The play page takes it out of its address at once.
      location.assign(view.guestUrl + '#pass=' + pass)
    } catch (error) {
      if (view.entering !== entering || !view.active) return
      stopEntering()
      if (error.message === 'access-denied') await onAccessLost()
      else showRefusal(error, 'enter')
      render()
    }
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

  // A tap on Play always counts. What the TV is still busy with, it waits for.
  function beginStartOnTv(opener) {
    if (!view.active || flow.active || view.actionBusy || drawn?.room !== null) return
    Object.assign(flow, idle, { active: true, opener, until: performance.now() + GAMES_TV_WAIT_MS })
    waitForTv(++flow.runId)
  }

  // After a refusal the next ask is with a later look at the TV, not at once: it would only be refused again.
  function waitForTv(runId, { refused = false } = {}) {
    if (!isRun(runId)) return
    if (refused) flow.notBefore = performance.now() + GAMES_ASK_AGAIN_MS
    clearTimeout(flow.waitTimer)
    flow.phase = 'waiting-tv'
    flow.waitTimer = setTimeout(() => finishStart(runId, startBlock()?.text ?? tvRefusedText('busy')), flow.until - performance.now())
    showOpening()
    whenTvReady(runId)
  }

  function whenTvReady(runId) {
    if (performance.now() < flow.notBefore) return
    if (flow.readAfter > -Infinity) {
      const age = view.tv.loaded ? currentTv()?.readingAge ?? null : null
      if (age === null || performance.now() - age < flow.readAfter) return
    }
    const block = startBlock()
    if (block?.lasts) finishStart(runId, block.text)
    else if (block) showOpening(block.waiting ?? GAMES_OPENING_TEXT)
    else if (isHafaLive(currentTv())) void askGameAndGo(runId, { mayReturn: true })
    else void askReturnForGame(runId)
  }

  // Somebody else was a moment earlier, or the TV hadn't finished. Only as often as the server lets a phone ask.
  function mayWaitFor(why) {
    return ['busy', 'alreadyOpen', 'tooSoon', 'gamesDown'].includes(why) && flow.asks < GAMES_ASKS && performance.now() < flow.until
  }

  async function askReturnForGame(runId) {
    if (!isRun(runId)) return
    flow.phase = 'asking-return'
    flow.asks += 1
    const askSentAt = performance.now()
    showOpening()
    const reply = await askTv(runId, '/api/games/tv/return')
    if (!reply) return
    if (reply.refused && reply.refused !== 'alreadyOpen') {
      if (mayWaitFor(reply.refused)) return waitForTv(runId, { refused: true })
      finishStart(runId, startRefusedText(reply.refused, 'return'))
      void refreshTv()
      return
    }
    // Hafa TV came back on while asking, so there's nothing to return from.
    if (reply.refused || !reply.ticket.question) {
      await askGameAndGo(runId)
      return
    }
    const { ticket } = reply
    // A game's page that nobody is behind any more, or Vizio's own Home: nothing is on that anybody could lose.
    if (LEFT_BEHIND.includes(ticket.on)) {
      await sendStartGo(ticket, runId, 'return')
      return
    }
    setFeedback('')
    flow.phase = 'confirm-return'
    render()
    flow.question = openTvQuestion({
      ticket, askSentAt, opener: flow.opener, target: 'game', path: '/games', keyPrefix: 'games-confirm',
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

  async function askGameAndGo(runId, { mayReturn = false } = {}) {
    if (!isRun(runId)) return
    clearTimeout(flow.waitTimer)
    flow.phase = 'asking-game'
    flow.asks += 1
    showOpening()
    const reply = await askTv(runId, '/api/tv/game', 'Games didn’t open. Try again in a few seconds.')
    if (!reply) return
    if (reply.refused) {
      if (reply.refused === 'notLive' && mayReturn && view.tv.state?.actions.includes('return')) {
        await askReturnForGame(runId)
        return
      }
      if (mayWaitFor(reply.refused)) {
        void refreshTv()
        return waitForTv(runId, { refused: true })
      }
      finishStart(runId, reply.refused === 'notLive' && !mayReturn
        ? 'Hafa TV didn’t stay open. Try again once Hafa TV is on.'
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
        : 'Phones can’t open games on this TV yet. Somebody who can manage can turn that on.'
    }
    return tvRefusedText(why) || (what === 'game' ? 'Games didn’t open. Try again in a few seconds.' : tvOutcomeText('notSent'))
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
      const { result } = await api('/api/games/tv/go', { ticket: ticketId })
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
    } else if (what === 'game' && (outcome === 'unconfirmed' || outcome === 'busy') && !flow.retried && flow.asks < GAMES_ASKS) {
      // The TV was slow to show its page, or somebody else's turn came first. Once more, without anybody tapping again.
      Object.assign(flow, { retried: true, until: performance.now() + GAMES_TV_WAIT_MS, readAfter: performance.now() })
      void refreshTv()
      waitForTv(runId)
    } else {
      const text = what === 'game' && outcome === 'notSent'
        ? 'Games didn’t open. Try again in a few seconds.'
        : what === 'game' && outcome === 'throughHome' ? TV_MAYBE_SENT_TEXT : tvOutcomeText(outcome)
      finishStart(runId, text + tvPauseOverText(result))
    }
  }

  function waitForHafaLive(runId) {
    clearTimeout(flow.waitTimer)
    Object.assign(flow, { phase: 'waiting-live', leftGame: false })
    flow.waitTimer = setTimeout(() => {
      finishStart(runId, 'Hafa TV didn’t come back in time. Try again once Hafa TV is on.')
    }, GAMES_RETURN_WAIT_MS)
    showOpening()
    void refreshTv()
  }

  // Every look at the TV may move the start along.
  function stepStart(state, readAt) {
    if (!flow.active) return
    const { runId } = flow
    if (!state && flow.phase === 'waiting-tv') return whenTvReady(runId)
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
    if (flow.phase === 'waiting-tv') return whenTvReady(runId)
    if (flow.phase !== 'waiting-live') return
    const fresh = reading.age !== null && reading.age <= TV_READING_MAX_AGE_MS
    // Right after Return the TV may still report the page it's leaving. A room that opens is seen by itself.
    const onGame = reading.on === 'game' || state.game === 'on'
    if (onGame && !flow.leftGame) return
    if (!['unknown', 'unreachable'].includes(reading.on)) flow.leftGame = true
    if (onGame) {
      finishStart(runId, GAMES_OPENED_TEXT, 'status')
      void refreshGames()
    } else if (reading.on === 'needsPairing') {
      finishStart(runId, tvRefusedText('needsPairing'))
    } else if (fresh && reading.on === 'off') {
      finishStart(runId, 'The TV turned off. Games weren’t started.')
    } else if (fresh && reading.on === 'otherInput') {
      finishStart(runId, 'The TV switched to another input. Games weren’t started.')
    } else if (fresh && reading.on === 'app' && reading.app) {
      finishStart(runId, 'Someone opened ' + reading.app + '. Games weren’t started.')
    } else if (last && last.id !== flow.returnTicketId && last.id !== flow.prevLastId &&
        last.what !== 'return' && last.what !== 'game') {
      finishStart(runId, 'Someone else used the TV. Games weren’t started.')
    } else if (fresh && reading.on === 'hafaTV' && state.live && !busy) {
      void askGameAndGo(runId)
    }
  }

  // --- Choosing, and running a game ---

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
        // Still here means the switch was off for a moment only. It's a refusal like any other then.
        if (!view.active) return null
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

  // That game now, whatever is on. This phone goes along if it's one of the players, or if they're too few without it.
  // `seen` is what was on the page then: nothing that began since is stopped. A game for more phones than there are is only
  // chosen, and then the TV shows how to join. What was on stops first, so a refusal changes nothing.
  async function play(id, { seen = view.state, dialog } = {}) {
    const { room } = seen
    const game = gameById(seen, id)
    const enough = isEnough(room, game)
    const goesIn = needsMe(game) && canEnter() && (Boolean(view.seat) || !enough)
    const at = { room: room.id, stage: room.stage }
    const ok = enough ? await act('play', { game: id, ...at }, game.title + ' started.', dialog)
      : await act('choose', { game: id }, game.title + ' is next.', dialog, room.status === 'playing' && ['stop', { game: room.game, ...at }])
    if (ok && goesIn) goIn()
  }

  // `first` is a write before it. That one may come too late: the game it would stop is over.
  async function act(command, payload, done, dialog, first) {
    if (!view.active || view.actionBusy) return
    view.actionBusy = true
    if (dialog) holdDialog(dialog)
    render()
    try {
      let reply = first ? await sendWrite(...first) : null
      if (first && !reply) return
      if (!reply?.error || reply.error.message === 'not-now') reply = await sendWrite(command, payload)
      if (!reply) return
      // What it is now is asked for, before anything here says so.
      if (view.now && !reply.error) await refreshGames('now')
      if (!view.active) return
      if (dialog) closeAction(dialog)
      if (reply.error) return void showRefusal(reply.error, command)
      setFeedback(done)
      // On a phone Start is a screen or more below what a game shows.
      if (['start', 'play'].includes(command) && isShown()) window.scrollTo(0, 0)
      return true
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
  // `words` says it anew when what it's about has changed.
  function askFirst({ opener, room, playerId = null, title, text, label, keep = 'Cancel', look = 'danger', sending, key, command, payload, done, run, game = null, words }) {
    if (!view.active || view.actionBusy) return
    closeAction(view.dialog)
    const heading = fill(node('h2'), title)
    heading.id = 'dialog-title'
    const actions = node('div', '', 'actions')
    const dialog = { room, playerId, sending, sent: false, game: command === 'stop' ? payload.game : game, words }
    dialog.cancel = guardedButton(keep, key + '-cancel', () => { if (!dialog.sent) closeAction(dialog) })
    dialog.confirm = guardedButton(label, key + '-confirm', () => {
      if (view.dialog !== dialog || dialog.sent) return
      void (run ? run(dialog) : act(command, payload, done, dialog))
    }, look)
    actions.append(dialog.cancel, dialog.confirm)
    const copy = fill(node('p'), text)
    dialog.write = ({ title, text, label, keep }) => {
      fill(heading, title)
      fill(copy, text)
      setTextIfChanged(dialog.confirm, label)
      setTextIfChanged(dialog.cancel, keep)
    }
    dialog.content = box(heading, copy, actions)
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
      title: ['Back to photos?'], text: ['This closes the games on the TV for everyone.'],
      label: 'Back to photos', sending: 'Closing…', key: 'games-end-game',
      command: 'end', payload: { room: drawn.room.id }, done: 'The TV goes back to the photos.'
    })
  }

  // One short question, and only while a round is on. Everybody in the room comes along. Nothing is sent before it's
  // answered. When the game ends under it there's nothing left to stop, and it only asks about the new one.
  function askSwitch(id, opener) {
    const { room } = drawn
    const words = state => {
      const game = gameById(state, id)
      const on = state.room.status === 'playing'
      const enough = isEnough(state.room, game)
      return {
        title: [on ? 'Stop ' + gameTitle(state, room.game) + ' and play ' + game.title + '?' : 'Play ' + game.title + '?'],
        text: [(on ? '' : gameTitle(state, room.game) + ' is over. ') +
          (enough ? 'Everybody in the room comes along.' : game.title + ' needs ' + players(game.min) + ' with phones. The TV shows how to join.')],
        label: (enough ? 'Play ' : 'Open ') + game.title, keep: on ? 'Keep playing' : 'Cancel'
      }
    }
    askFirst({
      opener, room: room.id, game: room.game, words, ...words(drawn), look: 'primary', sending: 'Starting…', key: 'games-switch',
      run: dialog => play(id, { seen: drawn, dialog })
    })
  }

  function askStop(opener) {
    const room = drawn?.room
    if (room?.status !== 'playing') return
    const title = gameTitle(drawn, room.game)
    askFirst({
      opener, room: room.id,
      title: ['Stop ' + title + '?'], text: ['The TV shows the games again.'],
      label: 'Stop the game', keep: 'Keep playing', sending: 'Stopping…', key: 'games-stop-game',
      command: 'stop', payload: { game: room.game, room: room.id, stage: room.stage }, done: title + ' stopped.'
    })
  }

  function checkDialog(room) {
    const { dialog } = view
    if (!dialog || dialog.sent) return
    const sameRoom = room?.id === dialog.room
    if (sameRoom && dialog.words) {
      if (room.status !== 'playing' || room.game === dialog.game) return dialog.write(dialog.words(drawn))
      closeAction(dialog)
      return setFeedback(gameTitle(drawn, room.game) + ' is on now.')
    }
    if (sameRoom && dialog.game && (room.status !== 'playing' || room.game !== dialog.game)) {
      closeAction(dialog)
      return setFeedback(GAMES_ENDED_TEXT)
    }
    if (sameRoom && (!dialog.playerId || room.players.some(player => player.id === dialog.playerId))) return
    closeAction(dialog)
    setFeedback(sameRoom ? GAMES_PLAYER_LEFT_TEXT : GAMES_ENDED_TEXT, 'error')
  }

  // --- The page, built once. Every update changes only what's different, so taps, focus and scroll stay put. ---

  const heading = node('h1', 'Play')
  const header = node('div', '', 'heading')
  header.append(heading, meButton(viewer, openThisPhone))
  const checking = node('p', 'Checking games…')
  const noticeText = node('p')
  const notice = node('div', '', 'empty-state games-unavailable')
  notice.role = 'status'
  notice.append(icon('games'), noticeText)

  // The room: what's on, who's in it, and the way in. Only what somebody may tap while it goes on is at its top,
  // so players who come and go never move a button.
  const roomPicture = node('span', '', 'games-picture games-room-picture')
  const roomTitle = node('h2')
  const roomStatus = node('p', '', 'games-room-status')
  const roomWords = node('div', '', 'games-room-words')
  roomWords.append(roomTitle, roomStatus)
  const endButton = guardedButton('Back to photos', 'games-end', askEnd, 'games-end', { getMeaning: () => 'end:' + drawn?.room?.id })
  const roomHead = node('div', '', 'games-room-head')
  roomHead.append(roomPicture, roomWords, endButton)

  const turnLine = node('p', '', 'games-turn')
  const skipButton = guardedButton('Skip', 'games-skip', () => {
    const room = drawn?.room
    if (room?.canSkip) void act('skip', { room: room.id, stage: room.stage }, 'Skipped.')
  }, 'games-skip', { getMeaning: () => 'skip:' + drawn?.room?.id + ':' + drawn?.room?.stage })

  // What's useful while a game is on, and after it, for a page that isn't in the game.
  const pauseButton = guardedButton('Pause', 'games-pause', () => {
    const room = drawn?.room
    if (room?.status !== 'playing') return
    const on = { game: room.game, room: room.id }
    void (view.now?.paused ? act('go-on', on, 'The game goes on.') : act('pause', on, 'Paused.'))
  }, '', { getMeaning: () => 'pause:' + drawn?.room?.id + ':' + drawn?.room?.game + ':' + Boolean(view.now?.paused) })
  // To the games. Nothing stops by looking at them.
  const anotherButton = guardedButton('Another game', 'games-another', () => {
    setup.scrollIntoView?.({ block: 'start' })
    filterButtons.get('all').focus({ preventScroll: true })
  })
  const stopButton = guardedButton('Stop the game', 'games-stop', askStop, '', { getMeaning: () => 'stop:' + drawn?.room?.id + ':' + drawn?.room?.game })
  const controls = node('div', '', 'games-controls')
  controls.append(pauseButton, anotherButton, stopButton)
  controls.hidden = true

  // The code on the TV holds the room's four letters. This page never learns those. Its own code holds a pass for one
  // guest, and a new one comes up when it's used or old. With a game server from before the passes it's only the address.
  const joinCode = node('div', '', 'games-join-code')
  let joinCodeText = ''
  const joinHint = node('p', '', 'details')
  // A plain link, there before it's tapped: iPhones block one opened after a wait.
  const guestLink = node('a', 'Play on this phone', 'button-link games-play-link')
  guestLink.target = '_blank'
  guestLink.rel = 'noopener noreferrer'
  const guestLinkWrap = node('div', '', 'games-guest-wrap')
  guestLinkWrap.append(guestLink)
  // The games have only a home address, so this link and the code on the TV work there.
  if (viewer.place === 'away') guestLinkWrap.append(node('p', 'Phones join on the home Wi-Fi.', 'details'))
  const join = node('div', '', 'games-join')
  join.append(joinCode, joinHint, guestLinkWrap)

  const playersHeading = node('h3', 'Players')
  const playersEmpty = node('p', 'No players yet.', 'details')
  const playersList = node('ul', '', 'rows games-players')
  const playersBox = node('div', '', 'games-players-box')
  playersBox.append(playersHeading, playersEmpty, playersList)
  const roomPanel = panel(roomHead, turnLine, controls, skipButton, join, playersBox)
  roomPanel.classList.add('games-room')
  const playerRows = new Map()

  // Choosing a game, also the next one while another is on.
  let filter = 'all'
  const filters = node('div', '', 'games-filters')
  filters.setAttribute('role', 'group')
  filters.setAttribute('aria-label', 'Which games to show')
  const filterButtons = new Map(GAMES_FILTERS.map(({ key, label }) => {
    const control = button(label, () => {
      filter = key
      renderFilters()
      control.scrollIntoView?.({ block: 'nearest', inline: 'center' }) // It may be half behind the edge.
    }, 'games-filter')
    control.dataset.control = 'games-filter:' + key
    filters.append(control)
    return [key, control]
  }))
  const nextHeading = node('h2', 'Next game')
  const nextNote = node('p', 'Changes apply to the next game.', 'details')
  const nextSettings = guardedButton('', 'games-next-settings', openSettings, 'games-next-settings')
  const setupNote = node('div', '', 'games-next')
  const nextWords = node('div')
  nextWords.append(nextHeading, nextNote)
  setupNote.append(nextWords, nextSettings)
  const wall = node('div', '', 'games-wall')
  const cards = new Map()
  let sections = [] // { section, games }: one with the camera, one with phones
  let wallGames = [] // What the wall shows, also while a look takes long.
  let wallKey = ''
  const optionsHeading = node('h2')
  const optionsList = node('div', '', 'games-options-list')
  const optionsPanel = node('div', '', 'games-options')
  optionsPanel.append(optionsHeading)
  const optionRows = new Map() // key -> value -> button
  let optionsKey = ''

  const sheetHeading = node('h2')
  sheetHeading.id = 'dialog-title'
  const sheetDone = guardedButton('Done', 'games-settings-done', () => closeModal(settingsSheet), 'primary')
  const settingsSheet = box(sheetHeading, sheetDone)
  settingsSheet.classList.add('games-settings-sheet')

  function placeOptions() {
    if (small?.matches) settingsSheet.insertBefore(optionsList, sheetDone)
    else {
      closeModal(settingsSheet)
      optionsPanel.append(optionsList)
    }
  }
  function onSize() {
    placeOptions()
    render()
  }
  placeOptions()
  small?.addEventListener('change', onSize)

  function openSettings(opener) {
    if (!drawn || !optionRows.size) return
    guard.own(() => openModal(opener, settingsSheet, {
      focus() {
        sheetHeading.tabIndex = -1
        sheetHeading.focus({ preventScroll: true })
      }
    }))
  }

  const startTitle = node('p', '', 'games-start-title')
  const startMark = node('span', '', 'games-start-mark')
  const startName = node('div', '', 'games-start-name')
  startName.append(startMark, startTitle)
  const settingsText = node('span', '', 'games-settings-text')
  const settingsButton = guardedButton('', 'games-settings', openSettings, 'games-settings-button', { pinned: true })
  settingsButton.append(settingsText, node('span', 'Change', 'games-settings-change'))
  const whoIsIn = node('p', '', 'games-in')
  const whoPictures = node('span', '', 'games-in-pictures')
  whoPictures.setAttribute('aria-hidden', 'true')
  const whoCount = node('span', '', 'games-in-count')
  whoIsIn.append(whoPictures, whoCount)
  let whoKey = ''
  const startHint = node('p', '', 'details games-start-hint')
  // Play is always the same tap: this phone goes into the game that's on the bar. So it counts however soon it comes.
  const isPlay = state => !state?.room || canEnter()
  const startMeaning = () => isPlay(drawn) ? 'play' : startOthersMeaning()
  const startOthersMeaning = () => 'start:' + [drawn?.chosen, drawn?.room?.id, drawn?.room?.status, drawn?.room?.stage].join(':')
  // A pick that came too soon after the page changed didn't count, and the page said so. Whoever goes on to Play means
  // the game they picked, so that tap only says which game it is.
  let missed = null
  function pickMissed() {
    const waits = missed !== null && view.feedback === missed
    missed = null
    if (waits) setFeedback('Tap again to play ' + gameTitle(drawn, chosenNow(drawn)) + '.')
    return waits
  }
  function startForOthers() {
    const { room, chosen } = drawn ?? {}
    if (!room || room.status === 'playing') return
    void act('start', { game: chosen, room: room.id, stage: room.stage }, gameTitle(drawn, chosen) + ' started.')
  }
  const startButton = guardedButton('Play', 'games-start', opener => {
    if (!drawn || view.entering || pickMissed()) return
    const game = gameById(drawn, chosenNow(drawn))
    if (!drawn.room) beginStartOnTv(opener)
    else if (view.now && canEnter() && isEnough(drawn.room, game) && (view.seat || !needsMe(game))) void play(game.id, { seen: drawn })
    else if (canEnter()) goIn()
    else startForOthers()
  }, 'primary games-start', { getMeaning: startMeaning, pinned: true, stillMs: () => isPlay(drawn) ? QUICK_STILL_MS : BUTTON_STILL_MS })
  // For whoever looks after the TV and doesn't play along. A phone that's in begins the game in there.
  const othersButton = guardedButton('Play without me', 'games-start-others', () => { if (!pickMissed()) startForOthers() }, 'games-start-others',
    { getMeaning: startOthersMeaning, pinned: true })
  othersButton.hidden = true
  // Into the game that's on, for a phone that's in it or may come in. Never in place of what somebody tapped.
  const backButton = guardedButton('Back to the game', 'games-back', () => { if (drawn?.room && !view.entering) goIn() }, 'games-start-others',
    { getMeaning: () => 'back:' + drawn?.room?.id, pinned: true })
  backButton.hidden = true
  const startButtons = node('div', '', 'games-start-buttons')
  startButtons.append(startButton, othersButton, backButton)
  const startWords = node('div', '', 'games-start-words')
  startWords.append(startName, settingsButton)
  const startLine = node('div', '', 'games-start-line')
  startLine.append(startWords, whoIsIn)
  const startBar = node('div', '', 'games-bar')
  startBar.append(startLine, startButtons, startHint) // On a phone the hint shows on top, so it pushes nothing away.

  // The house's camera, above the games. Until its first answer the page waits a moment, as for the family off island.
  const camera = cameraRow({ api, awake, viewer, openModal, closeModal, onAccessLost, onChange: () => { if (farWaits) render() } })
  const people = housePeople({ api, awake, viewer, openModal, closeModal, onAccessLost, toast })
  const side = node('div', '', 'games-side')
  side.append(optionsPanel, startBar)
  const setup = node('div', '', 'games-setup')
  setup.append(setupNote, people.place, camera.place, filters, wall)
  const content = node('div', '', 'games-content')
  content.append(roomPanel, setup, side)

  // On a phone the bar lies over the page. With large letters or a low screen it would cover too much, so it ends the
  // page instead. At least one line of hint counts, so a short one that comes later moves nothing.
  function fitBar() {
    if (!startBar.offsetHeight) return
    const px = value => parseFloat(value) || 0
    const line = px(getComputedStyle(startHint).lineHeight)
    const missing = startHint.hidden ? px(getComputedStyle(startBar).rowGap) + line : Math.max(0, line - startHint.offsetHeight)
    const height = startBar.offsetHeight + missing
    content.classList.toggle('games-bar-still', height > (document.documentElement.clientHeight - grownBy()) / 3)
  }
  const barSize = window.ResizeObserver && new window.ResizeObserver(fitBar)
  barSize?.observe(startBar)
  barSize?.observe(document.documentElement)
  window.addEventListener?.('resize', fitBar)
  notice.hidden = content.hidden = true

  // Family off island: one quiet row, in its place before anything can be tapped, so it moves nothing.
  const farPlace = node('div', '', 'games-far')
  farPlace.hidden = true
  let farKey = ''
  let farWaits = true // Until the first answer, or a moment without one.
  const farTimer = setTimeout(() => {
    farWaits = false
    render()
  }, GAMES_FAR_WAIT_MS)
  function renderFar() {
    const wanted = farRow(news().far, viewer)
    const key = JSON.stringify(wanted)
    farPlace.hidden = !wanted || content.hidden
    if (key === farKey) return
    farKey = key
    const hadFocus = farPlace.contains(document.activeElement)
    if (!wanted) farPlace.replaceChildren()
    else {
      const row = listRow({ picture: 'away', title: wanted.title, details: wanted.details, onTap: wanted.opens && (event => openEvening(event.currentTarget)) })
      if (wanted.opens) row.dataset.control = 'games-far'
      row.classList.toggle('games-far-calls', Boolean(wanted.calls))
      farPlace.replaceChildren(listCard(row))
      if (hadFocus && wanted.opens) return row.focus({ preventScroll: true })
    }
    if (hadFocus) heading.focus({ preventScroll: true })
  }

  // --- Drawing ---

  // Runs `update`, and if that took the focused control away, moves focus to `next()` or the heading.
  function keepingFocus(area, next, update) {
    if (!area.contains(document.activeElement)) {
      update()
      return
    }
    update()
    for (let element = document.activeElement; ; element = element.parentElement) {
      if (!element || element.hidden) break
      if (element === main || element === settingsSheet) return
    }
    ;(next?.() ?? heading).focus({ preventScroll: true })
  }

  function setPressed(button, on) {
    if (button.getAttribute('aria-pressed') !== String(on)) button.setAttribute('aria-pressed', String(on))
  }

  // Camera or phone, to see and to hear.
  function drawUses(mark, uses) {
    if (mark.dataset.uses === uses) return
    mark.dataset.uses = uses
    mark.replaceChildren(icon(GAMES_USES[uses].icon), node('span', GAMES_USES[uses].spoken + '. ', 'sr-only'))
  }

  function buildCard({ id, title }) {
    const picture = node('span', '', 'games-picture')
    const tick = node('span', '', 'games-card-tick')
    tick.append(icon('check'))
    const mark = node('span', '', 'games-card-mark')
    const details = node('span', '', 'games-card-details')
    const line = node('span', '', 'games-card-line')
    line.append(mark, details)
    const missing = node('span', '', 'games-card-missing')
    const card = guardedButton('', 'games-choose:' + id, opener => {
      const game = gameById(drawn, id)
      if (!game) return
      if (!canChoose(game)) return tellMissing(game, opener)
      const { room } = drawn
      if (view.now && room?.status === 'playing' && room.game !== id) askSwitch(id, opener)
      else void change('choose', { game: id }, 'choose')
    }, 'games-card', {
      getMeaning: () => 'choose:' + id + ':' + canChoose(gameById(drawn, id) ?? {}),
      stillMs: () => QUICK_STILL_MS, // Not later than Play, or the game from before would start.
      onEarly() {
        if (chosenNow(drawn) === id) return
        setFeedback(['Too quick. Tap ' + title + ' again.'])
        missed = view.feedback
      }
    })
    card.append(picture, node('span', title, 'games-card-title'), line, missing, tick)
    return { card, picture, mark, details, missing }
  }

  // What a game still needs, and for whoever may do something about it the way there.
  function tellMissing({ id, title }, opener) {
    const heading = node('h2')
    heading.id = 'dialog-title'
    heading.tabIndex = -1
    const content = box()
    function draw() {
      const game = gameById(view.state, id)
      const photos = game?.why === 'photos'
      const mayAdd = photos && can(viewer, 'photos')
      heading.textContent = game && !canChoose(game) ? needsText(game).slice(0, -1) : title + ' can be played now'
      const words = !game || canChoose(game) ? 'Close this and tap it again.'
        : game.why === 'far' ? 'It’s only for the living room. Choose another game, or play it once off island is closed.'
          : !photos ? 'Its words are missing on Hafa TV. Choose another game for now.'
          : 'There aren’t enough photos chosen for the games yet. ' + (mayAdd ? 'You can choose some now.' : 'Somebody who can edit photos can choose some.')
      const actions = node('div', '', 'actions')
      actions.append(button('Close', () => closeModal(content)))
      if (mayAdd) {
        const go = button('Choose photos', () => {
          dismissDialog()
          visit('/photos#games')
        }, 'primary')
        go.dataset.control = 'games-choose-photos'
        actions.append(go)
      }
      content.replaceChildren(heading, node('p', words), actions)
    }
    draw()
    guard.own(() => openModal(opener, content, { focus: () => heading.focus({ preventScroll: true }), accessChanged: draw }))
  }

  // A filter without games isn't offered. The one chosen stays while the page is open.
  function renderFilters() {
    const some = GAMES_FILTERS.filter(({ has }) => wallGames.some(has))
    const focused = document.activeElement
    const { key: current, has } = some.find(({ key }) => key === filter) ?? some[0]
    for (const [key, control] of filterButtons) {
      control.hidden = !some.some(item => item.key === key)
      setPressed(control, key === current)
      if (control.hidden && control === focused) filterButtons.get('all').focus({ preventScroll: true })
    }
    for (const { section, games } of sections) {
      for (const game of games) cards.get(game.id).card.hidden = !has(game)
      section.hidden = games.every(({ id }) => cards.get(id).card.hidden)
    }
    guard.syncAll()
  }

  // Too few players is no reason to stop someone choosing: the rest may be about to join.
  const canChoose = game => !['photos', 'words', 'far'].includes(game.why)

  // The game on the bar: the one tapped last, also while the server hasn't answered yet.
  const chosenNow = state => view.changes.findLast(item => item.command === 'choose')?.payload.game ?? state.chosen

  // Everybody who can play: who's there, and this phone, which Play brings in. Whoever reads this page is no reason
  // to say that nobody is there.
  function countWithMe(room) {
    const others = room.players.filter(player => player.connected && player.id !== view.seat).length
    return others + (canEnter() ? 1 : 0)
  }

  function renderWall(state) {
    const key = JSON.stringify(state.games.map(({ id, title, group, uses, alone }) => [id, title, group, uses, alone]))
    if (key !== wallKey) {
      wallKey = key
      keepingFocus(wall, () => cards.get(state.chosen)?.card, () => {
        for (const { card } of cards.values()) guard.unregister(card)
        cards.clear()
        sections = ['camera', 'phones', undefined].map(uses => ({ uses, games: state.games.filter(game => game.uses === uses) }))
          .filter(({ games }) => games.length)
          .map(({ uses, games }) => {
            const about = GAMES_USES[uses]
            const title = node('h2', '', about ? 'games-section-title' : 'sr-only')
            title.id = 'games-section-' + (uses ?? 'all')
            title.append(...(about ? [icon(about.icon), node('span', about.heading)] : [node('span', 'Games')]))
            const grid = node('div', '', 'games-cards')
            grid.setAttribute('role', 'group')
            grid.setAttribute('aria-labelledby', title.id)
            for (const game of games) {
              cards.set(game.id, buildCard(game))
              grid.append(cards.get(game.id).card)
            }
            const section = node('section', '', 'games-section')
            section.append(title, grid)
            return { section, games }
          })
        wall.replaceChildren(...sections.map(({ section }) => section))
        wallGames = state.games
        renderFilters()
      })
    }
    const waiting = view.changes.findLast(item => item.command === 'choose')?.payload.game
    for (const game of state.games) {
      const { card, picture, mark, details, missing } = cards.get(game.id)
      drawPicture(node, picture, game)
      if (game.uses) drawUses(mark, game.uses)
      // Before anybody is in, too few players says nothing about a game.
      const enough = !state.room?.players.length || (view.passes && countWithMe(state.room) >= game.min)
      const grey = !game.ok && !(game.why === 'players' && enough)
      setTextIfChanged(details, seatsText(game))
      setTextIfChanged(missing, canChoose(game) ? '' : shortReason(game)) // Too few players: how many play, in grey, says it.
      setPressed(card, game.id === state.chosen)
      if (canChoose(game)) card.removeAttribute('aria-haspopup')
      else card.setAttribute('aria-haspopup', 'dialog')
      card.classList.toggle('games-missing', !canChoose(game))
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
      keepingFocus(optionsList,
        () => pressedIn(rows.find(row => row.key === focusedRow)) ?? (small?.matches ? sheetDone : cards.get(state.chosen)?.card),
        () => {
          for (const buttons of optionRows.values()) for (const button of buttons.values()) guard.unregister(button)
          optionRows.clear()
          optionsList.replaceChildren(...rows.map(row => buildOption(state.chosen, row)))
          if (!rows.length) closeModal(settingsSheet)
        })
    }
    optionsPanel.hidden = !rows.length || Boolean(small?.matches)
    setTextIfChanged(optionsHeading, gameTitle(state, state.chosen))
    setTextIfChanged(sheetHeading, gameTitle(state, state.chosen))
    const words = rows.map(row => row.label + ': ' + row.values.find(item => item.value === row.value)?.label).join(' · ')
    setTextIfChanged(settingsText, words)
    settingsButton.hidden = nextSettings.hidden = !rows.length
    setTextIfChanged(nextSettings, 'Settings for ' + gameTitle(state, state.chosen))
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

  function faceOf(player) {
    const face = initial(nameOf(player).name)
    face.setAttribute('aria-hidden', 'true')
    return face
  }

  function buildPlayer(id) {
    const picture = node('span', '', 'games-player-picture')
    const place = node('span', '', 'games-place')
    const name = node('bdi')
    const strong = node('strong', '', 'games-player-name')
    strong.append(place, name)
    const details = node('p', '', 'details')
    const info = node('div', '', 'games-player-info')
    info.append(strong, details)
    const score = node('span', '', 'games-score')
    // What it means includes the room: the next room's first player has the same id.
    const remove = guardedButton('', 'games-remove:' + id, opener => askRemove(id, opener), 'games-remove',
      { getMeaning: () => 'remove:' + drawn?.room?.id + ':' + id })
    remove.append(icon('close'))
    const line = node('div', '', 'games-player-row')
    line.append(picture, info, score, remove)
    const item = node('li')
    item.dataset.playerId = id
    item.append(line)
    return { item, picture, place, name, details, score, remove }
  }

  function renderPlayers(room) {
    playersBox.hidden = !room
    // In the results they already come in the order of their places, which need not follow the points.
    const list = room?.players ?? []
    // Some games have no points. Then there are only names, also in the results.
    const hasScores = room?.status !== 'lobby' && list.some(player => player.score !== null)
    setTextIfChanged(playersHeading, hasScores && room.status === 'results' ? 'Scores' : 'Players')
    playersEmpty.hidden = list.length > 0
    const inFront = room && room.status !== 'lobby' && !needsMe(gameById(drawn, room.game))
    setTextIfChanged(playersEmpty, inFront ? 'Whoever stands in front of the camera.' : 'No players yet.')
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
      if (row.name.textContent !== nameOf(player).name) {
        row.name.textContent = nameOf(player).name
        row.picture.replaceChildren(faceOf(player))
      }
      const details = [
        player.name && gamesAnimal(player.avatar),
        player.isHost && 'Chooses',
        room.turnPlayerId === id && (room.game === 'draw' ? 'Drawing' : 'Their turn'),
        id === view.seat ? 'This phone' : (player.away || !player.connected) && 'Away'
      ].filter(Boolean).join(' · ')
      setTextIfChanged(row.details, details)
      row.details.hidden = !details
      row.score.hidden = room.status === 'lobby' || player.score === null
      setTextIfChanged(row.score, player.score + (player.score === 1 ? ' pt' : ' pts'))
      setAriaDisabled(row.remove, view.actionBusy)
      const label = spoken(['Remove ', nameOf(player)])
      if (row.remove.getAttribute('aria-label') !== label) row.remove.setAttribute('aria-label', label)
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
    endButton.hidden = !room
    endButton.classList.toggle('danger', playing) // Before a game there's nothing to lose.
    fill(turnLine, !player ? ['Next turn soon.']
      : room.game === 'draw' ? ['Drawing now: ', nameOf(player)] : [nameOf(player), "'s turn"])

    skipButton.hidden = !view.kept.skip
    setTextIfChanged(skipButton, view.now?.rest ? 'Next round' : 'Skip')
    controls.hidden = !view.now || !room || room.status === 'lobby'
    stopButton.hidden = !playing
    pauseButton.hidden = !playing || view.now?.paused === 'away' // Only the phone it waits for makes it go on.
    setTextIfChanged(pauseButton, view.now?.paused ? 'Go on' : 'Pause')
    for (const control of [pauseButton, stopButton]) setAriaDisabled(control, view.actionBusy)
    setAriaDisabled(skipButton, view.actionBusy || !room?.canSkip)
    setAriaDisabled(endButton, view.actionBusy)
  }

  // Why the TV can't be asked to open games right now, or null. `lasts`: it won't pass by waiting. `waiting`: what to
  // say meanwhile, if it isn't what always happens.
  function startBlock() {
    const passing = (text, waiting) => ({ text, waiting })
    const lasting = text => ({ text, lasts: true })
    const tv = view.tv.loaded ? currentTv() : null
    if (!tv) return passing('The TV controls aren’t working right now. Try again in a minute.', view.tv.failed ? 'Waiting for the TV…' : undefined)
    const { reading, actions, game } = tv.state
    if (!actions.includes('game')) return lasting(startRefusedText('notListed', 'game'))
    if (game === 'down') return passing(tvRefusedText('gamesDown'), 'Getting the games ready…')
    const mayReturn = actions.includes('return')
    if (isGameOnTv(tv)) {
      const closing = since(view.endedAt) < GAMES_CLOSING_MS
      if (game === 'on' || closing || tv.state.busy) {
        return passing('The TV is opening or closing a game. Try again in a few seconds.', closing ? 'The last game is closing on the TV…' : undefined)
      }
      // The page of a game nobody is behind any more: Return takes it away.
      return mayReturn ? null : lasting(tvRefusedText('notLive'))
    }
    const text = tvBlockedText(tv)
    if (text) return ['off', 'otherInput', 'needsPairing'].includes(reading.on) ? lasting(text) : passing(text)
    return isHafaLive(tv) || mayReturn ? null : lasting(tvRefusedText('notLive'))
  }

  // What the big button says, and why it can't be pressed.
  function startState(state) {
    const { room, chosen, games } = state
    if (isPlay(state) || view.entering) return playState(state)
    const text = room.status === 'results' && room.game === chosen ? 'Play again' : 'Play'
    const game = games.find(item => item.id === chosen)
    const here = room.players.filter(player => player.connected).length
    if (!canChoose(game)) return { text, hint: needsText(game) }
    if (!needsMe(game)) return { text, off: view.actionBusy }
    if (viewer.place === 'away' && !here) return { text: 'Play at home', hint: GAMES_AT_HOME_TEXT }
    if (!here) return { text, hint: room.players.length ? 'Everyone is away. Open the game on a phone again.' : 'Somebody needs to join first.' }
    if (here < room.needed) return { text, hint: game.title + ' needs ' + players(room.needed) + '.' }
    return { text, off: view.actionBusy }
  }

  const needsText = game => game.why === 'far' ? game.title + ' can’t be played while it’s open to family off island.' : game.title + ' needs ' + shortReason(game).slice('Needs '.length) + '.'

  // `note` is a hint that turns nothing off.
  function playState(state) {
    const { room } = state
    const playing = room?.status === 'playing'
    if (view.entering) return { text: view.entering.play ? 'Starting…' : GAMES_ENTERING_TEXT, off: true }
    if (flow.active) return { text: GAMES_OPENING_TEXT, off: true }
    const game = gameById(state, chosenNow(state))
    if (room && view.seat && !view.now) return { text: 'Back to the game', off: view.actionBusy, note: playing || canChoose(game) ? stillNeeded(room, game) : needsText(game) }
    const away = !room && viewer.place === 'away' && needsMe(game)
    const text = away ? 'Open on the TV' : playing ? 'Join the game' : view.now && room?.status === 'results' && room.game === game.id ? 'Play again' : 'Play'
    if (!playing && !canChoose(game)) return { text, hint: needsText(game) }
    const block = room ? null : startBlock()
    if (block?.lasts) return { text, hint: block.text }
    if (away) return { text, note: GAMES_AT_HOME_TEXT }
    return { text, off: view.actionBusy, note: stillNeeded(room, game) || (room ? '' : !needsMe(game) ? GAMES_FRONT_TEXT : small?.matches === false ? GAMES_PLAY_WIDE_TEXT : GAMES_PLAY_TEXT) }
  }

  function stillNeeded(room, game) {
    const more = !room || room.status === 'playing' || !needsMe(game) ? 0 : game.min - countWithMe(room)
    return more > 0 ? more + (more === 1 ? ' more person' : ' more people') + ' needed: they point their camera at the TV.' : ''
  }

  // Who's in, beside Start: a few initials and the number, for when the list itself is out of sight.
  function renderWho(room) {
    const here = room?.players.filter(player => player.connected) ?? []
    whoIsIn.hidden = !here.length
    const key = JSON.stringify(here.map(({ id, name, avatar }) => [id, name, avatar]))
    if (key === whoKey) return
    whoKey = key
    whoPictures.replaceChildren(...here.slice(0, 4).map(faceOf))
    whoCount.textContent = here.length + ' in'
  }

  // Somebody has to wake the camera first. Until then a phone may go in, as if the house had none.
  const needsWaking = game => Boolean(view.now?.camera && view.now.asleep) && game?.uses === 'camera'

  function playingText(room) {
    if (view.now?.paused === 'away') {
      const gone = room.players.filter(player => player.away)
      return 'Waiting for a phone to come back' + (gone.length ? ': ' + spoken(gone.flatMap((player, i) => i ? [', ', nameOf(player)] : [nameOf(player)])) : '') + '.'
    }
    return GAMES_PAUSED_TEXTS[view.now?.paused] ?? (needsWaking(gameById(drawn, room.game)) ? 'The camera is asleep. Open Hafa TV on it.' : 'Playing now')
  }

  // What the room says about itself, and the way in for more phones.
  function renderRoom(state) {
    const { room } = state
    const opening = !room && performance.now() < view.openedUntil
    roomPanel.hidden = !room && !opening
    join.hidden = guestLinkWrap.hidden = roomPanel.hidden || !view.guestUrl
    if (roomPanel.hidden) return
    const inLobby = !room || room.status === 'lobby'
    const game = gameById(state, inLobby ? state.chosen : room.game)
    if (game) drawPicture(node, roomPicture, game)
    setTextIfChanged(roomTitle, inLobby ? 'Who’s playing?' : gameTitle(state, room.game))
    setTextIfChanged(roomStatus, !room ? GAMES_OPENING_TEXT
      : inLobby ? view.seat ? 'You’re in. Others point their camera at the TV.' : canEnter() ? 'Tap Play. Others point their camera at the TV.' : 'Point your phone’s camera at the TV to join.' : room.status === 'results' ? 'Results' : playingText(room))
    roomPanel.classList.toggle('games-on', !inLobby)
    joinCode.hidden = joinHint.hidden = !inLobby || !room || viewer.place === 'away'
    guestLinkWrap.hidden ||= view.passes // Play does it.
    join.hidden ||= guestLinkWrap.hidden && joinCode.hidden
    if (!view.guestUrl) return
    if (guestLink.href !== view.guestUrl) guestLink.href = view.guestUrl
    if (joinCode.hidden) return
    const { pass } = askGuestCode(room)
    const text = pass ? view.guestUrl + '#pass=' + pass : view.passes ? '' : view.guestUrl
    setTextIfChanged(joinHint, 'Too far from the TV? Point the other phone here' + (view.passes ? ' to join.' : ', then type the four letters from the TV.'))
    if (joinCodeText === text) return
    joinCodeText = text
    try {
      joinCode.replaceChildren(text ? qrSvg(text, { label: pass ? 'Code to join the game' : 'Code for the address of the games' }) : node('span'))
    } catch { /* The code on the TV is still there. */ }
  }

  // Somebody coming in probably used the code, and it works once.
  function askGuestCode(room) {
    const { guestCode } = view
    const key = room.id + ':' + room.players.map(player => player.id).join()
    if (!view.passes || guestCode.asking || view.entering || !awake()) return guestCode
    if (guestCode.key === key && since(guestCode.at) < GAMES_CODE_MS) return guestCode
    if (!guestCode.key.startsWith(room.id + ':')) guestCode.pass = null
    guestCode.asking = true
    api('/api/games/pass', { room: room.id, guest: true }).then(
      ({ pass }) => Object.assign(guestCode, { key, pass, at: performance.now() }),
      () => Object.assign(guestCode, { key, pass: null, at: performance.now() - GAMES_CODE_MS + 5_000 }) // Soon again.
    ).finally(() => {
      guestCode.asking = false
      if (view.active) render()
    })
    return guestCode
  }

  function renderStart(state) {
    const { room } = state
    const playing = room?.status === 'playing'
    const mayGoIn = Boolean(view.now && room) && canEnter() && (Boolean(view.seat) || (playing && (needsMe(gameById(state, room.game)) || needsWaking(gameById(state, room.game)))))
    startBar.hidden = playing && (view.now ? !mayGoIn && !view.entering : !canEnter())
    if (startBar.hidden) return
    startButton.hidden = playing && Boolean(view.now) && !view.entering
    backButton.hidden = !mayGoIn || Boolean(view.entering)
    setTextIfChanged(backButton, view.seat ? 'Back to the game' : 'Join the game')
    setAriaDisabled(backButton, view.actionBusy)
    const { text, hint = '', note = '', off = false } = startState(state)
    const game = gameById(state, playing ? room.game : chosenNow(state))
    setTextIfChanged(startTitle, game?.title ?? 'A game')
    startMark.hidden = !game?.uses
    if (game?.uses) drawUses(startMark, game.uses)
    settingsButton.hidden ||= playing // The settings are for the next game.
    renderWho(room)
    setTextIfChanged(startButton, text)
    setTextIfChanged(startHint, hint || note)
    startHint.classList.toggle('games-calm', GAMES_CALM_TEXTS.includes(note) && !hint)
    startHint.hidden = !hint && !note
    setAriaDisabled(startButton, off || Boolean(hint) || (!isPlay(state) && view.changes.length > 0))
    const others = room?.players.filter(player => player.connected).length ?? 0
    othersButton.hidden = !room || Boolean(view.seat) || !needsMe(gameById(state, state.chosen)) || playing || !isPlay(state) || others < room.needed || !canChoose(gameById(state, state.chosen))
    setAriaDisabled(othersButton, view.actionBusy || Boolean(view.entering) || view.changes.length > 0)
  }

  function renderContent(state) {
    const { room } = state
    if (room && room.status !== 'lobby') forgetOpened()
    checkDialog(room)
    setupNote.hidden = room?.status !== 'playing'
    setTextIfChanged(nextHeading, view.now ? 'Another game' : 'Next game')
    setTextIfChanged(nextNote, view.now ? 'Tap one. You’re asked before this game stops.' : 'Changes apply to the next game.')
    keepingFocus(roomPanel, () => playerRows.get(room?.players[0]?.id)?.remove, () => {
      renderRoom(state)
      renderPlayers(room)
      renderTurn(room)
    })
    renderWall(state)
    renderOptions(state)
    keepingFocus(startBar, null, () => renderStart(state))
  }

  function render() {
    flow.question?.checkExpiry()
    if (news().far !== undefined && camera.isKnown()) farWaits = false
    const state = view.configured && !farWaits ? currentState() : null
    // A look that's on its way says more in a moment, so what's there stays until it fails.
    const waiting = !state && view.configured && !view.failed
    drawn = state
    checking.hidden = !waiting
    setTextIfChanged(noticeText, !view.configured ? 'Games aren’t set up on this Hafa TV yet.'
      : view.outdated ? GAMES_OUTDATED_TEXT
        : view.serverDown ? 'Can’t reach Hafa TV. Trying again.'
          : 'The games service isn’t answering. Trying again.')
    notice.hidden = Boolean(state) || waiting
    // With nothing to show there's nothing to ask about either. One already sent waits for its answer.
    if (!state && !waiting) {
      if (!view.dialog?.sent) closeAction(view.dialog)
      closeModal(settingsSheet)
    }
    keepingFocus(content, null, () => {
      if (!state && !waiting) content.hidden = true
      content.classList.toggle('games-stale', waiting)
      if (!state) return
      content.hidden = false
      renderContent(state)
    })
    renderFar()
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
      view.configured = Boolean(data.configured)
      view.guestUrl = data.guestUrl ?? null
      if (data.available) Object.assign(view, { passes: Boolean(data.passes), seat: data.seat ?? null, now: data.now ?? null })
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
      data = await api('/api/games/tv')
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
      if (awake()) {
        render()
        void refreshGames()
        if (needsTv()) void refreshTv()
      }
      schedulePoll()
    }, GAMES_POLL_MS)
  }

  // Back from the play page with the browser's own button, the page may be just as it was left.
  function onPageShow(event) {
    if (!event.persisted) return
    stopEntering()
    render()
    void refreshGames('now')
    if (needsTv()) void refreshTv('now')
  }
  window.addEventListener?.('pageshow', onPageShow)

  main.replaceChildren(header, checking, notice, farPlace, content)
  enterScreen(heading)
  render()
  void refreshGames()
  void refreshTv()
  schedulePoll()

  return {
    refresh() {
      render() // What's known has grown old meanwhile.
      void refreshGames()
      camera.refresh()
      people.refresh()
      if (needsTv()) void refreshTv()
    },
    onHashChange() {
      if (flow.question && location.hash !== TV_CONFIRM_HASH) cancelStart({ fromHistory: true, clearMessage: true })
    },
    onShow: () => guard.ownScreen(),
    // Like leaving the page always did: a start that waits for something isn't followed any further.
    onHide() {
      stopEntering()
      cancelStart({ closeDialog: false, fromHistory: true, clearMessage: true })
      closeAction(view.dialog, { closeDialog: false })
    },
    fallbackFocus: () => heading,
    onNews: () => { if (JSON.stringify(farRow(news().far, viewer)) !== farKey || farWaits) render() },
    stop() {
      view.active = false
      clearTimeout(farTimer)
      camera.stop()
      people.stop()
      stopEntering()
      window.removeEventListener?.('pageshow', onPageShow)
      small?.removeEventListener('change', onSize)
      window.removeEventListener?.('resize', fitBar)
      barSize?.disconnect()
      clearTimeout(view.timer)
      clearTimeout(view.feedbackTimer)
      cancelStart({ closeDialog: false, fromHistory: true })
      closeAction(view.dialog, { closeDialog: false })
      guard.stop()
    }
  }
}

// Games for somebody who may join but not run them: whether there's a room, and the way in.
export function joinScreen({ main, node, panel, button, api, enterScreen, viewer, toast, awake, onAccessLost, openThisPhone }) {
  let active = true
  let timer = null
  let asking = false
  let entering = null // { timer }
  let known = null
  let failed = false

  const heading = node('h1', 'Play')
  const header = node('div', '', 'heading')
  header.append(heading, meButton(viewer, openThisPhone))
  const picture = node('span', '', 'games-picture games-room-picture')
  const title = node('h2')
  const status = node('p', '', 'games-room-status')
  status.role = 'status'
  const words = node('div', '', 'games-room-words')
  words.append(title, status)
  const head = node('div', '', 'games-room-head')
  head.append(picture, words)
  const joinButton = button('Join the game', () => void join(), 'primary games-start')
  joinButton.dataset.control = 'games-join'
  // A game server from before the passes wants the four letters.
  const link = node('a', 'Play on this phone', 'button-link games-play-link')
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  const room = panel(head, joinButton, link)
  room.classList.add('games-room')
  const note = node('div', '', 'empty-state games-unavailable')
  const noteTitle = node('p')
  const noteText = node('p', '', 'details')
  note.append(icon('games'), noteTitle, noteText)

  function draw() {
    const open = !failed && known?.available ? known.room : null
    const usable = Boolean(open && known.guestUrl)
    room.hidden = !usable
    note.hidden = usable
    if (!usable) {
      const none = !failed && known?.available
      setTextIfChanged(noteTitle, !known && !failed ? 'Checking games…'
        : none ? 'No game is open on the TV right now.'
          : known && !known.configured ? 'Games aren’t set up on this Hafa TV yet.' : 'The games aren’t answering. Trying again.')
      setTextIfChanged(noteText, none ? 'When somebody opens one, you can join it here. Somebody who can manage can let you start games too, under People.' : '')
      return
    }
    const away = viewer.place === 'away'
    drawPicture(node, picture, { id: open.game, title: open.title, picture: open.picture })
    setTextIfChanged(title, open.status === 'lobby' ? 'Games are open on the TV' : open.title ?? 'A game is on the TV')
    setTextIfChanged(status, away ? GAMES_AT_HOME_TEXT
      : !known.passes ? 'You need the four letters from the TV.'
        : known.seat ? 'You’re in.' : open.status === 'playing' ? 'Playing now. You can still join.' : 'Tap to join with this phone.')
    joinButton.hidden = away || !known.passes
    setTextIfChanged(joinButton, entering ? GAMES_ENTERING_TEXT : known.seat ? 'Back to the game' : 'Join the game')
    joinButton.disabled = entering
    link.hidden = away || known.passes
    if (link.href !== known.guestUrl) link.href = known.guestUrl
  }

  async function join() {
    if (entering || !known?.room) return
    const mine = entering = {}
    waitToEnter()
    draw()
    try {
      const { pass } = await askPass(api, known.room.id)
      if (entering !== mine) return
      waitToEnter()
      location.assign(known.guestUrl + '#pass=' + pass)
    } catch (error) {
      if (entering !== mine) return
      stopEntering()
      if (error.message === 'access-denied') return void await onAccessLost()
      toast({ text: refusalText(error, 'enter'), tone: 'bad' })
      void look()
    }
  }

  // The play page takes over long before this. If not, the button works again.
  function waitToEnter() {
    clearTimeout(entering.timer)
    entering.timer = setTimeout(() => {
      stopEntering()
      toast({ text: 'This phone didn’t get in. Try again.', tone: 'bad' })
    }, GAMES_ENTER_MS)
  }

  function stopEntering() {
    clearTimeout(entering?.timer)
    entering = null
    if (active) draw()
  }

  async function look() {
    if (asking) return
    asking = true
    try {
      known = await api('/api/games/room')
      failed = false
    } catch (error) {
      if (active && error.message === 'access-denied') return void await onAccessLost()
      failed = true
    } finally {
      asking = false
      if (active) draw()
    }
  }

  function onPageShow(event) {
    if (!event.persisted) return
    stopEntering()
    void look()
  }
  window.addEventListener?.('pageshow', onPageShow)

  main.replaceChildren(header, note, room)
  enterScreen(heading)
  draw()
  void look()
  timer = setInterval(() => { if (awake()) void look() }, GAMES_JOIN_POLL_MS)

  return {
    refresh: () => void look(),
    fallbackFocus: () => heading,
    // Whoever goes to another tab isn't taken to the play page any more.
    onHide: stopEntering,
    stop() {
      active = false
      stopEntering()
      clearInterval(timer)
      window.removeEventListener?.('pageshow', onPageShow)
    }
  }
}
