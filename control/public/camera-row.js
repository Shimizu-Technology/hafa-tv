import { box, button, listCard, listRow, node } from './parts.js'
import { can } from './rights.js'
import { qrSvg } from './qr.js'

// The house's camera: the row above the games on Play, and the sheet where it's added, changed or removed. Everything it
// says about the device is that device's own last word (games/house-camera.mjs). In a house without the camera's page, and
// with an older game server, it's `off`, and nothing of this shows.
//
//   place            goes above the games
//   isKnown()        there's an answer, so the row is where it will be
//   refresh(), stop()

const CAMERA_POLL_MS = 3_000
const CAMERA_OFF_MS = 5 * 60_000
const CAMERA_CODE_MS = 60_000 // One is good for two minutes at least.
const CAMERA_SURE_MS = 4_000
// This very phone is the camera, and "Pick a game" on the camera's page led here with #camera=<rev>. So it goes back there
// by itself when a camera game waits, and says so until then. Only this tab knows, and only as long as the server still has
// the same camera, and it isn't on elsewhere.
const CAMERA_HERE = 'hafa-camera-here'
const CAMERA_STATES = { ready: 'Ready under the TV', on: 'On now', tap: 'Tap it once', stuck: 'Can’t turn on. Look at it', asleep: 'Asleep. Open Hafa TV on it' }

