// The page is from before an update, or from before Hafa TV went back to an older version. Every answer to a signed-in
// device says which page the server has now (`Hafa-Page`), and index.html says which one this is. When those differ, the
// page loads itself again, as soon as nobody loses anything by it: right after somebody comes back to it, or when nobody
// has touched it for a while. Until then one line offers it. By itself it reloads once for each version and tab, so it
// can never go round in circles.
//   mine             the version in index.html. Without one nothing here does anything
//   wouldLose()      whether there is something a reload would take away
//   recall(), remember(text)   what the tab keeps, also over a reload
//   onChange()       the line should appear, or go
const FRONT_MS = 5_000 // How long after coming back it still counts as that. The first answer needs a moment.
const LEFT_ALONE_MS = 20_000
const AFTER_CHANGE_MS = 60_000 // Opening a game takes a while after the tap.
const NEAR_TOP_PX = 200
const OLDER = 'older' // A server from before all this doesn't say anything.

export function pageUpdates({ mine, wouldLose, recall, remember, reload, onChange }) {
  let other = ''
  let going = false
  let touched = performance.now()
  let front = -Infinity
  let changed = -Infinity
  let changing = 0

  function reloads() {
    try {
      const list = JSON.parse(recall() ?? '[]')
      return Array.isArray(list) ? list : []
    } catch { return [] }
  }

  function goodMoment() {
    const now = performance.now()
    if (changing || now - changed < AFTER_CHANGE_MS) return false
    if (now - front < FRONT_MS && touched < front) return true
    return now - touched >= LEFT_ALONE_MS && window.scrollY < NEAR_TOP_PX
  }

  function reloadOnce(now = goodMoment()) {
    const before = reloads()
    if (going || before.includes(other) || !now || wouldLose()) return going
    remember(JSON.stringify([...before, other].slice(-20)))
    if (!reloads().includes(other)) return false // This browser keeps nothing, so it couldn't tell that it has done it already.
    reload()
    return going = true
  }

  return {
    get isOther() { return Boolean(other) },
    // Only ever with an answer, so there's somebody to load the page from.
    hear(version) {
      if (!mine) return
      const next = (version || OLDER) === mine ? '' : version || OLDER
      if (next !== other) {
        other = next
        onChange()
      }
      if (other) reloadOnce()
    },
    // Nobody is signed in, so there's nothing on the page to wait for. Says whether it loads again.
    startOver(version) {
      if (!mine || !version || version === mine) return false
      other = version
      return reloadOnce(true)
    },
    touch() { touched = performance.now() },
    comeBack() { front = performance.now() },
    // Around everything that changes something.
    async change(work) {
      changing++
      try { return await work() } finally {
        changing--
        changed = performance.now()
      }
    }
  }
}
