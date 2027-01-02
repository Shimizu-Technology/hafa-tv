// The camera's large, moving picture (games/camera/live-picture.mjs) goes straight from the phone to the page on this Mac that draws the
// game. Here the two only find each other: the phone's offer goes in, the page's answer comes out. No picture ever comes by here.
//
//   the camera page -> POST /api/camera/live, or /api/live from a player's seat (http.mjs) -> hub.cameraLine() (stream.mjs) -> show.camera() (show.mjs)
//
// Only the device that is this game's camera gets an answer, only at home, and only for a game that shows people as they are. The line
// ends with its seat, its connection or the game, and at once with "Outline only": then the page forgets the picture too. How a round went
// is only numbers. The camera may say that from anywhere, and without a page that draws: it's how the log knows why there was no line.

import { isFar } from './far/seat.mjs'
import { HOUSE } from './house-camera.mjs'
import { cameraSeat } from './mirror-picture.mjs'
import { phonesOf } from './who.mjs'

// What the camera says after a round, as a line for the log. The first and the last ten seconds of it each have their own number, since a phone
// that gets warm is slower at the end, and "10" is ten times as many as in a second. The camera's pictures, the looks of its body model and ms
// for each, pictures sent and ms for the encoder, how large, kbit a second, pictures left out because the encoder or the line was full, how often
// the line began and the camera stood still, and which encoder it was.
export const ROUND_NUMBERS = ['seconds', 'line', 'toOpen', 'openShare', 'camera10', 'camera10End', 'looks10', 'looks10End', 'model', 'modelEnd', 'pictures10', 'pictures10End', 'encode', 'encodeEnd',
  'wide', 'high', 'kbit', 'left', 'full', 'lines', 'stoodStill', 'encoder']
const LINE_WORDS = ['open', 'never-tried', 'refused', 'no-way', 'ended', 'encoder-failed', 'camera-stood-still', 'outline-only', 'not-at-home']

export function roundLine(said) {
  if (!Array.isArray(said) || said.length !== ROUND_NUMBERS.length || !said.every(n => Number.isInteger(n) && n >= 0 && n <= 1_000_000) || !LINE_WORDS[said[1]]) return null
  return `round:${said.map((n, i) => `${ROUND_NUMBERS[i]}=${i === 1 ? LINE_WORDS[n] : n}`).join(':')}`
}

const SEND_ADDRESS = /^\/api\/(camera\/)?live\?connection=([\w-]{1,64})$/

export function readLineAddress(path) {
  const [, house, connection] = SEND_ADDRESS.exec(path) ?? []
  return connection === undefined ? null : { connection, ...(house ? { house: true } : {}) }
}

export const showsPeople = state => state?.games?.get(state.game?.kind)?.body?.mirror === 'live'

// here()     is there a page that draws the game?
// ask(offer) its answer to { sdp, peer }, or null. Without an offer it ends the line there is
// house()    the house's camera as a player would be: { id, connected, connectionId }, or null
export function createCameraLine({ here, ask, house = () => null }) {
  let on = null // { seat, connection, game }

  function off() {
    if (!on) return
    on = null
    void ask(null)
  }
  function isStillRight(state) {
    const player = on.seat === HOUSE ? house() : state && phonesOf(state).find(({ id }) => id === on.seat)
    return showsPeople(state) && state.game.kind === on.game && cameraSeat(state) === on.seat && player?.connected === true && player.connectionId === on.connection
  }

  return {
    off,
    isOn: () => on !== null,
    refuse(state, player, isReport = false) {
      if (!showsPeople(state) || !(isReport || here())) return 'no-stage'
      return isFar(player) || cameraSeat(state) !== player.id ? 'not-camera' : null
    },
    async offer(state, player, { connection }, offer) {
      const mine = on = { seat: player.id, connection, game: state.game.kind }
      const answer = await ask(offer)
      if (on !== mine) return null // Another one, or "Outline only", while it was on its way.
      if (!answer) on = null
      return answer
    },
    // After everything that happens in the room.
    check(state) {
      if (on && !isStillRight(state)) off()
    },
  }
}