export function cameraRow({ api, awake, viewer, openModal, closeModal, onAccessLost, onChange }) {
  const place = node('div', '', 'games-camera')
  place.hidden = true
  let camera = null // { off } or { off, rev, name, doing, wanted, url }. `rev` says which one it is.
  let failed = false // Nobody could tell yet, so the next look is soon.
  let drawnKey = ''
  let timer = null
  let looking = false
  let stopped = false
  let turn = 0 // An answer from before a change says nothing any more.
  let heard = 0 // How many answers there were.
  let sheet = null

  const arrived = /^#camera=([\w-]{8})$/.exec(location.hash)
  if (arrived) {
    keepHere(arrived[1]) // The first answer may be from before this was the camera.
    history.replaceState(null, '', location.pathname)
  }
  function isHere() {
    try { return Boolean(camera?.rev) && sessionStorage.getItem(CAMERA_HERE) === camera.rev } catch { return false }
  }
  function keepHere(rev) {
    try { rev ? sessionStorage.setItem(CAMERA_HERE, rev) : sessionStorage.removeItem(CAMERA_HERE) } catch {}
  }

  function hear(answer) {
    const before = camera
    camera = answer
    heard += 1
    failed = false
    if (before?.rev === answer.rev && before?.doing === 'asleep' && answer.doing !== 'asleep') keepHere(null)
    // Not in a game that waited already: whoever left the camera's page in the middle of one means it.
    if (isHere() && before?.wanted === false && answer.wanted) location.assign(answer.url)
    draw()
    // Added, changed or removed while the sheet is open: done.
    if (sheet && (sheet.of !== (answer.rev ?? null) || answer.off)) closeSheet()
  }

  async function look() {
    clearTimeout(timer)
    if (stopped) return
    if (!looking && awake() && can(viewer, 'games')) {
      looking = true
      const mine = turn
      try {
        const answer = await api('/api/games/camera')
        if (!stopped && mine === turn) hear(answer)
      } catch (error) {
        if (!stopped && error.message === 'access-denied') await onAccessLost()
        else if (!stopped && mine === turn && !camera) {
          hear({ off: true }) // The page needn't wait for it.
          failed = true
        }
      } finally {
        looking = false
      }
      if (stopped) return
    }
    clearTimeout(timer)
    timer = setTimeout(look, camera?.off && !failed ? CAMERA_OFF_MS : CAMERA_POLL_MS)
  }

  function draw() {
    place.hidden = !camera || camera.off
    const here = isHere()
    const key = JSON.stringify([camera?.off, camera?.name, camera?.doing, here])
    if (key === drawnKey) return
    drawnKey = key
    const hadFocus = place.contains(document.activeElement)
    if (!camera || camera.off) place.replaceChildren()
    else {
      const { name, doing } = camera
      const row = listRow({
        picture: 'camera', title: here ? thisOne()[0].toUpperCase() + thisOne().slice(1) + ' is the camera' : name ? name + ' is the camera' : 'Add a camera',
        details: here ? 'It turns on when a camera game starts' : name ? CAMERA_STATES[doing] : 'For the games you play with your body', value: name ? 'Change' : '',
        onTap: event => openSheet(event.currentTarget)
      })
      row.dataset.control = 'games-camera'
      row.dataset.doing = here ? 'ready' : name ? doing : 'none'
      row.setAttribute('aria-haspopup', 'dialog')
      place.replaceChildren(listCard(row))
      if (hadFocus) row.focus({ preventScroll: true })
    }
    onChange()
  }

  // --- The sheet ---

  const thisOne = () => /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ? 'this iPad' : 'this phone'

  function openSheet(opener) {
    const { rev, name, url: page } = camera
    const title = node('h2', name ? 'Change the camera' : 'Add a camera')
    title.id = 'dialog-title'
    title.tabIndex = -1
    const code = node('div', '', 'camera-code')
    const says = node('p', '', 'details')
    says.role = 'status'
    const use = name && isHere() ? button('Open the camera', () => location.assign(page), 'primary')
      : button('Use ' + thisOne(), () => void useThis(), name ? '' : 'primary')
    use.dataset.control = 'camera-use'
    const content = box(title, node('p', 'Scan this with the phone or iPad that will stand under the TV. Hafa TV remembers it.'), code, says, use)
    content.classList.add('camera-sheet')
    const mine = sheet = { of: rev, content, codeTimer: null, sureTimer: null, url: null }
    const isOpen = () => sheet === mine && !stopped && content.isConnected

    async function getCode() {
      clearTimeout(mine.codeTimer)
      try {
        const { url } = await api('/api/games/camera/code', { of: mine.of })
        if (!isOpen()) return null
        if (url !== mine.url) code.replaceChildren(qrSvg(url, { label: 'QR code that adds the camera' }))
        mine.url = url
        code.hidden = false
        says.textContent = ''
        mine.codeTimer = setTimeout(getCode, CAMERA_CODE_MS)
        return url
      } catch (error) {
        if (!isOpen()) return null
        if (error.message === 'access-denied') return void await onAccessLost()
        if (error.message === 'changed') void look() // Then this sheet closes.
        code.hidden = true
        says.textContent = whyNot(error)
        mine.codeTimer = setTimeout(getCode, 3 * CAMERA_POLL_MS)
        return null
      }
    }
    // The camera's page is the games' own, so this phone goes there. It finds the way back.
    async function useThis() {
      use.disabled = true
      const url = await getCode()
      if (url) location.assign(url + '&home=' + encodeURIComponent(location.origin))
      use.disabled = false
    }
    if (name) content.append(removeButton(name, mine, says))
    openModal(opener, content, { needs: 'games', discard: forgetSheet, focus: () => title.focus({ preventScroll: true }) })
    void getCode()
  }

  function removeButton(name, mine, says) {
    const words = 'Remove the ' + name
    const remove = button(words, async () => {
      if (mine.sureTimer === null) {
        remove.textContent = 'Tap again to remove it'
        mine.sureTimer = setTimeout(() => { mine.sureTimer = null; remove.textContent = words }, CAMERA_SURE_MS)
        return
      }
      clearTimeout(mine.sureTimer)
      mine.sureTimer = null
      remove.disabled = true
      turn += 1
      const before = heard
      try {
        const answer = await api('/api/games/camera/remove', { of: mine.of })
        turn += 1
        if (stopped) return
        // A look that came in the meantime may know more: somebody already added another one.
        if (heard === before) hear(answer)
        else void look()
      } catch (error) {
        if (stopped) return
        if (error.message === 'access-denied') return void await onAccessLost()
        if (error.message === 'changed') void look()
        says.textContent = whyNot(error)
      }
      remove.disabled = false
      remove.textContent = words
    }, 'danger')
    remove.dataset.control = 'camera-remove'
    return remove
  }

  function whyNot(error) {
    if (error.status === undefined) return 'Can’t reach Hafa TV. Trying again.'
    if (error.message === 'home-only') return 'Adding a camera works on the home Wi-Fi.'
    if (error.message === 'changed') return 'Somebody else just changed the camera.'
    if (error.message === 'not-saved') return 'Hafa TV couldn’t save that, so nothing changed. Try again in a moment.'
    if (error.message === 'slow-down') return 'Wait a minute and try again.'
    return 'The games service isn’t answering. Try again in a moment.'
  }

  // Nothing that was asked for it counts any more, however it was closed.
  function forgetSheet() {
    clearTimeout(sheet?.codeTimer)
    clearTimeout(sheet?.sureTimer)
    sheet = null
  }
  function closeSheet() {
    if (!sheet) return
    const { content } = sheet
    forgetSheet()
    closeModal(content)
  }

  void look()
  return {
    place,
    isKnown: () => camera !== null,
    refresh: () => void look(),
    stop() {
      stopped = true
      clearTimeout(timer)
      closeSheet()
    }
  }
}
