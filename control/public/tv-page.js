import { farKnock } from './far-evening.js'
import { askPass } from './games-page.js'
import { TV_WAIT_MS, liveCard, liveNews, liveState } from './live.js'
import { button, icon, listCard, listRow, meButton } from './parts.js'
import { photoImagePath } from './photo-changes.js'
import { openPlayed, playedRow } from './played-page.js'
import { tvRemote } from './remote.js'
import { can, earlierTv, familyTv } from './rights.js'
import { screenSettings } from './screen-settings.js'
import { createButtonGuard } from './tap-guard.js'
import { TV_APPS, TV_NO_ACTIONS_TEXT, appButtons, tvForPicture, tvNow } from './tv-now.js'
import { setAriaDisabled, setTextIfChanged } from './tv-shared.js'

const TV_LOOK_MS = 2_000
const FAILED_FIRST_MS = 8_000 // How long a tap that failed goes before a knock.
const SAID_MS = 5 * 60_000 // How long what became of a tap may stand where the small photos are.
const SENT_MS = 15_000 // The same for photos that were sent. After that it's said at the end of the page.
const GAME_LOOK_MS = 4_000
const GAME_ENTER_MS = 12_000 // The play page takes over long before this.
const JUST_CHANGED_MS = 1_000
const DOOR_PICTURE_PX = 70 // With the gap beside it.

