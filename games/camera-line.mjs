// The camera's large, moving picture (games/camera/live-picture.mjs) goes straight from the phone to the page on this Mac that draws the
// game. Here the two only find each other: the phone's offer goes in, the page's answer comes out. No picture ever comes by here.
//
//   the camera page -> POST /api/camera/live, or /api/live from a player's seat (http.mjs) -> hub.cameraLine() (stream.mjs) -> show.camera() (show.mjs)
//
// Only the device that is this game's camera gets an answer, only at home, and only for a game that shows people as they are. The line
// ends with its seat, its connection or the game, and at once with "Outline only": then the page forgets the picture too.

import { isFar } from './far/seat.mjs'
import { HOUSE } from './house-camera.mjs'
import { cameraSeat } from './mirror-picture.mjs'
import { phonesOf } from './who.mjs'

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
    refuse(state, player) {
      if (!showsPeople(state) || !here()) return 'no-stage'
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
