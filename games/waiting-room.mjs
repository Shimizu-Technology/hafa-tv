// A room whose time stands still while the TV's page is gone: it's being loaded again, or its Wi-Fi is. Every deadline
// waits, each time for as long as a live round does (TV_WAIT_MS), and then the game goes on without the TV.
//
// It's the room itself with another clock around it: whoever calls it goes on using the real time.

import { TV_WAIT_MS } from './live/world.mjs'

export function createWaitingRoom(room) {
  let goneAt = null
  let lost = 0
  const waited = time => (goneAt === null ? 0 : Math.min(Math.max(0, time - goneAt), TV_WAIT_MS))
  const roomTime = time => Math.max(room.getState().lastNow, time - lost - waited(time))

  return {
    ...room,
    dispatch: (command, time, random) => room.dispatch(command, roomTime(time), random),
    tick: (time, random) => room.tick(roomTime(time), random),
    // A phone's view says that the TV is gone, so it also gets a new one, with the right time left, when it's back.
    view(viewer, time) {
      const view = time === undefined ? room.view(viewer) : room.view(viewer, roomTime(time))
      return goneAt !== null && viewer.role === 'player' ? { ...view, tvLoading: true } : view
    },
    nextDeadline() {
      const due = room.nextDeadline()
      return due === null ? null : due + lost + (goneAt === null ? 0 : TV_WAIT_MS)
    },
    tvGone(time) {
      if (room.getState().status !== 'closed') goneAt ??= time
    },
    tvBack(time) {
      lost += waited(time)
      goneAt = null
    },
  }
}
