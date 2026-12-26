/* Draws a guest's picture 60 times a second, or 30 when the phone is slow. Every painter on this page asks for its
 * turn with requestAnimationFrame, so this is the one place where a turn can be left out. It's decided once: a
 * picture that changes its mind looks worse than a calm one. */
(function (root) {
  'use strict'

  const SLOW_GAP_MS = 21 // Less than about 48 a second.
  const LOOK_AT = 90 // So many turns in a row.
  const PAUSE_MS = 250 // Longer than this isn't a slow phone: nothing was moving, or the page wasn't there.

  function createTurns({ raf, cancel }) {
    let isSlow = false
    let last = 0
    let sum = 0
    let count = 0
    let next = 1
    const waiting = new Map() // The number given out -> the browser's.

    // Several painters may ask for the same turn: they all get the same time.
    function isTurn(time) {
      if (time === last) return true
      const gap = time - last
      if (gap < (isSlow ? 28 : 12)) return false
      last = time
      if (gap > PAUSE_MS) sum = count = 0
      else if (!isSlow) {
        sum += gap
        if (++count === LOOK_AT) {
          isSlow = sum / count > SLOW_GAP_MS
          sum = count = 0
        }
      }
      return true
    }

    return {
      ask(run) {
        const number = next++
        const turn = time => {
          if (!isTurn(time)) return void waiting.set(number, raf(turn))
          waiting.delete(number)
          run(time)
        }
        waiting.set(number, raf(turn))
        return number
      },
      cancel(number) {
        cancel(waiting.get(number))
        waiting.delete(number)
      },
      isSlow: () => isSlow,
    }
  }

  root.HafaSlow = { createTurns }
  if (typeof document === 'undefined') return
  const turns = createTurns({ raf: root.requestAnimationFrame.bind(root), cancel: root.cancelAnimationFrame.bind(root) })
  root.requestAnimationFrame = turns.ask
  root.cancelAnimationFrame = turns.cancel
  root.HafaSlow.isSlow = turns.isSlow
}(typeof window !== 'undefined' ? window : globalThis))
