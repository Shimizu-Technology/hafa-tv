import { icon, listCard, listRow } from './parts.js'
import { tvRemote } from './remote.js'
import { can } from './rights.js'
import { createButtonGuard } from '/tap-guard.js'
import { TV_APPS, TV_NO_ACTIONS_TEXT, appButtons, pauseSheet, pauseValue, tvForPicture, tvNow, tvPauseText } from './tv-now.js'
import { setAriaDisabled, setTextIfChanged } from '/tv-shared.js'

// Remote: what's on the TV and back to the photos, the keys, and the apps. Everything a thumb needs again and again
// fits a phone without scrolling.
export function tvScreen({
  main, path, viewer, node, box, button, api, sendOnce, awake, enterScreen, openModal, closeModal, tell, onAccessLost
}) {
  const guard = createButtonGuard({ main })
  const heading = node('h1', 'Remote')
  const header = node('div', '', 'heading')
  header.append(heading)

  function guardedButton(text, key, onActivate, className) {
    const control = node('button', text, className)
    control.type = 'button'
    control.dataset.control = key
    guard.register(control, { key, onActivate })
    return control
  }

  // --- What's on, and the way back ---

  const onNow = node('p', '', 'tv-on-now')
  const onNowFirst = node('span', 'Checking the TV…') // What's on, and what to know about that in smaller letters.
  const onNowRest = node('span', '', 'details')
  onNow.append(onNowFirst, onNowRest)
  const pauseStatus = node('p', '', 'details tv-pause-status')
  const words = node('div', '', 'tv-strip-words')
  words.append(onNow, pauseStatus)
  const picture = node('span', '', 'tv-strip-picture')
  picture.append(icon('tv'))
  const returnButton = guardedButton('Back to photos', 'tv-return', opener => void tv.start('return', opener), 'primary tv-return-button')
  returnButton.hidden = true
  const onTv = node('section', '', 'tv-strip')
  onTv.setAttribute('aria-label', 'On the TV')
  onTv.append(picture, words, returnButton)

  // One place for how the last tap went. Its room is always there.
  const actionFeedback = node('p', '', 'tv-action-feedback')
  actionFeedback.role = 'status'
  const said = node('div', '', 'tv-said')
  said.append(actionFeedback)

  // --- Apps ---

  const apps = appButtons({ node, guard, onApp: (app, opener) => void tv.start(app, opener) })
  const noActions = node('p', TV_NO_ACTIONS_TEXT, 'details')
  const jellyfin = node('p', 'Open Jellyfin with the TV remote.', 'details tv-jellyfin-note')
  const appsPart = node('section', '', 'tv-apps')
  appsPart.setAttribute('aria-label', 'Apps')
  appsPart.append(noActions, apps.element, jellyfin)
  noActions.hidden = appsPart.hidden = true

  // --- Pause ---

  const stayRow = listRow({ picture: 'tv', title: 'Stay on other things', value: 'Off', onTap: () => stay.open(stayRow, openModal) })
  stayRow.dataset.control = 'open-pause'
  stayRow.classList.toggle('setting-row', true)
  const stayValue = stayRow.querySelector('.list-row-value')
  const more = node('div', '', 'tv-more')
  const stayCard = listCard(stayRow)
  more.append(stayCard)

  const page = node('div', '', 'tv-page')
  page.append(onTv, said, appsPart, more)

  const tv = tvNow({
    path, node, box, api, guard, viewer, awake, openModal, closeModal, onAccessLost, onChange: render
  })
  const stay = pauseSheet({ node, box, guard, tv })

  // --- The keys, for whoever has the whole TV switch ---

  let remote = null
  let aboutKey = false // Whether a key was the last thing there was to say something about.
  let saidText

  function renderRemote(live) {
    if (!can(viewer, 'tv')) {
      if (!remote) return
      const hadFocus = remote.element.contains(document.activeElement) || remote.top.contains(document.activeElement)
      remote.stop()
      remote = null
      aboutKey = false
      if (hadFocus) heading.focus({ preventScroll: true })
      return
    }
    if (!remote && !live?.state.keys?.length) return
    if (!remote) {
      remote = tvRemote({
        node, guard, onAccessLost,
        send: key => sendOnce('/api/tv/key', { key }),
        onSent(key) { if (!['volumeUp', 'volumeDown', 'mute'].includes(key)) tv.pressed() },
        onNote(there) {
          aboutKey = there
          renderSaid()
        }
      })
      header.append(remote.top)
      said.append(remote.feedback)
      said.after(remote.element)
      more.append(remote.homeHint)
    }
    remote.render({
      list: live ? live.state.keys ?? [] : null, busy: live?.state.busy, paused: live?.pauseLeft > 0,
      sayBusy: live?.state.busy && !tv.onNow().startsWith('The TV is busy')
    })
  }

  // A button that goes gives the focus to the title, not to nothing.
  function hide(control, hidden) {
    if (hidden && !control.hidden && control.contains(document.activeElement)) heading.focus({ preventScroll: true })
    control.hidden = hidden
  }

  function render() {
    const live = tv.live()
    const mayAct = tv.canAct()
    const [, first, rest] = /^(.+?[.…])( .+)?$/.exec(tv.onNow())
    setTextIfChanged(onNowFirst, first)
    setTextIfChanged(onNowRest, rest ?? '')
    onTv.classList.toggle('tv-empty', !live)
    // Whoever may pause reads it at the row below. For the others it's here.
    const pauseText = live?.pauseLeft > 0 && !can(viewer, 'tv') ? tvPauseText(live.pauseLeft) : ''

    const listed = live ? live.state.actions.filter(what => TV_APPS.includes(what)) : null
    if (listed) apps.list(listed, heading)
    apps.render({ enabled: mayAct, on: live?.state.reading.on === 'app' ? live.state.reading.app : null })
    if (tv.loaded) {
      const none = live && !listed.length && !live.state.actions.includes('return')
      noActions.hidden = !none
      jellyfin.hidden = Boolean(none)
      hide(appsPart, !none && !tv.everHadActions)
    }
    // When the TV can't show photos at all, such as while it's off, the way back would only be in the way.
    if (live) {
      const photosOn = live.state.reading.on === 'hafaTV' && live.state.live
      hide(returnButton, !live.state.actions.includes('return') || (photosOn && !(live.pauseLeft > 0)) || ['off', 'otherInput', 'needsPairing'].includes(live.state.reading.on))
    }
    setAriaDisabled(returnButton, !mayAct)
    setTextIfChanged(pauseStatus, pauseText && pauseText + (returnButton.hidden ? '' : ' Back to photos ends that.'))
    pauseStatus.hidden = !pauseText

    hide(stayCard, !can(viewer, 'tv') || !tv.loaded)
    setTextIfChanged(stayValue, live ? pauseValue(live.pauseLeft) : '')
    stay.render()

    renderRemote(live)
    renderSaid()
    tell({ tv: tvForPicture(tv) })
  }

  function renderSaid() {
    const message = tv.said
    if (message?.text !== saidText) aboutKey = false
    saidText = message?.text
    setTextIfChanged(actionFeedback, message?.text ?? '')
    actionFeedback.classList.toggle('inline-error', message?.tone === 'error')
    actionFeedback.hidden = !message?.text || aboutKey
    if (remote) remote.feedback.hidden = Boolean(message?.text) && !aboutKey
  }

  main.classList.add('remote-screen')
  main.replaceChildren(header, page)
  enterScreen(heading)
  render()

  return {
    refresh() {
      tv.changed() // What's known has grown old meanwhile.
      void tv.refresh('background')
    },
    accessChanged() {
      tv.changed()
      void tv.refresh('manual')
    },
    onHashChange: tv.onHashChange,
    onDialogChange: () => guard.syncAll(),
    onShow: () => guard.resetAll(), // Buttons that have just come up count as new.
    // Nothing that was only asked goes on, and a held key lets go. What was sent stays sent.
    onHide() {
      remote?.release()
      tv.onHide()
    },
    fallbackFocus: () => heading,
    stop() {
      tv.stop()
      remote?.stop()
      guard.stop()
    }
  }
}