// TV, the first screen: what's on the TV, what played before it and what comes next, the four things people come for, and
// the volume with TV off. A phone shows all of it at once, and only the tabs are fixed: a second bar over the page would
// jump when the browser's own bars come and go. What there is to know for a moment comes over the row of small photos.
// On a laptop it also stands beside every other screen (`isBeside()`), without its title and what's only for this one.
export function tvScreen({
  main, path, viewer, node, box, api, sendOnce, awake, readDraft, saveDraft, problem, enterScreen, openModal, closeModal,
  dialog, confirmEmptyTv, notify, toast, strip, untilBack, onAccessLost, addPhotos, openThisPhone, away, visit, news, tell, isBeside, openEvening
}) {
  const guard = createButtonGuard({ main, showWaits: true })
  const started = performance.now()
  let active = true
  let changing = false

  function guarded(control, key, onActivate, getMeaning, onEarly) {
    control.dataset.control = key
    guard.register(control, { key, onActivate, getMeaning, onEarly })
    return control
  }
  function withIcon(control, picture, text) {
    control.append(icon(picture), node('span', text))
    return control
  }

  // --- The title row ---

  const heading = node('h1', 'Living room TV')
  const waitingCount = node('span', '', 'count')
  const me = meButton(viewer, openThisPhone)
  me.append(waitingCount)
  const header = node('div', '', 'heading')
  header.append(heading, me)

  // --- What's on the TV now ---

  const openPhoto = node('a', '', 'live-open')
  openPhoto.setAttribute('aria-label', 'Open this photo')
  const openNext = node('a', '', 'live-open')
  openNext.setAttribute('aria-label', 'Open the next photo')
  const live = liveCard({ node, thumb: () => viewer.far, over: [openPhoto], overNext: [openNext], onShown })

  const small = node('p', '', 'tv-now-small')
  const name = node('h2', '', 'tv-now-name')
  const line = node('p', '', 'tv-now-line')
  const nowWords = node('div', '', 'tv-now-words')
  nowWords.role = 'status'
  nowWords.append(small, name, line)
  const returnButton = guarded(button('Back to photos', () => {}, 'primary tv-now-main'), 'tv-return', opener => void tv.start('return', opener))
  const joinButton = guarded(button('Join', () => {}, 'primary tv-now-main'), 'tv-join', () => void join())
  const reloadButton = button('Reload page', () => location.reload(), 'primary tv-now-main')
  const onNow = node('div', '', 'tv-now-actions')
  const other = node('div', '', 'tv-now-other')
  other.append(nowWords, onNow)

  // What these two are about is the photo that's there to see. When it changed a moment ago, a tap was for the one before.
  let shownNow = null
  let before = null
  let shownAt = -Infinity
  function onShown() {
    const photo = live.shown()[0] ?? null
    if (photo?.id !== shownNow?.id) {
      before = shownNow
      shownNow = photo
      shownAt = performance.now()
    }
    render()
  }
  const hideButton = guarded(withIcon(button('', () => {}, 'tv-now-hide'), 'hidden', 'Hide'), 'live-hide', opener => {
    const [photo] = live.shown()
    if (photo) void changePhoto('hide', photo, opener)
  }, () => 'live-hide:' + live.shown()[0]?.id,
  opener => askToHide(opener, (performance.now() - shownAt < JUST_CHANGED_MS && before) || live.shown()[0]))
  hideButton.lastChild.append(node('span', ' this photo', 'tv-now-hide-more'))
  hideButton.setAttribute('aria-label', 'Hide this photo')
  const caption = node('div', '', 'tv-now-caption')

  const card = node('section', '', 'tv-now')
  card.setAttribute('aria-label', 'On the TV')
  card.tabIndex = -1
  let focusedHome = null
  const focusHome = () => (focusedHome = isBeside() ? card : heading).focus({ preventScroll: true }) // Beside another screen it has no title.
  card.append(live.element, other, caption)

  // --- What was on until a moment ago, and what comes next ---

  const played = playedRow({ node, button, onOpen: id => openPlayed(visit, id), onAll: () => openPlayed(visit) })
  const around = node('div', '', 'tv-around')
  around.append(played.element, live.next)

  // --- The doors ---

  const doors = node('div', '', 'tv-doors')
  function door(picture, text, control) {
    withIcon(control, picture, text).className = 'tv-door'
    return control
  }
  const addDoor = door('plus', 'Add photos', button('', () => addPhotos()))
  addDoor.dataset.control = 'add-photos'
  const messageDoor = door('message', 'Message', button('', () => {
    if (messageDoor.getAttribute('aria-disabled') !== 'true') settings.openMessage(messageDoor)
  }))
  messageDoor.dataset.control = 'open-message'
  const appsDoor = door('apps', 'Apps', button('', () => {
    if (appsDoor.getAttribute('aria-disabled') !== 'true') openModal(appsDoor, appsSheet, focusTitle(appsSheet, earlierTv))
  }))
  appsDoor.dataset.control = 'open-apps'
  const remoteDoor = door('remote', 'Remote', button('', () => openRemote()))
  remoteDoor.dataset.control = 'open-remote'

  // --- One line, when there's something to know ---

  // For a moment it stands where the small photos are, so nothing under it moves.
  const quiet = node('div', '', 'tv-quiet')
  quiet.role = 'status'
  const middle = node('div', '', 'tv-middle')
  middle.append(around, quiet)
  const sentLine = node('div', '', 'tv-sent') // Said for as long as somebody has to check them, at the end of the page.
  let quietKey = ''
  let quietRow = null // Only one that can be tapped.
  let coveredFocus = null // Which of the small photos had the focus.
  let failed = { key: null, until: 0, timer: null }

  // --- The volume, and TV off ---

  const keys = node('div', '', 'tv-keys')
  let remote = null

  // --- What it knows, and does ---

  let quickUntil = 0
  let game = { asked: -Infinity }
  let joining = null // { timer }
  const mayAsk = () => can(viewer, earlierTv)
  const tv = tvNow({
    path, node, box, api, guard, viewer, awake, openModal, closeModal, onAccessLost, mayAsk, hasAddress: () => !isBeside(),
    onChange() {
      if (mayAsk()) tell({ tv: tvForPicture(tv, viewer) })
      render()
    },
    pollMs: isActing => isActing || dialog.open || performance.now() < quickUntil ? 1_000 : TV_LOOK_MS
  })
  const settings = screenSettings({
    viewer, node, box, button, api, guard, awake, readDraft, saveDraft, openModal, closeModal, dialog, notify, toast,
    untilBack, onAccessLost, onChange: render
  })

  function followRemote() {
    if (!can(viewer, familyTv)) {
      if (!remote) return
      const hadFocus = remote.row.contains(document.activeElement)
      remote.stop()
      remote = null
      if (hadFocus) focusHome()
      return
    }
    if (remote) return
    remote = tvRemote({
      node, guard, onAccessLost, onNote: render,
      send: key => sendOnce('/api/tv/key', { key }),
      onSent(key) {
        if (['volumeUp', 'volumeDown', 'mute'].includes(key)) return
        quickUntil = performance.now() + 20_000
        tv.pressed()
      }
    })
    remote.powerOn.classList.toggle('tv-now-main', true)
    keys.append(remote.row)
    remoteSheet.replaceChildren(remoteTitle, remoteSaid, remote.more, remoteEnd)
  }

  async function changePhoto(action, photo, opener, { allowEmpty = action === 'restore', done } = {}) {
    if (changing) return
    changing = true
    render()
    try {
      const { changed, failed } = await api('/api/photos/many/' + action, {
        photos: [{ id: photo.id, version: photo.version }], ...(allowEmpty && { allowEmpty: true })
      })
      if (!active) return
      done?.()
      if (failed.length) toast({ text: 'Someone else changed that photo just now. Have another look.', tone: 'bad' })
      else {
        toast({
          text: action === 'hide' ? 'Photo hidden.' : 'Photo restored.', tone: 'good',
          ...(action === 'hide' && changed.length && { action: { label: 'Undo', onClick: () => void changePhoto('restore', changed[0]) } })
        })
      }
      for (const photo of changed) changedHere.set(photo.id, photo)
      void look()
    } catch (error) {
      if (!active) return
      if (error.message === 'access-denied') return void await onAccessLost()
      if (done) throw error // The question says it.
      if (error.message === 'nothing-to-show') {
        changing = false
        return confirmEmptyTv(opener, {
          onConfirm: content => changePhoto(action, photo, opener, { allowEmpty: true, done: () => closeModal(content) })
        })
      }
      toast({
        text: (problem[error.message] ?? 'Couldn’t change this photo. Try again.') + (error.reason ? ' This may not have gone through.' : ''),
        tone: 'bad'
      })
    } finally {
      changing = false
      render()
    }
  }

  // What the answer to a change said counts at once. A look that began before it, or doesn't come, can't take it back.
  const changedHere = new Map()
  function newest(photo) {
    const { state, version } = changedHere.get(photo.id) ?? photo
    return version > photo.version ? { ...photo, state, version } : photo
  }

  async function look() {
    try {
      const answer = await api(liveNews.path)
      if (active) tell(liveNews.hear(answer, viewer.far))
    } catch (error) {
      if (active && error.message === 'access-denied') await onAccessLost()
      // Otherwise the frame looks again in a moment, and says so itself when it can't.
    }
  }

  // Which game is on. Only asked while one is, and everybody who's signed in may know it and join.
  async function lookAtGame() {
    if (performance.now() - game.asked < GAME_LOOK_MS || !awake()) return
    game.asked = performance.now()
    try {
      const answer = await api('/api/games/room')
      if (!active) return
      game = { ...answer, asked: game.asked }
      render()
    } catch { /* Then it's "A game", and Join leads to Play. */ }
  }

  // Straight into the game that's on, in this tab, as on Play. What can't go that way is said there.
  async function join() {
    if (joining) return
    if (!game.room || !game.passes || !game.guestUrl || viewer.place === 'away') return visit('/games')
    const mine = joining = {}
    render()
    try {
      const { pass } = await askPass(api, game.room.id)
      if (!active || joining !== mine) return
      location.assign(game.guestUrl + '#pass=' + pass)
      mine.timer = setTimeout(stopJoining, GAME_ENTER_MS)
    } catch (error) {
      if (!active || joining !== mine) return
      stopJoining()
      if (error.message === 'access-denied') return void await onAccessLost()
      visit('/games')
    }
  }

  function stopJoining() {
    clearTimeout(joining?.timer)
    joining = null
    render()
  }
  const onPageShow = event => { if (event.persisted) stopJoining() }
  window.addEventListener?.('pageshow', onPageShow)
  window.addEventListener?.('resize', render)

  // --- Its sheets ---

  function sheetTitle(text) {
    const title = node('h2', text)
    title.id = 'dialog-title'
    title.tabIndex = -1
    return title
  }

  function focusTitle(content, needs) {
    return { needs, focus: () => content.firstChild.focus({ preventScroll: true }) }
  }

  const appList = appButtons({ node, guard, onApp(app) {
    closeModal(appsSheet)
    void tv.start(app, appsDoor)
  } })
  const appsReason = node('p', '', 'apps-reason')
  appsReason.role = 'status'
  const appsSheet = box(sheetTitle('Apps'), appsReason, appList.element)

  // The rest of the TV's remote. The row with the volume comes along.
  const remoteTitle = sheetTitle('Remote')
  const remoteSaid = node('p', '', 'more-said')
  remoteSaid.role = 'status'
  const remoteKeys = node('div', '', 'tv-row')
  const remoteEnd = node('div', '', 'more-end')
  const remoteDone = button('Done', () => closeModal(remoteSheet), 'more-done')
  remoteEnd.append(remoteKeys, remoteDone)
  const remoteSheet = node('div', '', 'more-buttons')
  function openRemote() {
    if (!remote) return
    render()
    openModal(remoteDoor, remoteSheet, focusTitle(remoteSheet, familyTv))
  }
  function placeRow() {
    if (!remote) return
    const place = dialog.open && dialog.firstChild === remoteSheet ? remoteKeys : keys
    if (remote.row.parentElement !== place) place.append(remote.row)
  }

  // The photo changed under the finger. It's about the one somebody saw, with its picture, and stays so when the TV goes on.
  function askToHide(opener, seen) {
    const photo = [seen, live.shown()[0]].map(photo => photo && newest(photo)).find(photo => photo?.state === 'shown')
    if (!photo) return
    const image = node('img', '', 'sheet-photo')
    image.alt = ''
    image.src = photoImagePath(photo, 'thumb')
    const content = box(sheetTitle('This photo'), image, listCard(listRow({ picture: 'hidden', title: 'Hide this photo', arrow: false, onTap() {
      closeModal(content)
      void changePhoto('hide', photo, opener)
    } })))
    openModal(opener, content, focusTitle(content, 'photos'))
  }

  // --- Drawing ---

  // Only what somebody may use is on the page. When something with the focus goes, the title gets it.
  function put(parent, wanted) {
    wanted = wanted.filter(Boolean)
    const now = [...parent.children]
    if (now.length === wanted.length && now.every((control, index) => control === wanted[index])) return
    const focused = parent.contains(document.activeElement) ? document.activeElement : null
    parent.replaceChildren(...wanted)
    parent.hidden = !wanted.length
    if (!focused) return
    if (wanted.includes(focused)) focused.focus({ preventScroll: true })
    else focusHome()
  }

  function render() {
    if (!active) return
    const known = news()
    const mayOpen = mayAsk()
    const tvLive = mayOpen ? tv.live() : null
    followRemote()
    remote?.render({ list: tvLive ? tvLive.state.keys ?? [] : null, busy: tvLive?.state.busy })
    renderNow(known, tvLive, mayOpen)
    if (!isBeside()) played.update(known.now)
    renderApps(tvLive)
    put(doors, [addDoor, mayOpen && messageDoor, mayOpen && appsDoor, remote && !remote.more.hidden && !hasNoKeys(tvLive) && remoteDoor])
    renderQuiet(known, tvLive)
    renderKeys(tvLive)
    strip(settings.troubleSince(known.now?.heard))
    guard.syncAll()
  }

  function renderNow(known, tvLive, mayOpen) {
    if (known.now?.photos) known.now = { ...known.now, photos: known.now.photos.map(newest), ...(known.now.next && { next: newest(known.now.next) }) }
    const state = liveState({ ...known, tv: mayOpen ? known.tv : undefined }, { expectsTv: mayOpen && performance.now() - started < TV_WAIT_MS })
    const on = state.kind === 'other' ? known.tv?.on : null
    const about = ['photo', 'seen'].includes(state.kind) && state.photos.length > 0
    const leaving = about && state.photos.every(photo => photo.state !== 'shown')
    live.update({ ...state, badge: leaving ? 'Hidden, leaves soon' : state.badge, ...(leaving && { kind: 'seen' }) })
    const shown = about ? live.shown() : []
    openPhoto.hidden = !shown.length
    if (shown.length) openPhoto.href = '/photos#photo=' + shown[0].id
    const coming = live.shownNext()
    openNext.hidden = !coming
    if (coming) openNext.href = '/photos#photo=' + coming.id

    // A picture, or words. Nothing yet: the place of the picture.
    const pictured = about || state.kind === 'waiting'
    card.dataset.state = state.kind
    live.element.hidden = !pictured
    other.hidden = pictured
    const joins = on === 'game' && Boolean(viewer.games)
    if (joins) void lookAtGame()
    // Behind a picture there are no old words either.
    const isGame = on === 'game'
    const starts = on === 'unreachable' && remote?.turningOn // It can't be reached while it starts.
    const words = pictured ? ['', '', ''] : starts ? ['', 'Turning the TV on…', ''] : [['app', 'game'].includes(on) ? 'On the TV now' : '',
      isGame ? game.room?.title && game.room.status !== 'lobby' ? game.room.title : 'Games' : state.title, isGame ? '' : state.line]
    for (const [index, element] of [small, name, line].entries()) setTextIfChanged(element, words[index] ?? '')
    small.hidden = !small.textContent
    line.hidden = !line.textContent
    setTextIfChanged(joinButton, joining ? 'Joining…' : game.seat ? 'Back to the game' : 'Join')
    setAriaDisabled(joinButton, Boolean(joining))
    const canReturn = state.kind === 'other' && tvLive?.state.actions.includes('return') && !['off', 'otherInput', 'needsPairing', 'unreachable'].includes(on)
    returnButton.classList.toggle('primary', !joins) // One main button at a time.
    put(onNow, pictured ? [] : [joins && joinButton, canReturn && returnButton,
      on === 'off' && remote?.offered.includes('powerOn') && remote.powerOn, state.outdated && reloadButton])
    setAriaDisabled(returnButton, !tv.canAct())
    addDoor.classList.toggle('tv-door-main', !['other', 'gone'].includes(state.kind))

    // A message is for the photos, and the card says why it can't be sent. When nobody can tell what's on it still can.
    const forPhotos = pictured || state.kind === 'none' || (state.kind === 'gone' && !state.outdated && known.tv?.on !== 'unreachable' && known.tv?.on !== 'needsPairing')
    setAriaDisabled(messageDoor, !forPhotos)
    put(caption, pictured ? [live.badge, about && can(viewer, 'photos') && hideButton] : [])
    setAriaDisabled(hideButton, !shown.length || changing || leaving)
  }

  function renderApps(tvLive) {
    setAriaDisabled(appsDoor, tv.cantOpen()) // The card says why.
    const listed = tvLive?.state.actions.filter(what => TV_APPS.includes(what))
    if (listed) appList.list(listed, appsSheet.firstChild)
    const { on, app } = tvLive?.state.reading ?? {}
    appList.render({ enabled: tv.canAct(), on: on === 'app' ? app : null })
    const said = tv.said?.text
    setTextIfChanged(appsReason, !tv.loaded || !tvLive || !tv.canAct() ? said || tv.onNow()
      : listed.length ? 'Opens on the TV, whatever is on now.' : TV_NO_ACTIONS_TEXT)
  }

  // A tap of this phone that failed is worth reading before anything else. Some of that is told for an hour, so it's
  // counted from when it first showed.
  function justFailed(said) {
    if (said?.tone !== 'error' || said.owner === 'other') return false
    const key = said.resultId ?? said.at
    if (failed.key !== key) {
      clearTimeout(failed.timer)
      failed = { key, until: performance.now() + FAILED_FIRST_MS, timer: setTimeout(render, FAILED_FIRST_MS) }
    }
    return performance.now() < failed.until
  }

  // A tap that failed comes first, then somebody who knocks, how any other tap went, who waits for somebody here, and that
  // photos were just sent.
  function renderQuiet({ joining = 0, sent: sentNow = [], far }, tvLive) {
    const waiting = viewer.role === 'owner' ? joining : 0
    waitingCount.hidden = !waiting
    waitingCount.textContent = waiting ? String(waiting) : ''
    me.setAttribute('aria-label', 'This phone' + (viewer.role === 'owner' ? ', people and settings' : '') + (waiting ? ', ' + waiting + ' waiting to join' : ''))

    const happened = ({ at, originAgeMs = 0 }) => at - originAgeMs
    const said = [mayAsk() && tv.said, remote?.said].filter(Boolean).sort((a, b) => happened(b) - happened(a))[0]
    setTextIfChanged(remoteSaid, said?.text ?? (tvLive?.state.busy ? 'The TV is busy for a moment.' : ''))
    remoteSaid.classList.toggle('inline-error', said?.tone === 'error')
    const knock = !justFailed(said) && farKnock(far) // Whoever knocks waits two minutes at most.
    const isRecent = said?.text && performance.now() - happened(said) < SAID_MS
    const arrived = justSent(isBeside() ? 0 : sentNow.length)
    const wanted = knock ? { ...knock, picture: 'away', knocks: true } : isRecent ? { picture: said.tone === 'error' ? 'alert' : 'tv', title: said.text, bad: said.tone === 'error' }
      : waiting ? { picture: 'people', title: waiting === 1 ? 'Somebody wants to join' : waiting + ' people want to join', href: '/devices' } : arrived
    const key = JSON.stringify(wanted)
    if (key === quietKey) return
    quietKey = key
    const hadFocus = quiet.contains(document.activeElement)
    // The small photos give it their place, and the focus.
    const covers = around.contains(document.activeElement) ? document.activeElement : null
    if (wanted && covers) coveredFocus = covers
    guard.unregister(quietRow)
    quietRow = null
    if (!wanted) quiet.replaceChildren()
    else {
      const row = listRow({ picture: wanted.picture, title: wanted.title, details: wanted.details, href: wanted.href, onTap: wanted.knocks && (() => {}) })
      if (wanted.knocks) row.dataset.control = 'tv-knock'
      row.classList.toggle('tv-quiet-bad', Boolean(wanted.bad))
      quiet.replaceChildren(listCard(row))
      // It comes, goes and becomes another one by itself, so each has to stand still before a tap counts.
      if (wanted.href || wanted.knocks) guard.register(quietRow = row, { key: 'quiet:' + key, onActivate: wanted.knocks && openEvening })
      if ((hadFocus || covers) && (wanted.href || wanted.knocks)) return row.focus({ preventScroll: true })
    }
    const back = wanted ? null : coveredFocus
    if (!wanted) coveredFocus = null
    if (back?.isConnected && (hadFocus || document.activeElement === focusedHome)) back.focus({ preventScroll: true })
    else if (hadFocus || covers) focusHome()
  }

  // For whoever sends photos that somebody else checks. First where it's seen at once, then at the end of the page.
  let sent = { count: 0, until: 0, timer: null } // Counted from when somebody is here to see it.
  let sentShown = 0
  function justSent(count) {
    if (count !== sent.count) {
      clearTimeout(sent.timer)
      sent = count > sent.count ? { count, until: Infinity, timer: null } : { ...sent, count }
    }
    if (count && sent.until === Infinity && awake()) Object.assign(sent, { until: performance.now() + SENT_MS, timer: setTimeout(render, SENT_MS) })
    const isNew = count > 0 && performance.now() < sent.until
    const said = {
      picture: 'check', title: count === 1 ? 'Your photo was sent' : 'Your ' + count + ' photos were sent',
      details: count === 1 ? 'It shows once somebody has checked it.' : 'They show once somebody has checked them.'
    }
    const atEnd = isNew ? 0 : count
    if (atEnd !== sentShown) sentLine.replaceChildren(...(atEnd ? [listCard(listRow(said))] : []))
    sentShown = atEnd
    return isNew ? said : null
  }

  // An older TV service knows no keys at all.
  const hasNoKeys = tvLive => Boolean(tvLive) && !remote?.offered.length && !['unreachable', 'needsPairing'].includes(tvLive.state.reading.on)

  function renderKeys(tvLive) {
    keys.hidden = !remote || remote.row.hidden || hasNoKeys(tvLive)
    placeRow()
    fitWords()
  }

  // The words are as large as somebody has set them. When large ones don't fit beside each other, the doors and the volume
  // get more room. How wide letters are differs from phone to phone, so that's measured.
  let under = { at: '', height: 0 } // The line under the picture. Large words put its two parts one under the other.
  function fitWords() {
    if (!awake()) return
    const letter = parseFloat(window.getComputedStyle?.(document.documentElement).fontSize) || 16
    const at = [letter, card.offsetWidth].join()
    if (under.at !== at) under = { at, height: 0 }
    if (caption.offsetHeight > under.height) {
      under.height = caption.offsetHeight
      card.style.setProperty('--caption', under.height + 'px') // The card keeps that height with anything else on it.
    }
    // The longest word of a key is "Quieter" and that of a door "Message".
    if (doors.clientWidth) {
      doors.classList.remove('tv-doors-huge') // There a word may break, and says nothing about its width.
      const word = Math.ceil(widest(doors, 4.1 * letter)) + 2
      doors.style.setProperty('--word', word + 'px')
      const listed = doors.clientWidth / doors.children.length < word
      doors.classList.toggle('tv-doors-listed', listed)
      // "Add photos" takes two lines on some phones. The picture leaves that much room.
      const label = listed ? 0 : Math.max(...[...doors.children].map(door => door.lastChild.offsetHeight || 0))
      if (label) main.style.setProperty('--label', label + 6 + 'px')
      else main.style.removeProperty('--label')
      doors.classList.toggle('tv-doors-huge', doors.clientWidth < word + DOOR_PICTURE_PX)
    }
    const row = remote?.row
    if (!row?.offsetHeight) return
    const longest = Math.max(3.55 * letter, ...[...row.children].map(key => key.lastChild.scrollWidth || 0))
    const wide = row.clientWidth < 4 * (longest + 4) + 24
    row.style.setProperty('--word', Math.ceil(longest) + 6 + 'px') // No column of large keys is narrower.
    for (const part of [row, remote.more]) part.classList.toggle('remote-large', wide)
  }
  // Two words may stand one under the other.
  const widest = (parent, least) => Math.max(least, ...[...parent.children].map(({ lastChild }) => /\s/.test(lastChild.textContent) ? 0 : lastChild.scrollWidth || 0))

  main.classList.add('tv-screen')
  main.replaceChildren(header, ...away.cards(), card, middle, doors, keys, sentLine)
  enterScreen(heading)
  render()
  const waitTimer = setTimeout(render, TV_WAIT_MS)

  return {
    onNews: render,
    refresh() {
      tv.changed() // What's known has grown old meanwhile, and so has a look that's still on its way.
      void tv.refresh('manual')
      void settings.refresh('background')
    },
    accessChanged() {
      settings.accessChanged()
      tv.changed()
      void tv.refresh('manual')
    },
    onHashChange: tv.onHashChange,
    onDialogChange() {
      placeRow()
      settings.dialogChanged()
      guard.syncAll()
    },
    onShow() {
      if (!isBeside()) played.comeBack()
      render()
      guard.ownScreen()
    },
    // Nothing that was only asked goes on, and a held key lets go. What was sent stays sent.
    onHide() {
      if (joining) stopJoining() // Whoever goes elsewhere isn't taken to the play page any more.
      remote?.release()
      if (!isBeside()) played.leave()
      tv.onHide()
    },
    fallbackFocus: () => isBeside() ? card : heading,
    stop() {
      active = false
      clearTimeout(waitTimer)
      clearTimeout(failed.timer)
      clearTimeout(sent.timer)
      clearTimeout(joining?.timer)
      window.removeEventListener?.('pageshow', onPageShow)
      window.removeEventListener?.('resize', render)
      tv.stop()
      settings.stop()
      played.stop()
      remote?.stop()
      guard.stop()
    }
  }
}
