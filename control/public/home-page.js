import { TV_WAIT_MS, howFast, liveCard, liveNews, liveState, whatPlays } from './live.js'
import { initial, listCard, listRow, roundButton, switchRow } from './parts.js'
import { photoImagePath } from './photo-changes.js'
import { tvPower } from './remote.js'
import { can, earlierTv } from './rights.js'
import { screenSettings } from './screen-settings.js'
import { createButtonGuard } from '/tap-guard.js'
import { TV_APPS, TV_NO_ACTIONS_TEXT, appButtons, pauseSheet, pauseValue, tvForPicture, tvNow } from './tv-now.js'
import { setAriaDisabled, setTextIfChanged } from '/tv-shared.js'

const TV_LOOK_MS = 2_000 // Somebody pressing keys is on Remote, which looks more often.
const NUMBERS_WAIT_MS = 5_000
const JUST_CHANGED_MS = 1_000

// Home: what's on the TV, the things people come for, what waits for somebody, and how the screen is set.
export function homeScreen({
  main, path, viewer, node, box, button, api, sendOnce, awake, readDraft, saveDraft, problem, enterScreen, openModal, closeModal,
  dialog, confirmEmptyTv, notify, toast, strip, untilBack, onAccessLost, addPhotos, openThisPhone, away, news, tell
}) {
  const guard = createButtonGuard({ main, showWaits: true })
  const started = performance.now()
  let active = true
  let note = null // How turning the TV on or off went.
  let noteTimer = null
  let changing = false
  let powerSeen = false
  let numbersKnown = false

  function guarded(control, key, onActivate, getMeaning, onEarly) {
    control.dataset.control = key
    guard.register(control, { key, onActivate, getMeaning, onEarly })
    return control
  }

  // --- The title row ---

  const heading = node('h1', 'Home')
  const waitingCount = node('span', '', 'count')
  const me = button('', event => openThisPhone(event.currentTarget), 'home-me')
  me.dataset.control = 'this-phone'
  me.append(initial(viewer.name ?? 'Me'), waitingCount)
  const header = node('div', '', 'heading')
  header.append(heading, me)

  // --- The live card ---

  const openPhoto = node('a', '', 'live-open')
  openPhoto.setAttribute('aria-label', 'Open this photo')
  const returnButton = guarded(button('Back to photos', () => {}, 'primary'), 'tv-return', opener => void tv.start('return', opener))
  const gamesLink = node('a', 'Open Games', 'button-link')
  gamesLink.href = '/games'
  const overPicture = node('div', '', 'live-over')
  const reloadButton = button('Reload page', () => location.reload(), 'primary')
  overPicture.append(returnButton, gamesLink, reloadButton)
  const photoButtons = node('div', '', 'live-buttons')
  const live = liveCard({ node, thumb: () => viewer.place === 'away', over: [openPhoto, overPicture], beside: [photoButtons], onShown })
  live.element.classList.toggle('live-main', true)
  // What these two are about is the photo that's there to see. When it changed a moment ago nobody can tell which one a tap
  // was for, so it asks.
  const photoButton = (picture, label, key, act) => guarded(roundButton(picture, { label, onTap() {} }), key, act,
    () => key + ':' + live.shown().map(({ id }) => id), opener => openMore(opener, performance.now() - shownAt < JUST_CHANGED_MS ? before : []))
  let shownNow = []
  let before = []
  let shownAt = -Infinity
  function onShown() {
    const photos = live.shown()
    if (photos.map(({ id }) => id).join() !== shownNow.map(({ id }) => id).join()) {
      before = shownNow
      shownNow = photos
      shownAt = performance.now()
    }
    render()
  }
  const hideButton = photoButton('hidden', 'Hide this photo', 'live-hide', opener => {
    const photos = live.shown()
    if (photos.length > 1) openMore(opener) // Which of the two?
    else if (photos.length) void changePhoto('hide', photos[0], opener)
  })
  photoButtons.append(hideButton, photoButton('more', 'More about this photo', 'live-more', opener => openMore(opener)))

  // --- The round buttons ---

  const round = node('div', '', 'home-round')
  const addButton = roundButton('plus', { text: 'Add photos', onTap: addPhotos, main: true })
  const appsButton = roundButton('apps', { text: 'Apps', onTap() {
    if (appsButton.getAttribute('aria-disabled') !== 'true') openModal(appsButton, appsSheet, focusTitle(appsSheet, earlierTv))
  } })
  appsButton.dataset.control = 'open-apps'
  const messageButton = roundButton('message', { text: 'Message', onTap: () => settings.openMessage(messageButton) })
  messageButton.dataset.control = 'open-message'
  // Off by accident hurts, so it waits until the button stood still, and a second tap never turns the TV straight back on.
  const powerButton = roundButton('power', { text: 'Turn off', onTap() {} })
  const powerWord = powerButton.querySelector('.round-text')
  let powerKey = 'powerOff'
  guarded(powerButton, 'tv-power', () => void power.press(powerKey).then(render), () => powerKey)

  // --- What waits, and how the screen is set ---

  function section(title) {
    const element = node('section', '', 'home-section')
    const rows = listCard()
    element.append(node('h2', title), rows)
    element.hidden = true
    return { element, rows }
  }
  const needs = section('Needs a look')
  const screen = section('On the screen')
  let drawnNeeds = ''
  // On a phone People has no tab. In the side column it has a link of its own, and this goes (CSS).
  const people = listCard(listRow({ picture: 'people', title: 'People and invites', href: '/devices' }))
  people.classList.add('home-people')
  people.hidden = true

  function settingRow(picture, title, key, open) {
    const row = listRow({ picture, title, value: '…', onTap: () => open(row) })
    row.dataset.control = key
    row.classList.toggle('setting-row', true)
    const value = row.querySelector('.list-row-value')
    return { row, set: text => setTextIfChanged(value, text ?? '…') }
  }
  const playsRow = settingRow('album', 'What plays', 'open-plays', openPlays)
  const themeRow = settingRow('theme', 'Theme', 'open-theme', opener => settings.openTheme(opener))
  const speedRow = settingRow('clock', 'New photo every', 'open-speed', opener => settings.openSpeed(opener))
  const datesSwitch = switchRow({ picture: 'calendar', title: 'Photo dates', onSwitch: on => void (on === null ? settings.ask() : settings.setDates(on)) })
  datesSwitch.element.dataset.control = 'photo-dates'
  datesSwitch.element.dataset.singleTap = ''
  const datesRow = { row: datesSwitch.element }
  const messageRow = settingRow('message', 'Message', 'open-message-row', opener => settings.openMessage(opener))
  const stayRow = settingRow('tv', 'Stay on other things', 'open-pause', opener => stay.open(opener, openModal))

  // --- What it knows, and does ---

  let quickUntil = 0
  const mayAsk = () => can(viewer, 'tv-apps')
  const tv = tvNow({
    path, node, box, api, guard, viewer, awake, openModal, closeModal, onAccessLost, mayAsk,
    onChange() {
      if (mayAsk()) tell({ tv: tvForPicture(tv, viewer) })
      render()
    },
    pollMs: isActing => isActing || dialog.open || performance.now() < quickUntil ? 1_000 : TV_LOOK_MS
  })
  const stay = pauseSheet({ node, box, guard, tv })
  const settings = screenSettings({
    viewer, node, box, button, api, guard, awake, readDraft, saveDraft, openModal, closeModal, dialog, notify, toast,
    untilBack, onAccessLost, onChange: render
  })
  const power = tvPower({
    send: key => sendOnce('/api/tv/key', { key }),
    onAccessLost,
    onSent() {
      quickUntil = performance.now() + 20_000
      tv.pressed()
    },
    say
  })

  function say(text, tone, forMs) {
    clearTimeout(noteTimer)
    note = text ? { text, tone } : null
    if (note) noteTimer = setTimeout(() => say(''), forMs)
    render()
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
      if (active) tell(liveNews.hear(answer, viewer.place))
    } catch (error) {
      if (active && error.message === 'access-denied') await onAccessLost()
      // Otherwise the frame looks again in a moment, and says so itself when it can't.
    }
  }

  // --- Its own sheets ---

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
    void tv.start(app, appsButton)
  } })
  const appsReason = node('p', '', 'apps-reason')
  appsReason.role = 'status'
  const appsNote = node('p', 'Open Jellyfin with the TV remote.', 'details')
  const appsSheet = box(sheetTitle('Apps'), appsReason, appList.element, appsNote)

  // The photo, or both when two upright ones share the TV, and what to do with it. It stays about these when the TV goes on.
  // `earlier` are the ones that were there until a moment ago.
  function openMore(opener, earlier = []) {
    const known = new Set(live.shown().map(({ id }) => id))
    const photos = [...earlier.filter(({ id }) => !known.has(id)).map(newest), ...live.shown()]
    if (!photos.length) return
    const content = box(sheetTitle(photos.length > live.shown().length ? 'Which photo?' : photos.length > 1 ? 'These two photos' : 'This photo'))
    for (const photo of photos) {
      const image = node('img', '', 'sheet-photo')
      image.alt = ''
      image.src = photoImagePath(photo, 'thumb')
      content.append(image, listCard(
        listRow({ picture: 'photos', title: 'Open it in Photos', href: '/photos#photo=' + photo.id }),
        ...(photo.state === 'shown' ? [listRow({ picture: 'hidden', title: 'Hide it from the TV', arrow: false, onTap() {
          closeModal(content)
          void changePhoto('hide', photo, opener)
        } })] : [])
      ))
    }
    openModal(opener, content, focusTitle(content, 'photos'))
  }

  function openPlays(opener) {
    const { now } = news()
    const rows = [listRow({ picture: 'album', title: 'Choose albums', href: '/albums' })]
    if (can(viewer, 'tv')) {
      rows.push(listRow({ picture: 'clock', title: 'New photo every', value: now ? now.seconds + ' seconds' : '', onTap: () => settings.openSpeed(opener) }))
    }
    const count = now?.plays.count ?? 0
    const content = box(sheetTitle('What plays'),
      node('p', !now ? 'Hafa TV hasn’t said yet.' : now.plays.albums?.length ? now.plays.albums.join(', ') : whatPlays(now.plays), 'plays-now'),
      node('p', !now ? '' : !count ? 'No photos play right now. The TV shows a plain background.'
        : (count === 1 ? '1 photo' : count.toLocaleString('en') + ' photos') + ', a new one ' + howFast(now.seconds) + '.'),
      listCard(...rows))
    openModal(opener, content, focusTitle(content, 'photos'))
  }

  // --- Drawing ---

  // Only what somebody may use is on the page. When something with the focus goes, the title gets it.
  function put(parent, wanted) {
    const now = [...parent.children]
    if (now.length === wanted.length && now.every((control, index) => control === wanted[index])) return
    const focused = parent.contains(document.activeElement) ? document.activeElement : null
    parent.replaceChildren(...wanted)
    if (focused) (wanted.includes(focused) ? focused : heading).focus({ preventScroll: true })
  }

  function render() {
    if (!active) return
    const known = news()
    const [mayOpen, whole, edits] = [mayAsk(), can(viewer, 'tv'), can(viewer, 'photos')]
    const tvLive = mayOpen ? tv.live() : null
    renderLive(known, tvLive, mayOpen, edits)

    renderPower(whole, tvLive)
    put(round, [addButton, ...(mayOpen ? [appsButton, messageButton] : []), ...(whole ? [powerButton] : [])])
    round.classList.toggle('home-one', !mayOpen)
    renderApps(tvLive)
    renderNeeds(known, edits)

    const rows = [edits && playsRow, settings.has('theme') && themeRow, settings.has('seconds') && speedRow, settings.has('dates') && datesRow, mayOpen && messageRow, whole && stayRow]
    put(screen.rows, rows.filter(Boolean).map(({ row }) => row))
    playsRow.set(known.now && whatPlays(known.now.plays))
    themeRow.set(settings.theme)
    const seconds = settings.seconds ?? known.now?.seconds
    speedRow.set(seconds && seconds + ' seconds')
    datesSwitch.update(settings.dates ?? null, settings.dates === undefined ? !settings.failed : settings.datesBusy)
    messageRow.set(settings.message === null ? 'None' : settings.message)
    stayRow.set(tvLive ? pauseValue(tvLive.pauseLeft) : tv.loaded ? '' : undefined)
    stay.render()
    strip(settings.troubleSince(known.now?.heard))
    guard.syncAll()
  }

  function renderLive(known, tvLive, mayOpen, edits) {
    if (known.now?.photos) known.now = { ...known.now, photos: known.now.photos.map(newest) }
    const state = liveState({ ...known, tv: mayOpen ? known.tv : undefined }, { expectsTv: mayOpen && performance.now() - started < TV_WAIT_MS })
    const on = known.tv?.on
    const said = note ?? (mayOpen ? tv.said : null)
    const about = ['photo', 'seen'].includes(state.kind)
    live.update({
      ...state,
      line: said?.text || (tvLive?.state.busy ? 'The TV is busy for a moment.'
        : about && state.photos.every(photo => photo.state !== 'shown') ? 'Hidden. It leaves the TV in a moment.' : state.line),
      told: Boolean(said?.text),
      bad: said?.tone === 'error'
    })
    const shown = about ? live.shown() : []
    openPhoto.hidden = !shown.length
    if (shown.length) openPhoto.href = '/photos#photo=' + shown[0].id
    photoButtons.hidden = !edits || !about
    for (const control of photoButtons.children) setAriaDisabled(control, !shown.length || changing)
    if (shown.length && shown.every(photo => photo.state !== 'shown')) setAriaDisabled(hideButton, true)

    const other = state.kind === 'other'
    returnButton.hidden = !other || !tvLive?.state.actions.includes('return') || ['off', 'otherInput', 'needsPairing', 'unreachable'].includes(on)
    setAriaDisabled(returnButton, !tv.canAct())
    gamesLink.hidden = !other || on !== 'game' || !can(viewer, 'games')
    reloadButton.hidden = !state.outdated
    overPicture.hidden = returnButton.hidden && gamesLink.hidden && reloadButton.hidden
  }

  function renderPower(whole, tvLive) {
    const keys = tvLive?.state.keys ?? []
    const isOff = tvLive?.state.reading.on === 'off'
    const offered = ['powerOn', ...(isOff ? [] : ['powerOff'])].find(key => keys.includes(key))
    if (offered && offered !== powerKey) {
      powerKey = offered
      if (note) say('') // It turned on, or off.
    }
    if (offered) powerSeen = true
    // Its place is kept while the TV doesn't answer. A TV that never offers it doesn't have it.
    powerButton.hidden = !whole || (Boolean(tvLive) && !powerSeen && keys.length > 0)
    setTextIfChanged(powerWord, powerKey === 'powerOn' ? 'Turn on' : 'Turn off')
    setAriaDisabled(powerButton, !offered || power.sending || tvLive.state.busy)
  }

  function renderApps(tvLive) {
    setAriaDisabled(appsButton, tv.cantOpen()) // The line under the picture says why.
    const listed = tvLive?.state.actions.filter(what => TV_APPS.includes(what))
    if (listed) appList.list(listed, appsSheet.firstChild)
    const { on, app } = tvLive?.state.reading ?? {}
    appList.render({ enabled: tv.canAct(), on: on === 'app' ? app : null })
    const said = tv.said?.text
    setTextIfChanged(appsReason, !tv.loaded || !tvLive || !tv.canAct() ? said || tv.onNow()
      : listed.length ? 'Opens on the TV, whatever is on now.' : TV_NO_ACTIONS_TEXT)
    appsNote.hidden = Boolean(listed && !listed.length)
  }

  function renderNeeds({ list, toCheck = 0, joining = 0, ...known }, edits) {
    const waiting = viewer.role === 'owner' ? joining : 0
    waitingCount.hidden = !waiting
    waitingCount.textContent = waiting ? String(waiting) : ''
    me.setAttribute('aria-label', 'This phone' + (waiting ? ', ' + waiting + ' waiting to join' : ''))
    // What's under it comes together with the numbers, so it doesn't get pushed down.
    if (!numbersKnown) {
      const { toCheck: checked, joining: joined } = news()
      numbersKnown = Boolean(known.failed) || performance.now() - started >= NUMBERS_WAIT_MS ||
        ((!edits || checked !== undefined) && (viewer.role !== 'owner' || joined !== undefined))
    }
    screen.element.hidden = !numbersKnown || !(edits || mayAsk())
    people.hidden = !numbersKnown || viewer.role !== 'owner'
    const photos = edits ? (list?.waiting ?? []).slice(0, 3) : []
    const key = [numbersKnown, toCheck, waiting, ...photos.map(({ id }) => id)].join()
    if (drawnNeeds === key) return
    drawnNeeds = key
    needs.element.hidden = !numbersKnown || (!toCheck && !waiting)
    const stack = node('span', '', 'photo-stack')
    stack.append(...photos.map(photo => {
      const image = node('img')
      image.alt = ''
      image.src = photoImagePath(photo, 'thumb')
      return image
    }))
    needs.rows.replaceChildren(...[
      toCheck && listRow({ picture: photos.length ? stack : 'photos', title: toCheck === 1 ? '1 photo to check' : toCheck + ' photos to check', href: '/check' }),
      waiting && listRow({ picture: 'people', title: waiting === 1 ? 'Somebody is waiting to join' : waiting + ' people are waiting to join', href: '/devices' })
    ].filter(Boolean))
  }

  main.classList.add('home')
  const side = node('div', '', 'home-side')
  side.append(round, needs.element, screen.element, people)
  main.replaceChildren(header, ...away.cards(), live.element, side)
  enterScreen(heading)
  render()
  const numbersTimer = setTimeout(render, NUMBERS_WAIT_MS)
  const waitTimer = setTimeout(render, TV_WAIT_MS)

  return {
    onNews: render,
    refresh() {
      tv.changed() // What's known has grown old meanwhile.
      void tv.refresh('background')
      void settings.refresh('background')
    },
    accessChanged() {
      settings.accessChanged()
      tv.changed()
      void tv.refresh('manual')
    },
    onHashChange: tv.onHashChange,
    onDialogChange() {
      settings.dialogChanged()
      guard.syncAll()
    },
    onShow: () => guard.ownScreen(),
    onHide: tv.onHide,
    fallbackFocus: () => heading,
    stop() {
      active = false
      for (const timer of [noteTimer, numbersTimer, waitTimer]) clearTimeout(timer)
      tv.stop()
      settings.stop()
      power.stop()
      guard.stop()
    }
  }
}
